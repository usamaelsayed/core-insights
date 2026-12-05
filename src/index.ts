import { Hono } from "hono";
import { readSession } from "./auth/session";
import { auth } from "./routes/auth";
import { importRoute } from "./routes/import";
import { members } from "./routes/members";
import type { AppEnv, Role } from "./types";

export type { Env } from "./types";

const app = new Hono<AppEnv>();

// CSRF protection: every state-changing API call must send JSON. A browser on
// another site cannot send application/json cross-origin without a CORS
// preflight, which this API never approves. Combined with SameSite=Lax cookies.
app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const type = c.req.header("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/json")) {
      return c.json({ error: "unsupported_media_type" }, 415);
    }
  }
  await next();
});

app.get("/api/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table'").first<{
    tables: number;
  }>();
  return c.json({ ok: true, tables: row?.tables ?? 0 });
});

app.route("/api/auth", auth);

// Every company-scoped route goes under /api/c/:companyId.
// D1 has no row-level security, so this guard plus "WHERE company_id = ?" on
// every query is what keeps companies apart.
const scoped = new Hono<AppEnv>();

scoped.use("*", async (c, next) => {
  const user = await readSession(c, c.env.DB);
  if (!user) return c.json({ error: "unauthorized" }, 401);

  const companyId = c.req.param("companyId");
  const m = await c.env.DB.prepare(
    "SELECT role, rep_id FROM memberships WHERE company_id = ? AND user_id = ? AND active = 1",
  )
    .bind(companyId, user.id)
    .first<{ role: Role; rep_id: string | null }>();
  // Same answer whether the company does not exist or the user is not in it.
  if (!companyId || !m) return c.json({ error: "forbidden" }, 403);

  c.set("user", user);
  c.set("companyId", companyId);
  c.set("role", m.role);
  c.set("repId", m.rep_id);
  await next();
});

// Customers: reps only see customers in bricks they currently cover.
scoped.get("/customers", async (c) => {
  const companyId = c.get("companyId");
  const today = new Date().toISOString().slice(0, 10);
  const stmt =
    c.get("role") === "rep"
      ? c.env.DB.prepare(
          `SELECT cu.* FROM customers cu
           JOIN rep_brick_assignments a
             ON a.company_id = cu.company_id AND a.brick_id = cu.brick_id
          WHERE cu.company_id = ? AND a.rep_id = ?
            AND a.valid_from <= ? AND (a.valid_to IS NULL OR a.valid_to >= ?)
          ORDER BY cu.name`,
        ).bind(companyId, c.get("repId"), today, today)
      : c.env.DB.prepare("SELECT * FROM customers WHERE company_id = ? ORDER BY name").bind(companyId);
  const { results } = await stmt.all();
  return c.json(results);
});

scoped.route("/", members);
scoped.route("/", importRoute);

app.route("/api/c/:companyId", scoped);

export default app;
