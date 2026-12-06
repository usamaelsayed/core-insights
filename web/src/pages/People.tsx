import { useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "../api";
import { EntityForm, send, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n, type Key } from "../i18n";

const LEVELS = ["medical_rep", "senior_rep", "supervisor", "district_manager", "area_manager", "sales_manager", "bu_head"];
import { useCompany } from "../Layout";
import { useApi } from "../session";

export type Employee = {
  id: string; code: string; fullName: string; jobTitle: string | null; level: string | null; departmentId: string | null; department: string | null;
  managerId: string | null; manager: string | null; phone: string | null; email: string | null; hireDate: string | null;
  status: "active" | "left"; leftDate: string | null; userId: string | null; login: string | null; repId: string | null; repCode: string | null; reports: number;
};
type Department = { id: string; name: string; parentId: string | null; active: number; headcount: number };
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
  const members = useApi<Member[]>(role === "owner" ? `${base}/members` : null);
  const [form, setForm] = useState<"new" | Employee | null>(null);
  const [deptForm, setDeptForm] = useState<"new" | Department | null>(null);
  const [leaving, setLeaving] = useState<{ emp: Employee; date: string; err: string } | null>(null);
  const [showLeft, setShowLeft] = useState(false);
  const reload = () => { emps.reload(); depts.reload(); setForm(null); setDeptForm(null); setLeaving(null); };

  const all = emps.data ?? [];
  const editing = form && typeof form === "object" ? form : null;
  const deptOpts = (depts.data ?? []).filter((d) => d.active || d.id === editing?.departmentId).map((d) => ({ value: d.id, label: d.name }));
  const managerOpts = all.filter((e) => e.status === "active" && e.id !== editing?.id).map((e) => ({ value: e.id, label: e.jobTitle ? `${e.fullName} · ${e.jobTitle}` : e.fullName }));
  const linkedUsers = new Set(all.filter((e) => e.userId && e.id !== editing?.id).map((e) => e.userId));
  const loginOpts = (members.data ?? []).filter((m) => m.active && !linkedUsers.has(m.userId)).map((m) => ({ value: m.userId, label: m.fullName }));

  const fields: Field[] = [
    { key: "fullName", label: t("name"), required: true, wide: true },
    { key: "level", label: t("jobLevel"), type: "select", options: LEVELS.map((l) => ({ value: l, label: t(`lvl_${l}` as Key) })) },
    { key: "jobTitle", label: t("jobTitle") },
    { key: "code", label: t("code"), hint: form === "new" ? t("codeAuto") : undefined },
    { key: "departmentId", label: t("department"), type: "select", options: deptOpts },
    { key: "managerId", label: t("manager"), type: "select", options: managerOpts },
    { key: "phone", label: t("phone"), dir: "ltr" },
    { key: "email", label: t("email"), dir: "ltr" },
    { key: "hireDate", label: t("hiringDate"), type: "date" },
    ...(role === "owner" ? [{ key: "userId", label: t("linkedLogin"), type: "select" as const, options: loginOpts }] : []),
  ];
  const deptFields: Field[] = [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "parentId", label: t("parentDepartment"), type: "select", options: (depts.data ?? []).filter((d) => d.active && (typeof deptForm !== "object" || d.id !== deptForm?.id)).map((d) => ({ value: d.id, label: d.name })) },
    ...(deptForm && typeof deptForm === "object" ? [{ key: "active", label: t("active"), type: "checkbox" as const }] : []),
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
        {canEdit && !form && <button onClick={() => setDeptForm("new")}>{t("newDepartment")}</button>}
        {canEdit && !form && <button className="primary" onClick={() => setForm("new")}>{t("newEmployee")}</button>}
      </PageHead>

      {form && (
        <Card title={editing ? `${t("edit")}: ${editing.fullName}` : t("newEmployee")}>
          <EntityForm key={editing?.id ?? "new"} fields={fields} initial={editing ?? undefined}
            submitLabel={editing ? t("saveChanges") : t("create")} onCancel={() => setForm(null)}
            onSubmit={async (v) => { if (editing) await send(`${base}/employees/${editing.id}`, "PATCH", v); else await send(`${base}/employees`, "POST", v); reload(); }}
            extra={editing && editing.status === "active" ? (
              <button type="button" className="danger" onClick={() => { setForm(null); setLeaving({ emp: editing, date: today(), err: "" }); }}>{t("markLeft")}</button>
            ) : editing ? (
              <button type="button" onClick={async () => { await send(`${base}/employees/${editing.id}/rehire`, "POST", {}); reload(); }}>{t("rehire")}</button>
            ) : undefined} />
        </Card>
      )}

      {leaving && (
        <Card title={`${t("markLeft")}: ${leaving.emp.fullName}`}>
          <p className="muted small">{t("leaveHint")}</p>
          <div className="inline-form">
            <label>{t("leftDate")} <input type="date" value={leaving.date} onChange={(e) => setLeaving({ ...leaving, date: e.target.value })} /></label>
            <button className="danger" onClick={markLeft}>{t("markLeft")}</button>
            <button onClick={() => setLeaving(null)}>{t("cancel")}</button>
          </div>
          {leaving.err && <div className="field-error">{leaving.err}</div>}
        </Card>
      )}

      {deptForm && (
        <Card title={typeof deptForm === "object" ? `${t("edit")}: ${deptForm.name}` : t("newDepartment")}>
          <EntityForm key={typeof deptForm === "object" ? deptForm.id : "new"} fields={deptFields} initial={typeof deptForm === "object" ? deptForm : undefined}
            submitLabel={typeof deptForm === "object" ? t("saveChanges") : t("create")} onCancel={() => setDeptForm(null)}
            onSubmit={async (v) => { if (typeof deptForm === "object") await send(`${base}/departments/${deptForm.id}`, "PATCH", v); else await send(`${base}/departments`, "POST", v); reload(); }} />
        </Card>
      )}

      <Card>
        <Async q={emps}>
          {() => (
            <Table rows={rows} onRow={canEdit ? (e) => { setLeaving(null); setForm(e); } : undefined} cols={[
              { key: "code", label: t("code"), className: "muted" },
              { key: "fullName", label: t("name"), className: "strong", render: (e) => <>{e.fullName}{e.repCode && <span className="tag">{t("repRecord")} {e.repCode}</span>}</> },
              { key: "level", label: t("jobLevel"), value: (e) => (e.level ? LEVELS.indexOf(e.level) : -1), render: (e) => (e.level ? t(`lvl_${e.level}` as Key) : "") },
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

      <Card title={t("departments")}>
        <Async q={depts}>
          {(ds) => (
            <Table rows={ds} onRow={canEdit ? (d) => { setForm(null); setDeptForm(d); } : undefined} cols={[
              { key: "name", label: t("name"), className: "strong" },
              { key: "parent", label: t("parentDepartment"), render: (d) => ds.find((x) => x.id === d.parentId)?.name ?? "" },
              { key: "headcount", label: t("headcount"), num: true, render: (d) => n(d.headcount) },
              { key: "active", label: t("status"), render: (d) => <Badge value={d.active ? "active" : "inactive"} /> },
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
  const emps = useApi<Employee[]>(`/c/${companyId}/employees`);

  return (
    <>
      <PageHead title={t("orgChart")}>
        <button onClick={() => window.print()}>{t("print")}</button>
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
      <div className="org-sub">{[e.level ? t(`lvl_${e.level}` as Key) : null, e.jobTitle, e.department].filter(Boolean).join(" · ") || (e.repCode ? `${t("repRecord")} ${e.repCode}` : "")}</div>
      {e.children.length > 0 && <div className="org-count">{n(e.children.length)} {t("directReports")}</div>}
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
