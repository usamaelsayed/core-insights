import { useState } from "react";
import { useParams } from "react-router-dom";
import { EntityForm, send, type Field } from "../components/form";
import { Async, Badge, Card, Table } from "../components/ui";
import { n } from "../format";
import { useI18n } from "../i18n";
import { useApi } from "../session";
import type { Department, Position } from "./People";

type Editing = { kind: "dept"; row: Department | null } | { kind: "pos"; row: Position | null; departmentId: string } | null;

/** Settings › Organization: departments and the job positions in each, ranked bottom up. */
export function Organization({ canEdit }: { canEdit: boolean }) {
  const { t } = useI18n();
  const { companyId } = useParams();
  const base = `/c/${companyId}`;
  const depts = useApi<Department[]>(`${base}/departments`);
  const positions = useApi<Position[]>(`${base}/positions`);
  const [editing, setEditing] = useState<Editing>(null);
  const [showOff, setShowOff] = useState(false);
  const reload = () => { depts.reload(); positions.reload(); setEditing(null); };

  const deptFields = (row: Department | null): Field[] => [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "parentId", label: t("parentDepartment"), type: "select", options: (depts.data ?? []).filter((d) => d.active && d.id !== row?.id).map((d) => ({ value: d.id, label: d.name })) },
    ...(row ? [{ key: "active", label: t("active"), type: "checkbox" as const }] : []),
  ];
  const posFields = (row: Position | null): Field[] => [
    { key: "name", label: t("name"), required: true, wide: true },
    { key: "rank", label: t("rank"), type: "int", required: true, hint: t("rankHint") },
    ...(row ? [
      { key: "departmentId", label: t("department"), type: "select" as const, required: true, options: (depts.data ?? []).filter((d) => d.active).map((d) => ({ value: d.id, label: d.name })) },
      { key: "active", label: t("active"), type: "checkbox" as const },
    ] : []),
  ];

  return (
    <Async q={depts}>
      {(ds) => {
        const pos = positions.data ?? [];
        const shown = ds.filter((d) => showOff || d.active);
        return (
          <>
            <p className="muted small">{t("organizationHint")}</p>
            <div className="toolbar">
              <label className="check"><input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> {t("showInactive")}</label>
              {canEdit && <button className="primary" onClick={() => setEditing({ kind: "dept", row: null })}>{t("newDepartment")}</button>}
            </div>

            {editing?.kind === "dept" && (
              <Card title={editing.row ? `${t("edit")}: ${editing.row.name}` : t("newDepartment")}>
                <EntityForm key={editing.row?.id ?? "new"} fields={deptFields(editing.row)} initial={editing.row ?? undefined}
                  submitLabel={editing.row ? t("saveChanges") : t("create")} onCancel={() => setEditing(null)}
                  onSubmit={async (v) => { if (editing.row) await send(`${base}/departments/${editing.row.id}`, "PATCH", v); else await send(`${base}/departments`, "POST", v); reload(); }} />
              </Card>
            )}

            {shown.map((d) => {
              const list = pos.filter((p) => p.departmentId === d.id && (showOff || p.active)).sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name));
              const top = pos.filter((p) => p.departmentId === d.id).reduce((m, p) => Math.max(m, p.rank), 0);
              const editHere = editing?.kind === "pos" && editing.departmentId === d.id ? editing : null;
              return (
                <Card key={d.id} title={`${d.name} · ${n(d.headcount)} ${t("people")}`}
                  extra={canEdit ? (
                    <div className="toolbar">

                      <button className="small" onClick={() => setEditing({ kind: "dept", row: d })}>{t("edit")}</button>
                      <button className="small" onClick={() => setEditing({ kind: "pos", row: null, departmentId: d.id })}>{t("newPosition")}</button>

                    </div>
                  ) : undefined}>
                  {!d.active && <Badge value="inactive" />}
                  {editHere && (
                    <EntityForm key={editHere.row?.id ?? `new-${d.id}`} fields={posFields(editHere.row)}
                      initial={editHere.row ?? { rank: top + 1 }}
                      submitLabel={editHere.row ? t("saveChanges") : t("create")} onCancel={() => setEditing(null)}
                      onSubmit={async (v) => {
                        if (editHere.row) await send(`${base}/positions/${editHere.row.id}`, "PATCH", v);
                        else await send(`${base}/positions`, "POST", { ...v, departmentId: d.id });
                        reload();
                      }} />
                  )}
                  {list.length ? (
                    <Table rows={list} onRow={canEdit ? (p) => setEditing({ kind: "pos", row: p, departmentId: d.id }) : undefined} cols={[
                      { key: "rank", label: t("rank"), num: true },
                      { key: "name", label: t("position"), className: "strong" },
                      { key: "headcount", label: t("people"), num: true, render: (p) => n(p.headcount) },
                      { key: "active", label: t("status"), render: (p) => <Badge value={p.active ? "active" : "inactive"} /> },
                    ]} />
                  ) : <p className="muted small">{t("noPositionsYet")}</p>}
                </Card>
              );
            })}
          </>
        );
      }}
    </Async>
  );
}
