import { useEffect, useRef, useState } from "react";
import { PrintButtons } from "../print";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { VoidButton } from "../components/entry";
import { Drafts, FreshForm, useFormParam } from "../components/drafts";
import { EntityForm, send, type Field } from "../components/form";
import { PeriodChips, usePeriod } from "../components/period";
import { Async, Badge, Card, DateRange, Kpi, PageHead, sum, Table } from "../components/ui";
import { date as fmtDate, egp, pct, today, yearStart } from "../format";
import { useI18n, useLabel, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"];
const useFinance = () => {
  const role = useCompany()?.role ?? "";
  return { canEdit: role === "owner" || role === "accountant" };
};

// ───────────────────────── Cash book ─────────────────────────

type Entry = { id: string; categoryId: string; repId: string | null; linked: number; date: string; amount: number; method: string; description: string | null; counterparty: string | null; reference: string | null; status: string; category: string; flow: string; rep: string | null };

type Account = { method: string; inflow: number; outflow: number; moved: number; balance: number };
type Move = { id: string; date: string; fromMethod: string; toMethod: string; amount: number; fee: number | null; feeCategoryId: string | null; notes: string | null; status: string };
const ACCOUNTS = ["cash", "vf_cash", "instapay", "bank_transfer"];
const useAccount = () => {
  const { t } = useI18n();
  return (m: string) => t(m === "bank_transfer" ? "acc_bank" : (m as Key));
};

/** Move money between the company's own accounts, or correct such a transfer. */
function MoveForm({ base, move, accounts, cats, onDone, onClose }: {
  base: string; move: Move | null; accounts: Account[]; cats: { id: string; name: string; flow: string; active: number }[]; onDone: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const acc = useAccount();
  const options = ACCOUNTS.map((m) => ({ value: m, label: acc(m) }));
  const outCats = cats.filter((k) => k.flow === "out" && (k.active || k.id === move?.feeCategoryId));
  const piastres = (v: unknown) => Math.round(Number(String(v ?? "").replace(/,/g, "")) * 100) || 0;
  const fields: Field[] = [
    { key: "fromMethod", label: t("moveFrom"), type: "select", required: true, options },
    { key: "toMethod", label: t("moveTo"), type: "select", required: true, options },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
    { key: "date", label: t("date"), type: "date", required: true },
    { key: "fee", label: `${t("moveFee")} (${t("egp")})`, type: "money", optional: true, hint: t("moveFeeHint") },
    { key: "feeCategoryId", label: t("moveFeeCat"), type: "select", required: true, options: outCats.map((k) => ({ value: k.id, label: k.name })), when: (s) => piastres(s.fee) > 0 },
    { key: "notes", label: t("notes"), wide: true },
  ];
  const bank = outCats.find((k) => /bank|بنك/i.test(k.name))?.id ?? outCats[0]?.id;
  // The balances already hold the transfer being corrected: take it out first.
  const now = (m: string) => (accounts.find((a) => a.method === m)?.balance ?? 0)
    + (move ? (move.fromMethod === m ? move.amount + (move.fee ?? 0) : 0) - (move.toMethod === m ? move.amount : 0) : 0);
  const after = (s: Record<string, string | boolean>) => {
    const from = String(s.fromMethod), to = String(s.toMethod), amount = piastres(s.amount);
    if (!from || !to) return null;
    if (from === to) return <div className="wide field-error">{t("prob_same_account")}</div>;
    const left = now(from) - amount - piastres(s.fee);
    return (
      <div className="wide move-after">
        <b>{t("moveAfter")}</b>
        {[[from, left], [to, now(to) + amount]].map(([m, v]) => (
          <div key={m}><span>{acc(String(m))}</span><span className={`num ${Number(v) < 0 ? "field-error" : ""}`} dir="ltr">{egp(now(String(m)))} → {egp(Number(v))}</span></div>
        ))}
        {amount > 0 && left < 0 && <small className="field-error">{t("moveShort")}</small>}
      </div>
    );
  };
  return (
    <Card title={t(move ? "moveEdit" : "moveMoney")}>
      <p className="muted small">{t("moveNote")}</p>
      <FreshForm><EntityForm key={move?.id ?? "new"} fields={fields} initial={move ? { ...move, feeCategoryId: move.feeCategoryId ?? undefined } : undefined}
        defaults={{ date: today(), fromMethod: "vf_cash", toMethod: "cash", feeCategoryId: bank }}
        submitLabel={t(move ? "saveChanges" : "moveMoney")} onCancel={onClose} extra={after}
        draft={{ kind: "cash_move", refId: move?.id, show: ["fromMethod", "toMethod", "amount"], onDelete: onClose }}
        onSubmit={async (v, d) => { await send(`${base}/cash-transfers${move ? `/${move.id}` : ""}`, move ? "PATCH" : "POST", v, d); onDone(); }} /></FreshForm>
    </Card>
  );
}

export function CashBook() {
  const { t, lang } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const { canEdit } = useFinance();
  const { range, set: setRange } = usePeriod();
  const q = useApi<Entry[]>(`${base}/cash-entries?from=${range.from}&to=${range.to}`);
  const pos = useApi<{ openingCash: number; startDate: string; accounts: Account[]; balance: number; chequesInHand: number }>(`${base}/cash-position`);
  const cats = useApi<{ id: string; name: string; flow: string; active: number }[]>(`${base}/cash-categories`);
  const reps = useApi<{ id: string; name: string; active: number }[]>(`${base}/reps`);
  const [form, setForm] = useFormParam();
  const acc = useAccount();
  const open = canEdit && form === "new";
  const moving = canEdit && !!form?.startsWith("move");
  const moveId = moving ? form!.slice(5) : "";
  const moves = useApi<Move[]>(`${base}/cash-transfers?from=${range.from}&to=${range.to}`);
  const listedMove = moves.data?.find((m) => m.id === moveId);
  const oneMove = useApi<Move[]>(moveId && moves.data && !listedMove ? `${base}/cash-transfers?id=${moveId}` : null);
  const move = listedMove ?? oneMove.data?.find((m) => m.id === moveId);
  const listed = q.data?.find((r) => r.id === form);
  // A draft can lead to an entry outside the dates on screen.
  const single = useApi<Entry[]>(canEdit && form && form !== "new" && !moving && q.data && !listed ? `${base}/cash-entries?id=${form}` : null);
  const found = canEdit ? listed ?? single.data?.find((r) => r.id === form) : undefined;
  const editing = found?.status === "posted" ? found : null;
  const formRef = useRef<HTMLDivElement>(null);
  // The list can be long: bring the form into view when Edit is pressed further down.
  useEffect(() => { if (editing) formRef.current?.scrollIntoView({ block: "center" }); }, [editing?.id]);
  const moveRef = useRef<HTMLDivElement>(null);
  const moveReady = moving && !!pos.data && !!cats.data && (!moveId || move?.status === "posted");
  useEffect(() => { if (moveReady) moveRef.current?.scrollIntoView({ block: "start" }); }, [moveReady, moveId]);
  const done = () => { setForm(null); q.reload(); pos.reload(); moves.reload(); };

  const fields: Field[] = [
    { key: "date", label: t("date"), type: "date", required: true },
    { key: "categoryId", label: t("category"), type: "select", required: true, options: (cats.data ?? []).filter((c) => c.active || c.id === editing?.categoryId).map((c) => ({ value: c.id, label: `${c.flow === "in" ? "↓" : "↑"} ${c.name}` })) },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
    { key: "method", label: t("method"), type: "select", required: true, options: METHODS.map((m) => ({ value: m, label: t(m as Key) })) },
    { key: "description", label: t("description"), wide: true },
    { key: "counterparty", label: t("counterparty") },
    { key: "reference", label: t("reference") },
    { key: "repId", label: t("rep"), type: "select", options: (reps.data ?? []).filter((r) => r.active || r.id === editing?.repId).map((r) => ({ value: r.id, label: r.name })) },
  ];

  return (
    <>
      <PageHead title={t("cashBook")}>
        <DateRange from={range.from} to={range.to} onChange={setRange} />
        {canEdit && !moving && <button onClick={() => setForm("move")}>{t("moveMoney")}</button>}
        {canEdit && !open && <button className="primary" onClick={() => setForm("new")}>{t("newEntry")}</button>}
      </PageHead>
      <PeriodChips range={range} set={setRange} />
      <Async q={pos}>
        {(p) => (
          <div className="kpis">
            <Kpi label={t("cashPosition")} value={egp(p.balance, false)} sub={`${t("openingCash")} ${egp(p.openingCash, false)} · ${t("since")} ${fmtDate(p.startDate)}`} tone={p.balance < 0 ? "bad" : "good"} />
            {p.accounts.map((m) => <Kpi key={m.method} label={acc(m.method)} value={egp(m.balance, false)} tone={m.balance < 0 ? "bad" : undefined}
              sub={<bdi dir="ltr">{`↓ ${egp(m.inflow, false)} · ↑ ${egp(m.outflow, false)}${m.moved ? ` · ⇄ ${m.moved > 0 ? "+" : "−"}${egp(Math.abs(m.moved), false)}` : ""}`}</bdi>} />)}
            <Kpi label={t("chequesInHand")} value={egp(p.chequesInHand, false)} tone="warn" />
          </div>
        )}
      </Async>
      {canEdit && <Drafts kinds={["cash", "cash_move"]} />}
      {open && cats.data && (
        <Card title={t("newEntry")}>
          <FreshForm><EntityForm fields={fields} defaults={{ date: today(), method: "cash" }} submitLabel={t("create")} onCancel={() => setForm(null)}
            draft={{ kind: "cash", show: ["categoryId", "amount"], onDelete: () => setForm(null) }}
            onSubmit={async (v, d) => { await send(`${base}/cash-entries`, "POST", v, d); done(); }} /></FreshForm>
        </Card>
      )}
      <div ref={formRef}>
        {editing && cats.data && reps.data && (
          <Card title={`${t("editEntry")}: ${editing.category}`}>
            {!!editing.linked && <p className="notice">{t("cashLinkedNote")}</p>}
            <FreshForm><EntityForm key={editing.id} fields={editing.linked ? fields.filter((f) => f.key !== "date" && f.key !== "amount") : fields} initial={editing}
              submitLabel={t("saveChanges")} onCancel={() => setForm(null)}
              draft={{ kind: "cash", refId: editing.id, show: ["categoryId", "amount"], onDelete: () => setForm(null) }}
              onSubmit={async (v, d) => { await send(`${base}/cash-entries/${editing.id}`, "PATCH", v, d); done(); }} /></FreshForm>
          </Card>
        )}
      </div>
      {moveReady && (
        <div ref={moveRef} style={{ scrollMarginTop: 72 }}>
          <MoveForm base={base} move={moveId ? move! : null} accounts={pos.data!.accounts} cats={cats.data!} onDone={done} onClose={() => setForm(null)} />
        </div>
      )}
      {!!moves.data?.length && (
        <Card title={t("moves")}>
          <Table rows={moves.data} cols={[
            { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
            { key: "fromMethod", label: t("moveFrom"), className: "strong", render: (r) => acc(r.fromMethod) },
            { key: "toMethod", label: t("moveTo"), className: "strong", render: (r) => acc(r.toMethod) },
            { key: "amount", label: t("amount"), num: true, render: (r) => egp(r.amount) },
            { key: "fee", label: t("moveFee"), num: true, render: (r) => (r.fee ? egp(r.fee) : "") },
            { key: "notes", label: t("notes"), className: "wrap", render: (r) => r.notes ?? "" },
            ...(canEdit ? [{ key: "x", label: "", className: "sticky-end", render: (r: Move) => (r.status === "posted" ? <span className="row-actions"><button type="button" className="small" onClick={() => setForm(`move:${r.id}`)}>{t("edit")}</button><VoidButton path={`${base}/cash-transfers/${r.id}/void`} onDone={done} /></span> : <Badge value={r.status} />) }]
              : [{ key: "status", label: t("status"), render: (r: Move) => <Badge value={r.status} /> }]),
          ]} brief={(r) => ({
            title: `${acc(r.fromMethod)} ${lang === "ar" ? "←" : "→"} ${acc(r.toMethod)}`, side: egp(r.amount),
            sub: [fmtDate(r.date), r.fee ? `${t("moveFee")} ${egp(r.fee)}` : "", r.notes].filter(Boolean).join(" · "), badge: r.status !== "posted" && <Badge value={r.status} />, off: r.status === "void",
          })} />
        </Card>
      )}
      <Async q={q}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
            { key: "category", label: t("category"), className: "strong" },
            { key: "description", label: t("description"), className: "wrap", render: (r) => r.description ?? "" },
            { key: "counterparty", label: t("counterparty"), className: "wrap", render: (r) => r.counterparty ?? "" },
            { key: "method", label: t("method"), render: (r) => label(r.method) },
            { key: "in", label: t("moneyIn"), num: true, render: (r) => (r.flow === "in" ? egp(r.amount) : ""), total: (rs) => egp(sum(rs.filter((r) => r.flow === "in" && r.status === "posted"), (r) => r.amount)) },
            { key: "out", label: t("moneyOut"), num: true, render: (r) => (r.flow === "out" ? egp(r.amount) : ""), total: (rs) => egp(sum(rs.filter((r) => r.flow === "out" && r.status === "posted"), (r) => r.amount)) },
            { key: "status", label: t("status"), render: (r) => <Badge value={r.status} />, className: "col-minor" },
            ...(canEdit ? [{ key: "x", label: "", className: "sticky-end", render: (r: Entry) => (r.status === "posted" ? <span className="row-actions"><button type="button" className="small" onClick={() => setForm(r.id)}>{t("edit")}</button><VoidButton path={`${base}/cash-entries/${r.id}/void`} onDone={done} /></span> : <Badge value={r.status} />) }] : []),
          ]} brief={(r) => ({
            title: r.category, side: <span dir="ltr" className={r.flow === "in" ? "in-text" : "out-text"}>{r.flow === "in" ? "+" : "−"}{egp(r.amount)}</span>,
            sub: [fmtDate(r.date), label(r.method), r.description ?? r.counterparty].filter(Boolean).join(" · "), badge: r.status !== "posted" && <Badge value={r.status} />, off: r.status === "void",
          })} />
        )}
      </Async>
    </>
  );
}

// ───────────────────────── Cheques ─────────────────────────

type Cheque = { id: string; number: string; date: string; amount: number; chequeNo: string; chequeBank: string | null; chequeDue: string; chequeStatus: string; customerId: string; customer: string };

export function Cheques() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const { canEdit } = useFinance();
  const q = useApi<Cheque[]>(`${base}/cheques`);
  const step = async (id: string, status: string) => {
    await api(`${base}/receipts/${id}/cheque`, { body: { status } });
    q.reload();
  };
  const next: Record<string, string[]> = { received: ["deposited", "bounced"], deposited: ["cleared", "bounced"] };
  const btn: Record<string, Key> = { deposited: "markDeposited", cleared: "markCleared", bounced: "markBounced" };
  return (
    <>
      <PageHead title={t("cheques")} />
      <Async q={q}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "chequeNo", label: t("chequeNo"), className: "strong" },
            { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`}>{r.customer}</Link> },
            { key: "chequeBank", label: t("chequeBank"), render: (r) => r.chequeBank ?? "" },
            { key: "number", label: t("receipt") },
            { key: "chequeDue", label: t("chequeDue"), render: (r) => <span className={r.chequeDue < today() && !["cleared", "bounced"].includes(r.chequeStatus) ? "field-error" : ""}>{fmtDate(r.chequeDue)}</span> },
            { key: "amount", label: t("amount"), num: true, render: (r) => egp(r.amount) },
            { key: "chequeStatus", label: t("status"), render: (r) => <Badge value={r.chequeStatus === "cleared" ? "ok" : r.chequeStatus === "bounced" ? "void" : "expiring"} label={t(r.chequeStatus as Key)} /> },
            ...(canEdit ? [{ key: "x", label: "", render: (r: Cheque) => (
              <span className="toolbar">{(next[r.chequeStatus] ?? []).map((s) => <button key={s} className={`small ${s === "bounced" ? "danger" : ""}`} onClick={() => step(r.id, s)}>{t(btn[s])}</button>)}</span>
            ) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

// ───────────────────────── Suppliers ─────────────────────────

type Supplier = { id: string; name: string; phone: string | null; taxId: string | null; termsDays: number | null; openingBalance: number; balance: number };
type Bill = { id: string; number: string; supplierRef: string | null; date: string; dueDate: string; amount: number; status: string; supplier: string; goodsReceipt: string | null; open: number };
type Payment = { id: string; number: string; date: string; method: string; amount: number; reference: string | null; status: string; supplier: string };

export function Suppliers() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const { canEdit } = useFinance();
  const sup = useApi<Supplier[]>(`${base}/suppliers`);
  const bills = useApi<Bill[]>(`${base}/supplier-bills`);
  const pays = useApi<Payment[]>(`${base}/supplier-payments`);
  const [formKey, setForm] = useFormParam();
  const form = !canEdit || !sup.data ? null : formKey === "supplier" || formKey === "bill" || formKey === "payment" ? formKey : sup.data.find((s) => s.id === formKey) ?? null;
  const reload = () => { sup.reload(); bills.reload(); pays.reload(); setForm(null); };
  const supOpts = (sup.data ?? []).map((s) => ({ value: s.id, label: s.name }));

  const supplierFields: Field[] = [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "phone", label: t("phone"), dir: "ltr" },
    { key: "taxId", label: t("taxId"), dir: "ltr" },
    { key: "termsDays", label: t("terms"), type: "int", optional: true },
    { key: "openingBalance", label: `${t("openingBalance")} (${t("egp")})`, type: "money", optional: true },
  ];
  const billFields: Field[] = [
    { key: "supplierId", label: t("supplier"), type: "select", required: true, options: supOpts },
    { key: "date", label: t("date"), type: "date", required: true },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
    { key: "supplierRef", label: t("supplierRef") },
    { key: "dueDate", label: t("dueDate"), type: "date" },
  ];
  const payFields: Field[] = [
    { key: "supplierId", label: t("supplier"), type: "select", required: true, options: supOpts },
    { key: "date", label: t("date"), type: "date", required: true },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
    { key: "method", label: t("method"), type: "select", required: true, options: METHODS.map((m) => ({ value: m, label: t(m as Key) })) },
    { key: "reference", label: t("reference") },
  ];

  return (
    <>
      <PageHead title={t("suppliers")}>
        {canEdit && !form && (
          <>
            <button onClick={() => setForm("supplier")}>{t("newSupplier")}</button>
            <button onClick={() => setForm("bill")}>{t("newBill")}</button>
            <button className="primary" onClick={() => setForm("payment")}>{t("newPayment")}</button>
          </>
        )}
      </PageHead>
      {form && (
        <Card title={form === "bill" ? t("newBill") : form === "payment" ? t("newPayment") : form === "supplier" ? t("newSupplier") : `${t("edit")}: ${form.name}`}>
          <FreshForm key={formKey}>{form === "bill" ? (
            <EntityForm draft={{ kind: "supplier_bill", show: ["supplierId", "amount"], onDelete: () => setForm(null) }} fields={billFields} defaults={{ date: today() }} submitLabel={t("create")} onCancel={() => setForm(null)} onSubmit={async (v, d) => { await send(`${base}/supplier-bills`, "POST", v, d); reload(); }} />
          ) : form === "payment" ? (
            <EntityForm draft={{ kind: "supplier_payment", show: ["supplierId", "amount"], onDelete: () => setForm(null) }} fields={payFields} defaults={{ date: today(), method: "bank_transfer" }} submitLabel={t("create")} onCancel={() => setForm(null)} onSubmit={async (v, d) => { await send(`${base}/supplier-payments`, "POST", v, d); reload(); }} />
          ) : (
            <EntityForm key={form === "supplier" ? "new" : form.id} fields={supplierFields} initial={form === "supplier" ? undefined : form}
              submitLabel={form === "supplier" ? t("create") : t("saveChanges")} onCancel={() => setForm(null)}
              draft={{ kind: "supplier", refId: form === "supplier" ? undefined : form.id, show: ["name"], onDelete: () => setForm(null) }}
              onSubmit={async (v, d) => { if (form === "supplier") await send(`${base}/suppliers`, "POST", v, d); else await send(`${base}/suppliers/${form.id}`, "PATCH", v, d); reload(); }} />
          )}</FreshForm>
        </Card>
      )}
      {canEdit && <Drafts kinds={["supplier", "supplier_bill", "supplier_payment"]} />}
      <Card title={t("suppliers")}>
        <Async q={sup}>
          {(rows) => (
            <Table rows={rows} onRow={canEdit ? (r) => setForm(r.id) : undefined} cols={[
              { key: "name", label: t("name"), className: "strong" },
              { key: "phone", label: t("phone"), render: (r) => <span dir="ltr">{r.phone ?? ""}</span> },
              { key: "termsDays", label: t("terms"), num: true, render: (r) => r.termsDays ?? "—" },
              { key: "balance", label: t("weOwe"), num: true, render: (r) => egp(r.balance), total: (rs) => egp(sum(rs, (r) => r.balance)) },
            ]} />
          )}
        </Async>
      </Card>
      <div className="grid2">
        <Card title={t("bills")}>
          <Async q={bills}>
            {(rows) => (
              <Table rows={rows} cols={[
                { key: "number", label: t("number"), className: "strong" },
                { key: "supplier", label: t("supplier") },
                { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
                { key: "dueDate", label: t("dueDate"), render: (r) => fmtDate(r.dueDate) },
                { key: "amount", label: t("amount"), num: true, render: (r) => egp(r.amount) },
                { key: "open", label: t("open"), num: true, render: (r) => (r.status === "posted" ? egp(r.open) : <Badge value="void" />) },
                ...(canEdit ? [{ key: "x", label: "", render: (r: Bill) => (r.status === "posted" ? <VoidButton path={`${base}/supplier-bills/${r.id}/void`} onDone={reload} /> : null) }] : []),
              ]} />
            )}
          </Async>
        </Card>
        <Card title={t("payments")}>
          <Async q={pays}>
            {(rows) => (
              <Table rows={rows} cols={[
                { key: "number", label: t("number"), className: "strong" },
                { key: "supplier", label: t("supplier") },
                { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
                { key: "method", label: t("method"), render: (r) => label(r.method) },
                { key: "amount", label: t("amount"), num: true, render: (r) => (r.status === "posted" ? egp(r.amount) : <Badge value="void" />) },
                ...(canEdit ? [{ key: "x", label: "", render: (r: Payment) => (r.status === "posted" ? <VoidButton path={`${base}/supplier-payments/${r.id}/void`} onDone={reload} /> : null) }] : []),
              ]} />
            )}
          </Async>
        </Card>
      </div>
    </>
  );
}

// ───────────────────────── Profit & loss ─────────────────────────

type Pnl = {
  grossSales: number; returns: number; netSales: number; cogs: number; grossProfit: number; grossMargin: number | null;
  stockWriteOffs: number; samplesAtCost: number; otherIncome: { name: string; amount: number }[]; otherIncomeTotal: number;
  expenses: { name: string; amount: number }[]; expensesTotal: number; netProfit: number; netMargin: number | null;
};

export function ProfitLoss() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const q = useApi<Pnl>(`/c/${companyId}/pnl?from=${range.from}&to=${range.to}`);
  const Row = ({ label, value, strong, minus, indent }: { label: string; value: number; strong?: boolean; minus?: boolean; indent?: boolean }) => (
    <tr className={strong ? "pnl-strong" : ""}><td className={indent ? "indent" : ""}>{label}</td><td className="num">{minus && value ? `(${egp(value)})` : egp(value)}</td></tr>
  );
  return (
    <>
      <PageHead title={t("pnl")}>
        <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        <PrintButtons />
      </PageHead>
      <Async q={q}>
        {(p) => (
          <>
            <div className="kpis">
              <Kpi label={t("sales")} value={egp(p.netSales, false)} sub={t("egp")} />
              <Kpi label={t("grossProfit")} value={egp(p.grossProfit, false)} sub={`${t("grossMargin")}: ${pct(p.grossMargin)}`} />
              <Kpi label={t("netProfit")} value={egp(p.netProfit, false)} sub={`${t("netMargin")}: ${pct(p.netMargin)}`} tone={p.netProfit < 0 ? "bad" : "good"} />
            </div>
            <Card>
              <table className="pnl">
                <tbody>
                  <Row label={t("grossSales")} value={p.grossSales} />
                  <Row label={t("lessReturns")} value={p.returns} minus />
                  <Row label={t("sales")} value={p.netSales} strong />
                  <Row label={t("cogs")} value={p.cogs} minus />
                  <Row label={t("grossProfit")} value={p.grossProfit} strong />
                  {p.stockWriteOffs !== 0 && <Row label={t("writeOffs")} value={p.stockWriteOffs} minus />}
                  {p.samplesAtCost !== 0 && <Row label={t("samplesCost")} value={p.samplesAtCost} minus />}
                  {p.otherIncome.map((x) => <Row key={x.name} label={x.name} value={x.amount} indent />)}
                  {p.expenses.map((x) => <Row key={x.name} label={x.name} value={x.amount} minus indent />)}
                  <Row label={t("expensesTotal")} value={p.expensesTotal} minus />
                  <Row label={t("netProfit")} value={p.netProfit} strong />
                </tbody>
              </table>
              <p className="muted small">{t("pnlNote")}</p>
            </Card>
          </>
        )}
      </Async>
    </>
  );
}
