import { Hono } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

// Printouts: the company stamp and the letterhead every printed page sits on.
export const print = new Hono<AppEnv>();

const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const LIMIT = { stamp: 400_000, letterhead: 1_600_000 }; // characters of base64

print.get("/print-assets", async (c) => {
  const row = await c.env.DB.prepare("SELECT stamp, letterhead, top_mm AS topMm, bottom_mm AS bottomMm FROM print_assets WHERE company_id = ?")
    .bind(c.get("companyId")).first();
  return c.json(row ?? { stamp: null, letterhead: null, topMm: 40, bottomMm: 30 });
});

print.patch("/print-assets", requireRole("owner"), async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const errors: Record<string, string> = {};
  const values: Record<string, string | number | null> = {};
  for (const k of ["stamp", "letterhead"] as const) {
    if (!body || !(k in body)) continue;
    const x = body[k];
    if (x == null || x === "") values[k] = null;
    else if (typeof x !== "string" || !IMAGE.test(x)) errors[k] = "invalid";
    else if (x.length > LIMIT[k]) errors[k] = "too_large";
    else values[k] = x;
  }
  for (const [k, col] of [["topMm", "top_mm"], ["bottomMm", "bottom_mm"]] as const) {
    if (!body || !(k in body)) continue;
    const x = body[k];
    if (typeof x !== "number" || !Number.isInteger(x) || x < 0 || x > 120) errors[k] = "invalid_number";
    else values[col] = x;
  }
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);
  const cols = Object.keys(values);
  if (!cols.length) return c.json({ ok: true });
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      `INSERT INTO print_assets (company_id, ${cols.join(", ")}, updated_by, updated_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?)
       ON CONFLICT (company_id) DO UPDATE SET ${cols.map((k) => `${k} = excluded.${k}`).join(", ")}, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(co, ...cols.map((k) => values[k]), c.get("user").id, now),
    auditStmt(db, {
      companyId: co, userId: c.get("user").id, entity: "print_assets", entityId: co, action: "update",
      after: Object.fromEntries(cols.map((k) => [k, typeof values[k] === "string" ? "(image)" : values[k]])),
    }),
  ]);
  return c.json({ ok: true });
});
