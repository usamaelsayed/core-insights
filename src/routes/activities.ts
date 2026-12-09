import { Hono, type Context } from "hono";
import { approverFor, HANDLERS, employeeOfUser, type ApprovalRow, mayDecide, overseenByMe } from "../lib/approvals";
import { v } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
import { employeeScope } from "../lib/scope";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";
import { myEmployee } from "./nas";

/**
 * CRM activities: services given to doctors (sponsorships, lectures, equipment…).
 * The rep asks; the request walks the approval chain set on its service type
 * (direct manager, manager's manager, a named position, the payment step), and
 * ends with the rep confirming the service was delivered. Each approval step is
 * an ordinary request in the shared approvals inbox.
 */
export const activities = new Hono<AppEnv>();

type C = Context<AppEnv>;
type Step = { kind: "manager" | "manager2" | "position" | "pay"; positionId?: string };
type Act = {
  id: string; company_id: string; doctor_id: string; employee_id: string; service_type_id: string; description: string;
  planned_date: string; est_cost: number; status: string; steps: string; step: number; approval_id: string | null; created_by: string;
};

const owner = requireRole("owner");
const payer = requireRole("owner", "accountant");
const STEP_KINDS = ["manager", "manager2", "position", "pay"] as const;
const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"] as const;
const invalid = (c: C, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
const isAdmin = (c: C) => c.get("role") === "owner" || c.get("role") === "accountant";
const audit = (c: C, entityId: string, action: string, after?: unknown, before?: unknown) =>
  auditStmt(c.env.DB, { companyId: c.get("companyId"), userId: c.get("user").id, entity: "activities", entityId, action, after, before });
const event = (db: D1Database, co: string, id: string, action: string, step: number | null, userId: string, note: string | null = null, amount: number | null = null) =>
  db.prepare("INSERT INTO activity_events (company_id, activity_id, action, step, note, amount, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(co, id, action, step, note, amount, userId);

// ───────────────────────── The chain ─────────────────────────

/** Who decides a step for this rep: an employee id, or null for the owner. */
async function approverOf(db: D1Database, co: string, repEmployeeId: string, step: Step): Promise<string | null> {
  if (step.kind === "manager") return approverFor(db, co, repEmployeeId);
  if (step.kind === "manager2") {
    const first = await approverFor(db, co, repEmployeeId);
    return first ? approverFor(db, co, first) : null;
  }
  if (step.kind === "position" && step.positionId) {
    // The nearest holder above the rep; otherwise anyone active in that position.
    const { results } = await db.prepare("SELECT id, manager_id, status, position_id FROM employees WHERE company_id = ?").bind(co)
      .all<{ id: string; manager_id: string | null; status: string; position_id: string | null }>();
    const byId = new Map(results.map((e) => [e.id, e]));
    const seen = new Set<string>();
    for (let cur = byId.get(repEmployeeId)?.manager_id ?? null; cur && !seen.has(cur); cur = byId.get(cur)?.manager_id ?? null) {
      seen.add(cur);
      const e = byId.get(cur);
      if (e?.status === "active" && e.position_id === step.positionId) return e.id;
    }
    return results.find((e) => e.status === "active" && e.position_id === step.positionId)?.id ?? null;
  }
  return null;
}

/**
 * Moves an activity to the first step at or after `from` that needs someone:
 * opens its approval request, or stops at payment, or (past the last step)
 * marks it approved and waiting for delivery. A step that would go back to the
 * person who just approved is skipped.
 */
async function advance(db: D1Database, act: Act, from: number, summary: string, lastApprover: string | null | undefined, at: string) {
  const steps = JSON.parse(act.steps) as Step[];
  for (let i = from; i < steps.length; i++) {
    const s = steps[i];
    if (s.kind === "pay") {
      return [db.prepare("UPDATE activities SET status = 'to_pay', step = ?, approval_id = NULL, updated_at = ? WHERE id = ?").bind(i, at, act.id)];
    }
    const approver = await approverOf(db, act.company_id, act.employee_id, s);
    if (lastApprover !== undefined && approver === lastApprover) continue;
    const reqId = crypto.randomUUID();
    return [
      db.prepare(
        `INSERT INTO approval_requests (id, company_id, kind, entity_id, summary, amount, requester_employee_id, requested_by, approver_employee_id)
         VALUES (?, ?, 'activity', ?, ?, ?, ?, ?, ?)`,
      ).bind(reqId, act.company_id, act.id, summary, act.est_cost, act.employee_id, act.created_by, approver),
      db.prepare("UPDATE activities SET status = 'pending', step = ?, approval_id = ?, updated_at = ? WHERE id = ?").bind(i, reqId, at, act.id),
    ];
  }
  return [db.prepare("UPDATE activities SET status = 'approved', step = ?, approval_id = NULL, updated_at = ? WHERE id = ?").bind(steps.length, at, act.id)];
}

const loadAct = (db: D1Database, co: string, id: string | null) =>
  db.prepare("SELECT * FROM activities WHERE company_id = ? AND id = ?").bind(co, id ?? "").first<Act>();

// Decided from the shared approvals inbox: approve moves on, reject ends it.
HANDLERS.activity = async (db, req: ApprovalRow & { summary?: string }, decision, ctx) => {
  const act = await loadAct(db, req.company_id, req.entity_id);
  if (!act || act.status !== "pending" || act.approval_id !== req.id) return [];
  const ev = event(db, act.company_id, act.id, decision === "approved" ? "approve" : "reject", act.step, ctx.userId, ctx.note);
  if (decision === "rejected") {
    return [db.prepare("UPDATE activities SET status = 'rejected', approval_id = NULL, updated_at = ? WHERE id = ?").bind(ctx.at, act.id), ev];
  }
  return [...(await advance(db, act, act.step + 1, req.summary ?? "", req.approver_employee_id, ctx.at)), ev];
};

// ───────────────────────── Service types (Settings › Visits) ─────────────────────────

function cleanSteps(x: unknown): Step[] | null {
  if (!Array.isArray(x) || !x.length || x.length > 8) return null;
  const out: Step[] = [];
  for (const s of x) {
    if (!s || !(STEP_KINDS as readonly string[]).includes(s.kind)) return null;
    if (s.kind === "position") {
      if (typeof s.positionId !== "string" || !/^[0-9a-f-]{36}$/.test(s.positionId)) return null;
      out.push({ kind: "position", positionId: s.positionId });
    } else out.push({ kind: s.kind });
  }
  // Payment at most once.
  return out.filter((s) => s.kind === "pay").length > 1 ? null : out;
}

activities.get("/crm/service-types", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.steps, t.active, (SELECT COUNT(*) FROM activities a WHERE a.service_type_id = t.id) AS used
       FROM service_types t WHERE t.company_id = ? ORDER BY t.active DESC, t.name`,
  ).bind(c.get("companyId")).all<{ steps: string }>();
  return c.json(results.map((r) => ({ ...r, steps: JSON.parse(r.steps) })));
});

async function readType(c: C, partial: boolean) {
  const db = c.env.DB;
  const body = await readJson(c);
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  if (!partial || "name" in (body ?? {})) {
    const name = str(body?.name, 100);
    if (!name) errors.name = "required";
    else out.name = name;
  }
  if (!partial || "steps" in (body ?? {})) {
    const steps = cleanSteps(body?.steps);
    if (!steps) errors.steps = "invalid_steps";
    else {
      for (const s of steps) {
        if (s.kind === "position" && !(await db.prepare("SELECT 1 FROM positions WHERE company_id = ? AND id = ?").bind(c.get("companyId"), s.positionId!).first())) errors.steps = "not_found";
      }
      out.steps = JSON.stringify(steps);
    }
  }
  if (partial && "active" in (body ?? {})) out.active = body!.active ? 1 : 0;
  return { out, errors };
}

activities.post("/crm/service-types", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { out, errors } = await readType(c, false);
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare("INSERT INTO service_types (id, company_id, name, steps) VALUES (?, ?, ?, ?)").bind(id, co, out.name as string, out.steps as string),
      auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "service_types", entityId: id, action: "create", after: out }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return invalid(c, { name: "already_used" });
    throw e;
  }
  return c.json({ id }, 201);
});

activities.patch("/crm/service-types/:id", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { out, errors } = await readType(c, true);
  if (Object.keys(errors).length) return invalid(c, errors);
  const cols = Object.keys(out);
  if (!cols.length) return c.json({ ok: true });
  const before = await db.prepare("SELECT * FROM service_types WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  try {
    await db.batch([
      db.prepare(`UPDATE service_types SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE company_id = ? AND id = ?`).bind(...cols.map((k) => out[k] as string | number), co, id),
      auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "service_types", entityId: id, action: "update", before, after: out }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return invalid(c, { name: "already_used" });
    throw e;
  }
  return c.json({ ok: true });
});

// ───────────────────────── Activities ─────────────────────────

const LIST = `SELECT a.id, a.status, a.step, a.steps, a.description, a.planned_date AS plannedDate, a.est_cost AS estCost,
       a.paid_amount AS paidAmount, a.paid_on AS paidOn, a.delivered_on AS deliveredOn, a.delivery_note AS deliveryNote,
       a.return_note AS returnNote, a.created_at AS createdAt, a.doctor_id AS doctorId, d.name AS doctor, d.specialty,
       a.employee_id AS employeeId, e.full_name AS rep, e.dotted_manager_id AS dottedId, t.id AS typeId, t.name AS type,
       q.approver_employee_id AS approverId, ap.full_name AS approver
  FROM activities a
  JOIN doctors d ON d.id = a.doctor_id
  JOIN employees e ON e.id = a.employee_id
  JOIN service_types t ON t.id = a.service_type_id
  LEFT JOIN approval_requests q ON q.id = a.approval_id
  LEFT JOIN employees ap ON ap.id = q.approver_employee_id`;

/** Which activities this member sees: a rep their own, a manager their team, HR and the owner everything. */
function actScope(c: C, me: string | null) {
  const q = (x: string) => `'${x.replace(/'/g, "''")}'`;
  // A rep's scope is themselves plus any reps they lead on a dotted line.
  const base = employeeScope(c, "e");
  // Whoever must decide it now, or acted on it before, sees it too (e.g. a marketing manager step).
  return `(${base} OR q.approver_employee_id = ${q(me ?? "")} OR EXISTS (SELECT 1 FROM activity_events x WHERE x.activity_id = a.id AND x.user_id = ${q(c.get("user").id)}))`;
}

activities.get("/crm/activities", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = (await myEmployee(c))?.id ?? (await employeeOfUser(db, co, c.get("user").id));
  const status = c.req.query("status");
  const doctorId = c.req.query("doctorId");
  const st = status && /^[a-z_]+$/.test(status) ? status : null;
  const doc = doctorId && /^[0-9a-f-]{36}$/.test(doctorId) ? doctorId : null;
  const { results } = await db
    .prepare(
      `${LIST} WHERE a.company_id = ?1 AND ${actScope(c, me)}
          AND (?2 IS NULL OR a.status = ?2) AND (?3 IS NULL OR a.doctor_id = ?3)
        ORDER BY a.created_at DESC LIMIT 300`,
    )
    .bind(co, st, doc)
    .all<{ steps: string; approverId: string | null; status: string; employeeId: string; dottedId: string | null }>();
  const overseen = new Set(await overseenByMe(db, co, me));
  return c.json({
    me,
    rows: results.map((r) => ({ ...r, steps: JSON.parse(r.steps), waitingOnMe: r.status === "pending" && ((me && r.approverId === me) || (!r.approverId && c.get("role") === "owner") || (!!r.approverId && overseen.has(r.employeeId) && r.approverId === r.dottedId)) })),
  });
});

activities.get("/crm/activities/:id", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = (await myEmployee(c))?.id ?? (await employeeOfUser(db, co, c.get("user").id));
  const row = await db.prepare(`${LIST} WHERE a.company_id = ?1 AND a.id = ?2 AND ${actScope(c, me)}`).bind(co, c.req.param("id"))
    .first<{ id: string; steps: string; approverId: string | null; status: string; employeeId: string; step: number }>();
  if (!row) return c.json({ error: "not_found" }, 404);
  const [events, positions] = await db.batch([
    db.prepare(
      `SELECT x.action, x.step, x.note, x.amount, x.at, u.full_name AS who FROM activity_events x LEFT JOIN users u ON u.id = x.user_id
        WHERE x.activity_id = ? ORDER BY x.id`,
    ).bind(row.id),
    db.prepare("SELECT id, name FROM positions WHERE company_id = ?").bind(co),
  ]);
  const posName = new Map((positions.results as { id: string; name: string }[]).map((p) => [p.id, p.name]));
  const steps = (JSON.parse(row.steps) as Step[]).map((s) => ({ ...s, position: s.positionId ? posName.get(s.positionId) ?? null : null }));
  const mine = me === row.employeeId;
  return c.json({
    ...row,
    steps,
    events: events.results,
    can: {
      decide: row.status === "pending" && (c.get("role") === "owner" || (await mayDecide(db, co, me, { approver_employee_id: row.approverId, requester_employee_id: row.employeeId }))),
      pay: row.status === "to_pay" && isAdmin(c),
      deliver: row.status === "approved" && (mine || isAdmin(c)),
      resubmit: row.status === "returned" && mine,
      cancel: (row.status === "pending" || row.status === "returned") && (mine || isAdmin(c)),
    },
  });
});

/** Reads and checks the request fields; returns the doctor and type names for the inbox summary. */
async function readRequest(c: C, body: any) {
  const db = c.env.DB;
  const co = c.get("companyId");
  const errors: Record<string, string> = {};
  const description = str(body?.description, 1000);
  if (!description) errors.description = "required";
  const planned = v.date()(body?.plannedDate);
  if (!planned.ok) errors.plannedDate = planned.error;
  const cost = v.int(0, 1e11)(body?.estCost);
  if (!cost.ok) errors.estCost = cost.error;
  const doctor = await db.prepare("SELECT id, name, brick_id FROM doctors WHERE company_id = ? AND id = ? AND status = 'approved'").bind(co, body?.doctorId ?? "").first<{ id: string; name: string; brick_id: string | null }>();
  const bricks = c.get("scope")?.bricks;
  // A rep or area manager asks only for doctors in their own areas.
  if (!doctor || (bricks != null && !bricks.includes(doctor.brick_id ?? ""))) errors.doctorId = "not_found";
  const type = await db.prepare("SELECT id, name, steps FROM service_types WHERE company_id = ? AND id = ? AND active = 1").bind(co, body?.typeId ?? "").first<{ id: string; name: string; steps: string }>();
  if (!type) errors.typeId = "not_found";
  return {
    errors,
    doctor, type,
    values: { description, planned_date: (planned as { value?: string }).value, est_cost: (cost as { value?: number }).value },
  };
}

const summaryOf = (type: string, doctor: string, rep: string, description: string) => `${type} · د. ${doctor} · ${rep} · ${description}`.slice(0, 300);

activities.post("/crm/activities", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const rep = await myEmployee(c);
  if (!rep) return invalid(c, { employeeId: "no_employee" });
  const body = await readJson(c);
  const { errors, doctor, type, values } = await readRequest(c, body);
  if (Object.keys(errors).length) return invalid(c, errors);
  const at = new Date().toISOString();
  const act: Act = {
    id: crypto.randomUUID(), company_id: co, doctor_id: doctor!.id, employee_id: rep.id, service_type_id: type!.id,
    description: values.description!, planned_date: values.planned_date!, est_cost: values.est_cost!, status: "pending",
    steps: type!.steps, step: 0, approval_id: null, created_by: c.get("user").id,
  };
  const { status: _s, step: _st, approval_id: _a, ...insert } = act;
  await db.batch([
    db.prepare(`INSERT INTO activities (${Object.keys(insert).join(", ")}) VALUES (${Object.keys(insert).map(() => "?").join(", ")})`).bind(...(Object.values(insert) as (string | number)[])),
    ...(await advance(db, act, 0, summaryOf(type!.name, doctor!.name, rep.name, act.description), undefined, at)),
    event(db, co, act.id, "submit", 0, c.get("user").id),
    audit(c, act.id, "create", insert),
  ]);
  return c.json({ id: act.id }, 201);
});

/** A returned request, edited by the rep and sent from the first step again. */
activities.post("/crm/activities/:id/resubmit", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const rep = await myEmployee(c);
  const act = await loadAct(db, co, c.req.param("id"));
  if (!act) return c.json({ error: "not_found" }, 404);
  if (!rep || rep.id !== act.employee_id) return c.json({ error: "forbidden" }, 403);
  if (act.status !== "returned") return c.json({ error: "conflict", detail: "not_returned" }, 409);
  const { errors, doctor, type, values } = await readRequest(c, await readJson(c));
  if (Object.keys(errors).length) return invalid(c, errors);
  const at = new Date().toISOString();
  const next: Act = { ...act, ...values, doctor_id: doctor!.id, service_type_id: type!.id, steps: type!.steps } as Act;
  await db.batch([
    db.prepare("UPDATE activities SET description = ?, planned_date = ?, est_cost = ?, doctor_id = ?, service_type_id = ?, steps = ?, return_note = NULL WHERE id = ?")
      .bind(next.description, next.planned_date, next.est_cost, next.doctor_id, next.service_type_id, next.steps, act.id),
    ...(await advance(db, next, 0, summaryOf(type!.name, doctor!.name, rep.name, next.description), undefined, at)),
    event(db, co, act.id, "submit", 0, c.get("user").id),
    audit(c, act.id, "update", values, act),
  ]);
  return c.json({ ok: true });
});

/** The current approver: approve (on to the next step), return to the rep with a note, or reject. */
activities.post("/crm/activities/:id/decide", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const decision = ["approve", "return", "reject"].includes(String(body?.decision)) ? (body!.decision as string) : null;
  if (!decision) return invalid(c, { decision: "invalid_choice" });
  const note = body?.note ? str(body.note, 500) : null;
  if (decision !== "approve" && !note) return invalid(c, { note: "required" });
  const act = await loadAct(db, co, c.req.param("id"));
  if (!act) return c.json({ error: "not_found" }, 404);
  if (act.status !== "pending" || !act.approval_id) return c.json({ error: "conflict", detail: "not_pending" }, 409);
  const req = await db.prepare("SELECT * FROM approval_requests WHERE id = ? AND status = 'pending'").bind(act.approval_id).first<ApprovalRow & { summary: string }>();
  if (!req) return c.json({ error: "conflict", detail: "already_decided" }, 409);
  const me = await employeeOfUser(db, co, c.get("user").id);
  if (!(c.get("role") === "owner" || (await mayDecide(db, co, me, req)))) return c.json({ error: "forbidden" }, 403);
  const at = new Date().toISOString();
  const close = db.prepare("UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'")
    .bind(decision === "approve" ? "approved" : "rejected", c.get("user").id, at, note, req.id);
  let stmts: D1PreparedStatement[];
  if (decision === "approve") stmts = await advance(db, act, act.step + 1, req.summary, req.approver_employee_id, at);
  else if (decision === "return") stmts = [db.prepare("UPDATE activities SET status = 'returned', return_note = ?, approval_id = NULL, updated_at = ? WHERE id = ?").bind(note, at, act.id)];
  else stmts = [db.prepare("UPDATE activities SET status = 'rejected', approval_id = NULL, updated_at = ? WHERE id = ?").bind(at, act.id)];
  await db.batch([close, ...stmts, event(db, co, act.id, decision, act.step, c.get("user").id, note), audit(c, act.id, "approve", { decision, note, step: act.step })]);
  return c.json({ ok: true });
});

/** The payment step: the amount paid goes into the cash book, then the chain moves on. */
activities.post("/crm/activities/:id/pay", payer, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const errors: Record<string, string> = {};
  const amount = v.int(1, 1e11)(body?.amount);
  if (!amount.ok) errors.amount = amount.error;
  const date = v.date()(body?.date);
  if (!date.ok) errors.date = date.error;
  const method = v.oneOf(...METHODS)(body?.method ?? "cash");
  if (!method.ok) errors.method = method.error;
  const cat = await db.prepare("SELECT id FROM cash_categories WHERE company_id = ? AND id = ? AND active = 1 AND flow = 'out'").bind(co, body?.categoryId ?? "").first<{ id: string }>();
  if (!cat) errors.categoryId = "required";
  if (Object.keys(errors).length) return invalid(c, errors);
  const act = await loadAct(db, co, c.req.param("id"));
  if (!act) return c.json({ error: "not_found" }, 404);
  if (act.status !== "to_pay") return c.json({ error: "conflict", detail: "not_to_pay" }, 409);
  const info = await db.prepare(
    `SELECT d.name AS doctor, t.name AS type, e.full_name AS rep, r.id AS rep_id FROM activities a JOIN doctors d ON d.id = a.doctor_id
       JOIN service_types t ON t.id = a.service_type_id JOIN employees e ON e.id = a.employee_id
       LEFT JOIN reps r ON r.company_id = a.company_id AND r.employee_id = a.employee_id WHERE a.id = ?`,
  ).bind(act.id).first<{ doctor: string; type: string; rep: string; rep_id: string | null }>();
  const at = new Date().toISOString();
  const entry = crypto.randomUUID();
  const paid = (amount as { value: number }).value;
  const row = {
    id: entry, company_id: co, date: (date as { value: string }).value, category_id: cat!.id, amount: paid, method: (method as { value: string }).value,
    description: `${info!.type} · د. ${info!.doctor} · ${act.description}`.slice(0, 300), counterparty: `د. ${info!.doctor}`,
    rep_id: info!.rep_id, reference: "CRM", created_by: c.get("user").id,
  };
  await db.batch([
    db.prepare(`INSERT INTO cash_entries (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).bind(...(Object.values(row) as (string | number | null)[])),
    db.prepare("UPDATE activities SET paid_amount = ?, paid_on = ?, cash_entry_id = ? WHERE id = ?").bind(paid, row.date, entry, act.id),
    ...(await advance(db, act, act.step + 1, summaryOf(info!.type, info!.doctor, info!.rep, act.description), undefined, at)),
    event(db, co, act.id, "pay", act.step, c.get("user").id, null, paid),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "cash_entries", entityId: entry, action: "post", after: row }),
  ]);
  return c.json({ ok: true, cashEntryId: entry });
});

/** The rep confirms the service reached the doctor. */
activities.post("/crm/activities/:id/deliver", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const date = v.date()(body?.date);
  if (!date.ok) return invalid(c, { date: date.error });
  if ((date as { value: string }).value > today()) return invalid(c, { date: "future_date" });
  const note = body?.note ? str(body.note, 500) : null;
  const act = await loadAct(db, co, c.req.param("id"));
  if (!act) return c.json({ error: "not_found" }, 404);
  const me = await myEmployee(c);
  if (!(isAdmin(c) || me?.id === act.employee_id)) return c.json({ error: "forbidden" }, 403);
  if (act.status !== "approved") return c.json({ error: "conflict", detail: "not_approved" }, 409);
  await db.batch([
    db.prepare("UPDATE activities SET status = 'delivered', delivered_on = ?, delivery_note = ?, updated_at = ? WHERE id = ?").bind((date as { value: string }).value, note, new Date().toISOString(), act.id),
    event(db, co, act.id, "deliver", null, c.get("user").id, note),
    audit(c, act.id, "update", { status: "delivered", deliveredOn: (date as { value: string }).value, note }),
  ]);
  return c.json({ ok: true });
});

/** The rep (or HR) withdraws a request that has not been approved through. */
activities.post("/crm/activities/:id/cancel", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const act = await loadAct(db, co, c.req.param("id"));
  if (!act) return c.json({ error: "not_found" }, 404);
  const me = await myEmployee(c);
  if (!(isAdmin(c) || me?.id === act.employee_id)) return c.json({ error: "forbidden" }, 403);
  if (act.status !== "pending" && act.status !== "returned") return c.json({ error: "conflict", detail: "not_pending" }, 409);
  const at = new Date().toISOString();
  await db.batch([
    db.prepare("UPDATE activities SET status = 'cancelled', approval_id = NULL, updated_at = ? WHERE id = ?").bind(at, act.id),
    db.prepare("UPDATE approval_requests SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE company_id = ? AND entity_id = ? AND status = 'pending'").bind(c.get("user").id, at, co, act.id),
    event(db, co, act.id, "cancel", act.step, c.get("user").id),
    audit(c, act.id, "void", { status: "cancelled" }, { status: act.status }),
  ]);
  return c.json({ ok: true });
});
