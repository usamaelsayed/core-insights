import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError } from "../api";
import { Drafts, FreshForm, useFormParam } from "../components/drafts";
import { SyncBar, useSynced } from "../components/sync";
import { EntityForm, send, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, Kpi, PageHead, Table } from "../components/ui";
import { date as fmtDate, egp, n, today } from "../format";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import type { Position } from "./People";
import { ask } from "../components/dialog";

type Step = { kind: "manager" | "manager2" | "position" | "pay"; positionId?: string; position?: string | null };
type ServiceType = { id: string; name: string; steps: Step[]; active: number; used: number };
type Row = {
  id: string; status: string; step: number; steps: Step[]; description: string; plannedDate: string; estCost: number;
  paidAmount: number | null; paidOn: string | null; deliveredOn: string | null; deliveryNote: string | null; returnNote: string | null;
  createdAt: string; doctorId: string; doctor: string; specialty: string | null; employeeId: string; rep: string; typeId: string; type: string;
  approverId: string | null; approver: string | null; waitingOnMe?: boolean;
};
type Detail = Row & {
  events: { action: string; step: number | null; note: string | null; amount: number | null; at: string; who: string | null }[];
  can: { decide: boolean; pay: boolean; deliver: boolean; resubmit: boolean; cancel: boolean };
};
type Doctor = { id: string; name: string; specialty: string | null; status: string; brick: string | null };
type Category = { id: string; name: string; flow: string; active: number };

const STATUS_TONE: Record<string, string> = {
  pending: "warn", returned: "warn", to_pay: "warn", approved: "info", delivered: "ok", rejected: "bad", cancelled: "inactive",
};
const FILTERS = ["open", "waitingOnMe", "to_pay", "approved", "delivered", "all"] as const;

/** The label of one step of a chain. */
function useStepLabel() {
  const { t } = useI18n();
  return (s: Step) => (s.kind === "position" ? s.position ?? t("stepPosition") : t(`step_${s.kind}` as Key));
}

/** CRM › Activities: services to doctors, through their approval chain. */
export function Activities() {
  const { activityId } = useParams();
  return activityId ? <ActivityDetail id={activityId} /> : <ActivityList />;
}

function ActivityList() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}/crm`;
  const role = useCompany()?.role ?? "";
  const nav = useNavigate();
  const list = useApi<{ me: string | null; rows: Row[] }>(`${base}/activities`, true);
  const types = useApi<ServiceType[]>(`${base}/service-types`, true);
  const doctors = useApi<Doctor[]>(`${base}/doctors`, true);
  useSynced(list.reload);
  const [later, setLater] = useState(false);
  const [form, setForm] = useFormParam();
  const adding = form === "new";
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("open");

  const activeTypes = (types.data ?? []).filter((x) => x.active);
  const fields: Field[] = [
    { key: "doctorId", label: t("doctor"), type: "select", required: true, wide: true,
      options: (doctors.data ?? []).filter((d) => d.status === "approved").map((d) => ({ value: d.id, label: [d.name, d.specialty, d.brick].filter(Boolean).join(" · ") })) },
    { key: "typeId", label: t("serviceType"), type: "select", required: true, options: activeTypes.map((x) => ({ value: x.id, label: x.name })) },
    { key: "plannedDate", label: t("plannedDate"), type: "date", required: true },
    { key: "estCost", label: `${t("estCost")} (${t("egp")})`, type: "money", required: true },
    { key: "description", label: t("description"), type: "textarea", required: true, wide: true },
  ];

  return (
    <>
      <PageHead title={t("activities")}>
        {!adding && <button className="primary" onClick={() => setForm("new")}>{t("newActivity")}</button>}
      </PageHead>
      {adding && types.data && doctors.data && (
        <Card title={t("newActivity")}>
          {!activeTypes.length ? (
            <p className="muted">{t("noServiceTypes")}{role === "owner" && <> · <Link to="../settings?tab=crmTab">{t("settings")}</Link></>}</p>
          ) : (
            <FreshForm><EntityForm fields={fields} defaults={{ plannedDate: today() }} submitLabel={t("sendRequest")} onCancel={() => setForm(null)}
              draft={{ kind: "activity", show: ["doctorId", "typeId"], onDelete: () => setForm(null),
                later: (v) => ({ path: `${base}/activities`, body: { plannedDate: today(), ...v } }), onLater: () => { setForm(null); setLater(true); } }}
              onSubmit={async (v, d) => {
                const r = await send(`${base}/activities`, "POST", { plannedDate: today(), ...v }, d) as { id: string };
                nav(`../crm-activities/${r.id}`);
              }} /></FreshForm>
          )}
        </Card>
      )}
      {later && <p className="notice">{t("sentLater")}</p>}
      <SyncBar />
      <Drafts kinds={["activity"]} />
      <Async q={list}>
        {(d) => {
          const rows = d.rows;
          const open = (r: Row) => ["pending", "returned", "to_pay", "approved"].includes(r.status);
          const shown = rows.filter((r) =>
            filter === "all" ? true : filter === "open" ? open(r) : filter === "waitingOnMe" ? r.waitingOnMe : r.status === filter);
          const spent = rows.filter((r) => r.paidAmount).reduce((a, r) => a + (r.paidAmount ?? 0), 0);
          return (
            <>
              <div className="kpis compact">
                <Kpi label={t("waitingOnMe")} value={n(rows.filter((r) => r.waitingOnMe).length)} tone={rows.some((r) => r.waitingOnMe) ? "warn" : undefined} />
                <Kpi label={t("inProgress")} value={n(rows.filter(open).length)} />
                <Kpi label={t("delivered")} value={n(rows.filter((r) => r.status === "delivered").length)} />
                <Kpi label={t("paidTotal")} value={egp(spent, false)} sub={t("egp")} />
              </div>
              <div className="tabs">
                {FILTERS.filter((f) => f !== "to_pay" || role === "owner" || role === "accountant").map((f) => (
                  <button key={f} className={filter === f ? "active" : ""} onClick={() => setFilter(f)}>{t(f === "open" ? "inProgress" : f === "all" ? "allStatuses" : (`tab_${f}` as Key))}</button>
                ))}
              </div>
              <ActivityTable rows={shown} />
            </>
          );
        }}
      </Async>
    </>
  );
}

/** Activities as a table; also used on the doctor card. */
export function ActivityTable({ rows, hideDoctor }: { rows: Row[]; hideDoctor?: boolean }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const stepLabel = useStepLabel();
  return (
    <Card>
      <Table rows={rows} onRow={(r) => nav(`/c/${companyId}/crm-activities/${r.id}`)} empty={t("noActivities")} brief={(r) => ({ title: hideDoctor ? r.type : r.doctor, side: egp(r.paidAmount ?? r.estCost), sub: [hideDoctor ? null : r.type, r.rep, fmtDate(r.createdAt.slice(0, 10))].filter(Boolean).join(" · "), badge: <Badge value={STATUS_TONE[r.status] ?? "info"} label={t(r.waitingOnMe ? "waitingOnMe" : (`act_${r.status}` as Key))} /> })} cols={[
        { key: "createdAt", label: t("date"), render: (r) => fmtDate(r.createdAt.slice(0, 10)) },
        ...(hideDoctor ? [] : [{ key: "doctor", label: t("doctor"), className: "strong" } as const]),
        { key: "type", label: t("serviceType") },
        { key: "rep", label: t("rep") },
        { key: "estCost", label: t("estCost"), num: true, render: (r) => egp(r.estCost) },
        { key: "paidAmount", label: t("paid"), num: true, render: (r) => (r.paidAmount != null ? egp(r.paidAmount) : "") },
        { key: "status", label: t("status"), render: (r) => (
          <>
            <Badge value={STATUS_TONE[r.status] ?? "info"} label={t(`act_${r.status}` as Key)} />
            {r.status === "pending" && <span className="muted small"> {stepLabel(r.steps[r.step])}{r.approver ? ` · ${r.approver}` : ""}</span>}
            {r.waitingOnMe && <span className="tag">{t("waitingOnMe")}</span>}
          </>
        ) },
      ]} />
    </Card>
  );
}

function ActivityDetail({ id }: { id: string }) {
  const { t } = useI18n();
  const errText = useFieldError();
  const { companyId } = useParams();
  const base = `/c/${companyId}/crm`;
  const q = useApi<Detail>(`${base}/activities/${id}`);
  const types = useApi<ServiceType[]>(`${base}/service-types`);
  const doctors = useApi<Doctor[]>(`${base}/doctors`);
  const stepLabel = useStepLabel();
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useFormParam();
  const editing = form === "edit";

  async function act(path: string, body: Record<string, unknown>) {
    setErr("");
    setBusy(true);
    try {
      await send(`${base}/activities/${id}/${path}`, "POST", body);
      setNote("");
      q.reload();
    } catch (e) {
      setErr(e instanceof ApiError ? errText((Object.values(e.body?.fields ?? {})[0] as string) ?? e.body?.detail ?? e.message) : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Async q={q}>
      {(a) => {
        const done = (i: number) => a.status === "delivered" || (["approved"].includes(a.status) ? true : i < a.step);
        return (
          <>
            <PageHead title={`${a.type} · د. ${a.doctor}`}>
              <Link to="../crm-activities" className="small">{t("back")}</Link>
            </PageHead>
            <Card>
              <dl className="facts">
                <div><dt>{t("status")}</dt><dd><Badge value={STATUS_TONE[a.status] ?? "info"} label={t(`act_${a.status}` as Key)} /></dd></div>
                <div><dt>{t("rep")}</dt><dd>{a.rep}</dd></div>
                <div><dt>{t("doctor")}</dt><dd>{a.doctor}{a.specialty ? ` · ${a.specialty}` : ""}</dd></div>
                <div><dt>{t("plannedDate")}</dt><dd>{fmtDate(a.plannedDate)}</dd></div>
                <div><dt>{t("estCost")}</dt><dd>{egp(a.estCost)}</dd></div>
                {a.paidAmount != null && <div><dt>{t("paid")}</dt><dd>{egp(a.paidAmount)} · {fmtDate(a.paidOn)}</dd></div>}
                {a.deliveredOn && <div><dt>{t("deliveredOn")}</dt><dd>{fmtDate(a.deliveredOn)}{a.deliveryNote ? ` · ${a.deliveryNote}` : ""}</dd></div>}
                <div className="wide"><dt>{t("description")}</dt><dd>{a.description}</dd></div>
              </dl>
              {a.status === "returned" && a.returnNote && <p className="notice warn">{t("returnedWithNote")}: {a.returnNote}</p>}
            </Card>

            <Card title={t("approvalChain")}>
              <ol className="chain">
                {a.steps.map((s, i) => (
                  <li key={i} className={done(i) ? "done" : i === a.step && ["pending", "to_pay"].includes(a.status) ? "current" : ""}>
                    <b>{stepLabel(s)}</b>
                    {i === a.step && a.status === "pending" && a.approver && <span className="muted small"> · {a.approver}</span>}
                  </li>
                ))}
                <li className={a.status === "delivered" ? "done" : a.status === "approved" ? "current" : ""}><b>{t("step_deliver")}</b></li>
              </ol>
            </Card>

            {(a.can.decide || a.can.cancel) && (
              <Card title={t("yourAction")}>
                {a.can.decide && (
                  <>
                    <label className="block">{t("note")}<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("noteNeededToReturn")} /></label>
                    <div className="entry-actions">
                      <button className="danger" disabled={busy} onClick={() => act("decide", { decision: "reject", note })}>{t("reject")}</button>
                      <button disabled={busy} onClick={() => act("decide", { decision: "return", note })}>{t("returnToRep")}</button>
                      <button className="primary" disabled={busy} onClick={() => act("decide", { decision: "approve", note })}>{t("approve")}</button>
                    </div>
                  </>
                )}
                {a.can.cancel && !a.can.decide && (
                  <button className="danger" disabled={busy} onClick={async () => (await ask.confirm(t("confirmWithdraw"), { danger: true })) && act("cancel", {})}>{t("withdraw")}</button>
                )}
                {err && <div className="form-error">{err}</div>}
              </Card>
            )}

            {a.can.pay && <PayCard a={a} onDone={q.reload} />}

            {a.can.deliver && (
              <Card title={t("confirmDelivery")}>
                <EntityForm fields={[
                  { key: "date", label: t("deliveredOn"), type: "date", required: true },
                  { key: "note", label: t("note"), type: "textarea", wide: true },
                ]} defaults={{ date: today() }} submitLabel={t("confirmDelivery")}
                  onSubmit={async (v) => { await send(`${base}/activities/${id}/deliver`, "POST", { date: today(), ...v }); q.reload(); }} />
              </Card>
            )}

            {a.can.resubmit && (
              <Card title={t("editAndResend")}>
                {!editing ? <button className="primary" onClick={() => setForm("edit")}>{t("editAndResend")}</button> : doctors.data && types.data && (
                  <FreshForm><EntityForm
                    draft={{ kind: "activity", refId: id, show: ["doctorId", "typeId"], onDelete: () => setForm(null) }}
                    fields={[
                      { key: "doctorId", label: t("doctor"), type: "select", required: true, wide: true, options: (doctors.data ?? []).filter((d) => d.status === "approved").map((d) => ({ value: d.id, label: d.name })) },
                      { key: "typeId", label: t("serviceType"), type: "select", required: true, options: (types.data ?? []).filter((x) => x.active).map((x) => ({ value: x.id, label: x.name })) },
                      { key: "plannedDate", label: t("plannedDate"), type: "date", required: true },
                      { key: "estCost", label: `${t("estCost")} (${t("egp")})`, type: "money", required: true },
                      { key: "description", label: t("description"), type: "textarea", required: true, wide: true },
                    ]}
                    initial={a as unknown as Record<string, unknown>} submitLabel={t("sendRequest")} onCancel={() => setForm(null)}
                    onSubmit={async (v, d) => {
                      await send(`${base}/activities/${id}/resubmit`, "POST", { doctorId: a.doctorId, typeId: a.typeId, plannedDate: a.plannedDate, estCost: a.estCost, description: a.description, ...v }, d);
                      setForm(null);
                      q.reload();
                    }} /></FreshForm>
                )}
              </Card>
            )}

            <Card title={t("history")}>
              <ul className="timeline">
                {a.events.map((e, i) => (
                  <li key={i}>
                    <b>{t(`ev_${e.action}` as Key)}</b>
                    {e.step != null && a.steps[e.step] && e.action !== "submit" && <span className="muted"> · {stepLabel(a.steps[e.step])}</span>}
                    {e.amount != null && <span> · {egp(e.amount)}</span>}
                    <div className="muted small">{[e.who, new Date(e.at).toLocaleString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" · ")}</div>
                    {e.note && <div>{e.note}</div>}
                  </li>
                ))}
              </ul>
            </Card>
          </>
        );
      }}
    </Async>
  );
}

function PayCard({ a, onDone }: { a: Detail; onDone: () => void }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const cats = useApi<Category[]>(`/c/${companyId}/cash-categories`);
  const out = (cats.data ?? []).filter((c) => c.flow === "out" && c.active);
  const guess = out.find((c) => /خدمات|تسويق|marketing|promot|doctor/i.test(c.name))?.id;
  return (
    <Card title={t("recordPayment")}>
      <p className="muted small">{t("payGoesToCashBook")}</p>
      {cats.data && (
        <EntityForm
          fields={[
            { key: "amount", label: `${t("amount")} (${t("egp")})`, type: "money", required: true },
            { key: "date", label: t("date"), type: "date", required: true },
            { key: "method", label: t("method"), type: "select", required: true, options: ["cash", "vf_cash", "instapay", "bank_transfer", "cheque"].map((m) => ({ value: m, label: t(m as Key) })) },
            { key: "categoryId", label: t("category"), type: "select", required: true, options: out.map((c) => ({ value: c.id, label: c.name })) },
          ]}
          initial={{ amount: a.estCost, date: today(), method: "cash", categoryId: guess }}
          submitLabel={t("recordPayment")}
          onSubmit={async (v) => { await send(`/c/${companyId}/crm/activities/${a.id}/pay`, "POST", { amount: a.estCost, date: today(), method: "cash", categoryId: guess, ...v }); onDone(); }} />
      )}
    </Card>
  );
}

// ───────────────────────── Settings › Visits: service types and their chains ─────────────────────────

export function ServiceTypes() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const owner = useCompany()?.role === "owner";
  const types = useApi<ServiceType[]>(`${base}/crm/service-types`);
  const positions = useApi<Position[]>(`${base}/positions`);
  const [editing, setEditing] = useState<ServiceType | "new" | null>(null);
  const stepLabel = useStepLabel();
  const posName = new Map((positions.data ?? []).map((p) => [p.id, `${p.department} · ${p.name}`]));

  return (
    <Card title={t("serviceTypes")} extra={owner && !editing && <button className="small" onClick={() => setEditing("new")}>{t("add")}</button>}>
      <p className="muted small">{t("serviceTypesHint")}</p>
      {editing && (
        <TypeEditor key={typeof editing === "object" ? editing.id : "new"} row={typeof editing === "object" ? editing : null} positions={positions.data ?? []}
          onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); types.reload(); }} />
      )}
      <Async q={types}>
        {(rows) => (
          <Table rows={rows} onRow={owner ? (r) => setEditing(r) : undefined} empty={t("noServiceTypes")} cols={[
            { key: "name", label: t("name"), className: "strong" },
            { key: "steps", label: t("approvalChain"), render: (r) => [...r.steps.map((s) => (s.kind === "position" ? posName.get(s.positionId!) ?? t("stepPosition") : stepLabel(s))), t("step_deliver")].join(" ← ") },
            { key: "used", label: t("requests"), num: true, render: (r) => n(r.used) },
            { key: "active", label: t("status"), render: (r) => <Badge value={r.active ? "active" : "inactive"} /> },
          ]} />
        )}
      </Async>
    </Card>
  );
}

function TypeEditor({ row, positions, onCancel, onSaved }: { row: ServiceType | null; positions: Position[]; onCancel: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const errText = useFieldError();
  const { companyId } = useParams();
  const [name, setName] = useState(row?.name ?? "");
  const [steps, setSteps] = useState<Step[]>(row?.steps ?? [{ kind: "manager" }]);
  const [active, setActive] = useState(row ? !!row.active : true);
  const [err, setErr] = useState("");
  const set = (i: number, s: Step) => setSteps(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    setSteps(next);
  };

  async function save() {
    setErr("");
    const body = { name, steps: steps.map((s) => (s.kind === "position" ? { kind: s.kind, positionId: s.positionId } : { kind: s.kind })), ...(row ? { active } : {}) };
    try {
      if (row) await send(`/c/${companyId}/crm/service-types/${row.id}`, "PATCH", body);
      else await send(`/c/${companyId}/crm/service-types`, "POST", body);
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? errText(Object.values(e.body?.fields ?? {})[0] as string) : String(e));
    }
  }

  return (
    <div className="type-editor">
      <label className="block">{t("name")} *<input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("serviceTypeExample")} /></label>
      <div className="muted small">{t("approvalChain")}</div>
      <ol className="chain edit">
        {steps.map((s, i) => (
          <li key={i}>
            <select value={s.kind} onChange={(e) => set(i, { kind: e.target.value as Step["kind"], positionId: undefined })}>
              {(["manager", "manager2", "position", "pay"] as const).map((k) => <option key={k} value={k}>{t(k === "position" ? "stepPosition" : (`step_${k}` as Key))}</option>)}
            </select>
            {s.kind === "position" && (
              <select value={s.positionId ?? ""} onChange={(e) => set(i, { kind: "position", positionId: e.target.value })}>
                <option value="">{t("choose")}</option>
                {positions.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.department} · {p.name}</option>)}
              </select>
            )}
            <button type="button" className="small" onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
            <button type="button" className="small" onClick={() => move(i, 1)} disabled={i === steps.length - 1}>↓</button>
            <button type="button" className="small" onClick={() => setSteps(steps.filter((_, j) => j !== i))} disabled={steps.length === 1}>✕</button>
          </li>
        ))}
        <li className="muted">{t("step_deliver")}</li>
      </ol>
      <button type="button" className="small" onClick={() => setSteps([...steps, { kind: "manager2" }])} disabled={steps.length >= 8}>+ {t("addStep")}</button>
      {row && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> {t("active")}</label>}
      {err && <div className="form-error">{err}</div>}
      <div className="entry-actions">
        <button type="button" onClick={onCancel}>{t("cancel")}</button>
        <button type="button" className="primary" onClick={save}>{row ? t("saveChanges") : t("create")}</button>
      </div>
    </div>
  );
}

/** On the doctor card: the services this doctor received, and what they cost. */
export function DoctorActivities({ doctorId }: { doctorId: string }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const q = useApi<{ rows: Row[] }>(`/c/${companyId}/crm/activities?doctorId=${doctorId}`);
  return (
    <Async q={q}>
      {(d) => {
        const paid = d.rows.reduce((a, r) => a + (r.paidAmount ?? 0), 0);
        return (
          <>
            <h3 className="section-title">{t("activities")} · {n(d.rows.filter((r) => r.status === "delivered").length)} {t("delivered")} · {egp(paid)} {t("egp")}</h3>
            <ActivityTable rows={d.rows} hideDoctor />
          </>
        );
      }}
    </Async>
  );
}
