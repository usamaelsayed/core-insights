import { Hono } from "hono";
import { loadAging } from "../lib/aging";
import { canSeeCost, customerScope, isoDate } from "../lib/scope";
import type { AppEnv } from "../types";

// Read-only reports, mounted under /api/c/:companyId. Every member may read;
// reps are limited to their bricks and never see cost or profit.
export const reports = new Hono<AppEnv>();

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getUTCFullYear()}-01-01`;

reports.get("/dashboard", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const from = isoDate(c.req.query("from"), yearStart());
  const to = isoDate(c.req.query("to"), today());
  const scope = customerScope(c);
  const cost = canSeeCost(c);

  const k = await db
    .prepare(
      `SELECT
        (SELECT COALESCE(SUM(i.total),0) FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}) AS invoiced,
        (SELECT COALESCE(SUM(n.total),0) FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${scope.sql}) AS returned,
        (SELECT COALESCE(SUM(l.net_amount - l.qty * l.unit_cost),0) FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}) AS gp_sales,
        (SELECT COALESCE(SUM(nl.net_amount - nl.qty * nl.unit_cost),0) FROM credit_note_lines nl
           JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${scope.sql}) AS gp_returns,
        (SELECT COALESCE(SUM(r.amount),0) FROM receipts r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${scope.sql}) AS collected,
        (SELECT COALESCE(SUM(stock_value),0) FROM v_batch_stock WHERE company_id = ?1) AS stock_value`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params, ...scope.params, ...scope.params, ...scope.params)
    .first<{ invoiced: number; returned: number; gp_sales: number; gp_returns: number; collected: number; stock_value: number }>();

  const sales = (k?.invoiced ?? 0) - (k?.returned ?? 0);
  const gp = (k?.gp_sales ?? 0) - (k?.gp_returns ?? 0);

  // Monthly sales vs collections for the chart.
  const monthly = await db
    .prepare(
      `SELECT m, SUM(s) AS sales, SUM(col) AS collected FROM (
         SELECT substr(i.date,1,7) AS m, i.total AS s, 0 AS col FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}
         UNION ALL SELECT substr(n.date,1,7), -n.total, 0 FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${scope.sql}
         UNION ALL SELECT substr(r.date,1,7), 0, r.amount FROM receipts r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${scope.sql}
       ) GROUP BY m ORDER BY m`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params, ...scope.params)
    .all<{ m: string; sales: number; collected: number }>();

  const byProduct = await db
    .prepare(
      `SELECT p.name, SUM(l.qty) AS units, SUM(l.net_amount) AS sales FROM sales_invoice_lines l
         JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id JOIN products p ON p.id = l.product_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}
        GROUP BY p.id ORDER BY sales DESC`,
    )
    .bind(co, from, to, ...scope.params)
    .all();

  const byRep = await db
    .prepare(
      `SELECT COALESCE(rp.name, '') AS name, SUM(i.total) AS sales FROM sales_invoices i
         JOIN customers cu ON cu.id = i.customer_id LEFT JOIN reps rp ON rp.id = i.rep_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}
        GROUP BY i.rep_id ORDER BY sales DESC`,
    )
    .bind(co, from, to, ...scope.params)
    .all();

  const aging = await loadAging(db, co, to, scope);
  const ar = aging.reduce((s, a) => s + a.balance, 0);
  const over90 = aging.reduce((s, a) => s + a.b90, 0);
  const topDebtors = aging.filter((a) => a.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 10)
    .map((a) => ({ id: a.id, name: a.name, balance: a.balance, b90: a.b90, rep: a.rep }));

  const settings = await db
    .prepare("SELECT dormant_days, expiry_warn_days, expiry_critical_days, default_reorder_level FROM companies WHERE id = ?")
    .bind(co)
    .first<{ dormant_days: number; expiry_warn_days: number; expiry_critical_days: number; default_reorder_level: number }>();
  const activeSince = new Date(Date.parse(to) - (settings?.dormant_days ?? 60) * 86_400_000).toISOString().slice(0, 10);
  const active = await db
    .prepare(
      `SELECT COUNT(DISTINCT i.customer_id) AS n FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}`,
    )
    .bind(co, activeSince, to, ...scope.params)
    .first<{ n: number }>();

  const expiring = await db
    .prepare(
      `SELECT p.name AS product, s.batch_no, s.expiry_date, s.on_hand FROM v_batch_stock s JOIN products p ON p.id = s.product_id
        WHERE s.company_id = ? AND s.on_hand > 0 AND s.expiry_date <= ? ORDER BY s.expiry_date`,
    )
    .bind(co, new Date(Date.parse(to) + (settings?.expiry_warn_days ?? 180) * 86_400_000).toISOString().slice(0, 10))
    .all();

  const lowStock = await db
    .prepare(
      `SELECT p.name AS product, SUM(s.on_hand) AS on_hand, COALESCE(p.reorder_level, ?2) AS reorder_level
         FROM products p LEFT JOIN v_batch_stock s ON s.product_id = p.id
        WHERE p.company_id = ?1 AND p.active = 1 GROUP BY p.id HAVING COALESCE(SUM(s.on_hand),0) < COALESCE(p.reorder_level, ?2)`,
    )
    .bind(co, settings?.default_reorder_level ?? 200)
    .all();

  return c.json({
    from, to,
    kpis: {
      sales, collected: k?.collected ?? 0,
      collectionRate: sales ? (k?.collected ?? 0) / sales : null,
      grossProfit: cost ? gp : null, grossMargin: cost && sales ? gp / sales : null,
      ar, over90, stockValue: cost ? k?.stock_value ?? 0 : null, activeCustomers: active?.n ?? 0,
    },
    monthly: monthly.results, byProduct: byProduct.results, byRep: byRep.results, topDebtors,
    alerts: { expiring: expiring.results, lowStock: lowStock.results, expiryCriticalDays: settings?.expiry_critical_days ?? 90 },
  });
});

reports.get("/ar", async (c) => {
  const asOf = isoDate(c.req.query("asOf"), today());
  const rows = await loadAging(c.env.DB, c.get("companyId"), asOf, customerScope(c));
  const showAll = c.req.query("all") === "1";
  return c.json({ asOf, rows: rows.filter((r) => showAll || r.balance !== 0).sort((a, b) => b.balance - a.balance) });
});

reports.get("/inventory", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const settings = await db
    .prepare("SELECT expiry_warn_days, expiry_critical_days, default_reorder_level FROM companies WHERE id = ?")
    .bind(co)
    .first<{ expiry_warn_days: number; expiry_critical_days: number; default_reorder_level: number }>();
  const t = today();
  const batches = await db
    .prepare(
      `SELECT s.batch_id AS id, p.name AS product, s.batch_no AS batchNo, s.expiry_date AS expiryDate, s.on_hand AS onHand,
              s.unit_cost AS unitCost, s.sale_price AS salePrice, s.stock_value AS value,
              CAST(julianday(s.expiry_date) - julianday(?2) AS INTEGER) AS daysToExpiry
         FROM v_batch_stock s JOIN products p ON p.id = s.product_id WHERE s.company_id = ?1 ORDER BY p.name, s.expiry_date`,
    )
    .bind(co, t)
    .all<{ daysToExpiry: number; onHand: number; unitCost: number | null; value: number | null }>();
  const warn = settings?.expiry_warn_days ?? 180, crit = settings?.expiry_critical_days ?? 90;
  const cost = canSeeCost(c);
  const rows = batches.results.map((b) => ({
    ...b,
    unitCost: cost ? b.unitCost : null,
    value: cost ? b.value : null,
    status: b.onHand <= 0 ? "sold_out" : b.daysToExpiry < 0 ? "expired" : b.daysToExpiry <= crit ? "critical" : b.daysToExpiry <= warn ? "expiring" : "ok",
  }));

  const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  const products = await db
    .prepare(
      `SELECT p.id, p.name, COALESCE(p.reorder_level, ?3) AS reorderLevel,
              COALESCE((SELECT SUM(on_hand) FROM v_batch_stock s WHERE s.product_id = p.id), 0) AS onHand,
              COALESCE((SELECT SUM(l.qty) FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
                         WHERE l.product_id = p.id AND i.status = 'posted' AND i.date >= ?2), 0) / 3.0 AS avgMonthly
         FROM products p WHERE p.company_id = ?1 AND p.active = 1 ORDER BY p.name`,
    )
    .bind(co, since, settings?.default_reorder_level ?? 200)
    .all<{ onHand: number; reorderLevel: number; avgMonthly: number }>();
  return c.json({
    batches: rows,
    products: products.results.map((p) => ({
      ...p,
      monthsCover: p.avgMonthly > 0 ? p.onHand / p.avgMonthly : null,
      status: p.onHand <= 0 ? "out" : p.onHand < p.reorderLevel ? "reorder" : "ok",
    })),
  });
});
