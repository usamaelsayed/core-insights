// Receivables aging, the same way the Excel AR_Report does it: payments are
// assumed to settle the oldest debt first, so a customer's open balance is made
// of their NEWEST invoices. Opening balances are the oldest debt of all.

export type AgingInput = {
  customerId: string;
  opening: number; // piastres
  openingDate: string; // date the opening balance is aged from
  docs: { date: string; dueDate: string; amount: number }[]; // posted invoices
  credits: number; // receipts + credit notes, piastres
};

export type Aging = {
  balance: number;
  b0_30: number;
  b31_60: number;
  b61_90: number;
  b90: number;
  overdue: number;
};

const days = (from: string, to: string) => Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);

export function ageCustomer(x: AgingInput, asOf: string, defaultTerms: number): Aging {
  const invoiced = x.docs.reduce((s, d) => s + d.amount, 0);
  const balance = x.opening + invoiced - x.credits;
  const out: Aging = { balance, b0_30: 0, b31_60: 0, b61_90: 0, b90: 0, overdue: 0 };
  if (balance <= 0) return out;

  let left = balance;
  const pieces = [...x.docs]
    .sort((a, b) => b.date.localeCompare(a.date))
    .concat([{ date: x.openingDate, dueDate: addDays(x.openingDate, defaultTerms), amount: x.opening }]);
  for (const d of pieces) {
    if (left <= 0) break;
    const part = Math.min(left, Math.max(0, d.amount));
    if (!part) continue;
    left -= part;
    const age = days(d.date, asOf);
    if (age <= 30) out.b0_30 += part;
    else if (age <= 60) out.b31_60 += part;
    else if (age <= 90) out.b61_90 += part;
    else out.b90 += part;
    if (d.dueDate < asOf) out.overdue += part;
  }
  // Anything still left (credits smaller than history) sits in the oldest bucket.
  if (left > 0) {
    out.b90 += left;
    out.overdue += left;
  }
  return out;
}

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

/** Loads everything needed to age every visible customer in a company, as of a date. */
export async function loadAging(
  db: D1Database,
  companyId: string,
  asOf: string,
  scope: { sql: string; params: (string | number)[] },
) {
  const co = await db
    .prepare("SELECT default_terms_days, default_credit_limit, near_limit_bp, dormant_days, COALESCE(cash_start_date, '2000-01-01') AS start FROM companies WHERE id = ?")
    .bind(companyId)
    .first<{ default_terms_days: number; default_credit_limit: number; near_limit_bp: number; dormant_days: number; start: string }>();
  if (!co) throw new Error("company not found");

  const custs = await db
    .prepare(
      `SELECT cu.id, cu.code, cu.name, cu.opening_balance, cu.credit_limit, cu.terms_days,
              b.code AS brick, t.name AS territory, rg.name AS region, rp.name AS rep,
              (SELECT MAX(date) FROM sales_invoices i WHERE i.customer_id = cu.id AND i.status = 'posted' AND i.date <= ?2) AS last_order,
              (SELECT MAX(date) FROM receipts r WHERE r.customer_id = cu.id AND r.status = 'posted' AND r.date <= ?2) AS last_payment
         FROM customers cu
         JOIN bricks b ON b.id = cu.brick_id
         JOIN territories t ON t.id = b.territory_id
         JOIN regions rg ON rg.id = t.region_id
         LEFT JOIN rep_brick_assignments a ON a.brick_id = cu.brick_id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)
         LEFT JOIN reps rp ON rp.id = a.rep_id
        WHERE cu.company_id = ?1 AND ${scope.sql}`, // the scope's plain ? become ?3, ?4, …
    )
    .bind(companyId, asOf, ...scope.params)
    .all<{
      id: string; code: string; name: string; opening_balance: number; credit_limit: number | null; terms_days: number | null;
      brick: string; territory: string; region: string; rep: string | null; last_order: string | null; last_payment: string | null;
    }>();

  const inv = await db
    .prepare("SELECT customer_id, date, due_date, total FROM sales_invoices WHERE company_id = ? AND status = 'posted' AND date <= ?")
    .bind(companyId, asOf)
    .all<{ customer_id: string; date: string; due_date: string; total: number }>();
  const cred = await db
    .prepare(
      `SELECT customer_id, SUM(amount) AS amount FROM (
         SELECT customer_id, amount FROM receipts WHERE company_id = ?1 AND status = 'posted' AND date <= ?2 AND COALESCE(cheque_status, '') <> 'bounced'
         UNION ALL SELECT customer_id, total FROM credit_notes WHERE company_id = ?1 AND status = 'posted' AND date <= ?2
       ) GROUP BY customer_id`,
    )
    .bind(companyId, asOf)
    .all<{ customer_id: string; amount: number }>();

  const docs = new Map<string, AgingInput["docs"]>();
  for (const i of inv.results) {
    const list = docs.get(i.customer_id) ?? [];
    list.push({ date: i.date, dueDate: i.due_date, amount: i.total });
    docs.set(i.customer_id, list);
  }
  const credits = new Map(cred.results.map((r) => [r.customer_id, r.amount]));

  return custs.results.map((cu) => {
    const a = ageCustomer(
      { customerId: cu.id, opening: cu.opening_balance, openingDate: co.start, docs: docs.get(cu.id) ?? [], credits: credits.get(cu.id) ?? 0 },
      asOf,
      cu.terms_days ?? co.default_terms_days,
    );
    const limit = cu.credit_limit ?? co.default_credit_limit;
    const creditStatus = a.balance > limit ? "over_limit" : a.balance > (limit * co.near_limit_bp) / 10000 ? "near_limit" : "ok";
    const daysSinceOrder = cu.last_order ? Math.floor((Date.parse(asOf) - Date.parse(cu.last_order)) / 86_400_000) : null;
    const action =
      a.b90 > 0 ? "collect_90" : creditStatus === "over_limit" ? "stop_credit" : a.overdue > 0 ? "follow_up" :
      daysSinceOrder !== null && daysSinceOrder > co.dormant_days ? "dormant" : "ok";
    return {
      id: cu.id, code: cu.code, name: cu.name, region: cu.region, territory: cu.territory, brick: cu.brick, rep: cu.rep,
      creditLimit: limit, termsDays: cu.terms_days ?? co.default_terms_days, opening: cu.opening_balance,
      ...a, creditStatus, lastOrder: cu.last_order, lastPayment: cu.last_payment, daysSinceOrder, action,
    };
  });
}
