import { Hono, type Context } from "hono";
import { HANDLERS, openApproval, activeDotted } from "../lib/approvals";
import {
  addDays, cleanCrmSettings, crmSettings, distanceM, isMonth, lastDay, LOYALTIES, monthOf, POTENTIALS, required, spreadPlan, weekSql, weekStart,
} from "../lib/crm";
import { readFields, v } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
import { loginsOfEmployees, notify } from "../lib/notify";
import { settingsOn, workingDays } from "../lib/payroll";
import { customerScope, employeeScope } from "../lib/scope";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";
import { myEmployee } from "./nas";

/**
 * CRM, release 1: doctors (approved by the manager), the weekly visit plan
 * (approved by the manager), and the daily visit log with products, samples,
 * location and double visits. Visibility follows the org chart and the map,
 * through the same scope as the rest of the system.
 */
export const crm = new Hono<AppEnv>();

type C = Context<AppEnv>;
const owner = requireRole("owner");
const invalid = (c: C, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);
const val = (r: { ok: boolean }) => (r as unknown as { value: unknown }).value;
/** Today in Egypt: visits logged after midnight Cairo time belong to the new day. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const audit = (c: C, entity: string, entityId: string, action: string, after?: unknown) =>
  auditStmt(c.env.DB, { companyId: c.get("companyId"), userId: c.get("user").id, entity, entityId, action, after });
const LOY_AR: Record<string, string> = { writer: "يكتب", trial: "تجربة", non: "لا يكتب" };

const seesEmployee = (c: C, id: string) => {
  const e = c.get("scope").employees;
  return e == null || e.includes(id);
};
const seesBrick = (c: C, id: string) => {
  const b = c.get("scope").bricks;
  return b == null || b.includes(id);
};

/** The rep record and the bricks it covers on a date. */
/**
 * The areas a person works in the field: the areas assigned to them as a rep on that date,
 * plus every area in a region they manage (a region manager visits doctors there too).
 */
async function fieldOf(db: D1Database, co: string, employeeId: string, date: string) {
  const rep = await db.prepare("SELECT id FROM reps WHERE company_id = ? AND employee_id = ?").bind(co, employeeId).first<{ id: string }>();
  const { results } = await db
    .prepare(
      `SELECT brick_id FROM rep_brick_assignments WHERE company_id = ?1 AND rep_id = ?2 AND valid_from <= ?3 AND (valid_to IS NULL OR valid_to >= ?3)
       UNION
       SELECT b.id FROM bricks b JOIN territories t ON t.id = b.territory_id JOIN regions g ON g.id = t.region_id
        WHERE b.company_id = ?1 AND g.manager_employee_id = ?4`,
    )
    .bind(co, rep?.id ?? "", date, employeeId)
    .all<{ brick_id: string }>();
  return { repId: rep?.id ?? null, bricks: results.map((r) => r.brick_id) };
}
const inList = (ids: string[]) => (ids.length ? ids.map((i) => `'${i.replace(/'/g, "''")}'`).join(",") : "''");

/** Samples handed to the rep from the warehouse, minus samples given in visits, by product. */
async function sampleBalance(db: D1Database, co: string, employeeId: string) {
  const [issued, given] = await db.batch([
    db.prepare(
      `SELECT b.product_id AS productId, -SUM(l.qty) AS qty
         FROM stock_adjustments a JOIN stock_adjustment_lines l ON l.adjustment_id = a.id JOIN batches b ON b.id = l.batch_id
         JOIN reps r ON r.id = a.rep_id
        WHERE a.company_id = ? AND a.reason = 'sample' AND a.status = 'posted' AND r.employee_id = ?
        GROUP BY b.product_id`,
    ).bind(co, employeeId),
    db.prepare(
      `SELECT s.product_id AS productId, SUM(s.qty) AS qty FROM visit_samples s JOIN visits v ON v.id = s.visit_id
        WHERE v.company_id = ? AND v.employee_id = ? AND v.status = 'done' GROUP BY s.product_id`,
    ).bind(co, employeeId),
  ]);
  const map = new Map<string, { issued: number; given: number }>();
  for (const r of issued.results as { productId: string; qty: number }[]) map.set(r.productId, { issued: r.qty, given: 0 });
  for (const r of given.results as { productId: string; qty: number }[]) {
    const x = map.get(r.productId) ?? { issued: 0, given: 0 };
    x.given = r.qty;
    map.set(r.productId, x);
  }
  return map;
}

/** Everyone above this employee in the org chart (for double visits). */
async function managersAbove(db: D1Database, co: string, employeeId: string) {
  const { results } = await db.prepare("SELECT id, full_name AS name, manager_id, dotted_manager_id, status FROM employees WHERE company_id = ?").bind(co)
    .all<{ id: string; name: string; manager_id: string | null; dotted_manager_id: string | null; status: string }>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const out: { id: string; name: string }[] = [];
  // A dotted-line manager can join visits too, listed first.
  const dotted = activeDotted(byId, employeeId);
  if (dotted) out.push({ id: dotted, name: byId.get(dotted)!.name });
  let cur = byId.get(employeeId)?.manager_id ?? null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const e = byId.get(cur);
    if (!e) break;
    if (e.status === "active" && e.id !== dotted) out.push({ id: e.id, name: e.name });
    cur = e.manager_id;
  }
  return out;
}

// ───────────────────────── Approvals: what a decision does ─────────────────────────

HANDLERS.doctor = (db, req, decision) => [
  db.prepare("UPDATE doctors SET status = ? WHERE company_id = ? AND id = ? AND status = 'pending'").bind(decision, req.company_id, req.entity_id),
];
HANDLERS.visit_plan = (db, req, decision) =>
  decision === "approved"
    ? [
        db.prepare("UPDATE plan_weeks SET status = 'approved', approved_at = ?, return_note = NULL WHERE company_id = ? AND id = ? AND status = 'pending'")
          .bind(new Date().toISOString(), req.company_id, req.entity_id),
        // A visit put off from an approved week keeps its first date.
        db.prepare(
          `UPDATE plan_items SET planned_date = COALESCE(planned_date, date) WHERE company_id = ?1 AND id IN (
             SELECT i.id FROM plan_weeks w JOIN visit_plans p ON p.company_id = w.company_id AND p.employee_id = w.employee_id
               JOIN plan_items i ON i.plan_id = p.id AND i.date BETWEEN w.week AND date(w.week, '+6 days') WHERE w.company_id = ?1 AND w.id = ?2)`,
        ).bind(req.company_id, req.entity_id),
      ]
    : [
        // Sent back: the rep edits it and submits again. The manager's note was saved on the request just before.
        db.prepare("UPDATE plan_weeks SET status = 'draft', return_note = (SELECT note FROM approval_requests WHERE id = ?) WHERE company_id = ? AND id = ? AND status = 'pending'")
          .bind(req.id, req.company_id, req.entity_id),
      ];

// ───────────────────────── Settings ─────────────────────────

/** The position that approves new doctors (null = direct manager). Until set, the "مدير منطقة" position. */
async function doctorApproverPosition(db: D1Database, co: string, s: { doctorApprover?: string | null }) {
  if (s.doctorApprover !== undefined) return s.doctorApprover;
  const p = await db.prepare("SELECT id FROM positions WHERE company_id = ? AND name = 'مدير منطقة' AND active = 1 LIMIT 1").bind(co).first<{ id: string }>();
  return p?.id ?? null;
}

/**
 * Who approves a doctor added by this employee: walking up the org chart, the
 * first active manager at the chosen position's rank or above in its department.
 * Nobody that senior above them → the owner (null). No position chosen → the
 * direct manager (undefined lets openApproval pick).
 */
async function doctorApproverFor(db: D1Database, co: string, s: { doctorApprover?: string | null }, employeeId: string) {
  // A rep with a dotted-line manager asks them first (their managers above can still decide).
  const dl = await db.prepare("SELECT d.id FROM employees e JOIN employees d ON d.id = e.dotted_manager_id WHERE e.company_id = ? AND e.id = ? AND d.status = 'active'")
    .bind(co, employeeId).first<{ id: string }>();
  if (dl) return dl.id;
  const posId = await doctorApproverPosition(db, co, s);
  if (!posId) return undefined;
  const pos = await db.prepare("SELECT department_id, rank FROM positions WHERE company_id = ? AND id = ?").bind(co, posId).first<{ department_id: string; rank: number }>();
  if (!pos) return undefined;
  const { results } = await db
    .prepare("SELECT e.id, e.manager_id, e.status, p.department_id, p.rank FROM employees e LEFT JOIN positions p ON p.id = e.position_id WHERE e.company_id = ?")
    .bind(co)
    .all<{ id: string; manager_id: string | null; status: string; department_id: string | null; rank: number | null }>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const seen = new Set<string>();
  let cur = byId.get(employeeId)?.manager_id ?? null;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const e = byId.get(cur);
    if (!e) break;
    if (e.status === "active" && e.department_id === pos.department_id && (e.rank ?? 0) >= pos.rank) return e.id;
    cur = e.manager_id;
  }
  return null;
}

crm.get("/crm/settings", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await crmSettings(db, co);
  return c.json({ ...s, doctorApprover: await doctorApproverPosition(db, co, s) });
});

crm.put("/crm/settings", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { value, errors } = cleanCrmSettings(await readJson(c));
  if (!value) return invalid(c, errors);
  if (value.doctorApprover && !(await db.prepare("SELECT 1 FROM positions WHERE company_id = ? AND id = ?").bind(co, value.doctorApprover).first())) {
    return invalid(c, { doctorApprover: "not_found" });
  }
  await db.batch([
    db.prepare(
      `INSERT INTO crm_settings (company_id, data, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (company_id) DO UPDATE SET data = ?2, updated_by = ?3, updated_at = ?4`,
    ).bind(co, JSON.stringify(value), c.get("user").id, new Date().toISOString()),
    audit(c, "crm_settings", co, "update", value),
  ]);
  return c.json(value);
});

// ───────────────────────── Doctors ─────────────────────────

const DOCTOR = {
  name: { col: "name", check: v.text(120) },
  specialty: { col: "specialty", check: v.text(60) },
  place: { col: "place", check: v.optText(120) },
  address: { col: "address", check: v.optText(200) },
  place2: { col: "place2", check: v.optText(120) },
  address2: { col: "address2", check: v.optText(200) },
  brickId: { col: "brick_id", check: v.text(60) },
  phone: { col: "phone", check: v.optText(20) },
  potential: { col: "potential", check: v.oneOf(...POTENTIALS) },
  loyalty: { col: "loyalty", check: v.oneOf(...LOYALTIES) },
  bestTime: { col: "best_time", check: v.optText(100) },
  note: { col: "note", check: v.optText(300) },
};

/** The line the approver reads. */
async function doctorSummary(db: D1Database, d: Record<string, unknown>) {
  const brick = await db.prepare("SELECT code FROM bricks WHERE id = ?").bind(d.brick_id).first<{ code: string }>();
  return `طبيب جديد · ${d.name} · ${d.specialty} · ${d.potential}/${LOY_AR[d.loyalty as string]} · ${brick?.code ?? ""}`;
}

/** Doctors I can see (by area), with their class, current rep and this month's visits. */
crm.get("/crm/doctors", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await crmSettings(db, co);
  const scope = customerScope(c, "d");
  const status = c.req.query("status");
  const t = today();
  const month = monthOf(t);
  const { results } = await db
    .prepare(
      `SELECT d.id, d.name, d.specialty, d.place, d.address, d.place2, d.address2, d.brick_id AS brickId, b.code AS brick, d.phone,
              d.potential, d.loyalty, d.best_time AS bestTime, d.note, d.status, d.created_at AS createdAt,
              (d.lat IS NOT NULL) AS located, ae.full_name AS addedBy,
              (SELECT e.full_name FROM rep_brick_assignments a JOIN reps r ON r.id = a.rep_id JOIN employees e ON e.id = r.employee_id
                WHERE a.brick_id = d.brick_id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2) LIMIT 1) AS rep,
              (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.doctor_id = d.id AND v.status = 'done' AND v.date >= ?3) AS visitsThisMonth,
              (SELECT MAX(v.date) FROM visits v WHERE v.company_id = ?1 AND v.doctor_id = d.id AND v.status = 'done') AS lastVisit
         FROM doctors d JOIN bricks b ON b.id = d.brick_id LEFT JOIN employees ae ON ae.id = d.added_by_employee_id
        WHERE d.company_id = ?1 AND ${scope.sql} ${status ? "AND d.status = ?4" : "AND ?4 = ?4"}
        ORDER BY d.status = 'pending' DESC, d.potential, d.name LIMIT 3000`,
    )
    .bind(co, t, `${month}-01`, status ?? "")
    .all<{ potential: string; loyalty: string }>();
  return c.json(results.map((d) => ({ ...d, required: required(s, d.potential, d.loyalty) })));
});

/** Bricks I may add doctors in. */
crm.get("/crm/bricks", async (c) => {
  const scope = customerScope(c, "b");
  const { results } = await c.env.DB
    .prepare(`SELECT b.id, b.code, t.name AS territory FROM bricks b JOIN territories t ON t.id = b.territory_id WHERE b.company_id = ? AND ${scope.sql.replace("b.brick_id", "b.id")} ORDER BY b.code`)
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

crm.post("/crm/doctors", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const s = await crmSettings(db, co);
  const { values, errors } = readFields(body, DOCTOR, "create");
  if (!errors.specialty && s.specialties.length && !s.specialties.includes(values.specialty as string)) errors.specialty = "invalid_choice";
  if (!errors.brickId) {
    const b = await db.prepare("SELECT id FROM bricks WHERE company_id = ? AND id = ?").bind(co, values.brick_id).first();
    if (!b || !seesBrick(c, values.brick_id as string)) errors.brickId = "invalid_choice";
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  // Same phone, or same name in the same area = probably already on the list.
  const dup = await db
    .prepare("SELECT id FROM doctors WHERE company_id = ? AND status <> 'rejected' AND ((phone IS NOT NULL AND phone = ?) OR (name = ? AND brick_id = ?)) LIMIT 1")
    .bind(co, values.phone, values.name, values.brick_id)
    .first();
  if (dup) return invalid(c, { name: "duplicate_doctor" });

  const me = await myEmployee(c);
  const isOwner = c.get("role") === "owner";
  if (!me && !isOwner) return invalid(c, { _: "no_employee" });
  const id = crypto.randomUUID();
  const row = { id, company_id: co, ...values, status: isOwner ? "approved" : "pending", added_by_employee_id: me?.id ?? null, created_by: c.get("user").id };
  const stmts = [
    db.prepare(`INSERT INTO doctors (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    db.prepare("INSERT INTO doctor_class_log (id, company_id, doctor_id, date, potential, loyalty, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), co, id, today(), values.potential, values.loyalty, c.get("user").id),
    audit(c, "doctors", id, "create", row),
  ];
  if (!isOwner) {
    const summary = await doctorSummary(db, values);
    const approver = await doctorApproverFor(db, co, s, me!.id);
    const ap = await openApproval(db, { companyId: co, kind: "doctor", entityId: id, summary, requesterEmployeeId: me!.id, requestedBy: c.get("user").id, approverEmployeeId: approver });
    stmts.push(ap.stmt);
  }
  await db.batch(stmts);
  return c.json({ id, status: row.status }, 201);
});

/**
 * Add many doctors from a CSV file (read in the browser into rows of text).
 * `confirm: false` only checks every row and returns the preview; `confirm: true`
 * adds the good rows and skips the rest. Owner rows are approved at once; a
 * sales manager's rows go for approval one by one, like a single doctor.
 */
const IMPORT_MAX = 2000;
const LOY_IN: Record<string, string> = { writer: "writer", trial: "trial", non: "non", "يكتب": "writer", "تجربة": "trial", "تجربه": "trial", "لا يكتب": "non", "لايكتب": "non" };
crm.post("/crm/doctors/import", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const role = c.get("role");
  if (role !== "owner" && role !== "sales_manager") return c.json({ error: "forbidden" }, 403);
  const body = await readJson(c);
  const rows = body?.rows;
  if (!Array.isArray(rows) || !rows.length) return invalid(c, { rows: "required" });
  if (rows.length > IMPORT_MAX) return invalid(c, { rows: "too_many" });
  const confirm = body?.confirm === true;
  const isOwner = role === "owner";
  const me = await myEmployee(c);
  if (!me && !isOwner) return invalid(c, { _: "no_employee" });
  // Each of a manager's rows opens its own approval request.
  if (!isOwner && rows.length > 300) return invalid(c, { rows: "too_many" });

  const s = await crmSettings(db, co);
  const specialtyOf = new Map(s.specialties.map((x) => [x.trim().toLowerCase(), x]));
  const { results: bricks } = await db.prepare("SELECT id, code FROM bricks WHERE company_id = ?").bind(co).all<{ id: string; code: string }>();
  const brickOf = new Map(bricks.filter((b) => seesBrick(c, b.id)).map((b) => [b.code.trim().toLowerCase(), b]));
  const { results: existing } = await db
    .prepare("SELECT name, brick_id, phone FROM doctors WHERE company_id = ? AND status <> 'rejected'")
    .bind(co)
    .all<{ name: string; brick_id: string; phone: string | null }>();
  const phones = new Set(existing.filter((d) => d.phone).map((d) => d.phone!));
  const names = new Set(existing.map((d) => `${d.name}|${d.brick_id}`));

  const txt = (x: unknown) => (typeof x === "string" ? x.trim() : x == null ? "" : String(x).trim());
  const out: { line: number; name: string; area: string; spec: string; status: "ok" | "error" | "duplicate"; errors: Record<string, string>; values?: Record<string, unknown> }[] = [];
  rows.forEach((raw, i) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const areaCode = txt(r.area);
    const brick = brickOf.get(areaCode.toLowerCase());
    const spec = txt(r.specialty);
    const input = {
      name: txt(r.name),
      specialty: s.specialties.length ? specialtyOf.get(spec.toLowerCase()) ?? spec : spec,
      brickId: brick?.id ?? "",
      potential: txt(r.potential).toUpperCase(),
      loyalty: LOY_IN[txt(r.loyalty).toLowerCase()] ?? txt(r.loyalty),
      phone: txt(r.phone).replace(/[\s-]/g, ""),
      place: txt(r.place), address: txt(r.address), place2: txt(r.place2), address2: txt(r.address2),
      bestTime: txt(r.bestTime), note: txt(r.note),
    };
    const { values, errors } = readFields(input, DOCTOR, "create");
    if (!areaCode) errors.brickId = "required";
    else if (!brick) errors.brickId = "unknown_area";
    if (!errors.specialty && s.specialties.length && !s.specialties.includes(values.specialty as string)) errors.specialty = "invalid_choice";
    const line = (typeof r.line === "number" ? r.line : i + 2);
    if (Object.keys(errors).length) return out.push({ line, name: input.name, area: areaCode, spec: input.specialty, status: "error", errors });
    const key = `${values.name}|${values.brick_id}`;
    if ((values.phone && phones.has(values.phone as string)) || names.has(key)) return out.push({ line, name: input.name, area: areaCode, spec: input.specialty, status: "duplicate", errors: {} });
    if (values.phone) phones.add(values.phone as string);
    names.add(key);
    out.push({ line, name: input.name, area: areaCode, spec: input.specialty, status: "ok", errors: {}, values });
  });

  const good = out.filter((r) => r.status === "ok");
  const summary = { total: out.length, ok: good.length, errors: out.filter((r) => r.status === "error").length, duplicates: out.filter((r) => r.status === "duplicate").length };
  if (!confirm) return c.json({ ...summary, rows: out.map(({ values, spec, ...r }) => ({ ...r, specialty: (values?.specialty as string) ?? (spec || null), potential: values?.potential ?? null, loyalty: values?.loyalty ?? null, phone: values?.phone ?? null })) });
  if (!good.length) return invalid(c, { rows: "nothing_to_add" });

  const day = today();
  const uid = c.get("user").id;
  const codeOf = new Map(bricks.map((b) => [b.id, b.code]));
  const approver = isOwner ? undefined : await doctorApproverFor(db, co, s, me!.id);
  const stmts: D1PreparedStatement[] = [
    audit(c, "doctors", co, "create", { import: true, added: good.length, skipped: out.length - good.length, status: isOwner ? "approved" : "pending" }),
  ];
  for (const g of good) {
    const values = g.values!;
    const id = crypto.randomUUID();
    const row = { id, company_id: co, ...values, status: isOwner ? "approved" : "pending", added_by_employee_id: me?.id ?? null, created_by: uid };
    stmts.push(
      db.prepare(`INSERT INTO doctors (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
      db.prepare("INSERT INTO doctor_class_log (id, company_id, doctor_id, date, potential, loyalty, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), co, id, day, values.potential, values.loyalty, uid),
    );
    if (!isOwner) {
      const text = `طبيب جديد · ${values.name} · ${values.specialty} · ${values.potential}/${LOY_AR[values.loyalty as string]} · ${codeOf.get(values.brick_id as string) ?? ""}`;
      const ap = await openApproval(db, { companyId: co, kind: "doctor", entityId: id, summary: text, requesterEmployeeId: me!.id, requestedBy: uid, approverEmployeeId: approver });
      stmts.push(ap.stmt);
    }
  }
  for (let i = 0; i < stmts.length; i += 300) await db.batch(stmts.slice(i, i + 300));
  return c.json({ ...summary, added: good.length, status: isOwner ? "approved" : "pending" });
});

crm.patch("/crm/doctors/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const d = await db.prepare("SELECT * FROM doctors WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<Record<string, any>>();
  if (!d || !seesBrick(c, d.brick_id)) return c.json({ error: "not_found" }, 404);
  const body = await readJson(c);
  const s = await crmSettings(db, co);
  const { values, errors } = readFields(body, DOCTOR, "update");
  if (values.specialty && s.specialties.length && !s.specialties.includes(values.specialty as string) && values.specialty !== d.specialty) errors.specialty = "invalid_choice";
  if (values.brick_id && values.brick_id !== d.brick_id) {
    const b = await db.prepare("SELECT id FROM bricks WHERE company_id = ? AND id = ?").bind(co, values.brick_id).first();
    if (!b || !seesBrick(c, values.brick_id as string)) errors.brickId = "invalid_choice";
  }
  // Only managers and the owner may reactivate or deactivate.
  if (body && "active" in body) {
    if (c.get("role") === "rep") errors.active = "forbidden";
    else if (d.status === "approved" && body.active === false) values.status = "inactive";
    else if (d.status === "inactive" && body.active === true) values.status = "approved";
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  if (!Object.keys(values).length) return c.json({ ok: true });
  const cols = Object.keys(values);
  const stmts = [
    db.prepare(`UPDATE doctors SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE company_id = ? AND id = ?`)
      .bind(...cols.map((k) => values[k] as string | number | null), co, d.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "doctors", entityId: d.id, action: "update", before: Object.fromEntries(cols.map((k) => [k, d[k]])), after: values }),
  ];
  // Still waiting for approval: the request shows the corrected details.
  if (d.status === "pending") {
    stmts.push(db.prepare("UPDATE approval_requests SET summary = ? WHERE company_id = ? AND kind = 'doctor' AND entity_id = ? AND status = 'pending'")
      .bind(await doctorSummary(db, { ...d, ...values }), co, d.id));
  }
  const p = (values.potential as string) ?? d.potential;
  const l = (values.loyalty as string) ?? d.loyalty;
  if (p !== d.potential || l !== d.loyalty) {
    stmts.push(db.prepare("INSERT INTO doctor_class_log (id, company_id, doctor_id, date, potential, loyalty, changed_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), co, d.id, today(), p, l, c.get("user").id));
  }
  await db.batch(stmts);
  return c.json({ ok: true });
});

/**
 * Sets or clears a clinic's spot (managers and the owner, never reps: theirs are the visits being checked).
 * Body: { reset: true } | { visitId } (a located visit of this doctor) | { lat, lng, accuracy } (where the manager stands).
 * A new spot re-measures this doctor's located visits so reports agree with it.
 */
const SPOT_MAX_ACCURACY_M = 100;
crm.post("/crm/doctors/:id/spot", async (c) => {
  if (c.get("role") === "rep") return c.json({ error: "forbidden" }, 403);
  const db = c.env.DB;
  const co = c.get("companyId");
  const d = await db.prepare("SELECT id, brick_id, lat, lng FROM doctors WHERE company_id = ? AND id = ?").bind(co, c.req.param("id"))
    .first<{ id: string; brick_id: string; lat: number | null; lng: number | null }>();
  if (!d || !seesBrick(c, d.brick_id)) return c.json({ error: "not_found" }, 404);
  const body = await readJson(c);

  if (body?.reset === true) {
    await db.batch([
      db.prepare("UPDATE doctors SET lat = NULL, lng = NULL WHERE company_id = ? AND id = ?").bind(co, d.id),
      audit(c, "doctors", d.id, "update", { spot: "reset", before: { lat: d.lat, lng: d.lng } }),
    ]);
    return c.json({ ok: true, lat: null, lng: null });
  }

  let lat: number, lng: number, source: string;
  if (typeof body?.visitId === "string") {
    const v = await db.prepare("SELECT lat, lng FROM visits WHERE company_id = ? AND id = ? AND doctor_id = ? AND status = 'done' AND lat IS NOT NULL AND lng IS NOT NULL")
      .bind(co, body.visitId, d.id).first<{ lat: number; lng: number }>();
    if (!v) return invalid(c, { visitId: "invalid_choice" });
    ({ lat, lng } = v);
    source = "visit";
  } else if (typeof body?.lat === "number" && typeof body?.lng === "number" && Math.abs(body.lat) <= 90 && Math.abs(body.lng) <= 180) {
    if (typeof body?.accuracy !== "number" || body.accuracy > SPOT_MAX_ACCURACY_M) return invalid(c, { accuracy: "too_rough" });
    ({ lat, lng } = body as { lat: number; lng: number });
    source = "here";
  } else return invalid(c, { spot: "required" });

  const s = await crmSettings(db, co);
  const { results } = await db.prepare("SELECT id, lat, lng FROM visits WHERE company_id = ? AND doctor_id = ? AND lat IS NOT NULL AND lng IS NOT NULL")
    .bind(co, d.id).all<{ id: string; lat: number; lng: number }>();
  const remeasure = results.map((v) => {
    const m = distanceM(v.lat, v.lng, lat, lng);
    return db.prepare("UPDATE visits SET distance_m = ?, loc_status = ? WHERE id = ?").bind(m, m <= s.radiusM ? "ok" : "far", v.id);
  });
  await db.batch([
    db.prepare("UPDATE doctors SET lat = ?, lng = ? WHERE company_id = ? AND id = ?").bind(lat, lng, co, d.id),
    audit(c, "doctors", d.id, "update", { spot: source, lat, lng, before: { lat: d.lat, lng: d.lng }, remeasured: results.length }),
    ...remeasure,
  ]);
  return c.json({ ok: true, lat, lng, remeasured: results.length });
});

crm.get("/crm/doctors/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const d = await db.prepare("SELECT d.*, b.code AS brick FROM doctors d JOIN bricks b ON b.id = d.brick_id WHERE d.company_id = ? AND d.id = ?")
    .bind(co, c.req.param("id")).first<Record<string, any>>();
  if (!d || !seesBrick(c, d.brick_id)) return c.json({ error: "not_found" }, 404);
  const [visits, log] = await db.batch([
    db.prepare(
      `SELECT v.id, v.date, e.full_name AS employee, v.loc_status AS locStatus, v.distance_m AS distanceM, v.feedback, v.outcome, v.next_step AS nextStep, v.plan_item_id IS NULL AS unplanned,
              v.lat IS NOT NULL AND v.lng IS NOT NULL AS located, de.full_name AS doubleWith, v.double_status AS doubleStatus,
              (SELECT GROUP_CONCAT(p.name, ' · ') FROM visit_products vp JOIN products p ON p.id = vp.product_id WHERE vp.visit_id = v.id) AS products,
              (SELECT GROUP_CONCAT(p.name || ' ×' || vs.qty, ' · ') FROM visit_samples vs JOIN products p ON p.id = vs.product_id WHERE vs.visit_id = v.id) AS samples
         FROM visits v JOIN employees e ON e.id = v.employee_id LEFT JOIN employees de ON de.id = v.double_employee_id
        WHERE v.company_id = ? AND v.doctor_id = ? AND v.status = 'done' ORDER BY v.date DESC LIMIT 100`,
    ).bind(co, d.id),
    db.prepare("SELECT date, potential, loyalty FROM doctor_class_log WHERE company_id = ? AND doctor_id = ? ORDER BY date DESC, rowid DESC").bind(co, d.id),
  ]);
  return c.json({ doctor: d, visits: visits.results, classLog: log.results });
});

// ───────────────────────── Weekly plan (Saturday to Friday) ─────────────────────────

/** Whose plan: the given employee if I can see them, else mine. */
async function planOwner(c: C, employeeId?: string | null) {
  if (employeeId) {
    if (!seesEmployee(c, employeeId)) return null;
    return c.env.DB.prepare("SELECT id, full_name AS name, code FROM employees WHERE company_id = ? AND id = ?").bind(c.get("companyId"), employeeId)
      .first<{ id: string; name: string; code: string }>();
  }
  return myEmployee(c);
}

type PlanStatus = "draft" | "pending" | "approved";
type WeekRow = { id: string; status: PlanStatus };
const isDate = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

/** The weeks a rep may still plan: this one and the next four. */
const WEEKS_AHEAD = 4;
const lastOpenWeek = () => addDays(weekStart(today()), 7 * WEEKS_AHEAD);
const weekOpen = (week: string) => week >= weekStart(today()) && week <= lastOpenWeek();

const weekRow = (db: D1Database, co: string, employeeId: string, week: string) =>
  db.prepare("SELECT id, status, return_note AS returnNote, submitted_at AS submittedAt, approved_at AS approvedAt FROM plan_weeks WHERE company_id = ? AND employee_id = ? AND week = ?")
    .bind(co, employeeId, week).first<WeekRow>();
async function ensureWeek(db: D1Database, co: string, employeeId: string, week: string) {
  await db.prepare("INSERT OR IGNORE INTO plan_weeks (id, company_id, employee_id, week) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), co, employeeId, week).run();
  return (await weekRow(db, co, employeeId, week))!;
}
/** The month's row that a day's visits hang on. */
async function monthPlan(db: D1Database, co: string, employeeId: string, month: string) {
  await db.prepare("INSERT OR IGNORE INTO visit_plans (id, company_id, employee_id, month) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), co, employeeId, month).run();
  return (await db.prepare("SELECT id FROM visit_plans WHERE company_id = ? AND employee_id = ? AND month = ?").bind(co, employeeId, month).first<{ id: string }>())!.id;
}

/**
 * Per doctor in a month: visits already made, and planned ones still ahead.
 * `redo` leaves out the removable visits of a week that is about to be rebuilt.
 */
async function monthCover(db: D1Database, co: string, employeeId: string, month: string, redo = "") {
  const first = `${month}-01`;
  const { results } = await db.prepare(
    `SELECT doctorId, SUM(done) AS done, SUM(ahead) AS ahead FROM (
       SELECT doctor_id AS doctorId, 1 AS done, 0 AS ahead FROM visits
        WHERE company_id = ?1 AND employee_id = ?2 AND status = 'done' AND doctor_id IS NOT NULL AND date BETWEEN ?3 AND ?4
       UNION ALL
       SELECT i.doctor_id, 0, 1 FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
        WHERE i.company_id = ?1 AND p.employee_id = ?2 AND i.doctor_id IS NOT NULL AND i.date BETWEEN MAX(?3, ?5) AND ?4
          AND NOT (?6 <> '' AND i.planned_date IS NULL AND i.date BETWEEN ?6 AND ?7)
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done'))
      GROUP BY doctorId`,
  ).bind(co, employeeId, first, lastDay(month), today(), redo, redo ? addDays(redo, 6) : "").all<{ doctorId: string; done: number; ahead: number }>();
  return new Map(results.map((r) => [r.doctorId, r]));
}

async function planView(c: C, emp: { id: string; name: string; code: string }, week: string) {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await crmSettings(db, co);
  const t = today();
  const cur = weekStart(t);
  const end = addDays(week, 6);
  const next = addDays(week, 7);
  const month = monthOf(addDays(week, 3)); // the month most of the week falls in
  const field = await fieldOf(db, co, emp.id, t > week ? t : week);
  // Seven weeks around now; the oldest one shown opens an older one.
  const from = addDays(week, -7) < addDays(cur, -14) ? addDays(week, -7) : addDays(cur, -14);
  const to = addDays(from, 48);
  const plan = await weekRow(db, co, emp.id, week);
  const [items, doctors, counts, statuses] = await db.batch([
    db.prepare(
      `SELECT i.id, i.date, i.planned_date AS plannedDate, i.doctor_id AS doctorId, i.customer_id AS customerId,
              COALESCE(d.name, cu.name) AS name, d.specialty, d.potential, d.loyalty, COALESCE(db.code, cb.code) AS brick,
              (SELECT v.date FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done' LIMIT 1) AS visitedOn
         FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id LEFT JOIN doctors d ON d.id = i.doctor_id LEFT JOIN customers cu ON cu.id = i.customer_id
         LEFT JOIN bricks db ON db.id = d.brick_id LEFT JOIN bricks cb ON cb.id = cu.brick_id
        WHERE i.company_id = ?1 AND p.employee_id = ?2 AND i.date BETWEEN ?3 AND ?4 ORDER BY i.date, name`,
    ).bind(co, emp.id, week, end),
    db.prepare(
      `SELECT d.id, d.name, d.specialty, d.potential, d.loyalty, b.code AS brick FROM doctors d JOIN bricks b ON b.id = d.brick_id
        WHERE d.company_id = ? AND d.status = 'approved' AND d.brick_id IN (${inList(field.bricks)}) ORDER BY d.potential, d.name`,
    ).bind(co),
    db.prepare(
      `SELECT ${weekSql("i.date")} AS week, COUNT(*) AS n FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
        WHERE i.company_id = ? AND p.employee_id = ? AND i.date BETWEEN ? AND ? GROUP BY 1`,
    ).bind(co, emp.id, from, to),
    db.prepare("SELECT week, status FROM plan_weeks WHERE company_id = ? AND employee_id = ? AND week BETWEEN ? AND ?").bind(co, emp.id, from, to),
  ]);
  const cover = await monthCover(db, co, emp.id, month);
  const inWeek = new Map<string, number>();
  for (const i of items.results as { doctorId: string | null }[]) if (i.doctorId) inWeek.set(i.doctorId, (inWeek.get(i.doctorId) ?? 0) + 1);
  const count = new Map((counts.results as { week: string; n: number }[]).map((r) => [r.week, r.n]));
  const status = new Map((statuses.results as { week: string; status: PlanStatus }[]).map((r) => [r.week, r.status]));
  const nextStatus = (await weekRow(db, co, emp.id, next))?.status ?? null;
  const me = await myEmployee(c);
  const isMine = me?.id === emp.id;
  return {
    employee: emp,
    week,
    weekEnd: end,
    month,
    today: t,
    plan,
    items: items.results,
    doctors: (doctors.results as { id: string; potential: string; loyalty: string }[]).map((d) => ({
      ...d, required: required(s, d.potential, d.loyalty), visited: cover.get(d.id)?.done ?? 0, ahead: cover.get(d.id)?.ahead ?? 0, planned: inWeek.get(d.id) ?? 0,
    })),
    workingDays: workingDays(week, end, await settingsOn(db, co, week)),
    // Where a visit may be put off to.
    nextWeek: weekOpen(next) && nextStatus !== "pending" ? { status: nextStatus, days: workingDays(next, addDays(next, 6), await settingsOn(db, co, next)) } : null,
    weeks: Array.from({ length: 7 }, (_, k) => addDays(from, 7 * k)).map((w) => ({ week: w, end: addDays(w, 6), planned: count.get(w) ?? 0, status: status.get(w) ?? null })),
    isMine,
    open: weekOpen(week),
    canReturn: !isMine && plan?.status === "approved" && end >= t && ["owner", "sales_manager"].includes(c.get("role")),
    hasArea: field.bricks.length > 0,
  };
}

/** The week to show when none is asked for: from Thursday, my next week if it is not sent yet. */
async function planWeekNow(c: C, employeeId: string, mine: boolean) {
  const t = today();
  const cur = weekStart(t);
  const next = addDays(cur, 7);
  if (!mine || t < addDays(cur, 5)) return cur;
  const row = await weekRow(c.env.DB, c.get("companyId"), employeeId, next);
  return !row || row.status === "draft" ? next : cur;
}

crm.get("/crm/plan", async (c) => {
  const asked = c.req.query("week");
  if (asked && !isDate(asked)) return invalid(c, { week: "invalid" });
  const emp = await planOwner(c, c.req.query("employeeId"));
  if (!emp) return c.json({ employee: null });
  const week = asked ? weekStart(asked) : await planWeekNow(c, emp.id, !c.req.query("employeeId"));
  return c.json(await planView(c, emp, week > lastOpenWeek() ? lastOpenWeek() : week));
});

/** The plan behind an approval request (the manager opens it from the inbox). Requests from before weekly plans open their first week. */
crm.get("/crm/plans/:id", async (c) => {
  const p = await c.env.DB.prepare(
    `SELECT employee_id, week AS day FROM plan_weeks WHERE company_id = ?1 AND id = ?2
     UNION ALL
     SELECT p.employee_id, COALESCE((SELECT MIN(i.date) FROM plan_items i WHERE i.plan_id = p.id), p.month || '-01') FROM visit_plans p WHERE p.company_id = ?1 AND p.id = ?2 LIMIT 1`,
  ).bind(c.get("companyId"), c.req.param("id")).first<{ employee_id: string; day: string }>();
  const emp = p && (await planOwner(c, p.employee_id));
  if (!p || !emp) return c.json({ error: "not_found" }, 404);
  return c.json(await planView(c, emp, weekStart(p.day)));
});

const locked = (c: C) => c.json({ error: "conflict", detail: "plan_locked" }, 409);

/** My own draft week, made if needed, or the answer that says why it can't change. */
async function myDraftWeek(c: C, week: string) {
  const me = await myEmployee(c);
  if (!me) return { error: invalid(c, { _: "no_employee" }) };
  if (!weekOpen(week)) return { error: invalid(c, { date: "plan_not_open" }) };
  const row = await ensureWeek(c.env.DB, c.get("companyId"), me.id, week);
  if (row.status !== "draft") return { error: locked(c) };
  return { me, row };
}

/** Fills my draft week from the matrix: what each doctor still needs this month, spread over the days left in it. */
crm.post("/crm/plan/generate", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  if (!isDate(body?.week)) return invalid(c, { week: "invalid" });
  const week = weekStart(body.week);
  const end = addDays(week, 6);
  const r = await myDraftWeek(c, week);
  if (r.error) return r.error;
  const s = await crmSettings(db, co);
  const t = today();
  const field = await fieldOf(db, co, r.me.id, t > week ? t : week);
  if (!field.bricks.length) return invalid(c, { _: "no_area" });
  const { results: docs } = await db
    .prepare(`SELECT id, potential, loyalty FROM doctors WHERE company_id = ? AND status = 'approved' AND brick_id IN (${inList(field.bricks)})`)
    .bind(co).all<{ id: string; potential: string; loyalty: string }>();
  // Visits that stay whatever happens (made, or carried over from an approved week).
  const kept = await db.prepare(
    `SELECT i.doctor_id AS doctorId, i.date FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
      WHERE i.company_id = ?1 AND p.employee_id = ?2 AND i.date BETWEEN ?3 AND ?4
        AND (i.planned_date IS NOT NULL OR EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done'))`,
  ).bind(co, r.me.id, week, end).all<{ doctorId: string | null; date: string }>();
  const taken = new Set(kept.results.map((k) => `${k.doctorId}|${k.date}`));
  const from = t > week ? t : week;
  const chosen: { doctorId: string; date: string; planId: string }[] = [];
  // A doctor gets a week's share at most, so a late month is not piled into its last week.
  const share = new Map(docs.map((d) => [d.id, Math.ceil(required(s, d.potential, d.loyalty) / 4)]));
  for (const month of [...new Set([monthOf(week), monthOf(end)])]) {
    const first = `${month}-01`;
    const days = workingDays(from > first ? from : first, lastDay(month), await settingsOn(db, co, first));
    const cover = await monthCover(db, co, r.me.id, month, week);
    const weeksLeft = new Set(days.map(weekStart)).size;
    const left = docs.map((d) => ({ id: d.id, potential: d.potential, visits: Math.min(share.get(d.id)! * weeksLeft, Math.max(0, required(s, d.potential, d.loyalty) - (cover.get(d.id)?.done ?? 0) - (cover.get(d.id)?.ahead ?? 0))) }));
    const picks = spreadPlan(days, left).filter((x) => x.date >= week && x.date <= end && !taken.has(`${x.doctorId}|${x.date}`)).filter((x) => {
      const n = share.get(x.doctorId)!;
      share.set(x.doctorId, n - 1);
      return n > 0;
    });
    if (!picks.length) continue;
    const planId = await monthPlan(db, co, r.me.id, month);
    chosen.push(...picks.map((x) => ({ ...x, planId })));
  }
  const stmts = [
    db.prepare(
      `DELETE FROM plan_items WHERE company_id = ?1 AND plan_id IN (SELECT id FROM visit_plans WHERE company_id = ?1 AND employee_id = ?2) AND date BETWEEN ?3 AND ?4 AND planned_date IS NULL
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = plan_items.id AND v.status = 'done')`,
    ).bind(co, r.me.id, week, end),
    ...chosen.map((i) => db.prepare("INSERT INTO plan_items (id, company_id, plan_id, date, doctor_id) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), co, i.planId, i.date, i.doctorId)),
  ];
  for (let k = 0; k < stmts.length; k += 200) await db.batch(stmts.slice(k, k + 200));
  return c.json({ id: r.row.id, items: chosen.length });
});

crm.post("/crm/plan/items", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const date = v.date()(body?.date);
  if (!date.ok) return invalid(c, { date: date.error });
  const d = val(date) as string;
  const r = await myDraftWeek(c, weekStart(d));
  if (r.error) return r.error;
  const field = await fieldOf(db, co, r.me.id, today());
  const doctorId = typeof body?.doctorId === "string" ? body.doctorId : null;
  const customerId = typeof body?.customerId === "string" ? body.customerId : null;
  if (!!doctorId === !!customerId) return invalid(c, { doctorId: "required" });
  const ok = doctorId
    ? await db.prepare(`SELECT 1 FROM doctors WHERE company_id = ? AND id = ? AND status = 'approved' AND brick_id IN (${inList(field.bricks)})`).bind(co, doctorId).first()
    : await db.prepare(`SELECT 1 FROM customers WHERE company_id = ? AND id = ? AND active = 1 AND brick_id IN (${inList(field.bricks)})`).bind(co, customerId).first();
  if (!ok) return invalid(c, { [doctorId ? "doctorId" : "customerId"]: "invalid_choice" });
  const planId = await monthPlan(db, co, r.me.id, monthOf(d));
  if (await sameDay(db, planId, d, doctorId, customerId, "")) return invalid(c, { date: "already_planned" });
  const id = crypto.randomUUID();
  await db.prepare("INSERT INTO plan_items (id, company_id, plan_id, date, doctor_id, customer_id) VALUES (?, ?, ?, ?, ?, ?)").bind(id, co, planId, d, doctorId, customerId).run();
  return c.json({ id }, 201);
});

/** Is this doctor / pharmacy already on that day of the plan (other than item `except`)? */
const sameDay = (db: D1Database, planId: string, date: string, doctorId: string | null, customerId: string | null, except: string) =>
  db.prepare("SELECT 1 FROM plan_items WHERE plan_id = ? AND date = ? AND (doctor_id = ? OR customer_id = ?) AND id <> ?")
    .bind(planId, date, doctorId ?? "", customerId ?? "", except).first();

type MyItem = { id: string; date: string; planned_date: string | null; doctor_id: string | null; customer_id: string | null; visited: number | null; status: PlanStatus | null };
/** A visit of mine, with the state of its week. */
async function myItem(c: C, employeeId: string, id: string) {
  return c.env.DB.prepare(
    `SELECT i.id, i.date, i.planned_date, i.doctor_id, i.customer_id, w.status, (SELECT 1 FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done') AS visited
       FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
       LEFT JOIN plan_weeks w ON w.company_id = p.company_id AND w.employee_id = p.employee_id AND w.week = ${weekSql("i.date")}
      WHERE i.company_id = ? AND i.id = ? AND p.employee_id = ?`,
  ).bind(c.get("companyId"), id, employeeId).first<MyItem>();
}

/** Move a planned visit: inside its week (draft or approved; not while waiting), or put it off to a coming week. */
crm.patch("/crm/plan/items/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const it = me && (await myItem(c, me.id, c.req.param("id")));
  if (!me || !it) return c.json({ error: "not_found" }, 404);
  if (it.status === "pending" || it.visited) return locked(c);
  const date = v.date()((await readJson(c))?.date);
  if (!date.ok) return invalid(c, { date: "invalid_date" });
  const d = val(date) as string;
  const to = weekStart(d);
  if (!weekOpen(to)) return invalid(c, { date: "plan_not_open" });
  if (to !== weekStart(it.date)) {
    if (d < today()) return invalid(c, { date: "invalid_date" });
    const target = await ensureWeek(db, co, me.id, to);
    // A visit nobody approved can't slip into an approved week.
    if (target.status === "pending" || (target.status === "approved" && !it.planned_date)) return locked(c);
  }
  const planId = await monthPlan(db, co, me.id, monthOf(d));
  if (await sameDay(db, planId, d, it.doctor_id, it.customer_id, it.id)) return invalid(c, { date: "already_planned" });
  await db.prepare("UPDATE plan_items SET date = ?, plan_id = ? WHERE id = ?").bind(d, planId, it.id).run();
  return c.json({ ok: true });
});

crm.delete("/crm/plan/items/:id", async (c) => {
  const me = await myEmployee(c);
  const it = me && (await myItem(c, me.id, c.req.param("id")));
  if (!it) return c.json({ error: "not_found" }, 404);
  // planned_date: it was approved in another week and put off to this one.
  if ((it.status ?? "draft") !== "draft" || it.visited || it.planned_date) return locked(c);
  await c.env.DB.prepare("DELETE FROM plan_items WHERE id = ?").bind(it.id).run();
  return c.json({ ok: true });
});

type MyWeek = { id: string; week: string; status: PlanStatus; employee_id: string };
const weekById = (c: C) => c.env.DB.prepare("SELECT id, week, status, employee_id FROM plan_weeks WHERE company_id = ? AND id = ?").bind(c.get("companyId"), c.req.param("id")!).first<MyWeek>();

/** Takes a doctor out of my draft week: every visit to them in it that has not been made yet. */
crm.delete("/crm/plan/:id/doctors/:doctorId", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const w = await weekById(c);
  if (!w || !me || w.employee_id !== me.id) return c.json({ error: "not_found" }, 404);
  if (w.status !== "draft") return locked(c);
  const r = await db.prepare(
    `DELETE FROM plan_items WHERE company_id = ?1 AND plan_id IN (SELECT id FROM visit_plans WHERE company_id = ?1 AND employee_id = ?2) AND doctor_id = ?3 AND date BETWEEN ?4 AND ?5 AND planned_date IS NULL
       AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = plan_items.id AND v.status = 'done')`,
  ).bind(co, me.id, c.req.param("doctorId"), w.week, addDays(w.week, 6)).run();
  return c.json({ ok: true, removed: r.meta.changes });
});

const dm = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;

crm.post("/crm/plan/:id/submit", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const w = await weekById(c);
  if (!w || !me || w.employee_id !== me.id) return c.json({ error: "not_found" }, 404);
  if (w.status !== "draft") return locked(c);
  if (!weekOpen(w.week)) return invalid(c, { _: "plan_not_open" });
  const end = addDays(w.week, 6);
  const p = await db.prepare(
    `SELECT COUNT(*) AS items, COUNT(DISTINCT i.doctor_id) AS doctors, COUNT(i.customer_id) AS pharmacies
       FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE i.company_id = ? AND p.employee_id = ? AND i.date BETWEEN ? AND ?`,
  ).bind(co, me.id, w.week, end).first<{ items: number; doctors: number; pharmacies: number }>();
  if (!p?.items) return invalid(c, { _: "plan_empty" });
  const summary = `خطة أسبوع ${dm(w.week)} إلى ${dm(end)} · ${p.items} زيارة · ${p.doctors} طبيب${p.pharmacies ? ` · ${p.pharmacies} زيارة صيدلية` : ""}`;
  const ap = await openApproval(db, { companyId: co, kind: "visit_plan", entityId: w.id, summary, requesterEmployeeId: me.id, requestedBy: c.get("user").id });
  // Claimed first, so a double tap sends one request.
  const claimed = await db.prepare("UPDATE plan_weeks SET status = 'pending', submitted_at = ? WHERE id = ? AND status = 'draft'").bind(new Date().toISOString(), w.id).run();
  if (!claimed.meta.changes) return locked(c);
  try {
    await db.batch([ap.stmt, audit(c, "plan_weeks", w.id, "update", { sent: w.week, items: p.items })]);
  } catch (e) {
    await db.prepare("UPDATE plan_weeks SET status = 'draft' WHERE id = ?").bind(w.id).run();
    throw e;
  }
  return c.json({ ok: true });
});

/** The manager opens an approved week again so the rep can change it and send it once more. */
crm.post("/crm/plan/:id/return", requireRole("owner", "sales_manager"), async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const w = await weekById(c);
  if (!w || !seesEmployee(c, w.employee_id) || w.employee_id === me?.id) return c.json({ error: "not_found" }, 404);
  const end = addDays(w.week, 6);
  if (w.status !== "approved" || end < today()) return locked(c);
  const note = str((await readJson(c))?.note, 500);
  await db.batch([
    db.prepare("UPDATE plan_weeks SET status = 'draft', approved_at = NULL, return_note = ? WHERE id = ? AND status = 'approved'").bind(note, w.id),
    db.prepare(
      `UPDATE plan_items SET planned_date = NULL WHERE company_id = ?1 AND plan_id IN (SELECT id FROM visit_plans WHERE company_id = ?1 AND employee_id = ?2) AND date BETWEEN ?3 AND ?4
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = plan_items.id AND v.status = 'done')`,
    ).bind(co, w.employee_id, w.week, end),
    audit(c, "plan_weeks", w.id, "update", { returned: w.week, note }),
  ]);
  const to = (await loginsOfEmployees(db, co)).get(w.employee_id);
  if (to) c.executionCtx.waitUntil(notify(c.env, co, [{ userId: to, kind: "result", title: "خطة الأسبوع رجعت لك للتعديل", body: `أسبوع ${dm(w.week)} إلى ${dm(end)}`, link: `crm-plan/${w.id}` }]));
  return c.json({ ok: true });
});

// ───────────────────────── Daily log ─────────────────────────

const VISIT_COLS = `v.id, v.date, v.doctor_id AS doctorId, v.customer_id AS customerId, COALESCE(d.name, cu.name) AS name, d.specialty, d.potential, d.loyalty,
  v.plan_item_id IS NULL AS unplanned, v.loc_status AS locStatus, v.distance_m AS distanceM, v.late, v.feedback, v.outcome, v.next_step AS nextStep, v.status,
  de.full_name AS doubleWith, v.double_status AS doubleStatus, v.coach_rating AS coachRating, v.coach_note AS coachNote, e.full_name AS employee,
  (SELECT GROUP_CONCAT(p.name, ' · ') FROM visit_products vp JOIN products p ON p.id = vp.product_id WHERE vp.visit_id = v.id) AS products,
  (SELECT GROUP_CONCAT(p.name || ' ×' || vs.qty, ' · ') FROM visit_samples vs JOIN products p ON p.id = vs.product_id WHERE vs.visit_id = v.id) AS samples`;
const VISIT_FROM = `visits v JOIN employees e ON e.id = v.employee_id LEFT JOIN doctors d ON d.id = v.doctor_id LEFT JOIN customers cu ON cu.id = v.customer_id
  LEFT JOIN employees de ON de.id = v.double_employee_id`;

/** Past days a manager opened for this person that are still open. */
async function openedDays(db: D1Database, co: string, employeeId: string) {
  const { results } = await db.prepare("SELECT date FROM visit_unlocks WHERE company_id = ? AND employee_id = ? AND open_until >= ? ORDER BY date")
    .bind(co, employeeId, today()).all<{ date: string }>();
  return results.map((r) => r.date);
}
/** A visit date the rep may still use: within the late window, or opened by a manager. */
async function canLogOn(db: D1Database, co: string, employeeId: string, date: string, lateDays: number) {
  if (date >= addDays(today(), -lateDays)) return true;
  return (await openedDays(db, co, employeeId)).includes(date);
}

/** My day: what is planned, what I logged, and what the visit form needs. */
crm.get("/crm/day", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  if (!me) return c.json({ employee: null });
  const s = await crmSettings(db, co);
  const t = today();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("date") ?? "") ? c.req.query("date")! : t;
  const field = await fieldOf(db, co, me.id, t);
  const [planned, visits, doctors, pharmacies, products, past] = await db.batch([
    db.prepare(
      `SELECT i.id, i.doctor_id AS doctorId, i.customer_id AS customerId, COALESCE(d.name, cu.name) AS name, d.specialty, d.potential, d.loyalty,
              COALESCE(d.place, cu.address) AS place, d.best_time AS bestTime,
              (SELECT v.id FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done' LIMIT 1) AS visitId
         FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id LEFT JOIN doctors d ON d.id = i.doctor_id LEFT JOIN customers cu ON cu.id = i.customer_id
        WHERE i.company_id = ? AND p.employee_id = ? AND i.date = ? ORDER BY d.potential, name`,
    ).bind(co, me.id, date),
    db.prepare(`SELECT ${VISIT_COLS} FROM ${VISIT_FROM} WHERE v.company_id = ? AND v.employee_id = ? AND v.date = ? ORDER BY v.created_at DESC`).bind(co, me.id, date),
    db.prepare(`SELECT d.id, d.name, d.specialty, d.potential, d.loyalty, b.code AS brick FROM doctors d JOIN bricks b ON b.id = d.brick_id
                 WHERE d.company_id = ? AND d.status = 'approved' AND d.brick_id IN (${inList(field.bricks)}) ORDER BY d.name`).bind(co),
    db.prepare(`SELECT id, name FROM customers WHERE company_id = ? AND active = 1 AND brick_id IN (${inList(field.bricks)}) ORDER BY name`).bind(co),
    db.prepare("SELECT id, name FROM products WHERE company_id = ? AND active = 1 ORDER BY name").bind(co),
    // Before the call: each doctor's last three visits up to this day, by anyone. Sent with the day so it works without signal.
    db.prepare(
      `SELECT x.doctorId, x.date, x.employee, x.feedback, x.outcome, x.nextStep, x.monthVisits,
              (SELECT GROUP_CONCAT(p.name, ' · ') FROM visit_products vp JOIN products p ON p.id = vp.product_id WHERE vp.visit_id = x.id) AS products,
              (SELECT GROUP_CONCAT(p.name || ' ×' || vs.qty, ' · ') FROM visit_samples vs JOIN products p ON p.id = vs.product_id WHERE vs.visit_id = x.id) AS samples
         FROM (SELECT v.id, v.doctor_id AS doctorId, v.date, e.full_name AS employee, v.feedback, v.outcome, v.next_step AS nextStep,
                      SUM(v.employee_id = ?2 AND substr(v.date, 1, 7) = substr(?3, 1, 7)) OVER (PARTITION BY v.doctor_id) AS monthVisits,
                      ROW_NUMBER() OVER (PARTITION BY v.doctor_id ORDER BY v.date DESC, v.created_at DESC) AS k
                 FROM visits v JOIN employees e ON e.id = v.employee_id JOIN doctors d ON d.id = v.doctor_id
                WHERE v.company_id = ?1 AND v.status = 'done' AND v.date <= ?3 AND d.brick_id IN (${inList(field.bricks)})) x
        WHERE x.k <= 3 ORDER BY x.doctorId, x.k`,
    ).bind(co, me.id, date),
  ]);
  const bal = await sampleBalance(db, co, me.id);
  const names = new Map((products.results as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  return c.json({
    employee: me,
    date,
    today: t,
    earliest: addDays(t, -s.lateDays),
    opened: await openedDays(db, co, me.id),
    planned: planned.results,
    visits: visits.results,
    doctors: (doctors.results as { potential: string; loyalty: string }[]).map((d) => ({ ...d, required: required(s, d.potential, d.loyalty) })),
    past: past.results,
    pharmacies: pharmacies.results,
    products: products.results,
    samples: [...bal.entries()].map(([productId, x]) => ({ productId, name: names.get(productId) ?? "", ...x, left: x.issued - x.given })).filter((x) => x.issued || x.given),
    managers: await managersAbove(db, co, me.id),
    maxProducts: s.maxProducts,
  });
});

crm.post("/crm/visits", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  if (!me) return invalid(c, { _: "no_employee" });
  const body = await readJson(c);
  const s = await crmSettings(db, co);
  const t = today();
  const errors: Record<string, string> = {};
  const dateR = v.date()(body?.date ?? t);
  const date = dateR.ok ? (val(dateR) as string) : "";
  if (!dateR.ok) errors.date = dateR.error;
  else if (date > t) errors.date = "future_date";
  else if (!(await canLogOn(db, co, me?.id ?? "", date, s.lateDays))) errors.date = "too_late";
  const doctorId = typeof body?.doctorId === "string" && body.doctorId ? body.doctorId : null;
  const customerId = typeof body?.customerId === "string" && body.customerId ? body.customerId : null;
  if (!!doctorId === !!customerId) errors.doctorId = "required";
  const feedback = body?.feedback ? str(body.feedback, 500) : null;
  if (body?.feedback && !feedback) errors.feedback = "too_long";
  // Not demanded here: visits saved on a phone by an older version are still accepted. The form asks for them.
  const outcome = body?.outcome ? String(body.outcome) : null;
  if (outcome && !["will_write", "interested", "hesitant", "refused"].includes(outcome)) errors.outcome = "invalid_choice";
  const nextStep = body?.nextStep ? str(body.nextStep, 300) : null;
  if (body?.nextStep && !nextStep) errors.nextStep = "too_long";
  const productIds: string[] = Array.isArray(body?.products) ? [...new Set((body!.products as unknown[]).filter((x): x is string => typeof x === "string"))] : [];
  if (productIds.length > s.maxProducts) errors.products = "too_many";
  const samples: { productId: string; qty: number }[] = Array.isArray(body?.samples)
    ? (body!.samples as any[]).filter((x) => x && typeof x.productId === "string" && x.qty !== 0 && x.qty != null)
    : [];
  if (samples.some((x) => !Number.isInteger(x.qty) || x.qty < 1 || x.qty > 1000) || new Set(samples.map((x) => x.productId)).size !== samples.length) errors.samples = "invalid_number";
  if (Object.keys(errors).length) return invalid(c, errors);

  const field = await fieldOf(db, co, me.id, t);
  const target = doctorId
    ? await db.prepare(`SELECT id, lat, lng FROM doctors WHERE company_id = ? AND id = ? AND status = 'approved' AND brick_id IN (${inList(field.bricks)})`).bind(co, doctorId).first<{ id: string; lat: number | null; lng: number | null }>()
    : await db.prepare(`SELECT id FROM customers WHERE company_id = ? AND id = ? AND brick_id IN (${inList(field.bricks)})`).bind(co, customerId).first<{ id: string }>();
  if (!target) return invalid(c, { [doctorId ? "doctorId" : "customerId"]: "invalid_choice" });
  const twice = await db.prepare("SELECT 1 FROM visits WHERE company_id = ? AND employee_id = ? AND date = ? AND status = 'done' AND (doctor_id = ? OR customer_id = ?)")
    .bind(co, me.id, date, doctorId ?? "", customerId ?? "").first();
  if (twice) return invalid(c, { doctorId: "already_visited" });

  if (productIds.length) {
    const { results } = await db.prepare(`SELECT id FROM products WHERE company_id = ? AND active = 1 AND id IN (${productIds.map(() => "?").join(",")})`).bind(co, ...productIds).all();
    if (results.length !== productIds.length) return invalid(c, { products: "invalid_choice" });
  }
  if (samples.length) {
    const bal = await sampleBalance(db, co, me.id);
    for (const x of samples) {
      const b = bal.get(x.productId);
      if (!b || b.issued - b.given < x.qty) return invalid(c, { samples: "not_enough_samples" });
    }
  }
  let doubleId: string | null = null;
  if (body?.doubleEmployeeId) {
    const ups = await managersAbove(db, co, me.id);
    if (!ups.some((u) => u.id === body.doubleEmployeeId)) return invalid(c, { doubleEmployeeId: "invalid_choice" });
    doubleId = body.doubleEmployeeId as string;
  }

  // Location: the first located visit sets the doctor's spot; later ones are measured from it.
  const lat = typeof body?.lat === "number" && Math.abs(body.lat) <= 90 ? body.lat : null;
  const lng = typeof body?.lng === "number" && Math.abs(body.lng) <= 180 ? body.lng : null;
  const accuracy = typeof body?.accuracy === "number" ? Math.round(body.accuracy) : null;
  let locStatus = "none";
  let distance: number | null = null;
  const stmts: D1PreparedStatement[] = [];
  if (lat != null && lng != null) {
    if (!doctorId) locStatus = "unchecked";
    else {
      const d = target as unknown as { lat: number | null; lng: number | null };
      if (d.lat == null || d.lng == null) {
        locStatus = "first";
        stmts.push(db.prepare("UPDATE doctors SET lat = ?, lng = ? WHERE id = ? AND lat IS NULL").bind(lat, lng, doctorId));
      } else {
        distance = distanceM(lat, lng, d.lat, d.lng);
        locStatus = distance <= s.radiusM ? "ok" : "far";
      }
    }
  }

  // Count it against the plan: an open item for this doctor, same day first, else the nearest one this month.
  const item = await db.prepare(
    `SELECT i.id FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
      WHERE i.company_id = ?1 AND p.employee_id = ?2 AND p.month = ?3
        AND (i.doctor_id = ?4 OR i.customer_id = ?5)
        AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done')
      ORDER BY i.date = ?6 DESC, ABS(julianday(i.date) - julianday(?6)) LIMIT 1`,
  ).bind(co, me.id, monthOf(date), doctorId ?? "", customerId ?? "", date).first<{ id: string }>();
  const mgr = await db.prepare("SELECT manager_id FROM employees WHERE id = ?").bind(me.id).first<{ manager_id: string | null }>();

  const id = crypto.randomUUID();
  const row = {
    id, company_id: co, employee_id: me.id, manager_employee_id: mgr?.manager_id ?? null, date, doctor_id: doctorId, customer_id: customerId,
    plan_item_id: item?.id ?? null, lat, lng, accuracy_m: accuracy, distance_m: distance, loc_status: locStatus, late: date < t ? 1 : 0,
    feedback, outcome, next_step: nextStep, double_employee_id: doubleId, double_status: doubleId ? "pending" : null, created_by: c.get("user").id,
  };
  await db.batch([
    db.prepare(`INSERT INTO visits (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    ...stmts,
    ...productIds.map((p, i) => db.prepare("INSERT INTO visit_products (company_id, visit_id, product_id, position) VALUES (?, ?, ?, ?)").bind(co, id, p, i + 1)),
    ...samples.map((x) => db.prepare("INSERT INTO visit_samples (company_id, visit_id, product_id, qty) VALUES (?, ?, ?, ?)").bind(co, id, x.productId, x.qty)),
  ]);
  return c.json({ id, locStatus, distance, planned: !!item }, 201);
});

// ───────────────────────── Open date: a manager reopens a past day ─────────────────────────

const UNLOCK_DAYS = 2; // the rep has today plus this many days to use an opened day

/** Opened days of someone in my reach. */
crm.get("/crm/unlocks", async (c) => {
  const emp = c.req.query("employeeId") ?? "";
  if (!seesEmployee(c, emp)) return c.json([]);
  const { results } = await c.env.DB.prepare(
    `SELECT x.id, x.date, x.open_until AS openUntil, u.full_name AS openedBy, x.open_until >= ? AS active
       FROM visit_unlocks x LEFT JOIN users u ON u.id = x.opened_by WHERE x.company_id = ? AND x.employee_id = ? ORDER BY x.date DESC LIMIT 30`,
  ).bind(today(), c.get("companyId"), emp).all();
  return c.json(results);
});

/** Open a past day for a rep (their manager, the owner, or a dotted-line lead; never yourself). */
crm.post("/crm/unlocks", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const emp = typeof body?.employeeId === "string" ? body.employeeId : "";
  const date = typeof body?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : "";
  const me = await myEmployee(c);
  if (!emp || !seesEmployee(c, emp) || me?.id === emp || c.get("role") === "viewer") return c.json({ error: "forbidden" }, 403);
  const target = await db.prepare("SELECT id FROM employees WHERE company_id = ? AND id = ? AND status = 'active'").bind(co, emp).first();
  if (!target) return c.json({ error: "not_found" }, 404);
  const t = today();
  const s = await crmSettings(db, co);
  if (!date) return invalid(c, { date: "invalid" });
  if (date >= addDays(t, -s.lateDays)) return invalid(c, { date: "still_open" });
  if (date < addDays(t, -62)) return invalid(c, { date: "too_old" });
  const until = addDays(t, UNLOCK_DAYS);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare(
      `INSERT INTO visit_unlocks (id, company_id, employee_id, date, open_until, opened_by) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (company_id, employee_id, date) DO UPDATE SET open_until = excluded.open_until, opened_by = excluded.opened_by`,
    ).bind(id, co, emp, date, until, c.get("user").id),
    audit(c, "visit_unlocks", emp, "create", { date, until }),
  ]);
  return c.json({ ok: true, openUntil: until }, 201);
});

/** Close an opened day early. */
crm.delete("/crm/unlocks/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const x = await db.prepare("SELECT id, employee_id, date FROM visit_unlocks WHERE company_id = ? AND id = ?").bind(co, c.req.param("id"))
    .first<{ id: string; employee_id: string; date: string }>();
  const me = await myEmployee(c);
  if (!x || !seesEmployee(c, x.employee_id) || me?.id === x.employee_id || c.get("role") === "viewer") return c.json({ error: "not_found" }, 404);
  await db.batch([
    db.prepare("DELETE FROM visit_unlocks WHERE id = ?").bind(x.id),
    audit(c, "visit_unlocks", x.employee_id, "delete", { date: x.date }),
  ]);
  return c.json({ ok: true });
});

/** Undo a visit logged by mistake, while it can still be logged. */
crm.post("/crm/visits/:id/void", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const s = await crmSettings(db, co);
  const vr = await db.prepare("SELECT id, employee_id, date, status FROM visits WHERE company_id = ? AND id = ?").bind(co, c.req.param("id"))
    .first<{ id: string; employee_id: string; date: string; status: string }>();
  if (!vr || !me || vr.employee_id !== me.id) return c.json({ error: "not_found" }, 404);
  if (vr.status !== "done" || !(await canLogOn(db, co, me.id, vr.date, s.lateDays))) return c.json({ error: "conflict", detail: "too_late" }, 409);
  await db.batch([
    db.prepare("UPDATE visits SET status = 'void', plan_item_id = NULL WHERE id = ?").bind(vr.id),
    audit(c, "visits", vr.id, "void"),
  ]);
  return c.json({ ok: true });
});

/** Visits of someone I can see, for a month. */
crm.get("/crm/visits", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const month = c.req.query("month") ?? monthOf(today());
  const emp = await planOwner(c, c.req.query("employeeId"));
  if (!emp || !isMonth(month)) return c.json([]);
  const { results } = await db.prepare(`SELECT ${VISIT_COLS} FROM ${VISIT_FROM} WHERE v.company_id = ? AND v.employee_id = ? AND v.date BETWEEN ? AND ? AND v.status = 'done' ORDER BY v.date DESC, v.created_at DESC`)
    .bind(co, emp.id, `${month}-01`, lastDay(month)).all<{ id: string; date: string; doubleStatus: string | null }>();
  // A manager above this person may add themselves to a recent visit the rep forgot to share.
  const me = await myEmployee(c);
  let joinFrom: string | null = null, opened: string[] = [];
  if (me && me.id !== emp.id && (await managersAbove(db, co, emp.id)).some((m) => m.id === me.id)) {
    joinFrom = addDays(today(), -(await crmSettings(db, co)).lateDays);
    opened = await openedDays(db, co, emp.id);
  }
  return c.json(results.map((r) => ({
    ...r,
    joinable: joinFrom != null && (r.doubleStatus == null || r.doubleStatus === "denied") && (r.date >= joinFrom || opened.includes(r.date)),
  })));
});

/**
 * "I was with you on this visit": a manager above the rep joins a visit the rep logged without them.
 * Same time limit as late logging (or a day opened for the rep); confirmed at once with the coaching rating.
 */
crm.post("/crm/visits/:id/join", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const vr = await db.prepare("SELECT id, employee_id, date, double_employee_id, double_status FROM visits WHERE company_id = ? AND id = ? AND status = 'done'")
    .bind(co, c.req.param("id"))
    .first<{ id: string; employee_id: string; date: string; double_employee_id: string | null; double_status: string | null }>();
  if (!vr || !me || vr.employee_id === me.id || !(await managersAbove(db, co, vr.employee_id)).some((m) => m.id === me.id)) return c.json({ error: "not_found" }, 404);
  if (vr.double_status === "pending" || vr.double_status === "confirmed") return c.json({ error: "conflict", detail: "already_double" }, 409);
  const s = await crmSettings(db, co);
  if (!(await canLogOn(db, co, vr.employee_id, vr.date, s.lateDays))) return invalid(c, { _: "too_late" });
  const body = await readJson(c);
  const { values, errors } = readFields(body, {
    rating: { col: "coach_rating", check: v.optInt(1, 5) },
    note: { col: "coach_note", check: v.optText(500) },
  }, "create");
  if (values.coach_rating == null) errors.rating = "required";
  if (Object.keys(errors).length) return invalid(c, errors);
  const changes = { double_employee_id: me.id, double_status: "confirmed", coach_rating: values.coach_rating, coach_note: values.coach_note ?? null };
  await db.batch([
    db.prepare("UPDATE visits SET double_employee_id = ?, double_status = 'confirmed', coach_rating = ?, coach_note = ? WHERE id = ?")
      .bind(me.id, changes.coach_rating, changes.coach_note, vr.id),
    audit(c, "visits", vr.id, "update", changes),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Manager: team, double visits, samples ─────────────────────────

/** Of an employee "e": weeks touching the month ?2..?3 that hold visits, and how many are approved or waiting. */
const WEEKS_OF = ["planWeeks|1", "approvedWeeks|w.status = 'approved'", "pendingWeeks|w.status = 'pending'"].map((x) => x.split("|")).map(([name, cond]) =>
  `(SELECT COUNT(*) FROM plan_weeks w WHERE w.company_id = ?1 AND w.employee_id = e.id AND w.week BETWEEN date(?2, '-6 days') AND ?3 AND ${cond}
      AND EXISTS (SELECT 1 FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = w.company_id AND p.employee_id = w.employee_id AND i.date BETWEEN MAX(w.week, ?2) AND MIN(date(w.week, '+6 days'), ?3))) AS ${name}`).join(", ");

/** Field people I can see, with this month's plan and visits. */
crm.get("/crm/team", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const month = isMonth(c.req.query("month")) ? c.req.query("month")! : monthOf(today());
  const t = today();
  const { results } = await db.prepare(
    `SELECT e.id, e.full_name AS name, e.code, m.full_name AS manager,
            ${WEEKS_OF},
            (SELECT COUNT(*) FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = ?1 AND p.employee_id = e.id AND i.date BETWEEN ?2 AND ?3) AS planned,
            (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = e.id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS visits,
            (SELECT COUNT(DISTINCT v.doctor_id) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = e.id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS doctorsSeen,
            (SELECT COUNT(*) FROM doctors d WHERE d.company_id = ?1 AND d.status = 'approved' AND d.brick_id IN
               (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?4 AND (a.valid_to IS NULL OR a.valid_to >= ?4))) AS doctors,
            (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = e.id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3 AND v.loc_status = 'far') AS far
       FROM employees e JOIN reps r ON r.employee_id = e.id LEFT JOIN employees m ON m.id = e.manager_id
      WHERE e.company_id = ?1 AND e.status = 'active' AND ${employeeScope(c, "e")}
      ORDER BY m.full_name, e.full_name`,
  ).bind(co, `${month}-01`, lastDay(month), t).all();
  return c.json(results);
});

/** My team's plans for the weeks of a month, line by line: what was planned, when it was visited, and visits made outside the plan. */
crm.get("/crm/team-plans", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const month = isMonth(c.req.query("month")) ? c.req.query("month")! : monthOf(today());
  const scope = employeeScope(c, "e");
  // Whole weeks, so a week across two months counts in full.
  const from = weekStart(`${month}-01`);
  const to = addDays(weekStart(lastDay(month)), 6);
  const [people, items, weeks] = await db.batch([
    db.prepare(
      `SELECT e.id, e.full_name AS name FROM employees e
        WHERE e.company_id = ?1 AND e.status = 'active' AND (EXISTS (SELECT 1 FROM reps r WHERE r.employee_id = e.id)
          OR EXISTS (SELECT 1 FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = ?1 AND p.employee_id = e.id AND i.date BETWEEN ?2 AND ?3)) AND ${scope}
        ORDER BY e.full_name`,
    ).bind(co, from, to),
    db.prepare(
      `SELECT i.id, p.employee_id AS employeeId, i.date, COALESCE(d.name, cu.name) AS name, d.potential, b.code AS area,
              (SELECT MIN(v.date) FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done') AS visitedOn, 0 AS extra
         FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id JOIN employees e ON e.id = p.employee_id
         LEFT JOIN doctors d ON d.id = i.doctor_id LEFT JOIN customers cu ON cu.id = i.customer_id LEFT JOIN bricks b ON b.id = COALESCE(d.brick_id, cu.brick_id)
        WHERE i.company_id = ?1 AND i.date BETWEEN ?2 AND ?3 AND e.status = 'active' AND ${scope}
       UNION ALL
       SELECT v.id, v.employee_id, v.date, COALESCE(d.name, cu.name), d.potential, b.code, v.date, 1
         FROM visits v JOIN employees e ON e.id = v.employee_id
         LEFT JOIN doctors d ON d.id = v.doctor_id LEFT JOIN customers cu ON cu.id = v.customer_id LEFT JOIN bricks b ON b.id = COALESCE(d.brick_id, cu.brick_id)
        WHERE v.company_id = ?1 AND v.status = 'done' AND v.plan_item_id IS NULL AND v.date BETWEEN ?2 AND ?3 AND e.status = 'active' AND ${scope}
        ORDER BY 3, 8, 4`,
    ).bind(co, from, to),
    db.prepare(`SELECT w.id, w.employee_id AS employeeId, w.week, w.status FROM plan_weeks w JOIN employees e ON e.id = w.employee_id WHERE w.company_id = ? AND w.week BETWEEN ? AND ? AND ${scope}`).bind(co, from, to),
  ]);
  return c.json({ month, today: today(), people: people.results, items: items.results, weeks: weeks.results });
});

/** The home page numbers: my workday and month (a field person), my team's month (a manager), doctors waiting for approval. */
crm.get("/crm/summary", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const t = today();
  const month = monthOf(t);
  const from = `${month}-01`;
  const to = lastDay(month);
  const me = await myEmployee(c);
  let mine = null;
  if (me) {
    const field = await fieldOf(db, co, me.id, t);
    if (field.repId || field.bricks.length) {
      const [day, plan, done, area] = await db.batch([
        db.prepare(
          `SELECT i.id, COALESCE(d.name, cu.name) AS name, d.specialty, d.potential,
                  EXISTS (SELECT 1 FROM visits v WHERE v.plan_item_id = i.id AND v.status = 'done') AS done
             FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id LEFT JOIN doctors d ON d.id = i.doctor_id LEFT JOIN customers cu ON cu.id = i.customer_id
            WHERE i.company_id = ? AND p.employee_id = ? AND i.date = ? ORDER BY d.potential, name`,
        ).bind(co, me.id, t),
        db.prepare("SELECT COUNT(*) AS planned FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = ? AND p.employee_id = ? AND i.date BETWEEN ? AND ?")
          .bind(co, me.id, from, to),
        db.prepare(
          `SELECT COUNT(*) AS visits, COUNT(DISTINCT doctor_id) AS doctorsSeen, COALESCE(SUM(plan_item_id IS NOT NULL), 0) AS fromPlan, COALESCE(SUM(date = ?4), 0) AS visitsToday
             FROM visits WHERE company_id = ?1 AND employee_id = ?2 AND status = 'done' AND date BETWEEN ?3 AND ?5`,
        ).bind(co, me.id, from, t, to),
        db.prepare(`SELECT COUNT(*) AS n FROM doctors WHERE company_id = ? AND status = 'approved' AND brick_id IN (${inList(field.bricks)})`).bind(co),
      ]);
      const p = plan.results[0] as { planned: number };
      const cur = weekStart(t);
      // From Thursday the week to send is the next one.
      const due = t >= addDays(cur, 5) ? addDays(cur, 7) : cur;
      const state = async (w: string) => (await weekRow(db, co, me.id, w))?.status ?? null;
      const dueStatus = await state(due);
      const send = field.repId && (dueStatus === null || dueStatus === "draft") ? { week: due, end: addDays(due, 6) } : null;
      const v = done.results[0] as { visits: number; doctorsSeen: number; fromPlan: number; visitsToday: number };
      mine = { today: day.results, planStatus: await state(cur), send, planned: p.planned, ...v, doctors: (area.results[0] as { n: number }).n };
    }
  }
  // Everyone else in my reach who works the field.
  const team = await db.prepare(
    `SELECT COUNT(*) AS reps, COALESCE(SUM(planned), 0) AS planned, COALESCE(SUM(visits), 0) AS visits, COALESCE(SUM(seen), 0) AS doctorsSeen, COALESCE(SUM(doctors), 0) AS doctors FROM (
       SELECT (SELECT COUNT(*) FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id WHERE p.company_id = ?1 AND p.employee_id = e.id AND i.date BETWEEN ?2 AND ?3) AS planned,
              (SELECT COUNT(*) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = e.id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS visits,
              (SELECT COUNT(DISTINCT v.doctor_id) FROM visits v WHERE v.company_id = ?1 AND v.employee_id = e.id AND v.status = 'done' AND v.date BETWEEN ?2 AND ?3) AS seen,
              (SELECT COUNT(*) FROM doctors d WHERE d.company_id = ?1 AND d.status = 'approved' AND d.brick_id IN
                 (SELECT a.brick_id FROM rep_brick_assignments a WHERE a.rep_id = r.id AND a.valid_from <= ?4 AND (a.valid_to IS NULL OR a.valid_to >= ?4))) AS doctors
         FROM employees e JOIN reps r ON r.employee_id = e.id
        WHERE e.company_id = ?1 AND e.status = 'active' AND e.id <> ?5 AND ${employeeScope(c, "e")})`,
  ).bind(co, from, to, t, me?.id ?? "").first<{ reps: number; planned: number; visits: number; doctorsSeen: number; doctors: number }>();
  const pend = await db.prepare(`SELECT COUNT(*) AS n FROM doctors d WHERE d.company_id = ? AND d.status = 'pending' AND ${customerScope(c, "d").sql}`).bind(co).first<{ n: number }>();
  const dbl = me
    ? await db.prepare("SELECT COUNT(*) AS n FROM visits WHERE company_id = ? AND double_employee_id = ? AND double_status = 'pending' AND status = 'done'").bind(co, me.id).first<{ n: number }>()
    : null;
  return c.json({ month, mine, team: team && team.reps ? team : null, pendingDoctors: pend?.n ?? 0, pendingDoubles: dbl?.n ?? 0 });
});

/** Double visits waiting for me to confirm. */
crm.get("/crm/double-visits", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  if (!me) return c.json([]);
  const { results } = await db.prepare(`SELECT ${VISIT_COLS} FROM ${VISIT_FROM} WHERE v.company_id = ? AND v.double_employee_id = ? AND v.double_status = 'pending' AND v.status = 'done' ORDER BY v.date DESC`)
    .bind(co, me.id).all();
  return c.json(results);
});

crm.post("/crm/visits/:id/coach", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await myEmployee(c);
  const vr = await db.prepare("SELECT id, double_employee_id, double_status FROM visits WHERE company_id = ? AND id = ? AND status = 'done'").bind(co, c.req.param("id"))
    .first<{ id: string; double_employee_id: string | null; double_status: string | null }>();
  if (!vr || !me || vr.double_employee_id !== me.id) return c.json({ error: "not_found" }, 404);
  if (vr.double_status !== "pending") return c.json({ error: "conflict", detail: "already_decided" }, 409);
  const body = await readJson(c);
  const { values, errors } = readFields(body, {
    decision: { col: "double_status", check: v.oneOf("confirmed", "denied") },
    rating: { col: "coach_rating", check: v.optInt(1, 5) },
    note: { col: "coach_note", check: v.optText(500) },
  }, "create");
  if (values.double_status === "confirmed" && values.coach_rating == null) errors.rating = "required";
  if (Object.keys(errors).length) return invalid(c, errors);
  await db.batch([
    db.prepare("UPDATE visits SET double_status = ?, coach_rating = ?, coach_note = ? WHERE id = ?").bind(values.double_status, values.coach_rating, values.coach_note, vr.id),
    audit(c, "visits", vr.id, "approve", values),
  ]);
  return c.json({ ok: true });
});

/** Sample balance of every field person I can see, by product. */
crm.get("/crm/samples", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { results: people } = await db.prepare(
    `SELECT e.id, e.full_name AS name FROM employees e JOIN reps r ON r.employee_id = e.id WHERE e.company_id = ? AND e.status = 'active' AND ${employeeScope(c, "e")} ORDER BY e.full_name`,
  ).bind(co).all<{ id: string; name: string }>();
  const { results: products } = await db.prepare("SELECT id, name FROM products WHERE company_id = ?").bind(co).all<{ id: string; name: string }>();
  const names = new Map(products.map((p) => [p.id, p.name]));
  const out = [];
  for (const p of people) {
    const bal = await sampleBalance(db, co, p.id);
    for (const [productId, x] of bal) if (x.issued || x.given) out.push({ id: `${p.id}:${productId}`, employeeId: p.id, employee: p.name, product: names.get(productId) ?? "", ...x, left: x.issued - x.given });
  }
  return c.json(out);
});
