import { useState } from "react";
import { PrintButtons } from "../print";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { Drafts, FreshForm, useFormParam } from "../components/drafts";
import { EntityForm, send, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

export type Employee = {
  id: string; code: string; fullName: string; jobTitle: string | null; positionId: string | null; position: string | null; positionRank: number | null; departmentId: string | null; department: string | null;
  managerId: string | null; manager: string | null; phone: string | null; email: string | null; hireDate: string | null;
  status: "active" | "left"; leftDate: string | null; userId: string | null; login: string | null; repId: string | null; repCode: string | null; reports: number;
  dottedManagerId: string | null; dottedManager: string | null; dottedTeam: number;
};
export type Department = { id: string; name: string; parentId: string | null; active: number; headcount: number };
export type Position = { id: string; name: string; rank: number; active: number; departmentId: string; department: string; headcount: number };
type Member = { userId: string; fullName: string; active: number };

const useCanManage = () => {
  const role = useCompany()?.role ?? "";
  return role === "owner" || role === "accountant";
};

/** Everyone who works for the company: one list every module reads. */
export function Employees() {
  const { t } = useI18n();
  const errText = useFieldError();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const role = useCompany()?.role ?? "";
  const canEdit = useCanManage();
  const emps = useApi<Employee[]>(`${base}/employees`);
  const depts = useApi<Department[]>(`${base}/departments`);
  const positions = useApi<Position[]>(`${base}/positions`);
  const members = useApi<Member[]>(role === "owner" ? `${base}/members` : null);
  const [form, setForm] = useFormParam();
  const [leaving, setLeaving] = useState<{ emp: Employee; date: string; err: string } | null>(null);
  const [showLeft, setShowLeft] = useState(false);
  const reload = () => { emps.reload(); setForm(null); setLeaving(null); };

  const all = emps.data ?? [];
  const editing = (canEdit && form && form !== "new" && all.find((e) => e.id === form)) || null;
  const posOpts = (positions.data ?? []).filter((x) => x.active || x.id === editing?.positionId).map((x) => ({ value: x.id, label: `${x.department} · ${x.name}` }));
  const deptOpts = (depts.data ?? []).filter((d) => d.active || d.id === editing?.departmentId).map((d) => ({ value: d.id, label: d.name }));
  const managerOpts = all.filter((e) => e.status === "active" && e.id !== editing?.id).map((e) => ({ value: e.id, label: e.jobTitle ? `${e.fullName} · ${e.jobTitle}` : e.fullName }));
  const linkedUsers = new Set(all.filter((e) => e.userId && e.id !== editing?.id).map((e) => e.userId));
  const loginOpts = (members.data ?? []).filter((m) => m.active && !linkedUsers.has(m.userId)).map((m) => ({ value: m.userId, label: m.fullName }));

  const fields: Field[] = [
    { key: "fullName", label: t("name"), required: true, wide: true },
    { key: "positionId", label: t("position"), type: "select", options: posOpts, hint: t("positionHint") },
    { key: "jobTitle", label: t("jobTitle") },
    { key: "code", label: t("code"), hint: form === "new" ? t("codeAuto") : undefined },
    { key: "departmentId", label: t("department"), type: "select", options: deptOpts, hint: t("departmentFromPosition") },
    { key: "managerId", label: t("manager"), type: "select", options: managerOpts },
    { key: "phone", label: t("phone"), dir: "ltr" },
    { key: "email", label: t("email"), dir: "ltr" },
    { key: "hireDate", label: t("hiringDate"), type: "date" },
    ...(role === "owner" ? [{ key: "userId", label: t("linkedLogin"), type: "select" as const, options: loginOpts }] : []),
  ];

  async function markLeft() {
    if (!leaving) return;
    try {
      await send(`${base}/employees/${leaving.emp.id}/leave`, "POST", { leftDate: leaving.date });
      reload();
    } catch (e) {
      if (e instanceof ApiError) setLeaving({ ...leaving, err: errText((e.body?.fields?.leftDate as string) ?? e.message) });
    }
  }

  const rows = all.filter((e) => showLeft || e.status === "active");

  return (
    <>
      <PageHead title={t("employees")}>
        <label className="check"><input type="checkbox" checked={showLeft} onChange={(e) => setShowLeft(e.target.checked)} /> {t("left")}</label>
        {canEdit && !form && <button className="primary" onClick={() => setForm("new")}>{t("newEmployee")}</button>}
      </PageHead>

      {canEdit && (editing || form === "new") && (
        <Card title={editing ? `${t("edit")}: ${editing.fullName}` : t("newEmployee")}>
          <FreshForm><EntityForm key={editing?.id ?? "new"} fields={fields} initial={editing ?? undefined}
            submitLabel={editing ? t("saveChanges") : t("create")} onCancel={() => setForm(null)}
            draft={{ kind: "employee", refId: editing?.id, show: ["fullName"], onDelete: () => setForm(null) }}
            onSubmit={async (v, d) => { if (editing) await send(`${base}/employees/${editing.id}`, "PATCH", v, d); else await send(`${base}/employees`, "POST", v, d); reload(); }}
            extra={editing && editing.status === "active" ? (
              <button type="button" className="danger" onClick={() => { setForm(null); setLeaving({ emp: editing, date: today(), err: "" }); }}>{t("markLeft")}</button>
            ) : editing ? (
              <button type="button" onClick={async () => { await send(`${base}/employees/${editing.id}/rehire`, "POST", {}); reload(); }}>{t("rehire")}</button>
            ) : undefined} /></FreshForm>
        </Card>
      )}
      {canEdit && <Drafts kinds={["employee"]} />}

      {leaving && (
        <Card title={`${t("markLeft")}: ${leaving.emp.fullName}`}>
          <p className="muted small">{t("leaveHint")}</p>
          <div className="inline-form">
            <label>{t("leftDate")} <DateInput value={leaving.date} onChange={(e) => setLeaving({ ...leaving, date: e.target.value })} /></label>
            <button className="danger" onClick={markLeft}>{t("markLeft")}</button>
            <button onClick={() => setLeaving(null)}>{t("cancel")}</button>
          </div>
          {leaving.err && <div className="field-error">{leaving.err}</div>}
        </Card>
      )}

      <Card>
        <Async q={emps}>
          {() => (
            <Table rows={rows} onRow={canEdit ? (e) => { setLeaving(null); setForm(e.id); } : undefined} cols={[
              { key: "code", label: t("code"), className: "muted" },
              { key: "fullName", label: t("name"), className: "strong", render: (e) => <>{e.fullName}{e.repCode && <span className="tag">{t("repRecord")} {e.repCode}</span>}</> },
              { key: "position", label: t("position"), value: (e) => e.positionRank ?? -1, render: (e) => e.position ?? "" },
              { key: "jobTitle", label: t("jobTitle"), render: (e) => e.jobTitle ?? "" },
              { key: "department", label: t("department"), render: (e) => e.department ?? "" },
              { key: "manager", label: t("manager"), render: (e) => e.manager ?? <span className="muted">—</span> },
              { key: "reports", label: t("directReports"), num: true, render: (e) => (e.reports ? n(e.reports) : "") },
              { key: "hireDate", label: t("hiringDate"), render: (e) => (e.hireDate ? fmtDate(e.hireDate) : "") },
              { key: "login", label: t("linkedLogin"), render: (e) => e.login ?? <span className="muted">{t("noLogin")}</span> },
              { key: "status", label: t("status"), render: (e) => <Badge value={e.status === "active" ? "active" : "inactive"} label={e.status === "left" ? `${t("left")} ${e.leftDate ? fmtDate(e.leftDate) : ""}` : undefined} /> },
            ]} />
          )}
        </Async>
      </Card>

    </>
  );
}

type Node = Employee & { children: Node[] };

/** The reporting tree, drawn from each employee's manager. */
export function OrgChart() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const role = useCompany()?.role ?? "";
  const emps = useApi<Employee[]>(`/c/${companyId}/employees`);

  return (
    <>
      <PageHead title={t("orgChart")}>
        <PrintButtons />
      </PageHead>
      <p className="hint">{t("orgChartHint")}</p>
      <Async q={emps}>
        {(all) => {
          const active = all.filter((e) => e.status === "active");
          const byId = new Map<string, Node>(active.map((e) => [e.id, { ...e, children: [] }]));
          const roots: Node[] = [];
          for (const node of byId.values()) {
            const parent = node.managerId ? byId.get(node.managerId) : undefined;
            if (parent) parent.children.push(node);
            else roots.push(node);
          }
          const sortTree = (list: Node[]) => {
            list.sort((a, b) => b.children.length - a.children.length || a.fullName.localeCompare(b.fullName));
            list.forEach((x) => sortTree(x.children));
          };
          sortTree(roots);
          // People with reports are the chart; people with nobody above or below wait in a list.
          const heads = roots.filter((r) => r.children.length);
          const loose = roots.filter((r) => !r.children.length);
          return (
            <>
              {heads.length > 0 && (
                <Card>
                  <ul className="org-tree">{heads.map((r) => <OrgNode key={r.id} node={r} />)}</ul>
                </Card>
              )}
              {loose.length > 0 && (
                <Card title={`${t("noManagerYet")} (${n(loose.length)})`}>
                  <div className="org-loose">{loose.map((e) => <PersonBox key={e.id} e={e} />)}</div>
                </Card>
              )}
              {!active.length && <Card><p className="muted">{t("noData")}</p></Card>}
              {(role === "owner" || role === "sales_manager") && active.length > 0 && <DottedTeams active={active} onSaved={emps.reload} />}
            </>
          );
        }}
      </Async>
    </>
  );
}

function PersonBox({ e }: { e: Node }) {
  const { t } = useI18n();
  return (
    <div className="org-box">
      <div className="org-name">{e.fullName}</div>
      <div className="org-sub">{[e.position, e.jobTitle, e.department].filter(Boolean).join(" · ") || (e.repCode ? `${t("repRecord")} ${e.repCode}` : "")}</div>
      {e.children.length > 0 && <div className="org-count">{n(e.children.length)} {t("directReports")}</div>}
      {e.dottedTeam > 0 && <div className="org-count"><Badge value="dottedManager" /> {n(e.dottedTeam)}</div>}
      {e.dottedManager && <div className="org-sub org-dotted">┄ {e.dottedManager} ({t("dottedVia")})</div>}
    </div>
  );
}

function OrgNode({ node }: { node: Node }) {
  return (
    <li>
      <PersonBox e={node} />
      {node.children.length > 0 && <ul>{node.children.map((c) => <OrgNode key={c.id} node={c} />)}</ul>}
    </li>
  );
}

/**
 * Dotted-line teams: a senior rep acting as supervisor for reps the manager picks.
 * Each rep keeps their own manager; the lead sees their work and approves first.
 */
function DottedTeams({ active, onSaved }: { active: Employee[]; onSaved: () => void }) {
  const { t } = useI18n();
  const errText = useFieldError();
  const { companyId } = useParams();
  const [edit, setEdit] = useState<{ lead: string; members: string[] } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const byId = new Map(active.map((e) => [e.id, e]));
  const leads = active.filter((e) => e.dottedTeam > 0);
  const reps = active.filter((e) => e.repId);
  const above = (id: string) => {
    const out = new Set<string>();
    for (let cur = byId.get(id)?.managerId ?? null; cur && !out.has(cur); cur = byId.get(cur)?.managerId ?? null) out.add(cur);
    return out;
  };
  const save = async (lead: string, members: string[]) => {
    setBusy(true);
    setErr("");
    try {
      await api(`/c/${companyId}/employees/${lead}/dotted-team`, { method: "PUT", body: { memberIds: members } });
      setEdit(null);
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiError ? errText(Object.values((e.body as { fields?: Record<string, string> })?.fields ?? {})[0] ?? e.message) : String(e));
    } finally {
      setBusy(false);
    }
  };
  const choices = edit?.lead ? reps.filter((e) => e.id !== edit.lead && !above(edit.lead).has(e.id)) : [];
  return (
    <Card title={t("dottedTeams")}>
      <p className="hint">{t("dottedHint")}</p>
      {leads.length === 0 && !edit && <p className="muted">{t("dottedNone")}</p>}
      {leads.map((l) => (
        <div key={l.id} className="dotted-row">
          <strong>{l.fullName}</strong>
          <span className="muted"> → {active.filter((e) => e.dottedManagerId === l.id).map((e) => e.fullName).join("، ")}</span>
          {" "}
          <button className="link" onClick={() => setEdit({ lead: l.id, members: active.filter((e) => e.dottedManagerId === l.id).map((e) => e.id) })}>{t("edit")}</button>
        </div>
      ))}
      {!edit && <button onClick={() => setEdit({ lead: "", members: [] })}>{t("dottedAdd")}</button>}
      {edit && (
        <div className="dotted-edit">
          <label>{t("dottedLead")}{" "}
            <select value={edit.lead} onChange={(e) => setEdit({ lead: e.target.value, members: active.filter((x) => x.dottedManagerId === e.target.value).map((x) => x.id) })}>
              <option value="">—</option>
              {reps.map((e) => <option key={e.id} value={e.id}>{e.fullName}{e.position ? ` · ${e.position}` : ""}</option>)}
            </select>
          </label>
          {edit.lead && (
            <fieldset className="dotted-pick">
              <legend>{t("dottedPickReps")}</legend>
              {choices.map((e) => (
                <label key={e.id} className="check">
                  <input type="checkbox" checked={edit.members.includes(e.id)}
                    onChange={(x) => setEdit({ ...edit, members: x.target.checked ? [...edit.members, e.id] : edit.members.filter((m) => m !== e.id) })} />
                  {" "}{e.fullName}{e.manager ? <span className="muted"> · {e.manager}</span> : null}
                  {e.dottedManager && e.dottedManagerId !== edit.lead ? <span className="muted"> ({t("dottedManager")}: {e.dottedManager})</span> : null}
                </label>
              ))}
            </fieldset>
          )}
          {err && <p className="error">{err}</p>}
          <div className="import-actions">
            <button className="primary" disabled={busy || !edit.lead || (!edit.members.length && !leads.some((l) => l.id === edit.lead))}
              onClick={() => (edit.members.length || leads.some((l) => l.id === edit.lead) ? save(edit.lead, edit.members) : setErr(t("dottedPickOne")))}>{t("save")}</button>
            {leads.some((l) => l.id === edit.lead) && <button disabled={busy} onClick={() => save(edit.lead, [])}>{t("dottedStop")}</button>}
            <button disabled={busy} onClick={() => { setEdit(null); setErr(""); }}>{t("cancel")}</button>
          </div>
        </div>
      )}
    </Card>
  );
}
