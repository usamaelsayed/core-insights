import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { qs } from "../api";
import { PeriodChips, usePeriod } from "../components/period";
import { Async, Badge, DateRange, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { useI18n } from "../i18n";
import { Drafts } from "../components/drafts";
import { useCan } from "../Layout";
import { useApi } from "../session";
import { useStoreLabel } from "../components/stores";

type Row = { id: string; number: string; date: string; dueDate: string; status: string; total: number; customerId: string; customer: string; area: string | null; lines: number; store: string | null; storeKind: "main" | "branch" | "rep" | "transit" | null };

export function Invoices() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const can = useCan();
  const storeLabel = useStoreLabel();
  const p = usePeriod();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const res = useApi<Row[]>(`/c/${companyId}/invoices${qs(p.params(dq))}`);

  const cols: Col<Row>[] = [
    { key: "number", label: t("number"), value: (r) => Number(r.number) || r.number, className: "strong" },
    { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`} onClick={(e) => e.stopPropagation()}>{r.customer}</Link> },
    { key: "total", label: `${t("total")} (${t("egp")})`, num: true, render: (r) => egp(r.total), total: (rows) => egp(sum(rows.filter((r) => r.status === "posted"), (r) => r.total)) },
    { key: "status", label: t("status"), render: (r) => <Badge value={r.status} /> },
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "store", label: t("fromStore"), value: (r) => r.store ?? "", render: (r) => (r.store && r.storeKind ? storeLabel({ name: r.store, kind: r.storeKind }) : "—") },
    { key: "area", label: t("area"), render: (r) => r.area ?? <span className="muted">{t("noArea")}</span> },
    { key: "dueDate", label: t("dueDate"), render: (r) => date(r.dueDate), className: "col-minor" },
    { key: "lines", label: t("lines"), num: true, className: "col-minor" },
  ];

  return (
    <>
      <PageHead title={t("invoices")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <DateRange from={p.range.from} to={p.range.to} onChange={p.set} />
        {can.invoice && <Link className="button primary" to="new">{t("newInvoice")}</Link>}
      </PageHead>
      <Drafts kinds={["invoice"]} />
      <PeriodChips range={p.range} set={p.set} />
      {p.everything(dq) && <p className="muted small">{t("searchAllDates")}</p>}
      <Async q={res}>{(rows) => (
        <Table rows={rows} cols={cols} onRow={(r) => nav(r.id)}
          brief={(r) => ({ title: r.customer, side: egp(r.total), sub: <>#{r.number} · {date(r.date)}{r.area ? ` · ${r.area}` : ""}</>, badge: r.status !== "posted" && <Badge value={r.status} />, off: r.status === "void" })} />
      )}</Async>
    </>
  );
}
