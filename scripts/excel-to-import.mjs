// Converts Core_Insights_ERP.xlsx into the import format (src/import/types.ts).
//   node scripts/excel-to-import.mjs "D:\Core Insights\Core_Insights_ERP.xlsx" imports/horizon.json
// The output contains customer data: imports/ is git-ignored.
import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [, , inPath, outPath = "imports/horizon.json"] = process.argv;
if (!inPath) {
  console.error("usage: node scripts/excel-to-import.mjs <workbook.xlsx> [out.json]");
  process.exit(1);
}

const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(inPath);

// ---------- cell helpers ----------
function raw(cell) {
  let v = cell?.value;
  if (v && typeof v === "object") {
    if (v instanceof Date) return v;
    if ("result" in v) v = v.result; // formula: use Excel's cached result
    else if ("richText" in v) v = v.richText.map((r) => r.text).join("");
    else if ("text" in v) v = v.text; // hyperlink
    else if ("error" in v) v = null;
  }
  return v ?? null;
}
const text = (c) => {
  const v = raw(c);
  if (v == null) return null;
  const s = (v instanceof Date ? v.toISOString() : String(v)).trim();
  return s === "" ? null : s;
};
const num = (c) => {
  const v = raw(c);
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const date = (c) => {
  const v = raw(c);
  if (v == null || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "number") return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  const d = new Date(String(v));
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
};

/** Rows of an Excel table as objects keyed by header name. */
function table(sheetName, tableName) {
  const ws = wb.getWorksheet(sheetName);
  if (!ws) throw new Error(`sheet not found: ${sheetName}`);
  const t = ws.getTable(tableName);
  if (!t) throw new Error(`table not found: ${tableName}`);
  const ref = t.table?.tableRef ?? t.model?.tableRef;
  const [a, b] = ref.split(":");
  const col = (s) => s.replace(/\d+/g, "").split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const row = (s) => Number(s.replace(/\D+/g, ""));
  const c1 = col(a), c2 = col(b), r1 = row(a), r2 = row(b);
  const headers = [];
  for (let c = c1; c <= c2; c++) headers.push(String(text(ws.getRow(r1).getCell(c)) ?? `col${c}`).trim());
  const out = [];
  for (let r = r1 + 1; r <= r2; r++) {
    const wr = ws.getRow(r);
    const o = { _row: r };
    headers.forEach((h, i) => (o[h] = wr.getCell(c1 + i)));
    out.push(o);
  }
  return out;
}

// ---------- settings ----------
const st = wb.getWorksheet("Settings");
const sv = (r) => st.getRow(r).getCell(2);
const settings = {
  nameAr: text(sv(5)),
  nameEn: text(sv(6)),
  address: text(sv(7)),
  phone: text(sv(8)),
  email: text(sv(9)),
  website: text(sv(10)),
  currency: text(sv(11)) ?? "EGP",
  defaultCreditLimit: num(sv(12)),
  defaultTermsDays: num(sv(13)),
  dormantDays: num(sv(14)),
  expiryWarnDays: num(sv(15)),
  expiryCriticalDays: num(sv(16)),
  defaultReorderLevel: num(sv(17)),
  nearLimitPct: num(sv(18)),
  openingCash: num(sv(19)),
  cashStartDate: date(sv(20)),
};

// ---------- master data ----------
const geo = new Map(); // brick -> {region, territory, brick}
const addGeo = (region, territory, brick) => {
  if (brick && !geo.has(brick)) geo.set(brick, { region: region ?? "Unassigned", territory: territory ?? "Unassigned", brick });
};

const customers = [];
for (const r of table("Customers", "Customers")) {
  const name = text(r.Customer_Name);
  if (!name) continue;
  const region = text(r.Region), territory = text(r.Territory), brick = text(r.Brick);
  addGeo(region, territory, brick);
  customers.push({
    code: text(r.Customer_ID) ?? `row${r._row}`,
    name,
    brick: brick ?? undefined,
    region: region ?? undefined,
    territory: territory ?? undefined,
    creditLimit: num(r.Credit_Limit) ?? undefined,
    openingBalance: num(r["Opening Balance"]) ?? 0,
    termsDays: num(r.Payment_Terms_Days) ?? undefined,
    phone: text(r.Phone) ?? undefined,
    address: text(r.Address) ?? undefined,
  });
}

const repMap = new Map();
for (const r of table("Medical Rep", "MedRep")) {
  const name = text(r.Rep_Name);
  if (!name) continue;
  const brick = text(r.Brick);
  addGeo(text(r.Region), text(r.Territory), brick);
  const code = text(r.Rep_ID) ?? name;
  const rep = repMap.get(name) ?? { code, name, tier: text(r.Tier) ?? undefined, hiringDate: date(r["Hiring Date"]) ?? undefined, bricks: [], validFrom: "" };
  if (brick) rep.bricks.push(brick);
  repMap.set(name, rep);
}

const products = [];
for (const r of table("Products", "Products")) {
  const name = text(r.Product);
  if (!name) continue;
  products.push({ name, reorderLevel: num(r.Reorder_Level) ?? undefined, active: (text(r.Active) ?? "Yes") !== "No" });
}

// Inventory_In: one row per batch.
const batches = [];
const batchByKey = new Map(); // "Product Batch" text as used in the Sales sheet -> {product, batchNo}
const suppliers = new Set();
for (const r of table("Inventory_In", "InventoryIn")) {
  const product = text(r.Product);
  if (!product) continue;
  const batchNo = text(r.Batch_No);
  const source = text(r.Source) ?? "Starting Stock";
  if (source !== "Starting Stock") suppliers.add(source);
  const b = {
    product,
    batchNo,
    date: date(r["Date"]),
    source,
    qty: num(r.Qty),
    expiryDate: date(r.Expiry_Date),
    unitCost: num(r.Cost_Price),
    salePrice: num(r.Sale_Price),
  };
  batches.push(b);
  batchByKey.set(`${product} ${batchNo}`, b);
}

// Rep assignments start on the earliest business date in the file.
const firstDate = batches.map((b) => b.date).filter(Boolean).sort()[0] ?? settings.cashStartDate ?? "2026-01-01";
for (const rep of repMap.values()) rep.validFrom = firstDate;

// ---------- transactions ----------
const problems = [];
const invoices = new Map();
for (const r of table("Sales_Transactions", "salesTable")) {
  const no = text(r.Invoice_No);
  const productBatch = text(r.Product);
  const qty = num(r.Qty);
  if (!no && !productBatch && !qty) continue;
  const b = productBatch ? batchByKey.get(productBatch) : undefined;
  if (!b) problems.push(`Sales row ${r._row}: product/batch "${productBatch}" not found in Inventory_In`);
  const inv = invoices.get(no) ?? { number: no, date: date(r.Invoice_Date), customer: text(r.Customer), lines: [] };
  inv.lines.push({
    product: b?.product ?? productBatch,
    batchNo: b?.batchNo ?? "",
    qty,
    unitPrice: num(r.Unit_Price) ?? undefined,
    discountPct: num(r["Discount_%"]) ?? 0,
  });
  invoices.set(no, inv);
}

const methodMap = { "By Hand": "cash", Cash: "cash", "VF Cash": "vf_cash", InstaPay: "instapay", "Bank Transfer": "bank_transfer", Cheque: "cheque" };
const receipts = [];
for (const r of table("Collections", "Payments")) {
  const customer = text(r["Customer Name"]);
  const amount = num(r.Amount);
  if (!customer && !amount) continue;
  const m = text(r["Payment Method"]);
  receipts.push({
    date: date(r["Payment Date"]),
    customer,
    method: m ? methodMap[m] ?? m : null,
    amount,
    reference: text(r.Receipt_Ref) ?? undefined,
    invoiceNumber: text(r.Invoice_No) ?? undefined,
    notes: text(r.Notes) ?? undefined,
  });
}

const cashEntries = [];
const pushCash = (rows, flowSheet) => {
  for (const r of rows) {
    const amount = num(r.Amount);
    if (!amount) continue;
    cashEntries.push({
      date: date(r.Date),
      category: text(r.Category),
      description: text(r.Description) ?? undefined,
      amount,
      method: { Cash: "cash", "VF Cash": "vf_cash", InstaPay: "instapay", "Bank Transfer": "bank_transfer", Cheque: "cheque", "By Hand": "cash" }[text(r.Method)] ?? "cash",
      counterparty: text(r.Paid_To_From ?? r.Received_From) ?? undefined,
      rep: text(r.Medical_Rep) ?? undefined,
      reference: text(r.Reference) ?? undefined,
    });
  }
};
pushCash(table("Expenses", "CashEntries"));
pushCash(table("Other_Income", "OtherIncome"));

// ---------- Excel's own totals, for reconciliation ----------
const col = wb.getWorksheet("Collections");
const inv = wb.getWorksheet("Inventory_Balance");
const stockByBatch = {};
let stockValueAtCost = 0;
for (let r = 9; r <= inv.rowCount; r++) {
  const key = text(inv.getRow(r).getCell(1));
  if (!key) continue;
  stockByBatch[key] = num(inv.getRow(r).getCell(6));
  stockValueAtCost += num(inv.getRow(r).getCell(10)) ?? 0;
}
const excelTotals = {
  totalCollected: num(col.getCell("A5")),
  outstandingAR: num(col.getCell("E5")),
  salesNet: [...table("Sales_Transactions", "salesTable")].reduce((s, r) => s + (num(r.Line_Total) ?? 0), 0),
  stockValueAtCost,
  stockByBatch,
};

const payload = {
  version: 1,
  source: inPath.split(/[\\/]/).pop(),
  settings,
  geography: [...geo.values()],
  reps: [...repMap.values()],
  suppliers: [...suppliers].map((name) => ({ name })),
  products,
  customers,
  batches,
  invoices: [...invoices.values()],
  receipts,
  cashEntries,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(payload, null, 1));
console.log(
  JSON.stringify(
    {
      written: outPath,
      counts: {
        geography: payload.geography.length,
        reps: payload.reps.length,
        suppliers: payload.suppliers.length,
        products: products.length,
        customers: customers.length,
        batches: batches.length,
        invoices: payload.invoices.length,
        invoiceLines: payload.invoices.reduce((n, i) => n + i.lines.length, 0),
        receipts: receipts.length,
        cashEntries: cashEntries.length,
      },
      excelTotals,
      problems,
    },
    null,
    1,
  ),
);
