// Import file format, version 1. Amounts are in EGP (decimals), percentages as
// fractions (0.3 = 30%), dates as 'YYYY-MM-DD'. Records refer to each other by
// name or code, exactly as people see them in their spreadsheet.

export type ImportPayload = {
  version: 1;
  source?: string;
  settings?: {
    nameAr?: string;
    nameEn?: string;
    address?: string;
    phone?: string;
    email?: string;
    website?: string;
    currency?: string;
    defaultCreditLimit?: number;
    defaultTermsDays?: number;
    dormantDays?: number;
    expiryWarnDays?: number;
    expiryCriticalDays?: number;
    defaultReorderLevel?: number;
    nearLimitPct?: number;
    openingCash?: number;
    cashStartDate?: string;
  };
  geography: { region: string; territory: string; brick: string; sector?: "private" | "public" }[];
  /** People and who they report to (optional). Matched to staff kept by a reset (code, then name). */
  employees?: { code: string; name: string; position?: string; managerCode?: string; phone?: string; email?: string; hireDate?: string }[];
  /** Field reps. With employeeCode the rep is that employee (code and name come from them). */
  reps: { code: string; name?: string; employeeCode?: string; tier?: string; hiringDate?: string; bricks: string[]; validFrom: string }[];
  suppliers: { name: string }[];
  products: { name: string; reorderLevel?: number; active?: boolean }[];
  customers: {
    code: string;
    name: string;
    brick?: string;
    region?: string;
    territory?: string;
    creditLimit?: number;
    openingBalance?: number;
    termsDays?: number;
    phone?: string;
    address?: string;
  }[];
  batches: {
    product: string;
    batchNo: string;
    date: string;
    source: string; // supplier name, or "Starting Stock"
    qty: number;
    expiryDate: string;
    unitCost: number;
    salePrice: number;
  }[];
  invoices: {
    number: string;
    date: string;
    customer: string;
    lines: { product: string; batchNo: string; qty: number; unitPrice?: number; discountPct?: number }[];
  }[];
  receipts: {
    date: string;
    customer: string;
    method: string | null;
    amount: number;
    reference?: string;
    invoiceNumber?: string;
    notes?: string;
  }[];
  cashEntries: {
    date: string;
    category: string;
    description?: string;
    amount: number;
    method: string;
    counterparty?: string;
    rep?: string;
    reference?: string;
  }[];
};

export type ImportReport = {
  ok: boolean;
  dryRun: boolean;
  errors: string[];
  warnings: string[];
  counts: Record<string, number>;
  /** EGP totals, to compare with the spreadsheet before committing. */
  totals: {
    salesNet: number;
    receipts: number;
    openingBalances: number;
    customerBalances: number;
    stockUnits: number;
    stockValueAtCost: number;
  };
};
