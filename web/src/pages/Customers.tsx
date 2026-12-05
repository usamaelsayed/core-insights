import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { useI18n, useLabel } from "../i18n";
import { useCan } from "../Layout";
import { useApi } from "../session";

type Row = { id: string; code: string; name: string; type: string; phone: string | null; brick: string; territory: string; region: string; balance: number; creditLimit: number | null; lastOrder: string | null };

export function Customers() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const nav = useNavigate();
  const can = useCan();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const res = useApi<Row[]>(`/c/${companyId}/customers${qs({ q: dq })}`);

  const cols: Col<Row>[] = [
    { key: "code", label: t("code"), className: "muted" },
    { key: "name", label: t("name"), className: "strong" },
    { key: "type", label: t("type"), render: (r) => label(r.type) },
    { key: "region", label: t("region") },
    { key: "territory", label: t("territory") },
    { key: "brick", label: t("brick") },
    { key: "phone", label: t("phone"), render: (r) => <span dir="ltr">{r.phone ?? "—"}</span> },
    { key: "lastOrder", label: t("lastOrder"), render: (r) => date(r.lastOrder) },
    { key: "balance", label: `${t("balance")} (${t("egp")})`, num: true, render: (r) => <span className={r.balance > 0 ? "" : "muted"}>{egp(r.balance)}</span>, total: (rows) => egp(sum(rows, (r) => r.balance)) },
  ];

  return (
    <>
      <PageHead title={t("customers")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {can.invoice && <Link className="button primary" to="new">{t("newCustomer")}</Link>}
      </PageHead>
      <Async q={res}>{(rows) => <Table rows={rows} cols={cols} onRow={(r) => nav(r.id)} />}</Async>
    </>
  );
}
