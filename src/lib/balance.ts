/**
 * What a customer owed just before an invoice, in the order of the customer card:
 * by day, and within a day invoices (by number), then returns, then receipts. A receipt
 * dated the invoice's day may be paying that very invoice, so it comes after it.
 * number null (a sample invoice): after every invoice of that day, `skipId` aside.
 */
export async function balanceBefore(db: D1Database, x: { customerId: string; date: string; number: string | null; skipId?: string | null }): Promise<number> {
  const r = await db
    .prepare(
      `SELECT cu.opening_balance
            + (SELECT COALESCE(SUM(i.total), 0) FROM sales_invoices i WHERE i.customer_id = cu.id AND i.company_id = cu.company_id AND i.status = 'posted' AND i.id <> ?4
                 AND (i.date < ?2 OR (i.date = ?2 AND (?3 IS NULL OR LENGTH(i.number) < LENGTH(?3) OR (LENGTH(i.number) = LENGTH(?3) AND i.number < ?3)))))
            - (SELECT COALESCE(SUM(n.total), 0) FROM credit_notes n WHERE n.customer_id = cu.id AND n.company_id = cu.company_id AND n.status = 'posted' AND n.date < ?2)
            - (SELECT COALESCE(SUM(r.amount), 0) FROM receipts r WHERE r.customer_id = cu.id AND r.company_id = cu.company_id AND r.status = 'posted' AND COALESCE(r.cheque_status, '') <> 'bounced' AND r.date < ?2)
              AS balance
         FROM customers cu WHERE cu.id = ?1`,
    )
    .bind(x.customerId, x.date, x.number, x.skipId ?? "")
    .first<{ balance: number }>();
  return r?.balance ?? 0;
}
