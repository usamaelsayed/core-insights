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

/** Creates a company with its default settings, numbering and cash categories in one batch. */
export function createCompanyStatements(db: D1Database, companyId: string, nameAr: string, nameEn: string) {
  return [
    db.prepare("INSERT INTO companies (id, name_ar, name_en) VALUES (?, ?, ?)").bind(companyId, nameAr, nameEn),
    ...NUMBER_SERIES.map((s) =>
      db.prepare("INSERT INTO number_series (company_id, series) VALUES (?, ?)").bind(companyId, s),
    ),
    ...DEFAULT_CASH_CATEGORIES.map((c) =>
      db
        .prepare("INSERT INTO cash_categories (id, company_id, name, flow, pnl_treatment) VALUES (?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), companyId, c.name, c.flow, c.pnl),
    ),
  ];
}
