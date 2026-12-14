-- 0020: delivery notes (إذن تسليم). A printed, numbered paper; it does not move stock.
CREATE TABLE delivery_notes (
  id                TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number            INTEGER NOT NULL,
  date              TEXT NOT NULL,
  recipient         TEXT NOT NULL,          -- who receives the goods
  recipient_address TEXT,
  recipient_phone   TEXT,
  invoice_id        TEXT REFERENCES sales_invoices(id),
  notes             TEXT,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','void')),
  void_reason       TEXT,
  created_by        TEXT REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, number)
);
CREATE TABLE delivery_note_lines (
  id         TEXT PRIMARY KEY,
  note_id    TEXT NOT NULL REFERENCES delivery_notes(id) ON DELETE CASCADE,
  line_no    INTEGER NOT NULL,
  product_id TEXT REFERENCES products(id),
  item       TEXT NOT NULL,                 -- what is handed over, as printed
  qty        INTEGER NOT NULL CHECK (qty > 0),
  UNIQUE (note_id, line_no)
);
CREATE INDEX idx_delivery_notes_co_date ON delivery_notes(company_id, date);
