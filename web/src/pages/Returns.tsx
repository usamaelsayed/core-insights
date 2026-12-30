import { draftDate, Drafts, FreshForm, itemsText, useDraft } from "../components/drafts";
import { useEffect, useState } from "react";
import { StorePicker, useStores } from "../components/stores";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { CustomerPicker, toPiastres, VoidButton, type EntryCustomer } from "../components/entry";
import { Async, Badge, Card, PageHead, sum, Table } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useCan, useCompany } from "../Layout";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

type CN = { id: string; number: string; date: string; status: string; total: number; reason: string; customerId: string; customer: string; invoiceNumber: string | null; invoiceId: string | null };

export function Returns() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const q = useApi<CN[]>(`${base}/credit-notes`);
  const canPost = ["owner", "accountant", "sales_manager"].includes(role);
  const canVoid = useCan().void;
  return (
    <>
      <PageHead title={t("returns")}>{canPost && <Link className="button primary" to="new">{t("newReturn")}</Link>}</PageHead>
      <Drafts kinds={["return"]} />
      <Async q={q}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "number", label: t("number"), className: "strong" },
            { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
            { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`}>{r.customer}</Link> },
            { key: "invoiceNumber", label: t("invoice"), render: (r) => (r.invoiceId ? <Link to={`../invoices/${r.invoiceId}`}>{r.invoiceNumber}</Link> : <span className="muted">{t("openingBalance")}</span>) },
            { key: "reason", label: t("reason") },
            { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
            { key: "total", label: `${t("total")} (${t("egp")})`, num: true, render: (r) => egp(r.total), total: (rs) => egp(sum(rs.filter((r) => r.status === "posted"), (r) => r.total)) },
            ...(canVoid ? [{ key: "x", label: "", render: (r: CN) => (r.status === "posted" ? <VoidButton path={`${base}/credit-notes/${r.id}/void`} onDone={q.reload} /> : null) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

type Returnable = { id: string; lineNo: number; product: string; batchNo: string; qty: number; unitPrice: number; discountBp: number; returnable: number };
type Batch = { id: string; product: string; batchNo: string; expiryDate: string; onHand: number; salePrice: number };

export function NewReturn() {
  return <FreshForm><ReturnForm /></FreshForm>;
}

function ReturnForm() {
  const { t, lang } = useI18n();
  const problemText = useProblems();
  const { companyId } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const base = `/c/${companyId}`;
  const [mode, setMode] = useState<"invoice" | "none">("invoice");
  const [invNo, setInvNo] = useState("");
  const [invoice, setInvoice] = useState<{ id: string; number: string; customer: string } | null>(null);
  const [lines, setLines] = useState<Returnable[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [customer, setCustomer] = useState<EntryCustomer | null>(null);
  const inv = useApi<{ batches: Batch[] }>(mode === "none" ? `${base}/inventory` : null);
  const [free, setFree] = useState<{ key: number; batchId: string; qty: string; price: string; restock: boolean }[]>([{ key: 1, batchId: "", qty: "", price: "", restock: true }]);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState("");
  // Where returned goods go back to: empty = the invoice's own store (or the main store).
  const stores = useStores(base);
  const [storeId, setStoreId] = useState("");
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);

  async function loadInvoice(id: string, number?: string, cust?: string) {
    const ls = await api<Returnable[]>(`${base}/invoices/${id}/returnable`);
    setInvoice({ id, number: number ?? "", customer: cust ?? "" });
    setLines(ls);
    setQty({});
    setRestock(Object.fromEntries(ls.map((l) => [l.id, true])));
  }
  async function find() {
    setProblems([]);
    const found = await api<{ id: string; number: string; customer: string; status: string }[]>(`${base}/invoices?q=${encodeURIComponent(invNo.trim())}`);
    const hit = found.find((x) => x.number === invNo.trim() && x.status === "posted");
    if (!hit) return setProblems([{ code: "invoice_not_found" }]);
    await loadInvoice(hit.id, hit.number, hit.customer);
  }
  // Opened from an invoice page.
  const [fromInvoice] = useState(params.get("invoice"));
  const [ready, setReady] = useState(!fromInvoice);
  useEffect(() => {
    const id = fromInvoice;
    if (id) api<{ invoice: { number: string; customer: string } }>(`${base}/invoices/${id}`).then((r) => loadInvoice(id, r.invoice.number, r.invoice.customer)).catch(() => {}).finally(() => setReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const picked = mode === "invoice" ? Object.values(qty).filter((x) => Number(x) > 0).length : free.filter((l) => l.batchId).length;
  const draft = useDraft({
    kind: "return", ready,
    filled: picked > 0 || !!reason.trim() || (mode === "invoice" ? !!invoice && invoice.id !== fromInvoice : !!customer),
    title: [mode === "invoice" ? invoice && `${invoice.customer} · ${t("invoice")} ${invoice.number}` : customer?.name, picked ? itemsText(lang, picked) : ""].filter(Boolean).join(" · "),
    form: { mode, invoice, qty, restock, customerId: customer?.id ?? null, free: free.map(({ key, ...l }) => l), date: draftDate(date), reason, storeId },
    restore: async (f) => {
      setMode(f.mode); setDate(f.date ?? today()); setReason(f.reason); setStoreId(f.storeId);
      if (f.free.length) setFree(f.free.map((l, i) => ({ key: i + 1, ...l })));
      if (f.customerId) setCustomer(await api<EntryCustomer>(`${base}/entry/customers/${f.customerId}`).catch(() => null));
      if (f.invoice) {
        await loadInvoice(f.invoice.id, f.invoice.number, f.invoice.customer);
        setQty(f.qty);
        setRestock((r) => ({ ...r, ...f.restock }));
      } else { setInvoice(null); setLines([]); }
    },
    onDelete: () => nav("../returns", { replace: true }),
  });

  const total = mode === "invoice"
    ? lines.reduce((s, l) => s + Math.round(((Number(qty[l.id]) || 0) * l.unitPrice * (10_000 - l.discountBp)) / 10_000), 0)
    : free.reduce((s, l) => s + (Number(l.qty) || 0) * ((l.price ? toPiastres(l.price) : inv.data?.batches.find((b) => b.id === l.batchId)?.salePrice) ?? 0), 0);

  async function submit() {
    setBusy(true);
    setProblems([]);
    try {
      const body = mode === "invoice"
        ? { invoiceId: invoice?.id, storeId: storeId || undefined, date, reason, lines: lines.filter((l) => Number(qty[l.id]) > 0).map((l) => ({ invoiceLineId: l.id, qty: Number(qty[l.id]), restock: restock[l.id] })) }
        : { customerId: customer?.id, storeId: storeId || undefined, date, reason, lines: free.filter((l) => l.batchId).map((l) => ({ batchId: l.batchId, qty: Number(l.qty), unitPrice: l.price ? toPiastres(l.price) : undefined, restock: l.restock })) };
      await api(`${base}/credit-notes`, { body, draft: await draft.claim() });
      draft.done();
      nav("../returns", { replace: true });
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title={t("newReturn")}>
        <label>{t("date")} <DateInput value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
      </PageHead>
      {draft.bar}
      <Card>
        <div className="tabs">
          <button className={mode === "invoice" ? "active" : ""} onClick={() => setMode("invoice")}>{t("againstInvoice")}</button>
          <button className={mode === "none" ? "active" : ""} onClick={() => setMode("none")}>{t("noInvoice")}</button>
        </div>
        {mode === "invoice" ? (
          <>
            {!invoice ? (
              <div className="inline-form">
                <input placeholder={t("invoiceNumber")} value={invNo} onChange={(e) => setInvNo(e.target.value)} dir="ltr" onKeyDown={(e) => e.key === "Enter" && find()} />
                <button onClick={find}>{t("find")}</button>
              </div>
            ) : (
              <div className="picked">
                <div><b>{t("invoice")} {invoice.number}</b> · {invoice.customer}</div>
                <button className="small" onClick={() => { setInvoice(null); setLines([]); }}>{t("change")}</button>
              </div>
            )}
            {invoice && (
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table>
                  <thead><tr><th>{t("product")}</th><th>{t("batch")}</th><th className="num">{t("qty")}</th><th className="num">{t("unitPrice")}</th><th className="num">{t("returnable")}</th><th>{t("qty")}</th><th>{t("restock")}</th></tr></thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.id}>
                        <td>{l.product}</td><td>{l.batchNo}</td><td className="num">{n(l.qty)}</td><td className="num">{egp(l.unitPrice)}</td><td className="num">{n(l.returnable)}</td>
                        <td><input className="qty-in" inputMode="numeric" disabled={!l.returnable} value={qty[l.id] ?? ""} onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })} dir="ltr" /></td>
                        <td><input type="checkbox" checked={restock[l.id] ?? true} onChange={(e) => setRestock({ ...restock, [l.id]: e.target.checked })} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <>
            <CustomerPicker base={base} value={customer} onChange={setCustomer} />
            <div className="grid-lines" style={{ marginTop: 12 }}>
              <div className="gl-head ret"><span>{t("batch")}</span><span>{t("qty")}</span><span>{t("unitPrice")}</span><span>{t("restock")}</span></div>
              {free.map((l) => (
                <div className="gl-row ret" key={l.key}>
                  <select value={l.batchId} onChange={(e) => setFree((fs) => fs.map((x) => (x.key === l.key ? { ...x, batchId: e.target.value } : x)))}>
                    <option value="">{t("choose")}</option>
                    {inv.data?.batches.map((b) => <option key={b.id} value={b.id}>{b.product} · {b.batchNo} · {fmtDate(b.expiryDate)}</option>)}
                  </select>
                  <input inputMode="numeric" value={l.qty} dir="ltr" onChange={(e) => setFree((fs) => fs.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))} />
                  <input inputMode="decimal" value={l.price} dir="ltr" placeholder={egp(inv.data?.batches.find((b) => b.id === l.batchId)?.salePrice ?? null)}
                    onChange={(e) => setFree((fs) => fs.map((x) => (x.key === l.key ? { ...x, price: e.target.value } : x)))} />
                  <input type="checkbox" checked={l.restock} onChange={(e) => setFree((fs) => fs.map((x) => (x.key === l.key ? { ...x, restock: e.target.checked } : x)))} />
                </div>
              ))}
            </div>
            <button type="button" className="link add-line" onClick={() => setFree((fs) => [...fs, { key: Date.now(), batchId: "", qty: "", price: "", restock: true }])}>{t("addLine")}</button>
          </>
        )}
        {(stores.data ?? []).filter((s) => s.active && s.kind !== "transit").length > 1 && (
          <div className="toolbar" style={{ marginTop: 12 }}>
            <StorePicker stores={stores.data} kinds={["main", "branch", "rep"]} value={storeId} onChange={setStoreId} allLabel={mode === "invoice" ? t("invoiceStore") : t("mainStore")} label={t("returnToStore")} />
          </div>
        )}
        <label className="notes">{t("reason")} *<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></label>
        {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
        <div className="entry-actions">
          <span className="muted">{t("total")}: <b className="num">{egp(total)}</b> {t("egp")}</span>
          <button className="primary" disabled={busy || !reason.trim() || !total} onClick={submit}>{busy ? t("posting") : t("postReturn")}</button>
        </div>
      </Card>
    </>
  );
}
