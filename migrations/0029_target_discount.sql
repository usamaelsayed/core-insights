-- Targets: unit_value is now the price before discount, and each line has the average discount the company plans for the product.
-- Target value of a line = qty * unit_value * (1 - discount). Lines saved before this keep their value (discount 0).
ALTER TABLE target_lines ADD COLUMN discount_bp INTEGER NOT NULL DEFAULT 0 CHECK (discount_bp BETWEEN 0 AND 10000);
