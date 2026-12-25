import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Badge, Kpi, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { today } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

type Row = {
  id: string; code: string; name: string; region: string; territory: string; brick: string; rep: string | null;
  balance: number; b0_30: number; b31_60: number; b61_90: number; b90: number; overdue: number; creditLimit: number;
  creditStatus: string; lastOrder: string | null; lastPayment: string | null; action: string;
};

export function Ar() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const [asOf, setAsOf] = useState(today());
  const [all, setAll] = useState(false);
  const [rep, setRep] = useState("");
  const q = useApi<{ rows: Row[] }>(`/c/${companyId}/ar${qs({ asOf, all: all ? "1" : "" })}`);
  const reps = useMemo(() => [...new Set((q.data?.rows ?? []).map((r) => r.rep ?? ""))].sort(), [q.data]);

  const money = (k: keyof Row) => ({
    num: true as const,
    render: (r: Row) => (r[k] ? egp(r[k] as number, false) : <span className="muted">—</span>),
    total: (rows: Row[]) => egp(sum(rows, (r) => r[k] as number), false),
  });
  const cols: Col<Row>[] = [
    { key: "name", label: t("customer"), className: "strong" },
    { key: "rep", label: t("rep"), render: (r) => r.rep ?? <span className="muted">{t("unassigned")}</span> },
    { key: "brick", label: t("brick"), className: "col-minor" },
    { key: "balance", label: t("balance"), ...money("balance") },
    { key: "b0_30", label: t("d0_30"), ...money("b0_30") },
    { key: "b31_60", label: t("d31_60"), ...money("b31_60") },
    { key: "b61_90", label: t("d61_90"), ...money("b61_90") },
    { key: "b90", label: t("d90"), ...money("b90") },
    { key: "overdue", label: t("overdue"), ...money("overdue") },
    { key: "creditStatus", label: t("creditLimit"), className: "col-minor", render: (r) => <Badge value={r.creditStatus} /> },
    { key: "lastPayment", label: t("lastPayment"), className: "col-minor", render: (r) => date(r.lastPayment) },
    { key: "action", label: t("action"), render: (r) => <Badge value={r.action} /> },
  ];

  return (
    <>
      <PageHead title={t("ar")}>
        <select value={rep} onChange={(e) => setRep(e.target.value)}>
          <option value="">{t("rep")}: —</option>
          {reps.map((r) => <option key={r} value={r || "-"}>{r || t("unassigned")}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t("showZero")}</label>
        <label>{t("asOf")} <DateInput value={asOf} onChange={(e) => setAsOf(e.target.value || today())} /></label>
      </PageHead>
      <Async q={q}>
        {(d) => {
          const rows = rep ? d.rows.filter((r) => (r.rep ?? "-") === rep || (rep === "-" && !r.rep)) : d.rows;
          return (
            <>
              <div className="kpis">
                <Kpi label={t("arTotal")} value={egp(sum(rows, (r) => r.balance), false)} sub={t("egp")} />
                <Kpi label={t("d0_30")} value={egp(sum(rows, (r) => r.b0_30), false)} />
                <Kpi label={t("d31_60")} value={egp(sum(rows, (r) => r.b31_60), false)} />
                <Kpi label={t("d61_90")} value={egp(sum(rows, (r) => r.b61_90), false)} tone="warn" />
                <Kpi label={t("d90")} value={egp(sum(rows, (r) => r.b90), false)} tone="bad" />
              </div>
              <Table rows={rows} cols={cols} onRow={(r) => nav(`../customers/${r.id}`)}
                brief={(r) => ({ title: r.name, side: egp(r.balance, false), sub: [r.rep ?? t("unassigned"), r.overdue ? `${t("overdue")} ${egp(r.overdue, false)}` : "", r.b90 ? `${t("d90")}: ${egp(r.b90, false)}` : ""].filter(Boolean).join(" · "), badge: <Badge value={r.action} /> })} />
            </>
          );
        }}
      </Async>
    </>
  );
}
