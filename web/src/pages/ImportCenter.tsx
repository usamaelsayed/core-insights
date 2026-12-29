import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { Card, Kpi, PageHead } from "../components/ui";
import { egp, n } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import { COLS as DOCTOR_COLS, HEADER as DOCTOR_HEADER, norm } from "./DoctorImport";
import { importMessageAr } from "./importMessages";

// Import Center: one Excel workbook with a sheet per kind of data. The browser
// reads it into the import format; the server checks it (dry run), then loads
// it all in one transaction into an empty company (after Settings › Reset).
// Doctors go in afterwards through the doctors upload, once the areas exist.

type Col = { key: string; ar: string; en: string; req?: boolean; kind?: "date" | "num" | "text"; alias?: string[] };
type SheetDef = { id: string; ar: string; en: string; cols: Col[]; noteAr: string; noteEn: string };

const SHEETS: SheetDef[] = [
  { id: "areas", ar: "المناطق", en: "Areas", noteAr: "كل منطقة (Brick) مرة واحدة. القطاع: خاص أو حكومي.", noteEn: "Each area (brick) once. Sector: private or public.", cols: [
    { key: "region", ar: "الإقليم", en: "Region", req: true },
    { key: "territory", ar: "المحافظة", en: "Governorate", req: true, alias: ["territory"] },
    { key: "brick", ar: "كود المنطقة", en: "Area code", req: true, alias: ["brick", "brick code", "المنطقة"] },
    { key: "sector", ar: "القطاع", en: "Sector" },
  ] },
  { id: "employees", ar: "الموظفين", en: "Employees", noteAr: "الوظيفة لازم تكون من الإعدادات › التنظيم. كود المدير = كود موظف تاني في نفس الشيت.", noteEn: "Position must exist in Settings › Organization. Manager code = another employee's code.", cols: [
    { key: "code", ar: "الكود", en: "Code", req: true },
    { key: "name", ar: "الاسم", en: "Name", req: true, alias: ["full name", "الاسم بالكامل"] },
    { key: "position", ar: "الوظيفة", en: "Position" },
    { key: "managerCode", ar: "كود المدير", en: "Manager code" },
    { key: "phone", ar: "الموبايل", en: "Phone" },
    { key: "email", ar: "البريد الإلكتروني", en: "Email" },
    { key: "hireDate", ar: "تاريخ التعيين", en: "Hire date", kind: "date" },
  ] },
  { id: "reps", ar: "المناديب", en: "Reps", noteAr: "كل مندوب = موظف من شيت الموظفين. أكواد المناطق مفصولة بفاصلة.", noteEn: "Each rep is an employee from the Employees sheet. Area codes separated by commas.", cols: [
    { key: "employeeCode", ar: "كود الموظف", en: "Employee code", req: true },
    { key: "bricks", ar: "أكواد المناطق", en: "Area codes", req: true },
    { key: "from", ar: "من تاريخ", en: "From date", req: true, kind: "date" },
  ] },
  { id: "products", ar: "المنتجات", en: "Products", noteAr: "اسم المنتج بالظبط زي ما هيتكتب في باقي الشيتات.", noteEn: "Product name exactly as used in the other sheets.", cols: [
    { key: "name", ar: "المنتج", en: "Product", req: true, alias: ["name", "الاسم"] },
    { key: "reorderLevel", ar: "حد الطلب", en: "Reorder level", kind: "num" },
  ] },
  { id: "suppliers", ar: "الموردون", en: "Suppliers", noteAr: "المصانع والموردين اللي البضاعة جاية منهم.", noteEn: "Factories and suppliers goods come from.", cols: [
    { key: "name", ar: "المورد", en: "Supplier", req: true, alias: ["name", "الاسم"] },
  ] },
  { id: "customers", ar: "العملاء", en: "Customers", noteAr: "رصيد أول المدة = المديونية قبل أول فاتورة في الملف.", noteEn: "Opening balance = what they owed before the first invoice in the file.", cols: [
    { key: "code", ar: "الكود", en: "Code", req: true },
    { key: "name", ar: "العميل", en: "Customer", req: true, alias: ["name", "الاسم"] },
    { key: "brick", ar: "كود المنطقة", en: "Area code", req: true, alias: ["brick", "المنطقة"] },
    { key: "creditLimit", ar: "حد الائتمان", en: "Credit limit", kind: "num" },
    { key: "termsDays", ar: "أيام السداد", en: "Terms days", kind: "num" },
    { key: "openingBalance", ar: "رصيد أول المدة", en: "Opening balance", kind: "num" },
    { key: "phone", ar: "الموبايل", en: "Phone" },
    { key: "address", ar: "العنوان", en: "Address" },
  ] },
  { id: "stockIn", ar: "استلام بضاعة", en: "Stock in", noteAr: "المصدر = اسم المورد، أو «رصيد أول المدة» للبضاعة اللي كانت موجودة.", noteEn: "Source = supplier name, or “Starting Stock” for goods already on hand.", cols: [
    { key: "date", ar: "التاريخ", en: "Date", req: true, kind: "date" },
    { key: "source", ar: "المصدر", en: "Source", req: true },
    { key: "product", ar: "المنتج", en: "Product", req: true },
    { key: "batchNo", ar: "رقم التشغيلة", en: "Batch no", req: true, alias: ["batch"] },
    { key: "qty", ar: "الكمية", en: "Qty", req: true, kind: "num" },
    { key: "expiry", ar: "الصلاحية", en: "Expiry", req: true, kind: "date", alias: ["expiry date"] },
    { key: "unitCost", ar: "تكلفة الوحدة", en: "Unit cost", req: true, kind: "num" },
    { key: "salePrice", ar: "سعر البيع", en: "Sale price", req: true, kind: "num" },
  ] },
  { id: "sales", ar: "المبيعات", en: "Sales", noteAr: "سطر لكل صنف. نفس رقم الفاتورة يتكرر. كمية بالسالب = مرتجع. الخصم 30 أو 0.3.", noteEn: "One row per line; repeat the invoice number. Negative qty = return. Discount 30 or 0.3.", cols: [
    { key: "invoiceNo", ar: "رقم الفاتورة", en: "Invoice no", req: true, alias: ["invoice"] },
    { key: "date", ar: "التاريخ", en: "Date", req: true, kind: "date" },
    { key: "customer", ar: "العميل", en: "Customer", req: true },
    { key: "product", ar: "المنتج", en: "Product", req: true },
    { key: "batchNo", ar: "رقم التشغيلة", en: "Batch no", req: true, alias: ["batch"] },
    { key: "qty", ar: "الكمية", en: "Qty", req: true, kind: "num" },
    { key: "unitPrice", ar: "سعر الوحدة", en: "Unit price", kind: "num" },
    { key: "discount", ar: "الخصم %", en: "Discount %", kind: "num", alias: ["discount", "الخصم"] },
  ] },
  { id: "payments", ar: "التحصيلات", en: "Payments", noteAr: "طريقة الدفع: كاش، فودافون كاش، انستاباي، تحويل بنكي. الشيكات تتسجل بعد الاستيراد.", noteEn: "Method: cash, vf_cash, instapay, bank_transfer. Enter cheques after the import.", cols: [
    { key: "date", ar: "التاريخ", en: "Date", req: true, kind: "date" },
    { key: "customer", ar: "العميل", en: "Customer", req: true },
    { key: "amount", ar: "المبلغ", en: "Amount", req: true, kind: "num" },
    { key: "method", ar: "طريقة الدفع", en: "Method" },
    { key: "reference", ar: "المرجع", en: "Reference" },
    { key: "invoiceNo", ar: "رقم الفاتورة", en: "Invoice no" },
    { key: "notes", ar: "ملاحظات", en: "Notes" },
  ] },
  { id: "cash", ar: "دفتر النقدية", en: "Cash book", noteAr: "المصروفات والإيرادات الأخرى (مش تحصيلات العملاء). البند لازم يكون من بنود دفتر النقدية. المبلغ موجب دايمًا.", noteEn: "Expenses and other income (not customer payments). Category must be a cash book category. Amount always positive.", cols: [
    { key: "date", ar: "التاريخ", en: "Date", req: true, kind: "date" },
    { key: "category", ar: "البند", en: "Category", req: true },
    { key: "amount", ar: "المبلغ", en: "Amount", req: true, kind: "num" },
    { key: "method", ar: "طريقة الدفع", en: "Method", req: true },
    { key: "description", ar: "البيان", en: "Description" },
    { key: "counterparty", ar: "الجهة", en: "Counterparty" },
    { key: "repCode", ar: "كود المندوب", en: "Rep code" },
  ] },
  { id: "doctors", ar: "الأطباء", en: "Doctors", noteAr: "نفس أعمدة رفع الأطباء. المنطقة = كود المنطقة.", noteEn: "Same columns as the doctors upload. Area = area code.", cols: DOCTOR_COLS.map((c) => ({ key: c.key, ar: c.ar, en: c.en, req: c.required })) },
];

const METHOD: Record<string, string> = {
  cash: "cash", "كاش": "cash", "نقدي": "cash", "نقدا": "cash", "نقدًا": "cash", "by hand": "cash",
  vf_cash: "vf_cash", "vf cash": "vf_cash", "vodafone cash": "vf_cash", "فودافون كاش": "vf_cash",
  instapay: "instapay", "انستاباي": "instapay", "انستا باي": "instapay",
  bank_transfer: "bank_transfer", "bank transfer": "bank_transfer", "bank": "bank_transfer", "تحويل بنكي": "bank_transfer", "تحويل": "bank_transfer",
  cheque: "cheque", "check": "cheque", "شيك": "cheque",
};
const STARTING = new Set(["starting stock", "رصيد أول المدة", "رصيد اول المده", "رصيد افتتاحي", "opening stock"]);

type Raw = Record<string, string | number | null>;
type Parsed = { sheets: Record<string, Raw[]>; found: string[]; problems: string[] };
type Report = { ok: boolean; errors: string[]; warnings: string[]; counts: Record<string, number>; totals: { salesNet: number; receipts: number; openingBalances: number; customerBalances: number; stockUnits: number; stockValueAtCost: number } };

function cellValue(v: unknown, kind?: Col["kind"]): string | number | null {
  if (v == null) return null;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (v instanceof Date) { /* below */ }
    else if ("result" in o) v = o.result as unknown;
    else if ("richText" in o) v = (o.richText as { text: string }[]).map((r) => r.text).join("");
    else if ("text" in o) v = o.text as unknown;
    else if ("error" in o) return null;
  }
  // Excel dates arrive as UTC midnight; add 12 h so any time-zone shift stays on the same day.
  if (v instanceof Date) return isNaN(v.getTime()) ? null : new Date(v.getTime() + 12 * 3600_000).toISOString().slice(0, 10);
  if (kind === "date") {
    if (typeof v === "number") return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
    const s = String(v).trim();
    const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    return s || null;
  }
  if (kind === "num") {
    if (typeof v === "number") return v;
    const s = String(v).replace(/[,\s٬]/g, "").replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));
    if (!s) return null;
    const x = Number(s);
    return Number.isFinite(x) ? x : String(v);
  }
  const s = String(v).trim();
  return s === "" ? null : s;
}

async function readWorkbook(file: File): Promise<Parsed> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const out: Parsed = { sheets: {}, found: [], problems: [] };
  for (const def of SHEETS) {
    const ws = wb.worksheets.find((w) => [def.ar, def.en, def.id].some((x) => norm(x) === norm(w.name)));
    if (!ws) continue;
    out.found.push(def.id);
    const map = new Map<number, Col>();
    const head = ws.getRow(1);
    head.eachCell((cell, col) => {
      const h = norm(String(cellValue(cell.value) ?? "").replace(/\*/g, ""));
      const c = def.cols.find((x) => [x.ar, x.en, x.key, ...(x.alias ?? [])].some((k) => norm(k) === h))
        ?? (def.id === "doctors" ? def.cols.find((x) => x.key === DOCTOR_HEADER.get(h)) : undefined);
      if (c) map.set(col, c);
    });
    const missing = def.cols.filter((c) => c.req && ![...map.values()].includes(c));
    if (missing.length) {
      out.problems.push(`${def.ar} / ${def.en}: ${missing.map((c) => `${c.ar} (${c.en})`).join("، ")}`);
      continue;
    }
    const rows: Raw[] = [];
    ws.eachRow((row, i) => {
      if (i === 1) return;
      const r: Raw = {};
      let any = false;
      for (const [col, c] of map) {
        const cell = row.getCell(col);
        let v = cellValue(cell.value, c.kind);
        // A batch shown as 001 through a "000" number format is stored as 1: put the zeros back.
        if (c.key === "batchNo" && typeof cell.value === "number" && /^0+$/.test(cell.numFmt ?? "")) v = String(v).padStart(cell.numFmt.length, "0");
        r[c.key] = v;
        if (v != null && v !== "") any = true;
      }
      if (any) rows.push(r);
    });
    out.sheets[def.id] = rows;
  }
  return out;
}

const str = (v: unknown) => (v == null ? "" : String(v).trim());
const num = (v: unknown) => (typeof v === "number" ? v : v == null || v === "" ? undefined : Number(v));

/** Builds the import payload (src/import/types.ts) from the sheets. */
function toPayload(sh: Record<string, Raw[]>) {
  const pct = (v: unknown) => {
    const x = num(v);
    if (x == null || Number.isNaN(x)) return undefined;
    return x > 1 ? x / 100 : x;
  };
  const sector = (v: unknown) => (/حكوم|public|gov/i.test(str(v)) ? "public" : "private");
  const invoices = new Map<string, { number: string; date: string; customer: string; lines: unknown[] }>();
  for (const r of sh.sales ?? []) {
    const no = str(r.invoiceNo);
    if (!invoices.has(no)) invoices.set(no, { number: no, date: str(r.date), customer: str(r.customer), lines: [] });
    invoices.get(no)!.lines.push({ product: str(r.product), batchNo: str(r.batchNo), qty: num(r.qty), unitPrice: num(r.unitPrice), discountPct: pct(r.discount) });
  }
  const method = (v: unknown) => (str(v) ? METHOD[norm(str(v))] ?? str(v) : null);
  return {
    version: 1 as const,
    source: "Import Center",
    geography: (sh.areas ?? []).map((r) => ({ region: str(r.region), territory: str(r.territory), brick: str(r.brick), sector: sector(r.sector) })),
    employees: (sh.employees ?? []).map((r) => ({
      code: str(r.code), name: str(r.name), position: str(r.position) || undefined, managerCode: str(r.managerCode) || undefined,
      phone: str(r.phone) || undefined, email: str(r.email) || undefined, hireDate: str(r.hireDate) || undefined,
    })),
    reps: (sh.reps ?? []).map((r) => ({
      code: str(r.employeeCode), employeeCode: str(r.employeeCode), validFrom: str(r.from),
      bricks: str(r.bricks).split(/[,،;\n]+/).map((x) => x.trim()).filter(Boolean),
    })),
    suppliers: (sh.suppliers ?? []).map((r) => ({ name: str(r.name) })),
    products: (sh.products ?? []).map((r) => ({ name: str(r.name), reorderLevel: num(r.reorderLevel) })),
    customers: (sh.customers ?? []).map((r) => ({
      code: str(r.code), name: str(r.name), brick: str(r.brick) || undefined, creditLimit: num(r.creditLimit), termsDays: num(r.termsDays),
      openingBalance: num(r.openingBalance), phone: str(r.phone) || undefined, address: str(r.address) || undefined,
    })),
    batches: (sh.stockIn ?? []).map((r) => ({
      product: str(r.product), batchNo: str(r.batchNo), date: str(r.date), source: STARTING.has(norm(str(r.source))) ? "Starting Stock" : str(r.source),
      qty: num(r.qty), expiryDate: str(r.expiry), unitCost: num(r.unitCost), salePrice: num(r.salePrice),
    })),
    invoices: [...invoices.values()],
    receipts: (sh.payments ?? []).map((r) => ({
      date: str(r.date), customer: str(r.customer), amount: num(r.amount), method: method(r.method),
      reference: str(r.reference) || undefined, invoiceNumber: str(r.invoiceNo) || undefined, notes: str(r.notes) || undefined,
    })),
    cashEntries: (sh.cash ?? []).map((r) => ({
      date: str(r.date), category: str(r.category), amount: num(r.amount), method: method(r.method) ?? "",
      description: str(r.description) || undefined, counterparty: str(r.counterparty) || undefined, rep: str(r.repCode) || undefined,
    })),
  };
}

export function ImportCenter() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";
  const L = (a: string, e: string) => (ar ? a : e);
  const msg = (m: string) => (lang === "ar" ? importMessageAr(m) : m);
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const cats = useApi<{ name: string; flow: string; active: number }[]>(`${base}/cash-categories`);
  const positions = useApi<{ name: string; department: string; active: number }[]>(`${base}/positions`);
  const [parsed, setParsed] = useState<(Parsed & { fileName: string }) | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [done, setDone] = useState<{ report: Report; doctors: { added: number; skipped: number; problems: string[] } | null } | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  async function downloadTemplate() {
    setBusy("template");
    try {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: 0, visibility: "visible" }];
      const help = wb.addWorksheet(L("اقرأني", "Read me"), { views: [{ rightToLeft: ar }] });
      help.columns = [{ width: 26 }, { width: 110 }];
      const line = (a: string, b = "", bold = false) => { const r = help.addRow([a, b]); if (bold) r.font = { bold: true }; };
      line(L("طريقة الاستخدام", "How to use"), "", true);
      line("1", L("املا كل شيت تحت العناوين. الأعمدة اللي عليها * لازم تتملي. سيب أي شيت فاضي لو مش محتاجه.", "Fill each sheet under its headers. Columns marked * are required. Leave a sheet empty if you don't need it."));
      line("2", L("التواريخ بصيغة تاريخ إكسل أو 2026-01-31. المبالغ أرقام من غير عملة.", "Dates as Excel dates or 2026-01-31. Amounts as plain numbers."));
      line("3", L("الاستيراد بيشتغل بس على شركة فاضية: الإعدادات › مسح كل البيانات الأول.", "The import only runs into an empty company: Settings › Reset all data first."));
      line("");
      line(L("الشيتات", "Sheets"), "", true);
      for (const s of SHEETS) line(ar ? s.ar : s.en, ar ? s.noteAr : s.noteEn);
      line("");
      line(L("بنود دفتر النقدية", "Cash book categories"), (cats.data ?? []).filter((c) => c.active).map((c) => `${c.name} (${c.flow === "in" ? L("داخل", "in") : L("خارج", "out")})`).join(" · "), false);
      line(L("الوظائف", "Positions"), (positions.data ?? []).filter((p) => p.active).map((p) => `${p.name} (${p.department})`).join(" · "));
      line(L("طرق الدفع", "Payment methods"), L("كاش · فودافون كاش · انستاباي · تحويل بنكي", "cash · vf_cash · instapay · bank_transfer"));
      help.getColumn(2).alignment = { wrapText: true, vertical: "top" };
      for (const s of SHEETS) {
        const ws = wb.addWorksheet(ar ? s.ar : s.en, { views: [{ rightToLeft: ar, state: "frozen", ySplit: 1 }] });
        ws.columns = s.cols.map((c) => ({ header: `${ar ? c.ar : c.en}${c.req ? " *" : ""}`, width: Math.max(14, (ar ? c.ar : c.en).length + 6), style: c.kind === "date" ? { numFmt: "yyyy-mm-dd" } : c.key === "batchNo" ? { numFmt: "@" } : {} }));
        const h = ws.getRow(1);
        h.font = { bold: true, color: { argb: "FFFFFFFF" } };
        h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F766E" } };
      }
      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = "import-template.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      setErr(t("genericError"));
    } finally {
      setBusy("");
    }
  }

  async function pick(file: File | undefined) {
    if (!file) return;
    setErr(""); setReport(null); setDone(null); setParsed(null);
    setBusy("read");
    try {
      const p = await readWorkbook(file);
      setParsed({ ...p, fileName: file.name });
      if (!p.found.length) { setErr(L("مالقيتش ولا شيت من شيتات القالب في الملف.", "None of the template's sheets were found in this file.")); return; }
      if (p.problems.length) return;
      setBusy("check");
      setReport(await api<Report>(`${base}/import?dryRun=1`, { body: toPayload(p.sheets) }).catch((e) => {
        if (e instanceof ApiError && e.body?.errors) return e.body as Report;
        throw e;
      }));
    } catch {
      setErr(L("مقدرتش أقرا الملف. اتأكد إنه ملف إكسل (.xlsx).", "Couldn't read the file. Make sure it is an Excel .xlsx file."));
    } finally {
      setBusy("");
    }
  }

  async function confirm() {
    if (!parsed) return;
    setBusy("import"); setErr("");
    try {
      const r = await api<Report>(`${base}/import`, { body: toPayload(parsed.sheets) });
      let doctors: { added: number; skipped: number; problems: string[] } | null = null;
      const docRows = (parsed.sheets.doctors ?? []).map((x, i) => ({ ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v == null ? "" : String(v)])), line: i + 2 }));
      if (docRows.length) {
        type Prev = { rows: { line: number; name: string; status: string; errors: Record<string, string> }[] };
        const prev = await api<Prev>(`${base}/crm/doctors/import`, { body: { rows: docRows, confirm: false } });
        const good = prev.rows.filter((x) => x.status === "ok").map((x) => docRows[x.line - 2]!).filter(Boolean);
        const bad = prev.rows.filter((x) => x.status !== "ok");
        let added = 0;
        if (good.length) added = (await api<{ added: number }>(`${base}/crm/doctors/import`, { body: { rows: good, confirm: true } })).added;
        doctors = { added, skipped: bad.length, problems: bad.slice(0, 50).map((x) => `${L("سطر", "Row")} ${x.line}: ${x.name} — ${x.status === "duplicate" ? L("مكرر", "duplicate") : Object.entries(x.errors ?? {}).map(([f, c]) => `${f}: ${c}`).join(", ")}`) };
      }
      setDone({ report: r, doctors });
      setParsed(null); setReport(null);
    } catch (e) {
      if (e instanceof ApiError && e.body?.errors) setReport(e.body as Report);
      else setErr(t("genericError"));
    } finally {
      setBusy("");
    }
  }

  const LABEL: Record<string, [string, string]> = {
    regions: ["أقاليم", "Regions"], territories: ["محافظات", "Governorates"], bricks: ["مناطق", "Areas"], employees: ["موظفين", "Employees"], reps: ["مناديب", "Reps"],
    suppliers: ["موردين", "Suppliers"], products: ["منتجات", "Products"], customers: ["عملاء", "Customers"], batches: ["تشغيلات", "Batches"],
    invoices: ["فواتير", "Invoices"], invoiceLines: ["سطور فواتير", "Invoice lines"], creditNotes: ["مرتجعات", "Returns"], receipts: ["تحصيلات", "Payments"],
    allocations: ["ربط تحصيل بفاتورة", "Payment links"], cashEntries: ["قيود نقدية", "Cash entries"],
  };
  const Summary = ({ r }: { r: Report }) => (
    <>
      <div className="kpis">
        <Kpi label={L("صافي المبيعات", "Net sales")} value={egp(Math.round(r.totals.salesNet * 100))} />
        <Kpi label={L("التحصيلات", "Payments")} value={egp(Math.round(r.totals.receipts * 100))} />
        <Kpi label={L("أرصدة العملاء", "Customer balances")} value={egp(Math.round(r.totals.customerBalances * 100))} />
        <Kpi label={L("المخزون (وحدات)", "Stock (units)")} value={n(r.totals.stockUnits)} />
        <Kpi label={L("قيمة المخزون بالتكلفة", "Stock at cost")} value={egp(Math.round(r.totals.stockValueAtCost * 100))} />
      </div>
      <div className="import-counts">
        {Object.entries(r.counts).filter(([, v]) => v > 0).map(([k, v]) => <span key={k} className="chip">{LABEL[k] ? L(...LABEL[k]) : k}: <b className="num">{n(v)}</b></span>)}
        {parsed?.sheets.doctors?.length ? <span className="chip">{L("أطباء", "Doctors")}: <b className="num">{n(parsed.sheets.doctors.length)}</b></span> : null}
      </div>
    </>
  );

  return (
    <>
      <PageHead title={L("استيراد البيانات", "Import data")} />
      <p className="hint">{L(
        "لبداية جديدة: امسح البيانات من الإعدادات › الشركة › مسح كل البيانات، وبعدين نزّل القالب واملاه وارفعه هنا. هتشوف ملخص قبل ما أي حاجة تتسجل، والاستيراد بيتسجل كله مرة واحدة أو مايتسجلش خالص.",
        "For a fresh start: clear the data in Settings › Company › Reset all data, then download the template, fill it and upload it here. You'll see a summary before anything is saved, and the import saves everything at once or nothing at all.",
      )}</p>

      <Card title={L("١. القالب", "1. Template")}>
        <p>{L("ملف إكسل واحد فيه شيت لكل نوع بيانات، وشيت «اقرأني» فيه الشرح وبنود دفتر النقدية والوظائف المسموحة.", "One Excel file with a sheet for each kind of data, plus a “Read me” sheet listing the allowed cash categories and positions.")}</p>
        <div className="table-wrap">
          <table className="import-ref">
            <thead><tr><th>{L("الشيت", "Sheet")}</th><th>{L("الأعمدة (* إجباري)", "Columns (* required)")}</th></tr></thead>
            <tbody>{SHEETS.map((s) => (
              <tr key={s.id}><td className="strong">{ar ? s.ar : s.en}</td><td>{s.cols.map((c) => `${ar ? c.ar : c.en}${c.req ? "*" : ""}`).join(" · ")}<div className="muted small">{ar ? s.noteAr : s.noteEn}</div></td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="import-actions">
          <button className="primary" disabled={!!busy} onClick={downloadTemplate}>{busy === "template" ? "…" : L("تنزيل القالب (Excel)", "Download template (Excel)")}</button>
        </div>
      </Card>

      <Card title={L("٢. رفع الملف", "2. Upload")}>
        <label className="file-pick">
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={!!busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <span>{busy === "read" ? L("بقرا الملف…", "Reading the file…") : busy === "check" ? L("بفحص البيانات…", "Checking the data…") : L("اختار ملف الإكسل", "Choose the Excel file")}</span>
        </label>
        {parsed && <p className="muted">{parsed.fileName}: {parsed.found.map((id) => { const s = SHEETS.find((x) => x.id === id)!; return `${ar ? s.ar : s.en} (${n(parsed.sheets[id]?.length ?? 0)})`; }).join(" · ")}</p>}
        {parsed?.problems.length ? (
          <div className="error"><b>{L("أعمدة إجبارية ناقصة:", "Missing required columns:")}</b><ul>{parsed.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
        ) : null}
        {err && <p className="error">{err}</p>}
      </Card>

      {report && (
        <Card title={L("٣. المراجعة", "3. Review")}>
          <Summary r={report} />
          {report.errors.length > 0 && (
            <div className="error">
              <b>{L("لازم تتصلح في الملف قبل الاستيراد", "Fix these in the file before importing")} ({n(report.errors.length)})</b>
              <ul>{report.errors.map((e, i) => <li key={i}>{msg(e)}</li>)}</ul>
              {report.errors.some((e) => e.includes("already has data")) && <p><Link to={`${base}/settings`}>{L("افتح الإعدادات لمسح البيانات", "Open Settings to reset the data")}</Link></p>}
            </div>
          )}
          {report.warnings.length > 0 && (
            <details className="import-help"><summary>{L("ملاحظات", "Notes")} ({n(report.warnings.length)})</summary><ul>{report.warnings.map((w, i) => <li key={i}>{msg(w)}</li>)}</ul></details>
          )}
          {report.ok && (
            <div className="import-actions">
              <button className="primary" disabled={!!busy} onClick={confirm}>{busy === "import" ? L("بستورد…", "Importing…") : L("تأكيد الاستيراد", "Confirm import")}</button>
              <button disabled={!!busy} onClick={() => { setReport(null); setParsed(null); }}>{t("cancel")}</button>
            </div>
          )}
        </Card>
      )}

      {done && (
        <Card title={L("تم الاستيراد", "Import done")}>
          <Summary r={done.report} />
          {done.doctors && (
            <p>{L("الأطباء", "Doctors")}: {n(done.doctors.added)} {L("اتضافوا", "added")}{done.doctors.skipped ? ` · ${n(done.doctors.skipped)} ${L("اتسابوا (صلحهم وارفعهم من صفحة الأطباء)", "skipped (fix and upload them on the Doctors page)")}` : ""}</p>
          )}
          {done.doctors?.problems.length ? <details className="import-help"><summary>{L("الأطباء اللي اتسابوا", "Skipped doctors")}</summary><ul>{done.doctors.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></details> : null}
          <p className="muted">{L("الخطوة الجاية: اربط دخول كل مندوب بالموظف بتاعه (الإعدادات › المستخدمين)، وحدد المديرين بالخط المنقط من الهيكل التنظيمي لو محتاج.", "Next: link each rep's login to their employee (Settings › Users), and set dotted managers in the Org chart if needed.")}</p>
        </Card>
      )}
    </>
  );
}
