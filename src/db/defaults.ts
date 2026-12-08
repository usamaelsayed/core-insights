// Default cash categories, taken from the Settings sheet of Core_Insights_ERP.xlsx.
// They are copied into cash_categories when a new company is created.

export type Flow = "in" | "out";
export type PnlTreatment = "other_income" | "operating_expense" | "inventory_cogs" | "not_in_pnl";

export const DEFAULT_CASH_CATEGORIES: ReadonlyArray<{ name: string; flow: Flow; pnl: PnlTreatment }> = [
  { name: "Other Revenue", flow: "in", pnl: "other_income" },
  { name: "Owner Funding / Loans", flow: "in", pnl: "not_in_pnl" },
  { name: "Marketing & Promotion", flow: "out", pnl: "operating_expense" },
  { name: "Manufacturing / Stock Purchases", flow: "out", pnl: "inventory_cogs" },
  { name: "Salaries & Wages", flow: "out", pnl: "operating_expense" },
  { name: "Commissions & Incentives", flow: "out", pnl: "operating_expense" },
  { name: "Regulatory & Legal", flow: "out", pnl: "operating_expense" },
  { name: "Medical Samples", flow: "out", pnl: "operating_expense" },
  { name: "Rent", flow: "out", pnl: "operating_expense" },
  { name: "Utilities & Telecom", flow: "out", pnl: "operating_expense" },
  { name: "Transport & Logistics", flow: "out", pnl: "operating_expense" },
  { name: "Travel & Accommodation", flow: "out", pnl: "operating_expense" },
  { name: "Office & Admin", flow: "out", pnl: "operating_expense" },
  { name: "Bank Charges", flow: "out", pnl: "operating_expense" },
  { name: "Taxes & Insurance", flow: "out", pnl: "operating_expense" },
  { name: "Other Expenses", flow: "out", pnl: "operating_expense" },
  { name: "Loan Repayment / Owner Drawings", flow: "out", pnl: "not_in_pnl" },
  { name: "Service / Consulting Income", flow: "in", pnl: "other_income" },
  { name: "Interest Income", flow: "in", pnl: "other_income" },
  { name: "Supplier Rebates & Discounts", flow: "in", pnl: "other_income" },
  { name: "Sale of Assets", flow: "in", pnl: "other_income" },
];

export const NUMBER_SERIES = [
  "invoice",
  "credit_note",
  "receipt",
  "goods_receipt",
  "supplier_bill",
  "supplier_payment",
  "adjustment",
] as const;

export const SERIES_PREFIX: Record<(typeof NUMBER_SERIES)[number], string> = {
  invoice: "",
  credit_note: "CN-",
  receipt: "R-",
  goods_receipt: "GR-",
  supplier_bill: "SB-",
  supplier_payment: "SP-",
  adjustment: "ADJ-",
};

/** Creates a company with its default settings, numbering and cash categories in one batch. */
export function createCompanyStatements(db: D1Database, companyId: string, nameAr: string, nameEn: string) {
  return [
    db.prepare("INSERT INTO companies (id, name_ar, name_en) VALUES (?, ?, ?)").bind(companyId, nameAr, nameEn),
    ...NUMBER_SERIES.map((s) =>
      db.prepare("INSERT INTO number_series (company_id, series, prefix) VALUES (?, ?, ?)").bind(companyId, s, SERIES_PREFIX[s]),
    ),
    // Every company starts with its main store and the in-transit store (fixed ids, see lib/stores.ts).
    db.prepare("INSERT INTO stores (id, company_id, name, kind) VALUES (?, ?, 'المخزن الرئيسي', 'main')").bind(`main-${companyId}`, companyId),
    db.prepare("INSERT INTO stores (id, company_id, name, kind) VALUES (?, ?, 'في الطريق', 'transit')").bind(`transit-${companyId}`, companyId),
    ...DEFAULT_CASH_CATEGORIES.map((c) =>
      db
        .prepare("INSERT INTO cash_categories (id, company_id, name, flow, pnl_treatment) VALUES (?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), companyId, c.name, c.flow, c.pnl),
    ),
  ];
}
