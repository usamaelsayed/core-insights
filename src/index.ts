import { Hono } from "hono";

export type Env = { DB: D1Database };

type Role = "owner" | "accountant" | "sales_manager" | "rep" | "warehouse" | "viewer";
type Vars = { companyId: string; role: Role; repId: string | null };

const app = new Hono<{ Bindings: Env; Variables: Vars }>();

app.get("/api/health", async (c) => {
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table'").first<{
    tables: number;
  }>();
  return c.json({ ok: true, tables: row?.tables ?? 0 });
});

// Every company-scoped route goes under /api/c/:companyId.
// D1 has no row-level security, so this guard plus "WHERE company_id = ?" on
// every query is what keeps companies apart.
// TODO(auth): replace the x-user-id header with a real session lookup.
const scoped = new Hono<{ Bindings: Env; Variables: Vars }>();

scoped.use("*", async (c, next) => {
  const companyId = c.req.param("companyId");
  const userId = c.req.header("x-user-id");
  if (!companyId || !userId) return c.json({ error: "unauthorized" }, 401);

  const m = await c.env.DB.prepare(
    "SELECT role, rep_id FROM memberships WHERE company_id = ? AND user_id = ? AND active = 1",
  )
    .bind(companyId, userId)
    .first<{ role: Role; rep_id: string | null }>();
  if (!m) return c.json({ error: "forbidden" }, 403);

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

app.route("/api/c/:companyId", scoped);

export default app;
