-- NAS, first version: pay data on the employee, leave, allowance claims,
-- advances, penalties, and the monthly payroll. Money is in piastres.

-- Pay and HR data on the employee (only owner/accountant see these).
ALTER TABLE employees ADD COLUMN national_id TEXT;
ALTER TABLE employees ADD COLUMN birth_date TEXT;
ALTER TABLE employees ADD COLUMN basic_salary INTEGER CHECK (basic_salary IS NULL OR basic_salary >= 0);
ALTER TABLE employees ADD COLUMN fixed_allowances INTEGER NOT NULL DEFAULT 0 CHECK (fixed_allowances >= 0);
ALTER TABLE employees ADD COLUMN insured INTEGER NOT NULL DEFAULT 0 CHECK (insured IN (0,1));
ALTER TABLE employees ADD COLUMN insurable_wage INTEGER;
ALTER TABLE employees ADD COLUMN insurance_no TEXT;
ALTER TABLE employees ADD COLUMN taxed INTEGER NOT NULL DEFAULT 1 CHECK (taxed IN (0,1));
ALTER TABLE employees ADD COLUMN pay_method TEXT NOT NULL DEFAULT 'cash' CHECK (pay_method IN ('cash','bank'));
ALTER TABLE employees ADD COLUMN bank_account TEXT;
ALTER TABLE employees ADD COLUMN leave_adjust REAL NOT NULL DEFAULT 0;          -- opening/carried annual leave days
ALTER TABLE employees ADD COLUMN collection_target INTEGER;                     -- monthly, for the incentive

-- Payroll rules and settings, dated: a payroll uses the newest row valid on its month's last day.
CREATE TABLE pay_settings (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  valid_from TEXT NOT NULL,
  data       TEXT NOT NULL,             -- JSON, see src/lib/payroll.ts
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (company_id, valid_from)
);

CREATE TABLE leave_requests (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  type        TEXT NOT NULL CHECK (type IN ('annual','sick','unpaid','other_paid')),
  from_date   TEXT NOT NULL,
  to_date     TEXT NOT NULL,
  days        REAL NOT NULL CHECK (days > 0),   -- working days (weekends excluded)
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note        TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (to_date >= from_date)
);
CREATE INDEX leave_by_employee ON leave_requests(company_id, employee_id, from_date);

CREATE TABLE allowance_claims (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  date          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('transport','phone','car','meals','other')),
  amount        INTEGER NOT NULL CHECK (amount > 0),
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled','paid')),
  paid_on       TEXT,
  cash_entry_id TEXT,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX allowances_by_status ON allowance_claims(company_id, status, date);

CREATE TABLE advances (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  amount        INTEGER NOT NULL CHECK (amount > 0),
  installments  INTEGER NOT NULL DEFAULT 1 CHECK (installments BETWEEN 1 AND 24),
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled','paid')),
  paid_on       TEXT,
  cash_entry_id TEXT,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX advances_by_employee ON advances(company_id, employee_id);

CREATE TABLE penalties (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  month       TEXT NOT NULL,                    -- YYYY-MM it is deducted in
  days        REAL NOT NULL CHECK (days > 0),   -- in days of basic wage
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX penalties_by_month ON penalties(company_id, month);

CREATE TABLE payroll_runs (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  month       TEXT NOT NULL,                    -- YYYY-MM
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','void')),
  pay_date    TEXT,
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- One live run per month.
CREATE UNIQUE INDEX payroll_one_per_month ON payroll_runs(company_id, month) WHERE status <> 'void';

CREATE TABLE payroll_lines (
  run_id        TEXT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  company_id    TEXT NOT NULL,
  employee_id   TEXT NOT NULL REFERENCES employees(id),
  basic         INTEGER NOT NULL,
  allowances    INTEGER NOT NULL,
  incentive     INTEGER NOT NULL,
  incentive_manual INTEGER NOT NULL DEFAULT 0,  -- 1 = typed in, keep on recalculation
  bonus         INTEGER NOT NULL DEFAULT 0,
  gross         INTEGER NOT NULL,
  unpaid_days   REAL NOT NULL DEFAULT 0,
  unpaid_deduction INTEGER NOT NULL DEFAULT 0,
  penalty_deduction INTEGER NOT NULL DEFAULT 0,
  advance_deduction INTEGER NOT NULL DEFAULT 0,
  other_deduction INTEGER NOT NULL DEFAULT 0,
  ins_wage      INTEGER NOT NULL DEFAULT 0,
  ins_employee  INTEGER NOT NULL DEFAULT 0,
  ins_employer  INTEGER NOT NULL DEFAULT 0,
  tax           INTEGER NOT NULL DEFAULT 0,
  martyrs       INTEGER NOT NULL DEFAULT 0,
  net           INTEGER NOT NULL,
  details       TEXT,                          -- JSON: how each figure was reached
  note          TEXT,
  cash_entry_id TEXT,
  PRIMARY KEY (run_id, employee_id)
);
CREATE INDEX payroll_lines_by_employee ON payroll_lines(company_id, employee_id);
