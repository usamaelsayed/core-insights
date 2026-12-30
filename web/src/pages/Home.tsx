import { Drafts } from "../components/drafts";
import { SyncBar, useSynced } from "../components/sync";
import type { CSSProperties } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Card, Kpi } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { roleKey, useI18n } from "../i18n";
import { APPS, useCompany, visibleApps } from "../Layout";
import { MyCoverage } from "./VisitOverview";
import { useApi, useSession } from "../session";

type Dash = {
  kpis: { sales: number; collected: number; collectionRate: number | null; ar: number; over90: number; activeCustomers: number };
  alerts: { expiring: unknown[]; lowStock: unknown[] };
};
type Summary = {
  month: string;
  mine: null | {
    today: { id: string; name: string; specialty: string | null; potential: string | null; done: number }[];
    planStatus: string | null; send?: { week: string; end: string } | null; planned: number; visits: number; fromPlan: number; visitsToday: number; doctorsSeen: number; doctors: number;
  };
  team: null | { reps: number; planned: number; visits: number; doctorsSeen: number; doctors: number };
  pendingDoctors: number;
  pendingDoubles?: number;
};
type MyTarget = {
  more?: { name: string; extra: number; discountBp: number; realDiscountBp: number }[];
  employeeId?: string; quarter?: string; month?: string;
  target: null | { quarter: number; month: number };
  quarterResult?: { sales: number; collected: number; collectionRate: number | null };
  monthResult?: { sales: number; collected: number; collectionRate: number | null };
};
type HrSummary = { pendingRequests: number; payroll: { month: string; status: string } | null };
type Approval = { id: string; kind: string; summary: string; amount: number | null; createdAt: string; requester: string | null };

/** Landing page after login: the apps, this month's numbers in the member's reach, and what waits for them. */
export function Home() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const { me } = useSession();
  const company = useCompany();
  const base = `/c/${companyId}`;
  const from = today().slice(0, 8) + "01";
  const dash = useApi<Dash>(`${base}/dashboard${qs({ from, to: today(), mine: company.role === "rep" ? "1" : undefined })}`, true);
  const inbox = useApi<Approval[]>(`${base}/approvals?box=inbox`, true);
  const scope = useApi<{ limited: boolean; areas: number | null; dottedTeam?: number; linked?: boolean }>(`${base}/my-scope`, true);
  const summary = useApi<Summary>(`${base}/crm/summary`, true);
  const hrAdmin = ["owner", "accountant"].includes(company.role);
  const hr = useApi<HrSummary>(hrAdmin ? `${base}/nas/summary` : null);
  const mine = summary.data?.mine;
  const myTarget = useApi<MyTarget>(mine ? `${base}/targets/mine` : null, true);
  useSynced(summary.reload);
  // Tiles sit in one even row (2 × 2 on a phone when there are four).
  const apps = visibleApps(company.role, !!scope.data?.limited, (scope.data?.dottedTeam ?? 0) > 0, scope.data?.linked !== false);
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

      <SyncBar always={isRep} />
      <Drafts />

      {mine && <Workday m={mine} />}
      {isRep && mine && <MyCoverage month={today().slice(0, 7)} />}
      {mine && myTarget.data?.monthResult && <TargetCard d={myTarget.data} />}

      {!isRep && <Snapshot s={summary.data} hr={hrAdmin ? hr.data : undefined} dash={dash.data} />}
      {isRep && summary.data?.team && <Snapshot s={summary.data} dash={undefined} />}

      <div className="app-tiles big" style={{ "--cols": apps.length, "--pcols": apps.length === 4 ? 2 : apps.length } as CSSProperties}>
        {apps.map(({ app: a, first }) => (
          <Link key={a.id} to={`../${first}`} className="app-tile">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={a.icon} /></svg>
            <div className="app-name">{t(a.key)}</div>
            <div className="app-sub">{t(a.sub)}</div>
          </Link>
        ))}
      </div>

      <div className="home-grid">
        <Card title={isRep ? t("myNumbers") : t("thisMonth")}>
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

const ratio = (a: number, b: number) => (b > 0 ? Math.min(1, a / b) : 0);

function Bar({ label, value, of, unit }: { label: string; value: number; of: number; unit?: string }) {
  const r = ratio(value, of);
  return (
    <div className="prog">
      <div className="prog-head"><span>{label}</span><b>{n(value)} / {n(of)}{unit ? ` ${unit}` : ""} · {of > 0 ? Math.min(100, Math.round((100 * value) / of)) : 0}%</b></div>
      <div className="prog-track"><div className="prog-fill" style={{ width: `${r * 100}%` }} /></div>
    </div>
  );
}

const shortDay = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;

/** A field person's day: today's plan, the big "log a visit" button, and how the month is going. */
function Workday({ m }: { m: NonNullable<Summary["mine"]> }) {
  const { t } = useI18n();
  const left = m.today.filter((x) => !x.done).length;
  return (
    <div className="workday">
      {m.send && (
        <Link to={`../crm-plan?week=${m.send.week}`} className="notice plan-due">
          {t("planDue")} <b dir="ltr">{shortDay(m.send.week)}</b> {t("planDueTo")} <b dir="ltr">{shortDay(m.send.end)}</b>
        </Link>
      )}
      <Card title={t("todayPlan")} extra={<Link to="../crm-plan" className="small">{t("crmPlan")}</Link>}>
        <Link to="../crm-today" className="big-action">
          <svg viewBox="0 0 24 24" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
          {t("logVisitBig")}
        </Link>
        {m.today.length ? (
          <>
            <div className="muted small">{n(m.today.length - left)} / {n(m.today.length)} {t("doneToday")}</div>
            <ul className="today-list">
              {m.today.map((x) => (
                <li key={x.id} className={x.done ? "done" : ""}>
                  <span className="tick" aria-hidden>{x.done ? "✓" : ""}</span>
                  <span className="strong">{x.name}</span>
                  <span className="muted small">{[x.specialty, x.potential].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="muted">{m.planStatus ? t("noPlanToday") : t("noPlanWeek")}{m.visitsToday ? ` · ${n(m.visitsToday)} ${t("doneToday")}` : ""}</p>
        )}
      </Card>
      <Card title={t("monthProgress")} extra={m.planStatus ? <span className="muted small">{t("crmPlan")}: {t(m.planStatus as "draft")}</span> : undefined}>
        <Bar label={t("visitsVsPlan")} value={m.visits} of={m.planned} />
        <Bar label={t("rp_coverage")} value={m.doctorsSeen} of={m.doctors} unit={t("doctors")} />
      </Card>
    </div>
  );
}

/** One line per app with the numbers that matter today. */
function Snapshot({ s, hr, dash }: { s?: Summary; hr?: HrSummary; dash?: Dash }) {
  const { t } = useI18n();
  const icon = (id: string) => APPS.find((a) => a.id === id)!.icon;
  const rows: { to: string; app: string; name: string; chips: { text: string; tone?: string }[] }[] = [];
  if (s?.team) {
    const tm = s.team;
    rows.push({ to: "../crm-team", app: "crm", name: t("appCrm"), chips: [
      { text: `${n(tm.visits)} ${t("visitsWord")} / ${n(tm.planned)} ${t("planned")} (${Math.round(ratio(tm.visits, tm.planned) * 100)}%)` },
      { text: `${t("rp_coverage")} ${Math.round(ratio(tm.doctorsSeen, tm.doctors) * 100)}%` },
      { text: `${n(s.pendingDoctors)} ${t("pendingDoctors")}`, tone: s.pendingDoctors ? "warn" : undefined },
      ...(s.pendingDoubles ? [{ text: `${n(s.pendingDoubles)} ${t("pendingDoubles")}`, tone: "warn" }] : []),
    ] });
  }
  if (hr) {
    rows.push({ to: "../hr-desk", app: "hr", name: t("appNas"), chips: [
      { text: `${n(hr.pendingRequests)} ${t("pendingRequests")}`, tone: hr.pendingRequests ? "warn" : undefined },
      { text: hr.payroll ? `${t("payroll")} ${hr.payroll.month}: ${t(hr.payroll.status as "draft")}` : t("noPayrollYet") },
    ] });
  }
  if (dash) {
    rows.push({ to: "../dashboard", app: "erp", name: t("appErp"), chips: [
      { text: `${t("sales")} ${egp(dash.kpis.sales, false)}` },
      { text: `${t("collected")} ${egp(dash.kpis.collected, false)}${dash.kpis.collectionRate != null ? ` (${Math.round(dash.kpis.collectionRate * 100)}%)` : ""}` },
      ...(dash.kpis.over90 ? [{ text: `${t("over90")} ${egp(dash.kpis.over90, false)}`, tone: "bad" }] : []),
    ] });
  }
  if (!rows.length) return null;
  return (
    <Card title={t("snapshot")} className="snapshot">
      {rows.map((r) => (
        <Link key={r.app} to={r.to} className="snap-row">
          <svg viewBox="0 0 24 24" aria-hidden><path d={icon(r.app)} /></svg>
          <span className="snap-name">{r.name}</span>
          <span className="snap-chips">{r.chips.map((c, i) => <span key={i} className={`chip ${c.tone ?? ""}`}>{c.text}</span>)}</span>
        </Link>
      ))}
    </Card>
  );
}

/** The rep's sales against the approved target, this month and this quarter, with the collection rate. */
function TargetCard({ d }: { d: MyTarget }) {
  const { t } = useI18n();
  const rate = (r: number | null | undefined) => (r == null ? "—" : `${Math.round(r * 100)}%`);
  const m = d.monthResult!, q = d.quarterResult!;
  return (
    <Card title={t("salesVsTarget")} extra={d.employeeId ? <Link to={`../targets/${d.employeeId}/${d.quarter}`} className="small">{t("targets")} {d.quarter}</Link> : undefined}>
      {d.target ? (
        <>
          <Bar label={`${t("thisMonth")} (${t("egp")})`} value={Math.round(m.sales / 100)} of={Math.round(d.target.month / 100)} />
          <Bar label={`${t("quarterToDate")} (${t("egp")})`} value={Math.round(q.sales / 100)} of={Math.round(d.target.quarter / 100)} />
        </>
      ) : <p className="muted">{t("noTarget")}</p>}
      {!!d.more?.length && (
        <div className="notice warn">
          <div>{t("needMore")}</div>
          {d.more.map((x) => <div key={x.name}><b><bdi>{x.name}</bdi></b>: <bdi dir="ltr">+{n(x.extra)}</bdi> {t("units")} <span className="small">({t("discountReal")} {Math.round(x.realDiscountBp / 10) / 10}% · {t("discountPlanned")} {Math.round(x.discountBp / 10) / 10}%)</span></div>)}
        </div>
      )}
      <div className="kpis">
        <Kpi label={`${t("collectionRate")} · ${t("thisMonth")}`} value={rate(m.collectionRate)} sub={`${egp(m.collected, false)} ${t("egp")}`} />
        <Kpi label={`${t("collectionRate")} · ${t("quarterToDate")}`} value={rate(q.collectionRate)} sub={`${egp(q.collected, false)} ${t("egp")}`} />
      </div>
    </Card>
  );
}
