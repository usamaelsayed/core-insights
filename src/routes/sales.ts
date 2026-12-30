import { Hono } from "hono";
import { balanceBefore } from "../lib/balance";
import { canSeeCost, customerScope, isoDate } from "../lib/scope";
import type { AppEnv } from "../types";
import { UNUSED_CUSTOMER } from "./masters";

// Read-only lists and detail pages for customers, invoices and receipts.
export const sales = new Hono<AppEnv>();

const LIMIT = 500;

sales.get("/customers", async (c) => {
  const scope = customerScope(c);
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT cu.id, cu.code, cu.name, cu.type, cu.phone, cu.address, b.code AS brick, t.name AS territory, rg.name AS region,
            vb.balance, cu.credit_limit AS creditLimit,
            (SELECT MAX(date) FROM sales_invoices i WHERE i.customer_id = cu.id AND i.status = 'posted') AS lastOrder,
            (${UNUSED_CUSTOMER}) AS unused
       FROM customers cu
       JOIN bricks b ON b.id = cu.brick_id JOIN territories t ON t.id = b.territory_id JOIN regions rg ON rg.id = t.region_id
       JOIN v_customer_balance vb ON vb.customer_id = cu.id
      WHERE cu.company_id = ? AND ${scope.sql} AND (? = '' OR cu.name LIKE ? OR cu.code LIKE ? OR cu.phone LIKE ?)
      ORDER BY (vb.balance <> 0) DESC, lastOrder DESC, cu.name LIMIT ${LIMIT}`,
  )
    .bind(c.get("companyId"), ...scope.params, q, `%${q}%`, `%${q}%`, `%${q}%`)
    .all();
  return c.json(results);
});

// Customer card: profile + statement for a period with a running balance.
sales.get("/customers/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const scope = customerScope(c);
  const cust = await db
    .prepare(
      `SELECT cu.*, b.code AS brick, t.name AS territory, rg.name AS region, comp.cash_start_date AS startDate,
              COALESCE(cu.credit_limit, comp.default_credit_limit) AS limitEffective,
              COALESCE(cu.terms_days, comp.default_terms_days) AS termsEffective
         FROM customers cu JOIN companies comp ON comp.id = cu.company_id
         JOIN bricks b ON b.id = cu.brick_id JOIN territories t ON t.id = b.territory_id JOIN regions rg ON rg.id = t.region_id
        WHERE cu.company_id = ? AND cu.id = ? AND ${scope.sql}`,
    )
    .bind(co, c.req.param("id"), ...scope.params)
    .first<Record<string, unknown> & { opening_balance: number; startDate: string | null }>();
  if (!cust) return c.json({ error: "not_found" }, 404);

  const from = isoDate(c.req.query("from"), "2000-01-01");
  const to = isoDate(c.req.query("to"), new Date().toISOString().slice(0, 10));
  const { results: moves } = await db
    .prepare(
      `SELECT * FROM (
         SELECT 'invoice' AS kind, id, number, date, total AS debit, 0 AS credit, NULL AS note FROM sales_invoices
          WHERE customer_id = ?1 AND status = 'posted'
         UNION ALL SELECT 'credit_note', id, number, date, 0, total, reason FROM credit_notes WHERE customer_id = ?1 AND status = 'posted'
         UNION ALL SELECT 'receipt', id, number, date, 0, amount, method || COALESCE(' · ' || reference, '') FROM receipts
          WHERE customer_id = ?1 AND status = 'posted' AND COALESCE(cheque_status,'') <> 'bounced'
       ) ORDER BY date, CASE kind WHEN 'invoice' THEN 0 WHEN 'credit_note' THEN 1 ELSE 2 END, LENGTH(number), number`,
    )
    .bind(c.req.param("id"))
    .all<{ kind: string; date: string; debit: number; credit: number }>();

  let running = cust.opening_balance;
  let openingForPeriod = cust.opening_balance;
  const lines: unknown[] = [];
  for (const m of moves) {
    running += m.debit - m.credit;
    if (m.date < from) openingForPeriod = running;
    else if (m.date <= to) lines.push({ ...m, balance: running });
  }

  const { results: products } = await db
    .prepare(
      // Net of returns; the last date is the last purchase, not the last return.
      `SELECT p.name, SUM(x.q) AS units, SUM(x.v) AS amount, MAX(x.d) AS lastDate FROM (
         SELECT l.product_id, l.qty AS q, l.net_amount AS v, i.date AS d FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
          WHERE i.customer_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3
         UNION ALL SELECT nl.product_id, -nl.qty, -nl.net_amount, NULL FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id
          WHERE n.customer_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3
       ) x JOIN products p ON p.id = x.product_id GROUP BY p.id ORDER BY amount DESC`,
    )
    .bind(c.req.param("id"), from, to)
    .all();

  return c.json({ customer: cust, from, to, openingForPeriod, closing: running, lines, products });
});

sales.get("/invoices", async (c) => {
  const scope = customerScope(c);
  const from = isoDate(c.req.query("from"), "2000-01-01");
  const to = isoDate(c.req.query("to"), "2999-12-31");
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.number, i.date, i.due_date AS dueDate, i.status, i.total, cu.id AS customerId, cu.name AS customer,
            b.code AS area, (SELECT COUNT(*) FROM sales_invoice_lines l WHERE l.invoice_id = i.id) AS lines,
            COALESCE(i.store_id, (SELECT m.store_id FROM stock_movements m WHERE m.source_type = 'sales_invoice' AND m.source_id = i.id AND m.type = 'sale' LIMIT 1)) AS storeId, COALESCE(sr.name, st.name) AS store, st.kind AS storeKind
       FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id LEFT JOIN bricks b ON b.id = cu.brick_id
       LEFT JOIN stores st ON st.id = COALESCE(i.store_id, (SELECT m.store_id FROM stock_movements m WHERE m.source_type = 'sales_invoice' AND m.source_id = i.id AND m.type = 'sale' LIMIT 1)) LEFT JOIN reps sr ON sr.id = st.rep_id
      WHERE i.company_id = ? AND i.date BETWEEN ? AND ? AND ${scope.sql} AND (? = '' OR i.number = ? OR cu.name LIKE ?)
      ORDER BY i.date DESC, CAST(i.number AS INTEGER) DESC LIMIT ${LIMIT}`,
  )
    .bind(c.get("companyId"), from, to, ...scope.params, q, q, `%${q}%`)
    .all();
  return c.json(results);
});

sales.get("/invoices/:id", async (c) => {
  const db = c.env.DB;
  const scope = customerScope(c);
  const inv = await db
    .prepare(
      `SELECT i.*, cu.name AS customer, cu.code AS customerCode, cu.address AS customerAddress, cu.phone AS customerPhone,
              b.code AS brick, t.name AS territory, rg.name AS region, rp.name AS rep,
              st.id AS store_id, COALESCE(sr.name, st.name) AS store, st.kind AS storeKind,
              (SELECT COUNT(*) FROM credit_notes cn WHERE cn.company_id = i.company_id AND cn.invoice_id = i.id AND cn.status <> 'void') AS returns,
              co.name_ar AS companyAr, co.name_en AS companyEn, co.address AS companyAddress, co.phone AS companyPhone,
              co.email AS companyEmail, co.website AS companyWebsite, co.tax_id AS companyTaxId, co.commercial_reg AS companyReg, co.brand_logo AS companyLogo
         FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id JOIN companies co ON co.id = i.company_id
         LEFT JOIN bricks b ON b.id = i.brick_id LEFT JOIN territories t ON t.id = b.territory_id
         LEFT JOIN regions rg ON rg.id = t.region_id LEFT JOIN reps rp ON rp.id = i.rep_id
         LEFT JOIN stores st ON st.id = COALESCE(i.store_id, (SELECT m.store_id FROM stock_movements m WHERE m.source_type = 'sales_invoice' AND m.source_id = i.id AND m.type = 'sale' LIMIT 1)) LEFT JOIN reps sr ON sr.id = st.rep_id
        WHERE i.company_id = ? AND i.id = ? AND ${scope.sql}`,
    )
    .bind(c.get("companyId"), c.req.param("id"), ...scope.params)
    .first<Record<string, unknown> & { id: string; customer_id: string; date: string; number: string; status: string }>();
  if (!inv) return c.json({ error: "not_found" }, 404);
  const previousBalance = inv.status === "posted" ? await balanceBefore(db, { customerId: inv.customer_id, date: inv.date, number: inv.number, skipId: inv.id }) : null;
  const cost = canSeeCost(c);
  const { results: lines } = await db
    .prepare(
      `SELECT l.line_no AS lineNo, l.product_id AS productId, l.batch_id AS batchId, l.batch_override_reason AS overrideReason, p.name AS product, p.name_ar AS productAr, b.batch_no AS batchNo, b.expiry_date AS expiryDate, l.qty,
              l.unit_price AS unitPrice, l.discount_bp AS discountBp, l.net_amount AS net, l.vat_amount AS vat,
              ${cost ? "l.unit_cost" : "NULL"} AS unitCost
         FROM sales_invoice_lines l JOIN products p ON p.id = l.product_id JOIN batches b ON b.id = l.batch_id
        WHERE l.invoice_id = ? ORDER BY l.line_no`,
    )
    .bind(c.req.param("id"))
    .all();
  return c.json({ invoice: { ...inv, previousBalance }, lines });
});

sales.get("/receipts", async (c) => {
  const scope = customerScope(c);
  const from = isoDate(c.req.query("from"), "2000-01-01");
  const to = isoDate(c.req.query("to"), "2999-12-31");
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.number, r.date, r.method, r.amount, r.reference, r.notes, r.cheque_status AS chequeStatus,
            cu.id AS customerId, cu.name AS customer, b.code AS area, rp.name AS rep
       FROM receipts r JOIN customers cu ON cu.id = r.customer_id LEFT JOIN bricks b ON b.id = cu.brick_id LEFT JOIN reps rp ON rp.id = r.rep_id
      WHERE r.company_id = ? AND r.status = 'posted' AND r.date BETWEEN ? AND ? AND ${scope.sql}
        AND (? = '' OR cu.name LIKE ? OR r.number = ?)
      ORDER BY r.date DESC, r.number DESC LIMIT ${LIMIT}`,
  )
    .bind(c.get("companyId"), from, to, ...scope.params, q, `%${q}%`, q)
    .all();
  return c.json(results);
});

sales.get("/reps", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, code, name, active FROM reps WHERE company_id = ? ORDER BY name",
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

sales.get("/company", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT id, name_ar AS nameAr, name_en AS nameEn, address, phone, email, website, currency,
            cash_start_date AS cashStartDate FROM companies WHERE id = ?`,
  )
    .bind(c.get("companyId"))
    .first();
  return c.json({ ...row, role: c.get("role") });
});
