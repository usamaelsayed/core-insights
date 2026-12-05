import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { CustomerPicker, toPiastres, type EntryCustomer } from "../components/entry";
import { Card, PageHead } from "../components/ui";
import { date as fmtDate, egp, today } from "../format";
import { useI18n, useProblems, type Key } from "../i18n";

const METHODS = ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"];

export function NewReceipt() {
  const { t } = useI18n();
  const problemText = useProblems();
  const { companyId } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const base = `/c/${companyId}`;
  const [customer, setCustomer] = useState<EntryCustomer | null>(null);
  const [date, setDate] = useState(today());
  const [method, setMethod] = useState("cash");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [cheque, setCheque] = useState({ no: "", bank: "", due: "" });
  const [problems, setProblems] = useState<{ code: string }[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const id = params.get("customer");
    if (id) api<EntryCustomer>(`${base}/entry/customers/${id}`).then(setCustomer, () => {});
  }, [base, params]);

  // Show how the amount would settle the oldest open invoices.
  const piastres = toPiastres(amount) ?? 0;
  let left = piastres;
  const settles = (customer?.openInvoices ?? []).map((i) => {
    const a = Math.max(0, Math.min(left, i.open));
    left -= a;
    return { ...i, applied: a };
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblems([]);
    try {
      await api(`${base}/receipts`, {
        body: {
          customerId: customer?.id, date, method, amount: toPiastres(amount), reference: reference || undefined, notes: notes || undefined,
          ...(method === "cheque" ? { chequeNo: cheque.no, chequeBank: cheque.bank || undefined, chequeDue: cheque.due } : {}),
        },
      });
      nav(customer ? `../customers/${customer.id}` : "../receipts", { replace: true });
    } catch (e) {
      if (e instanceof ApiError) setProblems(e.body?.problems ?? [{ code: e.message }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHead title={t("newReceipt")} />
      <Card title={t("customer")}>
        <CustomerPicker base={base} value={customer} onChange={setCustomer} />
      </Card>
      <Card>
        <form className="receipt-form" onSubmit={submit}>
          <label>{t("date")}<input type="date" value={date} max={today()} onChange={(e) => setDate(e.target.value)} required /></label>
          <label>{t("method")}
            <select value={method} onChange={(e) => setMethod(e.target.value)}>
              {METHODS.map((m) => <option key={m} value={m}>{t(m as Key)}</option>)}
            </select>
          </label>
          <label>{t("amount")} ({t("egp")})<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required dir="ltr" /></label>
          <label>{t("reference")}<input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></label>
          {method === "cheque" && (
            <>
              <label>{t("chequeNo")}<input value={cheque.no} onChange={(e) => setCheque({ ...cheque, no: e.target.value })} required /></label>
              <label>{t("chequeBank")}<input value={cheque.bank} onChange={(e) => setCheque({ ...cheque, bank: e.target.value })} /></label>
              <label>{t("chequeDue")}<input type="date" value={cheque.due} onChange={(e) => setCheque({ ...cheque, due: e.target.value })} required /></label>
            </>
          )}
          <label className="wide">{t("notes")}<input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} /></label>
          {problems.length > 0 && <ul className="problems wide">{problemText(problems).map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="entry-actions wide">
            <button className="primary" disabled={!customer || !piastres || busy}>{busy ? t("posting") : t("postReceipt")}</button>
          </div>
        </form>
      </Card>
      {customer && customer.openInvoices.length > 0 && (
        <Card title={t("openInvoices")}>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t("number")}</th><th>{t("date")}</th><th>{t("dueDate")}</th><th className="num">{t("total")}</th><th className="num">{t("open")}</th><th className="num">{t("amount")}</th></tr></thead>
              <tbody>
                {settles.map((i) => (
                  <tr key={i.id}>
                    <td>{i.number}</td><td>{fmtDate(i.date)}</td><td>{fmtDate(i.dueDate)}</td>
                    <td className="num">{egp(i.total)}</td><td className="num">{egp(i.open)}</td>
                    <td className="num strong">{i.applied ? egp(i.applied) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
