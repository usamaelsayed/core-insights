import { createMiddleware } from "hono/factory";
import type { AppEnv, Role } from "../types";

/** Allows the request only when the member's role in this company is one of `roles`. */
export const requireRole = (...roles: Role[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!roles.includes(c.get("role"))) return c.json({ error: "forbidden" }, 403);
    await next();
  });

/** One audit_log row as a prepared statement, to run inside the same batch as the change. */
export function auditStmt(
  db: D1Database,
  a: { companyId: string; userId: string; entity: string; entityId: string; action: string; before?: unknown; after?: unknown },
) {
  return db
    .prepare(
      "INSERT INTO audit_log (company_id, user_id, entity, entity_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      a.companyId,
      a.userId,
      a.entity,
      a.entityId,
      a.action,
      a.before === undefined ? null : JSON.stringify(a.before),
      a.after === undefined ? null : JSON.stringify(a.after),
    );
}
