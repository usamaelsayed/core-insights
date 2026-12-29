-- 0027: the product's name in Arabic, and which names an invoice is printed with.
-- Some warehouses ask for invoices with Arabic product names. A product with no Arabic name prints its usual one.
ALTER TABLE products ADD COLUMN name_ar TEXT;
ALTER TABLE sales_invoices ADD COLUMN names_ar INTEGER NOT NULL DEFAULT 0 CHECK (names_ar IN (0,1));
ALTER TABLE sample_invoices ADD COLUMN names_ar INTEGER NOT NULL DEFAULT 0 CHECK (names_ar IN (0,1));
