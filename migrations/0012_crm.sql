-- CRM, release 1: doctors with a potential × loyalty class, monthly visit
-- plans approved by the manager, and the daily visit log (products, samples,
-- location, double visits). People are employees; areas are bricks.

-- One row per company: the matrix, potential limits, target specialties and
-- the field rules. JSON so new settings need no migration.
CREATE TABLE crm_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  data       TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE doctors (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  specialty    TEXT NOT NULL,
  place        TEXT,                 -- clinic / hospital name
  address      TEXT,
  place2       TEXT,                 -- a second place (e.g. hospital)
  address2     TEXT,
  brick_id     TEXT NOT NULL,
  phone        TEXT,
  potential    TEXT NOT NULL CHECK (potential IN ('A','B','C')),
  loyalty      TEXT NOT NULL CHECK (loyalty IN ('writer','trial','non')),
  best_time    TEXT,
  note         TEXT,
  lat          REAL,                 -- the clinic's spot: first located visit
  lng          REAL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','inactive')),
  added_by_employee_id TEXT,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, brick_id) REFERENCES bricks(company_id, id),
  FOREIGN KEY (company_id, added_by_employee_id) REFERENCES employees(company_id, id)
);
CREATE INDEX doctors_brick ON doctors(company_id, brick_id, status);

-- Every class change with its date, for the loyalty-movement report.
CREATE TABLE doctor_class_log (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  doctor_id  TEXT NOT NULL,
  date       TEXT NOT NULL,
  potential  TEXT NOT NULL,
  loyalty    TEXT NOT NULL,
  changed_by TEXT REFERENCES users(id),
  FOREIGN KEY (company_id, doctor_id) REFERENCES doctors(company_id, id) ON DELETE CASCADE
);
CREATE INDEX doctor_class_log_doc ON doctor_class_log(company_id, doctor_id, date);

-- One plan per field employee per month. Approval freezes planned_date on
-- each item as the baseline; the rep may still move an item's date.
CREATE TABLE visit_plans (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id  TEXT NOT NULL,
  month        TEXT NOT NULL,        -- YYYY-MM
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved')),
  return_note  TEXT,                 -- the manager's note when sent back
  submitted_at TEXT,
  approved_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, employee_id, month),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
);

CREATE TABLE plan_items (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL,
  plan_id      TEXT NOT NULL,
  date         TEXT NOT NULL,        -- where it sits now
  planned_date TEXT,                 -- frozen at approval
  doctor_id    TEXT,
  customer_id  TEXT,                 -- a pharmacy (ERP customer)
  FOREIGN KEY (company_id, plan_id) REFERENCES visit_plans(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, doctor_id) REFERENCES doctors(company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  CHECK ((doctor_id IS NULL) <> (customer_id IS NULL))
);
CREATE INDEX plan_items_plan ON plan_items(company_id, plan_id, date);

CREATE TABLE visits (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id   TEXT NOT NULL,
  manager_employee_id TEXT,          -- who they reported to that day
  date          TEXT NOT NULL,
  doctor_id     TEXT,
  customer_id   TEXT,
  plan_item_id  TEXT,                -- NULL = unplanned
  lat           REAL,
  lng           REAL,
  accuracy_m    INTEGER,
  distance_m    INTEGER,             -- from the doctor's spot
  loc_status    TEXT NOT NULL CHECK (loc_status IN ('ok','far','first','none','unchecked')),
  late          INTEGER NOT NULL DEFAULT 0 CHECK (late IN (0,1)),
  feedback      TEXT,
  double_employee_id TEXT,           -- the manager who was there
  double_status TEXT CHECK (double_status IN ('pending','confirmed','denied')),
  coach_rating  INTEGER CHECK (coach_rating BETWEEN 1 AND 5),
  coach_note    TEXT,
  status        TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','void')),
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
  FOREIGN KEY (company_id, doctor_id) REFERENCES doctors(company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, double_employee_id) REFERENCES employees(company_id, id),
  CHECK ((doctor_id IS NULL) <> (customer_id IS NULL))
);
CREATE INDEX visits_emp_date ON visits(company_id, employee_id, date);
CREATE INDEX visits_doctor ON visits(company_id, doctor_id, date);
CREATE INDEX visits_double ON visits(company_id, double_employee_id, double_status);
CREATE INDEX visits_plan_item ON visits(plan_item_id);

CREATE TABLE visit_products (
  company_id TEXT NOT NULL,
  visit_id   TEXT NOT NULL,
  product_id TEXT NOT NULL,
  position   INTEGER NOT NULL,       -- 1 = main product
  PRIMARY KEY (visit_id, product_id),
  FOREIGN KEY (company_id, visit_id) REFERENCES visits(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id)
);

CREATE TABLE visit_samples (
  company_id TEXT NOT NULL,
  visit_id   TEXT NOT NULL,
  product_id TEXT NOT NULL,
  qty        INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (visit_id, product_id),
  FOREIGN KEY (company_id, visit_id) REFERENCES visits(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id)
);
CREATE INDEX visit_samples_product ON visit_samples(company_id, product_id);
