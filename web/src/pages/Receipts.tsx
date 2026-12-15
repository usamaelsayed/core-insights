import { useDeferredValue, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Kpi, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp, today, yearStart } from "../format";
import { useI18n, useLabel } from "../i18n";
import { VoidButton } from "../components/entry";
import { useCan } from "../Layout";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

type Row = { id: string; number: string; date: string; method: string; amount: number; reference: string | null; notes: string | null; chequeStatus: string | null; customerId: string; customer: string; area: string | null; rep: string | null };

export function Receipts() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const can = useCan();
  const res = useApi<Row[]>(`/c/${companyId}/receipts${qs({ ...range, q: dq })}`);

  const cols: Col<Row>[] = [
    { key: "number", label: t("number"), className: "strong" },
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`}>{r.customer}</Link> },
    { key: "area", label: t("area"), render: (r) => r.area ?? <span className="muted">{t("noArea")}</span> },
    { key: "rep", label: t("rep"), render: (r) => r.rep ?? <span className="muted">{t("unassigned")}</span> },
    { key: "method", label: t("method"), render: (r) => label(r.method) },
    { key: "reference", label: t("reference"), render: (r) => r.reference ?? "" },
    { key: "notes", label: t("note"), render: (r) => <span className="muted">{r.notes ?? ""}</span> },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => egp(r.amount), total: (rows) => egp(sum(rows, (r) => r.amount)) },
    ...(can.void ? [{ key: "x", label: "", render: (r: Row) => <span className="row-actions"><Link className="button small" to={`${r.id}/edit`}>{t("edit")}</Link><VoidButton path={`/c/${companyId}/receipts/${r.id}/void`} onDone={res.reload} /></span> }] : []),
  ];

  return (
    <>
      <PageHead title={t("receipts")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <label>{t("from")} <DateInput value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label>{t("to")} <DateInput value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        {can.receive && <Link className="button primary" to="new">{t("newReceipt")}</Link>}
      </PageHead>
      <Async q={res}>
        {(rows) => {
          const byMethod = new Map<string, number>();
          for (const r of rows) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.amount);
          return (
            <>
              <div className="kpis">
                <Kpi label={t("collected")} value={egp(sum(rows, (r) => r.amount), false)} sub={t("egp")} />
                {[...byMethod].sort((a, b) => b[1] - a[1]).map(([m, v]) => <Kpi key={m} label={label(m)} value={egp(v, false)} />)}
              </div>
              <Table rows={rows} cols={cols} />
            </>
          );
        }}
      </Async>
    </>
  );
}
