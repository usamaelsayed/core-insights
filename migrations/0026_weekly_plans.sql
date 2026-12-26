-- 0026: plans are sent and approved a week at a time (Saturday to Friday).
-- plan_items keep hanging on the month's visit_plans row; what may change is now decided by the week.
CREATE TABLE plan_weeks (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id  TEXT NOT NULL,
  week         TEXT NOT NULL,        -- the Saturday it starts on
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved')),
  return_note  TEXT,                 -- the manager's note when sent back
  submitted_at TEXT,
  approved_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (company_id, id),
  UNIQUE (company_id, employee_id, week),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
);

-- Weeks that already hold visits take their month's answer. A week with no visits stays open.
INSERT INTO plan_weeks (id, company_id, employee_id, week, status, submitted_at, approved_at)
SELECT lower(hex(randomblob(16))), p.company_id, p.employee_id,
       date(i.date, '-' || ((strftime('%w', i.date) + 1) % 7) || ' days') AS wk,
       CASE WHEN MIN(p.status = 'approved') = 1 THEN 'approved' ELSE 'draft' END,
       CASE WHEN MIN(p.status = 'approved') = 1 THEN MAX(p.submitted_at) END,
       CASE WHEN MIN(p.status = 'approved') = 1 THEN MAX(p.approved_at) END
  FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
 GROUP BY p.company_id, p.employee_id, wk;

-- A month still waiting for its answer goes back to the rep, to be sent week by week.
UPDATE approval_requests SET status = 'cancelled' WHERE kind = 'visit_plan' AND status = 'pending';
UPDATE visit_plans SET status = 'draft' WHERE status = 'pending';
