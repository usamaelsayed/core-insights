import { Hono, type Context } from "hono";
import { balanceBefore } from "../lib/balance";
import { auditStmt, requireRole } from "../lib/guard";
import { customerScope } from "../lib/scope";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";
import { postingStore } from "../lib/stores";

// Data entry: sales invoices and customer receipts.
// Every posting runs as ONE D1 batch (a single transaction): the document, its
// lines, stock movements, number series and audit row land together or not at all.
export const posting = new Hono<AppEnv>();

const canInvoice = requireRole("owner", "accountant", "sales_manager");
// Medical reps only see numbers for their area; they do not post anything.
const canReceive = requireRole("owner", "accountant", "sales_manager");
const canVoid = requireRole("owner", "accountant");
const canOverrideCredit = (role: string) => role === "owner" || role === "sales_manager";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const todayStr = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const intIn = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

type Problem = { code: string; line?: number; [k: string]: unknown };

/** The customer as the poster may see it, with balance, credit settings and current rep. */
async function loadCustomer(c: Context<AppEnv>, customerId: unknown, date: string) {
  if (typeof customerId !== "string") return null;
  const scope = customerScope(c);
  return c.env.DB.prepare(
    `SELECT cu.id, cu.name, cu.code, cu.address, cu.phone, (SELECT code FROM bricks WHERE id = cu.brick_id) AS area, cu.brick_id, cu.active, vb.balance,
            COALESCE(cu.credit_limit, co.default_credit_limit) AS credit_limit,
            COALESCE(cu.terms_days, co.default_terms_days) AS terms_days,
            co.near_limit_bp, co.default_vat_bp, co.expiry_critical_days,
            (SELECT a.rep_id FROM rep_brick_assignments a WHERE a.company_id = cu.company_id AND a.brick_id = cu.brick_id
               AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to >= ?) ORDER BY a.valid_from DESC LIMIT 1) AS rep_id
       FROM customers cu JOIN companies co ON co.id = cu.company_id
       JOIN v_customer_balance vb ON vb.customer_id = cu.id
      WHERE cu.company_id = ? AND cu.id = ? AND ${scope.sql}`,
  )
    .bind(date, date, c.get("companyId"), customerId, ...scope.params)
    .first<{
      id: string; name: string; code: string; address: string | null; phone: string | null; area: string | null; brick_id: string; active: number; balance: number; credit_limit: number;
      terms_days: number; near_limit_bp: number; default_vat_bp: number; expiry_critical_days: number; rep_id: string | null;
    }>();
}


/**
 * Invoices that are really still open. Imported receipts are not linked to
 * invoices, so per-invoice "paid" is incomplete. The customer balance is the
 * truth: it is made of the NEWEST invoices (same rule as the aging report).
 * Returned oldest first, which is the order receipts settle them.
 */
async function openInvoices(db: D1Database, companyId: string, customerId: string, balance: number, withoutReceipt: string | null = null) {
  // withoutReceipt: open amounts as if that receipt's allocations did not exist (used when editing it).
  const { results } = await db
    .prepare(
      `SELECT id, number, date, dueDate, total, open FROM (
         SELECT v.invoice_id AS id, v.number, v.date, v.due_date AS dueDate, v.total,
                v.total - v.credited - v.paid
                  + COALESCE((SELECT SUM(ra.amount) FROM receipt_allocations ra WHERE ra.receipt_id = ?3 AND ra.invoice_id = v.invoice_id), 0) AS open
           FROM v_invoice_open v WHERE v.company_id = ?1 AND v.customer_id = ?2)
        WHERE open > 0
        ORDER BY date DESC, CAST(number AS INTEGER) DESC`,
    )
    .bind(companyId, customerId, withoutReceipt)
    .all<{ id: string; number: string; date: string; dueDate: string; total: number; open: number }>();
  let left = balance;
  const out: typeof results = [];
  for (const r of results) {
    if (left <= 0) break;
    const open = Math.min(r.open, left);
    out.push({ ...r, open });
    left -= open;
  }
  return out.reverse();
}

// ───────────────────────── Lookups for the entry screens ─────────────────────────

/** Products with sellable batches (in stock, not expired), FEFO order. */
posting.get("/entry/products", async (c) => {
  const co = c.get("companyId");
  const t = todayStr();
  const store = await postingStore(c, c.req.query("storeId"), ["main", "branch", "rep"]);
  if (!store) return c.json({ error: "store_not_found" }, 404);
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.name, p.name_ar AS nameAr, COALESCE(p.vat_bp, comp.default_vat_bp) AS vatBp,
            s.batch_id AS batchId, s.batch_no AS batchNo, s.expiry_date AS expiryDate, s.on_hand AS onHand, s.sale_price AS salePrice
       FROM products p JOIN companies comp ON comp.id = p.company_id
       LEFT JOIN (${storeBatchesForSql}) s ON s.product_id = p.id AND s.expiry_date > ?4
      WHERE p.company_id = ?1 AND p.active = 1
      ORDER BY p.name, s.expiry_date`,
  )
    .bind(co, store.id, c.req.query("invoiceId") ?? "", t)
    .all<{ id: string; name: string; nameAr: string | null; vatBp: number; batchId: string | null; batchNo: string; expiryDate: string; onHand: number; salePrice: number }>();
  const map = new Map<string, { id: string; name: string; nameAr: string | null; vatBp: number; onHand: number; batches: unknown[] }>();
  for (const r of results) {
    const p = map.get(r.id) ?? { id: r.id, name: r.name, nameAr: r.nameAr, vatBp: r.vatBp, onHand: 0, batches: [] };
    if (r.batchId) {
      p.onHand += r.onHand;
      p.batches.push({ id: r.batchId, batchNo: r.batchNo, expiryDate: r.expiryDate, onHand: r.onHand, salePrice: r.salePrice });
    }
    map.set(r.id, p);
  }
  return c.json([...map.values()]);
});

/** Customer facts for the entry screens: balance, limit, rep, open invoices. */
posting.get("/entry/customers/:id", async (c) => {
  const cu = await loadCustomer(c, c.req.param("id"), todayStr());
  if (!cu) return c.json({ error: "not_found" }, 404);
  const open = await openInvoices(c.env.DB, c.get("companyId"), cu.id, cu.balance);
  const rep = cu.rep_id ? await c.env.DB.prepare("SELECT name FROM reps WHERE id = ?").bind(cu.rep_id).first<{ name: string }>() : null;
  return c.json({
    id: cu.id, name: cu.name, code: cu.code, address: cu.address, phone: cu.phone, area: cu.area, balance: cu.balance, creditLimit: cu.credit_limit, termsDays: cu.terms_days,
    rep: rep?.name ?? null, openInvoices: open,
  });
});

// ───────────────────────── Sales invoices ─────────────────────────

type PlanLine = {
  productId: string; product: string; batchId: string; batchNo: string; expiryDate: string; qty: number;
  unitPrice: number; discountBp: number; vatBp: number; net: number; vat: number; unitCost: number; overrideReason: string | null;
};

/** The invoice being changed: its own stock counts as available again and its total leaves the balance. */
type Editing = { id: string; customerId: string; total: number; batches: Set<string>; allocated: number };

/**
 * Stock of one store per batch, leaving out what one invoice took (?3; '' for none),
 * so an invoice being changed can reuse its own goods.
 */
const storeBatchesForSql = `
  SELECT b.id AS batch_id, b.product_id, b.batch_no, b.expiry_date, b.unit_cost, b.sale_price, x.on_hand
    FROM (SELECT batch_id, SUM(qty) AS on_hand FROM stock_movements
           WHERE company_id = ?1 AND store_id = ?2 AND NOT (source_type = 'sales_invoice' AND source_id = ?3)
           GROUP BY batch_id HAVING SUM(qty) > 0) x JOIN batches b ON b.id = x.batch_id`;

/** Checks and prices an invoice (new or changed) without writing anything. */
async function planInvoice(c: Context<AppEnv>, body: Record<string, any> | null, dryRun: boolean, edit: Editing | null) {
  const db = c.env.DB;
  const co = c.get("companyId");
  const problems: Problem[] = [];

  const date = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!date) problems.push({ code: "bad_date" });
  else if (date > todayStr()) problems.push({ code: "future_date" });
  const d = date ?? todayStr();

  const cu = await loadCustomer(c, body?.customerId, d);
  if (!cu) problems.push({ code: "customer_not_found" });
  else if (!cu.active) problems.push({ code: "customer_inactive" });
  // The store the goods leave from: the main store, a branch, or a rep's stock.
  const store = await postingStore(c, body?.storeId, ["main", "branch", "rep"]);
  if (!store) return null;

  const rawLines = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]) : [];
  if (!rawLines.length) problems.push({ code: "no_lines" });
  if (rawLines.length > 50) problems.push({ code: "too_many_lines" });

  // Sellable stock for every product on the invoice, earliest expiry first.
  const productIds = [...new Set(rawLines.map((l) => l?.productId).filter((x): x is string => typeof x === "string"))].slice(0, 50);
  const stock = productIds.length
    ? (
        await db
          .prepare(
            `SELECT p.id AS product_id, p.name, COALESCE(p.vat_bp, comp.default_vat_bp) AS vat_bp,
                    s.batch_id, s.batch_no, s.expiry_date, s.on_hand, s.unit_cost, s.sale_price
               FROM products p JOIN companies comp ON comp.id = p.company_id
               LEFT JOIN (${storeBatchesForSql}) s ON s.product_id = p.id
              WHERE p.company_id = ?1 AND p.active = 1 AND p.id IN (${productIds.map((_, i) => `?${i + 4}`).join(",")})
              ORDER BY s.expiry_date`,
          )
          .bind(co, store.id, edit?.id ?? "", ...productIds)
          .all<{
            product_id: string; name: string; vat_bp: number; batch_id: string | null; batch_no: string; expiry_date: string;
            on_hand: number; unit_cost: number; sale_price: number;
          }>()
      ).results
    : [];
  const left = new Map(stock.filter((s) => s.batch_id).map((s) => [s.batch_id!, s.on_hand]));

  const plan: PlanLine[] = [];
  rawLines.slice(0, 50).forEach((l, i) => {
    const line = i + 1;
    const rows = stock.filter((s) => s.product_id === l?.productId);
    if (!rows.length) return problems.push({ code: "product_not_found", line });
    const qty = intIn(l.qty, 1, 1_000_000);
    if (!qty) return problems.push({ code: "bad_qty", line });
    const discountBp = l.discountBp == null ? 0 : intIn(l.discountBp, 0, 10_000);
    if (discountBp == null) return problems.push({ code: "bad_discount", line });
    const price = l.unitPrice == null ? null : intIn(l.unitPrice, 0, 1_000_000_00);
    if (l.unitPrice != null && price == null) return problems.push({ code: "bad_price", line });

    // Only unexpired batches can be sold.
    const sellable = rows.filter((s) => s.batch_id && s.expiry_date > d && (left.get(s.batch_id) ?? 0) > 0);
    const take = (s: (typeof rows)[number], q: number, reason: string | null) => {
      left.set(s.batch_id!, (left.get(s.batch_id!) ?? 0) - q);
      const unitPrice = price ?? s.sale_price;
      const net = Math.round((q * unitPrice * (10_000 - discountBp)) / 10_000);
      plan.push({
        productId: s.product_id, product: s.name, batchId: s.batch_id!, batchNo: s.batch_no, expiryDate: s.expiry_date, qty: q,
        unitPrice, discountBp, vatBp: s.vat_bp, net, vat: Math.round((net * s.vat_bp) / 10_000), unitCost: s.unit_cost, overrideReason: reason,
      });
    };

    if (typeof l.batchId === "string" && l.batchId) {
      const s = rows.find((r) => r.batch_id === l.batchId);
      if (!s) return problems.push({ code: "batch_not_found", line });
      if (s.expiry_date <= d) return problems.push({ code: "batch_expired", line, batchNo: s.batch_no });
      const avail = left.get(s.batch_id!) ?? 0;
      if (avail < qty) return problems.push({ code: "insufficient_stock", line, product: s.name, available: avail });
      const fefoFirst = sellable[0]?.batch_id;
      // Keeping the batch the invoice already went out with needs no new reason.
      const kept = !!edit?.batches.has(s.batch_id!);
      const reason = fefoFirst && fefoFirst !== s.batch_id ? str(l.overrideReason, 200) : null;
      if (fefoFirst && fefoFirst !== s.batch_id && !reason && !kept) return problems.push({ code: "override_reason_required", line, batchNo: s.batch_no });
      take(s, qty, reason);
    } else {
      const avail = sellable.reduce((sum, s) => sum + (left.get(s.batch_id!) ?? 0), 0);
      if (avail < qty) return problems.push({ code: "insufficient_stock", line, product: rows[0].name, available: avail });
      let need = qty;
      for (const s of sellable) {
        if (!need) break;
        const q = Math.min(need, left.get(s.batch_id!) ?? 0);
        if (q > 0) take(s, q, null);
        need -= q;
      }
    }
  });

  const subtotal = plan.reduce((s, l) => s + l.net, 0);
  const vatTotal = plan.reduce((s, l) => s + l.vat, 0);
  const total = subtotal + vatTotal;
  const balanceBefore = (cu?.balance ?? 0) - (edit && cu && edit.customerId === cu.id ? edit.total : 0);
  const balanceAfter = balanceBefore + total;
  if (edit && total < edit.allocated) problems.push({ code: "below_paid", paid: edit.allocated });
  const limit = cu?.credit_limit ?? 0;
  const overLimit = !!cu && total > 0 && balanceAfter > limit;
  const creditReason = str(body?.creditOverrideReason, 300);
  if (overLimit && !dryRun) {
    if (!creditReason) problems.push({ code: "credit_limit", balanceAfter, limit, canOverride: canOverrideCredit(c.get("role")) });
    else if (!canOverrideCredit(c.get("role"))) problems.push({ code: "credit_override_forbidden" });
  }
  const notes = str(body?.notes, 500);

  const critical = addDays(d, cu?.expiry_critical_days ?? 90);
  const preview = {
    customer: cu ? { id: cu.id, name: cu.name, code: cu.code } : null,
    store: { id: store.id, name: store.name, kind: store.kind },
    date: d, dueDate: addDays(d, cu?.terms_days ?? 0),
    lines: plan.map(({ unitCost, ...l }) => ({ ...l, nearExpiry: l.expiryDate <= critical })),
    subtotal, vatTotal, total,
    balanceBefore, balanceAfter, creditLimit: limit,
    creditStatus: overLimit ? "over_limit" : cu && balanceAfter > (limit * cu.near_limit_bp) / 10_000 ? "near_limit" : "ok",
    canOverrideCredit: canOverrideCredit(c.get("role")),
  };

  return { problems, preview, plan, cu, store, d, subtotal, vatTotal, total, notes, overLimit, creditReason, balanceAfter, limit };
}

posting.post("/invoices", canInvoice, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const dryRun = c.req.query("dryRun") === "1";
  const body = await readJson(c);
  const r = await planInvoice(c, body, dryRun, null);
  if (!r) return c.json({ error: "invalid", problems: [{ code: "store_not_found" }] }, 422);
  const { problems, preview, plan, cu, store, d, subtotal, vatTotal, total, notes, overLimit, creditReason, balanceAfter, limit } = r;
  // Made from a sample invoice: the sample is marked as turned into this one, once.
  const sampleId = typeof body?.sampleId === "string" && body.sampleId ? body.sampleId : null;
  if (sampleId && !dryRun) {
    const s = await db.prepare("SELECT status FROM sample_invoices WHERE company_id = ? AND id = ?").bind(co, sampleId).first<{ status: string }>();
    if (s?.status !== "open") problems.push({ code: "sample_not_open" });
  }
  if (problems.length) return c.json({ error: "invalid", problems, preview }, 422);
  if (dryRun) return c.json({ preview });

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO sales_invoices (id, company_id, number, date, due_date, customer_id, brick_id, rep_id, status,
                                     subtotal, vat_total, total, notes, created_by, posted_at, store_id, names_ar)
         VALUES (?1, ?2, (SELECT prefix || next_no FROM number_series WHERE company_id = ?2 AND series = 'invoice'),
                 ?3, ?4, ?5, ?6, ?7, 'posted', ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
      )
      .bind(id, co, d, preview.dueDate, cu!.id, cu!.brick_id, cu!.rep_id, subtotal, vatTotal, total, notes, user.id, now, store.id, body?.namesAr === true ? 1 : 0),
    db.prepare("UPDATE number_series SET next_no = next_no + 1 WHERE company_id = ? AND series = 'invoice'").bind(co),
    ...(sampleId ? [db.prepare("UPDATE sample_invoices SET status = 'converted', invoice_id = ? WHERE company_id = ? AND id = ? AND status = 'open'").bind(id, co, sampleId)] : []),
    ...plan.flatMap((l, i) => [
      db
        .prepare(
          `INSERT INTO sales_invoice_lines (id, company_id, invoice_id, line_no, product_id, batch_id, qty, unit_price, discount_bp,
                                            vat_bp, net_amount, vat_amount, unit_cost, batch_override_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), co, id, i + 1, l.productId, l.batchId, l.qty, l.unitPrice, l.discountBp, l.vatBp, l.net, l.vat, l.unitCost, l.overrideReason),
      db
        .prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'sale', 'sales_invoice', ?, ?)")
        .bind(crypto.randomUUID(), co, l.batchId, d, -l.qty, id, store.id),
    ]),
    auditStmt(db, {
      companyId: co, userId: user.id, entity: "sales_invoices", entityId: id, action: "post",
      after: { total, lines: plan.length, store: store.id, creditOverride: overLimit ? { reason: creditReason, balanceAfter, limit } : undefined },
    }),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    // Someone else sold the same stock a moment ago.
    if (String(e).includes("insufficient_stock")) return c.json({ error: "invalid", problems: [{ code: "stock_changed" }] }, 409);
    throw e;
  }
  const row = await db.prepare("SELECT number FROM sales_invoices WHERE id = ?").bind(id).first<{ number: string }>();
  return c.json({ id, number: row?.number, total }, 201);
});

/**
 * Change a posted invoice: customer, date, store, lines, notes. Keeps its number.
 * The goods it took go back to the store they left, and the new lines leave the
 * chosen store, in the same transaction. Not allowed once a return is made against
 * it, or below what receipts already paid of it.
 */
posting.put("/invoices/:id", canVoid, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const dryRun = c.req.query("dryRun") === "1";
  const inv = await db
    .prepare(
      `SELECT i.id, i.number, i.status, i.total, i.customer_id, i.store_id, i.date, i.notes,
              (SELECT COUNT(*) FROM credit_notes cn WHERE cn.company_id = i.company_id AND cn.invoice_id = i.id AND cn.status <> 'void') AS returns,
              (SELECT COALESCE(SUM(a.amount), 0) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.invoice_id = i.id AND r.status = 'posted') AS allocated
         FROM sales_invoices i WHERE i.company_id = ? AND i.id = ?`,
    )
    .bind(co, c.req.param("id"))
    .first<{ id: string; number: string; status: string; total: number; customer_id: string; store_id: string; date: string; notes: string | null; returns: number; allocated: number }>();
  if (!inv) return c.json({ error: "not_found" }, 404);
  if (inv.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  if (inv.returns) return c.json({ error: "invalid", problems: [{ code: "has_returns" }] }, 409);
  const { results: oldLines } = await db.prepare("SELECT batch_id, qty, unit_price, discount_bp FROM sales_invoice_lines WHERE invoice_id = ?").bind(inv.id)
    .all<{ batch_id: string; qty: number; unit_price: number; discount_bp: number }>();
  const edit: Editing = { id: inv.id, customerId: inv.customer_id, total: inv.total, batches: new Set(oldLines.map((l) => l.batch_id)), allocated: inv.allocated };
  const body = await readJson(c);
  const r = await planInvoice(c, body, dryRun, edit);
  if (!r) return c.json({ error: "invalid", problems: [{ code: "store_not_found" }] }, 422);
  const { problems, preview, plan, cu, store, d, subtotal, vatTotal, total, notes, overLimit, creditReason, balanceAfter, limit } = r;
  if (problems.length) return c.json({ error: "invalid", problems, preview }, 422);
  if (dryRun) return c.json({ preview });

  // What the invoice holds now, per batch and store, to put back.
  const { results: held } = await db
    .prepare("SELECT batch_id, store_id, -SUM(qty) AS qty FROM stock_movements WHERE company_id = ? AND source_type = 'sales_invoice' AND source_id = ? GROUP BY batch_id, store_id HAVING SUM(qty) <> 0")
    .bind(co, inv.id)
    .all<{ batch_id: string; store_id: string; qty: number }>();
  const move = (batch: string, qty: number, type: string, storeId: string) =>
    db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, ?, 'sales_invoice', ?, ?)")
      .bind(crypto.randomUUID(), co, batch, d, qty, type, inv.id, storeId);
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE sales_invoices SET date = ?, due_date = ?, customer_id = ?, brick_id = ?, rep_id = ?, subtotal = ?, vat_total = ?, total = ?, notes = ?, store_id = ?,
                names_ar = COALESCE(?, names_ar)
          WHERE id = ? AND status = 'posted'`,
      )
      .bind(d, preview.dueDate, cu!.id, cu!.brick_id, cu!.rep_id, subtotal, vatTotal, total, notes, store.id, typeof body?.namesAr === "boolean" ? Number(body.namesAr) : null, inv.id),
    db.prepare("DELETE FROM sales_invoice_lines WHERE invoice_id = ?").bind(inv.id),
    ...held.map((h) => move(h.batch_id, h.qty, "void", h.store_id)),
    ...plan.flatMap((l, i) => [
      db
        .prepare(
          `INSERT INTO sales_invoice_lines (id, company_id, invoice_id, line_no, product_id, batch_id, qty, unit_price, discount_bp,
                                            vat_bp, net_amount, vat_amount, unit_cost, batch_override_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(crypto.randomUUID(), co, inv.id, i + 1, l.productId, l.batchId, l.qty, l.unitPrice, l.discountBp, l.vatBp, l.net, l.vat, l.unitCost, l.overrideReason),
      move(l.batchId, -l.qty, "sale", store.id),
    ]),
    auditStmt(db, {
      companyId: co, userId: user.id, entity: "sales_invoices", entityId: inv.id, action: "update",
      before: { date: inv.date, customer: inv.customer_id, store: inv.store_id, total: inv.total, notes: inv.notes, lines: oldLines },
      after: { date: d, customer: cu!.id, store: store.id, total, notes, lines: plan.map((l) => ({ batch_id: l.batchId, qty: l.qty, unit_price: l.unitPrice, discount_bp: l.discountBp })),
               creditOverride: overLimit ? { reason: creditReason, balanceAfter, limit } : undefined },
    }),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes("insufficient_stock")) return c.json({ error: "invalid", problems: [{ code: "stock_changed" }] }, 409);
    throw e;
  }
  return c.json({ id: inv.id, number: inv.number, total });
});

posting.post("/invoices/:id/void", canVoid, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const inv = await db
    .prepare("SELECT id, number, status, total FROM sales_invoices WHERE company_id = ? AND id = ?")
    .bind(co, c.req.param("id"))
    .first<{ id: string; number: string; status: string; total: number }>();
  if (!inv) return c.json({ error: "not_found" }, 404);
  if (inv.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const linked = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM receipt_allocations a JOIN receipts r ON r.id = a.receipt_id WHERE a.invoice_id = ?1 AND r.status = 'posted')
            + (SELECT COUNT(*) FROM credit_notes WHERE invoice_id = ?1 AND status = 'posted') AS n`,
    )
    .bind(inv.id)
    .first<{ n: number }>();
  if (linked?.n) return c.json({ error: "invalid", problems: [{ code: "has_payments_or_returns" }] }, 409);

  const { results: moves } = await db
    .prepare("SELECT batch_id, date, qty, store_id FROM stock_movements WHERE company_id = ? AND source_type = 'sales_invoice' AND source_id = ?")
    .bind(co, inv.id)
    .all<{ batch_id: string; qty: number; store_id: string }>();
  const today = todayStr();
  await db.batch([
    db.prepare("UPDATE sales_invoices SET status = 'void', void_reason = ? WHERE id = ? AND status = 'posted'").bind(reason, inv.id),
    ...moves.map((m) =>
      db
        .prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'void', 'sales_invoice', ?, ?)")
        .bind(crypto.randomUUID(), co, m.batch_id, today, -m.qty, inv.id, m.store_id),
    ),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "sales_invoices", entityId: inv.id, action: "void", before: { status: "posted", total: inv.total }, after: { reason } }),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Sample invoices ─────────────────────────
// What an invoice would look like (نموذج فاتورة), for a customer who wants to see it
// before buying. Checked and priced like an invoice, but it is only a paper: own
// numbers, no stock movement, not in sales, balances or credit.

posting.post("/sample-invoices", canInvoice, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const r = await planInvoice(c, body, true, null);
  if (!r) return c.json({ error: "invalid", problems: [{ code: "store_not_found" }] }, 422);
  const { problems, preview, cu, store, d, subtotal, vatTotal, total, notes } = r;
  if (problems.length) return c.json({ error: "invalid", problems, preview }, 422);
  const id = crypto.randomUUID();
  const lines = preview.lines.map((l, i) => ({
    lineNo: i + 1, productId: l.productId, product: l.product, batchNo: l.batchNo, expiryDate: l.expiryDate,
    qty: l.qty, unitPrice: l.unitPrice, discountBp: l.discountBp, net: l.net, vat: l.vat,
  }));
  await db.batch([
    db.prepare(
      `INSERT INTO sample_invoices (id, company_id, number, date, due_date, customer_id, store_id, lines, subtotal, vat_total, total, notes, created_by, names_ar)
       VALUES (?1, ?2, (SELECT COALESCE(MAX(number), 0) + 1 FROM sample_invoices WHERE company_id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    ).bind(id, co, d, preview.dueDate, cu!.id, store.id, JSON.stringify(lines), subtotal, vatTotal, total, notes, c.get("user").id, body?.namesAr === true ? 1 : 0),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "sample_invoices", entityId: id, action: "create", after: { customer: cu!.id, total, lines: lines.length } }),
  ]);
  return c.json({ id }, 201);
});

posting.get("/sample-invoices", async (c) => {
  const scope = customerScope(c);
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.number, s.date, s.status, s.total, cu.id AS customerId, cu.name AS customer, b.code AS area, s.invoice_id AS invoiceId, i.number AS invoiceNumber
       FROM sample_invoices s JOIN customers cu ON cu.id = s.customer_id LEFT JOIN bricks b ON b.id = cu.brick_id LEFT JOIN sales_invoices i ON i.id = s.invoice_id
      WHERE s.company_id = ? AND ${scope.sql} AND (? = '' OR cu.name LIKE ? OR 'N-' || s.number = UPPER(?) OR CAST(s.number AS TEXT) = ?)
      ORDER BY s.number DESC LIMIT 500`,
  ).bind(c.get("companyId"), ...scope.params, q, `%${q}%`, q, q).all();
  return c.json(results);
});

posting.get("/sample-invoices/:id", async (c) => {
  const scope = customerScope(c);
  const s = await c.env.DB.prepare(
    `SELECT s.*, cu.name AS customer, cu.code AS customerCode, cu.address AS customerAddress, cu.phone AS customerPhone,
            b.code AS brick, t.name AS territory, rg.name AS region, i.number AS invoiceNumber,
            COALESCE(sr.name, st.name) AS store, st.kind AS storeKind,
            co.name_ar AS companyAr, co.name_en AS companyEn, co.address AS companyAddress, co.phone AS companyPhone,
            co.email AS companyEmail, co.website AS companyWebsite, co.tax_id AS companyTaxId, co.commercial_reg AS companyReg, co.brand_logo AS companyLogo
       FROM sample_invoices s JOIN customers cu ON cu.id = s.customer_id JOIN companies co ON co.id = s.company_id
       LEFT JOIN bricks b ON b.id = cu.brick_id LEFT JOIN territories t ON t.id = b.territory_id LEFT JOIN regions rg ON rg.id = t.region_id
       LEFT JOIN stores st ON st.id = s.store_id LEFT JOIN reps sr ON sr.id = st.rep_id LEFT JOIN sales_invoices i ON i.id = s.invoice_id
      WHERE s.company_id = ? AND s.id = ? AND ${scope.sql}`,
  ).bind(c.get("companyId"), c.req.param("id"), ...scope.params).first<Record<string, unknown> & { lines: string; customer_id: string; date: string; status: string; invoice_id: string | null }>();
  if (!s) return c.json({ error: "not_found" }, 404);
  const { lines, ...invoice } = s;
  const { results: names } = await c.env.DB.prepare("SELECT id, name_ar FROM products WHERE company_id = ? AND name_ar IS NOT NULL").bind(c.get("companyId")).all<{ id: string; name_ar: string }>();
  const arabic = new Map(names.map((p) => [p.id, p.name_ar]));
  const previousBalance = s.status === "void" ? null : await balanceBefore(c.env.DB, { customerId: s.customer_id, date: s.date, number: null, skipId: s.invoice_id });
  return c.json({ invoice: { ...invoice, previousBalance }, lines: (JSON.parse(lines) as { productId: string }[]).map((l) => ({ ...l, productAr: arabic.get(l.productId) ?? null })) });
});

posting.post("/sample-invoices/:id/void", canInvoice, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const scope = customerScope(c);
  const s = await db.prepare(`SELECT s.id, s.status FROM sample_invoices s JOIN customers cu ON cu.id = s.customer_id WHERE s.company_id = ? AND s.id = ? AND ${scope.sql}`)
    .bind(co, c.req.param("id"), ...scope.params).first<{ id: string; status: string }>();
  if (!s) return c.json({ error: "not_found" }, 404);
  if (s.status !== "open") return c.json({ error: "invalid", problems: [{ code: "sample_not_open" }] }, 409);
  await db.batch([
    db.prepare("UPDATE sample_invoices SET status = 'void', void_reason = ? WHERE id = ? AND status = 'open'").bind(reason, s.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "sample_invoices", entityId: s.id, action: "void", after: { reason } }),
  ]);
  return c.json({ ok: true });
});

// Which product names a paper is printed with, Arabic or the usual ones. Nothing else in it changes.
for (const [path, table] of [["invoices", "sales_invoices"], ["sample-invoices", "sample_invoices"]] as const) {
  posting.post(`/${path}/:id/names`, canInvoice, async (c) => {
    const db = c.env.DB;
    const co = c.get("companyId");
    const arabic = (await readJson(c))?.arabic;
    if (typeof arabic !== "boolean") return c.json({ error: "invalid" }, 400);
    const scope = customerScope(c);
    const doc = await db.prepare(`SELECT d.id, d.names_ar FROM ${table} d JOIN customers cu ON cu.id = d.customer_id WHERE d.company_id = ? AND d.id = ? AND ${scope.sql}`)
      .bind(co, c.req.param("id"), ...scope.params).first<{ id: string; names_ar: number }>();
    if (!doc) return c.json({ error: "not_found" }, 404);
    await db.batch([
      db.prepare(`UPDATE ${table} SET names_ar = ? WHERE company_id = ? AND id = ?`).bind(Number(arabic), co, doc.id),
      auditStmt(db, { companyId: co, userId: c.get("user").id, entity: table, entityId: doc.id, action: "update", before: { names_ar: doc.names_ar }, after: { names_ar: Number(arabic) } }),
    ]);
    return c.json({ ok: true });
  });
}

// ───────────────────────── Receipts ─────────────────────────

const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"];

posting.post("/receipts", canReceive, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const body = await readJson(c);
  const problems: Problem[] = [];

  const date = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!date) problems.push({ code: "bad_date" });
  else if (date > todayStr()) problems.push({ code: "future_date" });
  const d = date ?? todayStr();
  const cu = await loadCustomer(c, body?.customerId, d);
  if (!cu) problems.push({ code: "customer_not_found" });
  const method = typeof body?.method === "string" && METHODS.includes(body.method) ? body.method : null;
  if (!method) problems.push({ code: "bad_method" });
  const amount = intIn(body?.amount, 1, 100_000_000_00);
  if (!amount) problems.push({ code: "bad_amount" });
  const reference = str(body?.reference, 100);
  const notes = str(body?.notes, 500);
  let cheque: { no: string; bank: string | null; due: string } | null = null;
  if (method === "cheque") {
    const no = str(body?.chequeNo, 50);
    const due = typeof body?.chequeDue === "string" && ISO.test(body.chequeDue) ? body.chequeDue : null;
    if (!no) problems.push({ code: "cheque_no_required" });
    if (!due) problems.push({ code: "cheque_due_required" });
    if (no && due) cheque = { no, bank: str(body?.chequeBank, 100), due };
  }
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  // Settle the oldest open invoices first (the same rule the aging report uses).
  const allocations: { invoiceId: string; amount: number }[] = [];
  if (body?.allocate !== "none") {
    const open = await openInvoices(db, co, cu!.id, cu!.balance);
    let left = amount!;
    for (const o of open) {
      if (!left) break;
      const a = Math.min(left, o.open);
      allocations.push({ invoiceId: o.id, amount: a });
      left -= a;
    }
  }

  const id = crypto.randomUUID();
  const collectedBy = c.get("role") === "rep" ? c.get("repId") : null;
  await db.batch([
    db
      .prepare(
        `INSERT INTO receipts (id, company_id, number, date, customer_id, method, amount, reference, collected_by, rep_id,
                               cheque_no, cheque_bank, cheque_due, cheque_status, status, notes, created_by)
         VALUES (?1, ?2, (SELECT prefix || next_no FROM number_series WHERE company_id = ?2 AND series = 'receipt'),
                 ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'posted', ?14, ?15)`,
      )
      .bind(id, co, d, cu!.id, method, amount, reference, collectedBy, cu!.rep_id, cheque?.no ?? null, cheque?.bank ?? null, cheque?.due ?? null,
        cheque ? "received" : null, notes, user.id),
    db.prepare("UPDATE number_series SET next_no = next_no + 1 WHERE company_id = ? AND series = 'receipt'").bind(co),
    ...allocations.map((a) =>
      db.prepare("INSERT INTO receipt_allocations (company_id, receipt_id, invoice_id, amount) VALUES (?, ?, ?, ?)").bind(co, id, a.invoiceId, a.amount),
    ),
    auditStmt(db, { companyId: co, userId: user.id, entity: "receipts", entityId: id, action: "post", after: { amount, method, allocations: allocations.length } }),
  ]);
  const row = await db.prepare("SELECT number FROM receipts WHERE id = ?").bind(id).first<{ number: string }>();
  return c.json({ id, number: row?.number, amount, allocated: allocations.reduce((s, a) => s + a.amount, 0) }, 201);
});

/** One receipt as the edit screen needs it. */
posting.get("/receipts/:id", async (c) => {
  const scope = customerScope(c);
  const r = await c.env.DB.prepare(
    `SELECT r.id, r.number, r.date, r.customer_id AS customerId, r.method, r.amount, r.reference, r.notes, r.status,
            r.cheque_no AS chequeNo, r.cheque_bank AS chequeBank, r.cheque_due AS chequeDue, r.cheque_status AS chequeStatus,
            (SELECT COUNT(*) FROM receipt_allocations ra WHERE ra.receipt_id = r.id) AS allocations
       FROM receipts r JOIN customers cu ON cu.id = r.customer_id
      WHERE r.company_id = ? AND r.id = ? AND ${scope.sql}`,
  )
    .bind(c.get("companyId"), c.req.param("id"), ...scope.params)
    .first();
  return r ? c.json(r) : c.json({ error: "not_found" }, 404);
});

/**
 * Correct a posted receipt: date, customer, method, amount, reference, notes,
 * cheque details. The number stays. If the amount or customer changes, its
 * invoice allocations are redone oldest-first (unless it was never allocated).
 * A cheque already deposited, cleared or bounced keeps its amount and method.
 */
posting.patch("/receipts/:id", canVoid, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const old = await db
    .prepare(
      `SELECT r.*, (SELECT COUNT(*) FROM receipt_allocations ra WHERE ra.receipt_id = r.id) AS alloc_count
         FROM receipts r WHERE r.company_id = ? AND r.id = ?`,
    )
    .bind(co, c.req.param("id"))
    .first<{
      id: string; status: string; date: string; customer_id: string; method: string; amount: number; reference: string | null; notes: string | null;
      cheque_no: string | null; cheque_bank: string | null; cheque_due: string | null; cheque_status: string | null; alloc_count: number;
    }>();
  if (!old) return c.json({ error: "not_found" }, 404);
  if (old.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const problems: Problem[] = [];

  const has = (k: string) => body != null && k in body;
  const date = has("date") ? (typeof body!.date === "string" && ISO.test(body!.date) ? body!.date : null) : old.date;
  if (!date) problems.push({ code: "bad_date" });
  else if (date > todayStr()) problems.push({ code: "future_date" });
  const cu = await loadCustomer(c, has("customerId") ? body!.customerId : old.customer_id, date ?? old.date);
  if (!cu) problems.push({ code: "customer_not_found" });
  const method = has("method") ? (typeof body!.method === "string" && METHODS.includes(body!.method) ? body!.method : null) : old.method;
  if (!method) problems.push({ code: "bad_method" });
  const amount = has("amount") ? intIn(body!.amount, 1, 100_000_000_00) : old.amount;
  if (!amount) problems.push({ code: "bad_amount" });
  const reference = has("reference") ? str(body!.reference, 100) : old.reference;
  const notes = has("notes") ? str(body!.notes, 500) : old.notes;
  let cheque: { no: string; bank: string | null; due: string } | null = null;
  if (method === "cheque") {
    const no = has("chequeNo") ? str(body!.chequeNo, 50) : old.cheque_no;
    const due = has("chequeDue") ? (typeof body!.chequeDue === "string" && ISO.test(body!.chequeDue) ? body!.chequeDue : null) : old.cheque_due;
    if (!no) problems.push({ code: "cheque_no_required" });
    if (!due) problems.push({ code: "cheque_due_required" });
    if (no && due) cheque = { no, bank: has("chequeBank") ? str(body!.chequeBank, 100) : old.cheque_bank, due };
  }
  // A cheque already in the bank: money and method are settled there.
  if (old.method === "cheque" && old.cheque_status && old.cheque_status !== "received"
    && (amount !== old.amount || method !== "cheque" || cheque?.no !== old.cheque_no || cheque?.due !== old.cheque_due)) {
    problems.push({ code: "cheque_in_process" });
  }
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const id = old.id;
  const reallocate = old.alloc_count > 0 && (amount !== old.amount || cu!.id !== old.customer_id);
  const allocations: { invoiceId: string; amount: number }[] = [];
  if (reallocate) {
    const balance = cu!.balance + (cu!.id === old.customer_id ? old.amount : 0);
    const open = await openInvoices(db, co, cu!.id, balance, id);
    let left = amount!;
    for (const o of open) {
      if (!left) break;
      const a = Math.min(left, o.open);
      allocations.push({ invoiceId: o.id, amount: a });
      left -= a;
    }
  }
  const after = {
    date, customer_id: cu!.id, method, amount, reference, notes,
    cheque_no: cheque?.no ?? null, cheque_bank: cheque?.bank ?? null, cheque_due: cheque?.due ?? null,
    cheque_status: cheque ? (old.method === "cheque" ? old.cheque_status : "received") : null,
  };
  await db.batch([
    db
      .prepare(
        `UPDATE receipts SET date = ?, customer_id = ?, method = ?, amount = ?, reference = ?, notes = ?, rep_id = ?,
                cheque_no = ?, cheque_bank = ?, cheque_due = ?, cheque_status = ?
          WHERE id = ? AND company_id = ? AND status = 'posted'`,
      )
      .bind(date, cu!.id, method, amount, reference, notes, cu!.rep_id, after.cheque_no, after.cheque_bank, after.cheque_due, after.cheque_status, id, co),
    ...(reallocate
      ? [
          db.prepare("DELETE FROM receipt_allocations WHERE company_id = ? AND receipt_id = ?").bind(co, id),
          ...allocations.map((a) =>
            db.prepare("INSERT INTO receipt_allocations (company_id, receipt_id, invoice_id, amount) VALUES (?, ?, ?, ?)").bind(co, id, a.invoiceId, a.amount),
          ),
        ]
      : []),
    auditStmt(db, {
      companyId: co, userId: c.get("user").id, entity: "receipts", entityId: id, action: "update",
      before: { date: old.date, customer_id: old.customer_id, method: old.method, amount: old.amount, reference: old.reference, notes: old.notes, cheque_no: old.cheque_no, cheque_due: old.cheque_due },
      after: { ...after, reallocated: reallocate ? allocations.length : undefined },
    }),
  ]);
  return c.json({ ok: true, reallocated: reallocate });
});

posting.post("/receipts/:id/void", canVoid, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const r = await db
    .prepare("SELECT id, status, amount FROM receipts WHERE company_id = ? AND id = ?")
    .bind(co, c.req.param("id"))
    .first<{ id: string; status: string; amount: number }>();
  if (!r) return c.json({ error: "not_found" }, 404);
  if (r.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  await db.batch([
    db.prepare("UPDATE receipts SET status = 'void', void_reason = ? WHERE id = ? AND status = 'posted'").bind(reason, r.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "receipts", entityId: r.id, action: "void", before: { status: "posted", amount: r.amount }, after: { reason } }),
  ]);
  return c.json({ ok: true });
});
