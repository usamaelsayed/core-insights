import { Hono, type Context } from "hono";
import { HANDLERS, openApproval, type ApprovalRow } from "../lib/approvals";
import { auditStmt } from "../lib/guard";
import { employeeScope } from "../lib/scope";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";
import { myEmployee } from "./nas";

/**
 * Sales targets for field reps: units per product for a quarter.
 * The direct manager sets it, the manager above approves, then the one above that
 * (the owner fills in where the chain runs out). The rep sees it once fully approved,
 * next to what was sold in their area and how much of it was collected.
 */
export const targets = new Hono<AppEnv>();

type C = Context<AppEnv>;
/** Money value of a target line "l": quantity at the price after the planned average discount. */
export const LINE_VALUE = "CAST(ROUND(l.qty * l.unit_value * (10000 - l.discount_bp) / 10000.0) AS INTEGER)";

/**
 * When the real average discount runs above the planned one, the same quantity brings in less money:
 * needQty is how many units reach the target value at the real discount. Differences under half a point are ignored.
 */
export function atRealDiscount(l: { qty: number; discountBp: number }, sold?: { gross: number; billed: number }) {
  if (!sold || sold.gross <= 0) return { realDiscountBp: null, needQty: l.qty };
  const real = Math.round(10000 * (1 - sold.billed / sold.gross));
  const higher = real - l.discountBp >= 50 && real < 10000;
  return { realDiscountBp: real, needQty: higher ? Math.ceil((l.qty * (10000 - l.discountBp)) / (10000 - real)) : l.qty };
}

const invalid = (c: C, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const SETTERS = ["owner", "sales_manager"];

export const quarterOf = (date: string) => `${date.slice(0, 4)}-Q${Math.floor((+date.slice(5, 7) - 1) / 3) + 1}`;
const isQuarter = (q: unknown): q is string => typeof q === "string" && /^\d{4}-Q[1-4]$/.test(q);
/** First and last day of a quarter, and its three months. */
export function quarterRange(q: string) {
  const y = +q.slice(0, 4);
  const m0 = (+q.slice(6) - 1) * 3 + 1;
  const mm = (m: number) => String(m).padStart(2, "0");
  const last = new Date(Date.UTC(y, m0 + 2, 0)).getUTCDate();
  return { from: `${y}-${mm(m0)}-01`, to: `${y}-${mm(m0 + 2)}-${last}`, months: [0, 1, 2].map((i) => `${y}-${mm(m0 + i)}`) };
}
const quarterBefore = (q: string) => (q.endsWith("Q1") ? `${+q.slice(0, 4) - 1}-Q4` : `${q.slice(0, 6)}${+q.slice(6) - 1}`);
const monthEnd = (m: string) => `${m}-${new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate()}`;

const seesEmployee = (c: C, id: string) => {
  const e = c.get("scope").employees;
  return e == null || e.includes(id);
};

/** The field rep behind an employee id, if it is someone in my reach. */
async function repEmployee(c: C, employeeId: string) {
  if (!seesEmployee(c, employeeId)) return null;
  return c.env.DB.prepare(
    `SELECT e.id, e.full_name AS name, e.code, r.id AS repId FROM employees e JOIN reps r ON r.employee_id = e.id
      WHERE e.company_id = ? AND e.id = ? AND e.status = 'active'`,
  ).bind(c.get("companyId"), employeeId).first<{ id: string; name: string; code: string; repId: string }>();
}

const inList = (ids: string[]) => (ids.length ? ids.map((i) => `'${i.replace(/'/g, "''")}'`).join(",") : "''");

/**
 * What was sold (net of returns) and collected in a rep's area between two dates:
 * customers in the bricks the rep covered at any point in that period (or in "covered", when given:
 * what the area of one quarter sold in the quarter before).
 */
export async function areaResult(db: D1Database, co: string, repId: string, from: string, to: string, covered = { from, to }) {
  const { results: br } = await db
    .prepare("SELECT DISTINCT brick_id FROM rep_brick_assignments WHERE company_id = ?1 AND rep_id = ?2 AND valid_from <= ?4 AND (valid_to IS NULL OR valid_to >= ?3)")
    .bind(co, repId, covered.from, covered.to)
    .all<{ brick_id: string }>();
  const bricks = inList(br.map((b) => b.brick_id));
  const [lines, money] = await db.batch([
    db.prepare(
      `SELECT product_id AS productId, SUM(q) AS qty, SUM(v) AS value, SUM(g) AS gross, SUM(b) AS billed FROM (
         SELECT l.product_id, l.qty AS q, l.net_amount AS v, l.qty * l.unit_price AS g, l.net_amount AS b FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND cu.brick_id IN (${bricks})
         UNION ALL
         SELECT nl.product_id, -nl.qty, -nl.net_amount, 0, 0 FROM credit_note_lines nl
           JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND cu.brick_id IN (${bricks})
       ) GROUP BY product_id`,
    ).bind(co, from, to),
    db.prepare(
      `SELECT COALESCE(SUM(r.amount), 0) AS collected FROM receipts r JOIN customers cu ON cu.id = r.customer_id
        WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND cu.brick_id IN (${bricks})`,
    ).bind(co, from, to),
  ]);
  const byProduct = lines.results as { productId: string; qty: number; value: number; gross: number; billed: number }[];
  const sales = byProduct.reduce((s, x) => s + x.value, 0);
  const collected = (money.results[0] as { collected: number }).collected;
  return { byProduct, sales, collected, collectionRate: sales > 0 ? collected / sales : null };
}

type TargetRow = {
  id: string; company_id: string; employee_id: string; quarter: string; status: string; chain: string | null; step: number;
  approval_id: string | null; set_by_employee_id: string | null; note: string | null; submitted_by: string | null;
};
const loadTarget = (db: D1Database, co: string, employeeId: string, quarter: string) =>
  db.prepare("SELECT * FROM targets WHERE company_id = ? AND employee_id = ? AND quarter = ?").bind(co, employeeId, quarter).first<TargetRow>();

/** The approvers above the person who set the target: their manager, then that manager's manager (null = owner). */
async function chainAbove(db: D1Database, co: string, setter: string): Promise<(string | null)[]> {
  const { results } = await db.prepare("SELECT id, manager_id, status FROM employees WHERE company_id = ?").bind(co)
    .all<{ id: string; manager_id: string | null; status: string }>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const up = (from: string) => {
    const seen = new Set<string>();
    for (let cur = byId.get(from)?.manager_id ?? null; cur && !seen.has(cur); cur = byId.get(cur)?.manager_id ?? null) {
      seen.add(cur);
      if (byId.get(cur)?.status === "active") return cur;
    }
    return null;
  };
  const first = up(setter);
  if (!first) return [null];
  return [first, up(first)];
}

/** Each approval opens the next one in the chain; the last makes the target live. A rejection sends it back to the manager. */
HANDLERS.target = async (db, req: ApprovalRow & { summary?: string; amount?: number | null; requested_by?: string }, decision, ctx) => {
  const t = await db.prepare("SELECT * FROM targets WHERE company_id = ? AND id = ?").bind(req.company_id, req.entity_id).first<TargetRow>();
  if (!t || t.status !== "pending" || t.approval_id !== req.id) return [];
  if (decision === "rejected") {
    return [db.prepare("UPDATE targets SET status = 'draft', approval_id = NULL, step = 0, note = ? WHERE id = ?").bind(ctx.note, t.id)];
  }
  const chain = JSON.parse(t.chain ?? "[null]") as (string | null)[];
  const next = t.step + 1;
  if (next >= chain.length) {
    return [db.prepare("UPDATE targets SET status = 'approved', approval_id = NULL, step = ?, note = NULL, approved_at = ? WHERE id = ?").bind(next, ctx.at, t.id)];
  }
  const ap = await openApproval(db, {
    companyId: t.company_id, kind: "target", entityId: t.id, summary: req.summary ?? "", amount: req.amount ?? null,
    requesterEmployeeId: t.set_by_employee_id, requestedBy: t.submitted_by ?? ctx.userId, approverEmployeeId: chain[next],
  });
  return [ap.stmt, db.prepare("UPDATE targets SET step = ?, approval_id = ? WHERE id = ?").bind(next, ap.id, t.id)];
};

/** My approved target for this quarter next to my area's sales and collections (the rep's home page). */
targets.get("/targets/mine", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  if (!me) return c.json({ target: null });
  const rep = await db.prepare("SELECT id FROM reps WHERE company_id = ? AND employee_id = ?").bind(co, me.id).first<{ id: string }>();
  if (!rep) return c.json({ target: null });
  const d = today();
  const quarter = quarterOf(d);
  const { from } = quarterRange(quarter);
  const month = d.slice(0, 7);
  const t = await db.prepare(
    `SELECT t.id, COALESCE(SUM(${LINE_VALUE}), 0) AS value FROM targets t LEFT JOIN target_lines l ON l.target_id = t.id
      WHERE t.company_id = ? AND t.employee_id = ? AND t.quarter = ? AND t.status = 'approved' GROUP BY t.id`,
  ).bind(co, me.id, quarter).first<{ id: string; value: number }>();
  const [q, m] = [await areaResult(db, co, rep.id, from, d), await areaResult(db, co, rep.id, `${month}-01`, d)];
  const planned = t ? (await db.prepare(
    "SELECT l.product_id AS productId, p.name, l.qty, l.discount_bp AS discountBp FROM target_lines l JOIN products p ON p.id = l.product_id WHERE l.target_id = ? ORDER BY p.name",
  ).bind(t.id).all<{ productId: string; name: string; qty: number; discountBp: number }>()).results : [];
  const more = planned.map((l) => ({ ...l, ...atRealDiscount(l, q.byProduct.find((x) => x.productId === l.productId)) }))
    .filter((l) => l.needQty > l.qty).map((l) => ({ name: l.name, extra: l.needQty - l.qty, discountBp: l.discountBp, realDiscountBp: l.realDiscountBp }));
  return c.json({
    more, employeeId: me.id, quarter, month,
    target: t ? { quarter: t.value, month: Math.round(t.value / 3) } : null,
    quarterResult: { sales: q.sales, collected: q.collected, collectionRate: q.collectionRate },
    monthResult: { sales: m.sales, collected: m.collected, collectionRate: m.collectionRate },
  });
});

/** Reps in my reach with their target for a quarter and what their area has sold so far. */
targets.get("/targets", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const quarter = isQuarter(c.req.query("quarter")) ? c.req.query("quarter")! : quarterOf(today());
  const { from, to } = quarterRange(quarter);
  const end = to < today() ? to : today();
  const prev = quarterRange(quarterBefore(quarter));
  const isRep = c.get("role") === "rep";
  const { results } = await db.prepare(
    `SELECT e.id, e.full_name AS name, e.code, r.id AS repId, m.full_name AS manager, t.id AS targetId, t.status, t.note,
            (SELECT COALESCE(SUM(l.qty), 0) FROM target_lines l WHERE l.target_id = t.id) AS qty,
            (SELECT COALESCE(SUM(${LINE_VALUE}), 0) FROM target_lines l WHERE l.target_id = t.id) AS value,
            ap.full_name AS waitingOn, (q.id IS NOT NULL AND q.approver_employee_id IS NULL) AS waitingOnOwner
       FROM employees e JOIN reps r ON r.employee_id = e.id LEFT JOIN employees m ON m.id = e.manager_id
       LEFT JOIN targets t ON t.company_id = e.company_id AND t.employee_id = e.id AND t.quarter = ?2
       LEFT JOIN approval_requests q ON q.id = t.approval_id LEFT JOIN employees ap ON ap.id = q.approver_employee_id
      WHERE e.company_id = ?1 AND e.status = 'active' AND ${employeeScope(c, "e")}
      ORDER BY m.full_name, e.full_name`,
  ).bind(co, quarter).all<{ id: string; repId: string; status: string | null; value: number; qty: number }>();
  const rows = [];
  for (const r of results) {
    // A rep sees only an approved target.
    const hide = isRep && r.status !== "approved";
    const [res, before] = await Promise.all([areaResult(db, co, r.repId, from, end), areaResult(db, co, r.repId, prev.from, prev.to, { from, to })]);
    rows.push({ ...r, ...(hide ? { status: null, value: 0, qty: 0, targetId: null } : {}), sales: res.sales, collected: res.collected, collectionRate: res.collectionRate, previousSales: before.sales });
  }
  return c.json({ quarter, previousQuarter: quarterBefore(quarter), from, to, canSet: SETTERS.includes(c.get("role")), rows });
});

/** One rep's target for a quarter: lines, achievement for the quarter and the current month, approvals. */
targets.get("/targets/:employeeId/:quarter", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const quarter = c.req.param("quarter");
  if (!isQuarter(quarter)) return invalid(c, { quarter: "invalid" });
  const emp = await repEmployee(c, c.req.param("employeeId"));
  if (!emp) return c.json({ error: "not_found" }, 404);
  const t = await loadTarget(db, co, emp.id, quarter);
  const isRep = c.get("role") === "rep";
  const visible = t && (!isRep || t.status === "approved") ? t : null;
  const { from, to, months } = quarterRange(quarter);
  const d = today();
  const qEnd = to < d ? to : d;
  const month = months.includes(d.slice(0, 7)) ? d.slice(0, 7) : null;
  const [lines, products, chainNames] = await db.batch([
    db.prepare(
      `SELECT l.product_id AS productId, p.name, l.qty, l.unit_value AS unitValue, l.discount_bp AS discountBp FROM target_lines l JOIN products p ON p.id = l.product_id
        WHERE l.target_id = ? ORDER BY p.name`,
    ).bind(visible?.id ?? ""),
    // Products to choose from, with a suggested value per unit (list price, else the latest batch price).
    db.prepare(
      `SELECT p.id, p.name, COALESCE(NULLIF(p.list_price, 0), (SELECT b.sale_price FROM batches b WHERE b.product_id = p.id ORDER BY b.expiry_date DESC LIMIT 1), 0) AS price,
              (SELECT CAST(ROUND(10000 - 10000.0 * SUM(l.net_amount) / NULLIF(SUM(l.qty * l.unit_price), 0)) AS INTEGER) FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
                WHERE i.company_id = ?1 AND i.status = 'posted' AND l.product_id = p.id AND i.date >= date(?2, '-90 days')) AS recentBp
         FROM products p WHERE p.company_id = ?1 AND p.active = 1 ORDER BY p.name`,
    ).bind(co, d),
    db.prepare(`SELECT id, full_name AS name FROM employees WHERE company_id = ? AND id IN (${inList((JSON.parse(visible?.chain ?? "[]") as (string | null)[]).filter((x): x is string => !!x))})`).bind(co),
  ]);
  const quarterRes = await areaResult(db, co, emp.repId, from, qEnd);
  // What this quarter's area sold in the quarter before: the base for setting the target.
  const previousQuarter = quarterBefore(quarter), pr = quarterRange(previousQuarter);
  const previousResult = await areaResult(db, co, emp.repId, pr.from, pr.to, { from, to });
  const monthRes = month ? await areaResult(db, co, emp.repId, `${month}-01`, monthEnd(month) < d ? monthEnd(month) : d) : null;
  const names = new Map((chainNames.results as { id: string; name: string }[]).map((x) => [x.id, x.name]));
  const chain = (JSON.parse(visible?.chain ?? "[]") as (string | null)[]).map((id, i) => ({
    name: id ? names.get(id) ?? "" : null, done: visible?.status === "approved" || i < (visible?.step ?? 0), current: visible?.status === "pending" && i === visible.step,
  }));
  const role = c.get("role");
  const editable = SETTERS.includes(role) && (!visible || visible.status === "draft");
  return c.json({
    employee: { id: emp.id, name: emp.name, code: emp.code },
    quarter, from, to, month, months,
    target: visible ? { id: visible.id, status: visible.status, note: visible.note, chain } : null,
    lines: (lines.results as { productId: string; name: string; qty: number; unitValue: number; discountBp: number }[])
      .map((l) => ({ ...l, ...atRealDiscount(l, quarterRes.byProduct.find((x) => x.productId === l.productId)) })),
    products: editable ? products.results : [],
    quarterResult: quarterRes,
    previousQuarter, previousResult,
    monthResult: monthRes,
    can: { edit: editable, submit: editable && !!visible && (lines.results.length > 0), reopen: role === "owner" && visible?.status === "approved" },
  });
});

/** Save the draft target (the manager). Lines: [{ productId, qty, unitValue, discountBp }] — qty for the whole quarter, price before discount in piastres. */
targets.put("/targets/:employeeId/:quarter", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  if (!SETTERS.includes(c.get("role"))) return c.json({ error: "forbidden" }, 403);
  const quarter = c.req.param("quarter");
  if (!isQuarter(quarter)) return invalid(c, { quarter: "invalid" });
  const emp = await repEmployee(c, c.req.param("employeeId"));
  if (!emp) return c.json({ error: "not_found" }, 404);
  const body = await readJson(c);
  const raw = Array.isArray(body?.lines) ? (body!.lines as any[]) : null;
  if (!raw) return invalid(c, { lines: "required" });
  const lines = raw.filter((l) => l && typeof l.productId === "string" && Number(l.qty) > 0);
  if (lines.some((l) => !Number.isInteger(Number(l.qty)) || Number(l.qty) > 1_000_000 || !Number.isInteger(Number(l.unitValue)) || Number(l.unitValue) < 0 || Number(l.unitValue) > 100_000_000
    || !Number.isInteger(Number(l.discountBp ?? 0)) || Number(l.discountBp ?? 0) < 0 || Number(l.discountBp ?? 0) > 10_000))
    return invalid(c, { lines: "invalid_number" });
  if (new Set(lines.map((l) => l.productId)).size !== lines.length) return invalid(c, { lines: "duplicate" });
  if (lines.length) {
    const { results } = await db.prepare(`SELECT id FROM products WHERE company_id = ? AND id IN (${inList(lines.map((l) => l.productId))})`).bind(co).all();
    if (results.length !== lines.length) return invalid(c, { lines: "invalid_choice" });
  }
  const t = await loadTarget(db, co, emp.id, quarter);
  if (t && t.status !== "draft") return c.json({ error: "conflict", detail: "target_locked" }, 409);
  const me = await myEmployee(c);
  const id = t?.id ?? crypto.randomUUID();
  await db.batch([
    t
      ? db.prepare("UPDATE targets SET set_by_employee_id = ? WHERE id = ?").bind(me?.id ?? null, id)
      : db.prepare("INSERT INTO targets (id, company_id, employee_id, quarter, set_by_employee_id, created_by) VALUES (?, ?, ?, ?, ?, ?)").bind(id, co, emp.id, quarter, me?.id ?? null, c.get("user").id),
    db.prepare("DELETE FROM target_lines WHERE target_id = ?").bind(id),
    ...lines.map((l) => db.prepare("INSERT INTO target_lines (id, company_id, target_id, product_id, qty, unit_value, discount_bp) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), co, id, l.productId, Number(l.qty), Number(l.unitValue), Number(l.discountBp ?? 0))),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "targets", entityId: id, action: t ? "update" : "create", after: { quarter, lines: lines.length } }),
  ]);
  return c.json({ id });
});

/** Where a target lives (the approvals inbox links to it by id). */
targets.get("/targets-ref/:id", async (c) => {
  const t = await c.env.DB.prepare("SELECT employee_id AS employeeId, quarter FROM targets WHERE company_id = ? AND id = ?").bind(c.get("companyId"), c.req.param("id"))
    .first<{ employeeId: string; quarter: string }>();
  if (!t || !seesEmployee(c, t.employeeId)) return c.json({ error: "not_found" }, 404);
  return c.json(t);
});

/** Send the draft for approval. The owner's own targets need no approval. */
targets.post("/targets/:employeeId/:quarter/submit", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  if (!SETTERS.includes(c.get("role"))) return c.json({ error: "forbidden" }, 403);
  const emp = await repEmployee(c, c.req.param("employeeId"));
  const quarter = c.req.param("quarter");
  if (!emp || !isQuarter(quarter)) return c.json({ error: "not_found" }, 404);
  const t = await loadTarget(db, co, emp.id, quarter);
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t.status !== "draft") return c.json({ error: "conflict", detail: "target_locked" }, 409);
  const sum = await db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(${LINE_VALUE}), 0) AS value FROM target_lines l WHERE target_id = ?`).bind(t.id).first<{ n: number; value: number }>();
  if (!sum?.n) return invalid(c, { lines: "required" });
  const at = new Date().toISOString();
  const uid = c.get("user").id;
  const audit = auditStmt(db, { companyId: co, userId: uid, entity: "targets", entityId: t.id, action: "post", after: { quarter } });
  const me = await myEmployee(c);
  if (c.get("role") === "owner" || !me) {
    await db.batch([
      db.prepare("UPDATE targets SET status = 'approved', chain = '[]', step = 0, note = NULL, submitted_by = ?, submitted_at = ?, approved_at = ? WHERE id = ?").bind(uid, at, at, t.id),
      audit,
    ]);
    return c.json({ status: "approved" });
  }
  const chain = await chainAbove(db, co, me.id);
  const ap = await openApproval(db, {
    companyId: co, kind: "target", entityId: t.id, summary: `تارجت ${quarter} — ${emp.name}`, amount: sum.value,
    requesterEmployeeId: me.id, requestedBy: uid, approverEmployeeId: chain[0],
  });
  await db.batch([
    ap.stmt,
    db.prepare("UPDATE targets SET status = 'pending', chain = ?, step = 0, approval_id = ?, set_by_employee_id = ?, note = NULL, submitted_by = ?, submitted_at = ? WHERE id = ?")
      .bind(JSON.stringify(chain), ap.id, me.id, uid, at, t.id),
    audit,
  ]);
  return c.json({ status: "pending" });
});

/** The owner opens an approved target again to change it (it goes through approval again). */
targets.post("/targets/:employeeId/:quarter/reopen", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  if (c.get("role") !== "owner") return c.json({ error: "forbidden" }, 403);
  const t = await loadTarget(db, co, c.req.param("employeeId"), c.req.param("quarter"));
  if (!t || t.status !== "approved") return c.json({ error: "conflict", detail: "target_locked" }, 409);
  await db.batch([
    db.prepare("UPDATE targets SET status = 'draft', approved_at = NULL WHERE id = ?").bind(t.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "targets", entityId: t.id, action: "update", after: { reopened: true } }),
  ]);
  return c.json({ ok: true });
});
