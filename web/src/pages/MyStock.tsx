import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useStoreLabel } from "../components/stores";
import { Async, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useApi } from "../session";
import { TransferItems, TransferStatus, type Transfer } from "./Transfers";

type Line = { id: string; product: string; batchNo: string; expiryDate: string; qtySent: number };
type Data = {
  store: string | null;
  stock: { product: string; batchNo: string; expiryDate: string; onHand: number }[];
  pending: (Transfer & { lines: Line[] })[];
  recent: Transfer[];
};

/** The medical rep's own stock: accept goods sent to them, and see what they hold. */
export function MyStock() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const q = useApi<Data>(`/c/${companyId}/my-stock`);
  const label = useStoreLabel();

  return (
    <>
      <PageHead title={t("myStock")} />
      <Async q={q}>
        {(d) => (
          <>
            {d.pending.map((tr) => <Accept key={tr.id} base={`/c/${companyId}`} tr={tr} onDone={q.reload} />)}
            <Card title={t("stockWithMe")}>
              <Table rows={d.stock} empty={t("noStockWithMe")} cols={[
                { key: "product", label: t("product"), className: "strong" },
                { key: "batchNo", label: t("batch") },
                { key: "expiryDate", label: t("expiry"), render: (r) => fmtDate(r.expiryDate) },
                { key: "onHand", label: t("qty"), num: true, render: (r) => n(r.onHand) },
              ]} />
            </Card>
            {d.recent.length > 0 && (
              <Card title={t("transfers")}>
                <Table rows={d.recent} cols={[
                  { key: "number", label: t("number"), className: "strong" },
                  { key: "date", label: t("date"), render: (x) => fmtDate(x.date) },
                  { key: "fromName", label: t("trFrom"), render: (x) => label({ name: x.fromName, kind: x.fromKind as never }) },
                  { key: "toName", label: t("trTo"), render: (x) => label({ name: x.toName, kind: x.toKind as never }) },
                  { key: "items", label: t("lines"), className: "wide", render: (x) => <TransferItems items={x.items} /> },
                  { key: "status", label: t("status"), render: (x) => <TransferStatus t={x} /> },
                ]} />
              </Card>
            )}
          </>
        )}
      </Async>
    </>
  );
}

/** One transfer waiting for the rep: they enter what actually arrived on each line. */
function Accept({ base, tr, onDone }: { base: string; tr: Transfer & { lines: Line[] }; onDone: () => void }) {
  const { t } = useI18n();
  const problemText = useProblems();
  const label = useStoreLabel();
  const [got, setGot] = useState<Record<string, string>>(Object.fromEntries(tr.lines.map((l) => [l.id, String(l.qtySent)])));
  const [note, setNote] = useState("");
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const short = tr.lines.some((l) => Number(got[l.id]) < l.qtySent);
  const bad = tr.lines.some((l) => got[l.id] === "" || !(Number(got[l.id]) >= 0 && Number(got[l.id]) <= l.qtySent) || !Number.isInteger(Number(got[l.id])));

  async function accept() {
    setBusy(true);
    setProblems([]);
    try {
      await api(`${base}/my-stock/transfers/${tr.id}/receive`, { body: { note: note || undefined, lines: tr.lines.map((l) => ({ lineId: l.id, qty: Number(got[l.id]) })) } });
      onDone();
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={`${t("trAwaiting")} · ${tr.number}`} className="accent">
      <p className="muted">{t("trFrom")} {label({ name: tr.fromName, kind: tr.fromKind as never })} · {fmtDate(tr.date)}{tr.createdBy ? ` · ${tr.createdBy}` : ""}{tr.notes ? ` · ${tr.notes}` : ""}</p>
      <p className="small">{t("trCountHint")}</p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>{t("product")}</th><th>{t("batch")}</th><th>{t("expiry")}</th><th className="num">{t("trSentQty")}</th><th>{t("trReceivedQty")}</th></tr></thead>
          <tbody>
            {tr.lines.map((l) => (
              <tr key={l.id}>
                <td>{l.product}</td><td>{l.batchNo}</td><td>{fmtDate(l.expiryDate)}</td><td className="num">{n(l.qtySent)}</td>
                <td><input className="qty-in" inputMode="numeric" dir="ltr" value={got[l.id]} onChange={(e) => setGot({ ...got, [l.id]: e.target.value })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {short && (
        <label className="notes">{t("trShortNote")} *<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></label>
      )}
      {problems.length > 0 && <ul className="problems">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="entry-actions">
        <button className="primary" disabled={busy || bad || (short && !note.trim())} onClick={accept}>{busy ? t("posting") : short ? t("trAcceptShort") : t("trAccept")}</button>
      </div>
    </Card>
  );
}
