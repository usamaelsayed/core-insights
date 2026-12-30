import { useState } from "react";
import { useParams } from "react-router-dom";
import { qs } from "../api";
import { RankBars, SalesCollectionsChart } from "../components/charts";
import { Async, Card, DateRange, Kpi, PageHead, sum, Table } from "../components/ui";
import { date, egp, n, today } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";

type Cust = { id: string; name: string; brick: string; sales: number; collected: number; balance: number; b0_30: number; b31_60: number; b61_90: number; b90: number; lastOrder: string | null; lastPayment: string | null };
type Data = {
  from: string; to: string; hasTeam: boolean; team: boolean;
  kpis: { sales: number; collected: number; balance: number; over90: number; target: number | null; monthlyTarget: number | null };
  monthly: { m: string; sales: number; collected: number }[];
  customers: Cust[];
  products: { name: string; units: number; sales: number }[];
};

/** A medical rep's numbers for their own area. Read-only: nothing here posts anything. */
export function MyNumbers() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const [range, setRange] = useState({ from: today().slice(0, 8) + "01", to: today() });
  const [tab, setTab] = useState<"customers" | "balances" | "products">("customers");
  const [team, setTeam] = useState(false);
  const q = useApi<Data>(`/c/${companyId}/area-numbers${qs({ ...range, team: team ? "1" : undefined })}`);

  return (
    <>
      <PageHead title={t("myNumbers")}>
        <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
      </PageHead>
      {q.data?.hasTeam && (
        <div className="tabs">
          <button className={team ? "" : "active"} onClick={() => setTeam(false)}>{t("numbersMine")}</button>
          <button className={team ? "active" : ""} onClick={() => setTeam(true)}>{t("numbersTeam")}</button>
        </div>
      )}
      <Async q={q}>
        {(d) => {
          const k = d.kpis;
          const ach = k.target ? k.collected / k.target : null;
          return (
            <>
              <div className="kpis compact">
                <Kpi label={t("sales")} value={egp(k.sales, false)} sub={t("egp")} />
                <Kpi label={t("collected")} value={egp(k.collected, false)} sub={t("egp")} />
                {!d.team && <Kpi label={t("collectionTarget")} value={k.target != null ? egp(k.target, false) : "—"}
                  sub={ach != null ? `${t("achievement")} ${Math.round(ach * 100)}%` : t("noTargetSet")} tone={ach == null ? undefined : ach >= 1 ? "good" : ach >= 0.8 ? "warn" : "bad"} />}
                <Kpi label={t("arTotal")} value={egp(k.balance, false)} sub={t("egp")} />
                <Kpi label={t("over90")} value={egp(k.over90, false)} tone={k.over90 ? "bad" : undefined} sub={t("egp")} />
              </div>
              <Card title={t("last12Months")}>
                <SalesCollectionsChart data={d.monthly} />
              </Card>
              <div className="tabs">
                <button className={tab === "customers" ? "active" : ""} onClick={() => setTab("customers")}>{t("salesByCustomer")}</button>
                <button className={tab === "balances" ? "active" : ""} onClick={() => setTab("balances")}>{t("customerBalances")}</button>
                <button className={tab === "products" ? "active" : ""} onClick={() => setTab("products")}>{t("salesByProduct")}</button>
              </div>
              {tab === "customers" && (
                <Table<Cust>
                  rows={d.customers.filter((c) => c.sales || c.collected)}
                  initialSort={{ key: "sales", dir: -1 }}
                  cols={[
                    { key: "name", label: t("customer"), className: "strong" },
                    { key: "brick", label: t("area") },
                    { key: "sales", label: t("sales"), num: true, render: (c) => egp(c.sales), total: (r) => egp(sum(r, (c) => c.sales)) },
                    { key: "collected", label: t("collected"), num: true, render: (c) => egp(c.collected), total: (r) => egp(sum(r, (c) => c.collected)) },
                    { key: "lastOrder", label: t("lastOrder"), render: (c) => date(c.lastOrder) },
                  ]}
                />
              )}
              {tab === "balances" && (
                <Table<Cust>
                  rows={d.customers.filter((c) => c.balance)}
                  initialSort={{ key: "balance", dir: -1 }}
                  cols={[
                    { key: "name", label: t("customer"), className: "strong" },
                    { key: "balance", label: t("balance"), num: true, render: (c) => <strong>{egp(c.balance)}</strong>, total: (r) => egp(sum(r, (c) => c.balance)) },
                    { key: "b0_30", label: "0–30", num: true, render: (c) => egp(c.b0_30) },
                    { key: "b31_60", label: "31–60", num: true, render: (c) => egp(c.b31_60) },
                    { key: "b61_90", label: "61–90", num: true, render: (c) => egp(c.b61_90) },
                    { key: "b90", label: "90+", num: true, render: (c) => (c.b90 ? <span className="bad-text">{egp(c.b90)}</span> : "0"), total: (r) => egp(sum(r, (c) => c.b90)) },
                    { key: "lastPayment", label: t("lastPayment"), render: (c) => date(c.lastPayment) },
                  ]}
                />
              )}
              {tab === "products" && (
                <Card>
                  <RankBars rows={d.products.map((p) => ({ label: p.name, value: p.sales, sub: `${n(p.units)} ${t("units")}` }))} />
                </Card>
              )}
            </>
          );
        }}
      </Async>
    </>
  );
}
