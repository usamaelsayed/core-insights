import { useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { PieChart } from "../components/charts";
import { Async, Card, Kpi, Table, usePhone } from "../components/ui";
import { date as fmtDate, n } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import { ClassTag, OUTCOMES } from "./Crm";

/** The month's coverage in charts: who was seen, how often, what is left, and where to go next. */

type OverDoc = { id: string; name: string; specialty: string; potential: string; loyalty: string; area: string | null; required: number; visits: number; lastVisit: string | null };
type Group = { id: string; label: string; doctors: number; full: number; part: number; none: number; required: number; counted: number };
export type Overview = {
  month: string; today: string; people: { id: string; name: string }[];
  totals: { doctors: number; required: number; counted: number; extra: number; seen: number; notSeen: number; never: number; inPlan: number; outPlan: number; pharmacies: number };
  pace: { days: { date: string; counted: number | null }[]; elapsed: number; left: number; workers: number };
  byRep: Group[]; byArea: Group[]; bySpecialty: Group[];
  products: { label: string; value: number; doctors: number }[];
  sameClass: { potential: string; loyalty: string; share: number } | null;
  calls: { visits: number; noted: number; outcomes: Record<string, number> };
  docs: OverDoc[];
};

/** Not seen stands out in amber; more visits is a darker step of one teal. */
const NONE = "#d98a1c", STEPS = ["#6fb8b0", "#2f918a", "#0b4b49"], REST = "#dfe6e8";
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
const bucket = (v: number) => Math.min(v, 3);

function useTimes() {
  const { t } = useI18n();
  return (k: number) => t(k === 0 ? "ov_none" : k === 1 ? "ov_once" : k === 2 ? "ov_twice" : "ov_three");
}

function SeenPie({ d, onPick }: { d: Overview; onPick?: (k: number) => void }) {
  const { t } = useI18n();
  const times = useTimes();
  const ks = [0, 1, 2, 3].filter((k) => d.docs.some((x) => bucket(x.visits) === k));
  return (
    <PieChart ordered count unit={t("ov_doctor")} label={t("ov_seen")} onPick={onPick && ((i) => onPick(ks[i]))}
      rows={ks.map((k) => ({ label: times(k), value: d.docs.filter((x) => bucket(x.visits) === k).length, color: k ? STEPS[k - 1] : NONE }))} />
  );
}

function VisitsPie({ d }: { d: Overview }) {
  const { t } = useI18n();
  const x = d.totals;
  return (
    <>
      <PieChart ordered count unit={t("ov_required")} label={t("ov_visits")}
        rows={[{ label: t("ov_made"), value: x.counted, color: STEPS[2] }, { label: t("ov_left"), value: x.required - x.counted, color: REST }]} />
      <p className="muted small">
        {t("ov_visitsLine").replace("{a}", n(x.counted)).replace("{b}", n(x.required))}
        {x.extra > 0 ? ` ${t("ov_extra").replace("{x}", n(x.extra))}` : ""}
      </p>
    </>
  );
}

const LOYALTY = ["writer", "trial", "non"];
/** Doctors to see first: the strongest class, then the widest gap, then the longest wait. */
const urgent = (a: OverDoc, b: OverDoc) =>
  a.potential.localeCompare(b.potential) || LOYALTY.indexOf(a.loyalty) - LOYALTY.indexOf(b.loyalty) ||
  b.required - b.visits - (a.required - a.visits) || (a.lastVisit ?? "").localeCompare(b.lastVisit ?? "") || a.name.localeCompare(b.name);

/** Cumulative visits against the pace that reaches the requirement by month end. */
function PaceChart({ d }: { d: Overview }) {
  const { t, lang } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const { days } = d.pace;
  if (!days.length || !d.totals.required) return <div className="state">{t("noData")}</div>;
  const W = 640, H = 220, L = 40, B = 24, T = 14, E = 14;
  const rtl = lang === "ar";
  const top = d.totals.required;
  const at = (i: number) => { const x = L + ((W - L - E) * i) / Math.max(1, days.length - 1); return rtl ? W - x : x; };
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  const pace = (i: number) => (top * (i + 1)) / days.length;
  const real = days.flatMap((x, i) => (x.counted == null ? [] : [{ i, v: x.counted }]));
  const last = real[real.length - 1];
  const h = hover == null ? null : days[hover];
  const every = Math.ceil(days.length / 8);
  const slot = (W - L) / days.length;
  return (
    <div className="chart">
      <div className="legend">
        <span><i className="sw" style={{ background: STEPS[2] }} />{t("ov_made")}</span>
        <span><i className="sw" style={{ background: "#9aa7b0" }} />{t("ov_paceLine")}</span>
        {h && <span className="tip num">{fmtDate(h.date)}: {h.counted == null ? "—" : n(h.counted)} / {n(Math.round(pace(hover!)))}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("ov_pace")} onMouseLeave={() => setHover(null)}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={rtl ? E : L} x2={rtl ? W - L : W - E} y1={y(top * f)} y2={y(top * f)} className="grid" />
            <text x={rtl ? W - L + 6 : L - 6} y={y(top * f) + 4} textAnchor={rtl ? "start" : "end"} direction="ltr" className="axis">{n(Math.round(top * f))}</text>
          </g>
        ))}
        <polyline fill="none" stroke="#9aa7b0" strokeWidth={2} strokeDasharray="5 5" points={days.map((_, i) => `${at(i)},${y(pace(i))}`).join(" ")} />
        <polyline fill="none" stroke={STEPS[2]} strokeWidth={3} strokeLinejoin="round" points={real.map((x) => `${at(x.i)},${y(x.v)}`).join(" ")} />
        {last && <circle cx={at(last.i)} cy={y(last.v)} r={5} fill={STEPS[2]} stroke="#fff" strokeWidth={2} />}
        {hover != null && <line x1={at(hover)} x2={at(hover)} y1={T} y2={H - B} stroke="#c3ced4" />}
        {days.map((x, i) => (
          <g key={x.date}>
            {i % every === 0 && <text x={at(i)} y={H - 6} textAnchor="middle" className="axis">{Number(x.date.slice(8))}</text>}
            <rect x={at(i) - slot / 2} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
          </g>
        ))}
      </svg>
    </div>
  );
}

/** One bar per rep / specialty / area, split into covered, partly covered and not seen. */
function CoverBars({ rows, onPick }: { rows: Group[]; onPick?: (id: string) => void }) {
  const { t } = useI18n();
  const parts = [["full", STEPS[2], "ov_full"], ["part", STEPS[0], "ov_part"], ["none", NONE, "ov_none"]] as const;
  return (
    <>
      <div className="legend">{parts.map(([k, c, l]) => <span key={k}><i className="sw" style={{ background: c }} />{t(l)}</span>)}</div>
      <ul className="ov-bars">
        {rows.map((r) => {
          const body = (
            <>
              <span className="ov-bar-head"><b>{r.label}</b><span className="small num">{n(r.full + r.part)} / {n(r.doctors)} · {pct(r.full + r.part, r.doctors)}%</span></span>
              <span className="ov-track">{parts.map(([k, c, l]) => r[k] > 0 && <span key={k} style={{ flexGrow: r[k], background: c }} title={`${t(l)}: ${r[k]}`} />)}</span>
              <span className="muted small">{t("ov_visitsShort").replace("{a}", n(r.counted)).replace("{b}", n(r.required))}</span>
            </>
          );
          return <li key={r.id}>{onPick ? <button onClick={() => onPick(r.id)}>{body}</button> : body}</li>;
        })}
      </ul>
    </>
  );
}

/** Charts opened on a phone stay open when the month or the rep changes. */
const opened = new Set<string>();
/** A chart card; on a phone only its title shows until it is tapped. */
function Fold({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const phone = usePhone();
  const [on, setOn] = useState(opened.has(id));
  if (!phone) return <Card title={title}>{children}</Card>;
  const flip = () => { if (on) opened.delete(id); else opened.add(id); setOn(!on); };
  return (
    <section className={`fold ${on ? "on" : ""}`}>
      <button type="button" className="fold-head" aria-expanded={on} onClick={flip}><span>{title}</span><i aria-hidden /></button>
      {on && <div className="fold-body">{children}</div>}
    </section>
  );
}

export function VisitOverview({ d, onRep }: { d: Overview; onRep?: (id: string) => void }) {
  const { t } = useI18n();
  const times = useTimes();
  const phone = usePhone();
  const [pick, setPick] = useState<number | null>(0);
  const [all, setAll] = useState(false);
  const x = d.totals;
  const rows = useMemo(() => d.docs.filter((r) => pick == null || bucket(r.visits) === pick).sort(urgent), [d, pick]);
  if (!x.doctors) return <p className="state">{t("ov_noDoctors")}</p>;
  const need = [...new Set(d.docs.map((r) => r.required))].sort((a, b) => a - b);
  const left = x.required - x.counted;
  const workers = Math.max(1, d.pace.workers);
  const perDay = d.pace.left ? Math.ceil(left / d.pace.left / workers) : null;
  const soFar = d.pace.elapsed ? x.counted / d.pace.elapsed / workers : 0;
  const show = (k: number | null) => { setPick(k); setAll(false); };
  const main = (
      <>
        <Card title={t("ov_seen")}>
          <SeenPie d={d} onPick={(k) => { show(k); document.getElementById("ov-list")?.scrollIntoView({ behavior: "smooth" }); }} />
          <p className="muted small">{t("ov_tap")}</p>
        </Card>
        <Card title={t("ov_visits")}><VisitsPie d={d} /></Card>
      </>
  );
  const more = (
      <>
        <Fold id="ov_needed" title={t("ov_needed")}>
          <PieChart ordered count unit={t("ov_doctor")} label={t("ov_needed")} rows={need.map((k) => ({
            label: t("ov_perMonth").replace("{n}", String(k)), value: d.docs.filter((r) => r.required === k).length,
            color: k === 0 ? REST : ["#6fb8b0", "#2f918a", "#1b6f6b", "#0b4b49"][Math.min(k, 4) - 1],
          }))} />
          <p className="muted small">{t("ov_neededHint")}</p>
        </Fold>
        <Fold id="ov_plan" title={t("ov_plan")}>
          <PieChart ordered count unit={t("ov_visit")} label={t("ov_plan")}
            rows={[{ label: t("ov_inPlan"), value: x.inPlan, color: STEPS[2] }, { label: t("ov_outPlan"), value: x.outPlan, color: NONE }]} />
          {x.pharmacies > 0 && <p className="muted small">{t("rp_pharmacyVisits")}: {n(x.pharmacies)}</p>}
        </Fold>
        <Fold id="ov_calls" title={t("ov_calls")}>
          <PieChart ordered count unit={t("ov_visit")} label={t("ov_calls")} rows={[
            ...OUTCOMES.map((o) => ({ label: t(o.label), value: d.calls.outcomes[o.key] ?? 0, color: o.color })),
            { label: t("pc_noOutcome"), value: d.calls.visits - Object.values(d.calls.outcomes).reduce((a, k) => a + k, 0), color: REST },
          ]} />
          <p className="muted small">{t("ov_noted").replace("{a}", n(d.calls.noted)).replace("{b}", n(d.calls.visits))}</p>
        </Fold>
      </>
  );
  const wide = (
      <>
        <Fold id="ov_pace" title={t("ov_pace")}>
          <PaceChart d={d} />
          {perDay != null && left > 0 && <p>{t("ov_paceText").replace("{left}", n(left)).replace("{days}", n(d.pace.left)).replace("{per}", n(perDay))}</p>}
        </Fold>
        {d.byRep.length > 1 && <Fold id="ov_byRep" title={t("ov_byRep")}><CoverBars rows={d.byRep} onPick={onRep} /></Fold>}
        {d.byArea.length > Math.max(1, d.byRep.length) && <Fold id="ov_byArea" title={t("ov_byArea")}><CoverBars rows={d.byArea.slice(0, 8)} /></Fold>}
        <Fold id="ov_bySpecialty" title={t("ov_bySpecialty")}><CoverBars rows={d.bySpecialty.slice(0, 8)} /></Fold>
        {d.products.length > 0 && (
          <Fold id="ov_products" title={t("ov_products")}>
            <ul className="rankbars">
              {d.products.slice(0, 8).map((p) => (
                <li key={p.label}>
                  <div className="rb-line"><span className="rb-label">{p.label}</span><span className="num">{n(p.value)}</span></div>
                  <div className="rb-track"><div className="rb-fill" style={{ width: `${(100 * p.value) / d.products[0].value}%` }} /></div>
                  <div className="rb-sub">{n(p.doctors)} {t("ov_doctor")}</div>
                </li>
              ))}
            </ul>
          </Fold>
        )}
      </>
  );
  const list = (
      <div id="ov-list" className="ov-list">
        <Card title={t("ov_list")}>
          <div className="periods">
            <button className={`chip ${pick == null ? "on" : ""}`} onClick={() => show(null)}>{t("all")} ({n(x.doctors)})</button>
            {[0, 1, 2, 3].map((k) => {
              const c = d.docs.filter((r) => bucket(r.visits) === k).length;
              return c > 0 && <button key={k} className={`chip ${pick === k ? "on" : ""}`} onClick={() => show(k)}>{times(k)} ({n(c)})</button>;
            })}
          </div>
          <p className="muted small">{t("ov_listHint")}</p>
          <Table<OverDoc> key={String(pick)} rows={all || phone ? rows : rows.slice(0, 15)} briefFirst={6}
            brief={(r) => ({ title: r.name, side: <ClassTag p={r.potential} l={r.loyalty} />, sub: [r.specialty, r.area].filter(Boolean).join(" · "), badge: <span className={`num small ${r.visits < r.required ? "warn-text" : "muted"}`}>{r.visits} / {r.required}</span> })}
            cols={[
            { key: "name", label: t("doctor"), className: "strong" },
            { key: "cls", label: t("rp_class"), value: (r) => r.potential + r.loyalty, render: (r) => <ClassTag p={r.potential} l={r.loyalty} /> },
            { key: "specialty", label: t("specialty") },
            { key: "area", label: t("brick"), render: (r) => r.area ?? "—" },
            { key: "visits", label: t("ov_madeOf"), num: true, render: (r) => `${r.visits} / ${r.required}` },
            { key: "lastVisit", label: t("lastVisit"), render: (r) => (r.lastVisit ? fmtDate(r.lastVisit) : <span className="warn-text">{t("rp_never")}</span>) },
          ]} />
          {!phone && rows.length > 15 && <button onClick={() => setAll(!all)}>{all ? t("ov_less") : `${t("ov_more")} (${n(rows.length)})`}</button>}
        </Card>
      </div>
  );
  return (
    <div className="ov">
      {d.sameClass && (
        <p className="notice warn">{t("ov_sameClass").replace("{p}", String(d.sameClass.share))} <ClassTag p={d.sameClass.potential} l={d.sameClass.loyalty} /> {t("ov_sameClass2")}</p>
      )}
      <div className="kpis">
        <Kpi label={t("ov_coverage")} value={`${pct(x.seen, x.doctors)}%`} sub={`${n(x.seen)} / ${n(x.doctors)} ${t("ov_doctor")}`} />
        <Kpi label={t("ov_visits")} value={`${pct(x.counted, x.required)}%`} sub={`${n(x.counted)} / ${n(x.required)} ${t("ov_visit")}`} />
        <Kpi label={t("ov_none")} value={n(x.notSeen)} tone={x.notSeen ? "warn" : "good"} sub={t("ov_neverSub").replace("{n}", n(x.never))} />
        {perDay != null && (
          <Kpi label={t("ov_perDay")} value={n(perDay)} tone={perDay > soFar * 1.25 ? "bad" : "good"} sub={t("ov_soFar").replace("{n}", soFar.toFixed(1)).replace("{d}", n(d.pace.left))} />
        )}
      </div>

      {phone ? (
        <>
          <div className="grid-2">{main}</div>
          {list}
          <div className="folds"><h3>{t("ov_moreCharts")}</h3>{wide}{more}</div>
        </>
      ) : (
        <>
          <div className="grid-2">{main}{more}</div>
          <div className="grid-2">{wide}</div>
          {list}
        </>
      )}
    </div>
  );
}

/** The rep's home page: the two main charts and who to see next. */
export function MyCoverage({ month }: { month: string }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const q = useApi<Overview>(`/c/${companyId}/crm/reports/overview?month=${month}&employeeId=me`, true);
  return (
    <Async q={q}>
      {(d) => {
        if (!d.totals.doctors) return null;
        const next = d.docs.filter((r) => r.visits < r.required).sort((a, b) => Number(a.visits > 0) - Number(b.visits > 0) || urgent(a, b)).slice(0, 5);
        return (
          <div className="ov">
            <div className="grid-2">
              <Card title={t("ov_seen")} extra={<Link to="../crm-reports" className="small">{t("ov_allCharts")}</Link>}><SeenPie d={d} /></Card>
              <Card title={t("ov_visits")}><VisitsPie d={d} /></Card>
              {next.length > 0 && (
                <Card title={t("ov_next")}>
                  <ul className="today-list">
                    {next.map((r) => <li key={r.id}><span className="tick" aria-hidden /><span className="strong">{r.name}</span><span className="muted small">{r.specialty} · {r.visits} / {r.required}</span></li>)}
                  </ul>
                </Card>
              )}
            </div>
          </div>
        );
      }}
    </Async>
  );
}
