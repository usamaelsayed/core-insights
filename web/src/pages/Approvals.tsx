import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { Async, Badge, Card, PageHead, Table } from "../components/ui";
import { date, egp } from "../format";
import { useI18n, type Key } from "../i18n";
import { useApi } from "../session";
import { ask } from "../components/dialog";
import { DoctorEdit } from "./Crm";

type Row = {
  id: string; kind: string; entityId: string | null; summary: string; amount: number | null; status: string; note: string | null; createdAt: string;
  decidedAt: string | null; requester: string | null; approver: string | null; decidedBy: string | null;
};
const KIND: Record<string, Key> = { leave: "leaveReq", allowance: "allowanceReq", advance: "advanceReq", doctor: "newDoctor", visit_plan: "visitPlan", activity: "activityReq" };

/** Requests waiting for my decision, and the ones I sent. */
export function Approvals() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const [box, setBox] = useState<"inbox" | "sent">("inbox");
  const res = useApi<Row[]>(`/c/${companyId}/approvals?box=${box}`);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const editRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (editing) editRef.current?.scrollIntoView({ block: "start" }); }, [editing]);

  async function decide(r: Row, decision: "approved" | "rejected") {
    const note = decision === "rejected" ? await ask.prompt(t("decisionNote"), { multiline: true, okLabel: t("reject"), danger: true }) : "";
    if (note === null) return;
    setBusy(r.id);
    setErr(null);
    try {
      await api(`/c/${companyId}/approvals/${r.id}/decide`, { method: "POST", body: { decision, note } });
      setEditing(null);
      res.reload();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHead title={t("approvalsPage")} />
      <div className="tabs">
        <button className={box === "inbox" ? "active" : ""} onClick={() => setBox("inbox")}>{t("inbox")}</button>
        <button className={box === "sent" ? "active" : ""} onClick={() => { setBox("sent"); setEditing(null); }}>{t("sent")}</button>
      </div>
      {err && <div className="form-error">{err}</div>}
      <div ref={editRef} className="scroll-under-bar">
        {editing?.entityId && (
          <Card title={t("editDoctorFirst")}>
            <DoctorEdit key={editing.id} id={editing.entityId} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); res.reload(); }} />
          </Card>
        )}
      </div>
      <Async q={res}>
        {(rows) => (
          <Table<Row>
            rows={rows}
            empty={box === "inbox" ? t("nothingWaiting") : undefined}
            cols={[
              ...(box === "inbox" ? [{
                      key: "x", label: "", render: (r: Row) => (
                        <span className="row-actions">
                          <button className="small primary" disabled={busy === r.id} onClick={() => decide(r, "approved")}>{t("approve")}</button>
                          <button className="small" disabled={busy === r.id} onClick={() => decide(r, "rejected")}>{t("reject")}</button>
                          {r.kind === "doctor" && r.entityId && <button className="small" disabled={busy === r.id} onClick={() => setEditing(r)}>{t("edit")}</button>}
                        </span>
                      ),
                    }] : []),
              { key: "createdAt", label: t("date"), render: (r) => date(r.createdAt) },
              { key: "kind", label: t("type"), render: (r) => (KIND[r.kind] ? t(KIND[r.kind]) : r.kind) },
              { key: "requester", label: t("requester"), render: (r) => r.requester ?? "—" },
              { key: "summary", label: t("description"), className: "strong", render: (r) => (r.kind === "visit_plan" && r.entityId ? <Link to={`../crm-plan/${r.entityId}`}>{r.summary}</Link> : r.kind === "activity" && r.entityId ? <Link to={`../crm-activities/${r.entityId}`}>{r.summary}</Link> : r.kind === "target" && r.entityId ? <Link to={`../target/${r.entityId}`}>{r.summary}</Link> : r.summary) },
              { key: "amount", label: `${t("amount")} (${t("egp")})`, num: true, render: (r) => (r.amount != null ? egp(r.amount) : "") },
              ...(box === "sent"
                ? [
                    { key: "status", label: t("status"), render: (r: Row) => <Badge value={r.status} /> },
                    { key: "approver", label: t("approver"), render: (r: Row) => r.decidedBy ?? r.approver ?? "—" },
                    { key: "note", label: t("note"), render: (r: Row) => <span className="muted">{r.note ?? ""}</span> },
                  ]
                : []),
            ]}
          />
        )}
      </Async>
    </>
  );
}
