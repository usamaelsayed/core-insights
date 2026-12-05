-- Per-customer and per-invoice lookups. The existing indexes start with
-- company_id, so the views' correlated subqueries (WHERE customer_id = ? or
-- WHERE invoice_id = ?) could not use them and scanned the whole table once
-- per customer. On 2026-12-05 the customer list and receivables report read
-- about 6.4 million rows in a day and hit D1's free daily limit.
CREATE INDEX IF NOT EXISTS invoices_by_customer     ON sales_invoices(customer_id, status, date);
CREATE INDEX IF NOT EXISTS receipts_by_customer     ON receipts(customer_id, status, date);
CREATE INDEX IF NOT EXISTS credit_notes_by_customer ON credit_notes(customer_id, status);
CREATE INDEX IF NOT EXISTS credit_notes_by_invoice  ON credit_notes(invoice_id, status);
CREATE INDEX IF NOT EXISTS alloc_by_invoice         ON receipt_allocations(invoice_id);
CREATE INDEX IF NOT EXISTS alloc_by_receipt         ON receipt_allocations(receipt_id);
CREATE INDEX IF NOT EXISTS movements_by_batch       ON stock_movements(batch_id);
CREATE INDEX IF NOT EXISTS rba_by_brick             ON rep_brick_assignments(brick_id, valid_from);
