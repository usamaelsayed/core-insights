-- 0024: sample invoices (نموذج فاتورة). The invoice as it would look, for a customer who wants to
-- see it before buying. It has its own numbers (N-1, N-2…) and never touches stock, sales or balances.
-- Lines are kept as printed (JSON), since the goods are not taken from any batch.
CREATE TABLE sample_invoices (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  date        TEXT NOT NULL,
  due_date    TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  store_id    TEXT REFERENCES stores(id),
  lines       TEXT NOT NULL,
  subtotal    INTEGER NOT NULL,
  vat_total   INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  notes       TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','converted','void')),
  void_reason TEXT,
  invoice_id  TEXT REFERENCES sales_invoices(id) ON DELETE SET NULL, -- the real invoice it became
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, number)
);
CREATE INDEX idx_sample_invoices_customer ON sample_invoices(customer_id);
CREATE INDEX idx_sample_invoices_invoice ON sample_invoices(invoice_id);
