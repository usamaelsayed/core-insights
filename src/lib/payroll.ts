// NAS rules and the monthly payroll calculation. Everything here is pure: the
// route gathers the rows, this file turns them into figures. Money in piastres,
// rates in basis points (1100 = 11%).

/** Company pay settings. Stored dated in pay_settings; missing keys fall back to DEFAULTS. */
export type PaySettings = {
  insEmployeeBp: number;     // employee share of social insurance
  insEmployerBp: number;     // employer share
  insMin: number;            // monthly insurable wage floor
  insMax: number;            // and ceiling
  taxExemption: number;      // annual personal exemption
  taxBrackets: [number | null, number][]; // [annual upper limit or null for the rest, rate bp]
  martyrsBp: number;         // Martyrs Fund deduction on gross (0 = off)
  dayDivisor: number;        // a day's wage = monthly / this
  weekend: number[];         // 0 = Sunday … 6 = Saturday
  holidays: string[];        // official holidays (YYYY-MM-DD), not counted as leave days
  annualLeave: { firstYear: number; normal: number; senior: number; seniorYears: number; seniorAge: number };
  // Notice for annual leave; emergency (casual) leave: per request, per year, how far back it may be recorded.
  leaveRules: { annualNoticeDays: number; emergencyMaxRequest: number; emergencyPerYear: number; emergencyBackDays: number };
  penaltyMaxDaysMonth: number;
  incentiveRateBp: number;   // share of the rep's monthly collections
  incentiveMinAchievementBp: number; // with a target set: nothing below this achievement
  incentiveCap: number | null;       // monthly cap per rep
  allowancePayDay: number;   // day of month approved allowance claims are paid
  categories: { salaries: string | null; fieldSalaries: string | null; allowances: string | null; advances: string | null };
};

export const DEFAULTS: PaySettings = {
  insEmployeeBp: 1100,
  insEmployerBp: 1875,
  insMin: 270000,
  insMax: 1670000,
  taxExemption: 2000000,
  taxBrackets: [
    [4000000, 0],
    [5500000, 1000],
    [7000000, 1500],
    [20000000, 2000],
    [40000000, 2250],
    [120000000, 2500],
    [null, 2750],
  ],
  martyrsBp: 0,
  dayDivisor: 30,
  weekend: [4, 5],
  holidays: [],
  annualLeave: { firstYear: 15, normal: 21, senior: 30, seniorYears: 10, seniorAge: 50 },
  // Egyptian Labour Law: casual leave up to 6 days a year, 2 at a time, out of the annual balance.
  leaveRules: { annualNoticeDays: 2, emergencyMaxRequest: 2, emergencyPerYear: 6, emergencyBackDays: 7 },
  penaltyMaxDaysMonth: 5,
  incentiveRateBp: 100,
  incentiveMinAchievementBp: 0,
  incentiveCap: null,
  allowancePayDay: 15,
  categories: { salaries: null, fieldSalaries: null, allowances: null, advances: null },
};

/** Settings in force on `date`: the newest stored row on or before it, over the defaults. */
export async function settingsOn(db: D1Database, co: string, date: string): Promise<PaySettings & { validFrom: string | null }> {
  const row = await db
    .prepare("SELECT valid_from, data FROM pay_settings WHERE company_id = ? AND valid_from <= ? ORDER BY valid_from DESC LIMIT 1")
    .bind(co, date)
    .first<{ valid_from: string; data: string }>();
  const stored = row ? (JSON.parse(row.data) as Partial<PaySettings>) : {};
  return {
    ...DEFAULTS,
    ...stored,
    annualLeave: { ...DEFAULTS.annualLeave, ...(stored.annualLeave ?? {}) },
    leaveRules: { ...DEFAULTS.leaveRules, ...(stored.leaveRules ?? {}) },
    categories: { ...DEFAULTS.categories, ...(stored.categories ?? {}) },
    validFrom: row?.valid_from ?? null,
  };
}

/** Checks a settings body; returns the clean object or field errors. */
export function cleanSettings(b: any): { value?: PaySettings; errors: Record<string, string> } {
  const e: Record<string, string> = {};
  const int = (k: string, min: number, max: number, nullable = false) => {
    const x = b?.[k];
    if (nullable && (x == null || x === "")) return null;
    if (typeof x !== "number" || !Number.isInteger(x) || x < min || x > max) {
      e[k] = "invalid_number";
      return 0;
    }
    return x;
  };
  const v: any = {
    insEmployeeBp: int("insEmployeeBp", 0, 5000),
    insEmployerBp: int("insEmployerBp", 0, 5000),
    insMin: int("insMin", 0, 1e9),
    insMax: int("insMax", 0, 1e9),
    taxExemption: int("taxExemption", 0, 1e10),
    martyrsBp: int("martyrsBp", 0, 1000),
    dayDivisor: int("dayDivisor", 20, 31),
    penaltyMaxDaysMonth: int("penaltyMaxDaysMonth", 0, 31),
    incentiveRateBp: int("incentiveRateBp", 0, 10000),
    incentiveMinAchievementBp: int("incentiveMinAchievementBp", 0, 20000),
    incentiveCap: int("incentiveCap", 0, 1e10, true),
    allowancePayDay: int("allowancePayDay", 1, 28),
  };
  if (v.insMax < v.insMin) e.insMax = "invalid_number";
  const br = b?.taxBrackets;
  if (!Array.isArray(br) || !br.length || br.length > 12) e.taxBrackets = "invalid";
  else {
    let prev = -1;
    br.forEach((x: any, i: number) => {
      const last = i === br.length - 1;
      const ok = Array.isArray(x) && x.length === 2 && Number.isInteger(x[1]) && x[1] >= 0 && x[1] <= 10000 &&
        (last ? x[0] === null : Number.isInteger(x[0]) && x[0] > prev);
      if (!ok) e.taxBrackets = "invalid";
      else if (!last) prev = x[0];
    });
    v.taxBrackets = br;
  }
  const wk = b?.weekend;
  if (!Array.isArray(wk) || wk.length > 3 || !wk.every((d: any) => Number.isInteger(d) && d >= 0 && d <= 6)) e.weekend = "invalid";
  else v.weekend = [...new Set(wk as number[])].sort();
  const hol = b?.holidays ?? [];
  if (!Array.isArray(hol) || hol.length > 60 || !hol.every((d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d))) e.holidays = "invalid_date";
  else v.holidays = [...new Set(hol as string[])].sort();
  const al = b?.annualLeave ?? {};
  const alInt = (k: string) => (Number.isInteger(al[k]) && al[k] >= 0 && al[k] <= 100 ? al[k] : ((e[`annualLeave.${k}`] = "invalid_number"), 0));
  v.annualLeave = { firstYear: alInt("firstYear"), normal: alInt("normal"), senior: alInt("senior"), seniorYears: alInt("seniorYears"), seniorAge: alInt("seniorAge") };
  const lr = b?.leaveRules ?? DEFAULTS.leaveRules;
  const lrInt = (k: string, max: number) => (Number.isInteger(lr[k]) && lr[k] >= 0 && lr[k] <= max ? lr[k] : ((e[`leaveRules.${k}`] = "invalid_number"), 0));
  v.leaveRules = { annualNoticeDays: lrInt("annualNoticeDays", 60), emergencyMaxRequest: lrInt("emergencyMaxRequest", 30), emergencyPerYear: lrInt("emergencyPerYear", 60), emergencyBackDays: lrInt("emergencyBackDays", 60) };
  const cat = b?.categories ?? {};
  const catId = (k: string) => (cat[k] == null || cat[k] === "" ? null : typeof cat[k] === "string" && /^[0-9a-f-]{36}$/.test(cat[k]) ? cat[k] : ((e[`categories.${k}`] = "invalid"), null));
  v.categories = { salaries: catId("salaries"), fieldSalaries: catId("fieldSalaries"), allowances: catId("allowances"), advances: catId("advances") };
  return Object.keys(e).length ? { errors: e } : { value: v as PaySettings, errors: e };
}

// ───────────────────────── Dates and leave ─────────────────────────

const DAY = 86400000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const monthStart = (m: string) => `${m}-01`;
export function monthEnd(m: string) {
  const [y, mo] = m.split("-").map(Number);
  return toIso(Date.UTC(y, mo, 0));
}
export const isMonth = (m: unknown): m is string => typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

/** The working days between two dates, both included: weekends and holidays left out. */
export function workingDays(from: string, to: string, s: Pick<PaySettings, "weekend" | "holidays">): string[] {
  const out: string[] = [];
  const hol = new Set(s.holidays);
  for (let t = toMs(from), end = toMs(to); t <= end && out.length < 400; t += DAY) {
    const d = toIso(t);
    if (!s.weekend.includes(new Date(t).getUTCDay()) && !hol.has(d)) out.push(d);
  }
  return out;
}

/** Whole years between two dates. */
function yearsBetween(from: string, to: string) {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = to.split("-").map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}

/** Annual leave days due for calendar year `year` (Egyptian Labour Law: 15 / 21 / 30). */
export function annualEntitlement(emp: { hire_date: string | null; birth_date: string | null }, year: number, s: PaySettings) {
  const jan1 = `${year}-01-01`;
  const dec31 = `${year}-12-31`;
  const r = s.annualLeave;
  if (emp.hire_date && emp.hire_date > dec31) return 0;
  const service = emp.hire_date ? yearsBetween(emp.hire_date, jan1) : 1;
  const age = emp.birth_date ? yearsBetween(emp.birth_date, jan1) : 0;
  if (service >= r.seniorYears || (emp.birth_date && age >= r.seniorAge)) return r.senior;
  return service >= 1 ? r.normal : r.firstYear;
}

/** Leave types taken out of the annual balance (emergency = casual leave, by law part of it). */
export const FROM_BALANCE = new Set(["annual", "emergency"]);

export type LeaveRow = { id: string; type: string; from_date: string; to_date: string; days: number; status: string };

/**
 * Annual leave in `year`: what is due, what is used, and which taken days ran
 * past the balance (those are deducted from pay, in the month they fall in).
 */
export function leaveBalance(
  emp: { hire_date: string | null; birth_date: string | null; leave_adjust: number },
  leaves: LeaveRow[],
  year: number,
  s: PaySettings,
) {
  const due = annualEntitlement(emp, year, s) + (emp.leave_adjust ?? 0);
  const days = leaves
    .filter((l) => FROM_BALANCE.has(l.type) && l.status === "approved")
    .flatMap((l) => workingDays(l.from_date, l.to_date, s))
    .filter((d) => d.startsWith(`${year}-`))
    .sort();
  const paid = days.slice(0, Math.max(0, Math.floor(due)));
  const over = days.slice(paid.length);
  const pending = leaves
    .filter((l) => FROM_BALANCE.has(l.type) && l.status === "pending" && l.from_date.startsWith(`${year}-`))
    .reduce((a, l) => a + l.days, 0);
  return { due, used: days.length, left: due - days.length, pending, overDays: over };
}

// ───────────────────────── Payroll ─────────────────────────

export type PayEmployee = {
  id: string;
  hire_date: string | null;
  left_date: string | null;
  birth_date: string | null;
  basic_salary: number;
  fixed_allowances: number;
  insured: number;
  insurable_wage: number | null;
  taxed: number;
  leave_adjust: number;
  collection_target: number | null;
  rep_id: string | null;
};

export type LineInputs = {
  emp: PayEmployee;
  leaves: LeaveRow[];
  collections: number;           // the rep's posted receipts in the month
  penaltyDays: number;           // active penalties in the month
  advanceInstallment: number;    // due this month, before the net-pay guard
  kept?: { incentive?: number | null; bonus?: number; other?: number }; // typed in on the draft
};

/** Monthly income tax from monthly taxable pay: annualised, less the exemption, through the brackets, back to a month. */
export function monthlyTax(monthlyTaxable: number, s: PaySettings) {
  let annual = Math.max(0, monthlyTaxable * 12 - s.taxExemption);
  let tax = 0;
  let floor = 0;
  for (const [limit, bp] of s.taxBrackets) {
    const top = limit == null ? Infinity : limit;
    const slice = Math.min(annual, top - floor);
    if (slice <= 0) break;
    tax += (slice * bp) / 10000;
    annual -= slice;
    floor = top;
  }
  return Math.round(tax / 12);
}

/** One employee's payslip for `month`. */
export function payLine(month: string, x: LineInputs, s: PaySettings) {
  const e = x.emp;
  const start = monthStart(month);
  const end = monthEnd(month);
  const basic = e.basic_salary;
  const allowances = e.fixed_allowances;
  const fixed = basic + allowances;

  // Days not on the payroll this month: before joining, after leaving.
  let offDays = 0;
  const calDays = Number(end.slice(8));
  if (e.hire_date && e.hire_date > start) offDays += Math.min(calDays, Math.round((toMs(e.hire_date) - toMs(start)) / DAY));
  if (e.left_date && e.left_date < end) offDays += Math.round((toMs(end) - toMs(e.left_date)) / DAY);
  offDays = Math.min(offDays, s.dayDivisor);

  // Unpaid leave, and annual leave past the balance, that fall in this month.
  const unpaidLeave = x.leaves
    .filter((l) => l.type === "unpaid" && l.status === "approved")
    .flatMap((l) => workingDays(l.from_date, l.to_date, s))
    .filter((d) => d >= start && d <= end).length;
  const bal = leaveBalance(e, x.leaves, Number(month.slice(0, 4)), s);
  const overLeave = bal.overDays.filter((d) => d >= start && d <= end).length;
  const unpaidDays = Math.min(s.dayDivisor, offDays + unpaidLeave + overLeave);
  const unpaidDeduction = Math.round((fixed * unpaidDays) / s.dayDivisor);

  // Incentive on collections.
  let incentive = 0;
  let achievement: number | null = null;
  if (e.rep_id) {
    achievement = e.collection_target ? Math.round((x.collections * 10000) / e.collection_target) : null;
    const eligible = achievement == null || achievement >= s.incentiveMinAchievementBp;
    incentive = eligible ? Math.round((x.collections * s.incentiveRateBp) / 10000) : 0;
    if (s.incentiveCap != null) incentive = Math.min(incentive, s.incentiveCap);
  }
  const incentiveManual = x.kept?.incentive != null;
  if (incentiveManual) incentive = x.kept!.incentive!;
  const bonus = x.kept?.bonus ?? 0;
  const other = x.kept?.other ?? 0;

  const gross = fixed + incentive + bonus;
  const penaltyDays = Math.min(x.penaltyDays, s.penaltyMaxDaysMonth);
  const penaltyDeduction = Math.round((basic * penaltyDays) / s.dayDivisor);

  const insWage = e.insured ? Math.min(s.insMax, Math.max(s.insMin, e.insurable_wage ?? basic)) : 0;
  const insEmployee = Math.round((insWage * s.insEmployeeBp) / 10000);
  const insEmployer = Math.round((insWage * s.insEmployerBp) / 10000);

  const taxable = Math.max(0, gross - unpaidDeduction - penaltyDeduction - insEmployee);
  const tax = e.taxed ? monthlyTax(taxable, s) : 0;
  const martyrs = e.taxed ? Math.round(((gross - unpaidDeduction) * s.martyrsBp) / 10000) : 0;

  const beforeAdvance = gross - unpaidDeduction - penaltyDeduction - insEmployee - tax - martyrs - other;
  // An advance installment never takes net pay below zero; the rest waits for next month.
  const advanceDeduction = Math.max(0, Math.min(x.advanceInstallment, beforeAdvance));
  const net = beforeAdvance - advanceDeduction;

  return {
    basic, allowances, incentive, incentive_manual: incentiveManual ? 1 : 0, bonus, gross,
    unpaid_days: unpaidDays, unpaid_deduction: unpaidDeduction, penalty_deduction: penaltyDeduction,
    advance_deduction: advanceDeduction, other_deduction: other, ins_wage: insWage, ins_employee: insEmployee,
    ins_employer: insEmployer, tax, martyrs, net,
    details: JSON.stringify({
      offDays, unpaidLeave, overLeave, collections: x.collections, target: e.collection_target, achievement,
      penaltyDays, penaltyDaysAsked: x.penaltyDays, advanceDue: x.advanceInstallment, taxable,
      leave: { due: bal.due, used: bal.used, left: bal.left },
    }),
  };
}
