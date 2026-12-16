// How fast each product sells, counted only over the days it was on the shelf.
// Goods that arrived last week must not have their sales spread over three months,
// and a product that ran out is not "slow" for the days there was nothing to sell.

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

/** The period looked at, and how long a product must have been on sale before it is judged. */
export const PACE_DAYS = 90;
/** Out of stock for longer than this, a product starts afresh when it comes back. */
const RESTART_DAYS = 30;

export type Pace = {
  perMonth: number; // units per 30 days on the shelf
  days: number; // days on the shelf in the period
  since: string | null; // when the current run in stock began
  isNew: boolean; // has not completed the period yet: too early to call slow or fast
};

/** `moves`: net stock movement per product and day, whole history, oldest first. `sold`: units sold per product in the period. */
export function pace(moves: { product: string; date: string; qty: number }[], sold: Map<string, number>, to: string): Map<string, Pace> {
  const from = addDays(to, 1 - PACE_DAYS);
  const byProduct = new Map<string, { date: string; qty: number }[]>();
  for (const m of moves) {
    if (m.date > to) continue;
    if (!byProduct.has(m.product)) byProduct.set(m.product, []);
    byProduct.get(m.product)!.push(m);
  }
  const out = new Map<string, Pace>();
  for (const [product, list] of byProduct) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    // Stretches of days with goods on the shelf (the day they run out included).
    const runs: { from: string; to: string }[] = [];
    let balance = 0;
    for (const m of list) {
      const was = balance > 0;
      balance += m.qty;
      if (was) runs[runs.length - 1].to = m.date;
      else if (balance > 0) runs.push({ from: m.date, to: m.date });
    }
    if (balance > 0) runs[runs.length - 1].to = to;

    let days = 0, since: string | null = null, lastEnd: string | null = null;
    for (const r of runs) {
      if (since == null || (lastEnd && addDays(lastEnd, RESTART_DAYS) < r.from)) since = r.from;
      const a: string = r.from > from ? r.from : from;
      if (r.to >= a) days += Math.round((Date.parse(r.to) - Date.parse(a)) / DAY) + 1;
      lastEnd = r.to;
    }
    const units = sold.get(product) ?? 0;
    out.set(product, { perMonth: units > 0 ? (units / Math.max(1, days)) * 30 : 0, days, since, isNew: since != null && since > from });
  }
  return out;
}

export async function loadPace(db: D1Database, companyId: string, to: string) {
  const [moves, sold] = await db.batch([
    db.prepare(
      `SELECT b.product_id AS product, m.date, SUM(m.qty) AS qty FROM stock_movements m JOIN batches b ON b.id = m.batch_id
        WHERE m.company_id = ? AND m.date <= ? GROUP BY b.product_id, m.date ORDER BY m.date`,
    ).bind(companyId, to),
    db.prepare(
      `SELECT l.product_id AS product, SUM(l.qty) AS qty FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
        WHERE i.company_id = ? AND i.status = 'posted' AND i.date BETWEEN ? AND ? GROUP BY l.product_id`,
    ).bind(companyId, addDays(to, 1 - PACE_DAYS), to),
  ]);
  return pace(
    moves.results as { product: string; date: string; qty: number }[],
    new Map((sold.results as { product: string; qty: number }[]).map((x) => [x.product, x.qty])), to,
  );
}
