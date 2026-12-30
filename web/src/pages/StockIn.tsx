import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { toPiastres, VoidButton } from "../components/entry";
import { mainStoreId, StorePicker, useStores } from "../components/stores";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { useI18n, useProblems, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { ask } from "../components/dialog";
import { DateInput } from "../components/DateInput";
import { draftDate, Drafts, FreshForm, itemsText, useDraft } from "../components/drafts";

type GR = { id: string; number: string; date: string; status: string; isOpening: number; notes: string | null; supplier: string | null; batches: number; units: number; value: number };
type Detail = {
  receipt: { id: string; number: string; date: string; supplier_id: string | null; store_id: string | null; notes: string | null; billNumber: string | null; billRef: string | null };
  lines: { productId: string; batchId: string; batchNo: string; expiryDate: string; qty: number; unitCost: number; salePrice: number }[];
};
type Line = { key: number; batchId?: string; productId: string; batchNo: string; expiryDate: string; qty: string; unitCost: string; salePrice: string };
let k = 1;
const blank = (): Line => ({ key: k++, productId: "", batchNo: "", expiryDate: "", qty: "", unitCost: "", salePrice: "" });

/** Goods receipts: stock arriving from the factory/supplier creates batches. */
export function StockIn() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const list = useApi<GR[]>(`${base}/goods-receipts`);
  // The address says which form is open, so Back and a draft lead to it: ?draft=<id>, ?fix=<receipt>.
  const [params, setParams] = useSearchParams();
  const fixId = params.get("fix");
  const [adding, setOpen] = useState(false);
  const open = !fixId && (adding || params.has("draft"));
  const [fix, setFix] = useState<Detail | null>(null);
  const close = () => { setOpen(false); setFix(null); setParams({}, { replace: true }); };
  const canPost = ["owner", "accountant", "warehouse"].includes(role);
  const canVoid = ["owner", "accountant"].includes(role);

  useEffect(() => {
    if (!fixId) return setFix(null);
    let live = true;
    api<Detail>(`${base}/goods-receipts/${fixId}`).then((d) => {
      if (!live) return;
      setFix(d);
      window.scrollTo({ top: 0, behavior: "smooth" });
    }).catch(() => { if (live) void ask.alert(t("genericError")); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, fixId]);

  return (
    <>
      <PageHead title={t("stockIn")}>
        {canPost && !open && !fix && <button className="primary" onClick={() => setOpen(true)}>{t("newStockIn")}</button>}
      </PageHead>
      {open && <FreshForm><StockInForm base={base} onDone={() => { close(); list.reload(); }} onCancel={close} /></FreshForm>}
      {fix && fixId === fix.receipt.id && <FreshForm key={fix.receipt.id}><StockInForm base={base} fix={fix} onDone={() => { close(); list.reload(); }} onCancel={close} /></FreshForm>}
      <Drafts kinds={["stock_in"]} />
      <Async q={list}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "number", label: t("number"), className: "strong" },
            { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
            { key: "supplier", label: t("supplier"), render: (r) => r.supplier ?? <span className="muted">{t("openingStock")}</span> },
            { key: "batches", label: t("batchesCount"), num: true },
            { key: "units", label: t("units"), num: true, render: (r) => n(r.units) },
            { key: "value", label: t("value"), num: true, render: (r) => egp(r.value) },
            { key: "notes", label: t("notes"), render: (r) => <span className="muted">{r.notes ?? ""}</span> },
            { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
            ...(canVoid ? [{ key: "x", label: "", render: (r: GR) => (r.status === "posted" ? <span className="row-actions"><button type="button" className="small" onClick={() => { setOpen(false); setParams({ fix: r.id }); }}>{t("correctDoc")}</button><VoidButton path={`${base}/goods-receipts/${r.id}/void`} onDone={list.reload} /></span> : null) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

/** New receipt, or (with `fix`) a posted one opened for correction. */
function StockInForm({ base, fix, onDone, onCancel }: { base: string; fix?: Detail; onDone: () => void; onCancel: () => void }) {
  const { t, lang } = useI18n();
  const problemText = useProblems();
  const products = useApi<{ id: string; name: string; active: number }[]>(`${base}/products`);
  const suppliers = useApi<{ id: string; name: string }[]>(`${base}/suppliers`);
  const stores = useStores(base);
  const [storeId, setStoreId] = useState(fix?.receipt.store_id ?? mainStoreId(base.split("/")[2]));
  const [date, setDate] = useState(fix?.receipt.date ?? today());
  const [supplierId, setSupplierId] = useState(fix?.receipt.supplier_id ?? "");
  const [createBill, setCreateBill] = useState(fix ? !!fix.receipt.billNumber : true);
  const [supplierRef, setSupplierRef] = useState(fix?.receipt.billRef ?? "");
  const [notes, setNotes] = useState(fix?.receipt.notes ?? "");
  const [reason, setReason] = useState("");
  const [lines, setLines] = useState<Line[]>(() => fix
    ? fix.lines.map((l) => ({ key: k++, batchId: l.batchId, productId: l.productId, batchNo: l.batchNo, expiryDate: l.expiryDate, qty: String(l.qty), unitCost: String(l.unitCost / 100), salePrice: String(l.salePrice / 100) }))
    : [blank()]);
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const value = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (toPiastres(l.unitCost) ?? 0), 0);

  const picked = lines.filter((l) => l.productId || l.batchNo || l.qty);
  const draft = useDraft({
    kind: "stock_in", refId: fix?.receipt.id ?? null, ready: true,
    filled: !!fix || picked.length > 0 || !!supplierId || !!notes.trim(),
    title: [fix?.receipt.number, suppliers.data?.find((s) => s.id === supplierId)?.name, picked.length ? itemsText(lang, picked.length) : ""].filter(Boolean).join(" · "),
    form: { storeId, date: fix ? date : draftDate(date), supplierId, createBill, supplierRef, notes, reason, lines: lines.map(({ key, ...l }) => l) },
    restore: (f) => {
      setStoreId(f.storeId); setDate(f.date ?? today()); setSupplierId(f.supplierId); setCreateBill(f.createBill); setSupplierRef(f.supplierRef); setNotes(f.notes); setReason(f.reason);
      setLines(f.lines.map((l) => ({ ...l, key: k++ })));
    },
    onDelete: onCancel,
  });

  async function submit() {
    setBusy(true);
    setProblems([]);
    try {
      await api(fix ? `${base}/goods-receipts/${fix.receipt.id}/correct` : `${base}/goods-receipts`, {
        draft: await draft.claim(),
        body: {
          reason: fix ? reason : undefined, date, storeId, supplierId: supplierId || null, createBill: !!supplierId && createBill, supplierRef: supplierRef || undefined, notes: notes || undefined,
          lines: lines.filter((l) => l.productId).map((l) => ({
            productId: l.productId, batchId: l.batchId, batchNo: l.batchNo, expiryDate: l.expiryDate || undefined, qty: Number(l.qty),
            unitCost: l.unitCost ? toPiastres(l.unitCost) : undefined, salePrice: l.salePrice ? toPiastres(l.salePrice) : undefined,
          })),
        },
      });
      draft.done();
      onDone();
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={fix ? `${t("correctDoc")} ${fix.receipt.number}` : t("newStockIn")}>
      {draft.bar}
      {fix && <p className="muted small">{t("correctStockHint")}</p>}
      <div className="entity-form">
        <label><span>{t("date")}</span><DateInput value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
        <StorePicker stores={stores.data} kinds={["main", "branch"]} value={storeId} onChange={setStoreId} label={t("intoStore")} />
        <label><span>{t("supplier")}</span>
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{t("openingStock")}</option>
            {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {supplierId && <label className="check"><input type="checkbox" checked={createBill} onChange={(e) => setCreateBill(e.target.checked)} /> {t("createBill")}</label>}
        {supplierId && createBill && <label><span>{t("supplierRef")}</span><input value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} /></label>}
      </div>
      <div className="grid-lines">
        <div className="gl-head"><span>{t("product")}</span><span>{t("batchNo")}</span><span>{t("expiry")}</span><span>{t("qty")}</span><span>{t("unitCost")}</span><span>{t("salePrice")}</span><span /></div>
        {lines.map((l) => (
          <div className="gl-row" key={l.key}>
            <select value={l.productId} onChange={(e) => set(l.key, { productId: e.target.value })}>
              <option value="">{t("choose")}</option>
              {products.data?.filter((p) => p.active || p.id === l.productId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <input value={l.batchNo} onChange={(e) => set(l.key, { batchNo: e.target.value })} dir="ltr" />
            <DateInput value={l.expiryDate} onChange={(e) => set(l.key, { expiryDate: e.target.value })} />
            <input inputMode="numeric" value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} dir="ltr" />
            <input inputMode="decimal" value={l.unitCost} onChange={(e) => set(l.key, { unitCost: e.target.value })} dir="ltr" />
            <input inputMode="decimal" value={l.salePrice} onChange={(e) => set(l.key, { salePrice: e.target.value })} dir="ltr" />
            <button type="button" className="small" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blank()]))}>{t("remove")}</button>
          </div>
        ))}
      </div>
      <button type="button" className="link add-line" onClick={() => setLines((ls) => [...ls, blank()])}>{t("addLine")}</button>
      <label className="notes">{t("notes")}<input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      {fix && <label className="notes">{t("correctReason")}<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></label>}
      {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="entry-actions">
        <span className="muted">{t("value")}: <b className="num">{egp(value)}</b> {t("egp")}</span>
        <button type="button" onClick={onCancel}>{t(draft.has ? "close" : "cancel")}</button>
        <button className="primary" disabled={busy || (!!fix && !reason.trim())} onClick={submit}>{busy ? t("posting") : fix ? t("saveCorrection") : t("receiveStock")}</button>
      </div>
    </Card>
  );
}

// ───────────────────────── Adjustments ─────────────────────────

type Adj = { id: string; number: string; date: string; reason: string; status: string; notes: string | null; rep: string | null; units: number; value: number; detail: string };
type Batch = { id: string; product: string; batchNo: string; expiryDate: string; onHand: number };

export function Adjustments() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const list = useApi<Adj[]>(`${base}/adjustments`);
  const [params, setParams] = useSearchParams();
  const [adding, setOpen] = useState(false);
  const open = adding || params.has("draft");
  const close = () => { setOpen(false); setParams({}, { replace: true }); };
  const canPost = ["owner", "accountant", "warehouse"].includes(role);
  const canVoid = ["owner", "accountant"].includes(role);
  return (
    <>
      <PageHead title={t("adjustments")}>
        {canPost && !open && <button className="primary" onClick={() => setOpen(true)}>{t("newAdjustment")}</button>}
      </PageHead>
      {open && <FreshForm><AdjustmentForm base={base} companyId={companyId!} onDone={() => { close(); list.reload(); }} onCancel={close} /></FreshForm>}
      <Drafts kinds={["adjustment"]} />
      <Async q={list}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "number", label: t("number"), className: "strong" },
            { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
            { key: "reason", label: t("reason"), render: (r) => t(r.reason as Key) },
            { key: "detail", label: t("lines") },
            { key: "rep", label: t("rep"), render: (r) => r.rep ?? "" },
            { key: "value", label: t("value"), num: true, render: (r) => egp(r.value) },
            { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
            ...(canVoid ? [{ key: "x", label: "", render: (r: Adj) => (r.status === "posted" ? <VoidButton path={`${base}/adjustments/${r.id}/void`} onDone={list.reload} /> : null) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

function AdjustmentForm({ base, companyId, onDone, onCancel }: { base: string; companyId: string; onDone: () => void; onCancel: () => void }) {
  const { t, lang } = useI18n();
  const problemText = useProblems();
  const stores = useStores(base);
  const [storeId, setStoreId] = useState(mainStoreId(companyId!));
  const inv = useApi<{ batches: Batch[] }>(`${base}/inventory?storeId=${encodeURIComponent(storeId)}`);
  const reps = useApi<{ id: string; name: string; active: number }[]>(`${base}/reps`);
  const [reason, setReason] = useState("expired");
  const [date, setDate] = useState(today());
  const [repId, setRepId] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<{ key: number; batchId: string; qty: string }[]>([{ key: k++, batchId: "", qty: "" }]);
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);

  const picked = lines.filter((l) => l.batchId || l.qty).length;
  const draft = useDraft({
    kind: "adjustment", ready: true, filled: picked > 0 || !!notes.trim(),
    title: [t(reason as Key), picked ? itemsText(lang, picked) : ""].filter(Boolean).join(" · "),
    form: { reason, date: draftDate(date), storeId, repId, notes, lines: lines.map(({ key, ...l }) => l) },
    restore: (f) => { setReason(f.reason); setDate(f.date ?? today()); setStoreId(f.storeId); setRepId(f.repId); setNotes(f.notes); setLines(f.lines.map((l) => ({ ...l, key: k++ }))); },
    onDelete: onCancel,
  });

  async function submit() {
    setProblems([]);
    setBusy(true);
    try {
      await api(`${base}/adjustments`, {
        draft: await draft.claim(),
        body: { date, reason, storeId: reason === "sample" ? mainStoreId(companyId!) : storeId, repId: repId || undefined, notes: notes || undefined, lines: lines.filter((l) => l.batchId).map((l) => ({ batchId: l.batchId, qty: Number(l.qty) })) },
      });
      draft.done();
      onDone();
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("newAdjustment")}>
      {draft.bar}
      <div className="entity-form">
        <label><span>{t("date")}</span><DateInput value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
        <label><span>{t("reason")}</span>
          <select value={reason} onChange={(e) => { setReason(e.target.value); if (e.target.value === "sample") setStoreId(mainStoreId(companyId!)); }}>
            {["expired", "damaged", "sample", "count", "other"].map((r) => <option key={r} value={r}>{t(r as Key)}</option>)}
          </select>
        </label>
        {reason !== "sample" && <StorePicker stores={stores.data} kinds={["main", "branch", "rep"]} value={storeId} onChange={(id) => { setStoreId(id); setLines([{ key: k++, batchId: "", qty: "" }]); }} />}
        {reason === "sample" && (
          <label><span>{t("rep")}</span>
            <select value={repId} onChange={(e) => setRepId(e.target.value)}>
              <option value="">{t("choose")}</option>
              {reps.data?.filter((r) => r.active).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        )}
        <label className="wide"><span>{t("notes")}</span><input value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </div>
      <p className="muted small">{t("adjQtyHint")}</p>
      {lines.map((l) => (
        <div className="adj-row" key={l.key}>
          <select value={l.batchId} onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, batchId: e.target.value } : x)))}>
            <option value="">{t("batch")}…</option>
            {inv.data?.batches.filter((b) => b.onHand > 0 || reason === "count").map((b) => (
              <option key={b.id} value={b.id}>{b.product} · {b.batchNo} · {fmtDate(b.expiryDate)} · {n(b.onHand)}</option>
            ))}
          </select>
          <input inputMode="numeric" placeholder={reason === "count" ? "±" : "-"} value={l.qty} dir="ltr"
            onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: e.target.value } : x)))} />
        </div>
      ))}
      <button type="button" className="link add-line" onClick={() => setLines((ls) => [...ls, { key: k++, batchId: "", qty: "" }])}>{t("addLine")}</button>
      {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="entry-actions">
        <button type="button" onClick={onCancel}>{t(draft.has ? "close" : "cancel")}</button>
        <button className="primary" disabled={busy} onClick={submit}>{t("postAdjustment")}</button>
      </div>
    </Card>
  );
}
