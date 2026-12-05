-- Phase 1 of the shared platform: one employee list and one hierarchy that
-- every module reads (Core Insights now, Horizon NAS next), a shared approvals
-- table that routes requests up that hierarchy, and per-company branding so a
-- company can run the system under its own name and domain.

CREATE TABLE departments (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  parent_id  TEXT,
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  UNIQUE (company_id, id),
  UNIQUE (company_id, name),
  FOREIGN KEY (company_id, parent_id) REFERENCES departments(company_id, id)
);

-- Everyone who works for the company, with or without a login, rep or not.
-- manager_id is the reporting line: the org chart and approvals follow it.
CREATE TABLE employees (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,             -- e1, e2 ...
  full_name     TEXT NOT NULL,
  job_title     TEXT,
  department_id TEXT,
  manager_id    TEXT,
  phone         TEXT,
  email         TEXT,
  hire_date     TEXT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','left')),
  left_date     TEXT,
  user_id       TEXT REFERENCES users(id), -- this employee's login, if any
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, code),
  FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id),
  FOREIGN KEY (company_id, manager_id)    REFERENCES employees(company_id, id),
  CHECK (manager_id IS NULL OR manager_id <> id),
  CHECK (status = 'active' OR left_date IS NOT NULL)
);
CREATE INDEX employees_manager ON employees(company_id, manager_id);
CREATE UNIQUE INDEX employees_user ON employees(company_id, user_id) WHERE user_id IS NOT NULL;

-- A rep is the sales side of an employee.
ALTER TABLE reps ADD COLUMN employee_id TEXT REFERENCES employees(id);
CREATE UNIQUE INDEX reps_employee ON reps(company_id, employee_id) WHERE employee_id IS NOT NULL;

-- Every existing rep becomes an employee, keeping name, hire date, manager and
-- whether they are still active. Ids are derived so the links are easy to see.
INSERT INTO employees (id, company_id, code, full_name, hire_date, status, left_date)
SELECT 'e-' || r.id, r.company_id,
       'e' || ROW_NUMBER() OVER (PARTITION BY r.company_id ORDER BY r.code),
       r.name, r.hiring_date,
       CASE r.active WHEN 1 THEN 'active' ELSE 'left' END,
       CASE r.active WHEN 1 THEN NULL ELSE strftime('%Y-%m-%d','now') END
  FROM reps r;

UPDATE employees SET manager_id = (
  SELECT 'e-' || r.manager_id FROM reps r WHERE 'e-' || r.id = employees.id AND r.manager_id IS NOT NULL
) WHERE id IN (SELECT 'e-' || id FROM reps WHERE manager_id IS NOT NULL);

UPDATE reps SET employee_id = 'e-' || id;

UPDATE employees SET user_id = (
  SELECT m.user_id FROM memberships m JOIN reps r ON r.company_id = m.company_id AND r.id = m.rep_id
   WHERE 'e-' || r.id = employees.id AND m.active = 1
) WHERE id IN (SELECT 'e-' || m.rep_id FROM memberships m WHERE m.rep_id IS NOT NULL AND m.active = 1);

-- Requests that need a decision (leave, advances, expenses, bonuses ...).
-- The approver is the requester's manager; NULL means the company owner.
CREATE TABLE approval_requests (
  id                    TEXT PRIMARY KEY,
  company_id            TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind                  TEXT NOT NULL,       -- e.g. leave, advance, expense
  entity_id             TEXT,                -- the row the request is about
  summary               TEXT NOT NULL,
  amount                INTEGER,             -- piastres, when there is one
  requester_employee_id TEXT,
  requested_by          TEXT NOT NULL REFERENCES users(id),
  approver_employee_id  TEXT,
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  decided_by            TEXT REFERENCES users(id),
  decided_at            TEXT,
  note                  TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (company_id, requester_employee_id) REFERENCES employees(company_id, id),
  FOREIGN KEY (company_id, approver_employee_id)  REFERENCES employees(company_id, id)
);
CREATE INDEX approvals_approver ON approval_requests(company_id, status, approver_employee_id);
CREATE INDEX approvals_requester ON approval_requests(company_id, requester_employee_id, created_at);

-- Branding: the name, colour and logo the company's people see, and the
-- domains that open straight onto this company.
ALTER TABLE companies ADD COLUMN brand_name  TEXT;
ALTER TABLE companies ADD COLUMN brand_color TEXT;
ALTER TABLE companies ADD COLUMN brand_logo  TEXT;   -- data: URL, png/jpeg/webp, at most ~150 KB

CREATE TABLE company_domains (
  host       TEXT PRIMARY KEY,                     -- lower-case, no port
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX company_domains_company ON company_domains(company_id);
