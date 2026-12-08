import { Hono } from "hono";
import { createCompanyStatements } from "../db/defaults";
import { dummyHash, hashPassword, verifyPassword } from "../auth/password";
import { getCookie } from "hono/cookie";
import { endSession, readSession, SESSION_COOKIE, sha256Hex, startSession } from "../auth/session";
import { auditStmt } from "../lib/guard";
import { identifier, readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";

const MAX_FAILURES = 10;
const MAX_IP_FAILURES = 30;
const WINDOW_MS = 15 * 60_000;

type OpenInvite = {
  id: string;
  company_id: string;
  email: string | null;
  phone: string | null;
  role: string;
  rep_id: string | null;
  name_ar: string;
  name_en: string;
};

/** The invitation for this token if it is still open and not expired. */
async function findInvite(db: D1Database, token: unknown): Promise<OpenInvite | null> {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return null;
  return db
    .prepare(
      `SELECT i.id, i.company_id, i.email, i.phone, i.role, i.rep_id, co.name_ar, co.name_en
         FROM invitations i JOIN companies co ON co.id = i.company_id
        WHERE i.token_hash = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?`,
    )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<OpenInvite>();
}

export const auth = new Hono<AppEnv>();

// What an invite link is for, so the page can show "Join Horizon Pharma as Accountant"
// and ask for a password only when the person has no account yet.
auth.get("/invite/:token", async (c) => {
  const inv = await findInvite(c.env.DB, c.req.param("token"));
  if (!inv) return c.json({ error: "invalid_or_expired" }, 404);
  const user = await c.env.DB.prepare("SELECT 1 FROM users WHERE email = ? OR phone = ?")
    .bind(inv.email, inv.phone)
    .first();
  return c.json({
    company: { nameAr: inv.name_ar, nameEn: inv.name_en },
    role: inv.role,
    login: inv.email ?? inv.phone,
    accountExists: !!user,
  });
});

// Accept an invitation. New people set their name and password here; people who
// already have an account must be signed in as that account.
auth.post("/accept-invite", async (c) => {
  const db = c.env.DB;
  const body = await readJson(c);
  const inv = await findInvite(db, body?.token);
  if (!inv) return c.json({ error: "invalid_or_expired" }, 404);

  const existing = await db
    .prepare("SELECT id FROM users WHERE email = ? OR phone = ?")
    .bind(inv.email, inv.phone)
    .first<{ id: string }>();

  const stmts: D1PreparedStatement[] = [];
  let userId: string;
  let isNew = false;

  if (existing) {
    const me = await readSession(c, db);
    if (!me || me.id !== existing.id) {
      return c.json({ error: "login_required", message: `Log in as ${inv.email ?? inv.phone} to accept` }, 401);
    }
    userId = existing.id;
  } else {
    const fullName = str(body?.fullName);
    const password = typeof body?.password === "string" ? body.password : "";
    const errors: Record<string, string> = {};
    if (!fullName) errors.fullName = "Required";
    if (password.length < 10 || password.length > 200) errors.password = "Use 10 to 200 characters";
    if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);
    userId = crypto.randomUUID();
    isNew = true;
    stmts.push(
      db
        .prepare("INSERT INTO users (id, email, phone, full_name, password_hash) VALUES (?, ?, ?, ?, ?)")
        .bind(userId, inv.email, inv.phone, fullName, await hashPassword(password)),
    );
  }

  const now = new Date().toISOString();
  stmts.push(
    // Re-activates a former member instead of failing on the primary key.
    db
      .prepare(
        `INSERT INTO memberships (company_id, user_id, role, rep_id, active) VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(company_id, user_id) DO UPDATE SET role = excluded.role, rep_id = excluded.rep_id, active = 1`,
      )
      .bind(inv.company_id, userId, inv.role, inv.rep_id),
    // A rep's login is also that employee's login (org chart, approvals).
    db
      .prepare(
        `UPDATE employees SET user_id = ?2
          WHERE company_id = ?1 AND user_id IS NULL
            AND id = (SELECT employee_id FROM reps WHERE company_id = ?1 AND id = ?3)
            AND NOT EXISTS (SELECT 1 FROM employees WHERE company_id = ?1 AND user_id = ?2)`,
      )
      .bind(inv.company_id, userId, inv.rep_id),
    db
      .prepare("UPDATE invitations SET accepted_at = ?, accepted_by = ? WHERE id = ? AND accepted_at IS NULL")
      .bind(now, userId, inv.id),
    auditStmt(db, {
      companyId: inv.company_id,
      userId,
      entity: "memberships",
      entityId: userId,
      action: "create",
      after: { role: inv.role, rep_id: inv.rep_id, invitation: inv.id },
    }),
  );
  await db.batch(stmts);

  if (isNew) await startSession(c, db, userId);
  return c.json({ company: { id: inv.company_id, nameAr: inv.name_ar, nameEn: inv.name_en }, role: inv.role }, 201);
});

// Create a user, a company, and make the user its owner — all in one D1 batch.
// Self-serve sign-up stays closed until the SaaS launch: new companies are set up by us.
auth.post("/signup", async (c) => {
  if (c.env.SIGNUP_OPEN !== "true") return c.json({ error: "signup_closed" }, 403);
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

/** The account behind a password reset link, if the link is still open. */
async function findReset(db: D1Database, token: unknown) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return null;
  return db
    .prepare(
      `SELECT r.id, r.user_id, r.company_id, u.full_name, u.email, u.phone
         FROM password_resets r JOIN users u ON u.id = r.user_id
        WHERE r.token_hash = ? AND r.used_at IS NULL AND r.revoked_at IS NULL AND r.expires_at > ?`,
    )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<{ id: string; user_id: string; company_id: string; full_name: string; email: string | null; phone: string | null }>();
}

// Who a reset link is for, so the page can say "New password for Yousef (010…)".
auth.get("/reset/:token", async (c) => {
  const r = await findReset(c.env.DB, c.req.param("token"));
  if (!r) return c.json({ error: "invalid_or_expired" }, 404);
  return c.json({ fullName: r.full_name, login: r.email ?? r.phone });
});

// Choose a new password with a reset link. Every other session of the account
// is signed out, the lock from wrong passwords is lifted, and the person is
// signed in here.
auth.post("/reset", async (c) => {
  const db = c.env.DB;
  const body = await readJson(c);
  const r = await findReset(db, body?.token);
  if (!r) return c.json({ error: "invalid_or_expired" }, 404);
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 10 || password.length > 200) return c.json({ error: "invalid", fields: { password: "Use 10 to 200 characters" } }, 400);
  const now = new Date().toISOString();
  const done = await db.batch([
    db.prepare("UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now, r.id),
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ? AND changes() = 1").bind(await hashPassword(password), r.user_id),
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(r.user_id),
    db.prepare("DELETE FROM login_attempts WHERE identifier IN (?, ?)").bind(r.email ?? "", r.phone ?? ""),
    auditStmt(db, { companyId: r.company_id, userId: r.user_id, entity: "users", entityId: r.user_id, action: "update", after: { passwordReset: true } }),
  ]);
  if (!done[0].meta.changes) return c.json({ error: "invalid_or_expired" }, 404);
  await startSession(c, db, r.user_id);
  return c.json({ ok: true, companyId: r.company_id });
});

auth.post("/login", async (c) => {
  const body = await readJson(c);
  const id = identifier(body?.login);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!id || !password) return c.json({ error: "invalid_credentials" }, 401);

  const db = c.env.DB;
  const key = id.email ?? id.phone!;
  // Also count wrong passwords per network address, so one password tried
  // against many accounts (password spraying) is stopped too. Generous,
  // because a whole office may share one address.
  const ipKey = `ip:${c.req.header("cf-connecting-ip") ?? "unknown"}`;
  const now = Date.now();

  type Attempt = { identifier: string; failures: number; window_start: string; locked_until: string | null };
  const { results: attempts } = await db
    .prepare("SELECT identifier, failures, window_start, locked_until FROM login_attempts WHERE identifier IN (?, ?)")
    .bind(key, ipKey)
    .all<Attempt>();
  const lock = attempts.find((a) => a.locked_until && Date.parse(a.locked_until) > now);
  if (lock) return c.json({ error: "locked", retryAfter: lock.locked_until }, 429);

  const user = await db
    .prepare("SELECT id, password_hash FROM users WHERE email = ? OR phone = ?")
    .bind(id.email, id.phone)
    .first<{ id: string; password_hash: string }>();
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));

  if (!user || !ok) {
    const fail = (k: string, max: number) => {
      const attempt = attempts.find((a) => a.identifier === k);
      const fresh = !attempt || now - Date.parse(attempt.window_start) > WINDOW_MS;
      const failures = fresh ? 1 : attempt!.failures + 1;
      const lockedUntil = failures >= max ? new Date(now + WINDOW_MS).toISOString() : null;
      return db
        .prepare(
          `INSERT INTO login_attempts (identifier, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
           ON CONFLICT(identifier) DO UPDATE SET failures = excluded.failures,
             window_start = excluded.window_start, locked_until = excluded.locked_until`,
        )
        .bind(k, failures, fresh ? new Date(now).toISOString() : attempt!.window_start, lockedUntil);
    };
    await db.batch([fail(key, MAX_FAILURES), fail(ipKey, MAX_IP_FAILURES)]);
    return c.json({ error: "invalid_credentials" }, 401);
  }

  await db.prepare("DELETE FROM login_attempts WHERE identifier = ?").bind(key).run();
  await startSession(c, db, user.id);
  return c.json({ ok: true });
});

// A signed-in person changes their own password. The current password is
// required and wrong guesses count toward the same lock as sign-in. Every
// other device of the account is signed out; this one stays signed in.
auth.post("/password", async (c) => {
  const db = c.env.DB;
  const user = await readSession(c, db);
  if (!user) return c.json({ error: "unauthorized" }, 401);
  const body = await readJson(c);
  const current = typeof body?.current === "string" ? body.current : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 10 || password.length > 200) return c.json({ error: "invalid", fields: { password: "Use 10 to 200 characters" } }, 400);

  const key = user.email ?? user.phone!;
  const now = Date.now();
  const attempt = await db
    .prepare("SELECT failures, window_start, locked_until FROM login_attempts WHERE identifier = ?")
    .bind(key)
    .first<{ failures: number; window_start: string; locked_until: string | null }>();
  if (attempt?.locked_until && Date.parse(attempt.locked_until) > now) return c.json({ error: "locked", retryAfter: attempt.locked_until }, 429);

  const row = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(current, row.password_hash))) {
    const fresh = !attempt || now - Date.parse(attempt.window_start) > WINDOW_MS;
    const failures = fresh ? 1 : attempt!.failures + 1;
    await db
      .prepare(
        `INSERT INTO login_attempts (identifier, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
         ON CONFLICT(identifier) DO UPDATE SET failures = excluded.failures,
           window_start = excluded.window_start, locked_until = excluded.locked_until`,
      )
      .bind(key, failures, fresh ? new Date(now).toISOString() : attempt!.window_start, failures >= MAX_FAILURES ? new Date(now + WINDOW_MS).toISOString() : null)
      .run();
    return c.json({ error: "wrong_password" }, 403);
  }
  if (current === password) return c.json({ error: "invalid", fields: { password: "Same as the current password" } }, 400);

  const token = getCookie(c, SESSION_COOKIE)!;
  const { results: companies } = await db
    .prepare("SELECT company_id FROM memberships WHERE user_id = ? AND active = 1")
    .bind(user.id)
    .all<{ company_id: string }>();
  await db.batch([
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(password), user.id),
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND id <> ?").bind(user.id, await sha256Hex(token)),
    db.prepare("DELETE FROM login_attempts WHERE identifier = ?").bind(key),
    ...companies.map((m) =>
      auditStmt(db, { companyId: m.company_id, userId: user.id, entity: "users", entityId: user.id, action: "update", after: { passwordChanged: true } }),
    ),
  ]);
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
    `SELECT co.id, co.name_ar AS nameAr, co.name_en AS nameEn, m.role,
            co.brand_name AS brandName, co.brand_color AS brandColor, co.brand_logo AS brandLogo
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
