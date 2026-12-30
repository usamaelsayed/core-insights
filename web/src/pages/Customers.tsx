import { useDeferredValue, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, qs } from "../api";
import { ask } from "../components/dialog";
import { Async, PageHead, sum, Table, type Col } from "../components/ui";
import { date, egp } from "../format";
import { useI18n, useLabel } from "../i18n";
import { Drafts } from "../components/drafts";
import { useCan } from "../Layout";
import { useApi } from "../session";

type Row = { id: string; code: string; name: string; type: string; phone: string | null; brick: string; territory: string; region: string; balance: number; creditLimit: number | null; lastOrder: string | null; unused: number };

export function Customers() {
  const { t } = useI18n();
  const label = useLabel();
  const { companyId } = useParams();
  const nav = useNavigate();
  const can = useCan();
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const res = useApi<Row[]>(`/c/${companyId}/customers${qs({ q: dq })}`);
  const [onlyUnused, setOnlyUnused] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [tidy, setTidy] = useState(false); // the delete-unused tools stay out of the way until asked for
  const all = res.data ?? [];
  const rows = onlyUnused ? all.filter((r) => r.unused) : all;
  const pickable = rows.filter((r) => r.unused);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allPicked = pickable.length > 0 && pickable.every((r) => picked.has(r.id));
  const pickAll = () => setPicked(allPicked ? new Set() : new Set(pickable.map((r) => r.id)));

  const bulkDelete = async () => {
    const ids = [...picked];
    if (!(await ask.confirm(`${t("bulkDeleteConfirm")} (${ids.length})`, { danger: true }))) return;
    setBusy(true);
    try {
      const r = await api<{ deleted: number; kept: { name: string }[] }>(`/c/${companyId}/customers/bulk-delete`, { body: { ids } });
      setPicked(new Set());
      res.reload();
      await ask.alert(`${t("bulkDeleted")}: ${r.deleted}` + (r.kept.length ? `\n${t("bulkKept")}: ${r.kept.map((k) => k.name).join("، ")}` : ""));
    } catch (e) {
      await ask.alert(String(e));
    } finally {
      setBusy(false);
    }
  };

  const pickCol: Col<Row> = {
    key: "pick", label: "",
    className: "pick-col",
    render: (r) => (
      <input type="checkbox" checked={picked.has(r.id)} disabled={!r.unused} title={r.unused ? "" : t("hasHistory")}
        onClick={(e) => e.stopPropagation()} onChange={() => toggle(r.id)} aria-label={r.name} />
    ),
  };
  const cols: Col<Row>[] = [
    ...(tidy ? [pickCol] : []),
    { key: "code", label: t("code"), className: "muted" },
    { key: "name", label: t("name"), className: "strong" },
    { key: "balance", label: `${t("balance")} (${t("egp")})`, num: true, render: (r) => <span className={r.balance > 0 ? "" : "muted"}>{egp(r.balance)}</span>, total: (rows) => egp(sum(rows, (r) => r.balance)) },
    { key: "type", label: t("type"), className: "col-minor", render: (r) => label(r.type) },
    { key: "region", label: t("region"), className: "col-minor" },
    { key: "territory", label: t("territory") },
    { key: "brick", label: t("brick") },
    { key: "phone", label: t("phone"), render: (r) => <span dir="ltr">{r.phone ?? "—"}</span> },
    { key: "lastOrder", label: t("lastOrder"), render: (r) => date(r.lastOrder) },
  ];

  return (
    <>
      <PageHead title={t("customers")}>
        <input className="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
        {can.invoice && <button type="button" aria-expanded={tidy} onClick={() => { setTidy(!tidy); setOnlyUnused(false); setPicked(new Set()); }}>{t(tidy ? "close" : "tidyList")}</button>}
        {can.invoice && <Link className="button primary" to="new">{t("newCustomer")}</Link>}
      </PageHead>
      {tidy && (
        <div className="bulk-bar">
          <label className="chk"><input type="checkbox" checked={onlyUnused} onChange={(e) => { setOnlyUnused(e.target.checked); setPicked(new Set()); }} /> {t("onlyNoHistory")} ({all.filter((r) => r.unused).length})</label>
          <button className="small" disabled={!pickable.length} onClick={pickAll}>{allPicked ? t("unselectAll") : `${t("selectAllDeletable")} (${pickable.length})`}</button>
          {picked.size > 0 && <button className="small danger" disabled={busy} onClick={bulkDelete}>{t("deleteSelected")} ({picked.size})</button>}
          <span className="muted small">{t("bulkHint")}</span>
        </div>
      )}
      <Drafts kinds={["customer"]} />
      <Async q={res}>{() => <Table rows={rows} cols={cols} onRow={(r) => nav(r.id)}
        brief={(r) => ({ title: r.name, side: r.balance ? egp(r.balance) : "", sub: [r.brick, r.territory, r.lastOrder && `${t("lastOrder")} ${date(r.lastOrder)}`].filter(Boolean).join(" · "), lead: tidy && r.unused ? pickCol.render!(r) : undefined })} />}</Async>
    </>
  );
}
