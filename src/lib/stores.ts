import type { Context } from "hono";
import type { AppEnv } from "../types";

// Stock locations. The main and in-transit stores have fixed ids per company.
export const mainStore = (co: string) => `main-${co}`;
export const transitStore = (co: string) => `transit-${co}`;

export type Store = { id: string; name: string; kind: "main" | "branch" | "rep" | "transit"; rep_id: string | null; active: number; employee_id: string | null };

/** Makes sure every active rep has a store (the goods that rep holds). */
export const ensureRepStores = (db: D1Database, co: string) =>
  db
    .prepare(
      `INSERT INTO stores (id, company_id, name, kind, rep_id)
       SELECT lower(hex(randomblob(16))), r.company_id, r.name, 'rep', r.id FROM reps r
        WHERE r.company_id = ?1 AND r.active = 1
          AND NOT EXISTS (SELECT 1 FROM stores s WHERE s.company_id = ?1 AND s.rep_id = r.id)`,
    )
    .bind(co)
    .run();

/** One store of this company (a rep store carries the rep's current name). */
export async function loadStore(db: D1Database, co: string, id: unknown): Promise<Store | null> {
  if (typeof id !== "string" || !id) return null;
  return db
    .prepare(
      `SELECT s.id, COALESCE(r.name, s.name) AS name, s.kind, s.rep_id, s.active, r.employee_id
         FROM stores s LEFT JOIN reps r ON r.id = s.rep_id WHERE s.company_id = ? AND s.id = ?`,
    )
    .bind(co, id)
    .first<Store>();
}

/** A store the member may move stock in or out of (a limited manager: only their own team's rep stores). */
export function storeInReach(c: Context<AppEnv>, s: Store) {
  if (s.kind !== "rep") return true;
  const emps = c.get("scope")?.employees;
  return emps == null || (!!s.employee_id && emps.includes(s.employee_id));
}

/** The store an entry screen posts from or into: the one asked for, or the main store. */
export async function postingStore(c: Context<AppEnv>, id: unknown, kinds: Store["kind"][]) {
  const co = c.get("companyId");
  const s = await loadStore(c.env.DB, co, id == null || id === "" ? mainStore(co) : id);
  if (!s || !s.active || !kinds.includes(s.kind) || !storeInReach(c, s)) return null;
  return s;
}

/** Sellable stock of one store, per batch (in stock only). */
export const storeBatchesSql = `
  SELECT b.id AS batch_id, b.product_id, b.batch_no, b.expiry_date, b.unit_cost, b.sale_price, ss.on_hand
    FROM v_store_stock ss JOIN batches b ON b.id = ss.batch_id
   WHERE ss.company_id = ?1 AND ss.store_id = ?2 AND ss.on_hand > 0`;
