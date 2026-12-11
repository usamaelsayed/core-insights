import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { toPiastres, VoidButton } from "../components/entry";
import { mainStoreId, StorePicker, useStores } from "../components/stores";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { useI18n, useProblems, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

type GR = { id: string; number: string; date: string; status: string; isOpening: number; notes: string | null; supplier: string | null; batches: number; units: number; value: number };
type Line = { key: number; productId: string; batchNo: string; expiryDate: string; qty: string; unitCost: string; salePrice: string };
let k = 1;
const blank = (): Line => ({ key: k++, productId: "", batchNo: "", expiryDate: "", qty: "", unitCost: "", salePrice: "" });

/** Goods receipts: stock arriving from the factory/supplier creates batches. */
export function StockIn() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const list = useApi<GR[]>(`${base}/goods-receipts`);
  const [open, setOpen] = useState(false);
  const canPost = ["owner", "accountant", "warehouse"].includes(role);
  const canVoid = ["owner", "accountant"].includes(role);

  return (
    <>
      <PageHead title={t("stockIn")}>
        {canPost && !open && <button className="primary" onClick={() => setOpen(true)}>{t("newStockIn")}</button>}
      </PageHead>
      {open && <StockInForm base={base} onDone={() => { setOpen(false); list.reload(); }} onCancel={() => setOpen(false)} />}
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
            ...(canVoid ? [{ key: "x", label: "", render: (r: GR) => (r.status === "posted" ? <VoidButton path={`${base}/goods-receipts/${r.id}/void`} onDone={list.reload} /> : null) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

function StockInForm({ base, onDone, onCancel }: { base: string; onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const problemText = useProblems();
  const products = useApi<{ id: string; name: string; active: number }[]>(`${base}/products`);
  const suppliers = useApi<{ id: string; name: string }[]>(`${base}/suppliers`);
  const stores = useStores(base);
  const [storeId, setStoreId] = useState(mainStoreId(base.split("/")[2]));
  const [date, setDate] = useState(today());
  const [supplierId, setSupplierId] = useState("");
  const [createBill, setCreateBill] = useState(true);
  const [supplierRef, setSupplierRef] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([blank()]);
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const value = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (toPiastres(l.unitCost) ?? 0), 0);

  async function submit() {
    setBusy(true);
    setProblems([]);
    try {
      await api(`${base}/goods-receipts`, {
        body: {
          date, storeId, supplierId: supplierId || null, createBill: !!supplierId && createBill, supplierRef: supplierRef || undefined, notes: notes || undefined,
          lines: lines.filter((l) => l.productId).map((l) => ({
            productId: l.productId, batchNo: l.batchNo, expiryDate: l.expiryDate || undefined, qty: Number(l.qty),
            unitCost: l.unitCost ? toPiastres(l.unitCost) : undefined, salePrice: l.salePrice ? toPiastres(l.salePrice) : undefined,
          })),
        },
      });
      onDone();
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("newStockIn")}>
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
              {products.data?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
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
      {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="entry-actions">
        <span className="muted">{t("value")}: <b className="num">{egp(value)}</b> {t("egp")}</span>
        <button type="button" onClick={onCancel}>{t("cancel")}</button>
        <button className="primary" disabled={busy} onClick={submit}>{busy ? t("posting") : t("receiveStock")}</button>
      </div>
    </Card>
  );
}

// ───────────────────────── Adjustments ─────────────────────────

type Adj = { id: string; number: string; date: string; reason: string; status: string; notes: string | null; rep: string | null; units: number; value: number; detail: string };
type Batch = { id: string; product: string; batchNo: string; expiryDate: string; onHand: number };

export function Adjustments() {
  const { t } = useI18n();
  const problemText = useProblems();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const list = useApi<Adj[]>(`${base}/adjustments`);
  const stores = useStores(base);
  const [storeId, setStoreId] = useState(mainStoreId(companyId!));
  const inv = useApi<{ batches: Batch[] }>(`${base}/inventory?storeId=${encodeURIComponent(storeId)}`);
  const reps = useApi<{ id: string; name: string; active: number }[]>(`${base}/reps`);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("expired");
  const [date, setDate] = useState(today());
  const [repId, setRepId] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<{ key: number; batchId: string; qty: string }[]>([{ key: k++, batchId: "", qty: "" }]);
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const canPost = ["owner", "accountant", "warehouse"].includes(role);
  const canVoid = ["owner", "accountant"].includes(role);

  async function submit() {
    setProblems([]);
    try {
      await api(`${base}/adjustments`, {
        body: { date, reason, storeId: reason === "sample" ? mainStoreId(companyId!) : storeId, repId: repId || undefined, notes: notes || undefined, lines: lines.filter((l) => l.batchId).map((l) => ({ batchId: l.batchId, qty: Number(l.qty) })) },
      });
      setOpen(false);
      setLines([{ key: k++, batchId: "", qty: "" }]);
      list.reload();
      inv.reload();
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    }
  }

  return (
    <>
      <PageHead title={t("adjustments")}>
        {canPost && !open && <button className="primary" onClick={() => setOpen(true)}>{t("newAdjustment")}</button>}
      </PageHead>
      {open && (
        <Card title={t("newAdjustment")}>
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
            <button type="button" onClick={() => setOpen(false)}>{t("cancel")}</button>
            <button className="primary" onClick={submit}>{t("postAdjustment")}</button>
          </div>
        </Card>
      )}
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
