-- 0018: sales targets for field reps, per quarter, as units per product.
-- The direct manager sets a target; the manager above approves, then the manager above that
-- (the owner fills in when the chain runs out). The rep sees it once fully approved.

CREATE TABLE targets (
  id                 TEXT PRIMARY KEY,
  company_id         TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id        TEXT NOT NULL,                   -- the rep
  quarter            TEXT NOT NULL,                   -- YYYY-Qn
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved')),
  chain              TEXT,                            -- JSON list of approver employee ids (null = owner)
  step               INTEGER NOT NULL DEFAULT 0,      -- index in chain of the approval now open
  approval_id        TEXT,
  set_by_employee_id TEXT,                            -- the manager who set it (null = owner)
  note               TEXT,                            -- why it was sent back
  created_by         TEXT REFERENCES users(id),
  submitted_by       TEXT REFERENCES users(id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  submitted_at       TEXT,
  approved_at        TEXT,
  UNIQUE (company_id, id),
  UNIQUE (company_id, employee_id, quarter),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
);
CREATE INDEX targets_by_quarter ON targets(company_id, quarter);

CREATE TABLE target_lines (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty >= 0),    -- units for the whole quarter
  unit_value  INTEGER NOT NULL CHECK (unit_value >= 0), -- piastres per unit after the average discount
  UNIQUE (target_id, product_id),
  FOREIGN KEY (company_id, target_id)  REFERENCES targets(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id)
);
