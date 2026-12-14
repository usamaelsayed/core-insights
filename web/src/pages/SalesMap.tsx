import { useState } from "react";
import { useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { EntityForm, send, useFieldError, type Field } from "../components/form";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date as fmtDate, n, today } from "../format";
import { useI18n } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";
import { DateInput } from "../components/DateInput";

type Person = { id: string; name: string; jobTitle?: string | null };
type Geo = {
  head: Person | null;
  regions: { id: string; name: string; managerId: string | null; manager: string | null }[];
  territories: { id: string; regionId: string; name: string }[];
  bricks: { id: string; territoryId: string; code: string; sector: string; repId: string | null; rep: string | null; repEmployeeId: string | null; since: string | null; customers: number }[];
};
type Rep = { id: string; code: string; name: string; tier: string | null; hiringDate: string | null; employeeId: string | null; manager: string | null; active: number; bricks: string | null; login: string | null };
type Brick = Geo["bricks"][number];
type Alignment = {
  changes: { id: string; name: string; role: "regionManager" | "rep"; from: string | null; to: string }[];
  conflicts: { id: string; name: string }[];
};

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
  const align = useApi<Alignment>(`${base}/sales-structure/alignment`);
  const [alignErr, setAlignErr] = useState("");
  const [invite, setInvite] = useState<{ name: string; url: string; copied?: boolean } | null>(null);
  const reload = () => { geo.reload(); reps.reload(); emps.reload(); align.reload(); setForm(null); setAssign(null); };
  const people = (emps.data ?? []).filter((e) => e.status === "active").map((e) => ({ value: e.id, label: e.fullName }));
  const openAssign = (b: Brick) => { setAssign(b); setAssignTo({ repId: b.repId ?? "", from: today() }); setAssignErr(""); window.scrollTo({ top: 0, behavior: "smooth" }); };

  async function applyAlign() {
    setAlignErr("");
    try {
      await send(`${base}/sales-structure/align`, "POST", {});
      reload();
    } catch (e) {
      if (e instanceof ApiError) setAlignErr(fieldError(Object.values(e.body?.fields ?? {})[0] as string ?? e.message));
    }
  }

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
    // One step: the area they cover and from when, and their login.
    ...(form === "rep" ? [
      { key: "brickId", label: t("brick"), type: "select" as const, hint: t("repAreaHint"),
        options: (g?.bricks ?? []).map((b) => ({ value: b.id, label: b.rep ? `${b.code} (${b.rep})` : b.code })) },
      { key: "from", label: t("fromDate"), type: "date" as const, hint: t("repFromHint") },
    ] : []),
    ...(role === "owner" && (form === "rep" || (form && typeof form === "object" && !form.login))
      ? [{ key: "login", label: t("repLogin"), hint: t("repLoginHint"), wide: true }] : []),
  ];

  /** Saves the rep, then invites their login if one was given. */
  async function saveRep(v: Record<string, unknown>) {
    const { login, ...rest } = v;
    let repId = form && typeof form === "object" ? form.id : "";
    if (form === "rep") repId = (await api<{ id: string }>(`${base}/reps`, { body: rest })).id;
    else if (Object.keys(rest).length) await send(`${base}/reps/${repId}`, "PATCH", rest);
    if (login) {
      const name = String(v.name ?? (form && typeof form === "object" ? form.name : ""));
      const res = await api<{ inviteUrl: string }>(`${base}/invitations`, { body: { login, role: "rep", repId } });
      setInvite({ name, url: res.inviteUrl });
    }
    reload();
  }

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
          <EntityForm key={form} fields={forms[form].fields} defaults={form === "brick" ? { sector: "private" } : undefined} submitLabel={t("create")} onCancel={() => setForm(null)}
            onSubmit={async (v) => { await send(`${base}/${forms[form].path}`, "POST", v); reload(); }} />
        </Card>
      )}
      {form && (form === "rep" || typeof form === "object") && (
        <Card title={form === "rep" ? t("newRep") : `${t("edit")}: ${form.name}`}>
          <p className="muted small">{t(form === "rep" ? "newRepHint" : "managerInOrgChart")}</p>
          <EntityForm key={form === "rep" ? "new" : form.id} fields={repFields} initial={form === "rep" ? undefined : form}
            submitLabel={form === "rep" ? t("create") : t("saveChanges")} onCancel={() => setForm(null)}
            onSubmit={saveRep} />
        </Card>
      )}
      {invite && (
        <Card title={`${t("repLoginReady")}: ${invite.name}`}>
          <p className="muted small">{t("repLoginShare")}</p>
          <div className="actions">
            <input readOnly value={invite.url} style={{ flex: 1 }} />
            <button onClick={() => navigator.clipboard.writeText(invite.url).then(() => setInvite({ ...invite, copied: true }))}>{invite.copied ? t("copied") : t("copy")}</button>
            <button onClick={() => setInvite(null)}>{t("close")}</button>
          </div>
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
            <label>{t("fromDate")} <DateInput value={assignTo.from} onChange={(e) => setAssignTo({ ...assignTo, from: e.target.value })} /></label>
            <button className="primary" onClick={doAssign}>{t("save")}</button>
            <button onClick={() => setAssign(null)}>{t("cancel")}</button>
          </div>
          {assignErr && <div className="field-error">{assignErr}</div>}
        </Card>
      )}

      <Card title={t("salesStructure")}>
        <p className="muted small">{t("structureHint")}</p>
        <Async q={geo}>
          {(gd) => (
            <div className="geo-tree">
              <div className="geo-level geo-country">
                <span className="geo-name">{t("country")}</span>
                <PersonSlot label={t("salesHead")} person={gd.head?.name ?? null} options={people} canEdit={canEdit} value={gd.head?.id ?? ""}
                  onSave={async (id) => { await send(`${base}/sales-head`, "POST", { employeeId: id || null }); reload(); }} />
              </div>
              {gd.regions.map((r) => {
                const govs = gd.territories.filter((x) => x.regionId === r.id);
                return (
                  <div key={r.id} className="geo-region">
                    <div className="geo-level">
                      <span className="geo-name">{t("region")}: {r.name}</span>
                      {!r.manager && gd.head && <span className="geo-dotted">{t("dottedRegion")}: {gd.head.name}</span>}
                      <PersonSlot label={t("regionManager")} person={r.manager} options={people} canEdit={canEdit} value={r.managerId ?? ""}
                        onSave={async (id) => { await send(`${base}/regions/${r.id}`, "PATCH", { managerId: id || null }); reload(); }} />
                    </div>
                    {govs.map((gv) => {
                      const areas = gd.bricks.filter((b) => b.territoryId === gv.id);
                      return (
                        <div key={gv.id} className="geo-gov">
                          <span className="geo-gov-name">{gv.name} <span className="muted small">({n(areas.length)} {t("areasCount")})</span></span>
                          <div className="geo-areas">
                            {areas.map((b) => (
                              <button key={b.id} type="button" className={"geo-area" + (b.rep ? "" : " empty")} disabled={!canEdit} onClick={() => openAssign(b)}>
                                <span className="strong">{b.code}</span>
                                <span>{b.rep ?? t("noRep")}</span>
                                {!b.rep && (r.manager || gd.head) && <span className="geo-dotted">{t("dottedArea")}: {r.manager ?? gd.head!.name}</span>}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </Async>
      </Card>

      <Card title={t("alignTitle")}>
        <Async q={align}>
          {(a) => (
            <>
              {a.changes.length === 0 ? <p className="muted">{t("alignNone")}</p> : (
                <>
                  <p className="muted small">{t("alignHint")}</p>
                  <Table rows={a.changes} cols={[
                    { key: "name", label: t("name"), className: "strong" },
                    { key: "role", label: t("role"), render: (x) => t(x.role === "rep" ? "rep" : "regionManager") },
                    { key: "from", label: t("currentManager"), render: (x) => x.from ?? <span className="muted">—</span> },
                    { key: "to", label: t("newManager"), className: "strong" },
                  ]} />
                  {canEdit && <div className="actions"><button className="primary" onClick={applyAlign}>{t("alignApply")}</button></div>}
                </>
              )}
              {a.conflicts.map((x) => <p key={x.id} className="field-error">{x.name}: {t("alignConflict")}</p>)}
              {alignErr && <div className="field-error">{alignErr}</div>}
            </>
          )}
        </Async>
      </Card>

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
              ...(canEdit ? [{ key: "x", label: "", render: (b: Brick) => <button className="small" onClick={() => openAssign(b)}>{t("assignRep")}</button> }] : []),
            ]} />
          )}
        </Async>
      </Card>
    </>
  );
}

/** One seat in the structure (country head or region manager): who sits there, and a picker to change it. */
function PersonSlot({ label, person, value, options, canEdit, onSave }: {
  label: string; person: string | null; value: string; options: { value: string; label: string }[]; canEdit: boolean; onSave: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const fieldError = useFieldError();
  const [editing, setEditing] = useState<string | null>(null);
  const [err, setErr] = useState("");
  if (editing !== null) {
    return (
      <span className="geo-person">
        <span className="muted small">{label}</span>
        <select value={editing} onChange={(e) => setEditing(e.target.value)}>
          <option value="">{t("vacant")}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <button className="small primary" onClick={async () => {
          setErr("");
          try { await onSave(editing); setEditing(null); } catch (e) { setErr(e instanceof ApiError ? fieldError(Object.values(e.body?.fields ?? {})[0] as string ?? e.message) : t("genericError")); }
        }}>{t("save")}</button>
        <button className="small" onClick={() => setEditing(null)}>{t("cancel")}</button>
        {err && <span className="field-error">{err}</span>}
      </span>
    );
  }
  return (
    <span className="geo-person">
      <span className="muted small">{label}</span>
      {person ? <span className="strong">{person}</span> : <span className="tag">{t("vacant")}</span>}
      {canEdit && <button className="small" onClick={() => setEditing(value)}>{t("setPerson")}</button>}
    </span>
  );
}
