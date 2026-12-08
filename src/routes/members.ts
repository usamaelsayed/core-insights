import { Hono } from "hono";
import { randomToken, sha256Hex } from "../auth/session";
import { auditStmt, requireRole } from "../lib/guard";
import { identifier, isRole, readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";

const INVITE_DAYS = 7;

// Mounted under /api/c/:companyId. Only the owner manages users (PRD FR-1.2).
// The role check is per route: a "*" middleware here would also cover the
// other routes mounted on the same company router.
export const members = new Hono<AppEnv>();
const owner = requireRole("owner");

members.get("/members", owner, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id AS userId, u.full_name AS fullName, u.email, u.phone,
            m.role, m.rep_id AS repId, r.name AS repName, m.active, m.created_at AS joinedAt
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN reps r ON r.company_id = m.company_id AND r.id = m.rep_id
      WHERE m.company_id = ?
      ORDER BY m.active DESC, u.full_name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

members.get("/invitations", owner, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.email, i.phone, i.role, i.rep_id AS repId, i.created_at AS createdAt,
            i.expires_at AS expiresAt, (i.expires_at <= ?) AS expired, u.full_name AS invitedBy
       FROM invitations i JOIN users u ON u.id = i.invited_by
      WHERE i.company_id = ? AND i.accepted_at IS NULL AND i.revoked_at IS NULL
      ORDER BY i.created_at DESC`,
  )
    .bind(new Date().toISOString(), c.get("companyId"))
    .all();
  return c.json(results);
});

members.post("/invitations", owner, async (c) => {
  const db = c.env.DB;
  const companyId = c.get("companyId");
  const body = await readJson(c);
  const id = identifier(body?.login);
  const role = body?.role;
  const repId = body?.repId == null ? null : str(body.repId, 64);

  const errors: Record<string, string> = {};
  if (!id) errors.login = "Enter a valid email or phone number";
  if (!isRole(role)) errors.role = "Unknown role";
  if (role === "rep" && !repId) errors.repId = "Choose the rep record this login belongs to";
  if (role !== "rep" && repId) errors.repId = "Only the rep role is linked to a rep";
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);

  if (repId) {
    const rep = await db
      .prepare("SELECT active FROM reps WHERE company_id = ? AND id = ?")
      .bind(companyId, repId)
      .first<{ active: number }>();
    if (!rep || !rep.active) return c.json({ error: "invalid", fields: { repId: "Rep not found or inactive" } }, 400);
    const linked = await db
      .prepare("SELECT 1 FROM memberships WHERE company_id = ? AND rep_id = ? AND active = 1")
      .bind(companyId, repId)
      .first();
    if (linked) return c.json({ error: "invalid", fields: { repId: "This rep already has a login" } }, 409);
  }

  const existing = await db
    .prepare(
      `SELECT m.active FROM users u JOIN memberships m ON m.user_id = u.id AND m.company_id = ?
        WHERE u.email = ? OR u.phone = ?`,
    )
    .bind(companyId, id!.email, id!.phone)
    .first<{ active: number }>();
  if (existing?.active) return c.json({ error: "invalid", fields: { login: "Already a member" } }, 409);

  const now = new Date();
  // An expired invitation must not block a new one.
  await db
    .prepare(
      `UPDATE invitations SET revoked_at = ?
        WHERE company_id = ? AND (email = ? OR phone = ?)
          AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at <= ?`,
    )
    .bind(now.toISOString(), companyId, id!.email, id!.phone, now.toISOString())
    .run();

  const token = randomToken();
  const inviteId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + INVITE_DAYS * 86_400_000).toISOString();
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO invitations (id, company_id, token_hash, email, phone, role, rep_id, invited_by, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(inviteId, companyId, await sha256Hex(token), id!.email, id!.phone, role, repId, c.get("user").id, expiresAt),
      auditStmt(db, {
        companyId,
        userId: c.get("user").id,
        entity: "invitations",
        entityId: inviteId,
        action: "create",
        after: { email: id!.email, phone: id!.phone, role, repId },
      }),
    ]);
  } catch (e) {
    if (String(e).includes("UNIQUE")) {
      return c.json({ error: "invalid", fields: { login: "Already invited; revoke the open invitation first" } }, 409);
    }
    throw e;
  }

  // The token goes in the URL fragment, so it never reaches server logs or Referer headers.
  // Email/WhatsApp delivery comes later; for now the owner shares this link.
  const inviteUrl = `${new URL(c.req.url).origin}/invite#${token}`;
  return c.json({ id: inviteId, inviteUrl, expiresAt }, 201);
});

members.delete("/invitations/:id", owner, async (c) => {
  const db = c.env.DB;
  const companyId = c.get("companyId");
  const inviteId = c.req.param("id");
  const res = await db
    .prepare(
      `UPDATE invitations SET revoked_at = ?
        WHERE company_id = ? AND id = ? AND accepted_at IS NULL AND revoked_at IS NULL`,
    )
    .bind(new Date().toISOString(), companyId, inviteId)
    .run();
  if (!res.meta.changes) return c.json({ error: "not_found" }, 404);
  await auditStmt(db, {
    companyId,
    userId: c.get("user").id,
    entity: "invitations",
    entityId: inviteId,
    action: "void",
  }).run();
  return c.json({ ok: true });
});

const RESET_HOURS = 24;

// A one-time link that lets a member who forgot their password choose a new
// one. The owner sends it to them; there is no email or SMS service yet.
members.post("/members/:userId/reset-link", owner, async (c) => {
  const db = c.env.DB;
  const companyId = c.get("companyId");
  const targetId = c.req.param("userId");
  const m = await db
    .prepare("SELECT active FROM memberships WHERE company_id = ? AND user_id = ?")
    .bind(companyId, targetId)
    .first<{ active: number }>();
  if (!m) return c.json({ error: "not_found" }, 404);
  if (!m.active) return c.json({ error: "conflict", detail: "inactive_member" }, 409);
  // An owner controls only their own company: someone who also belongs to
  // another company must not have their account taken over from here.
  const elsewhere = await db
    .prepare("SELECT 1 FROM memberships WHERE user_id = ? AND company_id <> ? AND active = 1")
    .bind(targetId, companyId)
    .first();
  if (elsewhere) return c.json({ error: "conflict", detail: "other_company" }, 409);

  const now = new Date();
  const token = randomToken();
  const id = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + RESET_HOURS * 3_600_000).toISOString();
  await db.batch([
    // Only the newest link works.
    db.prepare("UPDATE password_resets SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL")
      .bind(now.toISOString(), targetId),
    db.prepare("INSERT INTO password_resets (id, user_id, company_id, token_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, targetId, companyId, await sha256Hex(token), c.get("user").id, expiresAt),
    auditStmt(db, { companyId, userId: c.get("user").id, entity: "users", entityId: targetId, action: "update", after: { passwordResetLink: expiresAt } }),
  ]);
  // The token goes in the URL fragment, so it never reaches server logs or Referer headers.
  return c.json({ resetUrl: `${new URL(c.req.url).origin}/reset#${token}`, expiresAt }, 201);
});

// Change a member's role, rep link, or deactivate them.
members.patch("/members/:userId", owner, async (c) => {
  const db = c.env.DB;
  const companyId = c.get("companyId");
  const targetId = c.req.param("userId");
  const body = await readJson(c);

  const current = await db
    .prepare("SELECT role, rep_id, active FROM memberships WHERE company_id = ? AND user_id = ?")
    .bind(companyId, targetId)
    .first<{ role: string; rep_id: string | null; active: number }>();
  if (!current) return c.json({ error: "not_found" }, 404);

  const role = body?.role === undefined ? current.role : body.role;
  const repId = body?.repId === undefined ? (role === "rep" ? current.rep_id : null) : body.repId == null ? null : str(body.repId, 64);
  const active = body?.active === undefined ? current.active : body.active === true ? 1 : body.active === false ? 0 : -1;

  const errors: Record<string, string> = {};
  if (!isRole(role)) errors.role = "Unknown role";
  if (active === -1) errors.active = "Use true or false";
  if (role === "rep" && !repId) errors.repId = "Choose the rep record this login belongs to";
  if (role !== "rep" && repId) errors.repId = "Only the rep role is linked to a rep";
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);

  if (repId && repId !== current.rep_id) {
    const rep = await db
      .prepare("SELECT active FROM reps WHERE company_id = ? AND id = ?")
      .bind(companyId, repId)
      .first<{ active: number }>();
    if (!rep || !rep.active) return c.json({ error: "invalid", fields: { repId: "Rep not found or inactive" } }, 400);
    const linked = await db
      .prepare("SELECT 1 FROM memberships WHERE company_id = ? AND rep_id = ? AND active = 1 AND user_id <> ?")
      .bind(companyId, repId, targetId)
      .first();
    if (linked) return c.json({ error: "invalid", fields: { repId: "This rep already has a login" } }, 409);
  }

  // A company must always keep at least one active owner.
  const wasOwner = current.role === "owner" && current.active === 1;
  const staysOwner = role === "owner" && active === 1;
  if (wasOwner && !staysOwner) {
    const others = await db
      .prepare("SELECT COUNT(*) AS n FROM memberships WHERE company_id = ? AND role = 'owner' AND active = 1 AND user_id <> ?")
      .bind(companyId, targetId)
      .first<{ n: number }>();
    if (!others?.n) return c.json({ error: "last_owner", message: "Make someone else an owner first" }, 409);
  }

  await db.batch([
    db
      .prepare("UPDATE memberships SET role = ?, rep_id = ?, active = ? WHERE company_id = ? AND user_id = ?")
      .bind(role, repId, active, companyId, targetId),
    auditStmt(db, {
      companyId,
      userId: c.get("user").id,
      entity: "memberships",
      entityId: targetId,
      action: "update",
      before: current,
      after: { role, rep_id: repId, active },
    }),
  ]);
  return c.json({ ok: true });
});
