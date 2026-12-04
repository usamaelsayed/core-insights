-- Smoke test for migrations/0001_init.sql. LOCAL database only:
--   npx wrangler d1 execute core_insights --local --file scripts/smoke_test.sql
INSERT INTO companies (id, name_ar, name_en) VALUES ('co1','هورايزون فارما','Horizon Pharma'), ('co2','Other','Other Co');
INSERT INTO regions VALUES ('rg1','co1','Upper Egypt 1');
INSERT INTO territories VALUES ('t1','co1','rg1','Fayoum');
INSERT INTO bricks (id, company_id, territory_id, code) VALUES ('b1','co1','t1','FYM');
INSERT INTO reps (id, company_id, code, name) VALUES ('r1','co1','r1','Yousef Wageeh'), ('r2','co1','r2','New Rep');
INSERT INTO rep_brick_assignments VALUES ('a1','co1','r1','b1','2026-01-01','2026-06-30');
INSERT INTO rep_brick_assignments VALUES ('a2','co1','r2','b1','2026-07-01',NULL);
INSERT INTO customers (id, company_id, code, name, brick_id, opening_balance) VALUES ('cu1','co1','c3','مخزن الأندلس','b1',523100);
INSERT INTO products (id, company_id, sku, name) VALUES ('p1','co1','SPO','Spotical tab');
INSERT INTO batches (id, company_id, product_id, batch_no, expiry_date, unit_cost, sale_price, qty_received) VALUES ('bt1','co1','p1','SPO2501','2027-01-31',2700,11000,935);
INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id) VALUES ('m1','co1','bt1','2026-01-01',935,'receipt','goods_receipt','gr1');
INSERT INTO sales_invoices (id, company_id, number, date, due_date, customer_id, brick_id, rep_id, status, subtotal, total) VALUES ('i1','co1','1','2026-01-03','2026-03-04','cu1','b1','r1','posted',154000,154000);
INSERT INTO sales_invoice_lines (id, company_id, invoice_id, line_no, product_id, batch_id, qty, unit_price, discount_bp, net_amount, unit_cost) VALUES ('l1','co1','i1',1,'p1','bt1',20,11000,3000,154000,2700);
INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id) VALUES ('m2','co1','bt1','2026-01-03',-20,'sale','sales_invoice','i1');
INSERT INTO receipts (id, company_id, number, date, customer_id, method, amount) VALUES ('rc1','co1','1','2026-02-01','cu1','cash',100000);
INSERT INTO receipt_allocations VALUES ('co1','rc1','i1',100000);
-- Expected: stock 915 units worth 2,470,500; balance 5,231 + 1,540 - 1,000 EGP = 577,100; open 54,000
SELECT 'stock' AS k, on_hand AS a, stock_value AS b FROM v_batch_stock
UNION ALL SELECT 'balance', balance, NULL FROM v_customer_balance
UNION ALL SELECT 'open', total - credited - paid, NULL FROM v_invoice_open;
