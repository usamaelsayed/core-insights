import { Hono } from "hono";
import { runImport } from "../import/run";
import type { ImportPayload } from "../import/types";
import { requireRole } from "../lib/guard";
import type { AppEnv } from "../types";

// POST /api/c/:companyId/import          writes (only into an empty company)
// POST /api/c/:companyId/import?dryRun=1 validates and reports, writes nothing
export const importRoute = new Hono<AppEnv>();

importRoute.post("/import", requireRole("owner"), async (c) => {
  let payload: ImportPayload;
  try {
    payload = await c.req.json<ImportPayload>();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const dryRun = c.req.query("dryRun") === "1";
  const report = await runImport(c.env.DB, c.get("companyId"), c.get("user").id, payload, dryRun);
  return c.json(report, report.ok ? (dryRun ? 200 : 201) : 422);
});
