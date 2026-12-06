-- Sales structure: who runs each level of the map.
--   Country (whole company)  -> sales head (business unit / sales manager)
--   Region (إقليم)          -> region manager
--   Governorate (territory)  -> no person of its own
--   Area (brick)             -> the rep (rep_brick_assignments, unchanged)
-- People are employees, so the org chart can be aligned to the map.

ALTER TABLE companies ADD COLUMN sales_head_employee_id TEXT REFERENCES employees(id);
ALTER TABLE regions ADD COLUMN manager_employee_id TEXT REFERENCES employees(id);
