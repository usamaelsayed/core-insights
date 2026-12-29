// The shared approvals engine. Any module (leave, advances, expenses, bonuses)
// opens a request with `openApproval`; it goes to the requester's manager in
// the org chart, skipping anyone who has left, and to the owner when there is
// nobody above. Modules register what happens on approve/reject in HANDLERS.

export type ApprovalRow = {
  id: string;
  company_id: string;
  kind: string;
  entity_id: string | null;
  status: string;
  requester_employee_id: string | null;
  approver_employee_id: string | null;
};

export type DecideContext = { note: string | null; userId: string; at: string };
/** May look things up first (a multi-step chain opens its next step), then returns statements for the decision batch. */
type Handler = (db: D1Database, req: ApprovalRow, decision: "approved" | "rejected", ctx: DecideContext) => D1PreparedStatement[] | Promise<D1PreparedStatement[]>;

/** What each kind does when decided, run in the same batch as the decision. Filled by the NAS modules. */
export const HANDLERS: Record<string, Handler> = {};

/**
 * The employee who decides for `employeeId`: their dotted-line manager when they
 * have an active one, else the first active manager above them, or null for the owner.
 * `solidOnly` skips the dotted-line manager: requests for money go to the direct manager.
 */
export async function approverFor(db: D1Database, companyId: string, employeeId: string | null, solidOnly = false): Promise<string | null> {
  if (!employeeId) return null;
  const { results } = await db
    .prepare("SELECT id, manager_id, dotted_manager_id, status FROM employees WHERE company_id = ?")
    .bind(companyId)
    .all<{ id: string; manager_id: string | null; dotted_manager_id: string | null; status: string }>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const dotted = solidOnly ? null : activeDotted(byId, employeeId);
  if (dotted) return dotted;
  let cur = byId.get(employeeId)?.manager_id ?? null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const e = byId.get(cur);
    if (!e) return null;
    if (e.status === "active") return e.id;
    cur = e.manager_id;
  }
  return null;
}

/** The employee record linked to this login in this company, if any. */
export async function employeeOfUser(db: D1Database, companyId: string, userId: string) {
  const row = await db
    .prepare("SELECT id FROM employees WHERE company_id = ? AND user_id = ?")
    .bind(companyId, userId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** Statement that opens a request; run it in the same batch as the row it is about. */
export async function openApproval(
  db: D1Database,
  a: { companyId: string; kind: string; entityId: string | null; summary: string; amount?: number | null; requesterEmployeeId: string | null; requestedBy: string; approverEmployeeId?: string | null },
) {
  const id = crypto.randomUUID();
  // A module may name the approver itself (null = the owner); otherwise the direct manager.
  const approver = a.approverEmployeeId !== undefined ? a.approverEmployeeId : await approverFor(db, a.companyId, a.requesterEmployeeId);
  const stmt = db
    .prepare(
      `INSERT INTO approval_requests (id, company_id, kind, entity_id, summary, amount, requester_employee_id, requested_by, approver_employee_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, a.companyId, a.kind, a.entityId, a.summary, a.amount ?? null, a.requesterEmployeeId, a.requestedBy, approver);
  return { id, approver, stmt };
}

type Emp = { id: string; manager_id: string | null; dotted_manager_id: string | null; status: string };

/** The active dotted-line manager of an employee, if any. */
export function activeDotted(byId: Map<string, Emp>, employeeId: string): string | null {
  const d = byId.get(employeeId)?.dotted_manager_id;
  return d && d !== employeeId && byId.get(d)?.status === "active" ? d : null;
}

/**
 * Employees whose requests sit with their dotted-line manager while `me` is
 * above them on the solid line: `me` may decide those too ("dotted, then the manager").
 */
export async function overseenByMe(db: D1Database, companyId: string, me: string | null): Promise<string[]> {
  if (!me) return [];
  const { results } = await db
    .prepare("SELECT id, manager_id, dotted_manager_id, status FROM employees WHERE company_id = ?")
    .bind(companyId)
    .all<Emp>();
  const byId = new Map(results.map((e) => [e.id, e]));
  const out: string[] = [];
  for (const e of results) {
    if (!e.dotted_manager_id || e.dotted_manager_id === me) continue;
    const seen = new Set<string>();
    for (let cur = e.manager_id; cur && !seen.has(cur); cur = byId.get(cur)?.manager_id ?? null) {
      seen.add(cur);
      if (cur === me) {
        out.push(e.id);
        break;
      }
    }
  }
  return out;
}

/** True when `me` may decide this request: its approver, or above the requester on the solid line while it waits on their dotted manager. */
export async function mayDecide(db: D1Database, companyId: string, me: string | null, req: { approver_employee_id: string | null; requester_employee_id: string | null }) {
  if (!me) return false;
  if (req.approver_employee_id === me) return true;
  if (!req.requester_employee_id || !req.approver_employee_id) return false;
  const r = await db.prepare("SELECT dotted_manager_id FROM employees WHERE company_id = ? AND id = ?").bind(companyId, req.requester_employee_id).first<{ dotted_manager_id: string | null }>();
  if (r?.dotted_manager_id !== req.approver_employee_id) return false;
  return (await overseenByMe(db, companyId, me)).includes(req.requester_employee_id);
}
