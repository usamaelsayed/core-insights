-- The Excel import set the receipt counter from the number of receipts, but
-- receipt numbers keep their sheet row, so a skipped blank row left the counter
-- pointing at a number already in use. Move every counter past the highest
-- number actually used. Only counters change; no document is touched.
UPDATE number_series
   SET next_no = (SELECT MAX(CAST(substr(r.number, length(number_series.prefix) + 1) AS INTEGER)) + 1
                    FROM receipts r WHERE r.company_id = number_series.company_id)
 WHERE series = 'receipt'
   AND next_no <= (SELECT MAX(CAST(substr(r.number, length(number_series.prefix) + 1) AS INTEGER))
                     FROM receipts r WHERE r.company_id = number_series.company_id);

UPDATE number_series
   SET next_no = (SELECT MAX(CAST(substr(i.number, length(number_series.prefix) + 1) AS INTEGER)) + 1
                    FROM sales_invoices i WHERE i.company_id = number_series.company_id)
 WHERE series = 'invoice'
   AND next_no <= (SELECT MAX(CAST(substr(i.number, length(number_series.prefix) + 1) AS INTEGER))
                     FROM sales_invoices i WHERE i.company_id = number_series.company_id);

UPDATE number_series
   SET next_no = (SELECT MAX(CAST(substr(n.number, length(number_series.prefix) + 1) AS INTEGER)) + 1
                    FROM credit_notes n WHERE n.company_id = number_series.company_id)
 WHERE series = 'credit_note'
   AND next_no <= (SELECT MAX(CAST(substr(n.number, length(number_series.prefix) + 1) AS INTEGER))
                     FROM credit_notes n WHERE n.company_id = number_series.company_id);
