-- Give the newer document types readable prefixes (SB-12, SP-3, ADJ-7) for
-- series that have not been used yet. Used series keep their numbering.
UPDATE number_series SET prefix = 'SB-'  WHERE series = 'supplier_bill'    AND prefix = '' AND NOT EXISTS (SELECT 1 FROM supplier_bills    d WHERE d.company_id = number_series.company_id);
UPDATE number_series SET prefix = 'SP-'  WHERE series = 'supplier_payment' AND prefix = '' AND NOT EXISTS (SELECT 1 FROM supplier_payments d WHERE d.company_id = number_series.company_id);
UPDATE number_series SET prefix = 'ADJ-' WHERE series = 'adjustment'       AND prefix = '' AND NOT EXISTS (SELECT 1 FROM stock_adjustments d WHERE d.company_id = number_series.company_id);
UPDATE number_series SET prefix = 'GR-'  WHERE series = 'goods_receipt'    AND prefix = '' AND NOT EXISTS (SELECT 1 FROM goods_receipts    d WHERE d.company_id = number_series.company_id);
UPDATE number_series SET prefix = 'R-'   WHERE series = 'receipt'          AND prefix = '' AND NOT EXISTS (SELECT 1 FROM receipts          d WHERE d.company_id = number_series.company_id);
UPDATE number_series SET prefix = 'CN-'  WHERE series = 'credit_note'      AND prefix = '' AND NOT EXISTS (SELECT 1 FROM credit_notes      d WHERE d.company_id = number_series.company_id);
