import { useDeferredValue, useState } from "react";
import { api, ApiError, qs } from "../api";
import { egp } from "../format";
import { useI18n, useProblems } from "../i18n";
import { useApi } from "../session";

export type EntryCustomer = {
  id: string; name: string; code: string; address: string | null; phone: string | null; area: string | null; balance: number; creditLimit: number; termsDays: number; rep: string | null;
  openInvoices: { id: string; number: string; date: string; dueDate: string; total: number; open: number }[];
};

/** Type-ahead customer search; loads the customer's balance and open invoices once picked. */
export function CustomerPicker({ base, value, onChange }: { base: string; value: EntryCustomer | null; onChange: (c: EntryCustomer | null) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const list = useApi<{ id: string; code: string; name: string; balance: number; brick: string; address: string | null }[]>(dq.length >= 1 && !value ? `${base}/customers${qs({ q: dq })}` : null);

  if (value)
    return (
      <div className="picked">
        <div>
          <b>{value.name}</b> <span className="muted">({value.code})</span>
          <div className="picked-address">
            {t("address")}: {value.address?.trim() ? <b>{value.address}</b> : <b className="warn-text">{t("noAddress")}</b>}
            {value.area && <> · {t("brick")}: {value.area}</>}
            {value.phone && <> · {t("phone")}: <span dir="ltr">{value.phone}</span></>}
          </div>
          <div className="muted small">
            {t("balance")}: <span className="num">{egp(value.balance)}</span> · {t("creditLimit")}: <span className="num">{egp(value.creditLimit, false)}</span> · {t("rep")}: {value.rep ?? t("unassigned")}
          </div>
        </div>
        <button type="button" className="small" onClick={() => { onChange(null); setQ(""); }}>{t("change")}</button>
      </div>
    );

  async function pick(id: string) {
    try {
      onChange(await api<EntryCustomer>(`${base}/entry/customers/${id}`));
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
    }
  }

  return (
    <div className="picker">
      <input autoFocus placeholder={t("pickCustomer")} value={q} onChange={(e) => setQ(e.target.value)} />
      {dq && list.data && (
        <ul className="picker-list">
          {list.data.slice(0, 12).map((c) => (
            <li key={c.id} onClick={() => pick(c.id)}>
              <span>{c.name} <span className="muted">· {c.code} · {c.brick}{c.address ? ` · ${c.address}` : ""}</span></span>
              <span className="num muted">{egp(c.balance)}</span>
            </li>
          ))}
          {!list.data.length && <li className="muted">{t("noData")}</li>}
        </ul>
      )}
    </div>
  );
}

/** EGP text box ⇄ piastres. */
export const toPiastres = (s: string) => {
  const v = Number(s.replace(/,/g, ""));
  return s.trim() === "" || !Number.isFinite(v) ? null : Math.round(v * 100);
};

/** "Void" with a required reason, shown inline. */
export function VoidButton({ path, onDone, label }: { path: string; onDone: () => void; label?: string }) {
  const { t } = useI18n();
  const problemText = useProblems();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  if (!open) return <button type="button" className="small danger" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>{label ?? t("voidDoc")}</button>;
  return (
    <span className="void-box" onClick={(e) => e.stopPropagation()}>
      <input autoFocus placeholder={t("voidReason")} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      <button type="button" className="small danger" disabled={!reason.trim()} onClick={async () => {
        try {
          await api(path, { body: { reason } });
          setOpen(false);
          onDone();
        } catch (e) {
          setErr(e instanceof ApiError && e.body?.problems ? problemText(e.body.problems).join(" · ") : String(e));
        }
      }}>{t("confirmVoid")}</button>
      <button type="button" className="small" onClick={() => setOpen(false)}>{t("cancel")}</button>
      {err && <span className="form-error inline">{err}</span>}
    </span>
  );
}
