import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { CustomerPicker, toPiastres, type EntryCustomer } from "../components/entry";
import { mainStoreId, StorePicker, useStores } from "../components/stores";
import { Badge, Card, PageHead } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";
import { NamesPicker } from "./InvoiceView";
import { draftDate, FreshForm, itemsText, useDraft } from "../components/drafts";

type Product = { id: string; name: string; nameAr: string | null; vatBp: number; onHand: number; batches: { id: string; batchNo: string; expiryDate: string; onHand: number; salePrice: number }[] };
type Line = { key: number; productId: string; qty: string; discount: string; price: string; batchId: string; overrideReason: string };
type Preview = {
  dueDate: string; subtotal: number; vatTotal: number; total: number; balanceBefore: number; balanceAfter: number; creditLimit: number;
  creditStatus: string; canOverrideCredit: boolean;
  lines: { productId: string; product: string; batchNo: string; expiryDate: string; qty: number; unitPrice: number; discountBp: number; net: number; vat: number; nearExpiry: boolean }[];
};
type Problem = { code: string; [k: string]: unknown };

let nextKey = 1;
const blank = (): Line => ({ key: nextKey++, productId: "", qty: "", discount: "", price: "", batchId: "", overrideReason: "" });

type Saved = { invoice: Record<string, any>; lines: { productId: string; batchId: string; overrideReason: string | null; qty: number; unitPrice: number; discountBp: number }[] };

/**
 * A new invoice, or (at invoices/:invoiceId/edit) changes to a posted one.
 * `sample`: a sample invoice instead, which is only a paper. invoices/new?sample=<id> turns one into a real invoice.
 */
export function NewInvoice({ sample = false }: { sample?: boolean }) {
  return <FreshForm><InvoiceForm sample={sample} /></FreshForm>;
}

function InvoiceForm({ sample }: { sample: boolean }) {
  const { t, lang } = useI18n();
  const problemText = useProblems();
  const { companyId, invoiceId: editId } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const base = `/c/${companyId}`;
  // Which store the goods leave from: the main store, a branch or a rep's stock.
  const stores = useStores(base);
  const [storeId, setStoreId] = useState(mainStoreId(companyId!));
  const products = useApi<Product[]>(`${base}/entry/products?storeId=${encodeURIComponent(storeId)}${editId ? `&invoiceId=${editId}` : ""}`);
  const saved = useApi<Saved>(editId ? `${base}/invoices/${editId}` : null);
  const [customer, setCustomer] = useState<EntryCustomer | null>(null);
  const [date, setDate] = useState(today());
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [notes, setNotes] = useState("");
  const [namesAr, setNamesAr] = useState(false); // Arabic product names on the printed paper
  const [creditReason, setCreditReason] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [busy, setBusy] = useState(false);

  // What the form starts from (an invoice, a sample, a customer) still has to load.
  const fromCustomer = params.get("customer");
  const fromSample = !editId && !sample ? params.get("sample") : null;
  const [ready, setReady] = useState(!editId && !fromSample && !fromCustomer);

  // Changing an invoice: start from what it holds now (same batches, prices and discounts).
  const [loaded, setLoaded] = useState(!editId);
  useEffect(() => {
    const s = saved.data;
    if (!s || loaded) return;
    setLoaded(true);
    setStoreId(s.invoice.store_id ?? mainStoreId(companyId!));
    setDate(s.invoice.date);
    setNotes(s.invoice.notes ?? "");
    setNamesAr(!!s.invoice.names_ar);
    setLines(s.lines.map((l) => ({
      ...blank(), productId: l.productId, qty: String(l.qty), price: String(l.unitPrice / 100),
      discount: l.discountBp ? String(l.discountBp / 100) : "", batchId: l.batchId, overrideReason: l.overrideReason ?? "",
    })));
    api<EntryCustomer>(`${base}/entry/customers/${s.invoice.customer_id}`).then(setCustomer, () => {}).finally(() => setReady(true));
  }, [saved.data, loaded, base, companyId]);

  // Turning a sample into a real invoice: same customer, items, prices and discounts.
  // Batches are picked again, since the goods only leave the store now.
  const [sampleId, setSampleId] = useState(fromSample);
  useEffect(() => {
    if (!fromSample) return;
    api<{ invoice: Record<string, any>; lines: { productId: string; qty: number; unitPrice: number; discountBp: number }[] }>(`${base}/sample-invoices/${fromSample}`).then((s) => {
      const merged: { productId: string; qty: number; unitPrice: number; discountBp: number }[] = [];
      for (const l of s.lines) {
        const same = merged.find((m) => m.productId === l.productId && m.unitPrice === l.unitPrice && m.discountBp === l.discountBp);
        if (same) same.qty += l.qty; else merged.push({ ...l });
      }
      if (s.invoice.store_id) setStoreId(s.invoice.store_id);
      setNotes(s.invoice.notes ?? "");
      setNamesAr(!!s.invoice.names_ar);
      setLines(merged.map((l) => ({ ...blank(), productId: l.productId, qty: String(l.qty), price: String(l.unitPrice / 100), discount: l.discountBp ? String(l.discountBp / 100) : "" })));
      return api<EntryCustomer>(`${base}/entry/customers/${s.invoice.customer_id}`).then(setCustomer);
    }).catch((e) => setProblems([{ code: e instanceof ApiError ? e.message : String(e) }])).finally(() => setReady(true));
  }, [base, fromSample]);

  // Opened from a customer card: start with that customer.
  useEffect(() => {
    if (fromCustomer) api<EntryCustomer>(`${base}/entry/customers/${fromCustomer}`).then(setCustomer, () => {}).finally(() => setReady(true));
  }, [base, fromCustomer]);

  const picked = lines.filter((l) => l.productId || l.qty);
  const draft = useDraft({
    kind: sample ? "sample" : "invoice", refId: editId ?? null, ready,
    filled: !!editId || !!fromSample || (!!customer && customer.id !== fromCustomer) || picked.length > 0 || !!notes.trim(),
    title: [customer?.name, picked.length ? itemsText(lang, picked.length) : ""].filter(Boolean).join(" · "),
    form: { customerId: customer?.id ?? null, storeId, date: editId ? date : draftDate(date), notes, namesAr, creditReason, sampleId, lines: lines.map(({ key, ...l }) => l) },
    restore: async (f) => {
      setStoreId(f.storeId); setDate(f.date ?? today()); setNotes(f.notes); setNamesAr(f.namesAr); setCreditReason(f.creditReason); setSampleId(f.sampleId);
      setLines(f.lines.length ? f.lines.map((l) => ({ ...blank(), ...l })) : [blank()]);
      setCustomer(f.customerId ? await api<EntryCustomer>(`${base}/entry/customers/${f.customerId}`).catch(() => null) : null);
    },
    onDelete: () => nav(editId ? `../invoices/${editId}` : sample ? "../sample-invoices" : "../invoices", { replace: true }),
  });

  const payload = useMemo(() => ({
    customerId: customer?.id,
    storeId,
    date,
    notes: notes || undefined,
    creditOverrideReason: creditReason || undefined,
    sampleId: sampleId || undefined,
    lines: lines
      .filter((l) => l.productId || l.qty)
      .map((l) => ({
        productId: l.productId,
        qty: Number(l.qty),
        discountBp: l.discount ? Math.round(Number(l.discount) * 100) : 0,
        unitPrice: l.price ? toPiastres(l.price) ?? -1 : undefined,
        batchId: l.batchId || undefined,
        overrideReason: l.overrideReason || undefined,
      })),
  }), [customer, storeId, date, lines, notes, creditReason, sampleId]);

  // Live preview: the server splits batches (FEFO), prices and checks credit.
  useEffect(() => {
    if (!customer || !payload.lines.some((l) => l.productId && l.qty > 0)) {
      setPreview(null);
      setProblems([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      api<{ preview: Preview }>(editId ? `${base}/invoices/${editId}?dryRun=1` : `${base}/invoices?dryRun=1`, { method: editId ? "PUT" : "POST", body: payload })
        .then((r) => live && (setPreview(r.preview), setProblems([])))
        .catch((e) => {
          if (!live || !(e instanceof ApiError)) return;
          setPreview(e.body?.preview ?? null);
          setProblems(e.body?.problems ?? [{ code: e.message }]);
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [base, payload, customer, editId]);

  async function post() {
    setBusy(true);
    try {
      const r = await api<{ id: string }>(sample ? `${base}/sample-invoices` : editId ? `${base}/invoices/${editId}` : `${base}/invoices`, { method: editId ? "PUT" : "POST", body: { ...payload, namesAr }, draft: await draft.claim() });
      draft.done();
      nav(`../${sample ? "sample-invoices" : "invoices"}/${r.id}`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // Batches the invoice already went out with: keeping them needs no reason.
  const kept = new Set((editId ? saved.data?.lines ?? [] : []).map((l) => l.batchId));
  const prodById = new Map((products.data ?? []).map((p) => [p.id, p]));
  const nameOf = (p: Product) => (namesAr && p.nameAr) || p.name;
  const over = !sample && preview?.creditStatus === "over_limit";
  const blocking = problems.filter((p) => p.code !== "credit_limit");
  const canPost = !!preview && !blocking.length && (!over || (preview.canOverrideCredit && creditReason.trim().length > 0));

  return (
    <>
      <PageHead title={editId ? `${t("editInvoice")} #${saved.data?.invoice.number ?? ""}` : sample ? t("newSampleInvoice") : t("newInvoice")}>
        <StorePicker stores={stores.data} kinds={["main", "branch", "rep"]} label={t("fromStore")} value={storeId}
          onChange={(id) => { setStoreId(id); setLines((ls) => (editId ? ls.map((l) => ({ ...l, batchId: "", overrideReason: "" })) : [blank()])); }} />
        <label>{t("date")} <DateInput value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
      </PageHead>
      {draft.bar}

      {editId && <p className="notice">{t("editInvoiceNote")}</p>}
      {sample && <p className="notice">{t("sampleHint")}</p>}
      {sampleId && <p className="notice">{t("sampleConvertNote")}</p>}
      {editId && saved.data?.invoice.status !== undefined && saved.data.invoice.status !== "posted" && <p className="state error">{t("prob_not_posted")}</p>}

      <Card title={t("customer")}>
        <CustomerPicker base={base} value={customer} onChange={setCustomer} />
      </Card>

      <Card title={t("lines")}>
        <div className="entry-lines">
          {lines.map((l, i) => {
            const p = prodById.get(l.productId);
            const firstBatch = p?.batches[0]?.id;
            return (
              <div className="entry-line" key={l.key}>
                <span className="muted line-no">{i + 1}</span>
                <select value={l.productId} onChange={(e) => set(l.key, { productId: e.target.value, batchId: "", overrideReason: "" })}>
                  <option value="">{t("product")}…</option>
                  {(products.data ?? []).map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.onHand}>{nameOf(p)} — {n(p.onHand)} {t("available")}</option>
                  ))}
                </select>
                <input className="qty" type="number" min={1} step={1} placeholder={t("qty")} value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
                <input className="pct" type="number" min={0} max={100} step="0.5" placeholder={t("discountPct")} value={l.discount} onChange={(e) => set(l.key, { discount: e.target.value })} />
                <input className="money" inputMode="decimal" placeholder={t("priceOptional")} value={l.price} onChange={(e) => set(l.key, { price: e.target.value })} />
                <select value={l.batchId} disabled={!p} onChange={(e) => set(l.key, { batchId: e.target.value })}>
                  <option value="">{t("autoBatch")}</option>
                  {p?.batches.map((b) => (
                    <option key={b.id} value={b.id}>{b.batchNo} · {fmtDate(b.expiryDate)} · {n(b.onHand)} · {egp(b.salePrice)}</option>
                  ))}
                </select>
                <button type="button" className="small" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blank()]))}>{t("remove")}</button>
                {l.batchId && l.batchId !== firstBatch && !kept.has(l.batchId) && (
                  <input className="reason" placeholder={t("overrideReason")} value={l.overrideReason} onChange={(e) => set(l.key, { overrideReason: e.target.value })} />
                )}
              </div>
            );
          })}
        </div>
        <button type="button" className="link add-line" onClick={() => setLines((ls) => [...ls, blank()])}>{t("addLine")}</button>
        <NamesPicker arabic={namesAr} onChange={setNamesAr}
          missing={lines.map((l) => prodById.get(l.productId)).filter((p) => p && !p.nameAr).map((p) => p!.name)} />
        <label className="notes">{t("notes")}<input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></label>
      </Card>

      {(preview || problems.length > 0) && (
        <Card title={t("summary")}>
          {blocking.length > 0 && <ul className="problems">{problemText(blocking).map((p) => <li key={p}>{p}</li>)}</ul>}
          {preview && preview.lines.length > 0 && (
            <>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>{t("product")}</th><th>{t("batch")}</th><th>{t("expiry")}</th><th className="num">{t("qty")}</th><th className="num">{t("unitPrice")}</th><th className="num">{t("discount")}</th><th className="num">{t("net")}</th></tr>
                  </thead>
                  <tbody>
                    {preview.lines.map((l, i) => (
                      <tr key={i}>
                        <td>{(namesAr && prodById.get(l.productId)?.nameAr) || l.product}</td><td>{l.batchNo}</td>
                        <td>{fmtDate(l.expiryDate)} {l.nearExpiry && <Badge value="expiring" label={t("nearExpiryWarn")} />}</td>
                        <td className="num">{n(l.qty)}</td><td className="num">{egp(l.unitPrice)}</td>
                        <td className="num">{l.discountBp ? `${n(l.discountBp / 100)}%` : "—"}</td><td className="num">{egp(l.net)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="entry-totals">
                <dl className="facts compact">
                  <div><dt>{t("dueDate")}</dt><dd>{fmtDate(preview.dueDate)}</dd></div>
                  {!sample && <><div><dt>{t("balanceNow")}</dt><dd className="num">{egp(preview.balanceBefore)}</dd></div>
                  <div><dt>{t("balanceAfter")}</dt><dd className="num">{egp(preview.balanceAfter)} <Badge value={preview.creditStatus} /></dd></div>
                  <div><dt>{t("creditLimit")}</dt><dd className="num">{egp(preview.creditLimit, false)}</dd></div></>}
                </dl>
                <div className="inv-totals">
                  <div><span>{t("subtotal")}</span><span className="num">{egp(preview.subtotal)}</span></div>
                  {preview.vatTotal > 0 && <div><span>{t("vat")}</span><span className="num">{egp(preview.vatTotal)}</span></div>}
                  <div className="grand"><span>{t("total")} ({t("egp")})</span><span className="num">{egp(preview.total)}</span></div>
                </div>
              </div>
              {over && (
                <div className="credit-box">
                  <b>{problemText([{ code: "credit_limit" }])[0]}</b>
                  {preview.canOverrideCredit
                    ? <input placeholder={t("creditReason")} value={creditReason} onChange={(e) => setCreditReason(e.target.value)} maxLength={300} />
                    : <div>{problemText([{ code: "credit_override_forbidden" }])[0]}</div>}
                </div>
              )}
            </>
          )}
          <div className="entry-actions">
            <button className="primary" disabled={!canPost || busy || !loaded} onClick={post}>{busy ? t("posting") : editId ? t("saveInvoiceEdit") : sample ? t("saveSample") : t("postInvoice")}</button>
          </div>
        </Card>
      )}
    </>
  );
}
