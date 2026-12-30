import { Hono } from "hono";
import { loadAging } from "../lib/aging";
import { loadPace } from "../lib/pace";
import { canSeeCost, employeeScope } from "../lib/scope";
import type { AppEnv } from "../types";
import { dashScope } from "./reports";
import { areaResult, LINE_VALUE, quarterOf, quarterRange } from "./targets";

// The detailed half of the dashboard: what changed, who and what is behind it,
// and what needs a decision. Read-only; figures follow the same definitions as
// /dashboard (sales net of returns), /ar (aging) and /pnl (net profit).
export const insights = new Hono<AppEnv>();

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const FINANCE = ["owner", "accountant", "sales_manager", "viewer"];
/** Length of the "recent against before" comparison used across the page. */
const TREND = 90;

type Doc = { id: string; kind: "inv" | "ret" | "rec"; date: string; customer: string; amount: number };
type Line = { kind: "inv" | "ret"; date: string; customer: string; product: string; qty: number; net: number; list: number; cost: number };

/** Change against before; null when there is nothing before to compare with. */
const change = (now: number, before: number) => (before > 0 ? now / before - 1 : null);
const total = <T>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + f(r), 0);

insights.get("/insights", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { from, to, repId, scope, docScope } = await dashScope(c);
  const cost = canSeeCost(c);
  // Expenses belong to the whole company, so they are left out when one rep's area is chosen.
  const finance = cost && !repId && FINANCE.includes(c.get("role"));

  const nowFrom = addDays(to, 1 - TREND), prevFrom = addDays(to, 1 - 2 * TREND), prevTo = addDays(nowFrom, -1);
  const start = from < prevFrom ? from : prevFrom;

  const [docsQ, linesQ, histQ, stockQ, prodQ, monthCostQ, catQ, repQ, areaQ, fieldQ, compQ] = await db.batch([
    db.prepare(
      `SELECT i.id, 'inv' AS kind, i.date, i.customer_id AS customer, i.total AS amount FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}
       UNION ALL SELECT n.id, 'ret', n.date, n.customer_id, n.total FROM credit_notes n JOIN customers cu ON cu.id = n.customer_id
        WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}
       UNION ALL SELECT r.id, 'rec', r.date, r.customer_id, r.amount FROM receipts r JOIN customers cu ON cu.id = r.customer_id
        WHERE r.company_id = ?1 AND r.status = 'posted' AND r.date BETWEEN ?2 AND ?3 AND ${docScope("r")}`,
    ).bind(co, start, to),
    db.prepare(
      `SELECT 'inv' AS kind, i.date, i.customer_id AS customer, l.product_id AS product, l.qty, l.net_amount AS net, l.qty * l.unit_price AS list, l.qty * l.unit_cost AS cost
         FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id JOIN customers cu ON cu.id = i.customer_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date BETWEEN ?2 AND ?3 AND ${docScope("i")}
       UNION ALL SELECT 'ret', n.date, n.customer_id, nl.product_id, nl.qty, nl.net_amount, 0, nl.qty * nl.unit_cost
         FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id JOIN customers cu ON cu.id = n.customer_id
        WHERE n.company_id = ?1 AND n.status = 'posted' AND n.date BETWEEN ?2 AND ?3 AND ${docScope("n")}`,
    ).bind(co, start, to),
    // Every customer's whole buying history, for "new", "stopped" and the usual gap between orders.
    db.prepare(
      `SELECT i.customer_id AS id, MIN(i.date) AS first, MAX(i.date) AS last, COUNT(DISTINCT i.date) AS orders, SUM(i.total) AS amount
         FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
        WHERE i.company_id = ?1 AND i.status = 'posted' AND i.date <= ?2 AND ${docScope("i")} GROUP BY i.customer_id`,
    ).bind(co, to),
    db.prepare("SELECT product_id AS product, batch_no AS batch, expiry_date AS expiry, on_hand AS onHand, stock_value AS value FROM v_batch_stock WHERE company_id = ? AND on_hand > 0 ORDER BY expiry_date").bind(co),
    db.prepare("SELECT p.id, p.name, p.active, COALESCE(p.reorder_level, co.default_reorder_level) AS reorderLevel FROM products p JOIN companies co ON co.id = p.company_id WHERE p.company_id = ?").bind(co),
    // Costs that never pass through an invoice line: stock written off, samples, and returned goods not put back.
    db.prepare(
      `SELECT substr(a.date,1,7) AS m, SUM(-l.qty * b.unit_cost) AS amount FROM stock_adjustment_lines l JOIN stock_adjustments a ON a.id = l.adjustment_id JOIN batches b ON b.id = l.batch_id
        WHERE a.company_id = ?1 AND a.status = 'posted' AND a.reason IN ('expired','damaged','other','count','sample') AND a.date BETWEEN ?2 AND ?3 GROUP BY 1
       UNION ALL SELECT substr(n.date,1,7), SUM(nl.qty * nl.unit_cost) FROM credit_note_lines nl JOIN credit_notes n ON n.id = nl.credit_note_id
        WHERE n.company_id = ?1 AND n.status = 'posted' AND nl.restock <> 1 AND n.date BETWEEN ?2 AND ?3 GROUP BY 1`,
    ).bind(co, from, to),
    db.prepare(
      `SELECT k.name, k.pnl_treatment AS treatment, substr(e.date,1,7) AS m, SUM(e.amount) AS amount
         FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
        WHERE e.company_id = ?1 AND e.status = 'posted' AND e.date BETWEEN ?2 AND ?3 AND k.pnl_treatment IN ('other_income','operating_expense') GROUP BY k.id, m`,
    ).bind(co, from, to),
    db.prepare(
      `SELECT r.id AS repId, e.id AS employeeId, e.full_name AS name FROM reps r JOIN employees e ON e.id = r.employee_id
        WHERE r.company_id = ?1 AND e.status = 'active' AND ${employeeScope(c, "e")} ${repId ? "AND r.id = ?2" : "AND ?2 = ''"} ORDER BY e.full_name`,
    ).bind(co, repId ?? ""),
    db.prepare(
      `SELECT cu.id AS customer, cu.name, cu.active, b.id AS brick, b.code AS area,
              (SELECT COALESCE(e.full_name, r.name) FROM rep_brick_assignments a JOIN reps r ON r.id = a.rep_id LEFT JOIN employees e ON e.id = r.employee_id
                WHERE a.brick_id = b.id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2) LIMIT 1) AS rep
         FROM customers cu JOIN bricks b ON b.id = cu.brick_id WHERE cu.company_id = ?1 AND ${scope.sql}`,
    ).bind(co, to),
    db.prepare(
      `SELECT r.id AS repId,
              (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = r.employee_id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS visits,
              (SELECT COUNT(DISTINCT v.date) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = r.employee_id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS days,
              (SELECT COUNT(*) FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = ?1 AND p.employee_id = r.employee_id AND EXISTS (SELECT 1 FROM plan_weeks w WHERE w.company_id = p.company_id AND w.employee_id = p.employee_id AND w.status = 'approved' AND i.date BETWEEN w.week AND date(w.week, '+6 days')) AND i.date BETWEEN ?2 AND ?3) AS planned,
              (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = r.employee_id AND v.status = 'done' AND v.plan_item_id IS NOT NULL AND v.date BETWEEN ?2 AND ?3) AS fromPlan,
              (SELECT COUNT(*) FROM doctors d WHERE d.company_id = ?1 AND d.status = 'approved' AND d.brick_id IN (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?3 AND (a.valid_to IS NULL OR a.valid_to >= ?3))) AS doctors,
              (SELECT COUNT(*) FROM doctors d WHERE d.company_id = ?1 AND d.status = 'approved' AND d.potential = 'A' AND d.brick_id IN (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?3 AND (a.valid_to IS NULL OR a.valid_to >= ?3))) AS doctorsA,
              (SELECT COUNT(DISTINCT v.doctor_id) FROM visits v JOIN doctors d ON d.id = v.doctor_id WHERE v.company_id = ?1 AND v.employee_id = r.employee_id AND v.status = 'done' AND d.status = 'approved' AND v.date BETWEEN ?2 AND ?3
                 AND d.brick_id IN (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?3 AND (a.valid_to IS NULL OR a.valid_to >= ?3))) AS seen,
              (SELECT COUNT(DISTINCT v.doctor_id) FROM visits v JOIN doctors d ON d.id = v.doctor_id WHERE v.company_id = ?1 AND v.employee_id = r.employee_id AND v.status = 'done' AND d.status = 'approved' AND d.potential = 'A' AND v.date BETWEEN ?2 AND ?3
                 AND d.brick_id IN (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?3 AND (a.valid_to IS NULL OR a.valid_to >= ?3))) AS seenA
         FROM reps r WHERE r.company_id = ?1`,
    ).bind(co, from, to),
    db.prepare("SELECT dormant_days AS dormant, expiry_warn_days AS warn FROM companies WHERE id = ?").bind(co),
  ]);

  const docs = docsQ.results as Doc[];
  const lines = linesQ.results as Line[];
  const hist = new Map((histQ.results as { id: string; first: string; last: string; orders: number; amount: number }[]).map((h) => [h.id, h]));
  const products = prodQ.results as { id: string; name: string; active: number; reorderLevel: number }[];
  const custs = new Map((areaQ.results as { customer: string; name: string; active: number; brick: string; area: string; rep: string | null }[]).map((x) => [x.customer, x]));
  const reps = repQ.results as { repId: string; employeeId: string; name: string }[];
  const { dormant, warn } = compQ.results[0] as { dormant: number; warn: number };

  const inPeriod = (d: string) => d >= from && d <= to;
  const recent = (d: string) => d >= nowFrom && d <= to;
  const before = (d: string) => d >= prevFrom && d <= prevTo;
  const sign = (k: string) => (k === "ret" ? -1 : 1);
  const salesOf = (rows: Doc[]) => total(rows, (d) => (d.kind === "rec" ? 0 : sign(d.kind) * d.amount));
  const paidOf = (rows: Doc[]) => total(rows, (d) => (d.kind === "rec" ? d.amount : 0));
  const profitOf = (rows: Line[]) => total(rows, (l) => sign(l.kind) * (l.net - l.cost));
  const buyers = (rows: Doc[]) => new Set(rows.filter((d) => d.kind === "inv").map((d) => d.customer)).size;
  const invoices = (rows: Doc[]) => rows.filter((d) => d.kind === "inv");
  // A trend needs a full "before": without any record that old, there is nothing to compare.
  const firstEver = [...hist.values()].reduce((m, h) => (h.first < m ? h.first : m), "9999-12-31");
  const hasBefore = firstEver <= addDays(prevFrom, 15);
  const trend = (rows: Doc[], f: (r: Doc[]) => number) =>
    hasBefore ? change(f(rows.filter((d) => recent(d.date))), f(rows.filter((d) => before(d.date)))) : null;

  const P = docs.filter((d) => inPeriod(d.date));
  const L = lines.filter((l) => inPeriod(l.date));
  const sales = salesOf(P), collected = paidOf(P);
  const returned = total(P, (d) => (d.kind === "ret" ? d.amount : 0));

  // ── Last 30 days against the 30 before ──
  const last = (n: number, skip: number) => {
    const a = addDays(to, 1 - n - skip), b = addDays(to, -skip);
    const rows = docs.filter((d) => d.date >= a && d.date <= b);
    const ls = lines.filter((l) => l.date >= a && l.date <= b);
    const inv = invoices(rows).length;
    return {
      from: a, to: b, sales: salesOf(rows), collected: paidOf(rows), invoices: inv, customers: buyers(rows),
      avgInvoice: inv ? total(invoices(rows), (d) => d.amount) / inv : 0, profit: cost ? profitOf(ls) : null,
      newCustomers: [...hist.values()].filter((h) => h.first >= a && h.first <= b).length,
    };
  };
  const pulse = { now: last(30, 0), before: last(30, 30) };

  // ── Month by month ──
  const cats = catQ.results as { name: string; treatment: string; m: string; amount: number }[];
  const extra = monthCostQ.results as { m: string; amount: number }[];
  const monthSet = new Set([...P.map((d) => d.date.slice(0, 7)), ...(finance ? [...cats, ...extra].map((x) => x.m) : [])]);
  const monthly = [...monthSet].sort().map((m) => {
    const rows = P.filter((d) => d.date.startsWith(m));
    const profit = profitOf(L.filter((l) => l.date.startsWith(m)));
    const expenses = total(cats, (x) => (x.m === m && x.treatment === "operating_expense" ? x.amount : 0));
    const other = total(cats, (x) => (x.m === m && x.treatment === "other_income" ? x.amount : 0));
    const lost = total(extra, (x) => (x.m === m ? x.amount : 0));
    return {
      m, invoices: invoices(rows).length, customers: buyers(rows), sales: salesOf(rows), collected: paidOf(rows),
      profit: cost ? profit : null, expenses: finance ? expenses : null, net: finance ? profit - lost + other - expenses : null,
    };
  });
  const expensesTotal = total(monthly, (x) => x.expenses ?? 0);
  const net = finance ? total(monthly, (x) => x.net ?? 0) : null;
  const catNames = [...new Set(cats.filter((x) => x.treatment === "operating_expense").map((x) => x.name))];
  const expenses = finance
    ? catNames.map((name) => ({ name, amount: total(cats, (x) => (x.name === name && x.treatment === "operating_expense" ? x.amount : 0)) })).sort((a, b) => b.amount - a.amount)
    : null;

  // ── Products, with what is left of them ──
  const stock = stockQ.results as { product: string; batch: string; expiry: string; onHand: number; value: number }[];
  // Stock serves the whole company, so its selling speed ignores the rep filter (same as the stock page).
  const speed = await loadPace(db, co, to);
  const byProduct = products.map((p) => {
    const ls = L.filter((l) => l.product === p.id);
    const inv = ls.filter((l) => l.kind === "inv");
    const list = total(inv, (l) => l.list), netInv = total(inv, (l) => l.net), unitsInv = total(inv, (l) => l.qty);
    const value = total(ls, (l) => sign(l.kind) * l.net);
    const profit = profitOf(ls);
    const all = lines.filter((l) => l.product === p.id);
    const span = (f: (d: string) => boolean) => total(all, (l) => (f(l.date) ? sign(l.kind) * l.net : 0));
    const onHand = total(stock, (s) => (s.product === p.id ? s.onHand : 0));
    const sp = speed.get(p.id);
    const perMonth = sp?.perMonth ?? 0;
    const cover = perMonth > 0 ? onHand / perMonth : null;
    return {
      id: p.id, name: p.name, active: p.active, units: total(ls, (l) => sign(l.kind) * l.qty), sales: value, share: sales ? value / sales : 0,
      trend: hasBefore ? change(span(recent), span(before)) : null,
      avgPrice: unitsInv ? netInv / unitsInv : null, discount: list ? 1 - netInv / list : null,
      profit: cost ? profit : null, margin: cost && value > 0 ? profit / value : null,
      customers: new Set(inv.map((l) => l.customer)).size,
      onHand, perMonth, isNew: sp?.isNew ?? false, since: sp?.since ?? null, stockDays: sp?.days ?? 0, cover, reorderLevel: p.reorderLevel, value: cost ? total(stock, (s) => (s.product === p.id ? s.value : 0)) : null,
      runsOut: cover != null && onHand > 0 && !sp?.isNew ? addDays(to, Math.round(cover * 30)) : null,
    };
  }).filter((p) => p.active || p.sales || p.onHand).sort((a, b) => b.sales - a.sales);

  // ── Batches: at today's selling speed, what will still be on the shelf when it expires? Oldest goes first. ──
  const used = new Map<string, number>();
  const batches = stock.map((s) => {
    const sp = speed.get(s.product);
    const perDay = (sp?.perMonth ?? 0) / 30;
    const days = daysBetween(to, s.expiry);
    const already = used.get(s.product) ?? 0;
    const canSell = Math.max(0, Math.min(s.onHand, perDay * Math.max(0, days) - already));
    used.set(s.product, already + canSell);
    // Too new to project: its speed says nothing yet about the years ahead.
    const tooNew = sp?.isNew ?? false;
    const left = tooNew ? 0 : Math.round(s.onHand - canSell);
    return {
      tooNew,
      product: products.find((p) => p.id === s.product)?.name ?? "", batch: s.batch, expiry: s.expiry, days, onHand: s.onHand,
      left, value: cost ? s.value : null, atRisk: cost ? Math.round((s.value * left) / s.onHand) : null,
    };
  });

  // ── Areas ──
  const aging = await loadAging(db, co, to, scope);
  const ageOf = new Map(aging.map((a) => [a.id, a]));
  const bricks = [...new Map([...custs.values()].map((x) => [x.brick, x])).values()];
  const inBrick = (b: string) => (d: { customer: string }) => custs.get(d.customer)?.brick === b;
  const areas = bricks.map((b) => {
    const mine = inBrick(b.brick);
    const rows = P.filter(mine), all = docs.filter(mine), ls = L.filter(mine);
    const s = salesOf(rows), inv = invoices(rows);
    const owed = aging.filter((a) => custs.get(a.id)?.brick === b.brick);
    const profit = profitOf(ls);
    return {
      id: b.brick, area: b.area, rep: b.rep, sales: s, share: sales ? s / sales : 0, trend: trend(all, salesOf), collected: paidOf(rows),
      collectionRate: s > 0 ? paidOf(rows) / s : null, balance: total(owed, (a) => a.balance), over90: total(owed, (a) => a.b90),
      customers: buyers(rows), allCustomers: [...custs.values()].filter((x) => x.brick === b.brick && x.active).length,
      invoices: inv.length, avgInvoice: inv.length ? total(inv, (d) => d.amount) / inv.length : null,
      profit: cost ? profit : null, margin: cost && s > 0 ? profit / s : null,
    };
  }).filter((a) => a.sales || a.collected || a.balance).sort((a, b) => b.sales - a.sales);
  const matrix = {
    products: byProduct.filter((p) => p.sales > 0).slice(0, 10).map((p) => ({ id: p.id, name: p.name })),
    cells: areas.filter((a) => a.sales > 0).map((a) => ({
      area: a.area,
      values: byProduct.filter((p) => p.sales > 0).slice(0, 10).map((p) => total(L.filter((l) => l.product === p.id && inBrick(a.id)(l)), (l) => sign(l.kind) * l.net)),
    })),
  };

  // ── Customers ──
  const customers = [...custs.values()].map((x) => {
    const h = hist.get(x.customer), a = ageOf.get(x.customer);
    const rows = P.filter((d) => d.customer === x.customer);
    const silent = h ? daysBetween(h.last, to) : null;
    const gap = h && h.orders >= 3 ? daysBetween(h.first, h.last) / (h.orders - 1) : null;
    const state = !h ? "never" : silent! > dormant ? "stopped" : gap != null && silent! > Math.max(14, gap * 1.5) ? "late" : h.first >= addDays(to, -60) ? "new" : "regular";
    return {
      id: x.customer, name: x.name, area: x.area, rep: x.rep, sales: salesOf(rows), share: sales ? salesOf(rows) / sales : 0,
      trend: trend(docs.filter((d) => d.customer === x.customer), salesOf), collected: paidOf(rows), invoices: invoices(rows).length,
      balance: a?.balance ?? 0, over90: a?.b90 ?? 0, overdue: a?.overdue ?? 0, lastOrder: h?.last ?? null, lastPayment: a?.lastPayment ?? null, silent, gap, bought: h?.amount ?? 0, state,
    };
  });
  const ranked = customers.filter((x) => x.sales > 0).sort((a, b) => b.sales - a.sales);
  const toChase = customers.filter((x) => x.state === "stopped" || x.state === "late").sort((a, b) => b.bought - a.bought);
  const groups = ["regular", "new", "late", "stopped"].map((state) => {
    const g = customers.filter((x) => x.state === state);
    return { state, count: g.length, sales: total(g, (x) => x.sales) };
  });

  const debt = {
    balance: total(aging, (a) => a.balance), credit: total(aging, (a) => Math.min(0, a.balance)),
    b0_30: total(aging, (a) => a.b0_30), b31_60: total(aging, (a) => a.b31_60), b61_90: total(aging, (a) => a.b61_90), b90: total(aging, (a) => a.b90), overdue: total(aging, (a) => a.overdue),
  };
  const recentSales = salesOf(docs.filter((d) => recent(d.date)));
  // Days to collect: how many days of recent sales are still owed.
  const dso = recentSales > 0 ? debt.balance / (recentSales / TREND) : null;

  // ── People ──
  const q = quarterOf(to), qr = quarterRange(q);
  const { results: tv } = await db.prepare(
    `SELECT t.employee_id AS id, SUM(${LINE_VALUE}) AS value FROM targets t JOIN target_lines l ON l.target_id = t.id
      WHERE t.company_id = ? AND t.quarter = ? AND t.status = 'approved' GROUP BY t.employee_id`,
  ).bind(co, q).all<{ id: string; value: number }>();
  const targetOf = new Map(tv.map((x) => [x.id, x.value]));
  const field = new Map((fieldQ.results as Record<string, any>[]).map((x) => [x.repId as string, x]));
  const people = await Promise.all(reps.map(async (r) => {
    const { repId: _id, ...f } = field.get(r.repId) ?? {};
    const target = targetOf.get(r.employeeId) ?? null;
    const done = await areaResult(db, co, r.repId, qr.from, to < qr.to ? to : qr.to);
    return { id: r.repId, name: r.name, ...f, target, quarterSales: done.sales, quarterCollected: done.collected } as Record<string, any> & { id: string; name: string; target: number | null; quarterSales: number };
  }));

  // ── Where the company stands today: what it owns and owes, whatever period is chosen. ──
  // Cash follows /cash-position (a cheque counts once cleared); goods on hand count at cost, never as profit.
  const pos = finance
    ? await db.prepare(
        `WITH co AS (SELECT opening_cash AS opening, COALESCE(cash_start_date, '2000-01-01') AS start FROM companies WHERE id = ?1)
         SELECT (SELECT opening FROM co)
              + (SELECT COALESCE(SUM(amount),0) FROM receipts WHERE company_id = ?1 AND status = 'posted' AND date >= (SELECT start FROM co) AND (method <> 'cheque' OR cheque_status = 'cleared'))
              + (SELECT COALESCE(SUM(CASE WHEN k.flow = 'in' THEN e.amount ELSE -e.amount END),0) FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
                  WHERE e.company_id = ?1 AND e.status = 'posted' AND e.date >= (SELECT start FROM co))
              - (SELECT COALESCE(SUM(amount),0) FROM supplier_payments WHERE company_id = ?1 AND status = 'posted' AND date >= (SELECT start FROM co)) AS cash,
                (SELECT COALESCE(SUM(amount),0) FROM receipts WHERE company_id = ?1 AND status = 'posted' AND method = 'cheque' AND cheque_status IN ('received','deposited')) AS cheques,
                (SELECT COALESCE(SUM(balance),0) FROM v_customer_balance WHERE company_id = ?1) AS receivables,
                (SELECT COALESCE(SUM(stock_value),0) FROM v_batch_stock WHERE company_id = ?1) AS stock,
                (SELECT COALESCE(SUM(opening_balance),0) FROM suppliers WHERE company_id = ?1)
              + (SELECT COALESCE(SUM(amount),0) FROM supplier_bills WHERE company_id = ?1 AND status = 'posted')
              - (SELECT COALESCE(SUM(amount),0) FROM supplier_payments WHERE company_id = ?1 AND status = 'posted') AS payables,
                (SELECT COALESCE(SUM(e.amount),0) FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
                  WHERE e.company_id = ?1 AND e.status = 'posted' AND k.flow = 'in' AND k.pnl_treatment = 'not_in_pnl') AS funding,
                -- Everything put into the company: what it started with, plus partners' money less what they took back.
                (SELECT opening FROM co)
              + (SELECT COALESCE(SUM(CASE WHEN k.flow = 'in' THEN e.amount ELSE -e.amount END),0) FROM cash_entries e JOIN cash_categories k ON k.id = e.category_id
                  WHERE e.company_id = ?1 AND e.status = 'posted' AND k.pnl_treatment = 'not_in_pnl' AND e.date >= (SELECT start FROM co))
              + (SELECT COALESCE(SUM(opening_balance),0) FROM customers WHERE company_id = ?1)
              - (SELECT COALESCE(SUM(opening_balance),0) FROM suppliers WHERE company_id = ?1)
              + (SELECT COALESCE(SUM(m.qty * b.unit_cost),0) FROM stock_movements m JOIN batches b ON b.id = m.batch_id
                  WHERE m.company_id = ?1 AND m.source_type = 'goods_receipt' AND m.date <= (SELECT start FROM co)) AS invested`,
      ).bind(co).first<{ cash: number; cheques: number; receivables: number; stock: number; payables: number; funding: number; invested: number }>()
    : null;
  // Sales needed each month for gross profit to cover expenses; a short period says too little.
  const months = (daysBetween(from, to) + 1) / (365 / 12);
  const grossMargin = sales > 0 ? profitOf(L) / sales : 0;
  const position = pos && {
    ...pos, total: pos.cash + pos.cheques + pos.receivables + pos.stock - pos.payables,
    slowStock: total(byProduct.filter((p) => p.onHand > 0 && !p.isNew && (p.cover == null || p.cover > 12)), (p) => p.value ?? 0),
    newStock: total(byProduct.filter((p) => p.onHand > 0 && p.isNew), (p) => p.value ?? 0),
    monthlyExpenses: months >= 2 ? expensesTotal / months : null, monthlySales: months >= 2 ? sales / months : null,
    breakEven: months >= 2 && grossMargin > 0 ? expensesTotal / months / grossMargin : null,
  };

  // ── What needs a decision, worst first ──
  const top = (rows: { name: string }[]) => rows.slice(0, 3).map((x) => x.name);
  const decisions: { kind: string; tone: "bad" | "warn" | "info"; count?: number; amount?: number | null; rate?: number; names?: string[]; to: string }[] = [];
  const add = (on: unknown, d: (typeof decisions)[number]) => { if (on) decisions.push(d); };
  const old = customers.filter((x) => x.over90 > 0).sort((a, b) => b.over90 - a.over90);
  add(old.length, { kind: "oldDebt", tone: "bad", count: old.length, amount: total(old, (x) => x.over90), names: top(old), to: "ar" });
  add(net != null && net < 0, { kind: "loss", tone: "bad", amount: net, to: "pnl" });
  const out = byProduct.filter((p) => p.active && p.perMonth > 0 && (p.onHand <= 0 || p.cover! < 1.5)).sort((a, b) => (a.cover ?? 0) - (b.cover ?? 0));
  add(out.length, { kind: "runningOut", tone: "bad", count: out.length, names: top(out), to: "inventory" });
  const risk = batches.filter((b) => b.left > 0).sort((a, b) => (b.atRisk ?? b.left) - (a.atRisk ?? a.left));
  add(risk.length, { kind: "expiryRisk", tone: risk.some((b) => b.days <= warn) ? "bad" : "warn", count: risk.length, amount: cost ? total(risk, (b) => b.atRisk ?? 0) : null, names: [...new Set(risk.map((b) => b.product))].slice(0, 3), to: "inventory" });
  const stopped = toChase.filter((x) => x.state === "stopped"), late = toChase.filter((x) => x.state === "late");
  add(stopped.length, { kind: "stopped", tone: "warn", count: stopped.length, amount: total(stopped, (x) => x.bought), names: top(stopped), to: "customers" });
  add(late.length, { kind: "late", tone: "warn", count: late.length, names: top(late), to: "customers" });
  const down = areas.filter((a) => a.trend != null && a.trend < -0.15 && a.share > 0.03);
  for (const a of down) add(true, { kind: "areaDown", tone: "warn", rate: a.trend!, names: [a.area, ...(a.rep ? [a.rep] : [])], to: c.get("role") === "rep" ? "customers" : "sales-map" });
  for (const a of areas.filter((x) => x.collectionRate != null && x.collectionRate < 0.8 && x.sales > sales * 0.03))
    add(true, { kind: "lowCollection", tone: "warn", rate: a.collectionRate!, amount: a.balance, names: [a.area], to: "ar" });
  const pDown = byProduct.filter((p) => p.trend != null && p.trend < -0.2 && p.share > 0.03);
  for (const p of pDown) add(true, { kind: "productDown", tone: "warn", rate: p.trend!, names: [p.name], to: "products" });
  const top3 = total(ranked.slice(0, 3), (x) => x.share);
  add(ranked.length > 5 && top3 > 0.4, { kind: "concentration", tone: "info", rate: top3, names: top(ranked), to: "customers" });
  const noTarget = people.filter((p) => p.target == null);
  add(noTarget.length && c.get("role") !== "rep", { kind: "noTarget", tone: "info", count: noTarget.length, names: top(noTarget), to: "targets" });
  const order = { bad: 0, warn: 1, info: 2 };
  decisions.sort((a, b) => order[a.tone] - order[b.tone]);

  const inv = invoices(P);
  return c.json({
    from, to, trendFrom: hasBefore ? nowFrom : null, prevFrom, prevTo, quarter: q, decisions, position, pulse,
    totals: {
      sales, collected, invoices: inv.length, avgInvoice: inv.length ? total(inv, (d) => d.amount) / inv.length : null, returned,
      grossProfit: finance ? profitOf(L) : null, returnRate: sales + returned ? returned / (sales + returned) : null, newCustomers: [...hist.values()].filter((h) => inPeriod(h.first)).length,
      dso, expenses: finance ? expensesTotal : null, net, netMargin: finance && sales ? net! / sales : null,
    },
    monthly, products: byProduct, batches, areas, matrix, debt, groups,
    customers: ranked.slice(0, 20), customerCount: ranked.length, top3, chase: toChase.slice(0, 25), chaseCount: toChase.length, expenses, people,
  });
});
