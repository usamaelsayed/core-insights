-- 0014: emergency leave, editable departments and positions, CRM activities.

-- ── Leave: add the emergency (casual) type. SQLite cannot change a CHECK, so the table is rebuilt.
CREATE TABLE leave_requests_new (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  type        TEXT NOT NULL CHECK (type IN ('annual','emergency','sick','unpaid','other_paid')),
  from_date   TEXT NOT NULL,
  to_date     TEXT NOT NULL,
  days        REAL NOT NULL CHECK (days > 0),   -- working days (weekends excluded)
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note        TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (to_date >= from_date)
);
INSERT INTO leave_requests_new SELECT id, company_id, employee_id, type, from_date, to_date, days, status, note, created_by, created_at FROM leave_requests;
DROP TABLE leave_requests;
ALTER TABLE leave_requests_new RENAME TO leave_requests;
CREATE INDEX leave_by_employee ON leave_requests(company_id, employee_id, from_date);

-- ── Job positions: each belongs to a department, ranked bottom (1) up. Edited in Settings.
CREATE TABLE positions (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  department_id TEXT NOT NULL,
  name          TEXT NOT NULL,
  rank          INTEGER NOT NULL DEFAULT 1,
  active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, department_id, name),
  FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)
);
ALTER TABLE employees ADD COLUMN position_id TEXT REFERENCES positions(id);

-- Every company gets the usual departments; an existing sales department is kept as it is.
INSERT INTO departments (id, company_id, name)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       c.id, 'إدارة المبيعات'
  FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM departments d WHERE d.company_id = c.id AND (d.name LIKE '%مبيعات%' OR lower(d.name) LIKE '%sales%'));
INSERT OR IGNORE INTO departments (id, company_id, name)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       c.id, n.name
  FROM companies c, (SELECT 'إدارة التسويق' AS name UNION ALL SELECT 'الإدارة المالية' UNION ALL SELECT 'الإدارة القانونية'
                     UNION ALL SELECT 'إدارة الشئون التنظيمية' UNION ALL SELECT 'إدارة الموارد البشرية') n;

-- The sales ladder becomes the sales department's positions; `code` carries the old level over.
CREATE TABLE mig_ladder (code TEXT, name TEXT, rank INTEGER);
INSERT INTO mig_ladder VALUES ('medical_rep','مندوب دعاية',1), ('senior_rep','مندوب أول',2), ('supervisor','مشرف',3),
  ('district_manager','مدير منطقة',4), ('area_manager','مدير قطاع',5), ('sales_manager','مدير مبيعات',6), ('bu_head','رئيس وحدة الأعمال',7);
CREATE TABLE mig_sales AS
SELECT c.id AS company_id,
       (SELECT d.id FROM departments d WHERE d.company_id = c.id AND (d.name LIKE '%مبيعات%' OR lower(d.name) LIKE '%sales%') ORDER BY d.active DESC, d.name LIMIT 1) AS dept
  FROM companies c;
INSERT INTO positions (id, company_id, department_id, name, rank)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       s.company_id, s.dept, l.name, l.rank
  FROM mig_sales s, mig_ladder l WHERE s.dept IS NOT NULL;
UPDATE employees SET
  position_id = (SELECT p.id FROM positions p JOIN mig_sales s ON s.company_id = p.company_id AND s.dept = p.department_id
                   JOIN mig_ladder l ON l.name = p.name AND l.code = employees.level WHERE p.company_id = employees.company_id),
  department_id = COALESCE(department_id, (SELECT s.dept FROM mig_sales s WHERE s.company_id = employees.company_id))
 WHERE level IS NOT NULL;
DROP TABLE mig_ladder;
DROP TABLE mig_sales;

-- ── CRM activities: services given to doctors, each going through the approval chain of its type.
CREATE TABLE service_types (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  steps      TEXT NOT NULL,          -- JSON: [{ "kind": "manager" | "manager2" | "position" | "pay", "positionId"? }]
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, name)
);

CREATE TABLE activities (
  id              TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doctor_id       TEXT NOT NULL REFERENCES doctors(id),
  employee_id     TEXT NOT NULL REFERENCES employees(id),   -- the rep who asked
  service_type_id TEXT NOT NULL REFERENCES service_types(id),
  description     TEXT NOT NULL,
  planned_date    TEXT NOT NULL,
  est_cost        INTEGER NOT NULL CHECK (est_cost >= 0),   -- piastres
  -- pending: at an approval step · to_pay: at the payment step · approved: waiting for delivery
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','returned','to_pay','approved','delivered','rejected','cancelled')),
  steps           TEXT NOT NULL,          -- the type's chain when submitted (later edits to the type do not move it)
  step            INTEGER NOT NULL DEFAULT 0,
  approval_id     TEXT,                   -- the open approval request of the current step
  return_note     TEXT,
  paid_amount     INTEGER,
  paid_on         TEXT,
  cash_entry_id   TEXT,
  delivered_on    TEXT,
  delivery_note   TEXT,
  created_by      TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX activities_by_status ON activities(company_id, status, created_at);
CREATE INDEX activities_by_doctor ON activities(company_id, doctor_id);
CREATE INDEX activities_by_employee ON activities(company_id, employee_id, created_at);

-- Every step taken on an activity, for its history.
CREATE TABLE activity_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  action      TEXT NOT NULL CHECK (action IN ('submit','approve','return','reject','pay','deliver','cancel')),
  step        INTEGER,
  note        TEXT,
  amount      INTEGER,
  user_id     TEXT REFERENCES users(id),
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX activity_events_by_activity ON activity_events(activity_id, id);
