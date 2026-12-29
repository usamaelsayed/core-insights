import { Hono, type Context } from "hono";
import { approverFor, HANDLERS, openApproval } from "../lib/approvals";
import { readFields, updateStmt, v, type Spec } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
import {
  cleanSettings, DEFAULTS, isMonth, leaveBalance, monthEnd, monthStart, payLine, settingsOn, workingDays,
  type LeaveRow, type PayEmployee, type PaySettings,
} from "../lib/payroll";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";

/**
 * NAS (HR), first version: leave, allowance claims, advances, penalties and
 * the monthly payroll. Requests go through the shared approvals engine; what
 * gets paid out lands in the cash book.
 */
export const nas = new Hono<AppEnv>();

type C = Context<AppEnv>;
const hrAdmin = requireRole("owner", "accountant");
const owner = requireRole("owner");
const invalid = (c: C, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);
/** The value of a check already known to pass. */
const val = (r: { ok: boolean }) => (r as unknown as { value: unknown }).value;
/** Today in Cairo (the leave rules count from the local date, not UTC). */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isAdmin = (c: C) => c.get("role") === "owner" || c.get("role") === "accountant";
const audit = (c: C, entity: string, entityId: string, action: string, after?: unknown, before?: unknown) =>
  auditStmt(c.env.DB, { companyId: c.get("companyId"), userId: c.get("user").id, entity, entityId, action, after, before });

const LEAVE_TYPES = ["annual", "emergency", "sick", "unpaid", "other_paid"] as const;
const LEAVE_AR: Record<string, string> = { annual: "إجازة اعتيادية", emergency: "إجازة عارضة", sick: "إجازة مرضية", unpaid: "إجازة بدون أجر", other_paid: "إجازة بأجر" };
const CLAIM_KINDS = ["transport", "phone", "car", "meals", "other"] as const;
const CLAIM_AR: Record<string, string> = { transport: "انتقالات", phone: "تليفون", car: "سيارة", meals: "وجبات", other: "أخرى" };
const egp = (p: number) => (p / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

/** The employee behind this login: linked directly, or through the member's rep record. */
export async function myEmployee(c: C) {
  const co = c.get("companyId");
  return c.env.DB
    .prepare(
      `SELECT id, full_name AS name, code FROM employees WHERE company_id = ?1 AND status = 'active'
          AND (user_id = ?2 OR id = (SELECT employee_id FROM reps WHERE company_id = ?1 AND id = ?3)) LIMIT 1`,
    )
    .bind(co, c.get("user").id, c.get("repId") ?? "")
    .first<{ id: string; name: string; code: string }>();
}

/** Whose request this is: the member's own employee, or (for HR) anyone active. */
async function targetEmployee(c: C, body: any) {
  if (body?.employeeId && isAdmin(c)) {
    return c.env.DB.prepare("SELECT id, full_name AS name, code FROM employees WHERE company_id = ? AND id = ? AND status = 'active'")
      .bind(c.get("companyId"), body.employeeId)
      .first<{ id: string; name: string; code: string }>();
  }
  const me = await myEmployee(c);
  // Only HR files requests for someone else.
  if (body?.employeeId && me && body.employeeId !== me.id) return null;
  return me;
}

async function leavesOf(db: D1Database, co: string, employeeId: string) {
  const { results } = await db
    .prepare("SELECT id, type, from_date, to_date, days, status, note, created_at FROM leave_requests WHERE company_id = ? AND employee_id = ? ORDER BY from_date DESC")
    .bind(co, employeeId)
    .all<LeaveRow & { note: string | null; created_at: string }>();
  return results;
}

async function empLeaveFacts(db: D1Database, co: string, id: string) {
  return db.prepare("SELECT hire_date, birth_date, leave_adjust FROM employees WHERE company_id = ? AND id = ?").bind(co, id)
    .first<{ hire_date: string | null; birth_date: string | null; leave_adjust: number }>();
}

// ───────────────────────── Approvals: what a decision does ─────────────────────────

const decide = (table: string) => (db: D1Database, req: { company_id: string; entity_id: string | null }, decision: "approved" | "rejected") => [
  db.prepare(`UPDATE ${table} SET status = ? WHERE company_id = ? AND id = ? AND status = 'pending'`).bind(decision, req.company_id, req.entity_id),
];
HANDLERS.leave = decide("leave_requests");
HANDLERS.allowance = decide("allowance_claims");
HANDLERS.advance = decide("advances");

// ───────────────────────── My requests (anyone linked to an employee) ─────────────────────────

nas.get("/nas/me", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  if (!me) return c.json({ employee: null });
  const s = await settingsOn(db, co, today());
  const year = Number(today().slice(0, 4));
  const [leaves, facts, claims, advances, slips] = await Promise.all([
    leavesOf(db, co, me.id),
    empLeaveFacts(db, co, me.id),
    db.prepare("SELECT id, date, kind, amount, note, status, paid_on AS paidOn FROM allowance_claims WHERE company_id = ? AND employee_id = ? ORDER BY date DESC LIMIT 100").bind(co, me.id).all(),
    db.prepare("SELECT id, amount, installments, note, status, paid_on AS paidOn, created_at AS createdAt FROM advances WHERE company_id = ? AND employee_id = ? ORDER BY created_at DESC").bind(co, me.id).all(),
    db.prepare(
      `SELECT r.month, r.pay_date AS payDate, l.basic, l.allowances, l.incentive, l.bonus, l.gross, l.unpaid_days AS unpaidDays,
              l.unpaid_deduction AS unpaidDeduction, l.penalty_deduction AS penaltyDeduction, l.advance_deduction AS advanceDeduction,
              l.other_deduction AS otherDeduction, l.ins_employee AS insEmployee, l.tax, l.martyrs, l.net
         FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
        WHERE l.company_id = ? AND l.employee_id = ? AND r.status = 'approved' ORDER BY r.month DESC LIMIT 24`,
    ).bind(co, me.id).all(),
  ]);
  const bal = leaveBalance(facts!, leaves, year, s);
  return c.json({
    employee: me,
    balance: { year, due: bal.due, used: bal.used, left: bal.left, pending: bal.pending },
    leaves: leaves.map((l) => ({ id: l.id, type: l.type, fromDate: l.from_date, toDate: l.to_date, days: l.days, status: l.status, note: l.note })),
    claims: claims.results,
    advances: advances.results,
    payslips: slips.results,
    allowancePayDay: s.allowancePayDay,
    leaveRules: s.leaveRules,
  });
});

/** Working days a leave would take, and the balance, before sending it. */
nas.get("/nas/leave/preview", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const from = c.req.query("from") ?? "";
  const to = c.req.query("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return c.json({ days: 0 });
  const s = await settingsOn(db, co, from);
  return c.json({ days: workingDays(from, to, s).length });
});

nas.post("/nas/leave", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const emp = await targetEmployee(c, body);
  if (!emp) return invalid(c, { employeeId: "no_employee" });
  const type = v.oneOf(...LEAVE_TYPES)(body?.type);
  const from = v.date()(body?.fromDate);
  const to = v.date()(body?.toDate);
  const errors: Record<string, string> = {};
  if (!type.ok) errors.type = type.error;
  if (!from.ok) errors.fromDate = from.error;
  if (!to.ok) errors.toDate = to.error;
  if (Object.keys(errors).length) return invalid(c, errors);
  const f = val(from) as string;
  const t = val(to) as string;
  const ty = val(type) as string;
  if (t < f) return invalid(c, { toDate: "before_start" });
  if (t.slice(0, 4) !== f.slice(0, 4)) return invalid(c, { toDate: "crosses_year" });
  const s = await settingsOn(db, co, f);
  const days = workingDays(f, t, s).length;
  if (!days) return invalid(c, { toDate: "no_working_days" });
  const leaves = await leavesOf(db, co, emp.id);
  if (leaves.some((l) => (l.status === "pending" || l.status === "approved") && l.from_date <= t && l.to_date >= f)) return invalid(c, { fromDate: "overlaps" });
  // Notice and emergency limits. HR recording a leave after the fact is not held to them.
  const r = s.leaveRules;
  if (!isAdmin(c)) {
    if (ty === "annual" && f < addDays(today(), r.annualNoticeDays)) return invalid(c, { fromDate: "leave_notice" });
    if (ty === "emergency" && f < addDays(today(), -r.emergencyBackDays)) return invalid(c, { fromDate: "too_far_back" });
  }
  if (ty === "emergency") {
    if (days > r.emergencyMaxRequest) return invalid(c, { toDate: "emergency_max_request" });
    const usedThisYear = leaves
      .filter((l) => l.type === "emergency" && (l.status === "pending" || l.status === "approved") && l.from_date.startsWith(f.slice(0, 4)))
      .reduce((a, l) => a + l.days, 0);
    if (usedThisYear + days > r.emergencyPerYear) return invalid(c, { toDate: "emergency_per_year" });
  }
  const note = str(body?.note, 300);
  const facts = await empLeaveFacts(db, co, emp.id);
  const bal = leaveBalance(facts!, leaves, Number(f.slice(0, 4)), s);
  const fromBalance = ty === "annual" || ty === "emergency";
  const overBalance = fromBalance ? Math.max(0, days - Math.max(0, bal.left - bal.pending)) : 0;

  const id = crypto.randomUUID();
  const summary = `${LEAVE_AR[ty as string]} · ${days} يوم · ${f} → ${t}` +
    (fromBalance ? ` · الرصيد ${bal.left - bal.pending}${overBalance ? ` · ${overBalance} يوم بخصم` : ""}` : "");
  const ap = await openApproval(db, { companyId: co, kind: "leave", entityId: id, summary, requesterEmployeeId: emp.id, requestedBy: c.get("user").id });
  const row = { id, company_id: co, employee_id: emp.id, type: ty, from_date: f, to_date: t, days, note, created_by: c.get("user").id };
  await db.batch([
    db.prepare(`INSERT INTO leave_requests (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...Object.values(row)),
    ap.stmt,
    audit(c, "leave_requests", id, "create", row),
  ]);
  return c.json({ id, days, overBalance }, 201);
});

nas.post("/nas/allowances", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const emp = await targetEmployee(c, body);
  if (!emp) return invalid(c, { employeeId: "no_employee" });
  const { values, errors } = readFields(body, {
    date: { col: "date", check: v.date() },
    kind: { col: "kind", check: v.oneOf(...CLAIM_KINDS) },
    amount: { col: "amount", check: v.int(1, 10_000_000) },
    note: { col: "note", check: v.optText(300) },
  }, "create");
  if (!errors.date && (values.date as string) > today()) errors.date = "future_date";
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const summary = `بدل ${CLAIM_AR[values.kind as string]} · ${values.date}${values.note ? ` · ${values.note}` : ""}`;
  // Money: the direct manager decides, not a dotted-line one.
  const ap = await openApproval(db, { companyId: co, approverEmployeeId: await approverFor(db, co, emp.id, true), kind: "allowance", entityId: id, summary, amount: values.amount as number, requesterEmployeeId: emp.id, requestedBy: c.get("user").id });
  const row = { id, company_id: co, employee_id: emp.id, ...values, created_by: c.get("user").id };
  await db.batch([
    db.prepare(`INSERT INTO allowance_claims (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    ap.stmt,
    audit(c, "allowance_claims", id, "create", row),
  ]);
  return c.json({ id }, 201);
});

nas.post("/nas/advances", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const emp = await targetEmployee(c, body);
  if (!emp) return invalid(c, { employeeId: "no_employee" });
  const { values, errors } = readFields(body, {
    amount: { col: "amount", check: v.int(1, 100_000_000) },
    installments: { col: "installments", check: v.int(1, 24) },
    note: { col: "note", check: v.optText(300) },
  }, "create");
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const summary = `سلفة ${egp(values.amount as number)} ج.م على ${values.installments} قسط${values.note ? ` · ${values.note}` : ""}`;
  const ap = await openApproval(db, { companyId: co, approverEmployeeId: await approverFor(db, co, emp.id, true), kind: "advance", entityId: id, summary, amount: values.amount as number, requesterEmployeeId: emp.id, requestedBy: c.get("user").id });
  const row = { id, company_id: co, employee_id: emp.id, ...values, created_by: c.get("user").id };
  await db.batch([
    db.prepare(`INSERT INTO advances (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    ap.stmt,
    audit(c, "advances", id, "create", row),
  ]);
  return c.json({ id }, 201);
});

const KIND_TABLE: Record<string, string> = { leave: "leave_requests", allowance: "allowance_claims", advance: "advances" };

/** The requester (or HR) withdraws a request that is still waiting. */
nas.post("/nas/requests/:kind/:id/cancel", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const table = KIND_TABLE[c.req.param("kind")];
  if (!table) return c.json({ error: "not_found" }, 404);
  const id = c.req.param("id");
  const row = await db.prepare(`SELECT employee_id, status FROM ${table} WHERE company_id = ? AND id = ?`).bind(co, id).first<{ employee_id: string; status: string }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  const me = await myEmployee(c);
  if (!isAdmin(c) && me?.id !== row.employee_id) return c.json({ error: "forbidden" }, 403);
  // HR may also cancel an approved leave that has not been paid in a payroll (e.g. the person came back).
  const cancellable = row.status === "pending" || (row.status === "approved" && table === "leave_requests" && isAdmin(c));
  if (!cancellable) return c.json({ error: "conflict", detail: "not_pending" }, 409);
  await db.batch([
    db.prepare(`UPDATE ${table} SET status = 'cancelled' WHERE company_id = ? AND id = ?`).bind(co, id),
    db.prepare("UPDATE approval_requests SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE company_id = ? AND entity_id = ? AND status = 'pending'").bind(c.get("user").id, new Date().toISOString(), co, id),
    audit(c, table, id, "void", { status: "cancelled" }, row),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── HR: all requests, paying out ─────────────────────────

nas.get("/nas/requests", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const status = c.req.query("status");
  const st = status && /^[a-z]+$/.test(status) ? status : null;
  const cond = (a: string) => (st ? `AND ${a}.status = ?2` : "AND ?2 IS NULL");
  const apId = `(SELECT q.id FROM approval_requests q WHERE q.entity_id = x.id AND q.status = 'pending' LIMIT 1)`;
  const appr = `(SELECT ap.full_name FROM approval_requests q LEFT JOIN employees ap ON ap.id = q.approver_employee_id WHERE q.entity_id = x.id ORDER BY q.created_at DESC LIMIT 1)`;
  const [leaves, claims, advances] = await db.batch([
    db.prepare(
      `SELECT x.id, 'leave' AS kind, x.type AS sub, x.from_date AS date, x.to_date AS toDate, x.days, NULL AS amount, x.status, x.note,
              e.id AS employeeId, e.full_name AS employee, ${appr} AS approver, ${apId} AS approvalId, x.created_at AS createdAt
         FROM leave_requests x JOIN employees e ON e.id = x.employee_id WHERE x.company_id = ?1 ${cond("x")} ORDER BY x.created_at DESC LIMIT 300`,
    ).bind(co, st),
    db.prepare(
      `SELECT x.id, 'allowance' AS kind, x.kind AS sub, x.date, NULL AS toDate, NULL AS days, x.amount, x.status, x.note,
              e.id AS employeeId, e.full_name AS employee, ${appr} AS approver, ${apId} AS approvalId, x.created_at AS createdAt, x.paid_on AS paidOn
         FROM allowance_claims x JOIN employees e ON e.id = x.employee_id WHERE x.company_id = ?1 ${cond("x")} ORDER BY x.created_at DESC LIMIT 300`,
    ).bind(co, st),
    db.prepare(
      `SELECT x.id, 'advance' AS kind, NULL AS sub, substr(x.created_at, 1, 10) AS date, NULL AS toDate, x.installments AS days, x.amount, x.status, x.note,
              e.id AS employeeId, e.full_name AS employee, ${appr} AS approver, ${apId} AS approvalId, x.created_at AS createdAt, x.paid_on AS paidOn
         FROM advances x JOIN employees e ON e.id = x.employee_id WHERE x.company_id = ?1 ${cond("x")} ORDER BY x.created_at DESC LIMIT 300`,
    ).bind(co, st),
  ]);
  const all = [...leaves.results, ...claims.results, ...advances.results] as { createdAt: string }[];
  all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return c.json(all);
});

const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"] as const;

/** Category for a cash entry: the one chosen in settings, which must still be an active "out" category. */
async function category(db: D1Database, co: string, id: string | null) {
  if (!id) return null;
  return db.prepare("SELECT id FROM cash_categories WHERE company_id = ? AND id = ? AND active = 1 AND flow = 'out'").bind(co, id).first<{ id: string }>();
}

/** Pays approved allowance claims: one cash entry per employee, claims marked paid. */
nas.post("/nas/allowances/pay", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const date = v.date()(body?.date);
  if (!date.ok) return invalid(c, { date: date.error });
  const method = v.oneOf(...METHODS)(body?.method ?? "cash");
  if (!method.ok) return invalid(c, { method: method.error });
  const ids = Array.isArray(body?.ids) ? (body.ids as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 80) : [];
  if (!ids.length) return invalid(c, { ids: "required" });
  const s = await settingsOn(db, co, date.value as string);
  const cat = await category(db, co, s.categories.allowances ?? s.categories.fieldSalaries);
  if (!cat) return invalid(c, { categoryId: "category_required" });
  const { results } = await db
    .prepare(
      `SELECT x.id, x.employee_id, x.amount, x.kind, x.date, e.full_name AS name, r.id AS rep_id
         FROM allowance_claims x JOIN employees e ON e.id = x.employee_id
         LEFT JOIN reps r ON r.company_id = x.company_id AND r.employee_id = x.employee_id
        WHERE x.company_id = ? AND x.status = 'approved' AND x.id IN (${ids.map(() => "?").join(",")})`,
    )
    .bind(co, ...ids)
    .all<{ id: string; employee_id: string; amount: number; kind: string; date: string; name: string; rep_id: string | null }>();
  if (!results.length) return invalid(c, { ids: "nothing_to_pay" });
  const byEmp = new Map<string, typeof results>();
  for (const r of results) byEmp.set(r.employee_id, [...(byEmp.get(r.employee_id) ?? []), r]);
  const stmts: D1PreparedStatement[] = [];
  for (const [, rows] of byEmp) {
    const entry = crypto.randomUUID();
    const amount = rows.reduce((a, r) => a + r.amount, 0);
    const row = {
      id: entry, company_id: co, date: date.value, category_id: cat.id, amount, method: method.value,
      description: `بدلات ${rows[0].name}: ${rows.map((r) => `${CLAIM_AR[r.kind]} ${r.date}`).join("، ")}`.slice(0, 300),
      counterparty: rows[0].name, rep_id: rows[0].rep_id, reference: "NAS", created_by: c.get("user").id,
    };
    stmts.push(
      db.prepare(`INSERT INTO cash_entries (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
      db.prepare(`UPDATE allowance_claims SET status = 'paid', paid_on = ?, cash_entry_id = ? WHERE company_id = ? AND status = 'approved' AND id IN (${rows.map(() => "?").join(",")})`)
        .bind(date.value, entry, co, ...rows.map((r) => r.id)),
      audit(c, "cash_entries", entry, "post", row),
    );
  }
  await db.batch(stmts);
  return c.json({ paid: results.length, entries: byEmp.size });
});

/** Pays out an approved advance; it is then deducted through payroll. */
nas.post("/nas/advances/:id/pay", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const date = v.date()(body?.date);
  if (!date.ok) return invalid(c, { date: date.error });
  const method = v.oneOf(...METHODS)(body?.method ?? "cash");
  if (!method.ok) return invalid(c, { method: method.error });
  const adv = await db
    .prepare(
      `SELECT x.id, x.amount, x.status, e.full_name AS name, r.id AS rep_id FROM advances x JOIN employees e ON e.id = x.employee_id
         LEFT JOIN reps r ON r.company_id = x.company_id AND r.employee_id = x.employee_id WHERE x.company_id = ? AND x.id = ?`,
    )
    .bind(co, c.req.param("id"))
    .first<{ id: string; amount: number; status: string; name: string; rep_id: string | null }>();
  if (!adv) return c.json({ error: "not_found" }, 404);
  if (adv.status !== "approved") return c.json({ error: "conflict", detail: "not_approved" }, 409);
  const s = await settingsOn(db, co, date.value as string);
  const cat = await category(db, co, s.categories.advances ?? s.categories.salaries);
  if (!cat) return invalid(c, { categoryId: "category_required" });
  const entry = crypto.randomUUID();
  const row = {
    id: entry, company_id: co, date: date.value, category_id: cat.id, amount: adv.amount, method: method.value,
    description: `سلفة ${adv.name}`, counterparty: adv.name, rep_id: adv.rep_id, reference: "NAS", created_by: c.get("user").id,
  };
  await db.batch([
    db.prepare(`INSERT INTO cash_entries (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    db.prepare("UPDATE advances SET status = 'paid', paid_on = ?, cash_entry_id = ? WHERE company_id = ? AND id = ? AND status = 'approved'").bind(date.value, entry, co, adv.id),
    audit(c, "cash_entries", entry, "post", row),
  ]);
  return c.json({ ok: true, cashEntryId: entry });
});

// ───────────────────────── Penalties ─────────────────────────

nas.get("/nas/penalties", hrAdmin, async (c) => {
  const m = c.req.query("month");
  const { results } = await c.env.DB
    .prepare(
      `SELECT p.id, p.month, p.days, p.reason, p.status, p.created_at AS createdAt, e.id AS employeeId, e.full_name AS employee
         FROM penalties p JOIN employees e ON e.id = p.employee_id
        WHERE p.company_id = ? AND (? IS NULL OR p.month = ?) ORDER BY p.month DESC, p.created_at DESC LIMIT 300`,
    )
    .bind(c.get("companyId"), isMonth(m) ? m : null, isMonth(m) ? m : null)
    .all();
  return c.json(results);
});

nas.post("/nas/penalties", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const errors: Record<string, string> = {};
  const emp = await db.prepare("SELECT id FROM employees WHERE company_id = ? AND id = ?").bind(co, body?.employeeId ?? "").first();
  if (!emp) errors.employeeId = "required";
  if (!isMonth(body?.month)) errors.month = "invalid";
  const days = Number(body?.days);
  // Labour law: a single penalty may not exceed 5 days' wage.
  if (!(days > 0 && days <= 5 && Math.round(days * 2) === days * 2)) errors.days = "penalty_days";
  const reason = str(body?.reason, 300);
  if (!reason) errors.reason = "required";
  if (Object.keys(errors).length || !body) return invalid(c, errors);
  const run = await db.prepare("SELECT 1 FROM payroll_runs WHERE company_id = ? AND month = ? AND status = 'approved'").bind(co, body.month).first();
  if (run) return invalid(c, { month: "payroll_approved" });
  const id = crypto.randomUUID();
  const row = { id, company_id: co, employee_id: body.employeeId, month: body.month, days, reason, created_by: c.get("user").id };
  await db.batch([
    db.prepare(`INSERT INTO penalties (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...Object.values(row)),
    audit(c, "penalties", id, "create", row),
  ]);
  return c.json({ id }, 201);
});

nas.post("/nas/penalties/:id/cancel", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const p = await db.prepare("SELECT month, status FROM penalties WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ month: string; status: string }>();
  if (!p) return c.json({ error: "not_found" }, 404);
  const run = await db.prepare("SELECT 1 FROM payroll_runs WHERE company_id = ? AND month = ? AND status = 'approved'").bind(co, p.month).first();
  if (run) return c.json({ error: "conflict", detail: "payroll_approved" }, 409);
  await db.batch([
    db.prepare("UPDATE penalties SET status = 'cancelled' WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")),
    audit(c, "penalties", c.req.param("id"), "void", { status: "cancelled" }, p),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Pay data per employee ─────────────────────────

const PAY: Spec = {
  basicSalary: { col: "basic_salary", check: v.optInt(0, 1e10) },
  fixedAllowances: { col: "fixed_allowances", check: v.int(0, 1e10) },
  insured: { col: "insured", check: v.bool() },
  insurableWage: { col: "insurable_wage", check: v.optInt(0, 1e10) },
  insuranceNo: { col: "insurance_no", check: v.optText(30) },
  taxed: { col: "taxed", check: v.bool() },
  payMethod: { col: "pay_method", check: v.oneOf("cash", "bank") },
  bankAccount: { col: "bank_account", check: v.optText(40) },
  nationalId: { col: "national_id", check: v.optText(14) },
  birthDate: { col: "birth_date", check: v.optDate() },
  leaveAdjust: { col: "leave_adjust", check: (x) => (typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 365 ? { ok: true, value: x } : { ok: false, error: "invalid_number" }) },
  collectionTarget: { col: "collection_target", check: v.optInt(0, 1e11) },
};

nas.get("/nas/pay-data", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await settingsOn(db, co, today());
  const year = Number(today().slice(0, 4));
  const [emps, leaves] = await db.batch([
    db.prepare(
      `SELECT e.id, e.code, e.full_name AS fullName, e.job_title AS jobTitle, d.name AS department, e.status, e.hire_date AS hireDate,
              e.basic_salary AS basicSalary, e.fixed_allowances AS fixedAllowances, e.insured, e.insurable_wage AS insurableWage,
              e.insurance_no AS insuranceNo, e.taxed, e.pay_method AS payMethod, e.bank_account AS bankAccount, e.national_id AS nationalId,
              e.birth_date AS birthDate, e.leave_adjust AS leaveAdjust, e.collection_target AS collectionTarget, r.id AS repId
         FROM employees e LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN reps r ON r.company_id = e.company_id AND r.employee_id = e.id
        WHERE e.company_id = ? ORDER BY e.status, e.full_name`,
    ).bind(co),
    db.prepare("SELECT id, employee_id, type, from_date, to_date, days, status FROM leave_requests WHERE company_id = ? AND status IN ('approved','pending')").bind(co),
  ]);
  const byEmp = new Map<string, LeaveRow[]>();
  for (const l of leaves.results as (LeaveRow & { employee_id: string })[]) byEmp.set(l.employee_id, [...(byEmp.get(l.employee_id) ?? []), l]);
  return c.json(
    (emps.results as any[]).map((e) => {
      const b = leaveBalance({ hire_date: e.hireDate, birth_date: e.birthDate, leave_adjust: e.leaveAdjust }, byEmp.get(e.id) ?? [], year, s);
      return { ...e, insured: !!e.insured, taxed: !!e.taxed, leave: { due: b.due, used: b.used, left: b.left, pending: b.pending } };
    }),
  );
});

nas.patch("/nas/pay-data/:id", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), PAY, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const before = await db.prepare("SELECT basic_salary, fixed_allowances, insured, insurable_wage, taxed, pay_method, leave_adjust, collection_target FROM employees WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  await db.batch([updateStmt(db, "employees", values, co, id), audit(c, "employees", id, "update", values, before)]);
  return c.json({ ok: true });
});

// ───────────────────────── Settings ─────────────────────────

nas.get("/nas/settings", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const [current, history, cats] = await Promise.all([
    settingsOn(db, co, today()),
    db.prepare("SELECT valid_from AS validFrom, created_at AS createdAt FROM pay_settings WHERE company_id = ? ORDER BY valid_from DESC").bind(co).all(),
    db.prepare("SELECT id, name FROM cash_categories WHERE company_id = ? AND flow = 'out' AND active = 1 ORDER BY name").bind(co).all<{ id: string; name: string }>(),
  ]);
  // Until chosen, suggest categories by name.
  const find = (...names: string[]) => cats.results.find((k) => names.some((n) => k.name.toLowerCase().includes(n)))?.id ?? null;
  const suggested = {
    salaries: find("salaries & wages", "administrative", "salar"),
    fieldSalaries: find("field force", "salar"),
    allowances: find("transport", "field force"),
    advances: find("salaries & wages", "field force", "salar"),
  };
  return c.json({ current, history: history.results, categories: cats.results, suggested, defaults: DEFAULTS });
});

nas.post("/nas/settings", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const from = v.date()(body?.validFrom);
  const { value, errors } = cleanSettings(body);
  if (!from.ok) errors.validFrom = from.error;
  if (Object.keys(errors).length || !value) return invalid(c, errors);
  const validFrom = val(from) as string;
  const run = await db.prepare("SELECT 1 FROM payroll_runs WHERE company_id = ? AND status = 'approved' AND month >= substr(?, 1, 7)").bind(co, validFrom).first();
  if (run) return invalid(c, { validFrom: "payroll_approved" });
  for (const k of Object.values(value.categories)) if (k && !(await category(db, co, k))) return invalid(c, { categories: "not_found" });
  await db.batch([
    db.prepare(
      `INSERT INTO pay_settings (company_id, valid_from, data, created_by) VALUES (?, ?, ?, ?)
       ON CONFLICT (company_id, valid_from) DO UPDATE SET data = excluded.data, created_by = excluded.created_by, created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    ).bind(co, validFrom, JSON.stringify(value), c.get("user").id),
    audit(c, "pay_settings", validFrom, "update", value),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Payroll ─────────────────────────

type Kept = Map<string, { incentive: number | null; bonus: number; other: number; note: string | null }>;

/** Works out every line of a month's payroll. `kept` carries what was typed into the draft. */
async function computeLines(db: D1Database, co: string, runId: string, month: string, kept: Kept) {
  const start = monthStart(month);
  const end = monthEnd(month);
  const year = month.slice(0, 4);
  const s = await settingsOn(db, co, end);
  const [emps, leaves, coll, pens, advs, deducted] = await db.batch([
    db.prepare(
      `SELECT e.id, e.hire_date, e.left_date, e.birth_date, e.basic_salary, e.fixed_allowances, e.insured, e.insurable_wage, e.taxed,
              e.leave_adjust, e.collection_target, r.id AS rep_id
         FROM employees e LEFT JOIN reps r ON r.company_id = e.company_id AND r.employee_id = e.id
        WHERE e.company_id = ?1 AND e.basic_salary IS NOT NULL
          AND (e.hire_date IS NULL OR e.hire_date <= ?3)
          AND (e.status = 'active' OR e.left_date >= ?2)`,
    ).bind(co, start, end),
    db.prepare("SELECT id, employee_id, type, from_date, to_date, days, status FROM leave_requests WHERE company_id = ? AND status = 'approved' AND from_date <= ? AND to_date >= ?")
      .bind(co, `${year}-12-31`, `${year}-01-01`),
    db.prepare("SELECT rep_id, SUM(amount) AS amount FROM receipts WHERE company_id = ? AND status = 'posted' AND date BETWEEN ? AND ? AND rep_id IS NOT NULL GROUP BY rep_id").bind(co, start, end),
    db.prepare("SELECT employee_id, SUM(days) AS days FROM penalties WHERE company_id = ? AND month = ? AND status = 'active' GROUP BY employee_id").bind(co, month),
    db.prepare("SELECT id, employee_id, amount, installments, paid_on FROM advances WHERE company_id = ? AND status = 'paid' AND paid_on <= ? ORDER BY paid_on, created_at").bind(co, end),
    db.prepare(
      `SELECT l.employee_id, SUM(l.advance_deduction) AS amount FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id
        WHERE l.company_id = ? AND r.status = 'approved' AND r.id <> ? GROUP BY l.employee_id`,
    ).bind(co, runId),
  ]);
  const leavesBy = new Map<string, LeaveRow[]>();
  for (const l of leaves.results as (LeaveRow & { employee_id: string })[]) leavesBy.set(l.employee_id, [...(leavesBy.get(l.employee_id) ?? []), l]);
  const collBy = new Map((coll.results as { rep_id: string; amount: number }[]).map((r) => [r.rep_id, r.amount]));
  const penBy = new Map((pens.results as { employee_id: string; days: number }[]).map((r) => [r.employee_id, r.days]));
  const dedBy = new Map((deducted.results as { employee_id: string; amount: number }[]).map((r) => [r.employee_id, r.amount]));

  // Advance installments due: earlier deductions settle the oldest advance first.
  const advDue = new Map<string, number>();
  const used = new Map(dedBy);
  for (const a of advs.results as { employee_id: string; amount: number; installments: number }[]) {
    const already = used.get(a.employee_id) ?? 0;
    const settled = Math.min(already, a.amount);
    used.set(a.employee_id, already - settled);
    const left = a.amount - settled;
    if (left > 0) advDue.set(a.employee_id, (advDue.get(a.employee_id) ?? 0) + Math.min(left, Math.ceil(a.amount / a.installments)));
  }

  return (emps.results as PayEmployee[]).map((e) => {
    const k = kept.get(e.id);
    const line = payLine(month, {
      emp: e,
      leaves: leavesBy.get(e.id) ?? [],
      collections: e.rep_id ? collBy.get(e.rep_id) ?? 0 : 0,
      penaltyDays: penBy.get(e.id) ?? 0,
      advanceInstallment: advDue.get(e.id) ?? 0,
      kept: k ? { incentive: k.incentive, bonus: k.bonus, other: k.other } : undefined,
    }, s);
    return { run_id: runId, company_id: co, employee_id: e.id, ...line, note: k?.note ?? null };
  });
}

function lineInserts(db: D1Database, lines: Record<string, unknown>[]) {
  return lines.map((l) => {
    const cols = Object.keys(l);
    return db.prepare(`INSERT INTO payroll_lines (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).bind(...cols.map((k) => l[k] as string | number | null));
  });
}

async function keptOf(db: D1Database, runId: string): Promise<Kept> {
  const { results } = await db
    .prepare("SELECT employee_id, incentive, incentive_manual, bonus, other_deduction, note FROM payroll_lines WHERE run_id = ?")
    .bind(runId)
    .all<{ employee_id: string; incentive: number; incentive_manual: number; bonus: number; other_deduction: number; note: string | null }>();
  return new Map(results.map((r) => [r.employee_id, { incentive: r.incentive_manual ? r.incentive : null, bonus: r.bonus, other: r.other_deduction, note: r.note }]));
}

const TOTALS = `COUNT(l.employee_id) AS people, COALESCE(SUM(l.gross),0) AS gross, COALESCE(SUM(l.net),0) AS net,
  COALESCE(SUM(l.ins_employee),0) AS insEmployee, COALESCE(SUM(l.ins_employer),0) AS insEmployer, COALESCE(SUM(l.tax),0) AS tax,
  COALESCE(SUM(l.martyrs),0) AS martyrs, COALESCE(SUM(l.incentive),0) AS incentive, COALESCE(SUM(l.advance_deduction),0) AS advances`;

/** The home page line for HR: requests still open and the latest payroll run. */
nas.get("/nas/summary", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const [open, run] = await db.batch([
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM leave_requests WHERE company_id = ?1 AND status = 'pending')
             + (SELECT COUNT(*) FROM allowance_claims WHERE company_id = ?1 AND status = 'pending')
             + (SELECT COUNT(*) FROM advances WHERE company_id = ?1 AND status = 'pending') AS n`,
    ).bind(co),
    db.prepare("SELECT month, status FROM payroll_runs WHERE company_id = ? AND status <> 'void' ORDER BY month DESC LIMIT 1").bind(co),
  ]);
  return c.json({ pendingRequests: (open.results[0] as { n: number }).n, payroll: run.results[0] ?? null });
});

nas.get("/nas/payroll", hrAdmin, async (c) => {
  const { results } = await c.env.DB
    .prepare(
      `SELECT r.id, r.month, r.status, r.pay_date AS payDate, r.approved_at AS approvedAt, ${TOTALS}
         FROM payroll_runs r LEFT JOIN payroll_lines l ON l.run_id = r.id
        WHERE r.company_id = ? GROUP BY r.id ORDER BY r.month DESC, r.created_at DESC`,
    )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

nas.post("/nas/payroll", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  if (!isMonth(body?.month)) return invalid(c, { month: "invalid" });
  const exists = await db.prepare("SELECT id FROM payroll_runs WHERE company_id = ? AND month = ? AND status <> 'void'").bind(co, body.month).first<{ id: string }>();
  if (exists) return c.json({ id: exists.id, existing: true });
  const id = crypto.randomUUID();
  const lines = await computeLines(db, co, id, body.month, new Map());
  await db.batch([
    db.prepare("INSERT INTO payroll_runs (id, company_id, month, created_by) VALUES (?, ?, ?, ?)").bind(id, co, body.month, c.get("user").id),
    ...lineInserts(db, lines),
    audit(c, "payroll_runs", id, "create", { month: body.month, people: lines.length }),
  ]);
  return c.json({ id }, 201);
});

nas.get("/nas/payroll/:id", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const run = await db
    .prepare(`SELECT r.id, r.month, r.status, r.pay_date AS payDate, r.approved_at AS approvedAt, u.full_name AS approvedBy FROM payroll_runs r LEFT JOIN users u ON u.id = r.approved_by WHERE r.company_id = ? AND r.id = ?`)
    .bind(co, c.req.param("id"))
    .first<{ month: string }>();
  if (!run) return c.json({ error: "not_found" }, 404);
  const { results } = await db
    .prepare(
      `SELECT l.employee_id AS employeeId, e.code, e.full_name AS employee, e.job_title AS jobTitle, e.pay_method AS payMethod,
              CASE WHEN r.id IS NULL THEN 0 ELSE 1 END AS isRep,
              l.basic, l.allowances, l.incentive, l.incentive_manual AS incentiveManual, l.bonus, l.gross, l.unpaid_days AS unpaidDays,
              l.unpaid_deduction AS unpaidDeduction, l.penalty_deduction AS penaltyDeduction, l.advance_deduction AS advanceDeduction,
              l.other_deduction AS otherDeduction, l.ins_wage AS insWage, l.ins_employee AS insEmployee, l.ins_employer AS insEmployer,
              l.tax, l.martyrs, l.net, l.details, l.note, l.cash_entry_id AS cashEntryId
         FROM payroll_lines l JOIN employees e ON e.id = l.employee_id
         LEFT JOIN reps r ON r.company_id = l.company_id AND r.employee_id = l.employee_id
        WHERE l.run_id = ? ORDER BY isRep, e.full_name`,
    )
    .bind(c.req.param("id"))
    .all<{ details: string | null }>();
  const s = await settingsOn(db, co, monthEnd(run.month));
  return c.json({ run, lines: results.map((l) => ({ ...l, details: l.details ? JSON.parse(l.details) : null })), settings: { validFrom: s.validFrom, incentiveRateBp: s.incentiveRateBp } });
});

async function draftRun(c: C) {
  const run = await c.env.DB.prepare("SELECT id, month, status FROM payroll_runs WHERE company_id = ? AND id = ?").bind(c.get("companyId"), c.req.param("id")).first<{ id: string; month: string; status: string }>();
  if (!run) return { fail: c.json({ error: "not_found" }, 404) };
  if (run.status !== "draft") return { fail: c.json({ error: "conflict", detail: "not_draft" }, 409) };
  return { run };
}

/** Recalculate a draft from today's data, keeping what was typed in. */
nas.post("/nas/payroll/:id/recalc", hrAdmin, async (c) => {
  const db = c.env.DB;
  const { run, fail } = await draftRun(c);
  if (fail) return fail;
  const lines = await computeLines(db, c.get("companyId"), run.id, run.month, await keptOf(db, run.id));
  await db.batch([db.prepare("DELETE FROM payroll_lines WHERE run_id = ?").bind(run.id), ...lineInserts(db, lines), audit(c, "payroll_runs", run.id, "update", { recalculated: true, people: lines.length })]);
  return c.json({ ok: true });
});

/** Edit one line of a draft: incentive (null = automatic), bonus, other deduction, note. */
nas.patch("/nas/payroll/:id/lines/:employeeId", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { run, fail } = await draftRun(c);
  if (fail) return fail;
  const body = await readJson(c);
  const kept = await keptOf(db, run.id);
  const emp = c.req.param("employeeId");
  const k = kept.get(emp);
  if (!k) return c.json({ error: "not_found" }, 404);
  const errors: Record<string, string> = {};
  const money = (key: string, nullable: boolean) => {
    if (!(key in (body ?? {}))) return undefined;
    const x = body![key];
    if (nullable && (x === null || x === "")) return null;
    if (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 1e10) return x;
    errors[key] = "invalid_number";
    return undefined;
  };
  const incentive = money("incentive", true);
  const bonus = money("bonus", false);
  const other = money("otherDeduction", false);
  if (Object.keys(errors).length) return invalid(c, errors);
  if (incentive !== undefined) k.incentive = incentive;
  if (bonus != null) k.bonus = bonus;
  if (other != null) k.other = other;
  if (body && "note" in body) k.note = str(body.note, 300);
  const lines = await computeLines(db, co, run.id, run.month, kept);
  const line = lines.find((l) => l.employee_id === emp);
  if (!line) return c.json({ error: "not_found" }, 404);
  await db.batch([
    db.prepare("DELETE FROM payroll_lines WHERE run_id = ? AND employee_id = ?").bind(run.id, emp),
    ...lineInserts(db, [line]),
    audit(c, "payroll_lines", `${run.id}:${emp}`, "update", { incentive, bonus, otherDeduction: other, note: k.note }),
  ]);
  return c.json({ ok: true });
});

nas.delete("/nas/payroll/:id", hrAdmin, async (c) => {
  const { run, fail } = await draftRun(c);
  if (fail) return fail;
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM payroll_lines WHERE run_id = ?").bind(run.id),
    c.env.DB.prepare("DELETE FROM payroll_runs WHERE id = ?").bind(run.id),
    audit(c, "payroll_runs", run.id, "delete", undefined, run),
  ]);
  return c.json({ ok: true });
});

/**
 * The owner approves the month: recalculated one last time, then each net
 * salary goes into the cash book (reps under field-force salaries, everyone
 * else under salaries). Insurance and tax stay as amounts to remit.
 */
nas.post("/nas/payroll/:id/approve", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { run, fail } = await draftRun(c);
  if (fail) return fail;
  const body = await readJson(c);
  const payDate = v.date()(body?.payDate);
  if (!payDate.ok) return invalid(c, { payDate: payDate.error });
  const s: PaySettings = await settingsOn(db, co, monthEnd(run.month));
  const office = await category(db, co, s.categories.salaries);
  const field = (await category(db, co, s.categories.fieldSalaries)) ?? office;
  if (!office || !field) return invalid(c, { categoryId: "category_required" });
  const lines = await computeLines(db, co, run.id, run.month, await keptOf(db, run.id));
  const { results: people } = await db
    .prepare(`SELECT e.id, e.full_name AS name, e.pay_method, r.id AS rep_id FROM employees e LEFT JOIN reps r ON r.company_id = e.company_id AND r.employee_id = e.id WHERE e.company_id = ?`)
    .bind(co)
    .all<{ id: string; name: string; pay_method: string; rep_id: string | null }>();
  const who = new Map(people.map((p) => [p.id, p]));
  const stmts: D1PreparedStatement[] = [db.prepare("DELETE FROM payroll_lines WHERE run_id = ?").bind(run.id)];
  for (const l of lines) {
    const p = who.get(l.employee_id)!;
    let entry: string | null = null;
    if (l.net > 0) {
      entry = crypto.randomUUID();
      const row = {
        id: entry, company_id: co, date: payDate.value, category_id: p.rep_id ? field.id : office.id, amount: l.net,
        method: p.pay_method === "bank" ? "bank_transfer" : "cash", description: `مرتب ${run.month} · ${p.name}`,
        counterparty: p.name, rep_id: p.rep_id, reference: `NAS ${run.month}`, created_by: c.get("user").id,
      };
      stmts.push(db.prepare(`INSERT INTO cash_entries (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])));
    }
    stmts.push(...lineInserts(db, [{ ...l, cash_entry_id: entry }]));
  }
  stmts.push(
    db.prepare("UPDATE payroll_runs SET status = 'approved', pay_date = ?, approved_by = ?, approved_at = ? WHERE id = ? AND status = 'draft'").bind(payDate.value, c.get("user").id, new Date().toISOString(), run.id),
    audit(c, "payroll_runs", run.id, "approve", { month: run.month, payDate: payDate.value, people: lines.length, net: lines.reduce((a, l) => a + l.net, 0) }),
  );
  await db.batch(stmts);
  return c.json({ ok: true });
});

/** The owner undoes an approved month: its cash entries are voided and the run is kept as void. */
nas.post("/nas/payroll/:id/void", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const run = await db.prepare("SELECT id, month, status FROM payroll_runs WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; month: string; status: string }>();
  if (!run) return c.json({ error: "not_found" }, 404);
  if (run.status !== "approved") return c.json({ error: "conflict", detail: "not_approved" }, 409);
  await db.batch([
    db.prepare("UPDATE cash_entries SET status = 'void' WHERE company_id = ? AND id IN (SELECT cash_entry_id FROM payroll_lines WHERE run_id = ? AND cash_entry_id IS NOT NULL)").bind(co, run.id),
    db.prepare("UPDATE payroll_runs SET status = 'void' WHERE id = ?").bind(run.id),
    audit(c, "payroll_runs", run.id, "void", { status: "void" }, run),
  ]);
  return c.json({ ok: true });
});
