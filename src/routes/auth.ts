import { Hono } from "hono";
import { createCompanyStatements } from "../db/defaults";
import { dummyHash, hashPassword, verifyPassword } from "../auth/password";
import { endSession, readSession, startSession } from "../auth/session";
import type { AppEnv } from "../types";

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60_000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9]{8,15}$/;

function str(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
}

/** Normalises the login identifier: lower-case email, or digits-only phone. */
function identifier(raw: unknown): { email: string | null; phone: string | null } | null {
  const v = str(raw, 254);
  if (!v) return null;
  if (EMAIL_RE.test(v)) return { email: v.toLowerCase(), phone: null };
  const p = v.replace(/[\s-]/g, "");
  if (PHONE_RE.test(p)) return { email: null, phone: p };
  return null;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const auth = new Hono<AppEnv>();

// Create a user, a company, and make the user its owner — all in one D1 batch.
auth.post("/signup", async (c) => {
  const body = await readJson(c);
  const id = identifier(body?.login);
  const fullName = str(body?.fullName);
  const password = typeof body?.password === "string" ? body.password : "";
  const nameAr = str(body?.companyNameAr);
  const nameEn = str(body?.companyNameEn);

  const errors: Record<string, string> = {};
  if (!id) errors.login = "Enter a valid email or phone number";
  if (!fullName) errors.fullName = "Required";
  if (password.length < 10 || password.length > 200) errors.password = "Use 10 to 200 characters";
  if (!nameAr) errors.companyNameAr = "Required";
  if (!nameEn) errors.companyNameEn = "Required";
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);

  const db = c.env.DB;
  const taken = await db
    .prepare("SELECT 1 FROM users WHERE email = ? OR phone = ?")
    .bind(id!.email, id!.phone)
    .first();
  if (taken) return c.json({ error: "invalid", fields: { login: "Already registered; log in instead" } }, 409);

  const userId = crypto.randomUUID();
  const companyId = crypto.randomUUID();
  await db.batch([
    db
      .prepare("INSERT INTO users (id, email, phone, full_name, password_hash) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, id!.email, id!.phone, fullName, await hashPassword(password)),
    ...createCompanyStatements(db, companyId, nameAr!, nameEn!),
    db
      .prepare("INSERT INTO memberships (company_id, user_id, role) VALUES (?, ?, 'owner')")
      .bind(companyId, userId),
    db
      .prepare(
        "INSERT INTO audit_log (company_id, user_id, entity, entity_id, action, after_json) VALUES (?, ?, 'companies', ?, 'create', ?)",
      )
      .bind(companyId, userId, companyId, JSON.stringify({ name_ar: nameAr, name_en: nameEn })),
  ]);

  await startSession(c, db, userId);
  return c.json({ user: { id: userId, fullName }, company: { id: companyId, nameAr, nameEn, role: "owner" } }, 201);
});

auth.post("/login", async (c) => {
  const body = await readJson(c);
  const id = identifier(body?.login);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!id || !password) return c.json({ error: "invalid_credentials" }, 401);

  const db = c.env.DB;
  const key = id.email ?? id.phone!;
  const now = Date.now();

  const attempt = await db
    .prepare("SELECT failures, window_start, locked_until FROM login_attempts WHERE identifier = ?")
    .bind(key)
    .first<{ failures: number; window_start: string; locked_until: string | null }>();
  if (attempt?.locked_until && Date.parse(attempt.locked_until) > now) {
    return c.json({ error: "locked", retryAfter: attempt.locked_until }, 429);
  }

  const user = await db
    .prepare("SELECT id, password_hash FROM users WHERE email = ? OR phone = ?")
    .bind(id.email, id.phone)
    .first<{ id: string; password_hash: string }>();
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));

  if (!user || !ok) {
    const fresh = !attempt || now - Date.parse(attempt.window_start) > WINDOW_MS;
    const failures = fresh ? 1 : attempt!.failures + 1;
    const lockedUntil = failures >= MAX_FAILURES ? new Date(now + WINDOW_MS).toISOString() : null;
    await db
      .prepare(
        `INSERT INTO login_attempts (identifier, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
         ON CONFLICT(identifier) DO UPDATE SET failures = excluded.failures,
           window_start = excluded.window_start, locked_until = excluded.locked_until`,
      )
      .bind(key, failures, fresh ? new Date(now).toISOString() : attempt!.window_start, lockedUntil)
      .run();
    return c.json({ error: "invalid_credentials" }, 401);
  }

  await db.prepare("DELETE FROM login_attempts WHERE identifier = ?").bind(key).run();
  await startSession(c, db, user.id);
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  await endSession(c, c.env.DB);
  return c.json({ ok: true });
});

// The signed-in user and the companies they belong to.
auth.get("/me", async (c) => {
  const user = await readSession(c, c.env.DB);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const { results } = await c.env.DB.prepare(
    `SELECT co.id, co.name_ar AS nameAr, co.name_en AS nameEn, m.role
       FROM memberships m JOIN companies co ON co.id = m.company_id
      WHERE m.user_id = ? AND m.active = 1
      ORDER BY co.name_en`,
  )
    .bind(user.id)
    .all();
  return c.json({
    user: { id: user.id, email: user.email, phone: user.phone, fullName: user.full_name, locale: user.locale },
    companies: results,
  });
});
