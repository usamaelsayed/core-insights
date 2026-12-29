import { Hono } from "hono";
import { insertStmt, readFields, uniqueError, updateStmt, v, type Spec } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
import { customerScope } from "../lib/scope";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";
import { nextEmployeeCode } from "./hr";

// Master data: company settings, customers, products, suppliers, the sales map
// (regions → territories → bricks), reps and which bricks they cover.
export const masters = new Hono<AppEnv>();

const ownerOnly = requireRole("owner");
const salesAdmin = requireRole("owner", "accountant", "sales_manager");
const financeAdmin = requireRole("owner", "accountant");
const mapAdmin = requireRole("owner", "sales_manager");
const staff = requireRole("owner", "accountant", "sales_manager", "warehouse", "viewer");
const MONEY_MAX = 100_000_000_00; // 100M EGP in piastres

const invalid = (c: any, fields: Record<string, string>) => c.json({ error: "invalid", fields }, 400);

/** Runs the change plus an audit row in one batch; maps UNIQUE errors to field errors. */
async function save(c: any, stmts: D1PreparedStatement[], audit: Parameters<typeof auditStmt>[1], unique: Record<string, string> = {}) {
  try {
    await c.env.DB.batch([...stmts, auditStmt(c.env.DB, audit)]);
    return null;
  } catch (e) {
    return invalid(c, uniqueError(e, unique));
  }
}

// ───────────────────────── Company settings ─────────────────────────

const SETTINGS: Spec = {
  nameAr: { col: "name_ar", check: v.text(120) },
  nameEn: { col: "name_en", check: v.text(120) },
  address: { col: "address", check: v.optText(300) },
  phone: { col: "phone", check: v.optText(60) },
  email: { col: "email", check: v.optText(120) },
  website: { col: "website", check: v.optText(120) },
  taxId: { col: "tax_id", check: v.optText(40) },
  commercialReg: { col: "commercial_reg", check: v.optText(40) },
  defaultCreditLimit: { col: "default_credit_limit", check: v.int(0, MONEY_MAX) },
  defaultTermsDays: { col: "default_terms_days", check: v.int(0, 365) },
  nearLimitBp: { col: "near_limit_bp", check: v.int(0, 10_000) },
  defaultVatBp: { col: "default_vat_bp", check: v.int(0, 10_000) },
  dormantDays: { col: "dormant_days", check: v.int(1, 3650) },
  expiryWarnDays: { col: "expiry_warn_days", check: v.int(1, 3650) },
  expiryCriticalDays: { col: "expiry_critical_days", check: v.int(1, 3650) },
  defaultReorderLevel: { col: "default_reorder_level", check: v.int(0, 10_000_000) },
  openingCash: { col: "opening_cash", check: v.int(-MONEY_MAX, MONEY_MAX) },
  cashStartDate: { col: "cash_start_date", check: v.optDate() },
};

masters.get("/settings", async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT name_ar AS nameAr, name_en AS nameEn, address, phone, email, website, tax_id AS taxId, commercial_reg AS commercialReg,
            default_credit_limit AS defaultCreditLimit, default_terms_days AS defaultTermsDays, near_limit_bp AS nearLimitBp,
            default_vat_bp AS defaultVatBp, dormant_days AS dormantDays, expiry_warn_days AS expiryWarnDays,
            expiry_critical_days AS expiryCriticalDays, default_reorder_level AS defaultReorderLevel,
            opening_cash AS openingCash, cash_start_date AS cashStartDate
       FROM companies WHERE id = ?`,
  )
    .bind(c.get("companyId"))
    .first();
  return c.json(row);
});

masters.patch("/settings", ownerOnly, async (c) => {
  const co = c.get("companyId");
  const { values, errors, empty } = readFields(await readJson(c), SETTINGS, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const db = c.env.DB;
  const cols = Object.keys(values);
  const before = await db.prepare(`SELECT ${cols.join(", ")} FROM companies WHERE id = ?`).bind(co).first();
  await db.batch([
    db.prepare(`UPDATE companies SET ${cols.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...cols.map((k) => values[k] as any), co),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "companies", entityId: co, action: "update", before, after: values }),
  ]);
  return c.json({ ok: true });
});

// ───────────────────────── Customers ─────────────────────────

const CUSTOMER: Spec = {
  name: { col: "name", check: v.text(150) },
  code: { col: "code", check: v.optText(30) },
  type: { col: "type", check: v.oneOf("pharmacy", "warehouse", "distributor", "hospital", "other") },
  brickId: { col: "brick_id", check: v.id() },
  phone: { col: "phone", check: v.optText(60) },
  address: { col: "address", check: v.optText(300) },
  taxId: { col: "tax_id", check: v.optText(40) },
  creditLimit: { col: "credit_limit", check: v.optInt(0, MONEY_MAX) }, // null = company default
  termsDays: { col: "terms_days", check: v.optInt(0, 365) },
};

async function brickExists(db: D1Database, co: string, brickId: unknown) {
  return !!(await db.prepare("SELECT 1 FROM bricks WHERE company_id = ? AND id = ?").bind(co, brickId).first());
}

masters.post("/customers", salesAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const { values, errors } = readFields(body, { ...CUSTOMER, type: { col: "type", check: (x) => (x == null ? { ok: true, value: "pharmacy" } : CUSTOMER.type.check(x)) } }, "create");
  if (!errors.brickId && !(await brickExists(db, co, values.brick_id))) errors.brickId = "not_found";
  const opening = v.optInt(-MONEY_MAX, MONEY_MAX)(body?.openingBalance);
  if (!opening.ok) errors.openingBalance = opening.error;
  if (Object.keys(errors).length) return invalid(c, errors);
  if (!values.code) {
    const r = await db
      .prepare("SELECT COALESCE(MAX(CAST(substr(code, 2) AS INTEGER)), 0) + 1 AS n FROM customers WHERE company_id = ? AND code GLOB 'c[0-9]*'")
      .bind(co)
      .first<{ n: number }>();
    values.code = `c${r?.n ?? 1}`;
  }
  const id = crypto.randomUUID();
  const row = { id, company_id: co, ...values, opening_balance: opening.ok ? opening.value ?? 0 : 0 };
  const fail = await save(c, [insertStmt(db, "customers", row)], { companyId: co, userId: c.get("user").id, entity: "customers", entityId: id, action: "create", after: row }, { name: "name", code: "code" });
  return fail ?? c.json({ id, code: values.code }, 201);
});

masters.patch("/customers/:id", salesAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const body = await readJson(c);
  const spec = { ...CUSTOMER, active: { col: "active", check: v.bool() } };
  const { values, errors, empty } = readFields(body, spec, "update");
  if (values.code === null) errors.code = "required";
  if (values.brick_id && !(await brickExists(db, co, values.brick_id))) errors.brickId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  const before = await db.prepare("SELECT * FROM customers WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(db, "customers", values, co, id)], { companyId: co, userId: c.get("user").id, entity: "customers", entityId: id, action: "update", before, after: values }, { name: "name", code: "code" });
  return fail ?? c.json({ ok: true });
});

/**
 * Delete a customer entered by mistake. Only when nothing points at them: no
 * invoice, receipt or return in any status (drafts and voids included) and no
 * opening balance. Anyone with history is turned off (active = 0) instead.
 */
masters.delete("/customers/:id", salesAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const before = await db.prepare("SELECT * FROM customers WHERE company_id = ? AND id = ?").bind(co, id).first<{ opening_balance: number }>();
  if (!before) return c.json({ error: "not_found" }, 404);
  const use = await db.prepare(
    `SELECT (SELECT COUNT(*) FROM sales_invoices WHERE company_id = ?1 AND customer_id = ?2) AS invoices,
            (SELECT COUNT(*) FROM receipts WHERE company_id = ?1 AND customer_id = ?2) AS receipts,
            (SELECT COUNT(*) FROM credit_notes WHERE company_id = ?1 AND customer_id = ?2) AS returns`,
  ).bind(co, id).first<{ invoices: number; receipts: number; returns: number }>();
  if (use && (use.invoices || use.receipts || use.returns || before.opening_balance)) {
    return c.json({ error: "in_use", ...use, openingBalance: before.opening_balance }, 409);
  }
  try {
    await db.batch([
      db.prepare("DELETE FROM customers WHERE company_id = ? AND id = ?").bind(co, id),
      auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "customers", entityId: id, action: "delete", before }),
    ]);
  } catch {
    // Something else still points at the customer.
    return c.json({ error: "in_use" }, 409);
  }
  return c.json({ ok: true });
});

/** Customers with no history at all: no invoices, receipts, returns, opening balance, visits or plan rows. */
export const UNUSED_CUSTOMER = `cu.opening_balance = 0
  AND NOT EXISTS (SELECT 1 FROM sales_invoices x WHERE x.customer_id = cu.id)
  AND NOT EXISTS (SELECT 1 FROM receipts x WHERE x.customer_id = cu.id)
  AND NOT EXISTS (SELECT 1 FROM credit_notes x WHERE x.customer_id = cu.id)
  AND NOT EXISTS (SELECT 1 FROM visits x WHERE x.customer_id = cu.id)
  AND NOT EXISTS (SELECT 1 FROM plan_items x WHERE x.customer_id = cu.id)`;

/** Delete many customers at once. Only those with no history go; the rest are reported back untouched. */
masters.post("/customers/bulk-delete", salesAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const ids = Array.isArray(body?.ids) ? [...new Set(body!.ids.filter((x): x is string => typeof x === "string"))] : [];
  if (!ids.length || ids.length > 1000) return c.json({ error: "invalid", fields: { ids: "required" } }, 400);
  const scope = customerScope(c);
  const deleted: string[] = [];
  const kept: { id: string; name: string }[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const marks = chunk.map(() => "?").join(",");
    const { results } = await db.prepare(
      `SELECT cu.*, (${UNUSED_CUSTOMER}) AS unused FROM customers cu
        WHERE cu.company_id = ? AND cu.id IN (${marks}) AND ${scope.sql}`,
    ).bind(co, ...chunk, ...scope.params).all<Record<string, unknown> & { id: string; name: string; unused: number }>();
    const go = results.filter((r) => r.unused);
    results.filter((r) => !r.unused).forEach((r) => kept.push({ id: r.id, name: r.name }));
    if (!go.length) continue;
    const stmts = (r: (typeof go)[number]) => {
      const { unused: _u, ...before } = r;
      return [
        db.prepare("DELETE FROM customers WHERE company_id = ? AND id = ?").bind(co, r.id),
        auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "customers", entityId: r.id, action: "delete", before }),
      ];
    };
    try {
      await db.batch(go.flatMap(stmts));
      go.forEach((r) => deleted.push(r.id));
    } catch {
      // Something else still points at one of them: try one by one.
      for (const r of go) {
        try { await db.batch(stmts(r)); deleted.push(r.id); } catch { kept.push({ id: r.id, name: r.name }); }
      }
    }
  }
  return c.json({ deleted: deleted.length, kept });
});

// ───────────────────────── Products ─────────────────────────

const PRODUCT: Spec = {
  name: { col: "name", check: v.text(150) },
  nameAr: { col: "name_ar", check: v.optText(150) },
  sku: { col: "sku", check: v.text(40) },
  pack: { col: "pack", check: v.optText(60) },
  etaItemCode: { col: "eta_item_code", check: v.optText(40) },
  vatBp: { col: "vat_bp", check: v.optInt(0, 10_000) }, // null = company default
  reorderLevel: { col: "reorder_level", check: v.optInt(0, 10_000_000) },
  listPrice: { col: "list_price", check: v.int(0, MONEY_MAX) },
};

masters.get("/products", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.sku, p.name, p.name_ar AS nameAr, p.pack, p.eta_item_code AS etaItemCode, p.vat_bp AS vatBp, p.reorder_level AS reorderLevel,
            p.list_price AS listPrice, p.active,
            COALESCE((SELECT SUM(on_hand) FROM v_batch_stock s WHERE s.product_id = p.id), 0) AS onHand,
            (SELECT COUNT(*) FROM batches b WHERE b.product_id = p.id) AS batches
       FROM products p WHERE p.company_id = ? ORDER BY p.active DESC, p.name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

masters.post("/products", financeAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const spec = { ...PRODUCT, listPrice: { col: "list_price", check: v.optInt(0, MONEY_MAX) } };
  const { values, errors } = readFields(body, spec, "create");
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const row = { id, company_id: co, ...values, list_price: values.list_price ?? 0 };
  const fail = await save(c, [insertStmt(db, "products", row)], { companyId: co, userId: c.get("user").id, entity: "products", entityId: id, action: "create", after: row }, { name: "name", sku: "sku" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/products/:id", financeAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), { ...PRODUCT, active: { col: "active", check: v.bool() } }, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  const before = await db.prepare("SELECT * FROM products WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(db, "products", values, co, id)], { companyId: co, userId: c.get("user").id, entity: "products", entityId: id, action: "update", before, after: values }, { name: "name", sku: "sku" });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Suppliers ─────────────────────────

const SUPPLIER: Spec = {
  name: { col: "name", check: v.text(150) },
  phone: { col: "phone", check: v.optText(60) },
  taxId: { col: "tax_id", check: v.optText(40) },
  termsDays: { col: "terms_days", check: v.optInt(0, 365) },
  openingBalance: { col: "opening_balance", check: v.int(-MONEY_MAX, MONEY_MAX) },
};

masters.get("/suppliers", staff, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, s.phone, s.tax_id AS taxId, s.terms_days AS termsDays, s.opening_balance AS openingBalance,
            s.opening_balance
              + COALESCE((SELECT SUM(amount) FROM supplier_bills b WHERE b.supplier_id = s.id AND b.status = 'posted'), 0)
              - COALESCE((SELECT SUM(amount) FROM supplier_payments p WHERE p.supplier_id = s.id AND p.status = 'posted'), 0) AS balance
       FROM suppliers s WHERE s.company_id = ? ORDER BY s.name`,
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

masters.post("/suppliers", financeAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const spec = { ...SUPPLIER, openingBalance: { col: "opening_balance", check: v.optInt(-MONEY_MAX, MONEY_MAX) } };
  const { values, errors } = readFields(await readJson(c), spec, "create");
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const row = { id, company_id: co, ...values, opening_balance: values.opening_balance ?? 0 };
  const fail = await save(c, [insertStmt(db, "suppliers", row)], { companyId: co, userId: c.get("user").id, entity: "suppliers", entityId: id, action: "create", after: row }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/suppliers/:id", financeAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), SUPPLIER, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  const before = await db.prepare("SELECT * FROM suppliers WHERE company_id = ? AND id = ?").bind(co, id).first();
  if (!before) return c.json({ error: "not_found" }, 404);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(db, "suppliers", values, co, id)], { companyId: co, userId: c.get("user").id, entity: "suppliers", entityId: id, action: "update", before, after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Sales map: regions, territories, bricks ─────────────────────────

masters.get("/geo", async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const today = new Date().toISOString().slice(0, 10);
  const [head, regions, territories, bricks] = await db.batch([
    db.prepare(
      `SELECT e.id, e.full_name AS name, e.job_title AS jobTitle FROM companies co
         JOIN employees e ON e.id = co.sales_head_employee_id WHERE co.id = ?`,
    ).bind(co),
    db.prepare(
      `SELECT g.id, g.name, g.manager_employee_id AS managerId, e.full_name AS manager
         FROM regions g LEFT JOIN employees e ON e.id = g.manager_employee_id
        WHERE g.company_id = ? ORDER BY g.name`,
    ).bind(co),
    db.prepare("SELECT id, region_id AS regionId, name FROM territories WHERE company_id = ? ORDER BY name").bind(co),
    db
      .prepare(
        `SELECT b.id, b.territory_id AS territoryId, b.code, b.sector,
                a.rep_id AS repId, r.name AS rep, r.employee_id AS repEmployeeId, a.valid_from AS since,
                (SELECT COUNT(*) FROM customers cu WHERE cu.brick_id = b.id) AS customers
           FROM bricks b
           LEFT JOIN rep_brick_assignments a ON a.brick_id = b.id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)
           LEFT JOIN reps r ON r.id = a.rep_id
          WHERE b.company_id = ?1 ORDER BY b.code`,
      )
      .bind(co, today),
  ]);
  return c.json({ head: head.results[0] ?? null, regions: regions.results, territories: territories.results, bricks: bricks.results });
});

/** An employee who can run a level of the map: exists and has not left. */
async function activeEmployee(db: D1Database, co: string, id: unknown) {
  return !!(await db.prepare("SELECT 1 FROM employees WHERE company_id = ? AND id = ? AND status = 'active'").bind(co, id).first());
}

/** Who runs the whole country: the sales head (business unit or sales manager). */
masters.post("/sales-head", mapAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const id = v.optId()(body?.employeeId);
  if (!id.ok) return invalid(c, { employeeId: id.error });
  if (id.value && !(await activeEmployee(db, co, id.value))) return invalid(c, { employeeId: "not_found" });
  const fail = await save(c, [db.prepare("UPDATE companies SET sales_head_employee_id = ? WHERE id = ?").bind(id.value ?? null, co)], { companyId: co, userId: c.get("user").id, entity: "companies", entityId: co, action: "update", after: { salesHead: id.value ?? null } });
  return fail ?? c.json({ ok: true });
});

/**
 * What the org chart should look like according to the map:
 *   region manager -> sales head
 *   rep            -> manager of the region their areas are in
 * A rep whose areas sit in regions with different managers is a conflict and
 * is left alone. Only differences are returned.
 */
async function alignment(db: D1Database, co: string) {
  const today = new Date().toISOString().slice(0, 10);
  const [head, regions, cover, emps] = await db.batch([
    db.prepare("SELECT sales_head_employee_id AS id FROM companies WHERE id = ?").bind(co),
    db.prepare("SELECT manager_employee_id AS managerId FROM regions WHERE company_id = ? AND manager_employee_id IS NOT NULL").bind(co),
    db.prepare(
      `SELECT r.employee_id AS employeeId, g.manager_employee_id AS managerId
         FROM rep_brick_assignments a
         JOIN reps r ON r.id = a.rep_id
         JOIN bricks b ON b.id = a.brick_id
         JOIN territories t ON t.id = b.territory_id
         JOIN regions g ON g.id = t.region_id
        WHERE a.company_id = ?1 AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)
          AND r.active = 1 AND r.employee_id IS NOT NULL`,
    ).bind(co, today),
    db.prepare(
      `SELECT e.id, e.full_name AS name, e.manager_id AS managerId, m.full_name AS manager
         FROM employees e LEFT JOIN employees m ON m.id = e.manager_id
        WHERE e.company_id = ? AND e.status = 'active'`,
    ).bind(co),
  ]);
  const headId = (head.results[0] as { id: string | null } | undefined)?.id ?? null;
  const byId = new Map((emps.results as { id: string; name: string; managerId: string | null; manager: string | null }[]).map((e) => [e.id, e]));

  const want = new Map<string, { to: string; role: "regionManager" | "rep" }>();
  if (headId && byId.has(headId)) {
    for (const r of regions.results as { managerId: string }[]) if (r.managerId !== headId) want.set(r.managerId, { to: headId, role: "regionManager" });
  }
  const repBosses = new Map<string, Set<string>>();
  for (const x of cover.results as { employeeId: string; managerId: string | null }[]) {
    if (!x.managerId || x.managerId === x.employeeId) continue; // region with nobody running it: nothing to align to
    if (!repBosses.has(x.employeeId)) repBosses.set(x.employeeId, new Set());
    repBosses.get(x.employeeId)!.add(x.managerId);
  }
  const conflicts: { id: string; name: string }[] = [];
  for (const [emp, bosses] of repBosses) {
    if (want.has(emp) || emp === headId) continue; // managers who also cover an area keep their own line
    if (bosses.size > 1) {
      const e = byId.get(emp);
      if (e) conflicts.push({ id: emp, name: e.name });
      continue;
    }
    want.set(emp, { to: [...bosses][0], role: "rep" });
  }

  const changes: { id: string; name: string; role: "regionManager" | "rep"; fromId: string | null; from: string | null; toId: string; to: string }[] = [];
  for (const [id, w] of want) {
    const e = byId.get(id);
    const boss = byId.get(w.to);
    if (!e || !boss || e.managerId === w.to) continue;
    changes.push({ id, name: e.name, role: w.role, fromId: e.managerId, from: e.manager, toId: w.to, to: boss.name });
  }
  return { changes, conflicts };
}

/** Manager updates for these changes, or null if they would make a loop in the chart. */
async function managerUpdates(db: D1Database, co: string, changes: { id: string; toId: string }[]) {
  const { results } = await db.prepare("SELECT id, manager_id AS managerId FROM employees WHERE company_id = ?").bind(co).all<{ id: string; managerId: string | null }>();
  const boss = new Map(results.map((e) => [e.id, e.managerId]));
  for (const ch of changes) boss.set(ch.id, ch.toId);
  for (const ch of changes) {
    const seen = new Set<string>();
    for (let at: string | null | undefined = ch.id; at; at = boss.get(at)) {
      if (seen.has(at)) return null;
      seen.add(at);
    }
  }
  return changes.map((ch) => db.prepare("UPDATE employees SET manager_id = ? WHERE company_id = ? AND id = ?").bind(ch.toId, co, ch.id));
}

/**
 * The rep covering this area reports to the area's region manager: the update to make, if any.
 * Skipped when the region has no manager, the rep runs it, or it would make a loop.
 */
async function managerFromArea(db: D1Database, co: string, brickId: string, employeeId: string) {
  const r = await db.prepare(
    `SELECT g.manager_employee_id AS mgr, (SELECT manager_id FROM employees WHERE company_id = ?1 AND id = ?3) AS cur
       FROM bricks b JOIN territories t ON t.id = b.territory_id JOIN regions g ON g.id = t.region_id WHERE b.company_id = ?1 AND b.id = ?2`,
  ).bind(co, brickId, employeeId).first<{ mgr: string | null; cur: string | null }>();
  if (!r?.mgr || r.mgr === employeeId || r.mgr === r.cur) return [];
  return (await managerUpdates(db, co, [{ id: employeeId, toId: r.mgr }])) ?? [];
}

masters.get("/sales-structure/alignment", async (c) => c.json(await alignment(c.env.DB, c.get("companyId"))));

/** Applies the alignment: each listed person gets the manager the map says. */
masters.post("/sales-structure/align", mapAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const { changes } = await alignment(db, co);
  if (!changes.length) return c.json({ ok: true, changed: 0 });
  // Refuse a set of changes that would make a loop in the chart.
  const updates = await managerUpdates(db, co, changes);
  if (!updates) return invalid(c, { align: "cycle" });
  const fail = await save(
    c,
    updates,
    { companyId: co, userId: c.get("user").id, entity: "employees", entityId: co, action: "update", after: { alignToSalesMap: changes.map((ch) => ({ id: ch.id, from: ch.fromId, to: ch.toId })) } },
  );
  return fail ?? c.json({ ok: true, changed: changes.length });
});

masters.post("/regions", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), { name: { col: "name", check: v.text(100) } }, "create");
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(c.env.DB, "regions", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "regions", entityId: id, action: "create", after: values }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/regions/:id", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors, empty } = readFields(await readJson(c), { name: { col: "name", check: v.text(100) }, managerId: { col: "manager_employee_id", check: v.optId() } }, "update");
  if (values.manager_employee_id && !(await activeEmployee(c.env.DB, co, values.manager_employee_id))) errors.managerId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(c.env.DB, "regions", values, co, c.req.param("id"))], { companyId: co, userId: c.get("user").id, entity: "regions", entityId: c.req.param("id"), action: "update", after: values }, { name: "name" });
  if (fail) return fail;
  // A new region manager: the region's reps report to them, and they report to the sales head.
  if (values.manager_employee_id) {
    const db = c.env.DB;
    const mgr = values.manager_employee_id as string;
    const { changes } = await alignment(db, co);
    const mine = changes.filter((ch) => ch.toId === mgr || ch.id === mgr);
    const updates = mine.length ? await managerUpdates(db, co, mine) : null;
    if (updates) await save(c, updates, { companyId: co, userId: c.get("user").id, entity: "employees", entityId: co, action: "update", after: { alignToSalesMap: mine.map((ch) => ({ id: ch.id, from: ch.fromId, to: ch.toId })) } });
  }
  return c.json({ ok: true });
});

const TERRITORY: Spec = { name: { col: "name", check: v.text(100) }, regionId: { col: "region_id", check: v.id() } };

masters.post("/territories", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), TERRITORY, "create");
  if (!errors.regionId && !(await c.env.DB.prepare("SELECT 1 FROM regions WHERE company_id = ? AND id = ?").bind(co, values.region_id).first())) errors.regionId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(c.env.DB, "territories", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "territories", entityId: id, action: "create", after: values }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/territories/:id", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors, empty } = readFields(await readJson(c), TERRITORY, "update");
  if (values.region_id && !(await c.env.DB.prepare("SELECT 1 FROM regions WHERE company_id = ? AND id = ?").bind(co, values.region_id).first())) errors.regionId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(c.env.DB, "territories", values, co, c.req.param("id"))], { companyId: co, userId: c.get("user").id, entity: "territories", entityId: c.req.param("id"), action: "update", after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
});

const BRICK: Spec = {
  code: { col: "code", check: v.text(60) },
  territoryId: { col: "territory_id", check: v.id() },
  sector: { col: "sector", check: v.oneOf("private", "public") },
};

masters.post("/bricks", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const body = await readJson(c);
  const { values, errors } = readFields({ sector: "private", ...body }, BRICK, "create");
  if (!errors.territoryId && !(await c.env.DB.prepare("SELECT 1 FROM territories WHERE company_id = ? AND id = ?").bind(co, values.territory_id).first())) errors.territoryId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(c.env.DB, "bricks", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "bricks", entityId: id, action: "create", after: values }, { code: "code" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/bricks/:id", mapAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors, empty } = readFields(await readJson(c), BRICK, "update");
  if (values.territory_id && !(await c.env.DB.prepare("SELECT 1 FROM territories WHERE company_id = ? AND id = ?").bind(co, values.territory_id).first())) errors.territoryId = "not_found";
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(c.env.DB, "bricks", values, co, c.req.param("id"))], { companyId: co, userId: c.get("user").id, entity: "bricks", entityId: c.req.param("id"), action: "update", after: values }, { code: "code" });
  return fail ?? c.json({ ok: true });
});

/**
 * Hand a brick to a rep (or to nobody) from a date. The current assignment is
 * closed the day before, so past sales keep the rep who made them.
 */
masters.post("/bricks/:id/assign", mapAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const brickId = c.req.param("id");
  const body = await readJson(c);
  const from = v.date()(body?.from);
  const rep = v.optId()(body?.repId);
  const errors: Record<string, string> = {};
  if (!from.ok) errors.from = from.error;
  if (!rep.ok) errors.repId = rep.error;
  if (!(await brickExists(db, co, brickId))) return c.json({ error: "not_found" }, 404);
  if (rep.ok && rep.value && !(await db.prepare("SELECT 1 FROM reps WHERE company_id = ? AND id = ? AND active = 1").bind(co, rep.value).first())) errors.repId = "not_found";
  if (Object.keys(errors).length || !from.ok || !rep.ok) return invalid(c, errors);
  const fromDate = from.value as string;
  const repId = rep.value as string | null;

  const later = await db
    .prepare("SELECT 1 FROM rep_brick_assignments WHERE company_id = ? AND brick_id = ? AND valid_from >= ?")
    .bind(co, brickId, fromDate)
    .first();
  if (later) return invalid(c, { from: "must_be_after_current" });
  const dayBefore = new Date(Date.parse(fromDate) - 86_400_000).toISOString().slice(0, 10);
  const id = crypto.randomUUID();
  const stmts = [
    db.prepare("UPDATE rep_brick_assignments SET valid_to = ? WHERE company_id = ? AND brick_id = ? AND (valid_to IS NULL OR valid_to >= ?)").bind(dayBefore, co, brickId, fromDate),
    ...(repId
      ? [db.prepare("INSERT INTO rep_brick_assignments (id, company_id, rep_id, brick_id, valid_from) VALUES (?, ?, ?, ?, ?)").bind(id, co, repId, brickId, fromDate)]
      : []),
  ];
  if (repId) {
    const emp = await db.prepare("SELECT employee_id FROM reps WHERE company_id = ? AND id = ?").bind(co, repId).first<{ employee_id: string | null }>();
    if (emp?.employee_id) stmts.push(...(await managerFromArea(db, co, brickId, emp.employee_id)));
  }
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "bricks", entityId: brickId, action: "update", after: { repId, from: fromDate } });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Reps ─────────────────────────
// A rep is the sales side of an employee: creating a rep also creates the
// employee (or links an existing one), and name and hire date stay in step.
// Who a rep reports to lives on the employee, in the org chart.

const REP: Spec = {
  name: { col: "name", check: v.text(120) },
  code: { col: "code", check: v.optText(30) },
  tier: { col: "tier", check: v.optText(40) },
  hiringDate: { col: "hiring_date", check: v.optDate() },
};

masters.get("/reps/all", async (c) => {
  const today = new Date().toISOString().slice(0, 10);
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.code, r.name, r.tier, r.hiring_date AS hiringDate, r.active, r.employee_id AS employeeId,
            m.full_name AS manager,
            (SELECT GROUP_CONCAT(b.code, ', ') FROM rep_brick_assignments a JOIN bricks b ON b.id = a.brick_id
              WHERE a.rep_id = r.id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)) AS bricks,
            (SELECT u.full_name FROM memberships mb JOIN users u ON u.id = mb.user_id WHERE mb.company_id = r.company_id AND mb.rep_id = r.id AND mb.active = 1) AS login
       FROM reps r
       LEFT JOIN employees e ON e.id = r.employee_id
       LEFT JOIN employees m ON m.id = e.manager_id
      WHERE r.company_id = ?1 ORDER BY r.active DESC, r.name`,
  )
    .bind(c.get("companyId"), today)
    .all();
  return c.json(results);
});

masters.post("/reps", mapAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const { values, errors } = readFields(body, REP, "create");
  const emp = v.optId()(body?.employeeId);
  if (!emp.ok) errors.employeeId = emp.error;
  let employeeId = emp.ok ? (emp.value as string | null) : null;
  if (employeeId) {
    const e = await db.prepare("SELECT status, (SELECT 1 FROM reps WHERE company_id = ?1 AND employee_id = ?2) AS isRep FROM employees WHERE company_id = ?1 AND id = ?2").bind(co, employeeId).first<{ status: string; isRep: number | null }>();
    if (!e || e.status !== "active") errors.employeeId = "not_found";
    else if (e.isRep) errors.employeeId = "already_used";
  }
  // Optional: the area they cover and from when (the rep's first day if not given).
  const brick = v.optId()(body?.brickId);
  const from = v.optDate()(body?.from);
  if (!brick.ok) errors.brickId = brick.error;
  if (!from.ok) errors.from = from.error;
  const brickId = brick.ok ? (brick.value as string | null) : null;
  const fromDate = (from.ok && from.value ? from.value : values.hiring_date ?? new Date().toISOString().slice(0, 10)) as string;
  if (brickId) {
    if (!(await brickExists(db, co, brickId))) errors.brickId = "not_found";
    else if (await db.prepare("SELECT 1 FROM rep_brick_assignments WHERE company_id = ? AND brick_id = ? AND valid_from >= ?").bind(co, brickId, fromDate).first()) errors.from = "must_be_after_current";
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  if (!values.code) {
    const r = await db.prepare("SELECT COALESCE(MAX(CAST(substr(code, 2) AS INTEGER)), 0) + 1 AS n FROM reps WHERE company_id = ? AND code GLOB 'r[0-9]*'").bind(co).first<{ n: number }>();
    values.code = `r${r?.n ?? 1}`;
  }
  const stmts: D1PreparedStatement[] = [];
  if (!employeeId) {
    employeeId = crypto.randomUUID();
    stmts.push(insertStmt(db, "employees", { id: employeeId, company_id: co, code: await nextEmployeeCode(db, co), full_name: values.name, hire_date: values.hiring_date }));
  }
  const id = crypto.randomUUID();
  stmts.push(insertStmt(db, "reps", { id, company_id: co, employee_id: employeeId, ...values }));
  if (brickId) {
    const dayBefore = new Date(Date.parse(fromDate) - 86_400_000).toISOString().slice(0, 10);
    stmts.push(
      db.prepare("UPDATE rep_brick_assignments SET valid_to = ? WHERE company_id = ? AND brick_id = ? AND (valid_to IS NULL OR valid_to >= ?)").bind(dayBefore, co, brickId, fromDate),
      db.prepare("INSERT INTO rep_brick_assignments (id, company_id, rep_id, brick_id, valid_from) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), co, id, brickId, fromDate),
    );
    // The rep reports to the area's region manager (a new employee has no manager yet, so no loop is possible).
    const g = await db.prepare("SELECT g.manager_employee_id AS mgr FROM bricks b JOIN territories t ON t.id = b.territory_id JOIN regions g ON g.id = t.region_id WHERE b.company_id = ? AND b.id = ?").bind(co, brickId).first<{ mgr: string | null }>();
    if (g?.mgr && g.mgr !== employeeId) stmts.push(...((await managerUpdates(db, co, [{ id: employeeId, toId: g.mgr }])) ?? []));
  }
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "reps", entityId: id, action: "create", after: { ...values, employee_id: employeeId, brickId, from: brickId ? fromDate : undefined } }, { code: "code" });
  return fail ?? c.json({ id, code: values.code, employeeId }, 201);
});

masters.patch("/reps/:id", mapAdmin, async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const id = c.req.param("id");
  const { values, errors, empty } = readFields(await readJson(c), { ...REP, active: { col: "active", check: v.bool() } }, "update");
  if (values.code === null) errors.code = "required";
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const before = await db.prepare("SELECT * FROM reps WHERE company_id = ? AND id = ?").bind(co, id).first<{ employee_id: string | null }>();
  if (!before) return c.json({ error: "not_found" }, 404);
  const stmts = [updateStmt(db, "reps", values, co, id)];
  const empSync: Record<string, unknown> = {};
  if ("name" in values) empSync.full_name = values.name;
  if ("hiring_date" in values) empSync.hire_date = values.hiring_date;
  if (before.employee_id && Object.keys(empSync).length) stmts.push(updateStmt(db, "employees", empSync, co, before.employee_id));
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "reps", entityId: id, action: "update", before, after: values }, { code: "code" });
  return fail ?? c.json({ ok: true });
});

// ───────────────────────── Cash categories ─────────────────────────

const CATEGORY: Spec = {
  name: { col: "name", check: v.text(100) },
  flow: { col: "flow", check: v.oneOf("in", "out") },
  pnlTreatment: { col: "pnl_treatment", check: v.oneOf("other_income", "operating_expense", "inventory_cogs", "not_in_pnl") },
};

masters.get("/cash-categories", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id, name, flow, pnl_treatment AS pnlTreatment, active FROM cash_categories WHERE company_id = ? ORDER BY flow, name",
  )
    .bind(c.get("companyId"))
    .all();
  return c.json(results);
});

masters.post("/cash-categories", financeAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors } = readFields(await readJson(c), CATEGORY, "create");
  if (Object.keys(errors).length) return invalid(c, errors);
  const id = crypto.randomUUID();
  const fail = await save(c, [insertStmt(c.env.DB, "cash_categories", { id, company_id: co, ...values })], { companyId: co, userId: c.get("user").id, entity: "cash_categories", entityId: id, action: "create", after: values }, { name: "name" });
  return fail ?? c.json({ id }, 201);
});

masters.patch("/cash-categories/:id", financeAdmin, async (c) => {
  const co = c.get("companyId");
  const { values, errors, empty } = readFields(await readJson(c), { ...CATEGORY, active: { col: "active", check: v.bool() } }, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(c.env.DB, "cash_categories", values, co, c.req.param("id"))], { companyId: co, userId: c.get("user").id, entity: "cash_categories", entityId: c.req.param("id"), action: "update", after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
});
