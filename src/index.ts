import { drafts, postedDraft } from "./routes/drafts";
import { Hono } from "hono";
import { myEmployee } from "./routes/nas";
import { targets } from "./routes/targets";
import { delivery } from "./routes/delivery";
import { readSession } from "./auth/session";
import { auth } from "./routes/auth";
import { brand, brandForHost, normalHost } from "./routes/brand";
import { print } from "./routes/print";
import { androidAppForHost, assetLinks } from "./lib/android";
import { hr } from "./routes/hr";
import { notifications } from "./routes/notifications";
import { flushApprovals, morningRound } from "./lib/notify";
import { importRoute } from "./routes/import";
import { masters } from "./routes/masters";
import { members } from "./routes/members";
import { money } from "./routes/money";
import { activities } from "./routes/activities";
import { crmReports } from "./routes/crmReports";
import { crm } from "./routes/crm";
import { nas } from "./routes/nas";
import { posting } from "./routes/posting";
import { insights } from "./routes/insights";
import { reports } from "./routes/reports";
import { reset } from "./routes/reset";
import { sales } from "./routes/sales";
import { stock } from "./routes/stock";
import { stores } from "./routes/stores";
import type { AppEnv, Env, Role } from "./types";
import { isLimited, loadScope } from "./lib/scope";

export type { Env } from "./types";

const app = new Hono<AppEnv>();

// Browser security headers on everything the Worker answers (the screens get
// the same from web/public/_headers). API answers are never cached.
app.use("*", async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (c.req.path.startsWith("/api/") && !h.has("cache-control")) h.set("Cache-Control", "no-store");
});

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

// The brand for the domain the browser is on (white label), shown before sign-in,
// with the Android app's download link when that domain has one.
app.get("/api/brand", async (c) => {
  const b = (await brandForHost(c.env.DB, c.req.header("host"))) ?? {};
  const android = androidAppForHost(normalHost(c.req.header("host") ?? ""));
  return c.json(android?.apk ? { ...b, apk: android.apk } : b);
});

// Tells Android that this domain's app may open it full-screen (no browser bar).
app.get("/.well-known/assetlinks.json", (c) => {
  const android = androidAppForHost(normalHost(c.req.header("host") ?? ""));
  c.header("cache-control", "public, max-age=3600");
  return c.json(android ? assetLinks(android) : []);
});

// The installable app's manifest, named after the brand of the domain it is installed from.
app.get("/api/manifest", async (c) => {
  const b = (await brandForHost(c.env.DB, c.req.header("host"))) as { name?: string; color?: string | null } | null;
  const color = b?.color || "#0f5f5c";
  c.header("content-type", "application/manifest+json");
  c.header("cache-control", "public, max-age=3600");
  return c.body(JSON.stringify({
    name: b?.name || "Core Insights",
    // Short brand names stay whole; long ones keep their first word.
    short_name: (b?.name || "Core Insights").length <= 15 ? b?.name || "Core Insights" : (b?.name as string).split(" ")[0],
    // Fixed identity (same as the start URL phones already installed with).
    id: "/?source=app",
    start_url: "/?source=app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    dir: "rtl",
    lang: "ar",
    background_color: "#f4f6f7",
    theme_color: color,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }));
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
scoped.use("*", loadScope);

// Medical reps get only what their screens use: visits (CRM), their own HR
// requests, approvals, the goods they hold (my-stock), their area's numbers and the home page. Everything
// else (cash, stock, invoices, prices, settings, people) is closed to them on
// the server, not just hidden in the menu.
const REP_API = [/^\/crm\//, /^\/nas\/(me|leave|allowances|advances|requests\/[^/]+\/[^/]+\/cancel)/, /^\/approvals/, /^\/my-scope$/, /^\/area-numbers$/, /^\/dashboard$/, /^\/my-stock(\/|$)/, /^\/targets(\/|$)/, /^\/notifications(\/|$)/, /^\/push(\/|$)/, /^\/drafts(\/|$)/];
scoped.use("*", async (c, next) => {
  if (c.get("role") === "rep") {
    const rest = c.req.path.replace(/^\/api\/c\/[^/]+/, "");
    if (!REP_API.some((r) => r.test(rest))) return c.json({ error: "forbidden" }, 403);
  }
  await next();
});

// After any change: tell approvers about new requests and requesters about decisions, without holding up the answer.
scoped.use("*", async (c, next) => {
  await next();
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.res.status < 400 && !/\/drafts\/[^/]+$/.test(c.req.path)) {
    c.executionCtx.waitUntil(flushApprovals(c.env, c.get("companyId")).catch((e) => console.error("notify", String(e))));
  }
});

scoped.use("*", postedDraft);

/** What part of the company the current member sees (the screens hide what is out of reach). */
scoped.get("/my-scope", async (c) => {
  // dottedTeam: how many reps this login leads on a dotted line (a rep login then gets the team screens).
  const row = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM employees x JOIN employees me ON me.id = x.dotted_manager_id
      WHERE x.company_id = ?1 AND x.status = 'active' AND me.status = 'active' AND me.user_id = ?2`,
  ).bind(c.get("companyId"), c.get("user").id).first<{ n: number }>();
  // linked: the login is someone on the staff list, so the personal pages (my visits, my plan, my requests) apply.
  const linked = !!(await myEmployee(c));
  return c.json({ limited: isLimited(c), areas: c.get("scope").bricks?.length ?? null, dottedTeam: row?.n ?? 0, linked });
});

scoped.route("/", sales);
scoped.route("/", posting);
scoped.route("/", masters);
scoped.route("/", stock);
scoped.route("/", stores);
scoped.route("/", money);
scoped.route("/", reports);
scoped.route("/", insights);
scoped.route("/", members);
scoped.route("/", importRoute);
scoped.route("/", reset);
scoped.route("/", hr);
scoped.route("/", nas);
scoped.route("/", crm);
scoped.route("/", activities);
scoped.route("/", crmReports);
scoped.route("/", brand);
scoped.route("/", print);
scoped.route("/", targets);
scoped.route("/", delivery);
scoped.route("/", notifications);
scoped.route("/", drafts);

app.route("/api/c/:companyId", scoped);

export default {
  fetch: app.fetch,
  scheduled: (event, env, ctx) => ctx.waitUntil(morningRound(env, new Date(event.scheduledTime))),
} satisfies ExportedHandler<Env>;
