import type { ImportPayload, ImportReport } from "./types";

// Initial data import (PRD FR-8.1). Validates the whole file in memory, builds
// every row, and only then writes everything in ONE D1 batch (a transaction):
// either all of it lands or none of it does. A dry run returns the same report
// without writing.

const MAX_PARAMS = 100; // D1 limit on bound parameters per statement

const money = (egp: number) => Math.round(egp * 100);
const egp = (p: number) => Math.round(p) / 100;

/** Folds Arabic spelling variants (hamza forms, alef maqsura, ta marbuta) and spaces. */
export function normName(s: string): string {
  return s
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[ً-ْـ]/g, "") // diacritics and tatweel
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const METHODS = new Set(["cash", "vf_cash", "instapay", "bank_transfer", "cheque"]);
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);

type Row = (string | number | null)[];

function insertMany(db: D1Database, table: string, cols: string[], rows: Row[]): D1PreparedStatement[] {
  const per = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const ph = `(${cols.map(() => "?").join(",")})`;
    out.push(
      db.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${chunk.map(() => ph).join(",")}`).bind(...chunk.flat()),
    );
  }
  return out;
}

export async function runImport(
  db: D1Database,
  companyId: string,
  userId: string,
  p: ImportPayload,
  dryRun: boolean,
): Promise<ImportReport> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const err = (m: string) => errors.length < 200 && errors.push(m);
  const report = (extra: Partial<ImportReport> = {}): ImportReport => ({
    ok: errors.length === 0,
    dryRun,
    errors,
    warnings,
    counts: {},
    totals: { salesNet: 0, receipts: 0, openingBalances: 0, customerBalances: 0, stockUnits: 0, stockValueAtCost: 0 },
    ...extra,
  });

  if (!p || p.version !== 1) {
    err("Unsupported file: expected version 1");
    return report();
  }
  for (const k of ["geography", "reps", "suppliers", "products", "customers", "batches", "invoices", "receipts", "cashEntries"] as const) {
    if (!Array.isArray(p[k])) err(`Missing list: ${k}`);
  }
  if (errors.length) return report();

  // Only into an empty company: this is the first load, not a merge.
  const existing = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM customers WHERE company_id = ?1) + (SELECT COUNT(*) FROM batches WHERE company_id = ?1)
            + (SELECT COUNT(*) FROM sales_invoices WHERE company_id = ?1) + (SELECT COUNT(*) FROM products WHERE company_id = ?1)
            + (SELECT COUNT(*) FROM bricks WHERE company_id = ?1) + (SELECT COUNT(*) FROM rep_brick_assignments WHERE company_id = ?1) AS n`,
    )
    .bind(companyId)
    .first<{ n: number }>();
  if (existing?.n) {
    err("This company already has data. The import only runs into an empty company (use Settings › Reset first).");
    return report();
  }

  const co = await db
    .prepare("SELECT default_credit_limit, default_terms_days FROM companies WHERE id = ?")
    .bind(companyId)
    .first<{ default_credit_limit: number; default_terms_days: number }>();
  const defaultTerms = p.settings?.defaultTermsDays ?? co?.default_terms_days ?? 60;

  const stmts: D1PreparedStatement[] = [];
  const id = () => crypto.randomUUID();

  // ---------- settings ----------
  const s = p.settings ?? {};
  const setCols: [string, unknown][] = [
    ["name_ar", s.nameAr],
    ["name_en", s.nameEn],
    ["address", s.address],
    ["phone", s.phone],
    ["email", s.email],
    ["website", s.website],
    ["currency", s.currency],
    ["default_credit_limit", s.defaultCreditLimit == null ? undefined : money(s.defaultCreditLimit)],
    ["default_terms_days", s.defaultTermsDays],
    ["dormant_days", s.dormantDays],
    ["expiry_warn_days", s.expiryWarnDays],
    ["expiry_critical_days", s.expiryCriticalDays],
    ["default_reorder_level", s.defaultReorderLevel],
    ["near_limit_bp", s.nearLimitPct == null ? undefined : Math.round(s.nearLimitPct * 10000)],
    ["opening_cash", s.openingCash == null ? undefined : money(s.openingCash)],
    ["cash_start_date", isDate(s.cashStartDate) ? s.cashStartDate : undefined],
  ];
  const sets = setCols.filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (sets.length) {
    stmts.push(
      db
        .prepare(`UPDATE companies SET ${sets.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`)
        .bind(...sets.map(([, v]) => v as string | number), companyId),
    );
  }

  // ---------- geography ----------
  const regionIds = new Map<string, string>();
  const territoryIds = new Map<string, string>();
  const brickIds = new Map<string, string>();
  const regionRows: Row[] = [], territoryRows: Row[] = [], brickRows: Row[] = [];
  const ensureBrick = (region: string, territory: string, brick: string, sector = "private") => {
    if (!regionIds.has(region)) {
      regionIds.set(region, id());
      regionRows.push([regionIds.get(region)!, companyId, region]);
    }
    const tKey = `${region}\u0000${territory}`;
    if (!territoryIds.has(tKey)) {
      territoryIds.set(tKey, id());
      territoryRows.push([territoryIds.get(tKey)!, companyId, regionIds.get(region)!, territory]);
    }
    if (!brickIds.has(brick)) {
      brickIds.set(brick, id());
      brickRows.push([brickIds.get(brick)!, companyId, territoryIds.get(tKey)!, brick, sector]);
    }
    return brickIds.get(brick)!;
  };
  for (const g of p.geography) {
    if (!g.region || !g.territory || !g.brick) err(`Geography row needs region, territory and brick: ${JSON.stringify(g)}`);
    else if (brickIds.has(g.brick)) warnings.push(`Brick "${g.brick}" listed twice; kept the first`);
    else ensureBrick(g.region, g.territory, g.brick, g.sector === "public" ? "public" : "private");
  }

  // ---------- employees (people and the org chart) ----------
  // Staff a reset kept (they have a login) are matched by code, then by name, and updated.
  const [oldEmps, oldReps, positions] = await db.batch([
    db.prepare("SELECT id, code, full_name AS name FROM employees WHERE company_id = ?").bind(companyId),
    db.prepare("SELECT id, code, name, employee_id AS employeeId FROM reps WHERE company_id = ?").bind(companyId),
    db.prepare("SELECT id, name, department_id AS departmentId FROM positions WHERE company_id = ? AND active = 1").bind(companyId),
  ]);
  type OldEmp = { id: string; code: string | null; name: string };
  const oldEmpList = oldEmps.results as OldEmp[];
  const oldRepList = oldReps.results as { id: string; code: string; name: string; employeeId: string | null }[];
  const posByName = new Map((positions.results as { id: string; name: string; departmentId: string }[]).map((x) => [normName(x.name), x]));
  const empIds = new Map<string, { id: string; name: string; isNew: boolean }>(); // by code
  const empRows: Row[] = [];
  const empUpdates: D1PreparedStatement[] = [];
  const managerOf: [string, string, string][] = []; // [employee id, manager code, where]
  const usedEmp = new Set<string>();
  const findOldEmp = (code: string, name: string) =>
    oldEmpList.find((e) => e.code && e.code === code && !usedEmp.has(e.id)) ?? oldEmpList.find((e) => normName(e.name) === normName(name) && !usedEmp.has(e.id));
  (p.employees ?? []).forEach((e, i) => {
    const where = `Employee row ${i + 1}`;
    if (!e.code || !e.name) return err(`${where}: needs a code and a name`);
    if (empIds.has(e.code)) return err(`${where}: code ${e.code} used twice`);
    let pos: { id: string; departmentId: string } | undefined;
    if (e.position) {
      pos = posByName.get(normName(e.position));
      if (!pos) return err(`${where}: position "${e.position}" is not in Settings › Organization`);
    }
    const hire = isDate(e.hireDate) ? e.hireDate : null;
    const old = findOldEmp(e.code, e.name);
    if (old) {
      usedEmp.add(old.id);
      empIds.set(e.code, { id: old.id, name: e.name, isNew: false });
      empUpdates.push(
        db.prepare(
          `UPDATE employees SET code = ?, full_name = ?, position_id = COALESCE(?, position_id), department_id = COALESCE(?, department_id),
                  phone = COALESCE(?, phone), email = COALESCE(?, email), hire_date = COALESCE(?, hire_date) WHERE company_id = ? AND id = ?`,
        ).bind(e.code, e.name, pos?.id ?? null, pos?.departmentId ?? null, e.phone ?? null, e.email ?? null, hire, companyId, old.id),
      );
    } else {
      const eid = id();
      empIds.set(e.code, { id: eid, name: e.name, isNew: true });
      empRows.push([eid, companyId, e.code, e.name, pos?.id ?? null, pos?.departmentId ?? null, e.phone ?? null, e.email ?? null, hire, "active"]);
    }
    if (e.managerCode) managerOf.push([empIds.get(e.code)!.id, e.managerCode, where]);
  });
  const managerSet = new Map<string, string>();
  for (const [eid, mcode, where] of managerOf) {
    const m = empIds.get(mcode) ?? (() => { const o = oldEmpList.find((x) => x.code === mcode); return o ? { id: o.id } : undefined; })();
    if (!m) err(`${where}: manager code "${mcode}" is not in the employee list`);
    else if (m.id === eid) err(`${where}: an employee cannot be their own manager`);
    else managerSet.set(eid, m.id);
  }
  for (const start of managerSet.keys()) {
    const seen = new Set<string>();
    for (let cur: string | undefined = start; cur; cur = managerSet.get(cur)) {
      if (seen.has(cur)) { err(`The manager codes go round in a circle (${[...empIds].find(([, v]) => v.id === start)?.[0] ?? start})`); break; }
      seen.add(cur);
    }
  }

  // ---------- reps ----------
  // Every rep is also an employee (visits, requests and the org chart need one).
  const repIds = new Map<string, string>(); // by name and by code
  const repRows: Row[] = [], assignRows: Row[] = [];
  const repUpdates: D1PreparedStatement[] = [];
  const brickRep = new Map<string, { repId: string; from: string }[]>();
  for (const r of p.reps) {
    const emp = r.employeeCode ? empIds.get(r.employeeCode) ?? (() => { const o = oldEmpList.find((x) => x.code === r.employeeCode); return o ? { id: o.id, name: o.name, isNew: false } : undefined; })() : undefined;
    if (r.employeeCode && !emp) { err(`Rep ${r.employeeCode}: employee code is not in the employee list`); continue; }
    const code = r.code || r.employeeCode || "";
    const name = r.name || emp?.name || "";
    if (!name || !code) { err(`Rep needs a code and a name: ${JSON.stringify(r)}`); continue; }
    if (repIds.has(code) || repIds.has(name)) { err(`Rep listed twice: ${name}`); continue; }
    const kept = oldRepList.find((x) => x.code === code) ?? oldRepList.find((x) => normName(x.name) === normName(name)) ?? (emp ? oldRepList.find((x) => x.employeeId === emp.id) : undefined);
    // The rep's employee: the one named, the kept rep's own, a match by code/name, or a new one.
    let empId = emp?.id ?? kept?.employeeId ?? null;
    if (!empId) {
      const byName = [...empIds.values()].find((x) => normName(x.name) === normName(name)) ?? findOldEmp(code, name);
      if (byName) empId = byName.id;
    }
    if (!empId) {
      empId = id();
      empRows.push([empId, companyId, empIds.has(code) ? `r-${code}` : code, name, null, null, null, null, isDate(r.hiringDate) ? r.hiringDate : null, "active"]);
      empIds.set(empIds.has(code) ? `r-${code}` : code, { id: empId, name, isNew: true });
    }
    const rid = kept?.id ?? id();
    repIds.set(code, rid);
    repIds.set(name, rid);
    if (kept) repUpdates.push(db.prepare("UPDATE reps SET code = ?, name = ?, employee_id = ?, active = 1 WHERE company_id = ? AND id = ?").bind(code, name, empId, companyId, rid));
    else repRows.push([rid, companyId, code, name, r.tier ?? null, isDate(r.hiringDate) ? r.hiringDate : null, empId]);
    for (const b of r.bricks ?? []) {
      const bid = brickIds.get(b);
      if (!bid) { err(`Rep ${name}: brick "${b}" is not in the geography list`); continue; }
      if (brickRep.has(bid)) { err(`Brick "${b}" is assigned to more than one rep`); continue; }
      const from = isDate(r.validFrom) ? r.validFrom : "2000-01-01";
      brickRep.set(bid, [{ repId: rid, from }]);
      assignRows.push([id(), companyId, rid, bid, from, null]);
    }
  }
  const repFor = (brickId: string, date: string) =>
    brickRep.get(brickId)?.find((a) => a.from <= date)?.repId ?? null;

  // ---------- suppliers and products ----------
  const supplierIds = new Map<string, string>();
  const supplierRows: Row[] = [];
  for (const sp of p.suppliers) {
    if (!sp.name || supplierIds.has(sp.name)) continue;
    supplierIds.set(sp.name, id());
    supplierRows.push([supplierIds.get(sp.name)!, companyId, sp.name]);
  }
  const productIds = new Map<string, string>();
  const productRows: Row[] = [];
  p.products.forEach((pr, i) => {
    if (!pr.name) return err(`Product row ${i + 1} has no name`);
    if (productIds.has(pr.name)) return err(`Product listed twice: ${pr.name}`);
    productIds.set(pr.name, id());
    productRows.push([
      productIds.get(pr.name)!, companyId, `P${String(i + 1).padStart(3, "0")}`, pr.name,
      pr.reorderLevel ?? null, pr.active === false ? 0 : 1,
    ]);
  });

  // ---------- customers ----------
  type Cust = { id: string; brickId: string; terms: number };
  const custByName = new Map<string, Cust>();
  const custByNorm = new Map<string, Cust[]>();
  const custCodes = new Set<string>();
  const customerRows: Row[] = [];
  let unassigned = 0;
  let openingTotal = 0;
  for (const c of p.customers) {
    if (!c.name || !c.code) { err(`Customer needs a code and a name: ${JSON.stringify(c)}`); continue; }
    if (custCodes.has(c.code)) { err(`Customer code used twice: ${c.code}`); continue; }
    custCodes.add(c.code);
    let name = c.name;
    if (custByName.has(name)) {
      name = `${c.name} (${c.code})`;
      warnings.push(`Duplicate customer name "${c.name}": ${c.code} renamed to "${name}"`);
    }
    let brickId: string;
    if (c.brick && brickIds.has(c.brick)) brickId = brickIds.get(c.brick)!;
    else if (c.brick && c.region && c.territory) brickId = ensureBrick(c.region, c.territory, c.brick);
    else {
      const region = c.region ?? "No region";
      brickId = ensureBrick(region, "Unassigned", `Unassigned / ${region}`);
      unassigned++;
    }
    const cust = { id: id(), brickId, terms: c.termsDays ?? defaultTerms };
    custByName.set(name, cust);
    const n = normName(c.name);
    custByNorm.set(n, [...(custByNorm.get(n) ?? []), cust]);
    const ob = money(c.openingBalance ?? 0);
    openingTotal += ob;
    customerRows.push([
      cust.id, companyId, c.code, name, brickId,
      c.creditLimit == null ? null : money(c.creditLimit), c.termsDays ?? null, ob,
      c.phone ?? null, c.address ?? null,
    ]);
  }
  if (unassigned) warnings.push(`${unassigned} customers have no brick; placed under an "Unassigned" brick in their region, with no rep`);

  const fuzzyUsed = new Map<string, string>();
  const findCustomer = (name: string, where: string): Cust | null => {
    const exact = custByName.get(name);
    if (exact) return exact;
    const hits = custByNorm.get(normName(name ?? "")) ?? [];
    if (hits.length === 1) {
      fuzzyUsed.set(name, where);
      return hits[0]!;
    }
    err(`${where}: customer "${name}" ${hits.length > 1 ? "matches more than one customer" : "is not in the customer list"}`);
    return null;
  };

  // ---------- batches, goods receipts, opening stock ----------
  type Batch = { id: string; cost: number; price: number; receivedOn: string };
  const batchIds = new Map<string, Batch>(); // product \0 batchNo
  const batchRows: Row[] = [], grRows: Row[] = [], moveRows: Row[] = [];
  let maxReceiptNo = 0;
  const grIds = new Map<string, string>();
  const events: { date: string; order: number; batch: string; qty: number; where: string }[] = [];
  let grNo = 0;
  // Old workbooks name the product with its batch on the end ("Spotical tab SPO2501"); match the plain name.
  const productName = (name: string, batchNo: unknown) => {
    const n = String(name ?? "").trim();
    if (productIds.has(n)) return n;
    const tail = ` ${String(batchNo ?? "").trim()}`;
    const plain = n.endsWith(tail) ? n.slice(0, -tail.length).trim() : n;
    return productIds.has(plain) ? plain : n;
  };
  p.batches.forEach((b0, i) => {
    const where = `Batch row ${i + 1}`;
    const b = { ...b0, product: productName(b0.product, b0.batchNo), batchNo: String(b0.batchNo ?? "").trim() };
    const productId = productIds.get(b.product);
    if (!productId) return err(`${where}: product "${b.product}" is not in the product list`);
    if (!b.batchNo) return err(`${where}: missing batch number`);
    if (!isDate(b.date) || !isDate(b.expiryDate)) return err(`${where}: needs a receipt date and an expiry date`);
    if (!(b.qty > 0) || b.unitCost == null || b.salePrice == null) return err(`${where}: needs qty, cost and sale price`);
    const key = `${b.product}\u0000${b.batchNo}`;
    if (batchIds.has(key)) return err(`${where}: batch ${b.batchNo} of ${b.product} listed twice`);
    const opening = b.source === "Starting Stock";
    const supplierId = opening ? null : supplierIds.get(b.source) ?? null;
    if (!opening && !supplierId) return err(`${where}: supplier "${b.source}" is not in the supplier list`);
    const grKey = `${b.date}\u0000${b.source}`;
    if (!grIds.has(grKey)) {
      grIds.set(grKey, id());
      grNo++;
      grRows.push([grIds.get(grKey)!, companyId, `GR-${grNo}`, b.date, supplierId, opening ? 1 : 0, "posted", "Imported from Excel"]);
    }
    const bt = { id: id(), cost: money(b.unitCost), price: money(b.salePrice), receivedOn: b.date };
    batchIds.set(key, bt);
    batchRows.push([bt.id, companyId, productId, b.batchNo, b.expiryDate, bt.cost, bt.price, grIds.get(grKey)!, b.qty]);
    moveRows.push([id(), companyId, bt.id, b.date, b.qty, "receipt", "goods_receipt", grIds.get(grKey)!]);
    events.push({ date: b.date, order: 0, batch: key, qty: b.qty, where });
  });

  // ---------- invoices ----------
  // Lines with a negative quantity are returns typed as negative sales; they
  // become credit notes against the customer's earlier invoice for that batch.
  const invoiceRows: Row[] = [], lineRows: Row[] = [];
  const invoiceIds = new Map<string, { id: string; total: number; paid: number }>();
  type SoldLine = { lineId: string; invoiceId: string; invoiceNo: string; repId: string | null; date: string; qty: number; returned: number };
  const soldLines = new Map<string, SoldLine[]>(); // customerId \0 batchKey
  const returns: { where: string; invNo: string; date: string; cust: Cust; batchKey: string; productId: string; qty: number; unit: number; disc: number; cost: number; batchId: string }[] = [];
  let salesTotal = 0;
  let maxInvoiceNo = 0;
  let zeroLines = 0;
  const invoices = [...p.invoices].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || Number(a.number) - Number(b.number));
  for (const inv of invoices) {
    const where = `Invoice ${inv.number}`;
    if (!inv.number || !isDate(inv.date) || !Array.isArray(inv.lines) || !inv.lines.length) {
      err(`${where}: needs a number, a date and at least one line`);
      continue;
    }
    if (invoiceIds.has(inv.number)) { err(`${where}: number used twice`); continue; }
    const cust = findCustomer(inv.customer, where);
    if (!cust) continue;
    const invId = id();
    const repId = repFor(cust.brickId, inv.date);
    let subtotal = 0;
    let lineNo = 0;
    inv.lines.forEach((l0, i) => {
      const l = { ...l0, product: productName(l0.product, l0.batchNo), batchNo: String(l0.batchNo ?? "").trim() };
      const batchKey = `${l.product}\u0000${l.batchNo}`;
      const bt = batchIds.get(batchKey);
      if (!bt) return err(`${where} line ${i + 1}: batch ${l.batchNo} of "${l.product}" not found`);
      if (l.qty === 0 || l.qty == null) { zeroLines++; return; }
      if (!Number.isInteger(l.qty)) return err(`${where} line ${i + 1}: quantity must be a whole number`);
      const disc = Math.round((l.discountPct ?? 0) * 10000);
      if (disc < 0 || disc > 10000) return err(`${where} line ${i + 1}: discount must be between 0% and 100%`);
      const unit = l.unitPrice == null ? bt.price : money(l.unitPrice);
      if (l.qty < 0) {
        returns.push({ where: `${where} line ${i + 1}`, invNo: inv.number, date: inv.date, cust, batchKey, productId: productIds.get(l.product)!, qty: -l.qty, unit, disc, cost: bt.cost, batchId: bt.id });
        return;
      }
      const net = Math.round((l.qty * unit * (10000 - disc)) / 10000);
      subtotal += net;
      const lineId = id();
      lineRows.push([lineId, companyId, invId, ++lineNo, productIds.get(l.product)!, bt.id, l.qty, unit, disc, 0, net, 0, bt.cost]);
      moveRows.push([id(), companyId, bt.id, inv.date, -l.qty, "sale", "sales_invoice", invId]);
      events.push({ date: inv.date, order: 1, batch: batchKey, qty: -l.qty, where });
      const k = `${cust.id}\u0000${batchKey}`;
      soldLines.set(k, [...(soldLines.get(k) ?? []), { lineId, invoiceId: invId, invoiceNo: inv.number, repId, date: inv.date, qty: l.qty, returned: 0 }]);
    });
    const n = Number(inv.number);
    if (Number.isInteger(n) && n > maxInvoiceNo) maxInvoiceNo = n;
    if (!lineNo) continue; // nothing sold on it (e.g. only a return)
    invoiceIds.set(inv.number, { id: invId, total: subtotal, paid: 0 });
    salesTotal += subtotal;
    invoiceRows.push([
      invId, companyId, String(inv.number), inv.date, addDays(inv.date, cust.terms), cust.id, cust.brickId,
      repId, "posted", subtotal, 0, subtotal, new Date().toISOString(),
    ]);
  }
  if (zeroLines) warnings.push(`${zeroLines} invoice lines with quantity 0 were skipped`);
  if (lineRows.length) warnings.push("Invoices imported without VAT, as in the spreadsheet");

  // Returns → credit notes on the latest earlier invoice line with enough quantity
  // left; with no such sale, the goods were bought before the system started, so
  // the credit note goes against the customer's opening balance.
  const cnRows: Row[] = [], cnLineRows: Row[] = [];
  let returnsTotal = 0;
  returns.forEach((r, i) => {
    const orig = (soldLines.get(`${r.cust.id}\u0000${r.batchKey}`) ?? [])
      .filter((s) => s.date <= r.date && s.qty - s.returned >= r.qty)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    if (orig) orig.returned += r.qty;
    const net = Math.round((r.qty * r.unit * (10000 - r.disc)) / 10000);
    returnsTotal += net;
    const cnId = id();
    const number = `CN-${i + 1}`;
    cnRows.push([
      cnId, companyId, number, r.date, orig?.invoiceId ?? null, r.cust.id, orig?.repId ?? repFor(r.cust.brickId, r.date),
      `Return typed as a negative line on Excel invoice ${r.invNo}`, "posted", net, 0, net,
    ]);
    cnLineRows.push([id(), companyId, cnId, orig?.lineId ?? null, r.productId, r.batchId, r.qty, r.unit, r.disc, r.cost, 1, net, 0]);
    moveRows.push([id(), companyId, r.batchId, r.date, r.qty, "return", "credit_note", cnId]);
    events.push({ date: r.date, order: 0, batch: r.batchKey, qty: r.qty, where: r.where });
    warnings.push(
      orig
        ? `${r.where}: negative quantity imported as return ${number} against invoice ${orig.invoiceNo}`
        : `${r.where}: negative quantity imported as return ${number} against the opening balance (no earlier sale of that batch in the file)`,
    );
  });

  // Stock may never go below zero on any date (receipts count before sales on the same day).
  const onHand = new Map<string, number>();
  for (const e of events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)) {
    const q = (onHand.get(e.batch) ?? 0) + e.qty;
    onHand.set(e.batch, q);
    if (q < 0) err(`${e.where}: sells more of batch ${e.batch.split("\u0000")[1]} than was in stock on ${e.date}`);
  }

  // ---------- receipts ----------
  const receiptRows: Row[] = [], allocRows: Row[] = [];
  let receiptTotal = 0, noMethod = 0, allocated = 0;
  const receipts = [...p.receipts].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  let blankReceipts = 0;
  receipts.forEach((r, i) => {
    const where = `Receipt ${i + 1} (${r.date}, ${r.customer})`;
    if (r.amount == null || r.amount === 0) { blankReceipts++; return; }
    if (!isDate(r.date) || !(r.amount > 0)) return err(`${where}: needs a date and an amount above 0`);
    const cust = findCustomer(r.customer, where);
    if (!cust) return;
    let method = r.method;
    let notes = r.notes ?? null;
    if (!method) {
      method = "cash";
      noMethod++;
      notes = [notes, "Payment method not recorded in Excel"].filter(Boolean).join(" | ");
    }
    if (!METHODS.has(method)) return err(`${where}: unknown payment method "${method}"`);
    if (method === "cheque") return err(`${where}: cheques need a cheque number and due date; enter them after import`);
    const amount = money(r.amount);
    receiptTotal += amount;
    const rid = id();
    maxReceiptNo = Math.max(maxReceiptNo, i + 1);
    receiptRows.push([
      rid, companyId, `R-${i + 1}`, r.date, cust.id, method, amount, r.reference ?? null,
      repFor(cust.brickId, r.date), "posted", notes,
    ]);
    if (r.invoiceNumber) {
      const inv = invoiceIds.get(String(r.invoiceNumber));
      if (!inv) warnings.push(`${where}: invoice ${r.invoiceNumber} not found; left unallocated`);
      else {
        const amt = Math.min(amount, inv.total - inv.paid);
        if (amt > 0) {
          inv.paid += amt;
          allocated++;
          allocRows.push([companyId, rid, inv.id, amt]);
        }
      }
    }
  });
  if (blankReceipts) warnings.push(`${blankReceipts} receipt rows with no amount were skipped`);
  if (noMethod) warnings.push(`${noMethod} receipts had no payment method; imported as cash with a note to correct`);
  if (receiptRows.length - allocated > 0) {
    warnings.push(`${receiptRows.length - allocated} receipts are not linked to an invoice; they reduce the customer balance but not a specific invoice`);
  }
  for (const [name, where] of fuzzyUsed) warnings.push(`"${name}" matched by spelling variant (first seen in ${where})`);

  // ---------- cash entries ----------
  const cashRows: Row[] = [];
  if (p.cashEntries.length) {
    const { results } = await db.prepare("SELECT id, name FROM cash_categories WHERE company_id = ?").bind(companyId).all<{ id: string; name: string }>();
    const cats = new Map(results.map((c) => [c.name, c.id]));
    p.cashEntries.forEach((e, i) => {
      const where = `Cash entry ${i + 1}`;
      const cat = cats.get(e.category);
      if (!cat) return err(`${where}: unknown category "${e.category}"`);
      if (!isDate(e.date) || !(e.amount > 0) || !METHODS.has(e.method)) return err(`${where}: needs a date, an amount and a valid method`);
      const repId = e.rep ? repIds.get(e.rep) ?? null : null;
      if (e.rep && !repId) warnings.push(`${where}: rep "${e.rep}" not found; saved without a rep`);
      cashRows.push([id(), companyId, e.date, cat, e.description ?? null, money(e.amount), e.method, e.counterparty ?? null, repId, e.reference ?? null]);
    });
  } else {
    warnings.push("No expenses or other income in the file: net profit will equal gross profit until they are entered");
  }

  // ---------- report ----------
  let stockUnits = 0, stockValue = 0;
  for (const [key, q] of onHand) {
    stockUnits += q;
    stockValue += q * (batchIds.get(key)?.cost ?? 0);
  }
  const counts = {
    regions: regionRows.length, territories: territoryRows.length, bricks: brickRows.length, employees: empRows.length + empUpdates.length, reps: repRows.length + repUpdates.length,
    suppliers: supplierRows.length, products: productRows.length, customers: customerRows.length,
    batches: batchRows.length, invoices: invoiceRows.length, invoiceLines: lineRows.length, creditNotes: cnRows.length,
    receipts: receiptRows.length, allocations: allocRows.length, cashEntries: cashRows.length,
  };
  const totals = {
    salesNet: egp(salesTotal - returnsTotal),
    receipts: egp(receiptTotal),
    openingBalances: egp(openingTotal),
    customerBalances: egp(openingTotal + salesTotal - returnsTotal - receiptTotal),
    stockUnits,
    stockValueAtCost: egp(stockValue),
  };
  if (errors.length || dryRun) return report({ counts, totals });

  // Stock movements go in by date, stock in before stock out on the same day, so the
  // "never below zero" guard sees returns before the goods are sold again.
  moveRows.sort((x, y) => String(x[3]).localeCompare(String(y[3])) || Number(y[4]) - Number(x[4]));

  // ---------- write: one batch = one transaction ----------
  stmts.push(
    ...insertMany(db, "regions", ["id", "company_id", "name"], regionRows),
    ...insertMany(db, "territories", ["id", "company_id", "region_id", "name"], territoryRows),
    ...insertMany(db, "bricks", ["id", "company_id", "territory_id", "code", "sector"], brickRows),
    ...insertMany(db, "employees", ["id", "company_id", "code", "full_name", "position_id", "department_id", "phone", "email", "hire_date", "status"], empRows),
    ...empUpdates,
    ...[...managerSet].map(([eid, mid]) => db.prepare("UPDATE employees SET manager_id = ? WHERE company_id = ? AND id = ?").bind(mid, companyId, eid)),
    ...insertMany(db, "reps", ["id", "company_id", "code", "name", "tier", "hiring_date", "employee_id"], repRows),
    ...repUpdates,
    ...insertMany(db, "rep_brick_assignments", ["id", "company_id", "rep_id", "brick_id", "valid_from", "valid_to"], assignRows),
    ...insertMany(db, "suppliers", ["id", "company_id", "name"], supplierRows),
    ...insertMany(db, "products", ["id", "company_id", "sku", "name", "reorder_level", "active"], productRows),
    ...insertMany(db, "customers", ["id", "company_id", "code", "name", "brick_id", "credit_limit", "terms_days", "opening_balance", "phone", "address"], customerRows),
    ...insertMany(db, "goods_receipts", ["id", "company_id", "number", "date", "supplier_id", "is_opening", "status", "notes"], grRows),
    ...insertMany(db, "batches", ["id", "company_id", "product_id", "batch_no", "expiry_date", "unit_cost", "sale_price", "goods_receipt_id", "qty_received"], batchRows),
    ...insertMany(db, "sales_invoices", ["id", "company_id", "number", "date", "due_date", "customer_id", "brick_id", "rep_id", "status", "subtotal", "vat_total", "total", "posted_at"], invoiceRows),
    ...insertMany(db, "sales_invoice_lines", ["id", "company_id", "invoice_id", "line_no", "product_id", "batch_id", "qty", "unit_price", "discount_bp", "vat_bp", "net_amount", "vat_amount", "unit_cost"], lineRows),
    ...insertMany(db, "credit_notes", ["id", "company_id", "number", "date", "invoice_id", "customer_id", "rep_id", "reason", "status", "subtotal", "vat_total", "total"], cnRows),
    ...insertMany(db, "credit_note_lines", ["id", "company_id", "credit_note_id", "invoice_line_id", "product_id", "batch_id", "qty", "unit_price", "discount_bp", "unit_cost", "restock", "net_amount", "vat_amount"], cnLineRows),
    ...insertMany(db, "stock_movements", ["id", "company_id", "batch_id", "date", "qty", "type", "source_type", "source_id"], moveRows),
    ...insertMany(db, "receipts", ["id", "company_id", "number", "date", "customer_id", "method", "amount", "reference", "rep_id", "status", "notes"], receiptRows),
    ...insertMany(db, "receipt_allocations", ["company_id", "receipt_id", "invoice_id", "amount"], allocRows),
    ...insertMany(db, "cash_entries", ["id", "company_id", "date", "category_id", "description", "amount", "method", "counterparty", "rep_id", "reference"], cashRows),
    db.prepare("UPDATE number_series SET next_no = ? WHERE company_id = ? AND series = 'invoice'").bind(maxInvoiceNo + 1, companyId),
    db.prepare("UPDATE number_series SET prefix = 'R-', next_no = ? WHERE company_id = ? AND series = 'receipt'").bind(maxReceiptNo + 1, companyId), // numbers keep the sheet row, so skipped rows leave gaps
    db.prepare("UPDATE number_series SET prefix = 'GR-', next_no = ? WHERE company_id = ? AND series = 'goods_receipt'").bind(grNo + 1, companyId),
    db.prepare("UPDATE number_series SET prefix = 'CN-', next_no = ? WHERE company_id = ? AND series = 'credit_note'").bind(cnRows.length + 1, companyId),
    db
      .prepare("INSERT INTO audit_log (company_id, user_id, entity, entity_id, action, after_json, reason) VALUES (?, ?, 'import', ?, 'create', ?, ?)")
      .bind(companyId, userId, companyId, JSON.stringify({ counts, totals, warnings }), `Initial import from ${p.source ?? "file"}`),
  );
  await db.batch(stmts);
  return report({ counts, totals });
}
