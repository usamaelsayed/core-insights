-- Stock can never go below zero. Posting code checks first; this trigger is the
-- last line of defence when two people sell the same batch at the same moment.
CREATE TRIGGER stock_never_negative AFTER INSERT ON stock_movements
WHEN NEW.qty < 0
 AND (SELECT SUM(qty) FROM stock_movements WHERE company_id = NEW.company_id AND batch_id = NEW.batch_id) < 0
BEGIN SELECT RAISE(ABORT, 'insufficient_stock'); END;
