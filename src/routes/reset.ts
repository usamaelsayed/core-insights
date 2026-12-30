import { Hono } from "hono";
import { auditStmt, requireRole } from "../lib/guard";
import { readJson } from "../lib/validate";
import type { AppEnv } from "../types";

/**
 * Wipe a company's data but keep the company itself: its details and rules,
 * expense categories, the team (logins, roles, invitations), the organization
 * set-up (departments, positions, branch stores) and the audit log.
 *
 * Reps linked to a login or invitation are kept (a rep member must point at a
 * rep record); their brick assignments go with the sales map.
 *
 * Children are deleted before parents because D1 enforces foreign keys. It all
 * runs as one batch, so it either happens completely or not at all.
 */
export const reset = new Hono<AppEnv>();

// Tables whose rows all go, in delete order (children first).
const WIPE = [
  "drafts",
  "notifications",
  "notice_state",
  "sample_invoices",
  "delivery_note_lines",
  "delivery_notes",
  "visit_unlocks",
  "target_lines",
  "targets",
  "activity_events",
  "activities",
  "service_types",
  "visit_samples",
  "visit_products",
  "visits",
  "plan_items",
  "plan_weeks",
  "visit_plans",
  "doctor_class_log",
  "doctors",
  "crm_settings",
  "payroll_lines",
  "payroll_runs",
  "penalties",
  "advances",
  "allowance_claims",
  "leave_requests",
  "receipt_allocations",
  "supplier_payment_allocations",
  "eta_submissions",
  "credit_note_lines",
  "credit_notes",
  "sales_invoice_lines",
  "receipts",
  "sales_invoices",
  "supplier_payments",
  "supplier_bills",
  "stock_adjustment_lines",
  "stock_adjustments",
  "stock_transfer_lines",
  "stock_transfers",
  "stock_movements",
  "batches",
  "goods_receipts",
  "cash_transfers",
  "cash_entries",
  "price_list_items",
  "price_lists",
  "customers",
  "products",
  "suppliers",
  "rep_brick_assignments",
  "approval_requests",
] as const;

const KEPT_REP = `(id IN (SELECT rep_id FROM memberships WHERE company_id = ?1 AND rep_id IS NOT NULL)
               OR id IN (SELECT rep_id FROM invitations WHERE company_id = ?1 AND rep_id IS NOT NULL))`;

/** What would be deleted, for the confirmation screen. */
reset.get("/reset", requireRole("owner"), async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const count = (sql: string) => db.prepare(sql).bind(co);
  const rows = await db.batch<{ n: number }>([
    count("SELECT COUNT(*) AS n FROM customers WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM products WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM sales_invoices WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM receipts WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM credit_notes WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM goods_receipts WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM suppliers WHERE company_id = ?1"),
    count("SELECT COUNT(*) AS n FROM cash_entries WHERE company_id = ?1"),
    count(`SELECT COUNT(*) AS n FROM reps WHERE company_id = ?1 AND NOT ${KEPT_REP}`),
    count("SELECT COUNT(*) AS n FROM bricks WHERE company_id = ?1"),
    count(`SELECT COUNT(*) AS n FROM employees WHERE company_id = ?1 AND user_id IS NULL
             AND id NOT IN (SELECT employee_id FROM reps WHERE company_id = ?1 AND employee_id IS NOT NULL AND ${KEPT_REP})`),
  ]);
  const [customers, products, invoices, receipts, returns, stockIns, suppliers, cashEntries, reps, bricks, employees] = rows.map((r) => r.results[0]?.n ?? 0);
  return c.json({ customers, products, invoices, receipts, returns, stockIns, suppliers, cashEntries, reps, bricks, employees });
});

reset.post("/reset", requireRole("owner"), async (c) => {
  const db = c.env.DB;
  const co = c.get("companyId");
  const body = await readJson(c);
  const company = await db.prepare("SELECT name_ar, name_en FROM companies WHERE id = ?").bind(co).first<{ name_ar: string; name_en: string }>();
  if (!company) return c.json({ error: "not_found" }, 404);
  const typed = typeof body?.confirm === "string" ? body.confirm.trim() : "";
  if (!typed || (typed !== company.name_ar.trim() && typed !== company.name_en.trim())) {
    return c.json({ error: "invalid", fields: { confirm: "name_mismatch" } }, 400);
  }

  const stmts = [
    ...WIPE.map((t) => db.prepare(`DELETE FROM ${t} WHERE company_id = ?1`).bind(co)),
    db.prepare("UPDATE reps SET manager_id = NULL WHERE company_id = ?1").bind(co),
    db.prepare("UPDATE employees SET manager_id = NULL, dotted_manager_id = NULL WHERE company_id = ?1").bind(co),
    db.prepare("UPDATE regions SET manager_employee_id = NULL WHERE company_id = ?1").bind(co),
    db.prepare("UPDATE companies SET sales_head_employee_id = NULL WHERE id = ?1").bind(co),
    db.prepare(`DELETE FROM reps WHERE company_id = ?1 AND NOT ${KEPT_REP}`).bind(co),
    // Employees go too, except those who have a login or a kept rep record.
    db.prepare("DELETE FROM employees WHERE company_id = ?1 AND user_id IS NULL AND id NOT IN (SELECT employee_id FROM reps WHERE company_id = ?1 AND employee_id IS NOT NULL)").bind(co),
    // The stock store of a rep who is gone goes with them (kept reps keep theirs, empty).
    db.prepare("DELETE FROM stores WHERE company_id = ?1 AND kind = 'rep' AND rep_id NOT IN (SELECT id FROM reps WHERE company_id = ?1)").bind(co),
    db.prepare("DELETE FROM bricks WHERE company_id = ?1").bind(co),
    db.prepare("DELETE FROM territories WHERE company_id = ?1").bind(co),
    db.prepare("DELETE FROM regions WHERE company_id = ?1").bind(co),
    db.prepare("UPDATE number_series SET next_no = 1 WHERE company_id = ?1").bind(co),
    auditStmt(db, { companyId: co, userId: c.get("user").id, entity: "companies", entityId: co, action: "delete", after: { reset: "all_data", keep: "details, settings, team, cash categories" } }),
  ];
  await db.batch(stmts);
  return c.json({ ok: true });
});
