import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Card, DateRange, Kpi, PageHead, Table, type Col } from "../components/ui";
import { date, egp, n, today } from "../format";
import { useI18n, useLabel, type Key } from "../i18n";
import { useCan } from "../Layout";
import { useApi } from "../session";

type Line = { kind: string; id: string; number: string; date: string; debit: number; credit: number; note: string | null; balance: number };
type Card_ = {
  customer: Record<string, any>;
  openingForPeriod: number; closing: number; lines: Line[];
  products: { name: string; units: number; amount: number; lastDate: string }[];
};

export function CustomerCard() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId, customerId } = useParams();
  const [range, setRange] = useState({ from: "", to: today() });
  const can = useCan();
  const q = useApi<Card_>(`/c/${companyId}/customers/${customerId}${qs(range)}`);

  const cols: Col<Line>[] = [
    { key: "date", label: t("date"), render: (r) => date(r.date) },
    { key: "kind", label: t("doc"), render: (r) => {
      const text = `${t(r.kind as Key)} ${r.number}`;
      return r.kind === "invoice" ? <Link to={`../invoices/${r.id}`}>{text}</Link> : text;
    } },
    { key: "note", label: t("note"), render: (r) => (r.note ? r.note.split(" · ").map((p, i) => (i === 0 ? label(p) : ` · ${p}`)) : "") },
    { key: "debit", label: t("debit"), num: true, render: (r) => (r.debit ? egp(r.debit) : ""), total: (rs) => egp(rs.reduce((s, r) => s + r.debit, 0)) },
    { key: "credit", label: t("credit"), num: true, render: (r) => (r.credit ? egp(r.credit) : ""), total: (rs) => egp(rs.reduce((s, r) => s + r.credit, 0)) },
    { key: "balance", label: t("balance"), num: true, render: (r) => egp(r.balance) },
  ];

  return (
    <Async q={q}>
      {(d) => {
        const c = d.customer;
        return (
          <>
            <PageHead title={c.name}>
              <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
              {can.invoice && <Link className="button" to={`../invoices/new?customer=${c.id}`}>{t("newInvoice")}</Link>}
              {can.receive && <Link className="button" to={`../receipts/new?customer=${c.id}`}>{t("newReceipt")}</Link>}
              {can.invoice && <Link className="button" to="edit">{t("edit")}</Link>}
              <button onClick={() => window.print()}>{t("print")}</button>
            </PageHead>
            <div className="kpis">
              <Kpi label={t("closingBalance")} value={egp(d.closing)} sub={t("egp")} tone={d.closing > c.limitEffective ? "bad" : undefined} />
              <Kpi label={t("creditLimit")} value={egp(c.limitEffective, false)} sub={`${t("terms")}: ${c.termsEffective}`} />
              <Kpi label={t("openingBalance")} value={egp(c.opening_balance)} />
            </div>
            <Card>
              <dl className="facts">
                <div><dt>{t("code")}</dt><dd>{c.code}</dd></div>
                <div><dt>{t("type")}</dt><dd>{label(c.type)}</dd></div>
                <div><dt>{t("region")}</dt><dd>{c.region} / {c.territory} / {c.brick}</dd></div>
                <div><dt>{t("phone")}</dt><dd dir="ltr">{c.phone ?? "—"}</dd></div>
                <div><dt>{t("address")}</dt><dd>{c.address ?? "—"}</dd></div>
              </dl>
            </Card>
            <Card title={t("statement")} extra={<span className="muted">{t("openingBalance")}: <span className="num">{egp(d.openingForPeriod)}</span></span>}>
              <Table rows={d.lines} cols={cols} />
            </Card>
            <Card title={t("productsBought")}>
              <Table rows={d.products} cols={[
                { key: "name", label: t("product") },
                { key: "units", label: t("units"), num: true, render: (r) => n(r.units) },
                { key: "amount", label: t("amount"), num: true, render: (r) => egp(r.amount) },
                { key: "lastDate", label: t("lastOrder"), render: (r) => date(r.lastDate) },
              ]} />
            </Card>
          </>
        );
      }}
    </Async>
  );
}
