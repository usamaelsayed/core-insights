import { Hono, type Context } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { ensureRepStores, loadStore, storeInReach, transitStore } from "../lib/stores";
import { notify, usersOfStore } from "../lib/notify";
import { readJson, str } from "../lib/validate";
import type { AppEnv } from "../types";

// Stores (main, branches, each rep's stock) and transfers between them.
// A transfer into a rep's store waits in transit until the rep accepts it and
// enters what actually arrived; any shortfall goes back to the sending store.
export const stores = new Hono<AppEnv>();

const staff = requireRole("owner", "accountant", "sales_manager", "warehouse", "viewer");
const owner = requireRole("owner");
const sender = requireRole("owner", "sales_manager");

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const todayStr = () => new Date().toISOString().slice(0, 10);
const intIn = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);
type Problem = { code: string; line?: number; [k: string]: unknown };

const move = (db: D1Database, co: string, batchId: string, date: string, qty: number, transferId: string, storeId: string) =>
  db
    .prepare("INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id) VALUES (?, ?, ?, ?, ?, 'adjustment', 'stock_transfer', ?, ?)")
    .bind(crypto.randomUUID(), co, batchId, date, qty, transferId, storeId);

/** Tells people about a transfer after the answer is sent. A failure here never undoes the transfer. */
const tell = (c: Context<AppEnv>, to: () => Promise<string[]>, title: string, body: string, link: string) => {
  const co = c.get("companyId");
  c.executionCtx.waitUntil(
    to().then((ids) => notify(c.env, co, ids.filter((u) => u !== c.get("user").id).map((userId) => ({ userId, kind: "transfer" as const, title, body, link }))))
      .catch((e) => console.error("notify transfer", String(e))),
  );
};

async function runBatch(c: any, stmts: D1PreparedStatement[]) {
  try {
    await c.env.DB.batch(stmts);
    return null;
  } catch (e) {
    if (String(e).includes("insufficient_stock")) return c.json({ error: "invalid", problems: [{ code: "stock_changed" }] }, 409);
    throw e;
  }
}

// ───────────────────────── Stores ─────────────────────────

/** Every store with what it holds (units, and value for those who see cost). */
stores.get("/stores", staff, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  await ensureRepStores(db, co);
  const { results } = await db
    .prepare(
      `SELECT s.id, COALESCE(r.name, s.name) AS name, s.kind, s.rep_id AS repId, s.active, r.employee_id AS employeeId,
              COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.company_id = s.company_id AND m.store_id = s.id), 0) AS units,
              COALESCE((SELECT SUM(m.qty * b.unit_cost) FROM stock_movements m JOIN batches b ON b.id = m.batch_id
                         WHERE m.company_id = s.company_id AND m.store_id = s.id), 0) AS value,
              (SELECT COUNT(*) FROM stock_transfers t WHERE t.company_id = s.company_id AND t.to_store = s.id AND t.status = 'sent') AS pending
         FROM stores s LEFT JOIN reps r ON r.id = s.rep_id
        WHERE s.company_id = ? AND (s.kind <> 'rep' OR r.id IS NOT NULL)
        ORDER BY CASE s.kind WHEN 'main' THEN 0 WHEN 'branch' THEN 1 WHEN 'rep' THEN 2 ELSE 3 END, name`,
    )
    .bind(co)
    .all<{ kind: string; employeeId: string | null; value: number; units: number }>();
  const emps = c.get("scope")?.employees;
  const seeCost = c.get("role") !== "sales_manager" || emps == null;
  return c.json(
    results
      .filter((s) => s.kind !== "transit" || s.units !== 0)
      .map(({ employeeId, ...s }) => ({
        ...s,
        value: seeCost ? s.value : null,
        // Limited managers can move stock only for their own team's reps.
        inReach: s.kind !== "rep" || emps == null || (!!employeeId && emps.includes(employeeId)),
      })),
  );
});

/** Add a branch (owner). */
stores.post("/stores", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const name = str((await readJson(c))?.name, 80);
  if (!name) return c.json({ error: "invalid", fields: { name: "Required" } }, 400);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO stores (id, company_id, name, kind) VALUES (?, ?, ?, 'branch')").bind(id, co, name),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "stores", entityId: id, action: "create", after: { name } }),
  ]);
  return c.json({ id }, 201);
});

/** Rename the main store or a branch, or switch a branch off once it is empty (owner). */
stores.patch("/stores/:id", owner, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await loadStore(db, co, c.req.param("id"));
  if (!s || s.kind === "transit") return c.json({ error: "not_found" }, 404);
  const body = await readJson(c);
  const name = body?.name === undefined ? null : str(body.name, 80);
  if (body?.name !== undefined && (!name || s.kind === "rep")) return c.json({ error: "invalid", fields: { name: "Required" } }, 400);
  const active = body?.active === undefined ? null : body.active ? 1 : 0;
  if (active === 0) {
    if (s.kind === "main") return c.json({ error: "invalid", problems: [{ code: "main_store" }] }, 409);
    const held = await db.prepare("SELECT COALESCE(SUM(qty), 0) AS n FROM stock_movements WHERE company_id = ? AND store_id = ?").bind(co, s.id).first<{ n: number }>();
    if (held?.n) return c.json({ error: "invalid", problems: [{ code: "store_not_empty", units: held.n }] }, 409);
  }
  await db.batch([
    db.prepare("UPDATE stores SET name = COALESCE(?, name), active = COALESCE(?, active) WHERE company_id = ? AND id = ?").bind(name, active, co, s.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "stores", entityId: s.id, action: "update", before: { name: s.name, active: s.active }, after: { name, active } }),
  ]);
  return c.json({ ok: true });
});

/** What one store holds, per batch. */
stores.get("/stores/:id/stock", staff, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const s = await loadStore(db, co, c.req.param("id"));
  if (!s) return c.json({ error: "not_found" }, 404);
  const { results } = await db
    .prepare(
      `SELECT b.id AS batchId, p.id AS productId, p.name AS product, b.batch_no AS batchNo, b.expiry_date AS expiryDate, b.sale_price AS salePrice, ss.on_hand AS onHand
         FROM v_store_stock ss JOIN batches b ON b.id = ss.batch_id JOIN products p ON p.id = b.product_id
        WHERE ss.company_id = ? AND ss.store_id = ? AND ss.on_hand > 0
        ORDER BY p.name, b.expiry_date`,
    )
    .bind(co, s.id)
    .all();
  return c.json(results);
});

// ───────────────────────── Transfers ─────────────────────────

const transferListSql = `
  SELECT t.id, t.number, t.date, t.status, t.short, t.notes, t.receive_note AS receiveNote, t.created_at AS createdAt, t.received_at AS receivedAt,
         t.from_store AS fromId, COALESCE(rf.name, f.name) AS fromName, f.kind AS fromKind,
         t.to_store AS toId, COALESCE(rt.name, d.name) AS toName, d.kind AS toKind,
         uc.full_name AS createdBy, ur.full_name AS receivedBy,
         (SELECT SUM(l.qty_sent) FROM stock_transfer_lines l WHERE l.transfer_id = t.id) AS sent,
         (SELECT SUM(l.qty_received) FROM stock_transfer_lines l WHERE l.transfer_id = t.id) AS received,
         (SELECT json_group_array(json_object('product', p.name, 'batchNo', b.batch_no, 'sent', l.qty_sent, 'received', l.qty_received))
            FROM stock_transfer_lines l JOIN batches b ON b.id = l.batch_id JOIN products p ON p.id = b.product_id WHERE l.transfer_id = t.id) AS items
    FROM stock_transfers t
    JOIN stores f ON f.id = t.from_store LEFT JOIN reps rf ON rf.id = f.rep_id
    JOIN stores d ON d.id = t.to_store LEFT JOIN reps rt ON rt.id = d.rep_id
    LEFT JOIN users uc ON uc.id = t.created_by LEFT JOIN users ur ON ur.id = t.received_by`;

stores.get("/transfers", staff, async (c) => {
  const { results } = await c.env.DB.prepare(`${transferListSql} WHERE t.company_id = ? ORDER BY t.date DESC, t.created_at DESC LIMIT 500`)
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

/**
 * Send stock from one store to another. Into a rep's store it waits in transit
 * for the rep to accept; anything else is received at once.
 */
stores.post("/transfers", sender, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const user = c.get("user");
  const body = await readJson(c);
  const problems: Problem[] = [];
  const date = typeof body?.date === "string" && ISO.test(body.date) ? body.date : null;
  if (!date) problems.push({ code: "bad_date" });
  else if (date > todayStr()) problems.push({ code: "future_date" });
  const from = await loadStore(db, co, body?.fromStore);
  const to = await loadStore(db, co, body?.toStore);
  const usable = (s: typeof from) => !!s && !!s.active && s.kind !== "transit" && storeInReach(c, s);
  if (!usable(from)) problems.push({ code: "from_store_not_found" });
  if (!usable(to)) problems.push({ code: "to_store_not_found" });
  if (from && to && from.id === to.id) problems.push({ code: "same_store" });
  const notes = str(body?.notes, 500);
  const raw = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]).slice(0, 50) : [];
  if (!raw.length) problems.push({ code: "no_lines" });

  const batchIds = [...new Set(raw.map((l) => l?.batchId).filter((x): x is string => typeof x === "string"))];
  const held = batchIds.length && from
    ? (await db
        .prepare(
          `SELECT b.id, b.batch_no, p.name,
                  COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.company_id = b.company_id AND m.store_id = ?2 AND m.batch_id = b.id), 0) AS on_hand
             FROM batches b JOIN products p ON p.id = b.product_id WHERE b.company_id = ?1 AND b.id IN (${batchIds.map((_, i) => `?${i + 3}`).join(",")})`,
        )
        .bind(co, from.id, ...batchIds)
        .all<{ id: string; batch_no: string; name: string; on_hand: number }>()).results
    : [];
  const left = new Map(held.map((h) => [h.id, h.on_hand]));
  const lines: { batchId: string; qty: number }[] = [];
  raw.forEach((l, i) => {
    const line = i + 1;
    const h = held.find((x) => x.id === l?.batchId);
    if (!h) return problems.push({ code: "batch_not_found", line });
    const qty = intIn(l.qty, 1, 10_000_000);
    if (!qty) return problems.push({ code: "bad_qty", line });
    const avail = left.get(h.id) ?? 0;
    if (qty > avail) return problems.push({ code: "insufficient_stock", line, product: h.name, available: avail });
    left.set(h.id, avail - qty);
    lines.push({ batchId: h.id, qty });
  });
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const toRep = to!.kind === "rep";
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const fail = await runBatch(c, [
    db
      .prepare(
        `INSERT INTO stock_transfers (id, company_id, number, date, from_store, to_store, status, notes, created_by, received_by, received_at)
         VALUES (?1, ?2, 'TR-' || (SELECT COUNT(*) + 1 FROM stock_transfers WHERE company_id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(id, co, date, from!.id, to!.id, toRep ? "sent" : "received", notes, user.id, toRep ? null : user.id, toRep ? null : now),
    ...lines.flatMap((l) => [
      db
        .prepare("INSERT INTO stock_transfer_lines (id, company_id, transfer_id, batch_id, qty_sent, qty_received) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), co, id, l.batchId, l.qty, toRep ? null : l.qty),
      move(db, co, l.batchId, date!, -l.qty, id, from!.id),
      move(db, co, l.batchId, date!, l.qty, id, toRep ? transitStore(co) : to!.id),
    ]),
    auditStmt(db, { companyId: co, userId: user.id, entity: "stock_transfers", entityId: id, action: "create", after: { from: from!.id, to: to!.id, lines } }),
  ]);
  if (fail) return fail;
  const row = await db.prepare("SELECT number, status FROM stock_transfers WHERE id = ?").bind(id).first<{ number: string; status: string }>();
  if (toRep) tell(c, () => usersOfStore(db, co, to!.id), "وصلك تحويل بضاعة", `التحويل ${row?.number ?? ""} · راجع الكميات واستلمه`, "my-stock");
  return c.json({ id, number: row?.number, status: row?.status }, 201);
});

/**
 * Cancel a transfer: the goods return to the sending store. One already received needs
 * a reason, and only works while the receiving store still holds everything it got.
 */
stores.post("/transfers/:id/cancel", sender, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const t = await db.prepare("SELECT id, number, from_store, to_store, status FROM stock_transfers WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; number: string; from_store: string; to_store: string; status: string }>();
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t.status === "cancelled") return c.json({ error: "invalid", problems: [{ code: "already_cancelled" }] }, 409);
  const received = t.status === "received";
  const reason = str((await readJson(c))?.reason, 300);
  if (received && !reason) return c.json({ error: "invalid", problems: [{ code: "reason_required" }] }, 422);
  const to = await loadStore(db, co, t.to_store);
  if (!to || !storeInReach(c, to)) return c.json({ error: "forbidden" }, 403);
  if (received) {
    // Say exactly what is missing instead of a general refusal.
    const { results: missing } = await db
      .prepare(
        `SELECT p.name AS product, b.batch_no AS batchNo, l.got AS needed,
                COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.company_id = ?1 AND m.store_id = ?3 AND m.batch_id = l.batch_id), 0) AS available
           FROM (SELECT batch_id, SUM(qty_received) AS got FROM stock_transfer_lines WHERE transfer_id = ?2 GROUP BY batch_id) l
           JOIN batches b ON b.id = l.batch_id JOIN products p ON p.id = b.product_id`,
      )
      .bind(co, t.id, t.to_store)
      .all<{ product: string; batchNo: string; needed: number; available: number }>();
    const used = missing.filter((m) => m.available < m.needed);
    if (used.length) return c.json({ error: "invalid", problems: used.map((m) => ({ code: "transfer_used", ...m })) }, 409);
  }
  const fail = await runBatch(c, [
    db.prepare("UPDATE stock_transfers SET status = 'cancelled', notes = CASE WHEN ?2 IS NULL THEN notes ELSE COALESCE(notes || ' | ', '') || ?2 END WHERE id = ?1 AND status <> 'cancelled'")
      .bind(t.id, reason ? `إلغاء: ${reason}` : null),
    // Undo whatever the transfer has moved so far, store by store (nothing left to undo if it was just cancelled elsewhere).
    db
      .prepare(
        `INSERT INTO stock_movements (id, company_id, batch_id, date, qty, type, source_type, source_id, store_id)
         SELECT lower(hex(randomblob(16))), company_id, batch_id, ?3, -SUM(qty), 'adjustment', 'stock_transfer', source_id, store_id
           FROM stock_movements WHERE company_id = ?1 AND source_type = 'stock_transfer' AND source_id = ?2
          GROUP BY batch_id, store_id HAVING SUM(qty) <> 0`,
      )
      .bind(co, t.id, todayStr()),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "stock_transfers", entityId: t.id, action: "void", before: { status: t.status }, after: { cancelled: true, reason } }),
  ]);
  if (fail) return fail;
  tell(c, () => usersOfStore(db, co, t.to_store), "تحويل اتلغى", `التحويل ${t.number} اتلغى`, "my-stock");
  return c.json({ ok: true });
});

// ───────────────────────── The rep's own stock ─────────────────────────

async function myStore(c: Context<AppEnv>) {
  const repId = c.get("repId");
  if (!repId) return null;
  await ensureRepStores(c.env.DB, c.get("companyId"));
  return c.env.DB.prepare("SELECT id FROM stores WHERE company_id = ? AND rep_id = ?").bind(c.get("companyId"), repId).first<{ id: string }>();
}

/** What the signed-in rep holds, and the transfers waiting for them to accept. */
stores.get("/my-stock", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const store = await myStore(c);
  if (!store) return c.json({ store: null, stock: [], pending: [], recent: [] });
  const [stock, pending, lines, recent] = await db.batch([
    db
      .prepare(
        `SELECT p.name AS product, b.batch_no AS batchNo, b.expiry_date AS expiryDate, ss.on_hand AS onHand
           FROM v_store_stock ss JOIN batches b ON b.id = ss.batch_id JOIN products p ON p.id = b.product_id
          WHERE ss.company_id = ? AND ss.store_id = ? AND ss.on_hand > 0 ORDER BY p.name, b.expiry_date`,
      )
      .bind(co, store.id),
    db.prepare(`${transferListSql} WHERE t.company_id = ? AND t.to_store = ? AND t.status = 'sent' ORDER BY t.date, t.created_at`).bind(co, store.id),
    db
      .prepare(
        `SELECT l.id, l.transfer_id AS transferId, p.name AS product, b.batch_no AS batchNo, b.expiry_date AS expiryDate, l.qty_sent AS qtySent
           FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id JOIN batches b ON b.id = l.batch_id JOIN products p ON p.id = b.product_id
          WHERE t.company_id = ? AND t.to_store = ? AND t.status = 'sent' ORDER BY p.name`,
      )
      .bind(co, store.id),
    db.prepare(`${transferListSql} WHERE t.company_id = ? AND (t.to_store = ?2 OR t.from_store = ?2) AND t.status <> 'sent' ORDER BY t.date DESC, t.created_at DESC LIMIT 20`).bind(co, store.id),
  ]);
  const byTransfer = new Map<string, unknown[]>();
  for (const l of lines.results as { transferId: string }[]) byTransfer.set(l.transferId, [...(byTransfer.get(l.transferId) ?? []), l]);
  return c.json({
    store: store.id,
    stock: stock.results,
    pending: (pending.results as { id: string }[]).map((t) => ({ ...t, lines: byTransfer.get(t.id) ?? [] })),
    recent: recent.results,
  });
});

/** The rep accepts a transfer, entering the quantity that actually arrived on each line. */
stores.post("/my-stock/transfers/:id/receive", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const store = await myStore(c);
  if (!store) return c.json({ error: "forbidden" }, 403);
  const t = await db
    .prepare("SELECT id, number, from_store, status, created_by FROM stock_transfers WHERE company_id = ? AND id = ? AND to_store = ?")
    .bind(co, c.req.param("id"), store.id)
    .first<{ id: string; number: string; from_store: string; status: string; created_by: string | null }>();
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t.status !== "sent") return c.json({ error: "invalid", problems: [{ code: "not_pending" }] }, 409);
  const body = await readJson(c);
  const note = str(body?.note, 500);
  const given = Array.isArray(body?.lines) ? (body!.lines as Record<string, unknown>[]) : [];
  const { results: lines } = await db.prepare("SELECT id, batch_id, qty_sent FROM stock_transfer_lines WHERE transfer_id = ?").bind(t.id).all<{ id: string; batch_id: string; qty_sent: number }>();
  const problems: Problem[] = [];
  const got = lines.map((l, i) => {
    const qty = intIn(given.find((g) => g?.lineId === l.id)?.qty, 0, l.qty_sent);
    if (qty == null) problems.push({ code: "bad_received_qty", line: i + 1, max: l.qty_sent });
    return { ...l, qty: qty ?? 0 };
  });
  const short = got.some((l) => l.qty < l.qty_sent);
  if (short && !note) problems.push({ code: "short_note_required" });
  if (problems.length) return c.json({ error: "invalid", problems }, 422);

  const d = todayStr();
  const fail = await runBatch(c, [
    db
      .prepare("UPDATE stock_transfers SET status = 'received', short = ?, receive_note = ?, received_by = ?, received_at = ? WHERE id = ? AND status = 'sent'")
      .bind(short ? 1 : 0, note, c.get("user").id, new Date().toISOString(), t.id),
    ...got.flatMap((l) => [
      db.prepare("UPDATE stock_transfer_lines SET qty_received = ? WHERE id = ?").bind(l.qty, l.id),
      move(db, co, l.batch_id, d, -l.qty_sent, t.id, transitStore(co)),
      ...(l.qty ? [move(db, co, l.batch_id, d, l.qty, t.id, store.id)] : []),
      // What did not arrive stays with the sending store, to be looked into.
      ...(l.qty < l.qty_sent ? [move(db, co, l.batch_id, d, l.qty_sent - l.qty, t.id, t.from_store)] : []),
    ]),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "stock_transfers", entityId: t.id, action: "approve", after: { received: got.map((l) => ({ line: l.id, sent: l.qty_sent, got: l.qty })), short } }),
  ]);
  if (fail) return fail;
  if (short) tell(c, async () => (t.created_by ? [t.created_by] : []), "تحويل اتستلم ناقص", `التحويل ${t.number} · راجع الفرق`, "stock-transfers");
  return c.json({ ok: true, short });
});

