import { Hono } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

// White label: the name, colour and logo a company's people see, and the
// domains that open straight onto that company (e.g. erp.company.com).
// Pointing a domain at the app is still done on Cloudflare; this only says
// which company a domain belongs to once it arrives.
export const brand = new Hono<AppEnv>();
const owner = requireRole("owner");

const COLOR = /^#[0-9a-fA-F]{6}$/;
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const LOGO_MAX = 200_000; // characters of base64, about 150 KB
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Hosts that belong to the platform itself and can never be claimed by a company. */
const reserved = (host: string) => host.endsWith(".workers.dev") || host === "localhost" || host.endsWith(".localhost");

export const normalHost = (raw: string) => raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");

brand.get("/branding", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const row = await db.prepare("SELECT brand_name AS name, brand_color AS color, brand_logo AS logo FROM companies WHERE id = ?").bind(co).first();
  const { results } = await db.prepare("SELECT host, created_at AS createdAt FROM company_domains WHERE company_id = ? ORDER BY host").bind(co).all();
  return c.json({ ...row, domains: results });
});

brand.patch("/branding", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const errors: Record<string, string> = {};
  const values: Record<string, string | null> = {};
  if (body && "name" in body) {
    const n = typeof body.name === "string" ? body.name.trim() : null;
    if (n && n.length > 60) errors.name = "too_long";
    else values.brand_name = n || null;
  }
  if (body && "color" in body) {
    if (body.color == null || body.color === "") values.brand_color = null;
    else if (typeof body.color === "string" && COLOR.test(body.color)) values.brand_color = body.color.toLowerCase();
    else errors.color = "invalid";
  }
  if (body && "logo" in body) {
    if (body.logo == null || body.logo === "") values.brand_logo = null;
    else if (typeof body.logo !== "string" || !LOGO.test(body.logo)) errors.logo = "invalid";
    else if (body.logo.length > LOGO_MAX) errors.logo = "too_large";
    else values.brand_logo = body.logo;
  }
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);
  const cols = Object.keys(values);
  if (!cols.length) return c.json({ ok: true });
  await db.batch([
    db.prepare(`UPDATE companies SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...cols.map((k) => values[k]), co),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "companies", entityId: co, action: "update", after: { ...values, brand_logo: values.brand_logo ? "(image)" : values.brand_logo } }),
  ]);
  return c.json({ ok: true });
});

brand.post("/domains", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const host = typeof body?.host === "string" ? normalHost(body.host) : "";
  if (!HOST.test(host) || reserved(host)) return c.json({ error: "invalid", fields: { host: "invalid" } }, 400);
  try {
    await db.batch([
      db.prepare("INSERT INTO company_domains (host, company_id) VALUES (?, ?)").bind(host, co),
      auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "company_domains", entityId: host, action: "create" }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return c.json({ error: "invalid", fields: { host: "already_used" } }, 400);
    throw e;
  }
  return c.json({ host }, 201);
});

brand.delete("/domains/:host", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const host = normalHost(c.req.param("host"));
  await db.batch([
    db.prepare("DELETE FROM company_domains WHERE host = ? AND company_id = ?").bind(host, co),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "company_domains", entityId: host, action: "delete" }),
  ]);
  return c.json({ ok: true });
});

/** Public: the brand for the domain the browser is on, for the sign-in page. Nothing private. */
export async function brandForHost(db: D1Database, rawHost: string | undefined) {
  const host = normalHost(rawHost ?? "");
  if (!host) return null;
  return db
    .prepare(
      `SELECT COALESCE(co.brand_name, co.name_en) AS name, co.name_ar AS nameAr, co.brand_color AS color, co.brand_logo AS logo
         FROM company_domains d JOIN companies co ON co.id = d.company_id WHERE d.host = ?`,
    )
    .bind(host)
    .first();
}
