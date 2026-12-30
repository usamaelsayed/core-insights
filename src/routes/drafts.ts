import { Hono, type Context, type Next } from "hono";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

// Unfinished forms, saved while they are typed. Each person sees only their own.
// Not in the audit log: a draft is not a document and changes nothing.
export const drafts = new Hono<AppEnv>();

const KINDS = ["invoice", "sample", "receipt", "stock_in", "return", "transfer", "adjustment", "delivery_note",
  "visit", "customer", "doctor", "activity", "leave", "allowance", "advance", "cash", "cash_move", "supplier", "supplier_bill", "supplier_payment", "product", "employee", "target"];
const ID = /^[0-9a-f-]{36}$/;
const MAX_DATA = 200_000;
const MAX_DRAFTS = 100;

drafts.get("/drafts", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, kind, ref_id AS refId, title, updated_at AS updatedAt FROM drafts WHERE company_id = ? AND user_id = ? ORDER BY updated_at DESC",
  ).bind(c.get("companyId"), c.get("user").id).all();
  return c.json(results);
});

drafts.get("/drafts/:id", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT id, kind, ref_id AS refId, title, data, updated_at AS updatedAt FROM drafts WHERE company_id = ? AND user_id = ? AND id = ?",
  ).bind(c.get("companyId"), c.get("user").id, c.req.param("id")).first<{ data: string }>();
  return row ? c.json({ ...row, data: JSON.parse(row.data) }) : c.json({ error: "not_found" }, 404);
});

/** Body: { create, kind, refId, title, data }. Without `create`, a draft that is gone (posted or deleted elsewhere) is not made again. */
drafts.put("/drafts/:id", async (c) => {
  const db = c.env.DB;
  const own = [c.get("companyId"), c.get("user").id] as const;
  const id = c.req.param("id");
  const b = await readJson(c);
  const data = b?.data && typeof b.data === "object" ? JSON.stringify(b.data) : "";
  const title = typeof b?.title === "string" ? b.title.slice(0, 200) : "";
  if (!ID.test(id) || !data || data.length > MAX_DATA) return c.json({ error: "invalid" }, 400);
  const at = new Date().toISOString();
  const upd = await db.prepare("UPDATE drafts SET title = ?, data = ?, updated_at = ? WHERE company_id = ? AND user_id = ? AND id = ?").bind(title, data, at, ...own, id).run();
  if (upd.meta.changes) return c.json({ updatedAt: at });
  if (b?.create !== true) return c.json({ error: "not_found" }, 404);
  const kind = b.kind;
  const refId = b.refId == null ? null : b.refId;
  if (typeof kind !== "string" || !KINDS.includes(kind) || (refId !== null && (typeof refId !== "string" || refId.length > 64))) return c.json({ error: "invalid" }, 400);
  const ins = await db.prepare(
    `INSERT INTO drafts (id, company_id, user_id, kind, ref_id, title, data, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8 WHERE (SELECT COUNT(*) FROM drafts WHERE company_id = ?2 AND user_id = ?3) < ${MAX_DRAFTS}
     ON CONFLICT (id) DO NOTHING`,
  ).bind(id, ...own, kind, refId, title, data, at).run();
  return ins.meta.changes ? c.json({ updatedAt: at }, 201) : c.json({ error: "too_many" }, 409);
});

drafts.delete("/drafts/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM drafts WHERE company_id = ? AND user_id = ? AND id = ?").bind(c.get("companyId"), c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});

/**
 * Posting from a draft (header x-draft): the draft goes with it. If the draft is already
 * gone, it was posted before (the answer may have been lost on the way), so it is refused
 * rather than posted twice.
 */
export async function postedDraft(c: Context<AppEnv>, next: Next) {
  const id = c.req.header("x-draft");
  if (!id || c.req.method === "GET" || c.req.query("dryRun") === "1") return next();
  const own = [c.get("companyId"), c.get("user").id, id] as const;
  const db = c.env.DB;
  const claim = "company_id = ? AND user_id = ? AND id = ?";
  if (!(await db.prepare(`SELECT 1 FROM drafts WHERE ${claim}`).bind(...own).first())) {
    return c.json({ error: "invalid", problems: [{ code: "draft_done" }], fields: { _: "draft_done" } }, 409);
  }
  await next();
  if (c.res.status < 400) {
    const gone = db.prepare(`DELETE FROM drafts WHERE ${claim}`).bind(...own).run();
    c.executionCtx.waitUntil(gone);
    await gone;
  }
}
