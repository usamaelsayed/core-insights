-- Job levels: the company's ladder from medical rep up to BU head. The org
-- chart (manager_id) still decides who reports to whom; the level says what
-- each person is, so lists and reports can group by it. Office staff have none.
ALTER TABLE employees ADD COLUMN level TEXT CHECK (level IS NULL OR level IN
  ('medical_rep','senior_rep','supervisor','district_manager','area_manager','sales_manager','bu_head'));

-- Everyone who already has a rep record starts as a medical rep.
UPDATE employees SET level = 'medical_rep'
 WHERE level IS NULL AND id IN (SELECT employee_id FROM reps WHERE employee_id IS NOT NULL);
