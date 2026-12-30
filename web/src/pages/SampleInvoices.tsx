import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { qs } from "../api";
import { VoidButton } from "../components/entry";
import { useStoreLabel } from "../components/stores";
import { Async, Badge, PageHead, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { useI18n } from "../i18n";
import { Drafts } from "../components/drafts";
import { useCan } from "../Layout";
import { PrintButtons } from "../print";
import { useApi } from "../session";
import { InvoiceLines, SavedNames, type InvoiceLine } from "./InvoiceView";
import { PrintHead } from "./DeliveryNotes";

type Row = { id: string; number: number; date: string; status: string; total: number; customerId: string; customer: string; area: string | null; invoiceId: string | null; invoiceNumber: string | null };

/** Sample invoices: what an invoice would look like, for a customer who asks first. They count nowhere. */
export function SampleInvoices() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const can = useCan();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const res = useApi<Row[]>(`/c/${companyId}/sample-invoices${qs({ q: dq })}`);
  const cols: Col<Row>[] = [
    { key: "number", label: t("number"), className: "strong", render: (r) => <bdi dir="ltr">N-{r.number}</bdi> },
    { key: "customer", label: t("customer"), render: (r) => <Link to={`../customers/${r.customerId}`} onClick={(e) => e.stopPropagation()}>{r.customer}</Link> },
    { key: "total", label: `${t("total")} (${t("egp")})`, num: true, render: (r) => egp(r.total) },
    {
      key: "status", label: t("status"), render: (r) =>
        r.status === "converted"
          ? <Link to={`../invoices/${r.invoiceId}`} onClick={(e) => e.stopPropagation()}>{t("sampleConverted")} #{r.invoiceNumber}</Link>
          : <Badge value={r.status} label={r.status === "open" ? t("sampleOpen") : undefined} />,
    },
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "area", label: t("area"), render: (r) => r.area ?? "—", className: "col-minor" },
  ];
  return (
    <>
      <PageHead title={t("sampleInvoices")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {can.invoice && <Link className="button primary" to="new">{t("newSampleInvoice")}</Link>}
      </PageHead>
      <p className="muted small">{t("sampleHint")}</p>
      <Drafts kinds={["sample"]} />
      <Async q={res}>{(rows) => <Table rows={rows} cols={cols} onRow={(r) => nav(r.id)} empty={t("sampleEmpty")} />}</Async>
    </>
  );
}

/** One sample invoice: printed like an invoice, titled and numbered as a sample. */
export function SampleInvoiceView() {
  const { t } = useI18n();
  const { companyId, sampleId } = useParams();
  const can = useCan();
  const storeLabel = useStoreLabel();
  const path = `/c/${companyId}/sample-invoices/${sampleId}`;
  const q = useApi<{ invoice: Record<string, any>; lines: InvoiceLine[] }>(path);
  return (
    <Async q={q}>
      {({ invoice: i, lines }) => (
        <>
          <div className="page-head no-print">
            <button className="link" onClick={() => history.back()}>{t("back")}</button>
            <div className="toolbar">
              {can.invoice && i.status === "open" && <Link className="button" to={`../invoices/new?sample=${sampleId}`}>{t("sampleConvert")}</Link>}
              {can.invoice && i.status === "open" && <VoidButton path={`${path}/void`} onDone={q.reload} />}
              {i.status === "converted" && <Link className="button" to={`../invoices/${i.invoice_id}`}>{t("sampleConverted")} #{i.invoiceNumber}</Link>}
              <PrintButtons primary />
            </div>
          </div>
          <p className="notice no-print">{t("sampleHint")}</p>
          {can.invoice && i.status !== "void" && <SavedNames path={path} arabic={!!i.names_ar} lines={lines} onDone={q.reload} />}
          <article className="invoice">
            <PrintHead d={i} title={t("sampleInvoice")} number={`N-${i.number}`} />
            {i.status === "void" && <Badge value="void" />}
            <section className="inv-meta">
              <div>
                <div className="muted">{t("billTo")}</div>
                <b>{i.customer}</b> <span className="muted">({i.customerCode})</span>
                <div>{i.customerAddress}</div>
                <div dir="ltr" className="inline">{i.customerPhone}</div>
              </div>
              <dl className="facts compact">
                <div><dt>{t("date")}</dt><dd>{date(i.date)}</dd></div>
                <div><dt>{t("dueDate")}</dt><dd>{date(i.due_date)}</dd></div>
                {i.store && <div className="no-print"><dt>{t("fromStore")}</dt><dd>{storeLabel({ name: i.store, kind: i.storeKind })}</dd></div>}
                <div><dt>{t("brick")}</dt><dd>{[i.region, i.territory, i.brick].filter(Boolean).join(" / ") || "—"}</dd></div>
              </dl>
            </section>
            <InvoiceLines lines={lines} total={i.total} arabic={!!i.names_ar} previous={i.previousBalance} />
            {i.notes && <p className="muted">{i.notes}</p>}
            {i.void_reason && <p className="form-error">{t("void")}: {i.void_reason}</p>}
          </article>
        </>
      )}
    </Async>
  );
}
