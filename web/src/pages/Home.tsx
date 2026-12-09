import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Card, Kpi } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { roleKey, useI18n } from "../i18n";
import { useCompany, visibleApps } from "../Layout";
import { useApi, useSession } from "../session";

type Dash = {
  kpis: { sales: number; collected: number; collectionRate: number | null; ar: number; over90: number; activeCustomers: number };
  alerts: { expiring: unknown[]; lowStock: unknown[] };
};
type Approval = { id: string; kind: string; summary: string; amount: number | null; createdAt: string; requester: string | null };

/** Landing page after login: the apps, this month's numbers in the member's reach, and what waits for them. */
export function Home() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const { me } = useSession();
  const company = useCompany();
  const base = `/c/${companyId}`;
  const from = today().slice(0, 8) + "01";
  const dash = useApi<Dash>(`${base}/dashboard${qs({ from, to: today() })}`);
  const inbox = useApi<Approval[]>(`${base}/approvals?box=inbox`);
  const scope = useApi<{ limited: boolean; areas: number | null; dottedTeam?: number }>(`${base}/my-scope`);
  const hour = new Date().getHours();
  const isRep = company.role === "rep";
  // A rep with goods sent to them that they have not accepted yet.
  const myStock = useApi<{ pending: unknown[] }>(isRep ? `${base}/my-stock` : null);
  const waiting = myStock.data?.pending.length ?? 0;

  return (
    <div className="home">
      <div className="home-head">
        <div>
          <h1>{t(hour < 12 ? "goodMorning" : "goodEvening")}، {me?.user.fullName}</h1>
          <div className="muted">
            {t(roleKey(company.role))}
            {scope.data?.limited && <> · {t("yourReach")}: {n(scope.data.areas ?? 0)} {t("areasCount")}</>}
          </div>
        </div>
      </div>

      {waiting > 0 && (
        <Link to="../my-stock" className="notice warn">{t("goodsWaiting")} ({n(waiting)}) ←</Link>
      )}

      <div className="app-tiles big">
        {visibleApps(company.role, !!scope.data?.limited, (scope.data?.dottedTeam ?? 0) > 0).map(({ app: a, first }) => (
          <Link key={a.id} to={`../${first}`} className="app-tile">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={a.icon} /></svg>
            <div className="app-name">{t(a.key)}</div>
            <div className="app-sub">{t(a.sub)}</div>
          </Link>
        ))}
      </div>

      <div className="home-grid">
        <Card title={t("thisMonth")}>
          <Async q={dash}>
            {(d) => (
              <div className="kpis">
                <Kpi label={t("sales")} value={egp(d.kpis.sales, false)} sub={t("egp")} />
                <Kpi label={t("collected")} value={egp(d.kpis.collected, false)} sub={d.kpis.collectionRate != null ? `${Math.round(d.kpis.collectionRate * 100)}%` : t("egp")} />
                <Kpi label={t("arTotal")} value={egp(d.kpis.ar, false)} sub={t("egp")} />
                <Kpi label={t("over90")} value={egp(d.kpis.over90, false)} tone={d.kpis.over90 ? "bad" : undefined} sub={t("egp")} />
                <Kpi label={t("activeCustomers")} value={n(d.kpis.activeCustomers)} />
                {company.role !== "rep" && <Kpi label={t("reorderAlerts")} value={n(d.alerts.lowStock.length)} tone={d.alerts.lowStock.length ? "warn" : undefined} />}
              </div>
            )}
          </Async>
        </Card>

        <Card title={t("waitingForYou")} extra={<Link to="../approvals" className="small">{t("approvalsPage")}</Link>}>
          <Async q={inbox}>
            {(rows) => {
              const pending = rows.filter((r) => (r as Approval & { status?: string }).status === "pending" || !("status" in r));
              return pending.length ? (
                <ul className="inbox">
                  {pending.slice(0, 6).map((r) => (
                    <li key={r.id}>
                      <div className="strong">{r.summary}</div>
                      <div className="muted small">{[r.requester, r.amount != null ? egp(r.amount) : null, fmtDate(r.createdAt.slice(0, 10))].filter(Boolean).join(" · ")}</div>
                    </li>
                  ))}
                </ul>
              ) : <p className="muted">{t("nothingWaiting")}</p>;
            }}
          </Async>
        </Card>
      </div>
    </div>
  );
}
