import { Hono, type Context } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { customerScope } from "../lib/scope";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";
import { postingStore } from "../lib/stores";

// Stock in (goods receipts → batches), stock adjustments (write-offs, samples,
// counts) and customer returns (credit notes). Each posting is one D1 batch.
export const stock = new Hono<AppEnv>();

const stockAdmin = requireRole("owner", "accountant", "warehouse");
const returnsAdmin = requireRole("owner", "accountant", "sales_manager");
const voider = requireRole("owner", "accountant");
const staff = requireRole("owner", "accountant", "sales_manager", "warehouse", "viewer"); // not reps: these show cost

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const todayStr = () => new Date().toISOString().slice(0, 10);
const intIn = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
type Problem = { code: string; line?: number; [k: string]: unknown };
const MONEY_MAX = 100_000_000_00;

const nextNo = (series: string) => `(SELECT prefix || next_no FROM number_series WHERE company_id = ?2 AND series = '${series}')`;
const bump = (db: D1Database, co: string, series: string) =>
  db.prepare("UPDATE number_series SET next_no = next_no + 1 WHERE company_id = ? AND series = ?").bind(co, series);

function checkDate(body: Record<string, unknown> | null, problems: Problem[]) {
  const d = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!d) problems.push({ code: "bad_date" });
  else if (d > todayStr()) problems.push({ code: "future_date" });
  return d ?? todayStr();
}

async function runBatch(c: any, stmts: D1PreparedStatement[]) {
  try {
    await c.env.DB.batch(stmts);
    return null;
  } catch (e) {
    if (String(e).includes("insufficient_stock")) return c.json({ error: "invalid", problems: [{ code: "stock_changed" }] }, 409);
    throw e;
  }
}

// ───────────────────────── Goods receipts (stock in) ─────────────────────────

stock.get("/goods-receipts", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT g.id, g.number, g.date, g.status, g.is_opening AS isOpening, g.notes, s.name AS supplier,
            (SELECT COUNT(DISTINCT m.batch_id) FROM stock_movements m WHERE m.source_type = 'goods_receipt' AND m.source_id = g.id AND m.type = 'receipt') AS batches,
            (SELECT COALESCE(SUM(m.qty), 0) FROM stock_movements m WHERE m.source_type = 'goods_receipt' AND m.source_id = g.id AND m.type = 'receipt') AS units,
            (SELECT COALESCE(SUM(m.qty * b.unit_cost), 0) FROM stock_movements m JOIN batches b ON b.id = m.batch_id
              WHERE m.source_type = 'goods_receipt' AND m.source_id = g.id AND m.type = 'receipt') AS value
       FROM goods_receipts g LEFT JOIN suppliers s ON s.id = g.supplier_id
      WHERE g.company_id = ? ORDER BY g.date DESC, g.rowid DESC LIMIT 500`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

stock.get("/goods-receipts/:id", staff, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const g = await db
    .prepare(
      `SELECT g.*, s.name AS supplier, (SELECT number FROM supplier_bills sb WHERE sb.goods_receipt_id = g.id AND sb.status = 'posted') AS billNumber,
              (SELECT supplier_ref FROM supplier_bills sb WHERE sb.goods_receipt_id = g.id AND sb.status = 'posted') AS billRef
         FROM goods_receipts g LEFT JOIN suppliers s ON s.id = g.supplier_id WHERE g.company_id = ? AND g.id = ?`,
    )
    .bind(co, c.req.param("id"))
    .first();
  if (!g) return c.json({ error: "not_found" }, 404);
  const { results: lines } = await db
    .prepare(
      `SELECT b.product_id AS productId, b.id AS batchId, p.name AS product, b.batch_no AS batchNo, b.expiry_date AS expiryDate, m.qty, b.unit_cost AS unitCost, b.sale_price AS salePrice
         FROM stock_movements m JOIN batches b ON b.id = m.batch_id JOIN products p ON p.id = b.product_id
        WHERE m.company_id = ? AND m.source_type = 'goods_receipt' AND m.source_id = ? AND m.type = 'receipt' ORDER BY p.name`,
    )
    .bind(co, c.req.param("id"))
    .all();
  return c.json({ receipt: g, lines });
});

/**
 * Receive stock. Each line creates a batch (or adds to an existing batch with
 * the same cost and price). With a supplier, a supplier bill can be raised at the
 * same time for the stock's cost.
 */
stock.post("/goods-receipts", stockAdmin, (c) => receiveStock(c, null));

type OldReceipt = { id: string; number: string; reason: string; moves: { batch_id: string; date: string; qty: number; store_id: string }[] };

/**
 * Post a receipt, or (with `old`) post its corrected copy and reverse the old one in
 * the same batch. The new stock goes in before the old comes out, so a receipt that
 * was partly sold can still be corrected as long as what was sold stays covered.
 */
async function receiveStock(c: Context<AppEnv>, old: OldReceipt | null) {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const body = await readJson(c);
  const problems: Problem[] = [];
  const date = checkDate(body, problems);
  const supplierId = typeof body?.supplierId === "string" && body.supplierId ? body.supplierId : null;
  // New stock arrives in the main store or a branch.
  const store = await postingStore(c, body?.storeId, ["main", "branch"]);
  if (!store) problems.push({ code: "store_not_found" });
  const supplier = supplierId
    ? await db.prepare("SELECT id, terms_days FROM suppliers WHERE company_id = ? AND id = ?").bind(co, supplierId).first<{ id: string; terms_days: number | null }>()
    : null;
  if (supplierId && !supplier) problems.push({ code: "supplier_not_found" });
  const notes = str(body?.notes, 500);
  const raw = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]).slice(0, 50) : [];
  if (!raw.length) problems.push({ code: "no_lines" });

  const productIds = [...new Set(raw.map((l) => l?.productId).filter((x): x is string => typeof x === "string"))];
  const products = productIds.length
    ? (await db.prepare(`SELECT id, name FROM products WHERE company_id = ? AND id IN (${productIds.map(() => "?").join(",")})`).bind(co, ...productIds).all<{ id: string; name: string }>()).results
    : [];
  const existing = productIds.length
    ? (await db.prepare(`SELECT id, product_id, batch_no, unit_cost, sale_price, expiry_date FROM batches WHERE company_id = ? AND product_id IN (${productIds.map(() => "?").join(",")})`).bind(co, ...productIds).all<{ id: string; product_id: string; batch_no: string; unit_cost: number; sale_price: number; expiry_date: string }>()).results
    : [];

  // Correcting: which of the old batches are also used elsewhere, so their details cannot all change.
  const oldIds = [...new Set(old?.moves.map((m) => m.batch_id) ?? [])];
  const marks = oldIds.map(() => "?").join(",");
  const shared = new Set<string>(); // another receipt also added to this batch
  const costed = new Set<string>(); // its cost is already frozen in invoices, returns or adjustments
  if (old && oldIds.length) {
    const { results } = await db
      .prepare(`SELECT DISTINCT m.batch_id, m.source_type FROM stock_movements m
                 WHERE m.company_id = ? AND m.batch_id IN (${marks}) AND m.source_id <> ? AND m.source_type <> 'stock_transfer'
                   AND NOT (m.source_type = 'goods_receipt' AND EXISTS (SELECT 1 FROM goods_receipts x WHERE x.id = m.source_id AND x.status = 'void'))`)
      .bind(co, ...oldIds, old.id)
      .all<{ batch_id: string; source_type: string }>();
    for (const r of results) (r.source_type === "goods_receipt" ? shared : costed).add(r.batch_id);
  }

  type L = { productId: string; batchId: string; isNew: boolean; fixed?: boolean; batchNo: string; expiry: string; qty: number; unitCost: number; salePrice: number };
  const lines: L[] = [];
  const seen = new Set<string>();
  const usedOwn = new Set<string>();
  raw.forEach((l, i) => {
    const line = i + 1;
    if (!products.some((p) => p.id === l?.productId)) return problems.push({ code: "product_not_found", line });
    const batchNo = str(l.batchNo, 40);
    const expiry = typeof l.expiryDate === "string" && ISO.test(l.expiryDate) ? l.expiryDate : null;
    const qty = intIn(l.qty, 1, 10_000_000);
    const unitCost = intIn(l.unitCost, 0, MONEY_MAX);
    const salePrice = intIn(l.salePrice, 0, MONEY_MAX);
    if (!batchNo) return problems.push({ code: "batch_no_required", line });
    if (!qty) return problems.push({ code: "bad_qty", line });
    const key = `${l.productId}|${batchNo.toLowerCase()}`;
    if (seen.has(key)) return problems.push({ code: "duplicate_batch", line, batchNo });
    seen.add(key);
    const named = existing.find((b) => b.product_id === l.productId && b.batch_no.toLowerCase() === batchNo.toLowerCase());
    // Correcting: the line keeps its batch (so past sales stay attached) even if the number was mistyped.
    const own = old ? existing.find((b) => b.id === l.batchId && b.product_id === l.productId && oldIds.includes(b.id)) ?? (named && oldIds.includes(named.id) ? named : undefined) : undefined;
    if (own) {
      if (named && named.id !== own.id) return problems.push({ code: "batch_exists_different", line, batchNo });
      if (usedOwn.has(own.id)) return problems.push({ code: "duplicate_batch", line, batchNo });
      usedOwn.add(own.id);
      const next = { batchNo, expiry: expiry ?? own.expiry_date, unitCost: unitCost ?? own.unit_cost, salePrice: salePrice ?? own.sale_price };
      const changed = next.batchNo !== own.batch_no || next.expiry !== own.expiry_date || next.unitCost !== own.unit_cost || next.salePrice !== own.sale_price;
      if (changed && shared.has(own.id)) return problems.push({ code: "batch_shared", line, batchNo });
      if (next.unitCost !== own.unit_cost && costed.has(own.id)) return problems.push({ code: "batch_cost_used", line, batchNo });
      if (next.expiry !== own.expiry_date && next.expiry <= date) return problems.push({ code: "already_expired", line });
      lines.push({ productId: own.product_id, batchId: own.id, isNew: false, fixed: true, ...next, qty });
      return;
    }
    const ex = named;
    if (ex) {
      // Receiving more of a batch we already have: cost, price and expiry must match.
      if ((unitCost != null && unitCost !== ex.unit_cost) || (salePrice != null && salePrice !== ex.sale_price) || (expiry && expiry !== ex.expiry_date))
        return problems.push({ code: "batch_exists_different", line, batchNo });
      lines.push({ productId: ex.product_id, batchId: ex.id, isNew: false, batchNo, expiry: ex.expiry_date, qty, unitCost: ex.unit_cost, salePrice: ex.sale_price });
    } else {
      if (!expiry) return problems.push({ code: "expiry_required", line });
      if (expiry <= date) return problems.push({ code: "already_expired", line });
      if (unitCost == null) return problems.push({ code: "cost_required", line });
      if (salePrice == null) return problems.push({ code: "price_required", line });
      lines.push({ productId: l.productId as string, batchId: crypto.randomUUID(), isNew: true, batchNo, expiry, qty, unitCost, salePrice });
    }
  });

  const value = lines.reduce((s, l) => s + l.qty * l.unitCost, 0);
  const wantBill = !!supplier && body?.createBill === true && value > 0;
  const supplierRef = str(body?.supplierRef, 60);
  const oldQty = (batchId: string) => old?.moves.filter((m) => m.batch_id === batchId).reduce((s, m) => s + m.qty, 0) ?? 0;
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const id = crypto.randomUUID();
  const billId = crypto.randomUUID();
  const dueDate = new Date(Date.parse(date) + (supplier?.terms_days ?? 0) * 86_400_000).toISOString().slice(0, 10);
  const stmts: D1PreparedStatement[] = [
    db.prepare(`INSERT INTO goods_receipts (id, company_id, number, date, supplier_id, is_opening, status, notes, created_by, store_id) VALUES (?1, ?2, ${nextNo("goods_receipt")}, ?3, ?4, ?5, 'posted', ?6, ?7, ?8)`)
      .bind(id, co, date, supplier?.id ?? null, supplier ? 0 : 1, old ? [notes, `تصحيح ${old.number}`].filter(Boolean).join(" | ") : notes, user.id, store!.id),
    bump(db, co, "goods_receipt"),
    ...lines.flatMap((l) => [
      l.isNew
        ? db.prepare("INSERT INTO batches (id, company_id, product_id, batch_no, expiry_date, unit_cost, sale_price, goods_receipt_id, qty_received) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(l.batchId, co, l.productId, l.batchNo, l.expiry, l.unitCost, l.salePrice, id, l.qty)
        : l.fixed
          ? db.prepare(`UPDATE batches SET batch_no = ?, expiry_date = ?, unit_cost = ?, sale_price = ?, qty_received = MAX(1, qty_received + ?),
                                goods_receipt_id = CASE WHEN goods_receipt_id = ? THEN ? ELSE goods_receipt_id END WHERE id = ? AND company_id = ?`)
              .bind(l.batchNo, l.expiry, l.unitCost, l.salePrice, l.qty - oldQty(l.batchId), old!.id, id, l.batchId, co)
          : db.prepare("UPDATE batches SET qty_received = qty_received + ? WHERE id = ?").bind(l.qty, l.batchId),
      db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'receipt', 'goods_receipt', ?, ?)")
        .bind(crypto.randomUUID(), co, l.batchId, date, l.qty, id, store!.id),
    ]),
    // The old receipt leaves on its own dates, so stock history reads as if it was right from the start.
    ...(old
      ? [
          db.prepare("UPDATE goods_receipts SET status = 'void', notes = COALESCE(notes || ' | ', '') || ? WHERE id = ?").bind(`تم التصحيح: ${old.reason}`, old.id),
          db.prepare("UPDATE supplier_bills SET status = 'void' WHERE goods_receipt_id = ? AND status = 'posted'").bind(old.id),
          ...old.moves.map((m) =>
            db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'void', 'goods_receipt', ?, ?)")
              .bind(crypto.randomUUID(), co, m.batch_id, m.date, -m.qty, old.id, m.store_id)),
          auditStmt(db, {
            companyId: co, userId: user.id, entity: "goods_receipts", entityId: old.id, action: "void",
            before: { batches: existing.filter((b) => oldIds.includes(b.id)).map((b) => ({ id: b.id, batchNo: b.batch_no, expiry: b.expiry_date, cost: b.unit_cost, price: b.sale_price, qty: oldQty(b.id) })) },
            after: { reason: old.reason, correctedBy: id },
          }),
        ]
      : []),
    ...(wantBill
      ? [
          db.prepare(`INSERT INTO supplier_bills (id, company_id, number, supplier_ref, supplier_id, goods_receipt_id, date, due_date, amount, status) VALUES (?1, ?2, ${nextNo("supplier_bill")}, ?3, ?4, ?5, ?6, ?7, ?8, 'posted')`)
            .bind(billId, co, supplierRef, supplier!.id, id, date, dueDate, value),
          bump(db, co, "supplier_bill"),
        ]
      : []),
    auditStmt(db, { companyId: co, userId: user.id, entity: "goods_receipts", entityId: id, action: "post", after: { lines: lines.length, value, bill: wantBill } }),
  ];
  const fail = await runBatch(c, stmts);
  if (fail) return old ? c.json({ error: "invalid", problems: [{ code: "correct_below_sold" }] }, 409) : fail;
  const row = await db.prepare("SELECT number FROM goods_receipts WHERE id = ?").bind(id).first<{ number: string }>();
  return c.json({ id, number: row?.number, value }, 201);
}

/** Correct a posted receipt in one step: the old one is voided and the corrected copy gets a new number. */
stock.post("/goods-receipts/:id/correct", voider, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 422);
  const g = await db.prepare("SELECT id, number, status FROM goods_receipts WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; number: string; status: string }>();
  if (!g) return c.json({ error: "not_found" }, 404);
  if (g.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  if (await billPaid(db, g.id)) return c.json({ error: "invalid", problems: [{ code: "bill_paid" }] }, 409);
  const { results: moves } = await db
    .prepare("SELECT batch_id, date, qty, store_id FROM stock_movements WHERE company_id = ? AND source_type = 'goods_receipt' AND source_id = ?")
    .bind(co, g.id)
    .all<OldReceipt["moves"][number]>();
  return receiveStock(c, { id: g.id, number: g.number, reason, moves });
});

/** Correct a batch's number only (Excel drops leading zeros: 001 arrives as 1). Every document reads it from the batch. */
stock.post("/batches/:id/number", voider, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const batchNo = str((await readJson(c))?.batchNo, 40);
  if (!batchNo) return c.json({ error: "invalid", problems: [{ code: "batch_number_empty" }] }, 422);
  const b = await db.prepare("SELECT id, product_id, batch_no FROM batches WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; product_id: string; batch_no: string }>();
  if (!b) return c.json({ error: "not_found" }, 404);
  if (b.batch_no === batchNo) return c.json({ id: b.id, batchNo });
  const taken = await db.prepare("SELECT 1 FROM batches WHERE company_id = ? AND product_id = ? AND id <> ? AND LOWER(batch_no) = LOWER(?)").bind(co, b.product_id, b.id, batchNo).first();
  if (taken) return c.json({ error: "invalid", problems: [{ code: "batch_number_taken", batchNo }] }, 409);
  await db.batch([
    db.prepare("UPDATE batches SET batch_no = ? WHERE company_id = ? AND id = ?").bind(batchNo, co, b.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "batches", entityId: b.id, action: "update", before: { batchNo: b.batch_no }, after: { batchNo } }),
  ]);
  return c.json({ id: b.id, batchNo });
});

const billPaid = (db: D1Database, receiptId: string) =>
  db
    .prepare("SELECT 1 FROM supplier_bills b JOIN supplier_payment_allocations a ON a.bill_id = b.id JOIN supplier_payments p ON p.id = a.payment_id WHERE b.goods_receipt_id = ? AND b.status = 'posted' AND p.status = 'posted'")
    .bind(receiptId)
    .first();

stock.post("/goods-receipts/:id/void", voider, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const g = await db.prepare("SELECT id, status FROM goods_receipts WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; status: string }>();
  if (!g) return c.json({ error: "not_found" }, 404);
  if (g.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  if (await billPaid(db, g.id)) return c.json({ error: "invalid", problems: [{ code: "bill_paid" }] }, 409);
  const { results: moves } = await db
    .prepare("SELECT batch_id, qty, store_id FROM stock_movements WHERE company_id = ? AND source_type = 'goods_receipt' AND source_id = ?")
    .bind(co, g.id)
    .all<{ batch_id: string; qty: number; store_id: string }>();
  // Reversing fails (stock_never_negative) if the stock has already been sold.
  const fail = await runBatch(c, [
    db.prepare("UPDATE goods_receipts SET status = 'void', notes = COALESCE(notes || ' | ', '') || ? WHERE id = ?").bind(`Void: ${reason}`, g.id),
    db.prepare("UPDATE supplier_bills SET status = 'void' WHERE goods_receipt_id = ? AND status = 'posted'").bind(g.id),
    ...moves.map((m) => db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'void', 'goods_receipt', ?, ?)").bind(crypto.randomUUID(), co, m.batch_id, todayStr(), -m.qty, g.id, m.store_id)),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "goods_receipts", entityId: g.id, action: "void", after: { reason } }),
  ]);
  if (fail) return c.json({ error: "invalid", problems: [{ code: "stock_already_used" }] }, 409);
  return c.json({ ok: true });
});

// ───────────────────────── Stock adjustments ─────────────────────────

const ADJ_REASONS = ["expired", "damaged", "sample", "count", "other"];

stock.get("/adjustments", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.number, a.date, a.reason, a.status, a.notes, r.name AS rep,
            (SELECT SUM(l.qty) FROM stock_adjustment_lines l WHERE l.adjustment_id = a.id) AS units,
            (SELECT SUM(l.qty * b.unit_cost) FROM stock_adjustment_lines l JOIN batches b ON b.id = l.batch_id WHERE l.adjustment_id = a.id) AS value,
            (SELECT GROUP_CONCAT(p.name || ' ' || b.batch_no || ' (' || l.qty || ')', ', ') FROM stock_adjustment_lines l
               JOIN batches b ON b.id = l.batch_id JOIN products p ON p.id = b.product_id WHERE l.adjustment_id = a.id) AS detail
       FROM stock_adjustments a LEFT JOIN reps r ON r.id = a.rep_id
      WHERE a.company_id = ? ORDER BY a.date DESC, a.rowid DESC LIMIT 500`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

stock.post("/adjustments", stockAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const body = await readJson(c);
  const problems: Problem[] = [];
  const date = checkDate(body, problems);
  const reason = typeof body?.reason === "string" && ADJ_REASONS.includes(body.reason) ? body.reason : null;
  if (!reason) problems.push({ code: "bad_reason" });
  const repId = typeof body?.repId === "string" && body.repId ? body.repId : null;
  if (reason === "sample" && !repId) problems.push({ code: "rep_required" });
  if (repId && !(await db.prepare("SELECT 1 FROM reps WHERE company_id = ? AND id = ?").bind(co, repId).first())) problems.push({ code: "rep_not_found" });
  const notes = str(body?.notes, 500);
  if (reason === "other" && !notes) problems.push({ code: "notes_required" });
  // Samples leave the main store; other adjustments can be in any store (e.g. a rep's stock count).
  const store = await postingStore(c, body?.storeId, reason === "sample" ? ["main"] : ["main", "branch", "rep"]);
  if (!store) problems.push({ code: "store_not_found" });
  const raw = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]).slice(0, 50) : [];
  if (!raw.length) problems.push({ code: "no_lines" });

  const batchIds = [...new Set(raw.map((l) => l?.batchId).filter((x): x is string => typeof x === "string"))];
  const stockRows = batchIds.length
    ? (await db.prepare(`SELECT b.id AS batch_id, b.batch_no, COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.company_id = b.company_id AND m.store_id = ?2 AND m.batch_id = b.id), 0) AS on_hand, p.name
                            FROM batches b JOIN products p ON p.id = b.product_id WHERE b.company_id = ?1 AND b.id IN (${batchIds.map((_, i) => `?${i + 3}`).join(",")})`).bind(co, store?.id ?? "", ...batchIds).all<{ batch_id: string; batch_no: string; on_hand: number; name: string }>()).results
    : [];
  const lines: { batchId: string; qty: number }[] = [];
  raw.forEach((l, i) => {
    const line = i + 1;
    const s = stockRows.find((x) => x.batch_id === l?.batchId);
    if (!s) return problems.push({ code: "batch_not_found", line });
    const qty = intIn(l.qty, -10_000_000, 10_000_000);
    if (!qty) return problems.push({ code: "bad_qty", line });
    if (reason !== "count" && reason !== "other" && qty > 0) return problems.push({ code: "must_be_out", line });
    if (qty < 0 && s.on_hand + qty < 0) return problems.push({ code: "insufficient_stock", line, product: s.name, available: s.on_hand });
    lines.push({ batchId: s.batch_id, qty });
  });
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const id = crypto.randomUUID();
  const moveType = reason === "sample" ? "sample" : reason === "count" ? "count" : "adjustment";
  const fail = await runBatch(c, [
    db.prepare(`INSERT INTO stock_adjustments (id, company_id, number, date, reason, rep_id, status, notes, created_by, store_id) VALUES (?1, ?2, ${nextNo("adjustment")}, ?3, ?4, ?5, 'posted', ?6, ?7, ?8)`)
      .bind(id, co, date, reason, repId, notes, user.id, store!.id),
    bump(db, co, "adjustment"),
    ...lines.flatMap((l) => [
      db.prepare("INSERT INTO stock_adjustment_lines (id, company_id, adjustment_id, batch_id, qty) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), co, id, l.batchId, l.qty),
      db.prepare(`INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, '${moveType}', 'stock_adjustment', ?, ?)`)
        .bind(crypto.randomUUID(), co, l.batchId, date, l.qty, id, store!.id),
    ]),
    auditStmt(db, { companyId: co, userId: user.id, entity: "stock_adjustments", entityId: id, action: "post", after: { reason, lines, store: store!.id } }),
  ]);
  return fail ?? c.json({ id }, 201);
});

stock.post("/adjustments/:id/void", voider, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const a = await db.prepare("SELECT id, status FROM stock_adjustments WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; status: string }>();
  if (!a) return c.json({ error: "not_found" }, 404);
  if (a.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const { results: moves } = await db.prepare("SELECT batch_id, qty, store_id FROM stock_movements WHERE company_id = ? AND source_type = 'stock_adjustment' AND source_id = ?").bind(co, a.id).all<{ batch_id: string; qty: number; store_id: string }>();
  const fail = await runBatch(c, [
    db.prepare("UPDATE stock_adjustments SET status = 'void', notes = COALESCE(notes || ' | ', '') || ? WHERE id = ?").bind(`Void: ${reason}`, a.id),
    ...moves.map((m) => db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'void', 'stock_adjustment', ?, ?)").bind(crypto.randomUUID(), co, m.batch_id, todayStr(), -m.qty, a.id, m.store_id)),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "stock_adjustments", entityId: a.id, action: "void", after: { reason } }),
  ]);
  if (fail) return c.json({ error: "invalid", problems: [{ code: "stock_already_used" }] }, 409);
  return c.json({ ok: true });
});

// ───────────────────────── Returns (credit notes) ─────────────────────────

stock.get("/credit-notes", async (c) => {
  const scope = customerScope(c);
  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.number, n.date, n.status, n.total, n.reason, cu.id AS customerId, cu.name AS customer, i.number AS invoiceNumber, i.id AS invoiceId
       FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id LEFT JOIN sales_invoices i ON i.id = n.invoice_id
      WHERE n.company_id = ? AND ${scope.sql} ORDER BY n.date DESC, n.rowid DESC LIMIT 500`,
  )
    .bind(c.get("companyId"), ...scope.params)
    .all();
  return c.json(results);
});

/** Invoice lines with what can still be returned. */
stock.get("/invoices/:id/returnable", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.line_no AS lineNo, p.name AS product, b.batch_no AS batchNo, l.qty, l.unit_price AS unitPrice, l.discount_bp AS discountBp,
            l.qty - COALESCE((SELECT SUM(nl.qty) FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id
                               WHERE nl.invoice_line_id = l.id AND n.status = 'posted'), 0) AS returnable
       FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id JOIN products p ON p.id = l.product_id JOIN batches b ON b.id = l.batch_id
      WHERE i.company_id = ? AND i.id = ? AND i.status = 'posted' ORDER BY l.line_no`,
  )
    .bind(c.get("companyId"), c.req.param("id"))
    .all();
  return c.json(results);
});

/**
 * A return against an invoice (lines point at invoice lines: price, discount,
 * VAT and cost are copied) or, without an invoice, against the opening balance
 * (lines give product, batch and price).
 */
stock.post("/credit-notes", returnsAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const body = await readJson(c);
  const problems: Problem[] = [];
  const date = checkDate(body, problems);
  const reason = str(body?.reason, 300);
  if (!reason) problems.push({ code: "reason_required" });
  const raw = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]).slice(0, 50) : [];
  if (!raw.length) problems.push({ code: "no_lines" });

  type L = { invoiceLineId: string | null; productId: string; batchId: string; qty: number; unitPrice: number; discountBp: number; vatBp: number; unitCost: number; restock: number; net: number; vat: number };
  const lines: L[] = [];
  let customerId: string | null = null;
  let repId: string | null = null;
  let invoiceId: string | null = null;
  let invoiceStore: string | null = null;

  if (typeof body?.invoiceId === "string" && body.invoiceId) {
    const inv = await db.prepare("SELECT id, customer_id, rep_id, status, store_id FROM sales_invoices WHERE company_id = ? AND id = ?").bind(co, body.invoiceId).first<{ id: string; customer_id: string; rep_id: string | null; status: string; store_id: string | null }>();
    if (!inv || inv.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "invoice_not_found" }] }, 422);
    invoiceId = inv.id;
    invoiceStore = inv.store_id;
    customerId = inv.customer_id;
    repId = inv.rep_id;
    const { results: il } = await db
      .prepare(
        `SELECT l.id, l.product_id, l.batch_id, l.unit_price, l.discount_bp, l.vat_bp, l.unit_cost,
                l.qty - COALESCE((SELECT SUM(nl.qty) FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id
                                   WHERE nl.invoice_line_id = l.id AND n.status = 'posted'), 0) AS returnable
           FROM sales_invoice_lines l WHERE l.invoice_id = ?`,
      )
      .bind(inv.id)
      .all<{ id: string; product_id: string; batch_id: string; unit_price: number; discount_bp: number; vat_bp: number; unit_cost: number; returnable: number }>();
    raw.forEach((l, i) => {
      const line = i + 1;
      const src = il.find((x) => x.id === l?.invoiceLineId);
      if (!src) return problems.push({ code: "invoice_line_not_found", line });
      const qty = intIn(l.qty, 1, 10_000_000);
      if (!qty) return problems.push({ code: "bad_qty", line });
      if (qty > src.returnable) return problems.push({ code: "more_than_sold", line, available: src.returnable });
      const net = Math.round((qty * src.unit_price * (10_000 - src.discount_bp)) / 10_000);
      lines.push({ invoiceLineId: src.id, productId: src.product_id, batchId: src.batch_id, qty, unitPrice: src.unit_price, discountBp: src.discount_bp, vatBp: src.vat_bp, unitCost: src.unit_cost, restock: l.restock === false ? 0 : 1, net, vat: Math.round((net * src.vat_bp) / 10_000) });
    });
  } else {
    const scope = customerScope(c);
    const cu = await db
      .prepare(
        `SELECT cu.id, (SELECT a.rep_id FROM rep_brick_assignments a WHERE a.brick_id = cu.brick_id AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to >= ?) LIMIT 1) AS rep_id
           FROM customers cu WHERE cu.company_id = ? AND cu.id = ? AND ${scope.sql}`,
      )
      .bind(date, date, co, body?.customerId ?? "", ...scope.params)
      .first<{ id: string; rep_id: string | null }>();
    if (!cu) return c.json({ error: "invalid", problems: [{ code: "customer_not_found" }] }, 422);
    customerId = cu.id;
    repId = cu.rep_id;
    const batchIds = [...new Set(raw.map((l) => l?.batchId).filter((x): x is string => typeof x === "string"))];
    const bs = batchIds.length
      ? (await db.prepare(`SELECT b.id, b.product_id, b.unit_cost, b.sale_price, COALESCE(p.vat_bp, co.default_vat_bp) AS vat_bp FROM batches b JOIN products p ON p.id = b.product_id JOIN companies co ON co.id = b.company_id WHERE b.company_id = ? AND b.id IN (${batchIds.map(() => "?").join(",")})`).bind(co, ...batchIds).all<{ id: string; product_id: string; unit_cost: number; sale_price: number; vat_bp: number }>()).results
      : [];
    raw.forEach((l, i) => {
      const line = i + 1;
      const b = bs.find((x) => x.id === l?.batchId);
      if (!b) return problems.push({ code: "batch_not_found", line });
      const qty = intIn(l.qty, 1, 10_000_000);
      if (!qty) return problems.push({ code: "bad_qty", line });
      const price = l.unitPrice == null ? b.sale_price : intIn(l.unitPrice, 0, MONEY_MAX);
      if (price == null) return problems.push({ code: "bad_price", line });
      const discountBp = l.discountBp == null ? 0 : intIn(l.discountBp, 0, 10_000);
      if (discountBp == null) return problems.push({ code: "bad_discount", line });
      const net = Math.round((qty * price * (10_000 - discountBp)) / 10_000);
      lines.push({ invoiceLineId: null, productId: b.product_id, batchId: b.id, qty, unitPrice: price, discountBp, vatBp: b.vat_bp, unitCost: b.unit_cost, restock: l.restock === false ? 0 : 1, net, vat: Math.round((net * b.vat_bp) / 10_000) });
    });
  }
  const store = await postingStore(c, body?.storeId || invoiceStore, ["main", "branch", "rep"]);
  if (!store) problems.push({ code: "store_not_found" });
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const subtotal = lines.reduce((s, l) => s + l.net, 0);
  const vatTotal = lines.reduce((s, l) => s + l.vat, 0);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO credit_notes (id, company_id, number, date, invoice_id, customer_id, rep_id, reason, status, subtotal, vat_total, total, created_by, store_id) VALUES (?1, ?2, ${nextNo("credit_note")}, ?3, ?4, ?5, ?6, ?7, 'posted', ?8, ?9, ?10, ?11, ?12)`)
      .bind(id, co, date, invoiceId, customerId, repId, reason, subtotal, vatTotal, subtotal + vatTotal, user.id, store!.id),
    bump(db, co, "credit_note"),
    ...lines.flatMap((l) => [
      db.prepare("INSERT INTO credit_note_lines (id, company_id, credit_note_id, invoice_line_id, product_id, batch_id, qty, unit_price, discount_bp, unit_cost, restock, net_amount, vat_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), co, id, l.invoiceLineId, l.productId, l.batchId, l.qty, l.unitPrice, l.discountBp, l.unitCost, l.restock, l.net, l.vat),
      ...(l.restock
        ? [db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'return', 'credit_note', ?, ?)").bind(crypto.randomUUID(), co, l.batchId, date, l.qty, id, store!.id)]
        : []),
    ]),
    auditStmt(db, { companyId: co, userId: user.id, entity: "credit_notes", entityId: id, action: "post", after: { total: subtotal + vatTotal, invoiceId, lines: lines.length } }),
  ]);
  const row = await db.prepare("SELECT number FROM credit_notes WHERE id = ?").bind(id).first<{ number: string }>();
  return c.json({ id, number: row?.number, total: subtotal + vatTotal }, 201);
});

stock.post("/credit-notes/:id/void", voider, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const reason = str((await readJson(c))?.reason, 300);
  if (!reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 400);
  const n = await db.prepare("SELECT id, status, reason FROM credit_notes WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; status: string; reason: string }>();
  if (!n) return c.json({ error: "not_found" }, 404);
  if (n.status !== "posted") return c.json({ error: "invalid", problems: [{ code: "not_posted" }] }, 409);
  const { results: moves } = await db.prepare("SELECT batch_id, qty, store_id FROM stock_movements WHERE company_id = ? AND source_type = 'credit_note' AND source_id = ?").bind(co, n.id).all<{ batch_id: string; qty: number; store_id: string }>();
  const fail = await runBatch(c, [
    db.prepare("UPDATE credit_notes SET status = 'void', reason = reason || ' | Void: ' || ? WHERE id = ?").bind(reason, n.id),
    ...moves.map((m) => db.prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'void', 'credit_note', ?, ?)").bind(crypto.randomUUID(), co, m.batch_id, todayStr(), -m.qty, n.id, m.store_id)),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "credit_notes", entityId: n.id, action: "void", after: { reason } }),
  ]);
  if (fail) return c.json({ error: "invalid", problems: [{ code: "stock_already_used" }] }, 409);
  return c.json({ ok: true });
});
