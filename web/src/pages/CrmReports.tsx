import { useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Badge, Card, Kpi, PageHead, Table } from "../components/ui";
import { date as fmtDate, n } from "../format";
import { useI18n, type Key } from "../i18n";
import { useApi } from "../session";
import { ClassTag } from "./Crm";
import { VisitOverview, type Overview } from "./VisitOverview";

/** CRM reports: visits, doctors and products, for the rep themself or a manager's team. */

const KINDS = ["overview", "daily", "frequency", "plan", "notSeen", "coverage", "products", "samples", "loyalty", "quality", "coaching"] as const;
type Kind = (typeof KINDS)[number];
/** The reports by the question they answer; each group opens on its first report. */
const GROUPS: { key: Key; kinds: Kind[] }[] = [
  { key: "rp_overview", kinds: ["overview"] },
  { key: "rp_g_doctors", kinds: ["frequency", "notSeen", "coverage", "loyalty"] },
  { key: "rp_g_work", kinds: ["plan", "daily", "quality", "coaching"] },
  { key: "rp_g_content", kinds: ["products", "samples"] },
];
type Head = { kind: string; month: string; today: string; people: { id: string; name: string }[] };
const thisMonth = () => new Date().toISOString().slice(0, 7);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((s, r) => s + (f(r) || 0), 0);

export function CrmReports() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const [sp, setSp] = useSearchParams();
  const kind = (KINDS as readonly string[]).includes(sp.get("r") ?? "") ? (sp.get("r") as Kind) : "overview";
  const month = sp.get("month") || thisMonth();
  const employeeId = sp.get("employeeId") || "";
  const [days, setDays] = useState(30);
  const set = (k: string, v: string) => { const x = new URLSearchParams(sp); if (v) x.set(k, v); else x.delete(k); setSp(x, { replace: true }); };
  const q = useApi<Head & Record<string, any>>(
    `/c/${companyId}/crm/reports/${kind}${qs({ month, employeeId: employeeId || undefined, days: kind === "notSeen" ? String(days) : undefined })}`,
  );
  const people = q.data?.people ?? [];
  const group = GROUPS.find((g) => g.kinds.includes(kind))!;

  return (
    <>
      <PageHead title={t("crmReports")}>
        {kind === "notSeen"
          ? <label>{t("rp_noVisitFor")} <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Math.max(1, Number(e.target.value) || 30))} style={{ width: 70 }} /> {t("days")}</label>
          : <label>{t("month")} <input type="month" value={month} onChange={(e) => set("month", e.target.value)} /></label>}
        {people.length > 1 && (
          <label>{t("rep")}{" "}
            <select value={employeeId} onChange={(e) => set("employeeId", e.target.value)}>
              <option value="">{t("rp_allReps")}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
      </PageHead>
      <div className="tabs">
        {GROUPS.map((g) => <button key={g.key} className={group === g ? "active" : ""} onClick={() => set("r", g.kinds[0])}>{t(g.key)}</button>)}
      </div>
      {group.kinds.length > 1 && (
        <div className="periods rp-sub">
          {group.kinds.map((k) => <button key={k} className={`chip ${kind === k ? "on" : ""}`} onClick={() => set("r", k)}>{t(`rp_${k}` as Key)}</button>)}
        </div>
      )}
      <p className="muted small rp-hint">{t(`rp_${kind}_hint` as Key)}</p>
      <Async q={q}>
        {(d) => d.kind !== kind ? <p className="state">…</p>
          : kind === "overview" ? <VisitOverview key={`${d.month}${employeeId}`} d={d as unknown as Overview} onRep={(id) => { set("employeeId", id); window.scrollTo({ top: 0 }); }} />
          : <Report kind={kind} d={d} />}
      </Async>
    </>
  );
}

function Report({ kind, d }: { kind: Kind; d: Head & Record<string, any> }) {
  const { t } = useI18n();
  const LOY: Record<string, Key> = { writer: "loyWriter", trial: "loyTrial", non: "loyNon" };

  if (kind === "daily") {
    type R = { id: string; date: string; doctors: number; pharmacies: number; total: number; distinctDoctors: number; unplanned: number; reps: number };
    const rows = d.rows as R[];
    const multi = rows.some((r) => r.reps > 1);
    return (
      <>
        <div className="kpis compact">
          <Kpi label={t("rp_doctorVisits")} value={n(sum(rows, (r) => r.doctors))} />
          <Kpi label={t("rp_pharmacyVisits")} value={n(sum(rows, (r) => r.pharmacies))} />
          <Kpi label={t("rp_workDays")} value={n(rows.length)} />
          <Kpi label={t("rp_perDay")} value={rows.length ? (sum(rows, (r) => r.total) / rows.length).toFixed(1) : "—"} />
        </div>
        <Table<R> rows={rows} briefTotal="total"
          brief={(r) => ({ title: fmtDate(r.date), side: n(r.total), sub: `${t("rp_doctorVisits")}: ${n(r.doctors)} · ${t("rp_pharmacyVisits")}: ${n(r.pharmacies)}`, badge: r.unplanned ? <span className="muted small">{t("unplanned")}: {n(r.unplanned)}</span> : undefined })}
          cols={[
          { key: "date", label: t("date"), className: "strong", render: (r) => fmtDate(r.date), total: () => t("total") },
          { key: "doctors", label: t("rp_doctorVisits"), num: true, total: (x) => n(sum(x, (r) => r.doctors)) },
          { key: "pharmacies", label: t("rp_pharmacyVisits"), num: true, total: (x) => n(sum(x, (r) => r.pharmacies)) },
          { key: "total", label: t("total"), num: true, render: (r) => <strong>{n(r.total)}</strong>, total: (x) => n(sum(x, (r) => r.total)) },
          { key: "unplanned", label: t("unplanned"), num: true, total: (x) => n(sum(x, (r) => r.unplanned)) },
          ...(multi ? [{ key: "reps", label: t("rp_reps"), num: true }] : []),
        ]} />
      </>
    );
  }

  if (kind === "frequency") return <Frequency rows={d.rows} />;
  return <Rest kind={kind} d={d} />;
}

type FR = { id: string; name: string; specialty: string; potential: string; loyalty: string; brick: string; visits: number; required: number; gap: number; state: string; lastVisit: string | null };
function Frequency({ rows }: { rows: FR[] }) {
  const { t } = useI18n();
  type R = FR;
  {
    const [only, setOnly] = useState<"" | "under" | "ok" | "over">("");
    const shown = only ? rows.filter((r) => r.state === only) : rows;
    const tone: Record<string, string> = { under: "rejected", ok: "approved", over: "pending" };
    return (
      <>
        <div className="kpis compact">
          {(["under", "ok", "over"] as const).map((s) => (
            <a key={s} href="#" onClick={(e) => { e.preventDefault(); setOnly(only === s ? "" : s); }} style={{ textDecoration: "none", color: "inherit" }}>
              <Kpi label={t(`rp_${s}` as Key)} value={n(rows.filter((r) => r.state === s).length)} tone={s === "under" ? "bad" : s === "ok" ? "good" : "warn"} sub={only === s ? "✓" : undefined} />
            </a>
          ))}
          <Kpi label={t("rp_callRate")} value={pct(sum(rows, (r) => Math.min(r.visits, r.required)), sum(rows, (r) => r.required))} />
        </div>
        <Table<R> key={only} rows={shown} initialSort={{ key: "gap", dir: 1 }}
          brief={(r) => ({ title: r.name, side: `${n(r.visits)} / ${n(r.required)}`, sub: `${r.specialty} · ${r.brick}`, badge: <ClassTag p={r.potential} l={r.loyalty} /> })}
          cols={[
          { key: "name", label: t("doctor"), className: "strong" },
          { key: "specialty", label: t("specialty") },
          { key: "cls", label: t("rp_class"), value: (r) => r.potential + r.loyalty, render: (r) => <ClassTag p={r.potential} l={r.loyalty} /> },
          { key: "brick", label: t("brick") },
          { key: "required", label: t("rp_required"), num: true },
          { key: "visits", label: t("rp_visits"), num: true },
          { key: "gap", label: t("rp_gap"), num: true, render: (r) => <Badge value={tone[r.state]} label={r.gap > 0 ? `+${r.gap}` : String(r.gap)} /> },
          { key: "lastVisit", label: t("lastVisit"), render: (r) => (r.lastVisit ? fmtDate(r.lastVisit) : "—") },
        ]} />
      </>
    );
  }

}

function Rest({ kind, d }: { kind: Kind; d: Head & Record<string, any> }) {
  const { t } = useI18n();
  const LOY: Record<string, Key> = { writer: "loyWriter", trial: "loyTrial", non: "loyNon" };

  if (kind === "plan") {
    type R = { id: string; name: string; manager: string | null; planWeeks: number; approvedWeeks: number; planned: number; onDay: number; otherDay: number; missed: number; upcoming: number; unplanned: number; achieved: number | null };
    const rows = d.rows as R[];
    return (
      <Table<R> rows={rows} briefTotal="achieved"
        brief={(r) => ({ title: r.name, side: r.achieved == null ? "—" : `${r.achieved}%`, sub: r.planned ? `${t("rp_planned")}: ${n(r.planned)} · ${t("ov_made")}: ${n(r.onDay + r.otherDay)}` : t("noPlanYet"), badge: r.missed ? <span className="bad-text small">{t("rp_missed")}: {n(r.missed)}</span> : undefined })}
        cols={[
        { key: "name", label: t("rep"), className: "strong", total: () => t("total") },
        { key: "planWeeks", label: t("planWeeksApproved"), value: (r) => r.approvedWeeks, render: (r) => (r.planWeeks ? `${n(r.approvedWeeks)} / ${n(r.planWeeks)}` : <span className="muted">{t("noPlanYet")}</span>) },
        { key: "planned", label: t("rp_planned"), num: true, total: (x) => n(sum(x, (r) => r.planned)) },
        { key: "onDay", label: t("rp_onDay"), num: true, total: (x) => n(sum(x, (r) => r.onDay)) },
        { key: "otherDay", label: t("rp_otherDay"), num: true, total: (x) => n(sum(x, (r) => r.otherDay)) },
        { key: "missed", label: t("rp_missed"), num: true, render: (r) => (r.missed ? <span className="bad-text">{n(r.missed)}</span> : "0"), total: (x) => n(sum(x, (r) => r.missed)) },
        { key: "upcoming", label: t("rp_upcoming"), num: true, total: (x) => n(sum(x, (r) => r.upcoming)) },
        { key: "unplanned", label: t("unplanned"), num: true, total: (x) => n(sum(x, (r) => r.unplanned)) },
        { key: "achieved", label: t("rp_achieved"), num: true, render: (r) => (r.achieved == null ? "—" : <strong>{r.achieved}%</strong>),
          total: (x) => pct(sum(x, (r) => r.onDay + r.otherDay), sum(x, (r) => r.planned)) },
      ]} />
    );
  }

  if (kind === "notSeen") {
    type R = { id: string; name: string; specialty: string; potential: string; loyalty: string; brick: string; lastVisit: string | null; daysSince: number | null };
    const rows = d.rows as R[];
    return (
      <>
        <div className="kpis compact">
          <Kpi label={t("rp_notSeenCount")} value={n(rows.length)} tone={rows.length ? "warn" : "good"} />
          <Kpi label={t("rp_neverVisited")} value={n(rows.filter((r) => !r.lastVisit).length)} tone="bad" />
          <Kpi label={t("rp_classA")} value={n(rows.filter((r) => r.potential === "A").length)} />
        </div>
        <Table<R> rows={rows}
          brief={(r) => ({ title: r.name, side: <ClassTag p={r.potential} l={r.loyalty} />, sub: `${r.specialty} · ${r.brick}`, badge: r.daysSince == null ? <span className="bad-text small">{t("rp_neverVisited")}</span> : <span className="muted small">{n(r.daysSince)} {t("days")}</span> })}
          cols={[
          { key: "name", label: t("doctor"), className: "strong" },
          { key: "specialty", label: t("specialty") },
          { key: "cls", label: t("rp_class"), value: (r) => r.potential + r.loyalty, render: (r) => <ClassTag p={r.potential} l={r.loyalty} /> },
          { key: "brick", label: t("brick") },
          { key: "lastVisit", label: t("lastVisit"), render: (r) => (r.lastVisit ? fmtDate(r.lastVisit) : <span className="bad-text">{t("rp_never")}</span>) },
          { key: "daysSince", label: t("rp_daysSince"), num: true, value: (r) => r.daysSince ?? 99999, render: (r) => (r.daysSince == null ? "—" : n(r.daysSince)) },
        ]} />
      </>
    );
  }

  if (kind === "coverage") {
    type G = { id: string; label: string; doctors: number; visited: number; onTarget: number; required: number; visits: number; target?: boolean };
    const cols = (first: Key, label: (g: G) => ReactNode) => [
      { key: "label", label: t(first), className: "strong", render: label, total: () => t("total") },
      { key: "doctors", label: t("doctors"), num: true, total: (x: G[]) => n(sum(x, (r) => r.doctors)) },
      { key: "visited", label: t("rp_visitedDoctors"), num: true, total: (x: G[]) => n(sum(x, (r) => r.visited)) },
      { key: "cov", label: t("rp_coverage"), num: true, value: (r: G) => (r.doctors ? r.visited / r.doctors : 0), render: (r: G) => <strong>{pct(r.visited, r.doctors)}</strong>, total: (x: G[]) => pct(sum(x, (r) => r.visited), sum(x, (r) => r.doctors)) },
      { key: "onTarget", label: t("rp_onTarget"), num: true, value: (r: G) => (r.doctors ? r.onTarget / r.doctors : 0), render: (r: G) => `${n(r.onTarget)} (${pct(r.onTarget, r.doctors)})`, total: (x: G[]) => pct(sum(x, (r) => r.onTarget), sum(x, (r) => r.doctors)) },
      { key: "freq", label: t("rp_callRate"), num: true, value: (r: G) => (r.required ? r.visits / r.required : 0), render: (r: G) => pct(r.visits, r.required), total: (x: G[]) => pct(sum(x, (r) => r.visits), sum(x, (r) => r.required)) },
    ];
    const byClass = (g: G) => { const [p, l] = g.id.split(":"); return <ClassTag p={p} l={l} />; };
    const bySpec = (g: G) => <>{g.label}{g.target ? <span className="muted small"> ★</span> : null}</>;
    const brief = (label: (g: G) => ReactNode) => (g: G) => ({ title: label(g), side: pct(g.visited, g.doctors), sub: `${t("rp_visitedDoctors")}: ${n(g.visited)} / ${n(g.doctors)}`, badge: <span className="muted small">{t("rp_callRate")}: {pct(g.visits, g.required)}</span> });
    return (
      <div className="grid-2">
        <Card title={t("rp_byClass")}>
          <Table<G> rows={d.byClass} briefTotal="cov" brief={brief(byClass)} cols={cols("rp_class", byClass)} />
        </Card>
        <Card title={t("rp_bySpecialty")}>
          <Table<G> rows={d.bySpecialty} briefTotal="cov" briefFirst={8} brief={brief(bySpec)} cols={cols("specialty", bySpec)} />
        </Card>
      </div>
    );
  }

  if (kind === "products") {
    type R = { id: string; product: string; main: number; other: number; total: number; doctors: number; pharmacies: number; specialties: { name: string; n: number }[] };
    const rows = d.rows as R[];
    const all = sum(rows, (r) => r.total);
    return (
      <Table<R> rows={rows} briefTotal="total"
        brief={(r) => ({ title: r.product, side: n(r.total), sub: `${t("rp_main")}: ${n(r.main)} · ${t("rp_secondary")}: ${n(r.other)}`, badge: <span className="muted small">{pct(r.total, all)}</span> })}
        cols={[
        { key: "product", label: t("product"), className: "strong", total: () => t("total") },
        { key: "main", label: t("rp_main"), num: true, total: (x) => n(sum(x, (r) => r.main)) },
        { key: "other", label: t("rp_secondary"), num: true, total: (x) => n(sum(x, (r) => r.other)) },
        { key: "total", label: t("total"), num: true, render: (r) => <strong>{n(r.total)}</strong>, total: (x) => n(sum(x, (r) => r.total)) },
        { key: "share", label: t("rp_share"), num: true, value: (r) => r.total, render: (r) => pct(r.total, all) },
        { key: "doctors", label: t("rp_doctorsReached"), num: true },
        { key: "pharmacies", label: t("rp_pharmacyVisits"), num: true },
        { key: "specialties", label: t("rp_topSpecialties"), render: (r) => r.specialties.map((s) => `${s.name} (${s.n})`).join(" · ") || "—" },
      ]} />
    );
  }

  if (kind === "samples") {
    type R = { id: string; product: string; employee: string; qty: number; visits: number; doctors: number };
    type D = { id: string; doctor: string; specialty: string; product: string; qty: number };
    return (
      <div className="grid-2">
        <Card title={t("rp_samplesByRep")}>
          <Table<R> rows={d.rows} briefTotal="qty" briefFirst={8}
            brief={(r) => ({ title: r.product, side: n(r.qty), sub: r.employee, badge: <span className="muted small">{n(r.doctors)} {t("ov_doctor")}</span> })}
            cols={[
            { key: "product", label: t("product"), className: "strong", total: () => t("total") },
            { key: "employee", label: t("rep") },
            { key: "qty", label: t("qty"), num: true, total: (x) => n(sum(x, (r) => r.qty)) },
            { key: "visits", label: t("rp_visits"), num: true },
            { key: "doctors", label: t("doctors"), num: true },
          ]} />
        </Card>
        <Card title={t("rp_samplesByDoctor")}>
          <Table<D> rows={d.byDoctor} briefFirst={8}
            brief={(r) => ({ title: r.doctor, side: n(r.qty), sub: `${r.product} · ${r.specialty}` })}
            cols={[
            { key: "doctor", label: t("doctor"), className: "strong" },
            { key: "specialty", label: t("specialty") },
            { key: "product", label: t("product") },
            { key: "qty", label: t("qty"), num: true },
          ]} />
        </Card>
      </div>
    );
  }

  if (kind === "loyalty") {
    type R = { id: string; date: string; name: string; specialty: string; brick: string; fromP: string; fromL: string; potential: string; loyalty: string; changedBy: string | null; direction: string };
    const rows = d.rows as R[];
    return (
      <>
        <div className="kpis compact">
          <Kpi label={t("rp_up")} value={n(rows.filter((r) => r.direction === "up").length)} tone="good" />
          <Kpi label={t("rp_down")} value={n(rows.filter((r) => r.direction === "down").length)} tone="bad" />
          <Kpi label={t("rp_newWriters")} value={n(rows.filter((r) => r.loyalty === "writer" && r.fromL !== "writer").length)} tone="good" />
        </div>
        <Table<R> rows={rows}
          brief={(r) => ({ title: r.name, side: <><ClassTag p={r.fromP} l={r.fromL} /> › <ClassTag p={r.potential} l={r.loyalty} /></>, sub: `${fmtDate(r.date)} · ${r.specialty}`, badge: r.direction === "up" ? <span className="in-text small">{t("rp_up")}</span> : r.direction === "down" ? <span className="bad-text small">{t("rp_down")}</span> : undefined })}
          cols={[
          { key: "date", label: t("date"), render: (r) => fmtDate(r.date) },
          { key: "name", label: t("doctor"), className: "strong" },
          { key: "specialty", label: t("specialty") },
          { key: "brick", label: t("brick") },
          { key: "from", label: t("rp_from"), render: (r) => <ClassTag p={r.fromP} l={r.fromL} /> },
          { key: "to", label: t("rp_to"), render: (r) => <ClassTag p={r.potential} l={r.loyalty} /> },
          { key: "direction", label: t("rp_direction"), render: (r) => <Badge value={r.direction === "up" ? "approved" : r.direction === "down" ? "rejected" : ""} label={t(r.direction === "up" ? "rp_up" : r.direction === "down" ? "rp_down" : "rp_same")} /> },
          { key: "changedBy", label: t("rp_changedBy"), render: (r) => r.changedBy ?? "—" },
        ]} />
        <p className="muted small">{t(LOY.writer)} › {t(LOY.trial)} › {t(LOY.non)}</p>
      </>
    );
  }

  if (kind === "coaching") {
    type R = { date: string; managerId: string; manager: string; rep: string; visits: number; confirmed: number; pending: number; rating: number | null };
    const rows = d.rows as R[];
    const days = new Set(rows.map((r) => r.managerId + r.date)).size;
    const rated = rows.filter((r) => r.rating != null);
    const avg = rated.length ? sum(rated, (r) => r.rating! * r.confirmed) / Math.max(1, sum(rated, (r) => r.confirmed)) : null;
    return (
      <>
        <div className="kpis compact">
          <Kpi label={t("rp_coachDays")} value={n(days)} />
          <Kpi label={t("doubleVisits")} value={n(sum(rows, (r) => r.confirmed))} />
          <Kpi label={t("rp_waiting")} value={n(sum(rows, (r) => r.pending))} />
          <Kpi label={t("coachRating")} value={avg == null ? "—" : `${avg.toFixed(1)} ★`} />
        </div>
        <Table<R> rows={rows} briefTotal="confirmed"
          brief={(r) => ({ title: r.rep, side: n(r.confirmed), sub: `${fmtDate(r.date)} · ${r.manager}`, badge: r.pending ? <span className="warn-text small">{t("rp_waiting")}: {n(r.pending)}</span> : r.rating == null ? undefined : <span className="small">{r.rating} ★</span> })}
          cols={[
          { key: "date", label: t("date"), className: "strong", render: (r) => fmtDate(r.date), total: () => t("total") },
          { key: "manager", label: t("manager") },
          { key: "rep", label: t("rep") },
          { key: "confirmed", label: t("doubleVisits"), num: true, total: (x) => n(sum(x, (r) => r.confirmed)) },
          { key: "pending", label: t("rp_waiting"), num: true, render: (r) => (r.pending ? <span className="warn-text">{n(r.pending)}</span> : "0"), total: (x) => n(sum(x, (r) => r.pending)) },
          { key: "rating", label: t("coachRating"), num: true, render: (r) => (r.rating == null ? "—" : `${r.rating} ★`) },
        ]} />
      </>
    );
  }

  // quality
  type R = { id: string; name: string; manager: string | null; visits: number; located: number; far: number; noLocation: number; late: number; noted: number; doubles: number; rating: number | null };
  const rows = d.rows as R[];
  return (
    <Table<R> rows={rows} briefTotal="visits"
      brief={(r) => ({ title: r.name, side: n(r.visits), sub: `${t("rp_located")}: ${pct(r.located, r.visits)} · ${t("rp_noted")}: ${pct(r.noted, r.visits)}`, badge: r.far ? <span className="bad-text small">{t("locFar")}: {n(r.far)}</span> : undefined })}
      cols={[
      { key: "name", label: t("rep"), className: "strong", total: () => t("total") },
      { key: "manager", label: t("manager"), render: (r) => r.manager ?? "—" },
      { key: "visits", label: t("rp_visits"), num: true, total: (x) => n(sum(x, (r) => r.visits)) },
      { key: "located", label: t("rp_located"), num: true, value: (r) => (r.visits ? r.located / r.visits : 0), render: (r) => pct(r.located, r.visits), total: (x) => pct(sum(x, (r) => r.located), sum(x, (r) => r.visits)) },
      { key: "far", label: t("locFar"), num: true, render: (r) => (r.far ? <span className="bad-text">{n(r.far)}</span> : "0"), total: (x) => n(sum(x, (r) => r.far)) },
      { key: "noLocation", label: t("locNone"), num: true, total: (x) => n(sum(x, (r) => r.noLocation)) },
      { key: "late", label: t("rp_late"), num: true, total: (x) => n(sum(x, (r) => r.late)) },
      { key: "noted", label: t("rp_noted"), num: true, value: (r) => r.noted, render: (r) => `${n(r.noted)} (${pct(r.noted, r.visits)})`, total: (x) => n(sum(x, (r) => r.noted)) },
      { key: "doubles", label: t("doubleVisits"), num: true, total: (x) => n(sum(x, (r) => r.doubles)) },
      { key: "rating", label: t("coachRating"), num: true, render: (r) => (r.rating == null ? "—" : `${r.rating} ★`) },
    ]} />
  );
}
