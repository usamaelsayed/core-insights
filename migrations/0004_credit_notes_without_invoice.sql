-- Returns of goods sold before the system started (part of a customer's opening
-- balance) have no invoice to point at. Credit notes may now stand alone:
-- invoice_id / invoice_line_id are optional, and each line records its own
-- batch, price, discount and cost. Both tables were empty when this ran.

DROP TABLE credit_note_lines;
DROP TABLE credit_notes;

CREATE TABLE credit_notes (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL,
  number      TEXT NOT NULL,
  date        TEXT NOT NULL,
  invoice_id  TEXT,                      -- NULL = return against the opening balance
  customer_id TEXT NOT NULL,
  rep_id      TEXT,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','void')),
  subtotal    INTEGER NOT NULL DEFAULT 0,
  vat_total   INTEGER NOT NULL DEFAULT 0,
  total       INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT REFERENCES users(id),
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  FOREIGN KEY (company_id, invoice_id)  REFERENCES sales_invoices(company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, rep_id)      REFERENCES reps(company_id, id)
);
CREATE INDEX credit_notes_customer ON credit_notes(company_id, customer_id, date);
CREATE INDEX credit_notes_invoice  ON credit_notes(company_id, invoice_id);

CREATE TABLE credit_note_lines (
  id              TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL,
  credit_note_id  TEXT NOT NULL,
  invoice_line_id TEXT,                  -- NULL when the credit note has no invoice
  product_id      TEXT NOT NULL,
  batch_id        TEXT NOT NULL,
  qty             INTEGER NOT NULL CHECK (qty > 0),
  unit_price      INTEGER NOT NULL CHECK (unit_price >= 0),
  discount_bp     INTEGER NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000),
  unit_cost       INTEGER NOT NULL,
  restock         INTEGER NOT NULL DEFAULT 1 CHECK (restock IN (0,1)),  -- 0 = straight to write-off
  net_amount      INTEGER NOT NULL,
  vat_amount      INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (company_id, credit_note_id)  REFERENCES credit_notes(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, invoice_line_id) REFERENCES sales_invoice_lines(company_id, id),
  FOREIGN KEY (company_id, product_id)      REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, batch_id)        REFERENCES batches(company_id, id)
);
