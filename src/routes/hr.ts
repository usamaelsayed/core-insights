import { Hono } from "hono";
import { HANDLERS, employeeOfUser, mayDecide, overseenByMe, type ApprovalRow } from "../lib/approvals";
import { insertStmt, readFields, uniqueError, updateStmt, v, type Spec } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
import { readJson, str } from "../lib/validate";
import { employeeScope } from "../lib/scope";
import type { AppEnv } from "../types";

// The shared people layer every module reads: departments, employees and who
// reports to whom (the org chart), plus the approvals inbox that follows it.
export const hr = new Hono<AppEnv>();

const staff = requireRole("owner", "accountant", "sales_manager", "warehouse", "viewer");
const hrAdmin = requireRole("owner", "accountant");

const invalid = (c: any, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);

async function save(c: any, stmts: D1PreparedStatement[], audit: Parameters<typeof auditStmt>[1], unique: Record<string, string> = {}) {
  try {
    await c.env.DB.batch([...stmts, auditStmt(c.env.DB, audit)]);
    return null;
  } catch (e) {
    return invalid(c, uniqueError(e, unique));
  }
}

// ───────────────────────── Departments ─────────────────────────

const DEPARTMENT: Spec = {
  name: { col: "name", check: v.text(100) },
  parentId: { col: "parent_id", check: v.optId() },
};

hr.get("/departments", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.name, d.parent_id AS parentId, d.active,
            (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id AND e.status = 'active') AS headcount
       FROM departments d WHERE d.company_id = ? ORDER BY d.active DESC, d.name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

async function departmentCycle(db: D1Database, co: string, id: string | null, parentId: string | null) {
  if (!parentId) return null;
  const { results } = await db.prepare("SELECT id, parent_id FROM departments WHERE company_id = ?").bind(co).all<{ id: string; parent_id: string | null }>();
  const byId = new Map(results.map((d) => [d.id, d.parent_id]));
  if (!byId.has(parentId)) return "not_found";
  for (let cur: string | null | undefined = parentId, n = 0; cur && n < 1000; cur = byId.get(cur), n++) if (cur === id) return "cycle";
  return null;
}

hr.post("/departments", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), DEPARTMENT, "create");
  const bad = errors.parentId ? null : await departmentCycle(db, co, null, values.parent_id as string | null);
  if (bad) errors.parentId = bad;
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(db, "departments", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "departments", entityId: id, action: "create", after: values }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

hr.patch("/departments/:id", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), { ...DEPARTMENT, active: { col: "active", check: v.bool() } }, "update");
  if (!errors.parentId && "parent_id" in values) {
    const bad = await departmentCycle(db, co, id, values.parent_id as string | null);
    if (bad) errors.parentId = bad;
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const before = await db.prepare("SELECT * FROM departments WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  const fail = await save(c, [updateStmt(db, "departments", values, co, id)], { companyId: co, userId: c.get("user").id, entity: "departments", entityId: id, action: "update", before, after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Positions (job titles per department, ranked) ─────────────────────────

const POSITION: Spec = {
  name: { col: "name", check: v.text(100) },
  departmentId: { col: "department_id", check: v.id() },
  rank: { col: "rank", check: v.int(1, 99) },
};

hr.get("/positions", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.name, p.rank, p.active, p.department_id AS departmentId, d.name AS department,
            (SELECT COUNT(*) FROM employees e WHERE e.position_id = p.id AND e.status = 'active') AS headcount
       FROM positions p JOIN departments d ON d.id = p.department_id
      WHERE p.company_id = ? ORDER BY d.name, p.rank DESC, p.name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

async function departmentExists(db: D1Database, co: string, id: unknown) {
  return !!(await db.prepare("SELECT 1 FROM departments WHERE company_id = ? AND id = ?").bind(co, id as string).first());
}

hr.post("/positions", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), POSITION, "create");
  if (!errors.departmentId && !(await departmentExists(db, co, values.department_id))) errors.departmentId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(db, "positions", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "positions", entityId: id, action: "create", after: values }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

hr.patch("/positions/:id", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), { ...POSITION, active: { col: "active", check: v.bool() } }, "update");
  if (!errors.departmentId && "department_id" in values && !(await departmentExists(db, co, values.department_id))) errors.departmentId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const before = await db.prepare("SELECT * FROM positions WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  const stmts = [updateStmt(db, "positions", values, co, id)];
  // Moving a position to another department moves the people in it too.
  if ("department_id" in values) stmts.push(db.prepare("UPDATE employees SET department_id = ? WHERE company_id = ? AND position_id = ?").bind(values.department_id as string, co, id));
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "positions", entityId: id, action: "update", before, after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Employees ─────────────────────────

const EMPLOYEE: Spec = {
  fullName: { col: "full_name", check: v.text(120) },
  code: { col: "code", check: v.optText(30) },
  jobTitle: { col: "job_title", check: v.optText(120) },
  positionId: { col: "position_id", check: v.optId() },
  departmentId: { col: "department_id", check: v.optId() },
  managerId: { col: "manager_id", check: v.optId() },
  phone: { col: "phone", check: v.optText(40) },
  email: { col: "email", check: v.optText(120) },
  hireDate: { col: "hire_date", check: v.optDate() },
  userId: { col: "user_id", check: v.optId() },
};

hr.get("/employees", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.id, e.code, e.full_name AS fullName, e.job_title AS jobTitle, e.position_id AS positionId, p.name AS position, p.rank AS positionRank, e.department_id AS departmentId,
            d.name AS department, e.manager_id AS managerId, m.full_name AS manager, e.phone, e.email,
            e.hire_date AS hireDate, e.status, e.left_date AS leftDate, e.user_id AS userId, u.full_name AS login,
            r.id AS repId, r.code AS repCode,
            (SELECT COUNT(*) FROM employees x WHERE x.manager_id = e.id AND x.status = 'active') AS reports,
            e.dotted_manager_id AS dottedManagerId, dm.full_name AS dottedManager,
            (SELECT COUNT(*) FROM employees x WHERE x.dotted_manager_id = e.id AND x.status = 'active') AS dottedTeam
       FROM employees e
       LEFT JOIN employees dm ON dm.id = e.dotted_manager_id
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN positions p ON p.id = e.position_id
       LEFT JOIN employees m ON m.id = e.manager_id
       LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN reps r ON r.company_id = e.company_id AND r.employee_id = e.id
      WHERE e.company_id = ? AND ${employeeScope(c)}
      ORDER BY e.status, e.full_name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

/** Checks the department, position, manager (no loops) and login a form points at. A position sets the department. */
async function checkLinks(db: D1Database, co: string, id: string | null, values: Record<string, unknown>, errors: Record<string, string>) {
  if (!errors.positionId && values.position_id) {
    const pos = await db.prepare("SELECT department_id FROM positions WHERE company_id = ? AND id = ?").bind(co, values.position_id).first<{ department_id: string }>();
    if (!pos) errors.positionId = "not_found";
    else values.department_id = pos.department_id;
  }
  if (!errors.departmentId && values.department_id && !(await db.prepare("SELECT 1 FROM departments WHERE company_id = ? AND id = ?").bind(co, values.department_id).first())) {
    errors.departmentId = "not_found";
  }
  if (!errors.managerId && values.manager_id) {
    const { results } = await db.prepare("SELECT id, manager_id, status FROM employees WHERE company_id = ?").bind(co).all<{ id: string; manager_id: string | null; status: string }>();
    const byId = new Map(results.map((e) => [e.id, e]));
    const mgr = byId.get(values.manager_id as string);
    if (!mgr || mgr.status !== "active") errors.managerId = "not_found";
    else {
      for (let cur: string | null = mgr.id, n = 0; cur && n < 1000; cur = byId.get(cur)?.manager_id ?? null, n++) {
        if (cur === id) {
          errors.managerId = "cycle";
          break;
        }
      }
    }
  }
  if (!errors.userId && values.user_id && !(await db.prepare("SELECT 1 FROM memberships WHERE company_id = ? AND user_id = ?").bind(co, values.user_id).first())) {
    errors.userId = "not_found";
  }
}

hr.post("/employees", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), EMPLOYEE, "create");
  await checkLinks(db, co, null, values, errors);
  if (Object.keys(errors).length) return invalid(c, errors);
  if (!values.code) values.code = await nextEmployeeCode(db, co);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(db, "employees", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "employees", entityId: id, action: "create", after: values }, { code: "code", user_id: "userId" });
  return fail ?? c.json({ id, code: values.code }, 201);
});

export async function nextEmployeeCode(db: D1Database, co: string) {
  const r = await db.prepare("SELECT COALESCE(MAX(CAST(substr(code, 2) AS INTEGER)), 0) + 1 AS n FROM employees WHERE company_id = ? AND code GLOB 'e[0-9]*'").bind(co).first<{ n: number }>();
  return `e${r?.n ?? 1}`;
}

hr.patch("/employees/:id", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), EMPLOYEE, "update");
  if (values.code === null) errors.code = "required";
  await checkLinks(db, co, id, values, errors);
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const before = await db.prepare("SELECT * FROM employees WHERE company_id = ? AND id = ?").bind(co, id).first<Record<string, unknown>>();
  if (!before) return c.json({ error: "not_found" }, 404);
  const stmts = [updateStmt(db, "employees", values, co, id)];
  // The rep record shows the same name and hire date.
  const repSync: Record<string, unknown> = {};
  if ("full_name" in values) repSync.name = values.full_name;
  if ("hire_date" in values) repSync.hiring_date = values.hire_date;
  if (Object.keys(repSync).length) {
    const cols = Object.keys(repSync);
    stmts.push(db.prepare(`UPDATE reps SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE company_id = ? AND employee_id = ?`).bind(...cols.map((k) => repSync[k] as string | null), co, id));
  }
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "employees", entityId: id, action: "update", before, after: values }, { code: "code", user_id: "userId" });
  return fail ?? c.json({ ok: true });
});

/**
 * Dotted-line team: the reps this employee (usually a senior rep acting as
 * supervisor) leads besides their own work. Set by the owner or a sales manager
 * who can see all of them. The reps keep their own manager; the dotted manager
 * sees their work and approves their requests first. Body: { memberIds: string[] }.
 */
hr.put("/employees/:id/dotted-team", requireRole("owner", "sales_manager"), async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const body = await readJson(c);
  const raw = Array.isArray(body?.memberIds) ? body!.memberIds : null;
  if (!raw || raw.length > 200 || raw.some((x: unknown) => typeof x !== "string" || !/^[0-9a-zA-Z-]{1,64}$/.test(x))) return invalid(c, { memberIds: "invalid" });
  const memberIds = [...new Set(raw as string[])];
  const { results } = await db.prepare("SELECT id, manager_id, dotted_manager_id, status FROM employees WHERE company_id = ?").bind(co)
    .all<{ id: string; manager_id: string | null; dotted_manager_id: string | null; status: string }>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const lead = byId.get(id);
  if (!lead) return c.json({ error: "not_found" }, 404);
  if (lead.status !== "active") return invalid(c, { id: "not_active" });
  const sees = c.get("scope").employees;
  const visible = (x: string) => sees == null || sees.includes(x);
  if (!visible(id)) return c.json({ error: "not_found" }, 404);
  // Nobody above the lead on the solid line can be in their dotted team.
  const above = new Set<string>();
  for (let cur = lead.manager_id; cur && !above.has(cur); cur = byId.get(cur)?.manager_id ?? null) above.add(cur);
  for (const m of memberIds) {
    const e = byId.get(m);
    if (!e || e.status !== "active" || !visible(m)) return invalid(c, { memberIds: "not_found" });
    if (m === id || above.has(m)) return invalid(c, { memberIds: "invalid_choice" });
  }
  if (memberIds.length && lead.dotted_manager_id && memberIds.includes(lead.dotted_manager_id)) return invalid(c, { memberIds: "invalid_choice" });
  const before = results.filter((e) => e.dotted_manager_id === id).map((e) => e.id);
  const list = memberIds.map((x) => `'${x}'`).join(", ");
  const removed = before.filter((x) => !memberIds.includes(x));
  const stmts = [
    // Requests a removed rep left with the dotted manager go back to that rep's own manager.
    ...(removed.length ? [db.prepare(
      `UPDATE approval_requests SET approver_employee_id = (SELECT e.manager_id FROM employees e WHERE e.id = approval_requests.requester_employee_id)
        WHERE company_id = ? AND approver_employee_id = ? AND status = 'pending' AND requester_employee_id IN (${removed.map((x) => `'${x}'`).join(", ")})`,
    ).bind(co, id)] : []),
    db.prepare(`UPDATE employees SET dotted_manager_id = NULL WHERE company_id = ? AND dotted_manager_id = ? ${memberIds.length ? `AND id NOT IN (${list})` : ""}`).bind(co, id),
    ...(memberIds.length ? [db.prepare(`UPDATE employees SET dotted_manager_id = ? WHERE company_id = ? AND id IN (${list})`).bind(id, co)] : []),
  ];
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "employees", entityId: id, action: "update", before: { dottedTeam: before }, after: { dottedTeam: memberIds } });
  return fail ?? c.json({ ok: true, members: memberIds.length });
});

/**
 * Someone leaves: their direct reports and pending approvals move up to their
 * manager, their rep record stops taking new bricks, and their login (unless
 * it is an owner's) is switched off. All in one batch.
 */
hr.post("/employees/:id/leave", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const body = await readJson(c);
  const date = v.date()(body?.leftDate);
  if (!date.ok) return invalid(c, { leftDate: date.error });
  const emp = await db.prepare("SELECT * FROM employees WHERE company_id = ? AND id = ?").bind(co, id).first<{ status: string; manager_id: string | null; user_id: string | null }>();
  if (!emp) return c.json({ error: "not_found" }, 404);
  if (emp.status === "left") return invalid(c, { leftDate: "already_left" });
  if (emp.user_id) {
    const m = await db.prepare("SELECT role FROM memberships WHERE company_id = ? AND user_id = ?").bind(co, emp.user_id).first<{ role: string }>();
    if (m?.role === "owner") return invalid(c, { leftDate: "is_owner" });
  }
  const stmts = [
    db.prepare("UPDATE employees SET manager_id = ? WHERE company_id = ? AND manager_id = ?").bind(emp.manager_id, co, id),
    // The reps they led on a dotted line go back to their own managers.
    db.prepare("UPDATE employees SET dotted_manager_id = NULL WHERE company_id = ? AND dotted_manager_id = ?").bind(co, id),
    db.prepare("UPDATE employees SET dotted_manager_id = NULL WHERE company_id = ? AND id = ?").bind(co, id),
    db.prepare("UPDATE approval_requests SET approver_employee_id = ? WHERE company_id = ? AND approver_employee_id = ? AND status = 'pending'").bind(emp.manager_id, co, id),
    db.prepare("UPDATE employees SET status = 'left', left_date = ? WHERE company_id = ? AND id = ?").bind(date.value, co, id),
    db.prepare("UPDATE reps SET active = 0 WHERE company_id = ? AND employee_id = ?").bind(co, id),
    // Their seat on the sales map falls vacant: region, country, and the areas they covered (from the day they left).
    db.prepare("UPDATE regions SET manager_employee_id = NULL WHERE company_id = ? AND manager_employee_id = ?").bind(co, id),
    db.prepare("UPDATE companies SET sales_head_employee_id = NULL WHERE id = ? AND sales_head_employee_id = ?").bind(co, id),
    db.prepare(
      `UPDATE rep_brick_assignments SET valid_to = MAX(valid_from, ?1)
        WHERE company_id = ?2 AND (valid_to IS NULL OR valid_to > ?1)
          AND rep_id IN (SELECT id FROM reps WHERE company_id = ?2 AND employee_id = ?3)`,
    ).bind(date.value, co, id),
    ...(emp.user_id ? [db.prepare("UPDATE memberships SET active = 0 WHERE company_id = ? AND user_id = ? AND role <> 'owner'").bind(co, emp.user_id)] : []),
  ];
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "employees", entityId: id, action: "update", before: emp, after: { status: "left", leftDate: date.value } });
  return fail ?? c.json({ ok: true });
});

hr.post("/employees/:id/rehire", hrAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const emp = await db.prepare("SELECT status FROM employees WHERE company_id = ? AND id = ?").bind(co, id).first<{ status: string }>();
  if (!emp) return c.json({ error: "not_found" }, 404);
  const fail = await save(
    c,
    [
      db.prepare("UPDATE employees SET status = 'active', left_date = NULL WHERE company_id = ? AND id = ?").bind(co, id),
      db.prepare("UPDATE reps SET active = 1 WHERE company_id = ? AND employee_id = ?").bind(co, id),
    ],
    { companyId: co, userId: c.get("user").id, entity: "employees", entityId: id, action: "update", before: emp, after: { status: "active" } },
  );
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Approvals ─────────────────────────

// Inbox: what I decide (as the manager, or as owner for requests with nobody above).
// Sent: what I asked for.
hr.get("/approvals", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const me = await employeeOfUser(db, co, c.get("user").id);
  const box = c.req.query("box") === "sent" ? "sent" : "inbox";
  const isOwner = c.get("role") === "owner";
  // Requests waiting on a dotted-line manager are also open to the solid-line managers above the requester.
  const overseen = box === "inbox" ? await overseenByMe(db, co, me) : [];
  const ids = overseen.map((x) => `'${x.replace(/'/g, "''")}'`).join(", ");
  const dotted = overseen.length ? `OR (a.requester_employee_id IN (${ids}) AND a.approver_employee_id = re.dotted_manager_id)` : "";
  const where =
    box === "sent"
      ? "a.requested_by = ?2 AND ?3 = ?3" // ?3 unused here, but D1 refuses unused bindings
      : `a.status = 'pending' AND (a.approver_employee_id = ?3 ${isOwner ? "OR a.approver_employee_id IS NULL" : ""} ${dotted})`;
  const { results } = await db
    .prepare(
      `SELECT a.id, a.kind, a.entity_id AS entityId, a.summary, a.amount, a.status, a.note, a.created_at AS createdAt,
              a.decided_at AS decidedAt, re.full_name AS requester, ap.full_name AS approver, du.full_name AS decidedBy
         FROM approval_requests a
         LEFT JOIN employees re ON re.id = a.requester_employee_id
         LEFT JOIN employees ap ON ap.id = a.approver_employee_id
         LEFT JOIN users du ON du.id = a.decided_by
        WHERE a.company_id = ?1 AND ${where}
        ORDER BY a.created_at DESC LIMIT 200`,
    )
    .bind(co, c.get("user").id, me ?? "")
    .all();
  return c.json(results);
});

hr.post("/approvals/:id/decide", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const decision = body?.decision === "approved" || body?.decision === "rejected" ? body.decision : null;
  if (!decision) return invalid(c, { decision: "invalid_choice" });
  const note = body?.note == null || body.note === "" ? null : str(body.note, 500);
  if (body?.note && !note) return invalid(c, { note: "too_long" });
  const req = await db.prepare("SELECT * FROM approval_requests WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<ApprovalRow>();
  if (!req) return c.json({ error: "not_found" }, 404);
  if (req.status !== "pending") return c.json({ error: "conflict", detail: "already_decided" }, 409);
  const me = await employeeOfUser(db, co, c.get("user").id);
  // The approver decides (or a solid-line manager over a dotted one); the owner may decide any request.
  const allowed = c.get("role") === "owner" || (await mayDecide(db, co, me, req));
  if (!allowed) return c.json({ error: "forbidden" }, 403);
  const at = new Date().toISOString();
  const stmts = [
    db
      .prepare("UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'")
      .bind(decision, c.get("user").id, at, note, req.id),
    ...((await HANDLERS[req.kind]?.(db, req, decision, { note, userId: c.get("user").id, at })) ?? []),
  ];
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "approval_requests", entityId: req.id, action: "approve", after: { decision, note } });
  return fail ?? c.json({ ok: true });
});
