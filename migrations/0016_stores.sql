-- Stock locations: the main store, branches, one store per medical rep (the
-- goods the rep holds), and a hidden "in transit" store for goods sent to a rep
-- that the rep has not accepted yet. Every stock movement now says which store
-- it happened in; all existing stock is in the main store.

CREATE TABLE stores (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('main','branch','rep','transit')),
  rep_id     TEXT,                                  -- kind = 'rep' only
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  CHECK ((kind = 'rep') = (rep_id IS NOT NULL))
);
CREATE UNIQUE INDEX stores_rep ON stores(company_id, rep_id) WHERE rep_id IS NOT NULL;
CREATE UNIQUE INDEX stores_one_main ON stores(company_id, kind) WHERE kind IN ('main','transit');

-- Fixed ids, so code and imports can always find them: main-<company>, transit-<company>.
INSERT INTO stores (id, company_id, name, kind) SELECT 'main-' || id, id, 'المخزن الرئيسي', 'main' FROM companies;
INSERT INTO stores (id, company_id, name, kind) SELECT 'transit-' || id, id, 'في الطريق', 'transit' FROM companies;

ALTER TABLE stock_movements ADD COLUMN store_id TEXT;
UPDATE stock_movements SET store_id = 'main-' || company_id;
CREATE INDEX stock_mov_store ON stock_movements(company_id, store_id, batch_id);

-- A movement written without a store lands in the main store.
CREATE TRIGGER stock_mov_default_store AFTER INSERT ON stock_movements
WHEN NEW.store_id IS NULL
BEGIN UPDATE stock_movements SET store_id = 'main-' || NEW.company_id WHERE id = NEW.id; END;

-- Stock can never go below zero in any store (was: in the company as a whole).
DROP TRIGGER stock_never_negative;
CREATE TRIGGER stock_never_negative AFTER INSERT ON stock_movements
WHEN NEW.qty < 0
 AND (SELECT SUM(qty) FROM stock_movements
       WHERE company_id = NEW.company_id AND batch_id = NEW.batch_id
         AND store_id = COALESCE(NEW.store_id, 'main-' || NEW.company_id)) < 0
BEGIN SELECT RAISE(ABORT, 'insufficient_stock'); END;

-- Stock by store and batch.
CREATE VIEW v_store_stock AS
SELECT m.company_id, m.store_id, m.batch_id, SUM(m.qty) AS on_hand
  FROM stock_movements m
 GROUP BY m.company_id, m.store_id, m.batch_id;

-- Which store each document took stock from or put it into.
ALTER TABLE sales_invoices ADD COLUMN store_id TEXT;
ALTER TABLE credit_notes ADD COLUMN store_id TEXT;
ALTER TABLE goods_receipts ADD COLUMN store_id TEXT;
ALTER TABLE stock_adjustments ADD COLUMN store_id TEXT;
UPDATE sales_invoices SET store_id = 'main-' || company_id;
UPDATE credit_notes SET store_id = 'main-' || company_id;
UPDATE goods_receipts SET store_id = 'main-' || company_id;
UPDATE stock_adjustments SET store_id = 'main-' || company_id;

-- Moving goods between stores. Into a rep's store: the goods wait in transit
-- until the rep accepts and enters the quantity they actually received; any
-- shortfall goes back to the sending store and the transfer is flagged.
-- Any other transfer is received at once.
CREATE TABLE stock_transfers (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  number       TEXT NOT NULL,
  date         TEXT NOT NULL,
  from_store   TEXT NOT NULL,
  to_store     TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('sent','received','cancelled')),
  short        INTEGER NOT NULL DEFAULT 0 CHECK (short IN (0,1)),   -- received less than sent
  notes        TEXT,
  receive_note TEXT,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  received_by  TEXT REFERENCES users(id),
  received_at  TEXT,
  UNIQUE (company_id, id),
  UNIQUE (company_id, number),
  FOREIGN KEY (company_id, from_store) REFERENCES stores(company_id, id),
  FOREIGN KEY (company_id, to_store)   REFERENCES stores(company_id, id),
  CHECK (from_store <> to_store)
);
CREATE INDEX stock_transfers_to ON stock_transfers(company_id, to_store, status);

CREATE TABLE stock_transfer_lines (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL,
  transfer_id  TEXT NOT NULL,
  batch_id     TEXT NOT NULL,
  qty_sent     INTEGER NOT NULL CHECK (qty_sent > 0),
  qty_received INTEGER CHECK (qty_received >= 0 AND qty_received <= qty_sent),
  FOREIGN KEY (company_id, transfer_id) REFERENCES stock_transfers(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, batch_id)    REFERENCES batches(company_id, id)
);
CREATE INDEX stock_transfer_lines_t ON stock_transfer_lines(transfer_id);
