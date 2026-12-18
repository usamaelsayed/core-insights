-- After-call analysis: how the doctor responded and what to do next time (shown before the next call).
ALTER TABLE visits ADD COLUMN outcome TEXT CHECK (outcome IN ('will_write','interested','hesitant','refused'));
ALTER TABLE visits ADD COLUMN next_step TEXT;
