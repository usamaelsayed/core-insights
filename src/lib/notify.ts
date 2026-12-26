import type { Env } from "../types";
import { approverFor } from "./approvals";
import { weekStart } from "./crm";
import { sendPush } from "./push";

// Notices to people: kept for the bell in the app, and pushed to the devices that
// turned push on. The wording never holds amounts or customer names, because it
// shows on a locked phone.

export const NOTICE_KINDS = ["approval", "result", "transfer", "plan", "cheque", "stock"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];
export type Notice = { userId: string; kind: NoticeKind; title: string; body: string; link: string };

const marks = (a: unknown[]) => a.map(() => "?").join(",");
/** D1 takes at most 100 values in one statement. */
const chunks = <T,>(a: T[], n = 80) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Keeps the notices and pushes them. Only active members of the company get any. */
export async function notify(env: Env, co: string, all: Notice[]) {
  if (!all.length) return;
  const db = env.DB;
  const members = new Set((await db.prepare("SELECT user_id FROM memberships WHERE company_id = ? AND active = 1").bind(co).all<{ user_id: string }>()).results.map((m) => m.user_id));
  const list = all.filter((n) => members.has(n.userId)).map((n) => ({ ...n, id: crypto.randomUUID() }));
  if (!list.length) return;
  await db.batch(list.map((n) => db.prepare("INSERT INTO notifications (id, company_id, user_id, kind, title, body, link) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(n.id, co, n.userId, n.kind, n.title, n.body, n.link)));

  const users = [...new Set(list.map((n) => n.userId))];
  const muted = new Set((await db.prepare("SELECT user_id || ':' || kind AS k FROM notification_mutes WHERE company_id = ?").bind(co).all<{ k: string }>()).results.map((m) => m.k));
  const subs: { endpoint: string; user_id: string; p256dh: string; auth: string }[] = [];
  for (const u of chunks(users)) {
    const { results } = await db.prepare(
      `SELECT p.endpoint, p.user_id, p.p256dh, p.auth FROM push_subscriptions p JOIN sessions s ON s.id = p.session_id
        WHERE p.user_id IN (${marks(u)}) AND s.expires_at > ?`,
    ).bind(...u, new Date().toISOString()).all<(typeof subs)[number]>();
    subs.push(...results);
  }
  const gone = new Set<string>();
  await Promise.all(list.filter((n) => !muted.has(`${n.userId}:${n.kind}`)).flatMap((n) => subs.filter((s) => s.user_id === n.userId).map(async (s) => {
    const r = await sendPush(env, s, { id: n.id, title: n.title, body: n.body, link: `/c/${co}/${n.link}` });
    if (r === "gone") gone.add(s.endpoint);
  })));
  if (gone.size) await db.batch([...gone].map((e) => db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(e)));
}

/** The logins with one of these roles. */
export async function usersWithRole(db: D1Database, co: string, ...roles: string[]) {
  return (await db.prepare(`SELECT user_id FROM memberships WHERE company_id = ? AND active = 1 AND role IN (${marks(roles)})`).bind(co, ...roles).all<{ user_id: string }>()).results.map((r) => r.user_id);
}

/** The login of each employee: their own, or the member linked to their rep record. */
export async function loginsOfEmployees(db: D1Database, co: string) {
  const { results } = await db.prepare(
    `SELECT e.id, COALESCE(m.user_id, e.user_id) AS userId FROM employees e
       LEFT JOIN reps r ON r.company_id = e.company_id AND r.employee_id = e.id
       LEFT JOIN memberships m ON m.company_id = e.company_id AND m.rep_id = r.id AND m.active = 1
      WHERE e.company_id = ? AND e.status = 'active'`,
  ).bind(co).all<{ id: string; userId: string | null }>();
  return new Map(results.filter((r) => r.userId).map((r) => [r.id, r.userId as string]));
}

/** The logins of the rep who holds this store. */
export async function usersOfStore(db: D1Database, co: string, storeId: string) {
  return (await db.prepare(
    `SELECT DISTINCT COALESCE(m.user_id, e.user_id) AS u FROM stores s JOIN reps r ON r.id = s.rep_id
       LEFT JOIN memberships m ON m.company_id = s.company_id AND m.rep_id = r.id AND m.active = 1
       LEFT JOIN employees e ON e.id = r.employee_id
      WHERE s.company_id = ? AND s.id = ? AND s.kind = 'rep'`,
  ).bind(co, storeId).all<{ u: string | null }>()).results.flatMap((r) => (r.u ? [r.u] : []));
}

// ───────────────────────── Requests and decisions ─────────────────────────

const WHAT: Record<string, string> = { leave: "إجازة", allowance: "بدل", advance: "سلفة", doctor: "إضافة طبيب", visit_plan: "خطة أسبوع", activity: "نشاط طبيب", target: "تارجت" };
const BACK: Record<string, string> = { leave: "my-requests", allowance: "my-requests", advance: "my-requests", doctor: "doctors", visit_plan: "crm-plan", target: "targets" };

type Req = { id: string; kind: string; entity_id: string | null; status: string; requested_by: string; decided_by: string | null; requester_employee_id: string | null; approver_employee_id: string | null };

/**
 * Tells approvers about new requests and requesters about decisions. Runs after
 * every change, so any module that opens or decides a request is covered; each
 * request is claimed in one statement, so nobody is told twice.
 */
export async function flushApprovals(env: Env, co: string) {
  const db = env.DB;
  const back = "id, kind, entity_id, status, requested_by, decided_by, requester_employee_id, approver_employee_id";
  const [asked, decided] = await db.batch<Req>([
    db.prepare(`UPDATE approval_requests SET asked_notified = 1 WHERE company_id = ? AND status = 'pending' AND asked_notified = 0 RETURNING ${back}`).bind(co),
    db.prepare(`UPDATE approval_requests SET result_notified = 1 WHERE company_id = ? AND status IN ('approved','rejected') AND result_notified = 0 RETURNING ${back}`).bind(co),
  ]);
  if (!asked.results.length && !decided.results.length) return;
  const out: Notice[] = [];

  if (asked.results.length) {
    const logins = await loginsOfEmployees(db, co);
    const owners = await usersWithRole(db, co, "owner");
    const names = new Map((await db.prepare("SELECT id, full_name FROM employees WHERE company_id = ?").bind(co).all<{ id: string; full_name: string }>()).results.map((e) => [e.id, e.full_name]));
    const per = new Map<string, Req[]>();
    for (const r of asked.results) {
      const login = r.approver_employee_id ? logins.get(r.approver_employee_id) : undefined;
      // Nobody above, or a manager without a login: the owner decides.
      for (const u of login ? [login] : owners) if (u !== r.requested_by) per.set(u, [...(per.get(u) ?? []), r]);
    }
    for (const [userId, rs] of per) {
      const who = names.get(rs[0].requester_employee_id ?? "");
      out.push({
        userId, kind: "approval", link: "approvals",
        title: rs.length > 1 ? "طلبات مستنية موافقتك" : "طلب مستني موافقتك",
        body: rs.length > 1 ? `عندك ${rs.length} طلبات جديدة` : `${WHAT[rs[0].kind] ?? "طلب"}${who ? ` · ${who}` : ""}`,
      });
    }
  }

  const per = new Map<string, { r: Req; back: boolean }[]>();
  for (const r of decided.results) {
    if (r.requested_by === r.decided_by) continue;
    // Approved, but the next approver in the chain still has to decide: not the final answer yet.
    if (r.status === "approved" && r.entity_id && (await db.prepare("SELECT 1 FROM approval_requests WHERE company_id = ? AND entity_id = ? AND status = 'pending' LIMIT 1").bind(co, r.entity_id).first())) continue;
    const returned = r.status === "rejected" && (r.kind === "visit_plan" || r.kind === "target"
      || (r.kind === "activity" && !!(await db.prepare("SELECT 1 FROM activities WHERE company_id = ? AND id = ? AND status = 'returned'").bind(co, r.entity_id).first())));
    per.set(r.requested_by, [...(per.get(r.requested_by) ?? []), { r, back: returned }]);
  }
  for (const [userId, rs] of per) {
    const { r, back: returned } = rs[0];
    out.push(rs.length > 1
      ? { userId, kind: "result", link: "approvals", title: "ردود على طلباتك", body: `اترد على ${rs.length} من طلباتك` }
      : {
          userId, kind: "result", link: r.kind === "activity" ? `crm-activities/${r.entity_id}` : r.kind === "visit_plan" ? `crm-plan/${r.entity_id}` : BACK[r.kind] ?? "approvals",
          title: r.status === "approved" ? "طلبك اتوافق عليه" : returned ? "طلبك رجع لك للتعديل" : "طلبك اترفض",
          body: WHAT[r.kind] ?? "طلب",
        });
  }
  await notify(env, co, out);
}

// ───────────────────────── Every morning, and Friday evening ─────────────────────────

const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const cairo = (at: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};

/** Of the things true now, the ones not told before. Things no longer true are forgotten, so they can be told again. */
async function fresh(db: D1Database, co: string, prefix: string, now: string[]) {
  const seen = new Set((await db.prepare("SELECT key FROM notice_state WHERE company_id = ? AND key LIKE ?").bind(co, `${prefix}:%`).all<{ key: string }>()).results.map((r) => r.key));
  const keys = new Set(now.map((k) => `${prefix}:${k}`));
  const added = [...keys].filter((k) => !seen.has(k));
  const stmts = [
    ...added.map((k) => db.prepare("INSERT OR IGNORE INTO notice_state (company_id, key) VALUES (?, ?)").bind(co, k)),
    ...[...seen].filter((k) => !keys.has(k)).map((k) => db.prepare("DELETE FROM notice_state WHERE company_id = ? AND key = ?").bind(co, k)),
  ];
  if (stmts.length) await db.batch(stmts);
  return added.length;
}

/** The 8 o'clock (Cairo) round, and the Friday 8 in the evening one. The timer fires twice, for summer and winter time; the wrong one does nothing. */
export async function morningRound(env: Env, at: Date) {
  const { day, hour } = cairo(at);
  const friday = hour === 20 && weekStart(addDays(day, 1)) === addDays(day, 1);
  if (hour !== 8 && !friday) return;
  const { results } = await env.DB.prepare("SELECT id, expiry_warn_days AS warn, default_reorder_level AS reorder FROM companies").all<{ id: string; warn: number | null; reorder: number | null }>();
  for (const co of results) {
    try {
      if (friday) {
        if (await fresh(env.DB, co.id, "fri", [day])) await notify(env, co.id, await weekReminders(env.DB, co.id, addDays(day, 1), false));
      } else if (await fresh(env.DB, co.id, "day", [day])) await morningOf(env, co, day);
    } catch (e) {
      console.error("morning round", co.id, String(e));
    }
  }
}

/**
 * Who has not sent this week's plan: each such rep is reminded and, on Saturday,
 * the manager who approves gets the count and the names. Only where plans are in use.
 */
async function weekReminders(db: D1Database, co: string, week: string, tellManagers: boolean): Promise<Notice[]> {
  if (!(await db.prepare("SELECT 1 FROM plan_weeks WHERE company_id = ? AND week >= ? AND week < ? LIMIT 1").bind(co, addDays(week, -42), week).first())) return [];
  const { results: reps } = await db.prepare(
    `SELECT e.id, e.full_name AS name, EXISTS (SELECT 1 FROM plan_weeks w WHERE w.company_id = e.company_id AND w.employee_id = e.id AND w.week = ? AND w.status <> 'draft') AS sent
       FROM employees e WHERE e.company_id = ? AND e.status = 'active' AND EXISTS (SELECT 1 FROM reps r WHERE r.company_id = e.company_id AND r.employee_id = e.id AND r.active = 1)
      ORDER BY e.full_name`,
  ).bind(week, co).all<{ id: string; name: string; sent: number }>();
  const logins = await loginsOfEmployees(db, co);
  const out: Notice[] = [];
  for (const r of reps) {
    const userId = logins.get(r.id);
    if (userId && !r.sent) out.push({ userId, kind: "plan", link: `crm-plan?week=${week}`, title: "خطة الأسبوع الجديد", body: "لسه ما بعتهاش. جهّزها وابعتها لمديرك." });
  }
  if (!tellManagers) return out;
  const owners = await usersWithRole(db, co, "owner");
  const per = new Map<string, typeof reps>();
  for (const r of reps) {
    const boss = await approverFor(db, co, r.id);
    const login = boss ? logins.get(boss) : undefined;
    for (const u of login ? [login] : owners) per.set(u, [...(per.get(u) ?? []), r]);
  }
  for (const [userId, team] of per) {
    const late = team.filter((r) => !r.sent);
    out.push({
      userId, kind: "plan", link: "team-plans", title: "خطط الأسبوع الجديد",
      body: late.length ? `بعت ${team.length - late.length} من ${team.length} · لسه: ${late.slice(0, 4).map((r) => r.name).join("، ")}${late.length > 4 ? ` و${late.length - 4} كمان` : ""}` : "كل الفريق بعت خطته",
    });
  }
  return out;
}

async function morningOf(env: Env, co: { id: string; warn: number | null; reorder: number | null }, day: string) {
  const db = env.DB;
  const [plans, cheques, low, expiring] = await db.batch<any>([
    db.prepare(
      `SELECT p.employee_id AS emp, COUNT(*) AS n FROM plan_items i JOIN visit_plans p ON p.id = i.plan_id
        WHERE i.company_id = ?1 AND i.date = ?2 AND EXISTS (SELECT 1 FROM plan_weeks w WHERE w.company_id = ?1 AND w.employee_id = p.employee_id AND w.week = ?3 AND w.status = 'approved') GROUP BY p.employee_id`,
    ).bind(co.id, day, weekStart(day)),
    db.prepare(
      `SELECT id, cheque_due AS due FROM receipts WHERE company_id = ? AND method = 'cheque' AND status = 'posted'
          AND cheque_status IN ('received','deposited') AND cheque_due <= ?`,
    ).bind(co.id, addDays(day, 3)),
    db.prepare(
      `SELECT p.id FROM products p LEFT JOIN v_batch_stock s ON s.product_id = p.id
        WHERE p.company_id = ?1 AND p.active = 1 GROUP BY p.id HAVING COALESCE(SUM(s.on_hand), 0) < COALESCE(p.reorder_level, ?2)`,
    ).bind(co.id, co.reorder ?? 200),
    db.prepare("SELECT batch_id AS id FROM v_batch_stock WHERE company_id = ? AND on_hand > 0 AND expiry_date <= ?").bind(co.id, addDays(day, co.warn ?? 180)),
    db.prepare("DELETE FROM notifications WHERE company_id = ? AND created_at < ?").bind(co.id, addDays(day, -90)),
  ]);
  const out: Notice[] = [];
  const logins = plans.results.length ? await loginsOfEmployees(db, co.id) : new Map<string, string>();
  for (const p of plans.results) {
    const userId = logins.get(p.emp);
    if (userId) out.push({ userId, kind: "plan", link: "crm-today", title: "خطة زيارات النهارده", body: p.n === 1 ? "عندك زيارة واحدة النهارده" : `عدد زياراتك النهارده: ${p.n}` });
  }
  if (weekStart(day) === day) out.push(...(await weekReminders(db, co.id, day, true)));
  const due = await fresh(db, co.id, "due", cheques.results.filter((x: any) => x.due <= day).map((x: any) => x.id));
  const soon = await fresh(db, co.id, "soon", cheques.results.filter((x: any) => x.due > day).map((x: any) => x.id));
  if (due || soon) {
    const body = [due && `وصل ميعادها: ${due}`, soon && `ميعادها خلال 3 أيام: ${soon}`].filter(Boolean).join(" · ");
    for (const userId of await usersWithRole(db, co.id, "owner", "accountant")) out.push({ userId, kind: "cheque", link: "cheques", title: "شيكات محتاجة متابعة", body });
  }
  const lowNew = await fresh(db, co.id, "low", low.results.map((x: any) => x.id));
  const expNew = await fresh(db, co.id, "exp", expiring.results.map((x: any) => x.id));
  if (lowNew || expNew) {
    const body = [lowNew && `أصناف وصلت لحد الطلب: ${lowNew}`, expNew && `تشغيلات صلاحيتها قربت: ${expNew}`].filter(Boolean).join(" · ");
    for (const userId of await usersWithRole(db, co.id, "owner")) out.push({ userId, kind: "stock", link: "inventory", title: "تنبيه مخزون", body });
  }
  await notify(env, co.id, out);
}
