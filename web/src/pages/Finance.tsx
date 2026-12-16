import { Fragment, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { cashflowWorkbook, saveXlsx, type Flow, type FlowLine } from "../cashflowExcel";
import { Async, Card, DateRange, Kpi, PageHead } from "../components/ui";
import { date as fmtDate, egp, today, yearStart } from "../format";
import { useI18n, useLabel } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { ProfitLoss } from "./Money";


/** The menu's "Income & expenses": the statement first, profit and loss as a second tab. */
export function Finance() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "pnl" ? "pnl" : "flow";
  return (
    <>
      <div className="tabs page-tabs">
        <button className={tab === "flow" ? "active" : ""} onClick={() => setParams({}, { replace: true })}>{t("incomeExpenses")}</button>
        <button className={tab === "pnl" ? "active" : ""} onClick={() => setParams({ tab: "pnl" }, { replace: true })}>{t("pnl")}</button>
      </div>
      {tab === "pnl" ? <ProfitLoss /> : <IncomeExpenses />}
    </>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const monthEnd = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
};

function presets(): { key: "thisMonth" | "lastMonth" | "thisQuarter" | "thisYear"; from: string; to: string }[] {
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const lm = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const q0 = Math.floor((m - 1) / 3) * 3 + 1;
  return [
    { key: "thisMonth", from: `${y}-${pad(m)}-01`, to: today() },
    { key: "lastMonth", from: `${lm.y}-${pad(lm.m)}-01`, to: monthEnd(`${lm.y}-${pad(lm.m)}`) },
    { key: "thisQuarter", from: `${y}-${pad(q0)}-01`, to: today() },
    { key: "thisYear", from: yearStart(), to: today() },
  ];
}

function IncomeExpenses() {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const label = useLabel();
  const company = useCompany();
  const role = company?.role ?? "";
  const canAdd = role === "owner" || role === "accountant";
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const q = useApi<Flow>(`${base}/cashflow?from=${range.from}&to=${range.to}`);

  const monthName = (ym: string) =>
    new Date(`${ym}-01T00:00:00Z`).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const colName = (c: { key: string; name: string | null }) => (c.key === "_collections" ? t("collections") : c.key === "_suppliers" ? t("supplierPayments") : c.name ?? "");
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState(false);
  async function exportExcel() {
    setExporting(true);
    setExportErr(false);
    try {
      const span = `from=${range.from}&to=${range.to}`;
      const [flow, lines] = await Promise.all([api<Flow>(`${base}/cashflow?${span}`), api<FlowLine[]>(`${base}/cashflow/lines?${span}`)]);
      const buf = await cashflowWorkbook({
        flow, lines, rtl: lang === "ar", company: (lang === "ar" ? company?.nameAr : company?.nameEn) ?? "", colName, monthName, method: label,
        labels: {
          title: t("incomeExpenses"), period: t("period"), month: t("month"), opening: t("openingBalance"), net: t("net"), balance: t("balance"), total: t("total"), in: t("moneyIn"), out: t("moneyOut"),
          date: t("date"), category: t("category"), party: t("flowParty"), description: t("description"), reference: t("reference"), method: t("method"), rep: t("rep"), back: t("flowBack"),
        },
      });
      saveXlsx(buf, `income-expenses_${flow.from}_${flow.to}.xlsx`);
    } catch {
      setExportErr(true);
    } finally {
      setExporting(false);
    }
  }
  const cell = (v: number | undefined) => (v ? egp(v) : <span className="muted">—</span>);

  return (
    <>
      <PageHead title={t("incomeExpenses")}>
        <div className="presets">
          {presets().map((p) => (
            <button key={p.key} className={`small ${range.from === p.from && range.to === p.to ? "active" : ""}`} onClick={() => setRange({ from: p.from, to: p.to })}>{t(p.key)}</button>
          ))}
        </div>
        <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {canAdd && <Link className="button primary" to="../cash-book">{t("newEntry")}</Link>}
        <button onClick={exportExcel} disabled={exporting || !q.data?.months.length}>{t(exporting ? "exporting" : "exportExcel")}</button>
        <button onClick={() => window.print()}>{t("print")}</button>
      </PageHead>
      {exportErr && <div className="state error">{t("exportFailed")}</div>}
      <Async q={q}>
        {(f) => (
          <>
            <div className="kpis">
              <Kpi label={t("openingBalance")} value={egp(f.openingBalance, false)} sub={fmtDate(f.from)} />
              <Kpi label={t("moneyIn")} value={egp(f.inflow, false)} sub={t("egp")} tone="good" />
              <Kpi label={t("moneyOut")} value={egp(f.outflow, false)} sub={t("egp")} tone="bad" />
              <Kpi label={t("net")} value={egp(f.net, false)} sub={t("egp")} tone={f.net < 0 ? "bad" : "good"} />
              <Kpi label={t("closingBalance")} value={egp(f.closingBalance, false)} sub={fmtDate(f.to)} tone={f.closingBalance < 0 ? "bad" : undefined} />
            </div>
            <Card>
              {f.months.length === 0 ? (
                <p className="muted">{t("noData")}</p>
              ) : (
                <div className="table-wrap">
                  <table className="flow-table">
                    <thead>
                      <tr className="flow-groups">
                        <th rowSpan={2}>{t("month")}</th>
                        <th colSpan={f.inCols.length + 1} className="grp-in">{t("moneyIn")}</th>
                        <th colSpan={f.outCols.length + 1} className="grp-out">{t("moneyOut")}</th>
                        <th rowSpan={2} className="num">{t("net")}</th>
                        <th rowSpan={2} className="num">{t("balance")}</th>
                      </tr>
                      <tr>
                        {f.inCols.map((c) => <th key={c.key} className="num in">{colName(c)}</th>)}
                        <th className="num in total">{t("total")}</th>
                        {f.outCols.map((c) => <th key={c.key} className="num out">{colName(c)}</th>)}
                        <th className="num out total">{t("total")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {f.months.map((m) => (
                        <Fragment key={m.month}>
                          <tr className={`clickable ${openMonth === m.month ? "open" : ""}`} onClick={() => setOpenMonth(openMonth === m.month ? null : m.month)}>
                            <td className="strong nowrap">{openMonth === m.month ? "▾" : "▸"} {monthName(m.month)}</td>
                            {f.inCols.map((c) => <td key={c.key} className="num">{cell(m.cells[c.key])}</td>)}
                            <td className="num total in">{egp(m.inflow)}</td>
                            {f.outCols.map((c) => <td key={c.key} className="num">{cell(m.cells[c.key])}</td>)}
                            <td className="num total out">{egp(m.outflow)}</td>
                            <td className={`num ${m.net < 0 ? "neg" : ""}`}>{egp(m.net)}</td>
                            <td className={`num strong ${m.balance < 0 ? "neg" : ""}`}>{egp(m.balance)}</td>
                          </tr>
                          {openMonth === m.month && (
                            <tr className="flow-detail">
                              <td colSpan={f.inCols.length + f.outCols.length + 5}>
                                <MonthDetail base={base} from={[`${m.month}-01`, f.from].sort()[1]} to={[monthEnd(m.month), f.to].sort()[0]} />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td>{t("total")}</td>
                        {f.inCols.map((c) => <td key={c.key} className="num">{egp(c.total)}</td>)}
                        <td className="num total in">{egp(f.inflow)}</td>
                        {f.outCols.map((c) => <td key={c.key} className="num">{egp(c.total)}</td>)}
                        <td className="num total out">{egp(f.outflow)}</td>
                        <td className={`num ${f.net < 0 ? "neg" : ""}`}>{egp(f.net)}</td>
                        <td className="num strong">{egp(f.closingBalance)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
              <p className="muted small">{t("flowNote")}</p>
            </Card>
          </>
        )}
      </Async>
    </>
  );
}

type Entry = { id: string; date: string; amount: number; method: string; description: string | null; counterparty: string | null; status: string; category: string; flow: string };
type Receipt = { id: string; number: string; date: string; method: string; amount: number; customer: string; customerId: string; chequeStatus: string | null };
type Payment = { id: string; number: string; date: string; method: string; amount: number; status: string; supplier: string };

/** Every line behind one month of the statement. */
function MonthDetail({ base, from, to }: { base: string; from: string; to: string }) {
  const { t } = useI18n();
  const label = useLabel();
  const entries = useApi<Entry[]>(`${base}/cash-entries?from=${from}&to=${to}`);
  const receipts = useApi<Receipt[]>(`${base}/receipts?from=${from}&to=${to}`);
  const payments = useApi<Payment[]>(`${base}/supplier-payments`);
  if (!entries.data || !receipts.data || !payments.data) return <p className="muted">{t("loading")}</p>;

  const rows = [
    ...receipts.data
      .filter((r) => r.method !== "cheque" || r.chequeStatus === "cleared")
      .map((r) => ({ id: r.id, date: r.date, flow: "in", what: t("collections"), detail: <Link to={`../customers/${r.customerId}`}>{r.customer}</Link>, ref: r.number, method: r.method, amount: r.amount })),
    ...entries.data
      .filter((e) => e.status === "posted")
      .map((e) => ({ id: e.id, date: e.date, flow: e.flow, what: e.category, detail: [e.description, e.counterparty].filter(Boolean).join(" · "), ref: "", method: e.method, amount: e.amount })),
    ...payments.data
      .filter((p) => p.status === "posted" && p.date >= from && p.date <= to)
      .map((p) => ({ id: p.id, date: p.date, flow: "out", what: t("supplierPayments"), detail: p.supplier, ref: p.number, method: p.method, amount: p.amount })),
  ].sort((a, b) => (a.flow === b.flow ? a.date.localeCompare(b.date) : a.flow === "in" ? -1 : 1));

  return (
    <table className="flow-lines">
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="nowrap">{fmtDate(r.date)}</td>
            <td><span className={`flow-dot ${r.flow}`} />{r.what}</td>
            <td>{r.detail}</td>
            <td className="muted">{r.ref}</td>
            <td className="muted">{label(r.method)}</td>
            <td className={`num ${r.flow === "out" ? "neg" : ""}`}>{r.flow === "out" ? `(${egp(r.amount)})` : egp(r.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
