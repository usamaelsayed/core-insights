import { Hono } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

// Delivery notes (إذن تسليم): a numbered, printable paper listing what was handed to whom,
// with room for the recipient's signature. It does not touch stock or accounts.
export const delivery = new Hono<AppEnv>();

const staff = requireRole("owner", "accountant", "sales_manager", "warehouse", "viewer");
const canWrite = requireRole("owner", "accountant", "sales_manager", "warehouse");
const canVoid = requireRole("owner", "accountant");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

delivery.get("/delivery-notes", staff, async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  const { results } = await c.env.DB.prepare(
    `SELECT n.id, n.number, n.date, n.recipient, n.status, i.number AS invoiceNumber,
            (SELECT COUNT(*) FROM delivery_note_lines l WHERE l.note_id = n.id) AS lines,
            (SELECT COALESCE(SUM(qty), 0) FROM delivery_note_lines l WHERE l.note_id = n.id) AS qty
       FROM delivery_notes n LEFT JOIN sales_invoices i ON i.id = n.invoice_id
      WHERE n.company_id = ? AND (? = '' OR n.recipient LIKE ? OR CAST(n.number AS TEXT) = ?)
      ORDER BY n.number DESC LIMIT 500`,
  ).bind(c.get("companyId"), q, `%${q}%`, q).all();
  return c.json(results);
});

delivery.get("/delivery-notes/:id", staff, async (c) => {
  const db = c.env.DB;
  const note = await db.prepare(
    `SELECT n.*, i.number AS invoiceNumber, u.full_name AS createdByName,
            co.name_ar AS companyAr, co.name_en AS companyEn, co.address AS companyAddress, co.phone AS companyPhone,
            co.email AS companyEmail, co.website AS companyWebsite, co.tax_id AS companyTaxId, co.commercial_reg AS companyReg, co.brand_logo AS companyLogo
       FROM delivery_notes n JOIN companies co ON co.id = n.company_id
       LEFT JOIN sales_invoices i ON i.id = n.invoice_id LEFT JOIN users u ON u.id = n.created_by
      WHERE n.company_id = ? AND n.id = ?`,
  ).bind(c.get("companyId"), c.req.param("id")).first();
  if (!note) return c.json({ error: "not_found" }, 404);
  const { results: lines } = await db.prepare("SELECT line_no AS lineNo, item, qty FROM delivery_note_lines WHERE note_id = ? ORDER BY line_no")
    .bind(c.req.param("id")).all();
  return c.json({ note, lines });
});

/** What a new note from an invoice starts with: the customer and the invoice's items, added up by product. */
delivery.get("/delivery-notes-from-invoice/:invoiceId", canWrite, async (c) => {
  const db = c.env.DB;
  const inv = await db.prepare(
    `SELECT i.id, i.number, cu.name AS recipient, cu.address, cu.phone FROM sales_invoices i JOIN customers cu ON cu.id = i.customer_id
      WHERE i.company_id = ? AND i.id = ?`,
  ).bind(c.get("companyId"), c.req.param("invoiceId")).first<{ id: string; number: string; recipient: string; address: string | null; phone: string | null }>();
  if (!inv) return c.json({ error: "not_found" }, 404);
  const { results } = await db.prepare(
    `SELECT l.product_id AS productId, CASE WHEN i.names_ar = 1 THEN COALESCE(p.name_ar, p.name) ELSE p.name END AS item, SUM(l.qty) AS qty
       FROM sales_invoice_lines l JOIN products p ON p.id = l.product_id JOIN sales_invoices i ON i.id = l.invoice_id
      WHERE l.invoice_id = ? GROUP BY l.product_id ORDER BY MIN(l.line_no)`,
  ).bind(inv.id).all();
  return c.json({ invoiceId: inv.id, invoiceNumber: inv.number, recipient: inv.recipient, recipientAddress: inv.address, recipientPhone: inv.phone, lines: results });
});

delivery.post("/delivery-notes", canWrite, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const b = await readJson(c);
  const errors: Record<string, string> = {};
  const date = typeof b?.date === "string" && ISO.test(b.date) ? b.date : null;
  if (!date) errors.date = "required";
  const recipient = text(b?.recipient, 200);
  if (!recipient) errors.recipient = "required";
  const raw = Array.isArray(b?.lines) ? b!.lines as Record<string, unknown>[] : [];
  const lines = raw
    .map((l) => ({ productId: typeof l?.productId === "string" ? l.productId : null, item: text(l?.item, 200), qty: l?.qty }))
    .filter((l) => l.item || l.qty);
  if (!lines.length) errors.lines = "required";
  if (lines.length > 200) errors.lines = "too_many";
  lines.forEach((l, i) => {
    if (!l.item) errors[`lines.${i}.item`] = "required";
    if (typeof l.qty !== "number" || !Number.isInteger(l.qty) || l.qty <= 0 || l.qty > 10_000_000) errors[`lines.${i}.qty`] = "invalid_number";
  });
  let invoiceId: string | null = null;
  if (typeof b?.invoiceId === "string" && b.invoiceId) {
    const inv = await db.prepare("SELECT id FROM sales_invoices WHERE company_id = ? AND id = ?").bind(co, b.invoiceId).first<{ id: string }>();
    if (!inv) errors.invoiceId = "not_found"; else invoiceId = inv.id;
  }
  const productIds = [...new Set(lines.map((l) => l.productId).filter(Boolean))] as string[];
  if (productIds.length) {
    const { results } = await db.prepare(`SELECT id FROM products WHERE company_id = ? AND id IN (${productIds.map(() => "?").join(",")})`)
      .bind(co, ...productIds).all<{ id: string }>();
    const ok = new Set(results.map((r) => r.id));
    lines.forEach((l) => { if (l.productId && !ok.has(l.productId)) l.productId = null; });
  }
  if (Object.keys(errors).length) return c.json({ error: "invalid", fields: errors }, 400);

  const id = crypto.randomUUID();
  const stmts = [
    db.prepare(
      `INSERT INTO delivery_notes (id, company_id, number, date, recipient, recipient_address, recipient_phone, invoice_id, notes, created_by)
       VALUES (?1, ?2, (SELECT COALESCE(MAX(number), 0) + 1 FROM delivery_notes WHERE company_id = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(id, co, date, recipient, text(b?.recipientAddress, 300), text(b?.recipientPhone, 40), invoiceId, text(b?.notes, 1000), c.get("user").id),
    ...lines.map((l, i) =>
      db.prepare("INSERT INTO delivery_note_lines (id, note_id, line_no, product_id, item, qty) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), id, i + 1, l.productId, l.item, l.qty as number)),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "delivery_notes", entityId: id, action: "create", after: { recipient, date, lines: lines.length } }),
  ];
  await db.batch(stmts);
  return c.json({ id }, 201);
});

delivery.post("/delivery-notes/:id/void", canVoid, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const b = await readJson(c);
  const reason = text(b?.reason, 300);
  if (!reason) return c.json({ error: "invalid", fields: { reason: "required" } }, 400);
  const n = await db.prepare("SELECT id, status FROM delivery_notes WHERE company_id = ? AND id = ?").bind(co, c.req.param("id")).first<{ id: string; status: string }>();
  if (!n) return c.json({ error: "not_found" }, 404);
  if (n.status !== "active") return c.json({ error: "conflict", detail: "already_void" }, 409);
  await db.batch([
    db.prepare("UPDATE delivery_notes SET status = 'void', void_reason = ? WHERE id = ?").bind(reason, n.id),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "delivery_notes", entityId: n.id, action: "void", after: { reason } }),
  ]);
  return c.json({ ok: true });
});
