import { useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, qs } from "../api";
import { Drafts, FreshForm, useDraft, useFormParam } from "../components/drafts";
import { SyncBar, useSynced } from "../components/sync";
import { EntityForm, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, Kpi, PageHead, Table, type Col } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { DoctorActivities } from "./Activities";
import { DoctorImport } from "./DoctorImport";
import { cacheGet, cachePut, dropQueued, enqueue, flush, isNetworkError, queued, type QueuedVisit } from "../offline";
import { ask } from "../components/dialog";
import { DateInput, dmy } from "../components/DateInput";

// ───────────────────────── shared bits ─────────────────────────

type Settings = {
  matrix: Record<"A" | "B" | "C", Record<"writer" | "trial" | "non", number>>;
  potentialA: number; potentialB: number; specialties: string[]; lateDays: number; radiusM: number; maxProducts: number; planOpensDay: number;
  doctorApprover?: string | null;
};
const LOY: Record<string, Key> = { writer: "loyWriter", trial: "loyTrial", non: "loyNon" };
const LOC: Record<string, Key> = { ok: "locOk", far: "locFar", first: "locFirst", none: "locNone", unchecked: "locUnchecked" };
const LOC_TONE: Record<string, string> = { ok: "approved", first: "approved", far: "rejected", none: "pending", unchecked: "cancelled" };

export function ClassTag({ p, l }: { p?: string | null; l?: string | null }) {
  const { t } = useI18n();
  if (!p) return null;
  return <span className={`cls cls-${p}`}>{p}{l ? ` · ${t(LOY[l])}` : ""}</span>;
}
/** How the doctor responded: teal steps for a good response, amber and red for the rest. */
export const OUTCOMES: { key: string; label: Key; color: string }[] = [
  { key: "will_write", label: "pc_willWrite", color: "#0b4b49" },
  { key: "interested", label: "pc_interested", color: "#4aa39b" },
  { key: "hesitant", label: "pc_hesitant", color: "#d98a1c" },
  { key: "refused", label: "pc_refused", color: "#b3382c" },
];
function OutcomeTag({ o }: { o?: string | null }) {
  const { t } = useI18n();
  const x = OUTCOMES.find((y) => y.key === o);
  return x ? <span className="outcome"><i style={{ background: x.color }} />{t(x.label)}</span> : null;
}
function LocBadge({ s, d }: { s: string; d?: number | null }) {
  const { t } = useI18n();
  return <Badge value={LOC_TONE[s] ?? ""} label={`${t(LOC[s] ?? "locNone")}${d != null && s === "far" ? ` (${n(d)} ${t("metres")})` : ""}`} />;
}
const thisMonth = () => new Date().toISOString().slice(0, 7);
const errOf = (e: unknown, errText: (c: string) => string) =>
  e instanceof ApiError && e.body?.fields ? Object.values(e.body.fields).map((x) => errText(x as string)).join(" · ")
    : e instanceof ApiError && e.body?.detail ? errText(e.body.detail) : String(e);

/** The browser's location, or null if refused / unavailable within 12 s. */
function locate(): Promise<{ lat: number; lng: number; accuracy: number } | null> {
  if (!("geolocation" in navigator)) return Promise.resolve(null);
  return new Promise((resolve) =>
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 },
    ),
  );
}

// ───────────────────────── Today: the daily visit log ─────────────────────────

type DayItem = { id: string; doctorId: string | null; customerId: string | null; name: string; specialty: string | null; potential: string | null; loyalty: string | null; place: string | null; bestTime: string | null; visitId: string | null };
type Visit = {
  id: string; date: string; doctorId: string | null; customerId: string | null; name: string; specialty: string | null; potential: string | null; loyalty: string | null;
  unplanned: number; locStatus: string; distanceM: number | null; late: number; feedback: string | null; outcome: string | null; nextStep: string | null; status: string; doubleWith: string | null; doubleStatus: string | null;
  coachRating: number | null; coachNote: string | null; employee: string; joinable?: boolean; products: string | null; samples: string | null;
};
type Day = {
  employee: { id: string; name: string } | null; date: string; today: string; earliest: string; opened?: string[]; planned: DayItem[]; visits: Visit[];
  doctors: { id: string; name: string; specialty: string; potential: string; loyalty: string; brick: string; required?: number }[]; pharmacies: { id: string; name: string }[];
  past?: PastVisit[];
  products: { id: string; name: string }[]; samples: { productId: string; name: string; issued: number; given: number; left: number }[];
  managers: { id: string; name: string }[]; maxProducts: number;
};
type PastVisit = { doctorId: string; date: string; employee: string; feedback: string | null; outcome: string | null; nextStep: string | null; monthVisits: number; products: string | null; samples: string | null };
type Target = { doctorId?: string; customerId?: string; name: string };

export function CrmToday() {
  const { t } = useI18n();
  const { companyId } = useParams();
  // The report being written is in the address (?visit=<day>:d:<doctor> or :c:<pharmacy>), so Back closes it and a draft leads to it.
  const [params, setParams] = useSearchParams();
  const visitKey = params.get("visit");
  const [visitDate, visitKind, visitId] = visitKey?.split(":") ?? [];
  const [picked, setDate] = useState<string | null>(null);
  const date = visitDate ? (visitDate === today() ? null : visitDate) : picked;
  const live = useApi<Day>(`/c/${companyId}/crm/day${qs({ date })}`);
  useSynced(live.reload);
  const cacheKey = `day:${companyId}:${date ?? "today"}`;
  useEffect(() => {
    if (!live.data) return;
    cachePut(cacheKey, live.data);
    if (live.data.employee) cachePut(`day:${companyId}:${live.data.date}`, live.data); // for a report finished on a later day
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.data]);
  // No signal: show the last copy of the day saved on the phone.
  const cached = live.error && isNetworkError(live.error) ? cacheGet<Day>(cacheKey) : undefined;
  const offline = !!cached;
  const res = { ...live, data: live.data ?? cached, error: cached ? undefined : live.error };
  const closeVisit = () => setParams({}, { replace: true });
  const openVisit = (x: Target, day: string) => {
    setFlash(null);
    setDate(day === today() ? null : day);
    setParams({ visit: `${day}:${x.doctorId ? "d" : "c"}:${x.doctorId ?? x.customerId}` });
  };
  /** The doctor or pharmacy of the open report; null when it is no longer on my list. */
  const targetOf = (d: Day): Target | null => {
    const doctor = visitKind === "d";
    const name = d.planned.find((p) => (doctor ? p.doctorId : p.customerId) === visitId)?.name ?? (doctor ? d.doctors : d.pharmacies).find((x) => x.id === visitId)?.name;
    return !name ? null : doctor ? { doctorId: visitId, name } : { customerId: visitId, name };
  };
  const [flash, setFlash] = useState<string | null>(null);
  const errText = useFieldError();
  const [queue, setQueue] = useState<QueuedVisit[]>(() => queued(companyId!));

  // Send visits saved on the phone whenever the connection is back (and every 30 s while open).
  useEffect(() => {
    const refresh = () => setQueue(queued(companyId!));
    const tryFlush = async () => { if (await flush(companyId!)) live.reload(); refresh(); };
    tryFlush();
    const timer = setInterval(tryFlush, 30000);
    window.addEventListener("online", tryFlush);
    window.addEventListener("ci:queue", refresh);
    return () => { clearInterval(timer); window.removeEventListener("online", tryFlush); window.removeEventListener("ci:queue", refresh); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);
  const waiting = (p: { doctorId: string | null; customerId: string | null }, day: string) =>
    queue.some((q) => q.body.date === day && !q.error && (p.doctorId ? q.body.doctorId === p.doctorId : q.body.customerId === p.customerId));

  const voidVisit = async (id: string) => {
    if (!(await ask.confirm(t("confirmUndoVisit"), { danger: true }))) return;
    try {
      await api(`/c/${companyId}/crm/visits/${id}/void`, { body: {} });
      live.reload();
    } catch (e) {
      await ask.alert(errOf(e, errText));
    }
  };

  const leads = ["owner", "sales_manager", "accountant", "viewer"].includes(useCompany()?.role ?? "");

  const target = !!visitKey;
  return (
    <>
      <PageHead title={t("crmToday")}>
        <Async q={res}>
          {(d) => d.employee ? (
            <label>{t("date")} <DateInput value={d.date} min={[d.earliest, ...(d.opened ?? [])].sort()[0]} max={d.today} onChange={(e) => { setDate(e.target.value); closeVisit(); }} /></label>
          ) : null}
        </Async>
      </PageHead>
      <Async q={res}>
        {(d) => !d.employee ? (leads ? <TeamToday date={date ?? today()} /> : <p className="state">{t("noEmployeeLink")}</p>) : (
          <>
            {leads && !target && <TeamToday date={d.date} />}
            {leads && !target && <h2 className="sub-head">{t("myVisits")}</h2>}
            {offline && <p className="notice warn">{t("offlineNotice")}</p>}
            {(d.opened ?? []).length > 0 && (
              <p className="notice">
                {t("daysOpenedForYou")}:{" "}
                {d.opened!.map((x) => (
                  <button key={x} type="button" className={`small ${x === d.date ? "primary" : ""}`} onClick={() => { setDate(x); closeVisit(); }}>{dmy(x)}</button>
                ))}
              </p>
            )}
            {flash && <p className="notice">{flash}</p>}
            {!target && <SyncBar always />}
            {!target && <Drafts kinds={["visit"]} />}
            {queue.length > 0 && (
              <Card title={`${t("waitingToSend")} (${queue.length})`}>
                <ul className="visit-list compact">
                  {queue.map((q) => (
                    <li key={q.id}>
                      <div><div className="strong">{q.name}</div><div className="muted small">{String(q.body.date)}{q.error ? ` · ${errText(q.error)}` : ` · ${t("willSendWhenOnline")}`}</div></div>
                      {q.error && <button className="small" onClick={() => dropQueued(q.id)}>{t("remove")}</button>}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            <div className="kpis compact">
              <Kpi label={t("plannedToday")} value={n(d.planned.length)} />
              <Kpi label={t("visitsDone")} value={n(d.visits.filter((v) => v.status === "done").length)} />
              <Kpi label={t("unplanned")} value={n(d.visits.filter((v) => v.status === "done" && v.unplanned).length)} />
            </div>

            {target ? (d.date !== visitDate ? <p className="state">{t("loading")}</p> : targetOf(d) ? (
              <FreshForm key={visitKey}>
                <VisitForm day={d} target={targetOf(d)!} refId={visitKey!} onCancel={closeVisit} onSaved={(msg) => { closeVisit(); setFlash(msg); live.reload(); }} />
              </FreshForm>
            ) : (
              <Card><p>{t("visitTargetGone")}</p><button type="button" onClick={closeVisit}>{t("close")}</button></Card>
            )) : (
              <>
                <Card title={t("todaysPlan")}>
                  {!d.planned.length ? <p className="muted">{t("nothingPlanned")}</p> : (
                    <ul className="visit-list">
                      {[...d.planned].sort((a, b) => Number(!!a.visitId) - Number(!!b.visitId)).map((p) => (
                        <li key={p.id} className={p.visitId ? "done" : ""}>
                          <div>
                            <div className="strong">{p.name} <ClassTag p={p.potential} l={p.loyalty} /></div>
                            <div className="muted small">{[p.specialty ?? t("pharmacy"), p.place, p.bestTime].filter(Boolean).join(" · ")}</div>
                            {p.doctorId && !p.visitId && <LastSeen day={d} doctorId={p.doctorId} />}
                          </div>
                          {p.visitId ? <span className="badge good">✓ {t("visited")}</span>
                            : waiting(p, d.date) ? <span className="badge warn">⏳ {t("savedOnPhone")}</span>
                            : <button className="primary" onClick={() => openVisit({ doctorId: p.doctorId ?? undefined, customerId: p.customerId ?? undefined, name: p.name }, d.date)}>{t("logVisit")}</button>}
                        </li>
                      ))}
                    </ul>
                  )}
                  <UnplannedPicker day={d} onPick={(x) => openVisit(x, d.date)} />
                </Card>

                <Card title={t("visitsLogged")}>
                  <Table<Visit>
                    rows={d.visits}
                    empty={t("noVisitsYet")}
                    brief={(v) => ({ title: v.name, side: <ClassTag p={v.potential} />, sub: v.products ?? t("pc_noProducts"), badge: v.status === "void" ? <Badge value="void" label={t("undone")} /> : v.locStatus === "ok" ? undefined : <LocBadge s={v.locStatus} d={v.distanceM} />, off: v.status === "void" })}
                    cols={[
                      { key: "name", label: t("doctor"), className: "strong", render: (v) => <>{v.name} <ClassTag p={v.potential} l={v.loyalty} />{v.status === "void" && <> <Badge value="void" label={t("undone")} /></>}</> },
                      { key: "products", label: t("productsDiscussed"), render: (v) => v.products ?? "—" },
                      { key: "samples", label: t("samples"), render: (v) => v.samples ?? "—" },
                      { key: "loc", label: t("location"), render: (v) => <LocBadge s={v.locStatus} d={v.distanceM} /> },
                      { key: "x", label: "", render: (v) => v.status === "done" ? <button className="small" onClick={() => voidVisit(v.id)}>{t("undo")}</button> : null },
                    ]}
                  />
                </Card>

                {d.samples.length > 0 && (
                  <Card title={t("mySamples")}>
                    <Table rows={d.samples.map((s) => ({ ...s, id: s.productId }))} cols={[
                      { key: "name", label: t("product"), className: "strong" },
                      { key: "issued", label: t("samplesIssued"), num: true },
                      { key: "given", label: t("samplesGiven"), num: true },
                      { key: "left", label: t("samplesLeft"), num: true, render: (s) => <strong>{n(s.left)}</strong> },
                    ]} />
                  </Card>
                )}
              </>
            )}
          </>
        )}
      </Async>
    </>
  );
}

type TeamDay = { people: { id: string; name: string }[]; items: { id: string; employeeId: string; date: string; visitedOn: string | null; extra: number }[] };
/** For whoever leads a team: how each rep's day is going. Tap a rep to open their week. */
function TeamToday({ date }: { date: string }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const navigate = useNavigate();
  const res = useApi<TeamDay>(`/c/${companyId}/crm/team-plans${qs({ month: date.slice(0, 7) })}`);
  if (!res.data?.people.length) return null;
  const rows = res.data.people.map((p) => {
    const mine = res.data!.items.filter((i) => i.employeeId === p.id);
    return { ...p, planned: mine.filter((i) => i.date === date && !i.extra).length, done: mine.filter((i) => i.visitedOn === date).length, extra: mine.filter((i) => i.visitedOn === date && i.extra).length };
  });
  type R = (typeof rows)[number];
  const total = (k: "planned" | "done") => rows.reduce((s, x) => s + x[k], 0);
  return (
    <Card title={`${t("teamToday")} · ${n(total("done"))} / ${n(total("planned"))}`} extra={<Link to="../team-plans" className="small">{t("teamPlans")}</Link>}>
      <Table<R>
        rows={rows}
        onRow={(x) => navigate(`../crm-plan${qs({ week: date, employeeId: x.id })}`)}
        brief={(x) => ({ title: x.name, side: <span className={!x.done && x.planned ? "bad-text" : ""}>{n(x.done)} / {n(x.planned)}</span>, sub: !x.planned && !x.done ? t("tp_nothing") : x.extra ? `${t("unplanned")}: ${n(x.extra)}` : t("teamTodayDone") })}
        cols={[
          { key: "name", label: t("rep"), className: "strong" },
          { key: "planned", label: t("plannedToday"), num: true },
          { key: "done", label: t("visitsDone"), num: true, render: (x) => <span className={!x.done && x.planned ? "bad-text" : ""}>{n(x.done)}</span> },
          { key: "extra", label: t("unplanned"), num: true },
        ]}
      />
    </Card>
  );
}

function UnplannedPicker({ day, onPick }: { day: Day; onPick: (t: Target) => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<"doctor" | "pharmacy">("doctor");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  if (!open) return <button className="unplanned-btn" onClick={() => setOpen(true)}>+ {t("unplannedVisit")}</button>;
  const list = kind === "doctor"
    ? day.doctors.map((d) => ({ id: d.id, name: d.name, sub: `${d.specialty} · ${d.brick}`, p: d.potential, l: d.loyalty }))
    : day.pharmacies.map((c) => ({ id: c.id, name: c.name, sub: t("pharmacy"), p: null, l: null }));
  const shown = list.filter((x) => !q || norm(`${x.name} ${x.sub}`).includes(norm(q))).slice(0, 30);
  return (
    <div className="picker">
      <div className="tabs">
        <button className={kind === "doctor" ? "active" : ""} onClick={() => setKind("doctor")}>{t("doctor")}</button>
        <button className={kind === "pharmacy" ? "active" : ""} onClick={() => setKind("pharmacy")}>{t("pharmacy")}</button>
        <button onClick={() => setOpen(false)}>✕</button>
      </div>
      <input placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <ul className="visit-list compact">
        {shown.map((x) => (
          <li key={x.id} className="clickable" onClick={() => onPick(kind === "doctor" ? { doctorId: x.id, name: x.name } : { customerId: x.id, name: x.name })}>
            <div><div className="strong">{x.name} <ClassTag p={x.p} l={x.l} /></div><div className="muted small">{x.sub}</div>{kind === "doctor" && <LastSeen day={day} doctorId={x.id} />}</div>
          </li>
        ))}
        {!shown.length && <li className="muted">{kind === "doctor" ? t("noApprovedDoctors") : t("noData")}</li>}
      </ul>
    </div>
  );
}

const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
function useAgo() {
  const { t } = useI18n();
  return (k: number) => (k <= 0 ? t("pc_sameDay") : k === 1 ? t("pc_yesterday") : k === 2 ? t("pc_twoDays") : t(k <= 10 ? "pc_daysFew" : "pc_daysMany").replace("{n}", n(k)));
}
/** One line under a doctor's name: how long since the last visit. */
function LastSeen({ day, doctorId }: { day: Day; doctorId: string }) {
  const { t } = useI18n();
  const ago = useAgo();
  if (!day.past) return null;
  const last = day.past.find((v) => v.doctorId === doctorId);
  return <div className="small last-seen">{last ? `${t("lastVisit")}: ${ago(daysFrom(last.date, day.date))}` : t("pc_first")}</div>;
}

function PastCall({ v, old }: { v: PastVisit; old?: boolean }) {
  const { t } = useI18n();
  return (
    <dl className="past-call">
      <dt>{t("pc_comment")}</dt><dd>{v.feedback ?? <span className="muted">{t("pc_noComment")}</span>}</dd>
      {v.outcome && <><dt>{t("pc_outcome")}</dt><dd><OutcomeTag o={v.outcome} /></dd></>}
      {v.nextStep && <><dt>{t(old ? "pc_next" : "pc_agreed")}</dt><dd className="strong">{v.nextStep}</dd></>}
      <dt>{t("productsDiscussed")}</dt><dd>{v.products ?? "—"}</dd>
      {v.samples && <><dt>{t("samples")}</dt><dd>{v.samples}</dd></>}
    </dl>
  );
}

/** Before the call: when the doctor was last seen, what was said, and what was agreed. */
function PreCall({ day, doctorId }: { day: Day; doctorId: string }) {
  const { t } = useI18n();
  const ago = useAgo();
  const [more, setMore] = useState(false);
  if (!day.past) return null;
  const doc = day.doctors.find((d) => d.id === doctorId);
  const [last, ...older] = day.past.filter((v) => v.doctorId === doctorId);
  return (
    <section className="pre-call">
      <h3>{t("pc_before")}</h3>
      {!last ? <p>{t("pc_firstLong")}</p> : (
        <>
          <p className="pre-call-when"><b>{ago(daysFrom(last.date, day.date))}</b> <span className="muted small">{fmtDate(last.date)} · {last.employee}</span></p>
          <PastCall v={last} />
        </>
      )}
      <p className="muted small">
        {doc?.required != null && t("pc_month").replace("{a}", n(last?.monthVisits ?? 0)).replace("{b}", n(doc.required))}
        {" "}{doc && <ClassTag p={doc.potential} l={doc.loyalty} />}
      </p>
      {older.length > 0 && <button type="button" className="small" onClick={() => setMore(!more)}>{more ? t("ov_less") : `${t("pc_older")} (${n(older.length)})`}</button>}
      {more && older.map((v, i) => (
        <div key={i} className="pre-call-old"><p className="small strong">{fmtDate(v.date)} · {v.employee}</p><PastCall v={v} old /></div>
      ))}
    </section>
  );
}

function VisitForm({ day, target, refId, onCancel, onSaved }: { day: Day; target: Target; refId: string; onCancel: () => void; onSaved: (msg: string) => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const errText = useFieldError();
  const [products, setProducts] = useState<string[]>([]);
  const [samples, setSamples] = useState<Record<string, string>>({});
  const [double, setDouble] = useState("");
  const [feedback, setFeedback] = useState("");
  const [outcome, setOutcome] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const withSamples = day.samples.filter((s) => s.left > 0);
  const draft = useDraft({
    kind: "visit", refId, ready: true,
    filled: products.length > 0 || Object.values(samples).some(Boolean) || !!double || !!outcome || !!feedback.trim() || !!nextStep.trim(),
    title: `${target.name} · ${dmy(day.date)}`,
    form: { products, samples, double, outcome, feedback, nextStep },
    restore: (f) => {
      // Only what can still be chosen.
      setProducts(f.products.filter((id) => day.products.some((p) => p.id === id)));
      setSamples(Object.fromEntries(Object.entries(f.samples).filter(([id]) => withSamples.some((s) => s.productId === id))));
      setDouble(day.managers.some((m) => m.id === f.double) ? f.double : "");
      setOutcome(f.outcome); setFeedback(f.feedback); setNextStep(f.nextStep);
    },
    onDelete: onCancel,
  });

  const toggle = (id: string) =>
    setProducts((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= day.maxProducts ? p : [...p, id]));

  const save = async () => {
    setErr(null);
    if (target.doctorId && (!outcome || !feedback.trim())) { setErr(t(!outcome ? "pc_needOutcome" : "pc_needComment")); return; }
    setBusy(t("gettingLocation"));
    const loc = await locate();
    setBusy(t("saving"));
    const body = {
          date: day.date, doctorId: target.doctorId, customerId: target.customerId, products,
          samples: Object.entries(samples).filter(([, q]) => q && Number(q) > 0).map(([productId, q]) => ({ productId, qty: Number(q) })),
          doubleEmployeeId: double || null, feedback: feedback.trim() || null, outcome: outcome || null, nextStep: nextStep.trim() || null,
          ...(loc ?? {}),
        };
    try {
      const r = await api<{ locStatus: string; distance: number | null; planned: boolean }>(`/c/${companyId}/crm/visits`, { body });
      draft.done();
      onSaved(`${t("visitSaved")}: ${target.name} · ${t(LOC[r.locStatus])}${r.distance != null && r.locStatus === "far" ? ` (${n(r.distance)} ${t("metres")})` : ""}${r.planned ? "" : ` · ${t("unplanned")}`}`);
    } catch (e) {
      if (isNetworkError(e)) {
        // No signal: keep it on the phone; it is sent as soon as the connection is back.
        enqueue(companyId!, target.name, body);
        draft.done();
        onSaved(`${t("savedOnPhone")}: ${target.name} · ${t("willSendWhenOnline")}`);
      } else setErr(errOf(e, errText));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card title={`${t("logVisit")}: ${target.name}`} className="visit-form">
      {draft.bar}
      {target.doctorId && <PreCall day={day} doctorId={target.doctorId} />}
      <h3>{t("productsDiscussed")} <span className="muted small">({t("upTo")} {day.maxProducts})</span></h3>
      <div className="chips">
        {day.products.map((p) => (
          <button key={p.id} type="button" className={`chip ${products.includes(p.id) ? "on" : ""}`} onClick={() => toggle(p.id)}>
            {products.indexOf(p.id) === 0 ? "★ " : ""}{p.name}
          </button>
        ))}
      </div>

      {target.doctorId && (
        <>
          <h3>{t("samplesGivenNow")}</h3>
          {!withSamples.length ? <p className="muted small">{t("noSamplesHeld")}</p> : (
            <div className="sample-rows">
              {withSamples.map((s) => (
                <label key={s.productId}>
                  <span>{s.name} <span className="muted small">({t("samplesLeft")} {n(s.left)})</span></span>
                  <input type="number" inputMode="numeric" min={0} max={s.left} dir="ltr" value={samples[s.productId] ?? ""} onChange={(e) => setSamples({ ...samples, [s.productId]: e.target.value })} />
                </label>
              ))}
            </div>
          )}
        </>
      )}

      {day.managers.length > 0 && (
        <label className="field">
          <span>{t("doubleVisitWith")}</span>
          <select value={double} onChange={(e) => setDouble(e.target.value)}>
            <option value="">{t("alone")}</option>
            {day.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
      )}
      {target.doctorId && (
        <>
          <h3 className="post-call">{t("pc_after")}</h3>
          <div className="field">
            <span id="pc-outcome">{t("pc_outcome")}</span>
            <div className="chips" role="group" aria-labelledby="pc-outcome">
              {OUTCOMES.map((o) => <button key={o.key} type="button" aria-pressed={outcome === o.key} className={`chip ${outcome === o.key ? "on" : ""}`} onClick={() => setOutcome(outcome === o.key ? "" : o.key)}>{t(o.label)}</button>)}
            </div>
          </div>
        </>
      )}
      <label className="field">
        <span>{target.doctorId ? t("pc_whatHappened") : t("visitFeedback")}</span>
        <textarea rows={3} maxLength={500} value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder={t("visitFeedbackHint")} />
      </label>
      {target.doctorId && (
        <label className="field">
          <span>{t("pc_next")} <span className="muted small">({t("pc_optional")})</span></span>
          <textarea rows={2} maxLength={300} value={nextStep} onChange={(e) => setNextStep(e.target.value)} placeholder={t("pc_nextHint")} />
        </label>
      )}
      {err && <div className="form-error">{err}</div>}
      <div className="entry-actions">
        <button onClick={onCancel} disabled={!!busy}>{t(draft.has ? "close" : "cancel")}</button>
        <button className="primary big" onClick={save} disabled={!!busy}>{busy ?? t("saveVisit")}</button>
      </div>
      <p className="muted small">{t("locationNote")}</p>
    </Card>
  );
}

// ───────────────────────── Weekly plan ─────────────────────────

type PlanItem = { id: string; date: string; plannedDate: string | null; doctorId: string | null; customerId: string | null; name: string; specialty: string | null; potential: string | null; loyalty: string | null; brick: string; visitedOn: string | null };
/** Arabic-friendly match: أ/إ/آ = ا, ة = ه, ى = ي, case and extra spaces ignored. */
export const norm = (s: string) => s.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();

/** Type part of a doctor's name, specialty or area and tap the doctor (a long drop-down is unusable on a phone). */
function DoctorSearch({ doctors, value, onChange }: { doctors: PlanDoc[]; value: string; onChange: (id: string) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const chosen = doctors.find((d) => d.id === value);
  if (chosen) {
    return (
      <div className="doc-chosen">
        <span><b>{chosen.name}</b> <ClassTag p={chosen.potential} l={chosen.loyalty} /> <span className="muted small">{chosen.specialty} · {chosen.brick} · {chosen.visited + chosen.ahead}/{chosen.required}</span></span>
        <button type="button" className="tiny" onClick={() => onChange("")} aria-label={t("cancel")}>✕</button>
      </div>
    );
  }
  const k = norm(q);
  const shown = doctors
    .filter((d) => !k || norm(`${d.name} ${d.specialty} ${d.brick}`).includes(k))
    .sort((a, b) => (b.required - b.visited - b.ahead) - (a.required - a.visited - a.ahead) || a.name.localeCompare(b.name))
    .slice(0, 40);
  return (
    <div className="doc-search">
      <input type="search" placeholder={`${t("chooseDoctor")} — ${t("search")}`} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} />
      {open && (
        <ul className="visit-list compact doc-results">
          {shown.map((d) => (
            <li key={d.id} className="clickable" onClick={() => { onChange(d.id); setQ(""); setOpen(false); }}>
              <div>
                <div className="strong">{d.name} <ClassTag p={d.potential} l={d.loyalty} /></div>
                <div className="muted small">{d.specialty} · {d.brick} · {d.visited + d.ahead}/{d.required}</div>
              </div>
            </li>
          ))}
          {!shown.length && <li className="muted">{t("noData")}</li>}
        </ul>
      )}
    </div>
  );
}

type PlanDoc = { id: string; name: string; specialty: string; potential: string; loyalty: string; brick: string; required: number; visited: number; ahead: number; planned: number };
type PlanView = {
  employee: { id: string; name: string } | null; week: string; weekEnd: string; month: string; today: string;
  plan: { id: string; status: string; returnNote: string | null } | null;
  items: PlanItem[]; doctors: PlanDoc[]; workingDays: string[]; nextWeek: { status: string | null; days: string[] } | null;
  weeks: { week: string; end: string; planned: number; status: string | null }[];
  isMine: boolean; open: boolean; canReturn: boolean; hasArea: boolean;
};
const dm = (d: string) => `${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
const planLabel = (s: string | null | undefined): Key => (!s ? "noPlanYet" : s === "pending" ? "waitingApproval" : (s as Key));

/** One week of visits (Saturday to Friday): the rep fills it and sends it, the manager approves it. */
export function CrmPlan() {
  const { t, lang } = useI18n();
  const { companyId, planId } = useParams();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const week = sp.get("week");
  const employeeId = sp.get("employeeId");
  // Whoever leads the team lands on the team's plans; their own plan opens from there (?mine=1).
  const leads = useCompany()?.role !== "rep" && !planId && !employeeId && !sp.get("mine") && !week;
  const base = `/c/${companyId}/crm`;
  const res = useApi<PlanView>(planId ? `${base}/plans/${planId}` : `${base}/plan${qs({ week, employeeId })}`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState({ doctorId: "", date: "" });
  const errText = useFieldError();
  const shownWeek = res.data?.week;
  useEffect(() => { setAdding({ doctorId: "", date: "" }); setErr(null); }, [shownWeek]);

  const act = async (fn: () => Promise<unknown>, confirmText?: string) => {
    if (confirmText && !(await ask.confirm(confirmText))) return;
    setBusy(true);
    setErr(null);
    try {
      await fn();
      res.reload();
    } catch (e) {
      setErr(errOf(e, errText));
    } finally {
      setBusy(false);
    }
  };
  const dayName = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" });

  return (
    <Async q={res}>
      {(p) => {
        if (leads && !p.items?.length && !p.plan) return <Navigate to={`/c/${companyId}/team-plans`} replace />;
        if (!p.employee) return <p className="state">{t("noEmployeeLink")}</p>;
        const status = p.plan?.status ?? null;
        const editable = p.isMine && p.open && (!status || status === "draft");
        const over = p.weekEnd < p.today;
        const movable = p.isMine && status !== "pending";
        const byDay = new Map<string, PlanItem[]>();
        for (const i of p.items) byDay.set(i.date, [...(byDay.get(i.date) ?? []), i]);
        const days = [...new Set([...p.workingDays, ...byDay.keys()])].sort();
        const left = p.workingDays.filter((d) => d >= p.today);
        const gap = (d: PlanDoc) => Math.max(0, d.required - d.visited - d.ahead);
        const short = p.doctors.filter((d) => gap(d) > 0);
        const openWeek = (w: string) => navigate(`/c/${companyId}/crm-plan${qs({ week: w, employeeId: p.isMine ? null : p.employee!.id })}`, { replace: true });
        return (
          <>
            <PageHead title={`${t("crmPlan")}${p.isMine ? "" : ` · ${p.employee.name}`}`}>
              <Badge value={status ?? "cancelled"} label={t(planLabel(status))} />
              {editable && left.length > 0 && <button disabled={busy} onClick={() => act(() => api(`${base}/plan/generate`, { body: { week: p.week } }), p.items.length ? t("regenerateConfirm") : undefined)}>{p.items.length ? t("regeneratePlan") : t("generatePlan")}</button>}
              {editable && p.plan && p.items.length > 0 && <button className="primary" disabled={busy} onClick={() => act(() => api(`${base}/plan/${p.plan!.id}/submit`, { body: {} }), t("submitPlanConfirm"))}>{t("submitPlan")}</button>}
              {!p.isMine && status === "pending" && <Link to={`/c/${companyId}/approvals`} className="button primary">{t("decideInApprovals")}</Link>}
              {p.canReturn && <button disabled={busy} onClick={async () => {
                const note = await ask.prompt(t("planReturnAsk"), { multiline: true, okLabel: t("planReturn") });
                if (note !== null) await act(() => api(`${base}/plan/${p.plan!.id}/return`, { body: { note } }));
              }}>{t("planReturn")}</button>}
            </PageHead>
            <div className="plan-weeks" role="group" aria-label={t("planWeeks")}>
              {p.weeks.map((w) => (
                <button key={w.week} type="button" aria-pressed={w.week === p.week} className={`plan-week ${w.week === p.week ? "on" : ""} ${w.week <= p.today && p.today <= w.end ? "now" : ""} s-${w.status ?? "none"}`} onClick={() => openWeek(w.week)}>
                  <b dir="ltr">{lang === "ar" ? `${dm(w.end)} – ${dm(w.week)}` : `${dm(w.week)} – ${dm(w.end)}`}</b>
                  <span>{w.planned || w.status ? t(w.status === "pending" ? "planChipPending" : w.status === "approved" ? "planChipApproved" : "draft") : "—"}</span>
                  <span className="plan-week-n">{w.planned ? `${n(w.planned)} ${t("visitsWord")}` : ""}</span>
                </button>
              ))}
            </div>
            {err && <div className="form-error">{err}</div>}
            {p.plan?.returnNote && status === "draft" && <p className="notice">{t("returnedWithNote")}: {p.plan.returnNote}</p>}
            {p.isMine && !p.hasArea && <p className="notice">{t("noAreaYet")}</p>}
            {editable && !p.items.length && p.hasArea && <p className="muted">{t("planHowTo")}</p>}
            {editable && p.items.length > 0 && <p className="notice">{t("planNotSentYet")}</p>}
            {p.isMine && status === "pending" && <p className="muted">{t("planIsPending")}</p>}
            {p.isMine && status === "approved" && !over && <p className="muted">{t("planIsApproved")}</p>}
            {over && status !== "approved" && p.items.length > 0 && <p className="muted">{t("planNeverApproved")}</p>}

            <div className="kpis compact">
              <Kpi label={t("plannedVisits")} value={n(p.items.length)} />
              <Kpi label={t("visitsDone")} value={n(p.items.filter((i) => i.visitedOn).length)} />
              <Kpi label={t("doctorsShort")} value={n(short.length)} tone={short.length ? "warn" : "good"} />
            </div>

            {editable && left.length > 0 && (
              <Card title={t("addToPlan")}>
                <div className="plan-add">
                  <DoctorSearch doctors={p.doctors} value={adding.doctorId} onChange={(id) => setAdding({ ...adding, doctorId: id })} />
                  <select value={adding.date} aria-label={t("chooseDay")} onChange={(e) => setAdding({ ...adding, date: e.target.value })}>
                    <option value="">{t("chooseDay")}</option>
                    {left.map((d) => <option key={d} value={d}>{dayName(d)}</option>)}
                  </select>
                  <button disabled={busy || !adding.doctorId || !adding.date} onClick={() => act(async () => { await api(`${base}/plan/items`, { body: adding }); setAdding({ ...adding, doctorId: "" }); })}>{t("add")}</button>
                </div>
              </Card>
            )}

            <div className="plan-days">
              {days.map((d) => (
                <div key={d} className={`plan-day ${p.workingDays.includes(d) ? "" : "off"}`}>
                  <div className="plan-day-head">{dayName(d)} <span className="muted small">{n(byDay.get(d)?.length ?? 0)}</span></div>
                  {(byDay.get(d) ?? []).map((i) => {
                    const later = p.nextWeek && (p.nextWeek.status !== "approved" || i.plannedDate) ? p.nextWeek.days : [];
                    const here = over ? [i.date] : [...new Set([i.date, ...left])].sort();
                    return (
                      <div key={i.id} className={`plan-item ${i.visitedOn ? "done" : ""}`}>
                        <span>{i.visitedOn ? "✓ " : ""}{i.name} <ClassTag p={i.potential} /></span>
                        {movable && !i.visitedOn && here.length + later.length > 1 && (
                          <span className="row-actions">
                            <select className="tiny" value={i.date} disabled={busy} aria-label={`${t("planMove")}: ${i.name}`} onChange={(e) => act(() => api(`${base}/plan/items/${i.id}`, { method: "PATCH", body: { date: e.target.value } }))}>
                              {here.map((w) => <option key={w} value={w}>{dayName(w)}</option>)}
                              {later.length > 0 && <optgroup label={t("tp_nextWeek")}>{later.map((w) => <option key={w} value={w}>{dayName(w)}</option>)}</optgroup>}
                            </select>
                            {editable && !i.plannedDate && <button className="tiny danger" disabled={busy} aria-label={`${t("planRemoveVisit")}: ${i.name}`} onClick={() => act(() => api(`${base}/plan/items/${i.id}`, { method: "DELETE" }))}>{t("planRemoveVisit")}</button>}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            <Card title={`${t("coverageByDoctor")} · ${p.month}`}>
              <p className="muted small">{t("planCoverHint")}</p>
              <Table<PlanDoc>
                rows={p.doctors}
                initialSort={{ key: "gap", dir: -1 }}
                brief={(d) => ({ title: d.name, side: <ClassTag p={d.potential} l={d.loyalty} />, sub: `${d.specialty} · ${d.brick}`, badge: <span className={`num small ${gap(d) ? "warn-text" : "muted"}`}>{n(d.visited + d.ahead)} / {n(d.required)}</span> })}
                cols={[
                  { key: "name", label: t("doctor"), className: "strong" },
                  { key: "specialty", label: t("specialty") },
                  { key: "cls", label: t("doctorClass"), value: (d) => d.potential + d.loyalty, render: (d) => <ClassTag p={d.potential} l={d.loyalty} /> },
                  { key: "brick", label: t("area") },
                  { key: "required", label: t("visitsNeeded"), num: true },
                  { key: "visited", label: t("visitsDone"), num: true },
                  { key: "ahead", label: t("planAhead"), num: true },
                  { key: "gap", label: t("gap"), num: true, value: gap, render: (d) => (gap(d) ? <span className="bad-text">{gap(d)}</span> : "✓") },
                  ...(editable && p.plan ? [{ key: "remove", label: "", render: (d: PlanDoc) => p.items.some((i) => i.doctorId === d.id && !i.visitedOn && !i.plannedDate)
                    ? <button className="small danger" disabled={busy} onClick={() => act(() => api(`${base}/plan/${p.plan!.id}/doctors/${d.id}`, { method: "DELETE" }), t("planRemoveDoctorConfirm").replace("{name}", d.name))}>{t("planRemoveDoctor")}</button>
                    : null } as Col<PlanDoc>] : []),
                ]}
              />
            </Card>
          </>
        );
      }}
    </Async>
  );
}

// ───────────────────────── Doctors ─────────────────────────

type Doctor = {
  id: string; name: string; specialty: string; place: string | null; address: string | null; place2: string | null; address2: string | null; brickId: string; brick: string;
  phone: string | null; potential: string; loyalty: string; bestTime: string | null; note: string | null; status: string; located: number; addedBy: string | null;
  rep: string | null; visitsThisMonth: number; lastVisit: string | null; required: number;
};

function useDoctorFields(): Field[] | null {
  const { t } = useI18n();
  const { companyId } = useParams();
  const s = useApi<Settings>(`/c/${companyId}/crm/settings`, true);
  const bricks = useApi<{ id: string; code: string; territory: string }[]>(`/c/${companyId}/crm/bricks`, true);
  return useMemo(() => {
    if (!s.data || !bricks.data) return null;
    const st = s.data;
    return [
      { key: "name", label: t("doctorName"), required: true },
      st.specialties.length
        ? { key: "specialty", label: t("specialty"), type: "select", required: true, options: st.specialties.map((x) => ({ value: x, label: x })) }
        : { key: "specialty", label: t("specialty"), required: true },
      { key: "brickId", label: t("area"), type: "select", required: true, options: bricks.data.map((b) => ({ value: b.id, label: `${b.code} · ${b.territory}` })) },
      { key: "potential", label: t("potential"), type: "select", required: true, options: (["A", "B", "C"] as const).map((p) => ({ value: p, label: `${p} · ${p === "A" ? `${st.potentialA}+` : p === "B" ? `${st.potentialB}–${st.potentialA - 1}` : `< ${st.potentialB}`} ${t("patientsDay")}` })) },
      { key: "loyalty", label: t("loyalty"), type: "select", required: true, options: (["writer", "trial", "non"] as const).map((l) => ({ value: l, label: t(LOY[l]) })) },
      { key: "phone", label: t("phone"), dir: "ltr" },
      { key: "place", label: t("clinic") },
      { key: "address", label: t("address") },
      { key: "place2", label: t("secondPlace") },
      { key: "address2", label: t("address2") },
      { key: "bestTime", label: t("bestVisitTime"), placeholder: t("bestVisitTimeHint") },
      { key: "note", label: t("note"), type: "textarea", wide: true },
    ];
  }, [s.data, bricks.data, t]);
}

export function Doctors() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const company = useCompany();
  const [status, setStatus] = useState<"approved" | "pending" | "all">("approved");
  const [q, setQ] = useState("");
  const [form, setForm] = useFormParam();
  const adding = form === "new";
  const [importing, setImporting] = useState(false);
  const [sp, setSp] = useSearchParams();
  const open = sp.get("id");
  const setOpen = (id: string, edit = false) => setSp({ id, ...(edit ? { edit: "1" } : {}) });
  const [flash, setFlash] = useState<string | null>(null);
  const res = useApi<Doctor[]>(`/c/${companyId}/crm/doctors`, true);
  useSynced(res.reload);
  // Back from a doctor (by the button or the phone's Back): show what was changed.
  const wasOpen = useRef(open);
  useEffect(() => { if (wasOpen.current && !open) res.reload(); wasOpen.current = open; /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);
  const fields = useDoctorFields();

  if (open) return <DoctorCard key={open} id={open} edit={!!sp.get("edit")} onEdit={(on) => (on ? setOpen(open, true) : setSp({ id: open }, { replace: true }))} onBack={() => setSp({})} />;
  return (
    <>
      <PageHead title={t("doctors")}>
        <input placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {(company.role === "owner" || company.role === "sales_manager") && (
          <button onClick={() => { setImporting(!importing); setForm(null); setFlash(null); }}>{t("imp_open")}</button>
        )}
        <button className="primary" onClick={() => { setForm(adding ? null : "new"); setImporting(false); setFlash(null); }}>{adding ? t("cancel") : `+ ${t("addDoctor")}`}</button>
      </PageHead>
      {flash && <p className="notice">{flash}</p>}
      {importing && (
        <DoctorImport
          onClose={() => setImporting(false)}
          onDone={(msg) => { setImporting(false); setFlash(msg); res.reload(); }}
        />
      )}
      <Drafts kinds={["doctor"]} />
      {adding && fields && (
        <Card title={t("addDoctor")}>
          {company.role !== "owner" && <p className="muted small">{t("doctorNeedsApproval")}</p>}
          <FreshForm><EntityForm
            fields={fields}
            draft={{ kind: "doctor", show: ["name"], onDelete: () => setForm(null), later: (v) => ({ path: `/c/${companyId}/crm/doctors`, body: v }), onLater: () => { setForm(null); setFlash(t("sentLater")); } }}
            submitLabel={t("save")}
            onSubmit={async (v, draft) => {
              const r = await api<{ status: string }>(`/c/${companyId}/crm/doctors`, { body: v, draft });
              setForm(null);
              setFlash(r.status === "pending" ? t("doctorSentForApproval") : t("doctorAdded"));
              res.reload();
            }}
          /></FreshForm>
        </Card>
      )}
      <div className="tabs">
        {(["approved", "pending", "all"] as const).map((s) => (
          <button key={s} className={status === s ? "active" : ""} onClick={() => setStatus(s)}>
            {t(s === "approved" ? "onList" : s === "pending" ? "pending" : "all")}
            {res.data ? ` (${n(res.data.filter((d) => s === "all" || d.status === s).length)})` : ""}
          </button>
        ))}
      </div>
      <Async q={res}>
        {(rows) => (
          <Table<Doctor>
            rows={rows.filter((d) => (status === "all" || d.status === status) && (!q || d.name.includes(q) || d.specialty.includes(q) || d.brick.includes(q)))}
            onRow={(d) => setOpen(d.id)}
            brief={(d) => ({ title: d.name, side: <ClassTag p={d.potential} l={d.loyalty} />, sub: [d.specialty, d.brick, d.rep].filter(Boolean).join(" · "), badge: d.status !== "approved" ? <Badge value={d.status} /> : <span className={`num small ${d.visitsThisMonth < d.required ? "warn-text" : "muted"}`}>{d.visitsThisMonth} / {d.required}</span> })}
            cols={[
              { key: "name", label: t("doctor"), className: "strong", render: (d) => <>{d.name}{d.status !== "approved" && <> <Badge value={d.status} /></>}</> },
              { key: "specialty", label: t("specialty") },
              { key: "cls", label: t("doctorClass"), value: (d) => d.potential + d.loyalty, render: (d) => <ClassTag p={d.potential} l={d.loyalty} /> },
              { key: "brick", label: t("area") },
              { key: "rep", label: t("rep"), render: (d) => d.rep ?? "—" },
              { key: "visitsThisMonth", label: t("visitsThisMonth"), num: true, render: (d) => <span className={d.status === "approved" && d.visitsThisMonth < d.required ? "warn-text" : ""}>{d.visitsThisMonth} / {d.required}</span> },
              { key: "lastVisit", label: t("lastVisit"), render: (d) => fmtDate(d.lastVisit) },
              ...(company.role !== "viewer" ? [{ key: "edit", label: "", render: (d: Doctor) => <button className="small" onClick={(e) => { e.stopPropagation(); setOpen(d.id, true); }}>{t("edit")}</button> } as Col<Doctor>] : []),
            ]}
          />
        )}
      </Async>
    </>
  );
}

/** Correct a doctor's details without leaving the page (used by the approver before deciding). */
export function DoctorEdit({ id, keep, onSaved, onCancel }: { id: string; keep?: boolean; onSaved: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const res = useApi<{ doctor: Record<string, any> }>(`/c/${companyId}/crm/doctors/${id}`);
  const fields = useDoctorFields();
  return (
    <Async q={res}>
      {({ doctor: d }) => fields && (
        <EntityForm
          key={JSON.stringify(d)}
          fields={fields}
          initial={{ name: d.name, specialty: d.specialty, brickId: d.brick_id, potential: d.potential, loyalty: d.loyalty, phone: d.phone, place: d.place, address: d.address, place2: d.place2, address2: d.address2, bestTime: d.best_time, note: d.note }}
          submitLabel={t("saveChanges")}
          onCancel={onCancel}
          draft={keep ? { kind: "doctor", refId: id, show: ["name"], onDelete: () => onCancel?.() } : undefined}
          onSubmit={async (v, draft) => { await api(`/c/${companyId}/crm/doctors/${id}`, { method: "PATCH", body: v, draft }); onSaved(); }}
        />
      )}
    </Async>
  );
}

function DoctorCard({ id, edit: editing, onEdit, onBack }: { id: string; edit: boolean; onEdit: (on: boolean) => void; onBack: () => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const company = useCompany();
  const res = useApi<{ doctor: Record<string, any>; visits: Visit[]; classLog: { date: string; potential: string; loyalty: string }[] }>(`/c/${companyId}/crm/doctors/${id}`);
  const [saved, setSaved] = useState(false);
  const month = thisMonth();
  return (
    <Async q={res}>
      {({ doctor: d, visits, classLog }) => (
        <>
          <PageHead title={d.name}>
            <Badge value={d.status} />
            <button onClick={onBack}>{t("back")}</button>
            {company.role !== "rep" && (d.status === "approved" || d.status === "inactive") && (
              <button onClick={async () => { await api(`/c/${companyId}/crm/doctors/${id}`, { method: "PATCH", body: { active: d.status !== "approved" } }); res.reload(); }}>
                {d.status === "approved" ? t("deactivate") : t("reactivate")}
              </button>
            )}
          </PageHead>
          {saved && <p className="notice">{t("saved")}</p>}
          {editing ? (
            <Card title={t("edit")}>
              <FreshForm><DoctorEdit key={JSON.stringify(d)} id={id} keep onCancel={() => onEdit(false)} onSaved={() => { setSaved(true); onEdit(false); res.reload(); }} /></FreshForm>
            </Card>
          ) : (
            <Card title={t("doctorInfo")} extra={company.role !== "viewer" && <button className="small" onClick={() => { setSaved(false); onEdit(true); }}>{t("edit")}</button>}>
              <dl className="doc-info">
                <div><dt>{t("doctorClass")}</dt><dd><ClassTag p={d.potential} l={d.loyalty} /></dd></div>
                <div><dt>{t("specialty")}</dt><dd>{d.specialty}</dd></div>
                <div><dt>{t("area")}</dt><dd>{d.brick}</dd></div>
                <div><dt>{t("visitsThisMonth")}</dt><dd>{n(visits.filter((v) => v.date.startsWith(month)).length)}</dd></div>
                {d.best_time && <div><dt>{t("bestVisitTime")}</dt><dd>{d.best_time}</dd></div>}
                {d.phone && <div><dt>{t("phone")}</dt><dd><a href={`tel:${d.phone}`} dir="ltr">{d.phone}</a></dd></div>}
                {(d.place || d.address) && <div className="wide"><dt>{t("clinic")}</dt><dd>{[d.place, d.address].filter(Boolean).join(" · ")}</dd></div>}
                {(d.place2 || d.address2) && <div className="wide"><dt>{t("secondPlace")}</dt><dd>{[d.place2, d.address2].filter(Boolean).join(" · ")}</dd></div>}
                {d.note && <div className="wide"><dt>{t("note")}</dt><dd>{d.note}</dd></div>}
              </dl>
            </Card>
          )}
          <Card title={`${t("visitsHistory")} (${n(visits.length)})`}>
            <VisitTable rows={visits} showEmployee />
          </Card>
          <ClinicSpot doctorId={id} lat={d.lat} lng={d.lng} visits={visits} canEdit={company.role !== "rep"} onChange={res.reload} />
          {classLog.length > 0 && (
            <Card title={t("classHistory")}>
              <Table rows={classLog.map((x, i) => ({ ...x, id: String(i) }))} cols={[
                { key: "date", label: t("date"), render: (x) => fmtDate(x.date) },
                { key: "cls", label: t("doctorClass"), render: (x) => <ClassTag p={x.potential} l={x.loyalty} /> },
              ]} />
            </Card>
          )}
          <DoctorActivities doctorId={id} />
        </>
      )}
    </Async>
  );
}

/** Where the clinic is: the spot visits are measured from. Managers can set it from where they stand or from a visit, or clear it. */
function ClinicSpot({ doctorId, lat, lng, visits, canEdit, onChange }: { doctorId: string; lat: number | null; lng: number | null; visits: (Visit & { located?: number })[]; canEdit: boolean; onChange: () => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [visitId, setVisitId] = useState("");
  const located = visits.filter((v) => v.located);
  const send = async (body: Record<string, unknown>, confirmText: string) => {
    if (!(await ask.confirm(confirmText))) return;
    setBusy(true);
    setMsg(null);
    try {
      let payload = body;
      if (body.here) {
        const p = await locate();
        if (!p) { setMsg({ ok: false, text: t("spotNoLocation") }); return; }
        payload = { lat: p.lat, lng: p.lng, accuracy: p.accuracy };
      }
      const r = await api<{ remeasured?: number }>(`/c/${companyId}/crm/doctors/${doctorId}/spot`, { body: payload });
      setMsg({ ok: true, text: body.reset ? t("spotCleared") : t("spotSaved").replace("{n}", String(r.remeasured ?? 0)) });
      setVisitId("");
      onChange();
    } catch (e) {
      const f = e instanceof ApiError ? (e.body as { fields?: Record<string, string> })?.fields : undefined;
      setMsg({ ok: false, text: f?.accuracy ? t("spotTooRough") : t("genericError") });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t("clinicSpot")}>
      {lat != null && lng != null ? (
        <p>{t("spotSaved_")} <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer">{t("openMap")}</a></p>
      ) : (
        <p className="muted">{t("spotNotSet")}</p>
      )}
      {msg && <p className={msg.ok ? "notice" : "state error"}>{msg.text}</p>}
      {canEdit && (
        <div className="spot-actions">
          <button disabled={busy} onClick={() => send({ here: true }, t("spotHereConfirm"))}>{busy ? t("gettingLocation") : t("spotHere")}</button>
          {located.length > 0 && (
            <span className="spot-from-visit">
              <select value={visitId} onChange={(e) => setVisitId(e.target.value)} disabled={busy}>
                <option value="">{t("spotPickVisit")}</option>
                {located.map((v) => <option key={v.id} value={v.id}>{fmtDate(v.date)} · {v.employee}{v.distanceM != null ? ` · ${n(Math.round(v.distanceM))} ${t("meters")}` : ""}</option>)}
              </select>
              <button disabled={busy || !visitId} onClick={() => send({ visitId }, t("spotVisitConfirm"))}>{t("spotUseVisit")}</button>
            </span>
          )}
          {lat != null && <button className="danger" disabled={busy} onClick={() => send({ reset: true }, t("spotResetConfirm"))}>{t("spotReset")}</button>}
        </div>
      )}
      <p className="muted small">{t("spotHint")}</p>
    </Card>
  );
}

function VisitTable({ rows, showEmployee, showName, onJoined }: { rows: Visit[]; showEmployee?: boolean; showName?: boolean; onJoined?: () => void }) {
  const { t } = useI18n();
  const [joining, setJoining] = useState<Visit | null>(null);
  const cols: Col<Visit>[] = [
    { key: "date", label: t("date"), render: (v) => <>{fmtDate(v.date)}{v.late ? <span className="muted small"> ({t("lateLog")})</span> : null}{v.unplanned ? <div className="muted small">{t("unplanned")}</div> : null}</> },
    ...(showEmployee ? [{ key: "employee", label: t("rep") } as Col<Visit>] : []),
    ...(showName ? [{ key: "name", label: t("doctor"), className: "strong", render: (v: Visit) => <>{v.name} <ClassTag p={v.potential} l={v.loyalty} /></> } as Col<Visit>] : []),
    { key: "feedback", label: t("visitFeedback"), className: "visit-notes", render: (v) => <><OutcomeTag o={v.outcome} /> <span className="muted">{[v.feedback, v.nextStep && `${t("pc_next")}: ${v.nextStep}`, v.coachNote].filter(Boolean).join(" · ")}</span></> },
    { key: "products", label: t("productsDiscussed"), render: (v) => <>{v.products ?? "—"}{v.samples && <div className="muted small">{t("samples")}: {v.samples}</div>}</> },
    { key: "loc", label: t("location"), render: (v) => <LocBadge s={v.locStatus} d={v.distanceM} /> },
    { key: "doubleWith", label: t("doubleVisit"), render: (v) => (v.joinable && onJoined && !(v.doubleWith && v.doubleStatus !== "denied") ? <button type="button" className="small" onClick={() => setJoining(v)}>{t("iWasThere")}</button> : v.doubleWith ? <>{v.doubleWith} {v.doubleStatus && <Badge value={v.doubleStatus === "confirmed" ? "approved" : v.doubleStatus === "denied" ? "rejected" : "pending"} label={t(v.doubleStatus as Key)} />}{v.coachRating ? ` ${"★".repeat(v.coachRating)}` : ""}</> : "—") },
  ];
  return (
    <>
      {joining && <CoachCard v={joining} join onDone={() => { setJoining(null); onJoined?.(); }} onCancel={() => setJoining(null)} />}
      <Table<Visit> rows={rows} cols={cols} empty={t("noVisitsYet")} brief={(v) => ({
        title: showName ? v.name : fmtDate(v.date),
        side: <OutcomeTag o={v.outcome} />,
        sub: [showName ? fmtDate(v.date) : showEmployee ? v.employee : null, v.feedback].filter(Boolean).join(" · "),
        badge: v.locStatus === "far" ? <LocBadge s={v.locStatus} /> : v.unplanned ? <Badge value="pending" label={t("unplanned")} /> : undefined,
      })} />
    </>
  );
}

// ───────────────────────── Team (managers) ─────────────────────────

type TeamRow = { id: string; name: string; code: string; manager: string | null; planWeeks: number; approvedWeeks: number; pendingWeeks: number; planned: number; visits: number; doctorsSeen: number; doctors: number; far: number };

export function CrmTeam() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const navigate = useNavigate();
  const [month, setMonth] = useState(thisMonth());
  const [tab, setTab] = useState<"team" | "double" | "samples">("team");
  const [who, setWho] = useState<TeamRow | null>(null);
  const whoRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (who) whoRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [who]);
  const base = `/c/${companyId}/crm`;
  const team = useApi<TeamRow[]>(`${base}/team${qs({ month })}`);
  const doubles = useApi<Visit[]>(`${base}/double-visits`);
  const samples = useApi<{ id: string; employee: string; product: string; issued: number; given: number; left: number }[]>(tab === "samples" ? `${base}/samples` : null);
  const visits = useApi<Visit[]>(who ? `${base}/visits${qs({ month, employeeId: who.id })}` : null);

  return (
    <>
      <PageHead title={t("crmTeam")}>
        <label>{t("month")} <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
      </PageHead>
      <div className="tabs">
        <button className={tab === "team" ? "active" : ""} onClick={() => setTab("team")}>{t("team")}</button>
        <button className={tab === "double" ? "active" : ""} onClick={() => setTab("double")}>{t("doubleVisits")}{doubles.data?.length ? ` (${doubles.data.length})` : ""}</button>
        <button className={tab === "samples" ? "active" : ""} onClick={() => setTab("samples")}>{t("samples")}</button>
      </div>

      {tab === "team" && (
        <>
          <Async q={team}>
            {(rows) => (
              <Table<TeamRow>
                rows={rows}
                onRow={(r) => setWho(who?.id === r.id ? null : r)}
                brief={(r) => ({ title: r.name, side: `${n(r.visits)} / ${n(r.planned)}`, sub: `${t("doctorsSeen")}: ${n(r.doctorsSeen)} / ${n(r.doctors)}`, badge: r.far ? <span className="bad-text small">{t("locFar")}: {n(r.far)}</span> : r.pendingWeeks ? <Badge value="pending" label={t("waitingApproval")} /> : undefined })}
                cols={[
                  { key: "name", label: t("rep"), className: "strong" },
                  { key: "manager", label: t("manager"), render: (r) => r.manager ?? "—" },
                  { key: "planWeeks", label: t("planWeeksApproved"), value: (r) => r.approvedWeeks, render: (r) => (r.planWeeks
                    ? <><a href="#" onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`../crm-plan?${new URLSearchParams({ week: month === thisMonth() ? today() : `${month}-01`, employeeId: r.id })}`); }}>{n(r.approvedWeeks)} / {n(r.planWeeks)}</a>{r.pendingWeeks > 0 && <> <Badge value="pending" label={t("waitingApproval")} /></>}</>
                    : <span className="muted">{t("noPlanYet")}</span>) },
                  { key: "planned", label: t("plannedVisits"), num: true },
                  { key: "visits", label: t("visitsDone"), num: true },
                  { key: "cov", label: t("doctorsSeen"), num: true, value: (r) => (r.doctors ? r.doctorsSeen / r.doctors : 0), render: (r) => `${n(r.doctorsSeen)} / ${n(r.doctors)}` },
                  { key: "far", label: t("locFar"), num: true, render: (r) => (r.far ? <span className="bad-text">{r.far}</span> : "0") },
                ]}
              />
            )}
          </Async>
          <div ref={whoRef} className="tp-dayref" />
          {who && <UnlockCard employeeId={who.id} name={who.name} />}
          {who && (
            <Card title={`${t("visitsOf")} ${who.name} · ${month}`}>
              <Async q={visits}>{(rows) => <VisitTable rows={rows} showName onJoined={() => visits.reload()} />}</Async>
            </Card>
          )}
        </>
      )}

      {tab === "double" && <Async q={doubles}>{(rows) => !rows.length ? <p className="state">{t("nothingWaiting")}</p> : (
        <div className="grid-2">
          {rows.map((v) => <CoachCard key={v.id} v={v} onDone={() => doubles.reload()} />)}
        </div>
      )}</Async>}

      {tab === "samples" && (
        <Async q={samples}>
          {(rows) => (
            <Table rows={rows} cols={[
              { key: "employee", label: t("rep"), className: "strong" },
              { key: "product", label: t("product") },
              { key: "issued", label: t("samplesIssued"), num: true },
              { key: "given", label: t("samplesGiven"), num: true },
              { key: "left", label: t("samplesLeft"), num: true, render: (s) => <strong>{n(s.left)}</strong> },
            ]} />
          )}
        </Async>
      )}
    </>
  );
}

/** Open a past day for a rep who missed logging visits in time. */
function UnlockCard({ employeeId, name }: { employeeId: string; name: string }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}/crm/unlocks`;
  const list = useApi<{ id: string; date: string; openUntil: string; openedBy: string | null; active: number }[]>(`${base}${qs({ employeeId })}`);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const [date, setDate] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const errText = useFieldError();
  const open = async () => {
    setErr(null);
    try {
      await api(base, { body: { employeeId, date } });
      setDate("");
      list.reload();
    } catch (e) {
      setErr(errOf(e, errText));
    }
  };
  const close = async (id: string) => {
    if (!(await ask.confirm(t("unlockCloseConfirm")))) return;
    await api(`${base}/${id}`, { method: "DELETE", body: {} }).catch(() => undefined);
    list.reload();
  };
  const active = (list.data ?? []).filter((x) => x.active);
  return (
    <Card title={`${t("openDate")} · ${name}`}>
      <p className="muted small">{t("openDateHint")}</p>
      <div className="toolbar">
        <DateInput value={date} max={yesterday} onChange={(e) => setDate(e.target.value)} />
        <button className="primary" disabled={!date} onClick={open}>{t("openDayBtn")}</button>
      </div>
      {err && <div className="form-error">{err}</div>}
      {active.length > 0 && (
        <ul className="visit-list compact">
          {active.map((x) => (
            <li key={x.id}>
              <div><b>{dmy(x.date)}</b> <span className="muted small">· {t("openUntil")} {dmy(x.openUntil)}{x.openedBy ? ` · ${x.openedBy}` : ""}</span></div>
              <button className="small" onClick={() => close(x.id)}>{t("closeDayBtn")}</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Confirm a double visit the rep shared, or (join) add yourself to one the rep logged without you. */
function CoachCard({ v, onDone, join, onCancel }: { v: Visit; onDone: () => void; join?: boolean; onCancel?: () => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  return (
    <Card title={`${join ? t("joinVisitTitle") + ": " : ""}${v.employee} · ${v.name}`} extra={<span className="muted small">{fmtDate(v.date)}</span>}>
      <p className="muted small"><OutcomeTag o={v.outcome} /> {[v.products, v.feedback, v.nextStep && `${t("pc_next")}: ${v.nextStep}`].filter(Boolean).join(" · ")}</p>
      <EntityForm
        fields={[
          { key: "rating", label: t("coachRating"), type: "select", options: [5, 4, 3, 2, 1].map((x) => ({ value: String(x), label: "★".repeat(x) })) },
          { key: "note", label: t("coachNote"), type: "textarea", wide: true },
        ]}
        submitLabel={t("confirmDoubleVisit")}
        onSubmit={async (x) => {
          const rating = x.rating ? Number(x.rating) : null;
          if (join) await api(`/c/${companyId}/crm/visits/${v.id}/join`, { body: { rating, note: x.note ?? null } });
          else await api(`/c/${companyId}/crm/visits/${v.id}/coach`, { body: { decision: "confirmed", rating, note: x.note ?? null } });
          onDone();
        }}
        extra={join
          ? <button type="button" className="wide" onClick={onCancel}>{t("cancel")}</button>
          : <button type="button" className="wide" onClick={async () => { await api(`/c/${companyId}/crm/visits/${v.id}/coach`, { body: { decision: "denied" } }); onDone(); }}>{t("wasNotThere")}</button>}
      />
    </Card>
  );
}

// ───────────────────────── Settings (owner) ─────────────────────────

export function CrmSettings() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const res = useApi<Settings>(`/c/${companyId}/crm/settings`);
  return <Async q={res}>{(s) => <CrmSettingsForm key={JSON.stringify(s)} s={s} onSaved={res.reload} />}</Async>;
}

function CrmSettingsForm({ s, onSaved }: { s: Settings; onSaved: () => void }) {
    const { t } = useI18n();
    const { companyId } = useParams();
    const [m, setM] = useState(s.matrix);
    const [num, setNum] = useState({ potentialA: s.potentialA, potentialB: s.potentialB, lateDays: s.lateDays, radiusM: s.radiusM, maxProducts: s.maxProducts, planOpensDay: s.planOpensDay });
    const [sp, setSp] = useState(s.specialties.join("\n"));
    const [da, setDa] = useState(s.doctorApprover ?? "");
    const positions = useApi<{ id: string; name: string; department: string; rank: number; active: number }[]>(`/c/${companyId}/positions`);
    const [msg, setMsg] = useState<string | null>(null);
    const errText = useFieldError();
    const save = async () => {
      setMsg(null);
      try {
        await api(`/c/${companyId}/crm/settings`, { method: "PUT", body: { matrix: m, ...num, specialties: sp.split("\n").map((x) => x.trim()).filter(Boolean), doctorApprover: da || null } });
        setMsg(t("saved"));
        onSaved();
      } catch (e) {
        setMsg(errOf(e, errText));
      }
    };
    const numField = (k: keyof typeof num, label: Key) => (
      <label key={k}><span>{t(label)}</span><input type="number" dir="ltr" value={num[k]} onChange={(e) => setNum({ ...num, [k]: Number(e.target.value) })} /></label>
    );
    return (
      <>
        <PageHead title={t("crmSettings")}><button className="primary" onClick={save}>{t("save")}</button></PageHead>
        {msg && <p className="notice">{msg}</p>}
        <div className="grid-2">
          <Card title={t("classMatrix")}>
            <p className="muted small">{t("classMatrixHint")}</p>
            <table className="matrix">
              <thead><tr><th>{t("potential")} \ {t("loyalty")}</th>{(["writer", "trial", "non"] as const).map((l) => <th key={l}>{t(LOY[l])}</th>)}</tr></thead>
              <tbody>
                {(["A", "B", "C"] as const).map((p) => (
                  <tr key={p}>
                    <th>{p}</th>
                    {(["writer", "trial", "non"] as const).map((l) => (
                      <td key={l}><input type="number" min={0} max={12} dir="ltr" value={m[p][l]} onChange={(e) => setM({ ...m, [p]: { ...m[p], [l]: Number(e.target.value) } })} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="entity-form" style={{ marginTop: 12 }}>
              {numField("potentialA", "potentialALimit")}
              {numField("potentialB", "potentialBLimit")}
            </div>
          </Card>
          <Card title={t("fieldRules")}>
            <div className="entity-form">
              {numField("maxProducts", "maxProductsVisit")}
              {numField("lateDays", "lateDaysAllowed")}
              {numField("radiusM", "radiusMeters")}
            </div>
          </Card>
          <Card title={t("doctorApproval")}>
            <p className="muted small">{t("doctorApprovalHint")}</p>
            <label className="block">
              <span>{t("doctorApprovedBy")}</span>
              <select value={da} onChange={(e) => setDa(e.target.value)}>
                <option value="">{t("directManager")}</option>
                {(positions.data ?? []).filter((p) => p.active || p.id === da).map((p) => (
                  <option key={p.id} value={p.id}>{p.department} · {p.name} {t("orAbove")}</option>
                ))}
              </select>
            </label>
          </Card>
          <Card title={t("targetSpecialties")}>
            <p className="muted small">{t("specialtiesHint")}</p>
            <textarea className="full" rows={12} value={sp} onChange={(e) => setSp(e.target.value)} />
          </Card>
        </div>
      </>
    );
}
