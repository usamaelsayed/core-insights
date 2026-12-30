import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { VoidButton } from "../components/entry";
import { mainStoreId, useStoreLabel, useStores } from "../components/stores";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { ask } from "../components/dialog";
import { DateInput } from "../components/DateInput";
import { draftDate, Drafts, FreshForm, itemsText, useDraft } from "../components/drafts";

export type Transfer = {
  id: string; number: string; date: string; status: "sent" | "received" | "cancelled"; short: number; notes: string | null; receiveNote: string | null;
  fromId: string; fromName: string; fromKind: string; toId: string; toName: string; toKind: string;
  createdBy: string | null; receivedBy: string | null; receivedAt: string | null; sent: number; received: number | null; items: string;
};
type StockRow = { batchId: string; product: string; batchNo: string; expiryDate: string; onHand: number };

/** What a transfer carried: one product per line with its quantity (and what arrived, when it differs). */
export function TransferItems({ items }: { items: string }) {
  const { t } = useI18n();
  const rows = JSON.parse(items || "[]") as { product: string; batchNo: string; sent: number; received: number | null }[];
  return (
    <ul className="item-lines">
      {rows.map((r, i) => (
        <li key={i}>
          <span>{r.product} <span className="muted small" dir="ltr">{r.batchNo}</span></span>
          <b className="num">{n(r.sent)}{r.received != null && r.received !== r.sent && <span className="warn-text"> ({t("trReceivedQty")}: {n(r.received)})</span>}</b>
        </li>
      ))}
    </ul>
  );
}

/** Status of a transfer as a badge: waiting for the rep, received (short or in full), or cancelled. */
export function TransferStatus({ t: tr }: { t: Pick<Transfer, "status" | "short"> }) {
  const { t } = useI18n();
  if (tr.status === "sent") return <Badge value="pending" label={t("trAwaiting")} />;
  if (tr.status === "cancelled") return <Badge value="cancelled" />;
  return tr.short ? <Badge value="critical" label={t("trShort")} /> : <Badge value="posted" label={t("trReceived")} />;
}

/** Moving stock between the main store, branches and the reps. */
export function Transfers() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const base = `/c/${companyId}`;
  const list = useApi<Transfer[]>(`${base}/transfers`);
  const stores = useStores(base);
  const label = useStoreLabel();
  const [params, setParams] = useSearchParams();
  const [adding, setOpen] = useState(false);
  const open = adding || params.has("draft");
  const close = () => { setOpen(false); setParams({}, { replace: true }); };
  const canSend = role === "owner" || role === "sales_manager";
  const name = (x: Transfer, side: "from" | "to") => label({ name: side === "from" ? x.fromName : x.toName, kind: (side === "from" ? x.fromKind : x.toKind) as never });

  async function cancel(x: Transfer) {
    if (!(await ask.confirm(t("trCancelConfirm"), { danger: true }))) return;
    await api(`${base}/transfers/${x.id}/cancel`, { body: {} }).catch(() => ask.alert(t("genericError")));
    list.reload();
    stores.reload();
  }

  return (
    <>
      <PageHead title={t("transfers")}>
        {canSend && !open && <button className="primary" onClick={() => setOpen(true)}>{t("newTransfer")}</button>}
      </PageHead>
      <p className="muted small">{t("transfersHint")}</p>
      {open && <FreshForm><TransferForm base={base} companyId={companyId!} onDone={() => { close(); list.reload(); stores.reload(); }} onCancel={close} /></FreshForm>}
      {canSend && <Drafts kinds={["transfer"]} />}
      <Async q={list}>
        {(rows) => (
          <Table rows={rows} cols={[
            { key: "number", label: t("number"), className: "strong" },
            { key: "date", label: t("date"), render: (x) => fmtDate(x.date) },
            { key: "fromName", label: t("trFrom"), render: (x) => name(x, "from") },
            { key: "toName", label: t("trTo"), render: (x) => name(x, "to") },
            { key: "items", label: t("lines"), className: "wide", render: (x) => <TransferItems items={x.items} /> },
            { key: "sent", label: t("trSentQty"), num: true, render: (x) => n(x.sent) },
            { key: "received", label: t("trReceivedQty"), num: true, render: (x) => (x.received == null ? "—" : n(x.received)) },
            { key: "status", label: t("status"), render: (x) => <TransferStatus t={x} /> },
            { key: "receiveNote", label: t("notes"), render: (x) => <span className="muted small">{[x.notes, x.receiveNote].filter(Boolean).join(" · ")}</span> },
            ...(canSend ? [{ key: "x", label: "", render: (x: Transfer) => (x.status === "sent" ? <button className="small" onClick={() => cancel(x)}>{t("trCancel")}</button>
              : x.status === "received" ? <VoidButton label={t("trCancel")} path={`${base}/transfers/${x.id}/cancel`} onDone={() => { list.reload(); stores.reload(); }} /> : null) }] : []),
          ]} />
        )}
      </Async>
    </>
  );
}

let k = 1;

function TransferForm({ base, companyId, onDone, onCancel }: { base: string; companyId: string; onDone: () => void; onCancel: () => void }) {
  const { t, lang } = useI18n();
  const problemText = useProblems();
  const stores = useStores(base);
  const label = useStoreLabel();
  const [from, setFrom] = useState(mainStoreId(companyId));
  const [to, setTo] = useState("");
  const [date, setDate] = useState(today());
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<{ key: number; batchId: string; qty: string }[]>([{ key: k++, batchId: "", qty: "" }]);
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const stock = useApi<StockRow[]>(from ? `${base}/stores/${from}/stock` : null);
  const usable = (stores.data ?? []).filter((s) => s.active && s.inReach && s.kind !== "transit");
  const toStore = usable.find((s) => s.id === to);
  const set = (key: number, p: Partial<{ batchId: string; qty: string }>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  const picked = lines.filter((l) => l.batchId || l.qty).length;
  const draft = useDraft({
    kind: "transfer", ready: true, filled: picked > 0 || !!to || !!notes.trim(),
    title: [toStore && label(toStore), picked ? itemsText(lang, picked) : ""].filter(Boolean).join(" · "),
    form: { from, to, date: draftDate(date), notes, lines: lines.map(({ key, ...l }) => l) },
    restore: (f) => { setFrom(f.from); setTo(f.to); setDate(f.date ?? today()); setNotes(f.notes); setLines(f.lines.map((l) => ({ ...l, key: k++ }))); },
    onDelete: onCancel,
  });

  async function submit() {
    setBusy(true);
    setProblems([]);
    try {
      await api(`${base}/transfers`, {
        draft: await draft.claim(),
        body: { date, fromStore: from, toStore: to, notes: notes || undefined, lines: lines.filter((l) => l.batchId).map((l) => ({ batchId: l.batchId, qty: Number(l.qty) })) },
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
    <Card title={t("newTransfer")}>
      {draft.bar}
      <div className="entity-form">
        <label><span>{t("date")}</span><DateInput value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></label>
        <label><span>{t("trFrom")}</span>
          <select value={from} onChange={(e) => { setFrom(e.target.value); setLines([{ key: k++, batchId: "", qty: "" }]); }}>
            {usable.map((s) => <option key={s.id} value={s.id}>{label(s)} ({n(s.units)})</option>)}
          </select>
        </label>
        <label><span>{t("trTo")}</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">{t("choose")}</option>
            {usable.filter((s) => s.id !== from).map((s) => <option key={s.id} value={s.id}>{label(s)}</option>)}
          </select>
        </label>
        <label className="wide"><span>{t("notes")}</span><input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></label>
      </div>
      {toStore && <p className="muted small">{toStore.kind === "rep" ? t("trToRepHint") : t("trDirectHint")}</p>}
      {lines.map((l) => (
        <div className="adj-row" key={l.key}>
          <select value={l.batchId} onChange={(e) => set(l.key, { batchId: e.target.value })}>
            <option value="">{t("batch")}…</option>
            {stock.data?.map((b) => <option key={b.batchId} value={b.batchId}>{b.product} · {b.batchNo} · {fmtDate(b.expiryDate)} · {n(b.onHand)}</option>)}
          </select>
          <input inputMode="numeric" placeholder={t("qty")} value={l.qty} dir="ltr" onChange={(e) => set(l.key, { qty: e.target.value })} />
          <button type="button" className="small" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : ls))}>{t("remove")}</button>
        </div>
      ))}
      <button type="button" className="link add-line" onClick={() => setLines((ls) => [...ls, { key: k++, batchId: "", qty: "" }])}>{t("addLine")}</button>
      {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="entry-actions">
        <button type="button" onClick={onCancel}>{t(draft.has ? "close" : "cancel")}</button>
        <button className="primary" disabled={busy || !to || !lines.some((l) => l.batchId && Number(l.qty) > 0)} onClick={submit}>{busy ? t("posting") : t("sendTransfer")}</button>
      </div>
    </Card>
  );
}

