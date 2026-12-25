import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, sha256Hex } from "../auth/session";
import { NOTICE_KINDS } from "../lib/notify";
import { isPushEndpoint, publicKeyOf, sendPush, unb64u } from "../lib/push";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

/** A member's own notices, and push on their own devices. Everything here is about the signed-in user only. */
export const notifications = new Hono<AppEnv>();

const MAX_DEVICES = 10;
const keyOf = (x: unknown, bytes: number) => {
  if (typeof x !== "string" || x.length > 200) return null;
  try {
    return unb64u(x).length === bytes ? x : null;
  } catch {
    return null;
  }
};

notifications.get("/notifications", async (c) => {
  const who = [c.get("companyId"), c.get("user").id];
  const unread = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND user_id = ? AND read_at IS NULL").bind(...who).first<{ n: number }>();
  if (c.req.query("count")) return c.json({ unread: unread?.n ?? 0 });
  const { results } = await c.env.DB.prepare(
    "SELECT id, kind, title, body, link, created_at AS createdAt, read_at AS readAt FROM notifications WHERE company_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 100",
  ).bind(...who).all();
  return c.json({ unread: unread?.n ?? 0, rows: results });
});

notifications.post("/notifications/read", async (c) => {
  await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE company_id = ? AND user_id = ? AND read_at IS NULL")
    .bind(new Date().toISOString(), c.get("companyId"), c.get("user").id).run();
  return c.json({ ok: true });
});

/** What the settings card needs: the server's key and the kinds this member turned off. */
notifications.get("/push", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT kind FROM notification_mutes WHERE company_id = ? AND user_id = ?").bind(c.get("companyId"), c.get("user").id).all<{ kind: string }>();
  return c.json({ publicKey: publicKeyOf(c.env.VAPID_JWK), muted: results.map((r) => r.kind) });
});

notifications.post("/push/subscribe", async (c) => {
  const body = (await readJson(c)) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const p256dh = keyOf(body?.keys?.p256dh, 65);
  const auth = keyOf(body?.keys?.auth, 16);
  if (!isPushEndpoint(body?.endpoint) || !p256dh || !auth) return c.json({ error: "invalid", fields: { endpoint: "invalid_choice" } }, 400);
  const user = c.get("user").id;
  const db = c.env.DB;
  await db.batch([
    // The same phone signed in as someone else now belongs to them.
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, user_id, session_id, p256dh, auth) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = ?2, session_id = ?3, p256dh = ?4, auth = ?5`,
    ).bind(body!.endpoint as string, user, await sha256Hex(getCookie(c, SESSION_COOKIE) ?? ""), p256dh, auth),
    db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint NOT IN (SELECT endpoint FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)").bind(user, MAX_DEVICES),
  ]);
  return c.json({ ok: true });
});

notifications.post("/push/unsubscribe", async (c) => {
  const endpoint = (await readJson(c))?.endpoint;
  if (typeof endpoint === "string") await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(endpoint, c.get("user").id).run();
  return c.json({ ok: true });
});

notifications.post("/push/mute", async (c) => {
  const body = await readJson(c);
  const kind = NOTICE_KINDS.find((k) => k === body?.kind);
  if (!kind) return c.json({ error: "invalid", fields: { kind: "invalid_choice" } }, 400);
  const sql = body?.muted === true ? "INSERT OR IGNORE INTO notification_mutes (company_id, user_id, kind) VALUES (?, ?, ?)" : "DELETE FROM notification_mutes WHERE company_id = ? AND user_id = ? AND kind = ?";
  await c.env.DB.prepare(sql).bind(c.get("companyId"), c.get("user").id, kind).run();
  return c.json({ ok: true });
});

/** A try-out message to this device only. */
notifications.post("/push/test", async (c) => {
  const endpoint = (await readJson(c))?.endpoint;
  const sub = await c.env.DB.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ? AND user_id = ?")
    .bind(typeof endpoint === "string" ? endpoint : "", c.get("user").id).first<{ endpoint: string; p256dh: string; auth: string }>();
  if (!sub) return c.json({ error: "not_found" }, 404);
  const r = await sendPush(c.env, sub, { id: "test", title: "الإشعارات شغالة", body: "ده إشعار تجربة", link: `/c/${c.get("companyId")}/notifications` });
  return r === "sent" ? c.json({ ok: true }) : c.json({ error: "push_failed" }, 502);
});
