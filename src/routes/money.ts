import { Hono, type Context } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { canSeeCost, isLimited, isoDate } from "../lib/scope";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";

// Cash book (expenses and other income), cheque follow-up, supplier bills and
// payments, and the profit & loss / cash position reports.
export const money = new Hono<AppEnv>();

const finance = requireRole("owner", "accountant");
const financeRole = requireRole("owner", "accountant", "sales_manager", "viewer");
// Company-wide money is not for a manager who sees only part of the company.
const financeRead = async (c: Parameters<typeof financeRole>[0], next: Parameters<typeof financeRole>[1]) =>
  isLimited(c) ? c.json({ error: "forbidden" }, 403) : financeRole(c, next);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"];
const MONEY_MAX = 100_000_000_00;
const todayStr = () => new Date().toISOString().slice(0, 10);
const intIn = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
const bad = (c: any, problems: { code: string }[]) => c.json({ error: "invalid", problems }, 422);
const nextNo = (series: string) => `(SELECT prefix || next_no FROM number_series WHERE company_id = ?2 AND series = '${series}')`;

function baseChecks(body: Record<string, unknown> | null) {
  const problems: { code: string }[] = [];
  const date = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!date) problems.push({ code: "bad_date" });
  else if (date > todayStr()) problems.push({ code: "future_date" });
  const method = typeof body?.method === "string" && METHODS.includes(body.method) ? body.method : null;
  if (!method) problems.push({ code: "bad_method" });
  const amount = intIn(body?.amount, 1, MONEY_MAX);
  if (!amount) problems.push({ code: "bad_amount" });
  return { problems, date: date ?? todayStr(), method, amount: amount ?? 0 };
}

async function voidDoc(c: any, table: string, entity: string, extra: D1PreparedStatement[] = []) {
  const db: D1Database = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return bad(c, [{ code: "reason_required" }]);
  const row = await db.prepare(`SELECT id, status FROM ${table} WHERE company_id = ? AND id = ?`).bind(co, c.req.param("id")).first<{ id: string; status: string }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  await db.batch([
    db.prepare(`UPDATE ${table} SET status = 'void' WHERE id = ?`).bind(row.id),
    ...extra,
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity, entityId: row.id, action: "void", after: { reason } }),
  ]);
  return c.json({ ok: true });
}

// ───────────────────────── Cash book ─────────────────────────

/** Written by payroll, an allowance, an advance or a doctor activity: its amount and date belong to that paper. */
const LINKED = `(EXISTS (SELECT 1 FROM payroll_lines x WHERE x.cash_entry_id = e.id)
  OR EXISTS (SELECT 1 FROM allowance_claims x WHERE x.company_id = e.company_id AND x.cash_entry_id = e.id)
  OR EXISTS (SELECT 1 FROM advances x WHERE x.company_id = e.company_id AND x.cash_entry_id = e.id)
  OR EXISTS (SELECT 1 FROM activities x WHERE x.company_id = e.company_id AND x.cash_entry_id = e.id)
  OR EXISTS (SELECT 1 FROM cash_transfers x WHERE x.company_id = e.company_id AND x.fee_entry_id = e.id))`;

money.get("/cash-entries", financeRead, async (c) => {
  const from = isoDate(c.req.query("from"), "2000-01-01");
  const to = isoDate(c.req.query("to"), "2999-12-31");
  const id = c.req.query("id") ?? null; // one entry, whatever its date
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.date, e.amount, e.method, e.description, e.counterparty, e.reference, e.status,
            e.category_id AS categoryId, e.rep_id AS repId, ${LINKED} AS linked,
            k.name AS category, k.flow, k.pnl_treatment AS pnlTreatment, r.name AS rep
       FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id LEFT JOIN reps r ON r.id = e.rep_id
      WHERE e.company_id = ?1 AND e.date BETWEEN ?2 AND ?3 AND (?4 IS NULL OR e.id = ?4) ORDER BY e.date DESC, e.rowid DESC LIMIT 1000`,
  )
    .bind(c.get("companyId"), from, to, id)
    .all();
  return c.json(results);
});

money.post("/cash-entries", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const { problems, date, method, amount } = baseChecks(body);
  const cat = await db.prepare("SELECT id FROM cash_categories WHERE company_id = ? AND id = ? AND active = 1").bind(co, body?.categoryId ?? "").first();
  if (!cat) problems.push({ code: "category_required" });
  const repId = typeof body?.repId === "string" && body.repId ? body.repId : null;
  if (repId && !(await db.prepare("SELECT 1 FROM reps WHERE company_id = ? AND id = ?").bind(co, repId).first())) problems.push({ code: "rep_not_found" });
  if (problems.length) return bad(c, problems);
  const id = crypto.randomUUID();
  const row = {
    id, company_id: co, date, category_id: body!.categoryId as string, description: str(body?.description, 300), amount, method,
    counterparty: str(body?.counterparty, 150), rep_id: repId, reference: str(body?.reference, 100), created_by: c.get("user").id,
  };
  const cols = Object.keys(row);
  await db.batch([
    db.prepare(`INSERT INTO cash_entries (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...cols.map((k) => (row as any)[k])),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "cash_entries", entityId: id, action: "post", after: row }),
  ]);
  return c.json({ id }, 201);
});

/** Correct a posted entry. Send only what changed; the old and new values stay in the audit log. */
money.patch("/cash-entries/:id", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = (await readJson(c)) ?? {};
  const before = await db.prepare(
    `SELECT e.id, e.status, e.date, e.category_id, e.description, e.amount, e.method, e.counterparty, e.rep_id, e.reference, ${LINKED} AS linked
       FROM cash_entries e WHERE e.company_id = ? AND e.id = ?`,
  ).bind(co, c.req.param("id")).first<{
    id: string; status: string; date: string; category_id: string; description: string | null; amount: number; method: string;
    counterparty: string | null; rep_id: string | null; reference: string | null; linked: number;
  }>();
  if (!before) return c.json({ error: "not_found" }, 404);
  if (before.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const has = (k: string) => k in body;
  const { problems, date, method, amount } = baseChecks({
    date: has("date") ? body.date : before.date, method: has("method") ? body.method : before.method, amount: has("amount") ? body.amount : before.amount,
  });
  const categoryId = has("categoryId") ? body.categoryId : before.category_id;
  if (categoryId !== before.category_id) {
    const cat = typeof categoryId === "string" && (await db.prepare("SELECT 1 FROM cash_categories WHERE company_id = ? AND id = ? AND active = 1").bind(co, categoryId).first());
    if (!cat) problems.push({ code: "category_required" });
  }
  const repId = has("repId") ? (typeof body.repId === "string" && body.repId ? body.repId : null) : before.rep_id;
  if (repId && repId !== before.rep_id && !(await db.prepare("SELECT 1 FROM reps WHERE company_id = ? AND id = ?").bind(co, repId).first())) problems.push({ code: "rep_not_found" });
  if (before.linked && (amount !== before.amount || date !== before.date)) problems.push({ code: "cash_linked" });
  if (problems.length) return bad(c, problems);
  const after = {
    date, category_id: categoryId as string, amount, method: method as string, rep_id: repId,
    description: has("description") ? str(body.description, 300) : before.description,
    counterparty: has("counterparty") ? str(body.counterparty, 150) : before.counterparty,
    reference: has("reference") ? str(body.reference, 100) : before.reference,
  };
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((k) => after[k] !== before[k]);
  if (!changed.length) return c.json({ ok: true });
  await db.batch([
    db.prepare(`UPDATE cash_entries SET ${changed.map((k) => `${k} = ?`).join(", ")} WHERE company_id = ? AND id = ? AND status = 'posted'`)
      .bind(...changed.map((k) => after[k]), co, before.id),
    auditStmt(db, {
      companyId: co, userId: c.get("user").id, entity: "cash_entries", entityId: before.id, action: "update",
      before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])),
    }),
  ]);
  return c.json({ ok: true });
});

money.post("/cash-entries/:id/void", finance, (c) => voidDoc(c, "cash_entries", "cash_entries"));

// ───────────────────────── Transfers between accounts ─────────────────────────

/** Where the company's money sits. A cheque is not an account: once cleared, its money is in the bank. */
const ACCOUNTS: Record<string, string> = { cash: "النقدي", vf_cash: "فودافون كاش", instapay: "إنستاباي", bank_transfer: "البنك" };
const TRANSFER = `SELECT x.id, x.date, x.from_method AS fromMethod, x.to_method AS toMethod, x.amount, x.notes, x.status, x.fee_entry_id AS feeEntryId,
       CASE WHEN f.status = 'posted' OR x.status = 'void' THEN f.amount END AS fee, CASE WHEN f.status = 'posted' THEN f.category_id END AS feeCategoryId
  FROM cash_transfers x LEFT JOIN cash_entries f ON f.company_id = x.company_id AND f.id = x.fee_entry_id`;
type Transfer = { id: string; date: string; fromMethod: string; toMethod: string; amount: number; notes: string | null; status: string; feeEntryId: string | null; fee: number | null; feeCategoryId: string | null };

money.get("/cash-transfers", financeRead, async (c) => {
  if (!canSeeCost(c)) return c.json({ error: "forbidden" }, 403);
  const { results } = await c.env.DB.prepare(`${TRANSFER} WHERE x.company_id = ?1 AND x.date BETWEEN ?2 AND ?3 AND (?4 IS NULL OR x.id = ?4) ORDER BY x.date DESC, x.rowid DESC LIMIT 1000`)
    .bind(c.get("companyId"), isoDate(c.req.query("from"), "2000-01-01"), isoDate(c.req.query("to"), "2999-12-31"), c.req.query("id") ?? null).all();
  return c.json(results);
});

/** Check a whole transfer (new, or an old one with the changes applied). */
async function transferIn(c: Context<AppEnv>, b: Record<string, unknown>, before?: Transfer) {
  const { problems, date, amount } = baseChecks({ date: b.date, amount: b.amount, method: "cash" });
  const from = typeof b.fromMethod === "string" && Object.hasOwn(ACCOUNTS, b.fromMethod) ? b.fromMethod : null;
  const to = typeof b.toMethod === "string" && Object.hasOwn(ACCOUNTS, b.toMethod) ? b.toMethod : null;
  if (!from || !to) problems.push({ code: "bad_method" });
  else if (from === to) problems.push({ code: "same_account" });
  const fee = b.fee == null || b.fee === 0 ? 0 : intIn(b.fee, 1, MONEY_MAX);
  if (fee === null) problems.push({ code: "bad_fee" });
  const feeCategoryId = fee && typeof b.feeCategoryId === "string" ? b.feeCategoryId : null;
  if (fee && feeCategoryId !== before?.feeCategoryId) {
    const cat = feeCategoryId && (await c.env.DB.prepare("SELECT 1 FROM cash_categories WHERE company_id = ? AND id = ? AND active = 1 AND flow = 'out'").bind(c.get("companyId"), feeCategoryId).first());
    if (!cat) problems.push({ code: "fee_category" });
  }
  return { problems, row: { date, from_method: from!, to_method: to!, amount, notes: str(b.notes, 300) }, fee: fee ?? 0, feeCategoryId };
}
const feeRow = (x: Awaited<ReturnType<typeof transferIn>>) => ({
  date: x.row.date, category_id: x.feeCategoryId!, amount: x.fee, method: x.row.from_method,
  description: `مصاريف تحويل من ${ACCOUNTS[x.row.from_method]} إلى ${ACCOUNTS[x.row.to_method]}`,
});
const insertRow = (db: D1Database, table: string, row: Record<string, string | number | null>) =>
  db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...Object.values(row));

money.post("/cash-transfers", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const x = await transferIn(c, (await readJson(c)) ?? {});
  if (x.problems.length) return bad(c, x.problems);
  const by = c.get("user").id;
  const feeId = x.fee ? crypto.randomUUID() : null;
  const row = { id: crypto.randomUUID(), company_id: co, ...x.row, fee_entry_id: feeId, created_by: by };
  await db.batch([
    ...(feeId ? [insertRow(db, "cash_entries", { id: feeId, company_id: co, ...feeRow(x), created_by: by })] : []),
    insertRow(db, "cash_transfers", row),
    auditStmt(db, { companyId: co, userId: by, entity: "cash_transfers", entityId: row.id, action: "post", after: { ...row, fee: x.fee } }),
  ]);
  return c.json({ id: row.id }, 201);
});

/** Correct a transfer. Send only what changed; its fee in the cash book follows. */
money.patch("/cash-transfers/:id", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const before = await db.prepare(`${TRANSFER} WHERE x.company_id = ? AND x.id = ?`).bind(co, c.req.param("id")).first<Transfer>();
  if (!before) return c.json({ error: "not_found" }, 404);
  if (before.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const x = await transferIn(c, { ...before, ...(await readJson(c)) }, before);
  if (x.problems.length) return bad(c, x.problems);
  const by = c.get("user").id;
  // before.fee is empty when the fee was voided on its own in the cash book: a new fee is then a new entry.
  const feeId = x.fee ? (before.fee ? before.feeEntryId! : crypto.randomUUID()) : null;
  const f = x.fee ? feeRow(x) : null;
  await db.batch([
    ...(f && !before.fee ? [insertRow(db, "cash_entries", { id: feeId, company_id: co, ...f, created_by: by })] : []),
    ...(f && before.fee
      ? [db.prepare("UPDATE cash_entries SET date = ?, category_id = ?, amount = ?, method = ?, description = ? WHERE company_id = ? AND id = ?").bind(f.date, f.category_id, f.amount, f.method, f.description, co, feeId)]
      : []),
    db.prepare("UPDATE cash_transfers SET date = ?, from_method = ?, to_method = ?, amount = ?, notes = ?, fee_entry_id = ? WHERE company_id = ? AND id = ? AND status = 'posted'")
      .bind(x.row.date, x.row.from_method, x.row.to_method, x.row.amount, x.row.notes, feeId, co, before.id),
    ...(!f && before.fee ? [db.prepare("UPDATE cash_entries SET status = 'void' WHERE company_id = ? AND id = ?").bind(co, before.feeEntryId)] : []),
    auditStmt(db, { companyId: co, userId: by, entity: "cash_transfers", entityId: before.id, action: "update", before, after: { ...x.row, fee: x.fee, fee_category_id: x.feeCategoryId } }),
  ]);
  return c.json({ ok: true });
});

money.post("/cash-transfers/:id/void", finance, (c) => voidDoc(c, "cash_transfers", "cash_transfers", [
  c.env.DB.prepare("UPDATE cash_entries SET status = 'void' WHERE company_id = ?1 AND id = (SELECT fee_entry_id FROM cash_transfers WHERE company_id = ?1 AND id = ?2)").bind(c.get("companyId"), c.req.param("id")),
]));

// ───────────────────────── Cheques ─────────────────────────

money.get("/cheques", financeRead, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.number, r.date, r.amount, r.cheque_no AS chequeNo, r.cheque_bank AS chequeBank, r.cheque_due AS chequeDue,
            r.cheque_status AS chequeStatus, cu.id AS customerId, cu.name AS customer
       FROM receipts r JOIN customers cu ON cu.id = r.customer_id
      WHERE r.company_id = ? AND r.method = 'cheque' AND r.status = 'posted'
      ORDER BY (r.cheque_status IN ('cleared','bounced')), r.cheque_due`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

const CHEQUE_NEXT: Record<string, string[]> = { received: ["deposited", "bounced"], deposited: ["cleared", "bounced"], cleared: [], bounced: [] };

/** received → deposited → cleared, or bounced (which puts the amount back on the customer). */
money.post("/receipts/:id/cheque", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const status = (await readJson(c))?.status;
  const r = await db.prepare("SELECT id, cheque_status FROM receipts WHERE company_id = ? AND id = ? AND method = 'cheque' AND status = 'posted'").bind(co, c.req.param("id")).first<{ id: string; cheque_status: string }>();
  if (!r) return c.json({ error: "not_found" }, 404);
  if (typeof status !== "string" || !CHEQUE_NEXT[r.cheque_status]?.includes(status)) return bad(c, [{ code: "bad_cheque_step" }]);
  await db.batch([
    db.prepare("UPDATE receipts SET cheque_status = ? WHERE id = ?").bind(status, r.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "receipts", entityId: r.id, action: "update", before: { chequeStatus: r.cheque_status }, after: { chequeStatus: status } }),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Supplier bills and payments ─────────────────────────

money.get("/supplier-bills", financeRead, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT b.id, b.number, b.supplier_ref AS supplierRef, b.date, b.due_date AS dueDate, b.amount, b.status, s.id AS supplierId, s.name AS supplier,
            g.number AS goodsReceipt,
            b.amount - COALESCE((SELECT SUM(a.amount) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
                                  WHERE a.bill_id = b.id AND p.status = 'posted'), 0) AS open
       FROM supplier_bills b JOIN suppliers s ON s.id = b.supplier_id LEFT JOIN goods_receipts g ON g.id = b.goods_receipt_id
      WHERE b.company_id = ? ORDER BY b.date DESC, b.rowid DESC LIMIT 500`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

money.post("/supplier-bills", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const problems: { code: string }[] = [];
  const date = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!date) problems.push({ code: "bad_date" });
  const amount = intIn(body?.amount, 1, MONEY_MAX);
  if (!amount) problems.push({ code: "bad_amount" });
  const s = await db.prepare("SELECT id, terms_days FROM suppliers WHERE company_id = ? AND id = ?").bind(co, body?.supplierId ?? "").first<{ id: string; terms_days: number | null }>();
  if (!s) problems.push({ code: "supplier_not_found" });
  if (problems.length) return bad(c, problems);
  const due = typeof body?.dueDate === "string" && ISO.test(body.dueDate) ? body.dueDate : new Date(Date.parse(date!) + (s!.terms_days ?? 0) * 86_400_000).toISOString().slice(0, 10);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO supplier_bills (id, company_id, number, supplier_ref, supplier_id, date, due_date, amount, status) VALUES (?1, ?2, ${nextNo("supplier_bill")}, ?3, ?4, ?5, ?6, ?7, 'posted')`)
      .bind(id, co, str(body?.supplierRef, 60), s!.id, date, due, amount),
    db.prepare("UPDATE number_series SET next_no = next_no + 1 WHERE company_id = ? AND series = 'supplier_bill'").bind(co),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "supplier_bills", entityId: id, action: "post", after: { amount, supplierId: s!.id } }),
  ]);
  return c.json({ id }, 201);
});

money.post("/supplier-bills/:id/void", finance, async (c) => {
  const paid = await c.env.DB.prepare(
    "SELECT 1 FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id WHERE a.bill_id = ? AND p.status = 'posted'",
  )
    .bind(c.req.param("id"))
    .first();
  if (paid) return c.json({ error: "invalid", problems: [{ code: "bill_paid" }] }, 409);
  return voidDoc(c, "supplier_bills", "supplier_bills");
});

money.get("/supplier-payments", financeRead, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.number, p.date, p.method, p.amount, p.reference, p.status, s.name AS supplier
       FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id WHERE p.company_id = ? ORDER BY p.date DESC, p.rowid DESC LIMIT 500`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

/** Pays a supplier; the payment settles their oldest open bills first. */
money.post("/supplier-payments", finance, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const { problems, date, method, amount } = baseChecks(body);
  const s = await db.prepare("SELECT id FROM suppliers WHERE company_id = ? AND id = ?").bind(co, body?.supplierId ?? "").first<{ id: string }>();
  if (!s) problems.push({ code: "supplier_not_found" });
  if (problems.length) return bad(c, problems);
  const { results: open } = await db
    .prepare(
      `SELECT b.id, b.amount - COALESCE((SELECT SUM(a.amount) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
                                          WHERE a.bill_id = b.id AND p.status = 'posted'), 0) AS open
         FROM supplier_bills b WHERE b.company_id = ? AND b.supplier_id = ? AND b.status = 'posted' ORDER BY b.date, b.rowid`,
    )
    .bind(co, s!.id)
    .all<{ id: string; open: number }>();
  let left = amount;
  const allocs: { billId: string; amount: number }[] = [];
  for (const b of open) {
    if (left <= 0) break;
    if (b.open <= 0) continue;
    const a = Math.min(left, b.open);
    allocs.push({ billId: b.id, amount: a });
    left -= a;
  }
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO supplier_payments (id, company_id, number, supplier_id, date, method, amount, reference, status) VALUES (?1, ?2, ${nextNo("supplier_payment")}, ?3, ?4, ?5, ?6, ?7, 'posted')`)
      .bind(id, co, s!.id, date, method, amount, str(body?.reference, 100)),
    db.prepare("UPDATE number_series SET next_no = next_no + 1 WHERE company_id = ? AND series = 'supplier_payment'").bind(co),
    ...allocs.map((a) => db.prepare("INSERT INTO supplier_payment_allocations (company_id, payment_id, bill_id, amount) VALUES (?, ?, ?, ?)").bind(co, id, a.billId, a.amount)),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "supplier_payments", entityId: id, action: "post", after: { amount, method, allocations: allocs.length } }),
  ]);
  return c.json({ id, allocated: amount - left }, 201);
});

money.post("/supplier-payments/:id/void", finance, (c) => voidDoc(c, "supplier_payments", "supplier_payments"));

// ───────────────────────── Reports ─────────────────────────

/** Profit & loss for a period. Costs are the batch costs frozen at sale. */
money.get("/pnl", financeRead, async (c) => {
  if (!canSeeCost(c)) return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const co = c.get("companyId");
  const from = isoDate(c.req.query("from"), `${new Date().getUTCFullYear()}-01-01`);
  const to = isoDate(c.req.query("to"), todayStr());
  const k = await db
    .prepare(
      `SELECT
        (SELECT COALESCE(SUM(subtotal),0) FROM sales_invoices WHERE company_id = ?1 AND status = 'posted' AND date BETWEEN ?2 AND ?3) AS gross_sales,
        (SELECT COALESCE(SUM(subtotal),0) FROM credit_notes WHERE company_id = ?1 AND status = 'posted' AND date BETWEEN ?2 AND ?3) AS returns,
        (SELECT COALESCE(SUM(l.qty * l.unit_cost),0) FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3) AS cogs_sales,
        (SELECT COALESCE(SUM(nl.qty * nl.unit_cost),0) FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND nl.restock = 1 AND n.date BETWEEN ?2 AND ?3) AS cogs_returns,
        (SELECT COALESCE(-SUM(l.qty * b.unit_cost),0) FROM stock_adjustment_lines l JOIN stock_adjustments a ON a.id = l.adjustment_id JOIN batches b ON b.id = l.batch_id
          WHERE a.company_id = ?1 AND a.status = 'posted' AND a.reason IN ('expired','damaged','other','count') AND a.date BETWEEN ?2 AND ?3) AS write_offs,
        (SELECT COALESCE(-SUM(l.qty * b.unit_cost),0) FROM stock_adjustment_lines l JOIN stock_adjustments a ON a.id = l.adjustment_id JOIN batches b ON b.id = l.batch_id
          WHERE a.company_id = ?1 AND a.status = 'posted' AND a.reason = 'sample' AND a.date BETWEEN ?2 AND ?3) AS samples`,
    )
    .bind(co, from, to)
    .first<Record<string, number>>();
  const { results: cats } = await db
    .prepare(
      `SELECT k.name, k.flow, k.pnl_treatment AS treatment, SUM(e.amount) AS amount FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
        WHERE e.company_id = ? AND e.status = 'posted' AND e.date BETWEEN ? AND ? AND k.pnl_treatment IN ('other_income','operating_expense')
        GROUP BY k.id ORDER BY amount DESC`,
    )
    .bind(co, from, to)
    .all<{ name: string; flow: string; treatment: string; amount: number }>();
  const netSales = k!.gross_sales - k!.returns;
  const cogs = k!.cogs_sales - k!.cogs_returns;
  const gross = netSales - cogs;
  const otherIncome = cats.filter((x) => x.treatment === "other_income").reduce((s, x) => s + x.amount, 0);
  const expenses = cats.filter((x) => x.treatment === "operating_expense");
  const opex = expenses.reduce((s, x) => s + x.amount, 0);
  const net = gross - k!.write_offs - k!.samples + otherIncome - opex;
  return c.json({
    from, to,
    grossSales: k!.gross_sales, returns: k!.returns, netSales, cogs, grossProfit: gross, grossMargin: netSales ? gross / netSales : null,
    stockWriteOffs: k!.write_offs, samplesAtCost: k!.samples,
    otherIncome: cats.filter((x) => x.treatment === "other_income"), otherIncomeTotal: otherIncome,
    expenses, expensesTotal: opex, netProfit: net, netMargin: netSales ? net / netSales : null,
  });
});

/**
 * Where the money is, from the cash start date: each account with its money in, money out and transfers.
 * Opening cash sits in cash, and cheques (paid or cleared) in the bank, so the accounts add up to the balance.
 */
money.get("/cash-position", financeRead, async (c) => {
  if (!canSeeCost(c)) return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const co = c.get("companyId");
  const comp = await db.prepare("SELECT opening_cash, COALESCE(cash_start_date, '2000-01-01') AS start FROM companies WHERE id = ?").bind(co).first<{ opening_cash: number; start: string }>();
  const { results } = await db
    .prepare(
      `SELECT CASE method WHEN 'cheque' THEN 'bank_transfer' ELSE method END AS account, SUM(inflow) AS inflow, SUM(outflow) AS outflow, SUM(moved) AS moved FROM (
         SELECT method, amount AS inflow, 0 AS outflow, 0 AS moved FROM receipts
          WHERE company_id = ?1 AND status = 'posted' AND date >= ?2 AND (method <> 'cheque' OR cheque_status = 'cleared')
         UNION ALL SELECT e.method, CASE WHEN k.flow = 'in' THEN e.amount ELSE 0 END, CASE WHEN k.flow = 'out' THEN e.amount ELSE 0 END, 0
           FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id WHERE e.company_id = ?1 AND e.status = 'posted' AND e.date >= ?2
         UNION ALL SELECT method, 0, amount, 0 FROM supplier_payments WHERE company_id = ?1 AND status = 'posted' AND date >= ?2
         UNION ALL SELECT from_method, 0, 0, -amount FROM cash_transfers WHERE company_id = ?1 AND status = 'posted' AND date >= ?2
         UNION ALL SELECT to_method, 0, 0, amount FROM cash_transfers WHERE company_id = ?1 AND status = 'posted' AND date >= ?2
       ) GROUP BY account`,
    )
    .bind(co, comp!.start)
    .all<{ account: string; inflow: number; outflow: number; moved: number }>();
  const accounts = Object.keys(ACCOUNTS).map((method) => {
    const { inflow = 0, outflow = 0, moved = 0 } = results.find((r) => r.account === method) ?? {};
    return { method, inflow, outflow, moved, balance: (method === "cash" ? comp!.opening_cash : 0) + inflow - outflow + moved };
  }).filter((a) => a.method === "cash" || a.inflow || a.outflow || a.moved);
  const chequesInHand = await db
    .prepare("SELECT COALESCE(SUM(amount),0) AS n FROM receipts WHERE company_id = ? AND status = 'posted' AND method = 'cheque' AND cheque_status IN ('received','deposited')")
    .bind(co)
    .first<{ n: number }>();
  const inflow = results.reduce((s, r) => s + r.inflow, 0);
  const outflow = results.reduce((s, r) => s + r.outflow, 0);
  return c.json({
    startDate: comp!.start, openingCash: comp!.opening_cash, accounts, inflow, outflow,
    balance: comp!.opening_cash + inflow - outflow, chequesInHand: chequesInHand?.n ?? 0,
  });
});

/**
 * Income and expenses statement (the "balance sheet" the business kept in a
 * spreadsheet): money in and money out by category, month by month, with the
 * running balance. Same rules as /cash-position: from cash_start_date, cheques
 * count once cleared, void entries never count.
 */
money.get("/cashflow", financeRead, async (c) => {
  if (!canSeeCost(c)) return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const co = c.get("companyId");
  const comp = await db.prepare("SELECT opening_cash, COALESCE(cash_start_date, '2000-01-01') AS start FROM companies WHERE id = ?").bind(co).first<{ opening_cash: number; start: string }>();
  const start = comp!.start;
  const to = isoDate(c.req.query("to"), "2999-12-31");
  const from = [isoDate(c.req.query("from"), start), start].sort()[1];

  const flows = `
    SELECT date, 'in' AS flow, '_collections' AS k, NULL AS name, amount FROM receipts
     WHERE company_id = ?1 AND status = 'posted' AND (method <> 'cheque' OR cheque_status = 'cleared')
    UNION ALL SELECT e.date, k.flow, k.id, k.name, e.amount FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
     WHERE e.company_id = ?1 AND e.status = 'posted'
    UNION ALL SELECT date, 'out', '_suppliers', NULL, amount FROM supplier_payments WHERE company_id = ?1 AND status = 'posted'`;
  const [opening, rows] = await db.batch([
    db.prepare(`SELECT COALESCE(SUM(CASE WHEN flow = 'in' THEN amount ELSE -amount END), 0) AS net FROM (${flows}) WHERE date >= ?2 AND date < ?3`).bind(co, start, from),
    db.prepare(`SELECT substr(date, 1, 7) AS month, flow, k, MAX(name) AS name, SUM(amount) AS amount FROM (${flows})
                 WHERE date BETWEEN ?2 AND ?3 GROUP BY month, flow, k ORDER BY month`).bind(co, from, to),
  ]);
  const openingBalance = comp!.opening_cash + ((opening.results[0] as { net: number })?.net ?? 0);
  type Row = { month: string; flow: "in" | "out"; k: string; name: string | null; amount: number };
  const data = rows.results as Row[];

  // Columns in a stable order: collections first, then categories by size.
  const cols = (flow: "in" | "out") => {
    const m = new Map<string, { key: string; name: string | null; total: number }>();
    for (const r of data.filter((x) => x.flow === flow)) {
      const col = m.get(r.k) ?? { key: r.k, name: r.name, total: 0 };
      col.total += r.amount;
      m.set(r.k, col);
    }
    return [...m.values()].sort((a, b) => (a.key === "_collections" ? -1 : b.key === "_collections" ? 1 : b.total - a.total));
  };
  const inCols = cols("in");
  const outCols = cols("out");

  let balance = openingBalance;
  const months = [...new Set(data.map((r) => r.month))].map((month) => {
    const cells: Record<string, number> = {};
    for (const r of data.filter((x) => x.month === month)) cells[r.k] = r.amount;
    const inflow = data.filter((x) => x.month === month && x.flow === "in").reduce((s, r) => s + r.amount, 0);
    const outflow = data.filter((x) => x.month === month && x.flow === "out").reduce((s, r) => s + r.amount, 0);
    balance += inflow - outflow;
    return { month, cells, inflow, outflow, net: inflow - outflow, balance };
  });
  const inflow = months.reduce((s, m) => s + m.inflow, 0);
  const outflow = months.reduce((s, m) => s + m.outflow, 0);
  return c.json({ from, to, startDate: start, openingBalance, inCols, outCols, months, inflow, outflow, net: inflow - outflow, closingBalance: openingBalance + inflow - outflow });
});

/** Every line behind /cashflow for the same dates and by the same rules, uncapped: the Excel export must add up to the page. */
money.get("/cashflow/lines", financeRead, async (c) => {
  if (!canSeeCost(c)) return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const co = c.get("companyId");
  const comp = await db.prepare("SELECT COALESCE(cash_start_date, '2000-01-01') AS start FROM companies WHERE id = ?").bind(co).first<{ start: string }>();
  const to = isoDate(c.req.query("to"), "2999-12-31");
  const from = [isoDate(c.req.query("from"), comp!.start), comp!.start].sort()[1];
  const { results } = await db.prepare(
    `SELECT r.date, 'in' AS flow, '_collections' AS key, NULL AS category, cu.name AS party, r.notes AS description, r.number, r.reference, r.method, rp.name AS rep, r.amount
       FROM receipts r JOIN customers cu ON cu.id = r.customer_id LEFT JOIN reps rp ON rp.id = r.rep_id
      WHERE r.company_id = ?1 AND r.status = 'posted' AND (r.method <> 'cheque' OR r.cheque_status = 'cleared') AND r.date BETWEEN ?2 AND ?3
     UNION ALL
     SELECT e.date, k.flow, k.id, k.name, e.counterparty, e.description, NULL, e.reference, e.method, rp.name, e.amount
       FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id LEFT JOIN reps rp ON rp.id = e.rep_id
      WHERE e.company_id = ?1 AND e.status = 'posted' AND e.date BETWEEN ?2 AND ?3
     UNION ALL
     SELECT p.date, 'out', '_suppliers', NULL, s.name, NULL, p.number, p.reference, p.method, NULL, p.amount
       FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.company_id = ?1 AND p.status = 'posted' AND p.date BETWEEN ?2 AND ?3
      ORDER BY 1`,
  ).bind(co, from, to).all();
  return c.json(results);
});
