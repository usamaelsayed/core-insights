-- 0019: a manager can open a past day for a rep who missed logging visits in time.
-- The rep may then log (or undo) visits on that day until open_until.
CREATE TABLE visit_unlocks (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  date        TEXT NOT NULL,            -- the day opened
  open_until  TEXT NOT NULL,            -- last day the rep can still use it
  opened_by   TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, employee_id, date),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
);
