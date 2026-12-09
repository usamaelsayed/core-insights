import type { Context, Next } from "hono";
import type { AppEnv } from "../types";

/**
 * What the current member may see, worked out once per request.
 *
 * People on the sales line (reps and sales managers) see only their own part
 * of the company:
 *   - themselves and everyone below them in the org chart, including the reps
 *     they lead as a dotted-line manager (and anyone below those);
 *   - the areas covered today by any of those people;
 *   - every area in a region run by any of those people. An area with no rep
 *     is therefore followed by its region manager (dotted line).
 *   - Whoever has the sales head inside their reach sees everything, so a
 *     region with no manager is followed by the sales head.
 * Everyone else (owner, accountant, warehouse, viewer) sees the whole company,
 * and so does a sales manager whose login is not linked to an employee yet.
 * A rep login without an employee falls back to the areas of its rep record.
 */
export type Scope = { bricks: string[] | null; employees: string[] | null };

export async function loadScope(c: Context<AppEnv>, next: Next) {
  c.set("scope", await computeScope(c));
  await next();
}

async function computeScope(c: Context<AppEnv>): Promise<Scope> {
  const role = c.get("role");
  if (role !== "rep" && role !== "sales_manager") return { bricks: null, employees: null };
  const db = c.env.DB;
  const co = c.get("companyId");
  const today = new Date().toISOString().slice(0, 10);

  const me = await db
    .prepare(
      `SELECT id FROM employees WHERE company_id = ?1 AND status = 'active'
          AND (user_id = ?2 OR id = (SELECT employee_id FROM reps WHERE company_id = ?1 AND id = ?3))
        LIMIT 1`,
    )
    .bind(co, c.get("user").id, c.get("repId") ?? "")
    .first<{ id: string }>();

  if (!me) {
    if (role === "sales_manager") return { bricks: null, employees: null };
    const { results } = await db
      .prepare("SELECT brick_id FROM rep_brick_assignments WHERE company_id = ? AND rep_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)")
      .bind(co, c.get("repId") ?? "", today, today)
      .all<{ brick_id: string }>();
    return { bricks: results.map((r) => r.brick_id), employees: [] };
  }

  const [emps, head, regionBricks, covered] = await db.batch([
    db.prepare("SELECT id, manager_id, dotted_manager_id FROM employees WHERE company_id = ? AND status = 'active'").bind(co),
    db.prepare("SELECT sales_head_employee_id AS id FROM companies WHERE id = ?").bind(co),
    db.prepare(
      `SELECT b.id AS brick, g.manager_employee_id AS manager FROM bricks b
         JOIN territories t ON t.id = b.territory_id JOIN regions g ON g.id = t.region_id
        WHERE b.company_id = ? AND g.manager_employee_id IS NOT NULL`,
    ).bind(co),
    db.prepare(
      `SELECT a.brick_id AS brick, r.employee_id AS emp FROM rep_brick_assignments a JOIN reps r ON r.id = a.rep_id
        WHERE a.company_id = ?1 AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2) AND r.employee_id IS NOT NULL`,
    ).bind(co, today),
  ]);

  // Me and everyone below me.
  const children = new Map<string, string[]>();
  const link = (up: string, id: string) => {
    if (!children.has(up)) children.set(up, []);
    children.get(up)!.push(id);
  };
  for (const e of emps.results as { id: string; manager_id: string | null; dotted_manager_id: string | null }[]) {
    if (e.manager_id) link(e.manager_id, e.id);
    if (e.dotted_manager_id && e.dotted_manager_id !== e.manager_id) link(e.dotted_manager_id, e.id);
  }
  const reach = new Set<string>([me.id]);
  const queue = [me.id];
  while (queue.length) for (const k of children.get(queue.pop()!) ?? []) if (!reach.has(k)) { reach.add(k); queue.push(k); }

  const headId = (head.results[0] as { id: string | null } | undefined)?.id;
  if (headId && reach.has(headId)) return { bricks: null, employees: null };

  const bricks = new Set<string>();
  for (const x of regionBricks.results as { brick: string; manager: string }[]) if (reach.has(x.manager)) bricks.add(x.brick);
  for (const x of covered.results as { brick: string; emp: string }[]) if (reach.has(x.emp)) bricks.add(x.brick);
  return { bricks: [...bricks], employees: [...reach] };
}

/** True when the member sees only part of the company. */
export const isLimited = (c: Context<AppEnv>) => c.get("scope")?.bricks != null;

const list = (ids: string[]) => ids.map((id) => `'${id.replace(/'/g, "''")}'`).join(", ");

/**
 * Which customers the current member may see, as a SQL condition on a
 * customers alias (ids are inlined: D1 allows only 100 bound parameters and
 * some reports repeat the condition several times).
 */
export function customerScope(c: Context<AppEnv>, alias = "cu"): { sql: string; params: (string | number)[] } {
  const bricks = c.get("scope")?.bricks;
  if (bricks == null) return { sql: "1 = 1", params: [] };
  if (!bricks.length) return { sql: "0 = 1", params: [] };
  return { sql: `${alias}.brick_id IN (${list(bricks)})`, params: [] };
}

/** Which employees the current member may see, as a SQL condition on an employees alias. */
export function employeeScope(c: Context<AppEnv>, alias = "e"): string {
  const emps = c.get("scope")?.employees;
  if (emps == null) return "1 = 1";
  if (!emps.length) return "0 = 1";
  return `${alias}.id IN (${list(emps)})`;
}

/** Reps, and managers who see only part of the company, do not see costs or profit. */
export const canSeeCost = (c: Context<AppEnv>) => c.get("role") !== "rep" && !isLimited(c);

export const isoDate = (v: string | undefined, fallback: string) =>
  v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback;
