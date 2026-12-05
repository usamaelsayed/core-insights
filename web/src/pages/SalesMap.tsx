import { useState } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "../api";
import { EntityForm, send, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

type Geo = {
  regions: { id: string; name: string }[];
  territories: { id: string; regionId: string; name: string }[];
  bricks: { id: string; territoryId: string; code: string; sector: string; repId: string | null; rep: string | null; since: string | null; customers: number }[];
};
type Rep = { id: string; code: string; name: string; tier: string | null; hiringDate: string | null; employeeId: string | null; manager: string | null; active: number; bricks: string | null; login: string | null };
type Brick = Geo["bricks"][number];

export function SalesMap() {
  const { t } = useI18n();
  const fieldError = useFieldError();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const role = useCompany()?.role ?? "";
  const canEdit = role === "owner" || role === "sales_manager";
  const geo = useApi<Geo>(`${base}/geo`);
  const reps = useApi<Rep[]>(`${base}/reps/all`);
  const emps = useApi<{ id: string; fullName: string; status: string; repId: string | null }[]>(`${base}/employees`);
  const [form, setForm] = useState<"region" | "territory" | "brick" | "rep" | Rep | null>(null);
  const [assign, setAssign] = useState<Brick | null>(null);
  const [assignTo, setAssignTo] = useState({ repId: "", from: today() });
  const [assignErr, setAssignErr] = useState("");
  const reload = () => { geo.reload(); reps.reload(); emps.reload(); setForm(null); setAssign(null); };

  const g = geo.data;
  const regionOpts = (g?.regions ?? []).map((r) => ({ value: r.id, label: r.name }));
  const territoryOpts = (g?.territories ?? []).map((x) => ({ value: x.id, label: `${g?.regions.find((r) => r.id === x.regionId)?.name ?? ""} / ${x.name}` }));
  const activeReps = (reps.data ?? []).filter((r) => r.active);

  const forms: Record<string, { title: string; fields: Field[]; path: string }> = {
    region: { title: t("newRegion"), path: "regions", fields: [{ key: "name", label: t("name"), required: true, wide: true }] },
    territory: { title: t("newTerritory"), path: "territories", fields: [{ key: "regionId", label: t("region"), type: "select", required: true, options: regionOpts }, { key: "name", label: t("name"), required: true }] },
    brick: {
      title: t("newBrick"), path: "bricks", fields: [
        { key: "territoryId", label: t("territory"), type: "select", required: true, options: territoryOpts },
        { key: "code", label: t("brick"), required: true },
        { key: "sector", label: t("sector"), type: "select", required: true, options: [{ value: "private", label: t("private") }, { value: "public", label: t("public") }] },
      ],
    },
  };
  const repFields: Field[] = [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "code", label: t("code"), hint: form === "rep" ? t("codeAuto") : undefined },
    { key: "tier", label: t("tier") },
    { key: "hiringDate", label: t("hiringDate"), type: "date" },
    ...(form === "rep" ? [{ key: "employeeId", label: t("existingEmployee"), type: "select" as const, hint: t("existingEmployeeHint"),
      options: (emps.data ?? []).filter((e) => e.status === "active" && !e.repId).map((e) => ({ value: e.id, label: e.fullName })) }] : []),
    ...(form && typeof form === "object" ? [{ key: "active", label: t("active"), type: "checkbox" as const }] : []),
  ];

  async function doAssign() {
    if (!assign) return;
    setAssignErr("");
    try {
      await send(`${base}/bricks/${assign.id}/assign`, "POST", { repId: assignTo.repId || null, from: assignTo.from });
      reload();
    } catch (e) {
      if (e instanceof ApiError) setAssignErr(fieldError(Object.values(e.body?.fields ?? {})[0] as string ?? e.message));
    }
  }

  return (
    <>
      <PageHead title={t("salesMap")}>
        {canEdit && !form && (
          <>
            <button onClick={() => setForm("region")}>{t("newRegion")}</button>
            <button onClick={() => setForm("territory")} disabled={!regionOpts.length}>{t("newTerritory")}</button>
            <button onClick={() => setForm("brick")} disabled={!territoryOpts.length}>{t("newBrick")}</button>
            <button className="primary" onClick={() => setForm("rep")}>{t("newRep")}</button>
          </>
        )}
      </PageHead>

      {form && typeof form === "string" && form !== "rep" && (
        <Card title={forms[form].title}>
          <EntityForm key={form} fields={forms[form].fields} initial={form === "brick" ? { sector: "private" } : undefined} submitLabel={t("create")} onCancel={() => setForm(null)}
            onSubmit={async (v) => { await send(`${base}/${forms[form].path}`, "POST", v); reload(); }} />
        </Card>
      )}
      {form && (form === "rep" || typeof form === "object") && (
        <Card title={form === "rep" ? t("newRep") : `${t("edit")}: ${form.name}`}>
          <p className="muted small">{t("managerInOrgChart")}</p>
          <EntityForm key={form === "rep" ? "new" : form.id} fields={repFields} initial={form === "rep" ? undefined : form}
            submitLabel={form === "rep" ? t("create") : t("saveChanges")} onCancel={() => setForm(null)}
            onSubmit={async (v) => { if (form === "rep") await send(`${base}/reps`, "POST", v); else await send(`${base}/reps/${form.id}`, "PATCH", v); reload(); }} />
        </Card>
      )}

      {assign && (
        <Card title={`${t("assignRep")}: ${assign.code}`}>
          <p className="muted small">{t("assignHint")}</p>
          <div className="inline-form">
            <select value={assignTo.repId} onChange={(e) => setAssignTo({ ...assignTo, repId: e.target.value })}>
              <option value="">{t("noRep")}</option>
              {activeReps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <label>{t("fromDate")} <input type="date" value={assignTo.from} onChange={(e) => setAssignTo({ ...assignTo, from: e.target.value })} /></label>
            <button className="primary" onClick={doAssign}>{t("save")}</button>
            <button onClick={() => setAssign(null)}>{t("cancel")}</button>
          </div>
          {assignErr && <div className="field-error">{assignErr}</div>}
        </Card>
      )}

      <Card title={t("reps")}>
        <Async q={reps}>
          {(rows) => (
            <Table rows={rows} onRow={canEdit ? (r) => setForm(r) : undefined} cols={[
              { key: "code", label: t("code"), className: "muted" },
              { key: "name", label: t("name"), className: "strong" },
              { key: "tier", label: t("tier"), render: (r) => r.tier ?? "" },
              { key: "manager", label: t("manager"), render: (r) => r.manager ?? "" },
              { key: "bricks", label: t("bricks"), render: (r) => r.bricks ?? <span className="muted">—</span> },
              { key: "login", label: t("login"), render: (r) => r.login ?? <span className="muted">{t("noLogin")}</span> },
              { key: "active", label: t("status"), render: (r) => <Badge value={r.active ? "active" : "inactive"} /> },
            ]} />
          )}
        </Async>
      </Card>

      <Card title={t("bricks")}>
        <Async q={geo}>
          {(geoData) => (
            <Table rows={geoData.bricks} cols={[
              { key: "region", label: t("region"), render: (b) => geoData.regions.find((r) => r.id === geoData.territories.find((x) => x.id === b.territoryId)?.regionId)?.name ?? "" },
              { key: "territory", label: t("territory"), render: (b) => geoData.territories.find((x) => x.id === b.territoryId)?.name ?? "" },
              { key: "code", label: t("brick"), className: "strong" },
              { key: "sector", label: t("sector"), render: (b) => t(b.sector === "public" ? "public" : "private") },
              { key: "customers", label: t("customers"), num: true, render: (b) => n(b.customers) },
              { key: "rep", label: t("rep"), render: (b) => b.rep ?? <span className="muted">{t("noRep")}</span> },
              { key: "since", label: t("fromDate"), render: (b) => (b.since ? fmtDate(b.since) : "") },
              ...(canEdit ? [{ key: "x", label: "", render: (b: Brick) => <button className="small" onClick={() => { setAssign(b); setAssignTo({ repId: b.repId ?? "", from: today() }); setAssignErr(""); }}>{t("assignRep")}</button> }] : []),
            ]} />
          )}
        </Async>
      </Card>
    </>
  );
}
