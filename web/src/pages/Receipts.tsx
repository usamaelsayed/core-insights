import { useDeferredValue, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { PeriodChips, usePeriod } from "../components/period";
import { Async, DateRange, Kpi, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { useI18n, useLabel } from "../i18n";
import { VoidButton } from "../components/entry";
import { Drafts } from "../components/drafts";
import { useCan } from "../Layout";
import { useApi } from "../session";

type Row = { id: string; number: string; date: string; method: string; amount: number; reference: string | null; notes: string | null; chequeStatus: string | null; customerId: string; customer: string; area: string | null; rep: string | null };

export function Receipts() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const p = usePeriod();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const can = useCan();
  const res = useApi<Row[]>(`/c/${companyId}/receipts${qs(p.params(dq))}`);

  const cols: Col<Row>[] = [
    { key: "number", label: t("number"), className: "strong" },
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`}>{r.customer}</Link> },
    { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => egp(r.amount), total: (rows) => egp(sum(rows, (r) => r.amount)) },
    { key: "area", label: t("area"), className: "col-minor", render: (r) => r.area ?? <span className="muted">{t("noArea")}</span> },
    { key: "rep", label: t("rep"), render: (r) => r.rep ?? <span className="muted">{t("unassigned")}</span> },
    { key: "method", label: t("method"), render: (r) => label(r.method) },
    { key: "reference", label: t("reference"), className: "col-minor", render: (r) => r.reference ?? "" },
    { key: "notes", label: t("note"), className: "wrap", render: (r) => <span className="muted small two-lines" title={r.notes ?? ""}>{r.notes ?? ""}</span> },
    ...(can.void ? [{ key: "x", label: "", className: "sticky-end", render: (r: Row) => <span className="row-actions"><Link className="button small" to={`${r.id}/edit`}>{t("edit")}</Link><VoidButton path={`/c/${companyId}/receipts/${r.id}/void`} onDone={res.reload} /></span> }] : []),
  ];

  return (
    <>
      <PageHead title={t("receipts")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <DateRange from={p.range.from} to={p.range.to} onChange={p.set} />
        {can.receive && <Link className="button primary" to="new">{t("newReceipt")}</Link>}
      </PageHead>
      <Drafts kinds={["receipt"]} />
      <PeriodChips range={p.range} set={p.set} />
      {p.everything(dq) && <p className="muted small">{t("searchAllDates")}</p>}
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
              <Table rows={rows} cols={cols}
                brief={(r) => ({ title: r.customer, side: egp(r.amount), sub: <>{r.number} · {date(r.date)} · {label(r.method)}{r.rep ? ` · ${r.rep}` : ""}</> })} />
            </>
          );
        }}
      </Async>
    </>
  );
}
