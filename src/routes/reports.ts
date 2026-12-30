import { Hono, type Context } from "hono";
import { loadAging } from "../lib/aging";
import { loadPace } from "../lib/pace";
import { canSeeCost, customerScope, employeeScope, isoDate } from "../lib/scope";
import type { AppEnv } from "../types";
import { myEmployee } from "./nas";

// Read-only reports, mounted under /api/c/:companyId. Every member may read;
// reps are limited to their bricks and never see cost or profit.
export const reports = new Hono<AppEnv>();

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getUTCFullYear()}-01-01`;
const quote = (ids: string[]) => (ids.length ? ids.map((i) => `'${i.replace(/'/g, "''")}'`).join(",") : "''");

/** Reps the member may filter by (not for a rep login). */
async function visibleReps(c: Context<AppEnv>) {
  if (c.get("role") === "rep") return [];
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, COALESCE(e.full_name, r.name) AS name FROM reps r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND e.status = 'active' AND ${employeeScope(c, "e")} ORDER BY name`,
  ).bind(c.get("companyId")).all<{ id: string; name: string }>();
  return results;
}

/** One rep's area for a period: customers in the bricks the rep covered at any time in it, within the member's own reach. */
async function repScope(c: Context<AppEnv>, repId: string, from: string, to: string, reps: { id: string }[]) {
  if (!reps.some((r) => r.id === repId)) return { sql: "0 = 1", params: [] as (string | number)[] };
  const { results } = await c.env.DB
    .prepare("SELECT DISTINCT brick_id FROM rep_brick_assignments WHERE company_id = ?1 AND rep_id = ?2 AND valid_from <= ?4 AND (valid_to IS NULL OR valid_to >= ?3)")
    .bind(c.get("companyId"), repId, from, to)
    .all<{ brick_id: string }>();
  const mine = c.get("scope")?.bricks;
  const bricks = results.map((r) => r.brick_id).filter((b) => mine == null || mine.includes(b));
  return { sql: `cu.brick_id IN (${quote(bricks)})`, params: [] as (string | number)[] };
}

/**
 * A rep who also leads a team as a dotted-line manager still has an area and targets of their own.
 * Their personal numbers count only the areas they cover today. null: nobody else in reach, nothing to separate.
 */
async function ownScope(c: Context<AppEnv>) {
  if (c.get("role") !== "rep" || (c.get("scope")?.employees?.length ?? 0) < 2) return null;
  const me = await myEmployee(c);
  const { results } = await c.env.DB
    .prepare(
      `SELECT DISTINCT a.brick_id FROM rep_brick_assignments a JOIN reps r ON r.id = a.rep_id
        WHERE a.company_id = ?1 AND r.employee_id = ?2 AND a.valid_from <= ?3 AND (a.valid_to IS NULL OR a.valid_to >= ?3)`,
    )
    .bind(c.get("companyId"), me?.id ?? "", today())
    .all<{ brick_id: string }>();
  return { sql: `cu.brick_id IN (${quote(results.map((r) => r.brick_id))})`, params: [] as (string | number)[] };
}

/** The period, rep filter and customer reach shared by the dashboard and its detailed sections. */
export async function dashScope(c: Context<AppEnv>) {
  const from = isoDate(c.req.query("from"), yearStart());
  const to = isoDate(c.req.query("to"), today());
  // A manager may narrow everything to one rep's area.
  const reps = await visibleReps(c);
  const repId = c.req.query("repId");
  const scope = repId ? await repScope(c, repId, from, to, reps) : (c.req.query("mine") === "1" && (await ownScope(c))) || customerScope(c);
  // With a rep chosen, a document counts only if that rep covered its customer's area on the document's date.
  const docScope = (a: string) =>
    repId
      ? `${scope.sql} AND EXISTS (SELECT 1 FROM rep_brick_assignments ra WHERE ra.company_id = ${a}.company_id AND ra.rep_id = ${quote([repId])}
           AND ra.brick_id = cu.brick_id AND ra.valid_from <= ${a}.date AND (ra.valid_to IS NULL OR ra.valid_to >= ${a}.date))`
      : scope.sql;
  return { from, to, reps, repId, scope, docScope };
}

reports.get("/dashboard", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { from, to, reps, repId, scope, docScope } = await dashScope(c);
  const cost = canSeeCost(c);

  const k = await db
    .prepare(
      `SELECT
        (SELECT COALESCE(SUM(i.total),0) FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}) AS invoiced,
        (SELECT COALESCE(SUM(n.total),0) FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}) AS returned,
        (SELECT COALESCE(SUM(l.net_amount - l.qty * l.unit_cost),0) FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}) AS gp_sales,
        (SELECT COALESCE(SUM(nl.net_amount - nl.qty * nl.unit_cost),0) FROM credit_note_lines nl
           JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}) AS gp_returns,
        (SELECT COALESCE(SUM(r.amount),0) FROM receipts r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${docScope("r")}) AS collected,
        (SELECT COALESCE(SUM(stock_value),0) FROM v_batch_stock WHERE company_id = ?1) AS stock_value,
        (SELECT COALESCE(SUM(l.qty * l.unit_price),0) FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}) AS list_value,
        (SELECT COALESCE(SUM(l.net_amount),0) FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}) AS line_net`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params, ...scope.params, ...scope.params, ...scope.params, ...scope.params, ...scope.params)
    .first<{ list_value: number; line_net: number; invoiced: number; returned: number; gp_sales: number; gp_returns: number; collected: number; stock_value: number }>();

  const sales = (k?.invoiced ?? 0) - (k?.returned ?? 0);
  const gp = (k?.gp_sales ?? 0) - (k?.gp_returns ?? 0);

  // "Trade off": what the stock on hand should sell for, each product at list price less its own
  // average discount in the period. A product not sold in the period uses its all-time average, and one
  // never sold uses the company's. Like the stock itself, it ignores the rep filter.
  const trade = cost
    ? (await db
        .prepare(
          `SELECT s.stock_list, d.list, d.net, d.list_all, d.net_all
             FROM (SELECT product_id, SUM(on_hand * sale_price) AS stock_list FROM v_batch_stock WHERE company_id = ?1 GROUP BY product_id) s
             LEFT JOIN (SELECT l.product_id,
                               SUM(CASE WHEN i.date BETWEEN ?2 AND ?3 THEN l.qty * l.unit_price END) AS list,
                               SUM(CASE WHEN i.date BETWEEN ?2 AND ?3 THEN l.net_amount END) AS net,
                               SUM(l.qty * l.unit_price) AS list_all, SUM(l.net_amount) AS net_all
                          FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
                         WHERE i.company_id = ?1 AND i.status = 'posted' GROUP BY l.product_id) d ON d.product_id = s.product_id`,
        )
        .bind(co, from, to)
        .all<{ stock_list: number; list: number | null; net: number | null; list_all: number | null; net_all: number | null }>()).results
    : null;
  const total = (k: "stock_list" | "list_all" | "net_all") => (trade ?? []).reduce((n, r) => n + (r[k] ?? 0), 0);
  const companyKeep = total("list_all") ? total("net_all") / total("list_all") : 1;
  const tradeValue = (trade ?? []).reduce(
    (n, r) => n + r.stock_list * (r.list ? (r.net ?? 0) / r.list : r.list_all ? (r.net_all ?? 0) / r.list_all : companyKeep), 0);

  // Monthly sales vs collections for the chart.
  const monthly = await db
    .prepare(
      `SELECT m, SUM(s) AS sales, SUM(col) AS collected FROM (
         SELECT substr(i.date,1,7) AS m, i.total AS s, 0 AS col FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}
         UNION ALL SELECT substr(n.date,1,7), -n.total, 0 FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}
         UNION ALL SELECT substr(r.date,1,7), 0, r.amount FROM receipts r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${docScope("r")}
       ) GROUP BY m ORDER BY m`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params, ...scope.params)
    .all<{ m: string; sales: number; collected: number }>();

  // Net of returns, so it adds up to the net sales figure.
  const byProduct = await db
    .prepare(
      `SELECT p.name, SUM(x.q) AS units, SUM(x.v) AS sales FROM (
         SELECT l.product_id, l.qty AS q, l.net_amount AS v FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}
         UNION ALL SELECT nl.product_id, -nl.qty, -nl.net_amount FROM credit_note_lines nl
           JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}
       ) x JOIN products p ON p.id = x.product_id GROUP BY p.id ORDER BY sales DESC`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params)
    .all();

  // Sales, net of returns, by the customer's area; each area stands for the rep who covers it.
  const byArea = await db
    .prepare(
      `SELECT COALESCE(b.code, '') AS name, SUM(x.v) AS sales FROM (
         SELECT cu.brick_id, i.total AS v FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}
         UNION ALL SELECT cu.brick_id, -n.total FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}
       ) x LEFT JOIN bricks b ON b.id = x.brick_id GROUP BY x.brick_id ORDER BY sales DESC`,
    )
    .bind(co, from, to, ...scope.params, ...scope.params)
    .all();

  // Collections by the same areas, so the two cards can be read side by side.
  const collectedByArea = await db
    .prepare(
      `SELECT COALESCE(b.code, '') AS name, SUM(r.amount) AS collected FROM receipts r
         JOIN customers cu ON cu.id = r.customer_id LEFT JOIN bricks b ON b.id = cu.brick_id
        WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${docScope("r")}
        GROUP BY cu.brick_id ORDER BY collected DESC`,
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
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}`,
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
    from, to, reps, repId: repId ?? null,
    kpis: {
      sales, collected: k?.collected ?? 0,
      // Sales at public (list) price before discounts, and the average discount on it.
      listValue: k?.list_value ?? 0, discountRate: k?.list_value ? 1 - (k.line_net ?? 0) / k.list_value : null,
      collectionRate: sales ? (k?.collected ?? 0) / sales : null,
      grossProfit: cost ? gp : null, grossMargin: cost && sales ? gp / sales : null,
      ar, over90, stockValue: cost ? k?.stock_value ?? 0 : null,
      tradeOff: trade ? { value: Math.round(tradeValue), listValue: total("stock_list"), discountRate: total("stock_list") ? 1 - tradeValue / total("stock_list") : 0 } : null, activeCustomers: active?.n ?? 0,
    },
    monthly: monthly.results, byProduct: byProduct.results, byArea: byArea.results, collectedByArea: collectedByArea.results, topDebtors,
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
  // One store only (?storeId=…), or the whole company (every store, goods in transit included).
  const storeId = c.req.query("storeId") || null;
  const source = storeId
    ? `(SELECT b.company_id, b.id AS batch_id, b.product_id, b.batch_no, b.expiry_date, b.unit_cost, b.sale_price, ss.on_hand, ss.on_hand * b.unit_cost AS stock_value
         FROM v_store_stock ss JOIN batches b ON b.id = ss.batch_id WHERE ss.company_id = ?1 AND ss.store_id = ?9 AND ss.on_hand <> 0)`
    : "v_batch_stock";
  const batches = await db
    .prepare(
      `SELECT s.batch_id AS id, p.name AS product, s.batch_no AS batchNo, s.expiry_date AS expiryDate, s.on_hand AS onHand,
              s.unit_cost AS unitCost, s.sale_price AS salePrice, s.stock_value AS value,
              CAST(julianday(s.expiry_date) - julianday(?2) AS INTEGER) AS daysToExpiry
         FROM ${source} s JOIN products p ON p.id = s.product_id WHERE s.company_id = ?1 ORDER BY p.name, s.expiry_date`,
    )
    .bind(...(storeId ? [co, t, null, null, null, null, null, null, storeId] : [co, t]))
    .all<{ daysToExpiry: number; onHand: number; unitCost: number | null; value: number | null }>();
  const warn = settings?.expiry_warn_days ?? 180, crit = settings?.expiry_critical_days ?? 90;
  const cost = canSeeCost(c);
  const rows = batches.results.map((b) => ({
    ...b,
    unitCost: cost ? b.unitCost : null,
    value: cost ? b.value : null,
    status: b.onHand <= 0 ? "sold_out" : b.daysToExpiry < 0 ? "expired" : b.daysToExpiry <= crit ? "critical" : b.daysToExpiry <= warn ? "expiring" : "ok",
  }));

  // Selling speed over the days each product was on the shelf, the same as on the dashboard.
  const speed = await loadPace(db, co, t);
  const products = await db
    .prepare(
      `SELECT p.id, p.name, COALESCE(p.reorder_level, ?3) AS reorderLevel,
              COALESCE((SELECT SUM(on_hand) FROM ${source} s WHERE s.product_id = p.id), 0) AS onHand
         FROM products p WHERE p.company_id = ?1 AND p.active = 1 ORDER BY p.name`,
    )
    .bind(...(storeId ? [co, null, settings?.default_reorder_level ?? 200, null, null, null, null, null, storeId] : [co, null, settings?.default_reorder_level ?? 200]))
    .all<{ id: string; onHand: number; reorderLevel: number }>();
  return c.json({
    batches: rows,
    products: products.results.map((p) => {
      const avgMonthly = speed.get(p.id)?.perMonth ?? 0;
      return {
        ...p, avgMonthly, isNew: speed.get(p.id)?.isNew ?? false,
        monthsCover: avgMonthly > 0 ? p.onHand / avgMonthly : null,
        status: p.onHand <= 0 ? "out" : p.onHand < p.reorderLevel ? "reorder" : "ok",
      };
    }),
  });
});

/**
 * Read-only numbers for the member's own area (what a medical rep sees):
 * sales and collections by month against their collection target, each
 * customer's sales, collections and balance, and sales by product.
 */
reports.get("/area-numbers", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const to = isoDate(c.req.query("to"), today());
  const from = isoDate(c.req.query("from"), `${to.slice(0, 7)}-01`);
  // The rep's own area unless the whole team is asked for. The collection target is personal, so it never sits next to the team's money.
  const own = await ownScope(c);
  const team = !!own && c.req.query("team") === "1";
  const scope = own && !team ? own : customerScope(c);
  const me = await myEmployee(c);
  const [target, monthly, customers, products] = await db.batch([
    db.prepare("SELECT collection_target AS target FROM employees WHERE company_id = ? AND id = ?").bind(co, me?.id ?? ""),
    db.prepare(
      `SELECT m, SUM(s) AS sales, SUM(col) AS collected FROM (
         SELECT substr(i.date,1,7) AS m, i.total AS s, 0 AS col FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}
         UNION ALL SELECT substr(n.date,1,7), -n.total, 0 FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${scope.sql}
         UNION ALL SELECT substr(r.date,1,7), 0, r.amount FROM receipts r JOIN customers cu ON cu.id = r.customer_id
          WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${scope.sql}
       ) GROUP BY m ORDER BY m`,
    ).bind(co, `${addMonthsIso(to, -11)}-01`, to),
    db.prepare(
      `SELECT cu.id, SUM(s) AS sales, SUM(col) AS collected FROM (
         SELECT i.customer_id AS id, i.total AS s, 0 AS col FROM sales_invoices i WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3
         UNION ALL SELECT n.customer_id, -n.total, 0 FROM credit_notes n WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3
         UNION ALL SELECT r.customer_id, 0, r.amount FROM receipts r WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3
       ) x JOIN customers cu ON cu.id = x.id WHERE ${scope.sql} GROUP BY cu.id`,
    ).bind(co, from, to),
    db.prepare(
      `SELECT p.name, SUM(x.q) AS units, SUM(x.v) AS sales FROM (
         SELECT l.product_id, l.qty AS q, l.net_amount AS v FROM sales_invoice_lines l
           JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
          WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${scope.sql}
         UNION ALL SELECT nl.product_id, -nl.qty, -nl.net_amount FROM credit_note_lines nl
           JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
          WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${scope.sql}
       ) x JOIN products p ON p.id = x.product_id GROUP BY p.id ORDER BY sales DESC`,
    ).bind(co, from, to),
  ]);
  const aging = await loadAging(db, co, to, scope);
  const flow = new Map((customers.results as { id: string; sales: number; collected: number }[]).map((r) => [r.id, r]));
  const rows = aging
    .map((a) => ({
      id: a.id, name: a.name, brick: a.brick, sales: flow.get(a.id)?.sales ?? 0, collected: flow.get(a.id)?.collected ?? 0,
      balance: a.balance, b0_30: a.b0_30, b31_60: a.b31_60, b61_90: a.b61_90, b90: a.b90, lastOrder: a.lastOrder, lastPayment: a.lastPayment,
    }))
    .filter((r) => r.sales || r.collected || r.balance);
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const months = monthsBetween(from, to);
  const t = team ? null : (target.results[0] as { target: number | null } | undefined)?.target ?? null;
  return c.json({
    from, to, hasTeam: !!own, team,
    kpis: {
      sales: sum((r) => r.sales), collected: sum((r) => r.collected), balance: sum((r) => r.balance), over90: sum((r) => r.b90),
      target: t != null ? t * months : null, monthlyTarget: t,
    },
    monthly: monthly.results, customers: rows, products: products.results,
  });
});

function addMonthsIso(date: string, k: number) {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + k);
  return d.toISOString().slice(0, 7);
}
const monthsBetween = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
