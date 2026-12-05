import { Hono } from "hono";
import { insertStmt, readFields, uniqueError, updateStmt, v, type Spec } from "../lib/fields";
import { auditStmt, requireRole } from "../lib/guard";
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
    `SELECT name_ar AS nameAr, name_en AS nameEn, address, phone, email, website, tax_id AS taxId,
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

// ───────────────────────── Products ─────────────────────────

const PRODUCT: Spec = {
  name: { col: "name", check: v.text(150) },
  sku: { col: "sku", check: v.text(40) },
  pack: { col: "pack", check: v.optText(60) },
  etaItemCode: { col: "eta_item_code", check: v.optText(40) },
  vatBp: { col: "vat_bp", check: v.optInt(0, 10_000) }, // null = company default
  reorderLevel: { col: "reorder_level", check: v.optInt(0, 10_000_000) },
  listPrice: { col: "list_price", check: v.int(0, MONEY_MAX) },
};

masters.get("/products", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.sku, p.name, p.pack, p.eta_item_code AS etaItemCode, p.vat_bp AS vatBp, p.reorder_level AS reorderLevel,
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
  const [regions, territories, bricks] = await db.batch([
    db.prepare("SELECT id, name FROM regions WHERE company_id = ? ORDER BY name").bind(co),
    db.prepare("SELECT id, region_id AS regionId, name FROM territories WHERE company_id = ? ORDER BY name").bind(co),
    db
      .prepare(
        `SELECT b.id, b.territory_id AS territoryId, b.code, b.sector,
                a.rep_id AS repId, r.name AS rep, a.valid_from AS since,
                (SELECT COUNT(*) FROM customers cu WHERE cu.brick_id = b.id) AS customers
           FROM bricks b
           LEFT JOIN rep_brick_assignments a ON a.brick_id = b.id AND a.valid_from <= ?2 AND (a.valid_to IS NULL OR a.valid_to >= ?2)
           LEFT JOIN reps r ON r.id = a.rep_id
          WHERE b.company_id = ?1 ORDER BY b.code`,
      )
      .bind(co, today),
  ]);
  return c.json({ regions: regions.results, territories: territories.results, bricks: bricks.results });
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
  const { values, errors, empty } = readFields(await readJson(c), { name: { col: "name", check: v.text(100) } }, "update");
  if (Object.keys(errors).length) return invalid(c, errors);
  if (empty) return c.json({ ok: true });
  const fail = await save(c, [updateStmt(c.env.DB, "regions", values, co, c.req.param("id"))], { companyId: co, userId: c.get("user").id, entity: "regions", entityId: c.req.param("id"), action: "update", after: values }, { name: "name" });
  return fail ?? c.json({ ok: true });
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
  const fail = await save(c, stmts, { companyId: co, userId: c.get("user").id, entity: "reps", entityId: id, action: "create", after: { ...values, employee_id: employeeId } }, { code: "code" });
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
