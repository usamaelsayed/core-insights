import type { Context } from "hono";
import type { AppEnv } from "../types";

/**
 * Which customers the current member may see. Reps see only customers in the
 * bricks they cover today; everyone else sees the whole company.
 * Returns a SQL condition on a customers alias plus its parameters.
 */
export function customerScope(c: Context<AppEnv>, alias = "cu"): { sql: string; params: (string | number)[] } {
  if (c.get("role") !== "rep") return { sql: "1 = 1", params: [] };
  const today = new Date().toISOString().slice(0, 10);
  return {
    sql: `${alias}.brick_id IN (SELECT a.brick_id FROM rep_brick_assignments a
            WHERE a.company_id = ${alias}.company_id AND a.rep_id = ?
              AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to >= ?))`,
    params: [c.get("repId") ?? "", today, today],
  };
}

/** Reps do not see costs or profit (PRD personas). */
export const canSeeCost = (c: Context<AppEnv>) => c.get("role") !== "rep";

export const isoDate = (v: string | undefined, fallback: string) =>
  v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback;
