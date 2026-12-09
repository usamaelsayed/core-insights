-- Dotted-line manager: a senior rep acting as supervisor for reps their manager picks.
-- The rep keeps their direct (solid-line) manager; the dotted manager follows their
-- work and approves their requests first, and the solid line can still decide.
ALTER TABLE employees ADD COLUMN dotted_manager_id TEXT;
CREATE INDEX employees_dotted ON employees(company_id, dotted_manager_id);
