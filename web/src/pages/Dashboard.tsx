import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { qs } from "../api";
import { PIE_COLORS, PieChart, RankBars, SalesCollectionsChart } from "../components/charts";
import { Async, Card, DateRange, Kpi, PageHead } from "../components/ui";
import { date, egp, n, pct, today, yearStart } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import { Insights, MoreKpis, type InsightsData } from "./Insights";

type Dash = {
  reps: { id: string; name: string }[];
  kpis: { sales: number; listValue: number; discountRate: number | null; collected: number; collectionRate: number | null; grossProfit: number | null; grossMargin: number | null; ar: number; over90: number; stockValue: number | null; tradeOff: { value: number; listValue: number; discountRate: number } | null; activeCustomers: number };
  monthly: { m: string; sales: number; collected: number }[];
  byProduct: { name: string; units: number; sales: number }[];
  byArea: { name: string; sales: number }[];
  collectedByArea: { name: string; collected: number }[];
  topDebtors: { id: string; name: string; balance: number; b90: number; rep: string | null }[];
  alerts: { expiring: { product: string; batch_no: string; expiry_date: string; on_hand: number }[]; lowStock: { product: string; on_hand: number | null; reorder_level: number }[]; expiryCriticalDays: number };
};

/** One colour per area, so it looks the same in the sales and the collections charts whatever its rank. */
const areaColor = (d: Dash, name: string) => {
  const names = [...new Set([...d.byArea, ...d.collectedByArea].map((r) => r.name))];
  return PIE_COLORS[names.indexOf(name) % PIE_COLORS.length];
};

export function Dashboard() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const [range, setRange] = useState({ from: yearStart(), to: today() });
  const [repId, setRepId] = useState("");
  const [allFigures, setAllFigures] = useState(false); // a phone starts with the first six figures
  const q = useApi<Dash>(`/c/${companyId}/dashboard${qs({ ...range, repId })}`);
  const more = useApi<InsightsData>(`/c/${companyId}/insights${qs({ ...range, repId })}`);
  const reps = q.data?.reps ?? [];
  const day = today();
  const monthStart = day.slice(0, 8) + "01";
  const back = (d: string, n: number) => new Date(Date.parse(d) - n * 86_400_000).toISOString().slice(0, 10);
  const periods = [
    ["in_p_month", monthStart, day], ["in_p_last", back(monthStart, 1).slice(0, 8) + "01", back(monthStart, 1)],
    ["in_p_90", back(day, 89), day], ["in_p_year", yearStart(), day],
  ] as const;

  return (
    <>
      <PageHead title={t("dashboard")}>
        <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />
        {(reps.length > 0 || repId) && (
          <label>{t("rep")}{" "}
            <select value={repId} onChange={(e) => setRepId(e.target.value)}>
              <option value="">{t("rp_allReps")}</option>
              {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
        )}
      </PageHead>
      <div className="chips periods">
        {periods.map(([k, from, to]) => (
          <button key={k} className={`chip ${range.from === from && range.to === to ? "on" : ""}`} onClick={() => setRange({ from, to })}>{t(k)}</button>
        ))}
      </div>
      {repId && <p className="muted small">{t("repFilterHint")}</p>}
      <Async q={q}>
        {(d) => {
          const k = d.kpis;
          const critical = new Date(Date.now() + d.alerts.expiryCriticalDays * 86_400_000).toISOString().slice(0, 10);
          return (
            <>
              <div className={`kpis many dash-kpis ${allFigures ? "all" : ""}`}>
                <Kpi label={t("listSales")} value={egp(k.listValue, false)} sub={k.discountRate != null ? `${t("avgDiscount")}: ${pct(k.discountRate)}` : t("egp")} />
                <Kpi label={t("sales")} value={egp(k.sales, false)} sub={t("egp")} />
                <Kpi label={t("collected")} value={egp(k.collected, false)} sub={`${t("collectionRate")}: ${pct(k.collectionRate)}`}
                  tone={k.collectionRate != null && k.collectionRate < 0.8 ? "warn" : "good"} />
                {k.grossProfit != null && <Kpi label={t("grossProfit")} value={egp(k.grossProfit, false)} sub={`${t("grossMargin")}: ${pct(k.grossMargin)}`} />}
                <Kpi label={t("arTotal")} value={egp(k.ar, false)} sub={`${t("over90")}: ${egp(k.over90, false)}`} tone={k.over90 > 0 ? "bad" : undefined} />
                {k.stockValue != null && <Kpi label={t("stockValue")} value={egp(k.stockValue, false)} sub={t("egp")} />}
                {k.tradeOff && <Kpi label={t("tradeOff")} value={egp(k.tradeOff.value, false)} sub={`${t("tradeOffSub")} ${pct(k.tradeOff.discountRate)}`} />}
                <Kpi label={t("activeCustomers")} value={n(k.activeCustomers)} />
                {more.data && <MoreKpis x={more.data} />}
              </div>
              <button type="button" className="dash-more" aria-expanded={allFigures} onClick={() => setAllFigures(!allFigures)}>{t(allFigures ? "in_less" : "in_allFigures")}</button>

              <Async q={more}>
                {(x) => <Insights x={x} critical={d.alerts.expiryCriticalDays} worth={k.tradeOff?.value ?? null} charts={{
                  monthly: <Card title={t("salesVsCollections")}><SalesCollectionsChart data={d.monthly} /></Card>,
                  byProduct: (
                    <Card title={t("salesByProduct")}>
                      <PieChart label={t("salesByProduct")} rows={d.byProduct.map((p) => ({ label: p.name, value: p.sales }))} />
                    </Card>
                  ),
                  salesByArea: (
                    <Card title={t("salesByArea")}>
                      <PieChart label={t("salesByArea")} rows={d.byArea.map((r) => ({ label: r.name || t("noArea"), value: r.sales, color: areaColor(d, r.name) }))} />
                    </Card>
                  ),
                  collectedByArea: (
                    <Card title={t("collectedByArea")}>
                      <PieChart label={t("collectedByArea")} rows={d.collectedByArea.map((r) => ({ label: r.name || t("noArea"), value: r.collected, color: areaColor(d, r.name) }))} />
                    </Card>
                  ),
                  debtors: (
                    <Card title={t("topDebtors")} extra={<a onClick={() => nav("../ar")}>{t("ar")} ←</a>}>
                      <RankBars rows={d.topDebtors.map((x) => ({
                        label: x.name, value: x.balance,
                        sub: `${x.rep ?? t("unassigned")}${x.b90 ? ` · ${t("over90")}: ${egp(x.b90, false)}` : ""}`,
                        onClick: () => nav(`../customers/${x.id}`),
                      }))} />
                    </Card>
                  ),
                  alerts: (d.alerts.expiring.length > 0 || d.alerts.lowStock.length > 0) && (
                    <div className="grid2">
                      <Card title={t("expiryAlerts")}>
                        {d.alerts.expiring.length === 0 ? <div className="state">{t("noData")}</div> : (
                          <ul className="alerts">
                            {d.alerts.expiring.map((x) => (
                              <li key={x.batch_no} className={x.expiry_date <= critical ? "bad" : "warn"}>
                                <b>{x.product}</b> · {x.batch_no} · {t("expiry")} {date(x.expiry_date)} · <span className="num">{n(x.on_hand)}</span> {t("units")}
                              </li>
                            ))}
                          </ul>
                        )}
                      </Card>
                      <Card title={t("reorderAlerts")}>
                        {d.alerts.lowStock.length === 0 ? <div className="state">{t("noData")}</div> : (
                          <ul className="alerts">
                            {d.alerts.lowStock.map((x) => (
                              <li key={x.product} className="warn">
                                <b>{x.product}</b> · {t("onHand")} <span className="num">{n(x.on_hand ?? 0)}</span> / {t("reorderLevel")} <span className="num">{n(x.reorder_level)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Card>
                    </div>
                  ),
                }} />}
              </Async>
            </>
          );
        }}
      </Async>
    </>
  );
}
