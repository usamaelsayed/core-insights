// One-off: turn the "Total Balance Sheet" workbook (income + expense columns per
// month) into SQL that adds its expenses and non-customer income to the cash book.
// Customer collections in that sheet are copies of ERP receipts, so they are skipped.
//
//   node scripts/finance-sheet-sql.cjs <xlsx> <companyId> <userId> <year> > out.sql
//
// Every row gets reference "sheet:<row>:<column>", and the inserts skip rows that
// already exist, so running it twice adds nothing.
const ExcelJS = require("exceljs");
const crypto = require("crypto");

const [file, companyId, userId, year] = process.argv.slice(2);
if (!file || !companyId || !userId || !/^\d{4}$/.test(year ?? "")) {
  console.error("usage: node scripts/finance-sheet-sql.cjs <xlsx> <companyId> <userId> <year>");
  process.exit(1);
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
// Expense columns: amount column, description column, category name, P&L treatment.
// Manufacturing is a stock purchase: its cost reaches P&L through the batches sold.
const OUT = [
  ["E", "F", "Administrative", "operating_expense"],
  ["G", "H", "Field Force Salaries", "operating_expense"],
  ["I", "J", "Assets", "not_in_pnl"],
  ["K", "L", "Marketing", "operating_expense"],
  ["M", "N", "Manufacturing COGs", "inventory_cogs"],
  ["O", "P", "Regulatory / Legality", "operating_expense"],
];
const FUNDING = "Owner Funding / Loans";

const q = (s) => (s == null || s === "" ? "NULL" : `'${String(s).trim().replace(/'/g, "''")}'`);
const val = (cell) => {
  const v = cell.value;
  if (v && typeof v === "object") {
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (v.richText) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return v.result;
    return null;
  }
  return v;
};

(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const out = [];
  const funding = [];
  ws.eachRow((row, r) => {
    const label = String(val(row.getCell("A")) ?? "").trim().toLowerCase();
    const month = MONTHS[label];
    if (!month) return; // header, monthly total, "Other Income" summary rows
    const first = `${year}-${String(month).padStart(2, "0")}-01`;
    for (const [a, d, name] of OUT) {
      const amount = val(row.getCell(a));
      if (typeof amount === "number" && amount > 0) out.push({ r, col: a, date: first, name, amount, desc: val(row.getCell(d)) });
    }
    // Money received that is not from a customer (no "Received From"): funding.
    const inAmt = val(row.getCell("B"));
    const from = val(row.getCell("D"));
    if (typeof inAmt === "number" && inAmt > 0 && (from == null || from === "")) {
      funding.push({ r, col: "B", date: val(row.getCell("C")) || first, amount: inAmt });
    }
  });

  const sql = [];
  for (const [, , name, pnl] of OUT) {
    sql.push(`INSERT INTO cash_categories (id, company_id, name, flow, pnl_treatment)
  SELECT '${crypto.randomUUID()}', '${companyId}', ${q(name)}, 'out', '${pnl}'
  WHERE NOT EXISTS (SELECT 1 FROM cash_categories WHERE company_id = '${companyId}' AND name = ${q(name)});`);
  }
  const entry = (e, category, description, counterparty) => `INSERT INTO cash_entries (id, company_id, date, category_id, description, amount, method, counterparty, reference, created_by)
  SELECT '${crypto.randomUUID()}', '${companyId}', '${e.date}', (SELECT id FROM cash_categories WHERE company_id = '${companyId}' AND name = ${q(category)}),
         ${q(description)}, ${Math.round(e.amount * 100)}, 'cash', ${counterparty}, 'sheet:${e.r}:${e.col}', '${userId}'
  WHERE NOT EXISTS (SELECT 1 FROM cash_entries WHERE company_id = '${companyId}' AND reference = 'sheet:${e.r}:${e.col}');`;
  for (const e of funding) sql.push(entry(e, FUNDING, "مبلغ مستلم (من شيت الميزانية)", "NULL"));
  for (const e of out) sql.push(entry(e, e.name, e.desc, "NULL"));
  sql.push(`INSERT INTO audit_log (company_id, user_id, entity, entity_id, action, after_json)
  VALUES ('${companyId}', '${userId}', 'cash_entries', 'finance-sheet-import', 'create', ${q(JSON.stringify({ source: "Total Balance Sheet", expenses: out.length, funding: funding.length }))});`);
  process.stdout.write(sql.join("\n") + "\n");

  const sum = (a) => a.reduce((s, e) => s + e.amount, 0);
  console.error(`expenses: ${out.length} rows, ${sum(out).toFixed(2)} EGP; funding: ${funding.length} rows, ${sum(funding).toFixed(2)} EGP`);
  const by = {};
  for (const e of out) by[e.name] = (by[e.name] ?? 0) + e.amount;
  console.error(JSON.stringify(by));
})();
