import { useState } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError, qs } from "../api";
import { ask } from "../components/dialog";
import { Drafts, FreshForm, itemsText, useDraft } from "../components/drafts";
import { Async, Badge, Card, Kpi, PageHead, Table } from "../components/ui";
import { egp, n } from "../format";
import { useI18n, type Key } from "../i18n";
import { useCompany } from "../Layout";
import { useApi } from "../session";

type Result = { byProduct?: { productId: string; qty: number; value: number; gross: number; billed: number }[]; sales: number; collected: number; collectionRate: number | null };
type ListRow = {
  id: string; name: string; code: string; manager: string | null; targetId: string | null; status: string | null; note: string | null;
  qty: number; value: number; waitingOn: string | null; waitingOnOwner: number; sales: number; collected: number; collectionRate: number | null; previousSales: number;
};
type Detail = {
  employee: { id: string; name: string; code: string };
  quarter: string; from: string; to: string; month: string | null; months: string[];
  target: null | { id: string; status: string; note: string | null; chain: { name: string | null; done: boolean; current: boolean }[] };
  lines: { productId: string; name: string; qty: number; unitValue: number; discountBp: number; realDiscountBp: number | null; needQty: number }[];
  products: { id: string; name: string; price: number; recentBp: number | null }[];
  previousQuarter: string; previousResult: Result;
  quarterResult: Result; monthResult: Result | null;
  can: { edit: boolean; submit: boolean; reopen: boolean };
};

export const quarterOf = (d: string) => `${d.slice(0, 4)}-Q${Math.floor((+d.slice(5, 7) - 1) / 3) + 1}`;
const shiftQuarter = (q: string, by: number) => {
  const i = +q.slice(0, 4) * 4 + (+q.slice(6) - 1) + by;
  return `${Math.floor(i / 4)}-Q${(i % 4) + 1}`;
};
const pctOf = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);
const rate = (r: number | null) => (r == null ? "—" : `${Math.round(r * 100)}%`);
const today = () => new Date().toISOString().slice(0, 10);

function QuarterPicker({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const { t } = useI18n();
  const year = +value.slice(0, 4);
  const now = +today().slice(0, 4);
  const years = [...new Set([now - 1, now, now + 1, year])].sort();
  return (
    <div className="quarter-pick">
      <div className="tabs" role="group" aria-label={t("year")}>
        {years.map((y) => <button key={y} type="button" aria-pressed={y === year} className={y === year ? "active" : ""} onClick={() => onChange(`${y}-${value.slice(5)}`)}>{y}</button>)}
      </div>
      <div className="tabs" role="group" aria-label={t("quarter")}>
        {([1, 2, 3, 4] as const).map((k) => (
          <button key={k} type="button" aria-pressed={value.endsWith(`Q${k}`)} className={value.endsWith(`Q${k}`) ? "active" : ""} onClick={() => onChange(`${year}-Q${k}`)}>
            {t(`q${k}`)}<small>{t(`q${k}months`)}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
/** "الربع الأول 2027" */
const useQuarterName = () => {
  const { t } = useI18n();
  return (q: string) => `${t(`q${q.slice(6)}` as Key)} ${q.slice(0, 4)}`;
};

function StatusBadge({ status, note }: { status: string | null; note?: string | null }) {
  const { t } = useI18n();
  if (!status) return <span className="muted">{t("noTarget")}</span>;
  if (status === "draft" && note) return <Badge value="rejected" label={t("targetReturned")} />;
  return <Badge value={status} label={t(status === "pending" ? "waitingApproval" : (status as Key))} />;
}

/** Every rep in reach for a quarter: target, what the area sold so far, achievement, collection rate. */
export function Targets() {
  const { t } = useI18n();
  const { companyId } = useParams();
  const nav = useNavigate();
  const name = useQuarterName();
  const [sp, setSp] = useSearchParams();
  const quarter = sp.get("quarter") ?? quarterOf(today());
  const list = useApi<{ quarter: string; previousQuarter: string; canSet: boolean; rows: ListRow[] }>(`/c/${companyId}/targets${qs({ quarter })}`);
  return (
    <>
      <PageHead title={t("targets")} />
      <QuarterPicker value={quarter} onChange={(q) => setSp({ quarter: q }, { replace: true })} />
      <Drafts kinds={["target"]} />
      <Async q={list}>
        {(d) => (
          <Table<ListRow>
            rows={d.rows}
            onRow={(r) => nav(`${r.id}/${quarter}`)}
            brief={(r) => ({ title: r.name, side: quarter > quarterOf(today()) ? `${name(d.previousQuarter)}: ${egp(r.previousSales, false)}` : `${t("achieved")} ${egp(r.sales, false)}`, sub: r.value ? `${t("targetValue")}: ${egp(r.value, false)}` : <StatusBadge status={r.status} note={r.note} />, badge: r.value && quarter <= quarterOf(today()) ? <Pct v={pctOf(r.sales, r.value)} /> : (quarter > quarterOf(today()) ? undefined : <span className="muted small">{t("collectionRate")} {rate(r.collectionRate)}</span>) })}
            cols={[
              { key: "name", label: t("rep"), className: "strong" },
              { key: "manager", label: t("manager"), render: (r) => r.manager ?? "—", className: "col-minor" },
              { key: "status", label: t("status"), render: (r) => (
                <>
                  <StatusBadge status={r.status} note={r.note} />
                  {r.status === "pending" && <div className="muted small">{t("waitingOn")}: {r.waitingOnOwner ? t("owner") : r.waitingOn}</div>}
                </>
              ) },
              { key: "previousSales", label: `${t("sales")} · ${name(d.previousQuarter)}`, num: true, render: (r) => egp(r.previousSales, false) },
              { key: "value", label: `${t("targetValue")} (${t("egp")})`, num: true, render: (r) => (r.value ? egp(r.value, false) : "—") },
              ...(quarter > quarterOf(today()) ? [] : [
              { key: "sales", label: `${t("achieved")} (${t("egp")})`, num: true, render: (r: ListRow) => egp(r.sales, false) },
              { key: "ach", label: t("achievement"), num: true, value: (r: ListRow) => (r.value ? r.sales / r.value : -1), render: (r: ListRow) => <Pct v={pctOf(r.sales, r.value)} /> },
              { key: "collectionRate", label: t("collectionRate"), num: true, render: (r: ListRow) => rate(r.collectionRate) },
              ]),
            ]}
          />
        )}
      </Async>
      <p className="muted small">{t("targetHint")}</p>
    </>
  );
}

function Pct({ v }: { v: number | null }) {
  if (v == null) return <span className="muted">—</span>;
  return <b className={v >= 100 ? "good-text" : v >= 70 ? "" : "bad-text"}>{v}%</b>;
}

/** One rep's quarter: set the units per product (manager), follow approvals, compare with what was sold. */
export function TargetDetail() {
  const { t } = useI18n();
  const { companyId, employeeId, quarter } = useParams();
  const nav = useNavigate();
  const name = useQuarterName();
  const path = `/c/${companyId}/targets/${employeeId}/${quarter}`;
  const q = useApi<Detail>(path);
  return (
    <Async q={q}>
      {(d) => (
        <>
          <PageHead title={`${t("targets")} · ${d.employee.name} · ${name(quarter!)}`}>
            <Link to={`../targets?quarter=${quarter}`}>{t("back")}</Link>
          </PageHead>
          <QuarterPicker value={quarter!} onChange={(x) => nav(`../targets/${employeeId}/${x}`, { replace: true })} />
          {/* The answer for the quarter shown before stays until the new one arrives: never edit it under this quarter. */}
          {d.quarter !== quarter || d.employee.id !== employeeId ? <p className="state">{t("loading")}</p>
            : <FreshForm key={JSON.stringify([d.quarter, d.target, d.lines])}><TargetBody d={d} path={path} reload={q.reload} /></FreshForm>}
        </>
      )}
    </Async>
  );
}

const bpText = (bp: number) => `${Math.round(bp / 10) / 10}%`;
/** Percent typed by hand, to basis points. */
const toBp = (s: string) => Math.min(10000, Math.max(0, Math.round((Number(s) || 0) * 100)));
const lineValue = (qty: number, unit: number, bp: number) => Math.round((qty * unit * (10000 - bp)) / 10000);

type Line = { productId: string; qty: string; unitValue: string; discount: string };
const toLines = (ls: Detail["lines"]): Line[] => ls.map((l) => ({ productId: l.productId, qty: String(l.qty), unitValue: String(l.unitValue / 100), discount: l.discountBp ? String(l.discountBp / 100) : "" }));

function TargetBody({ d, path, reload }: { d: Detail; path: string; reload: () => void }) {
  const { t, lang } = useI18n();
  const role = useCompany().role;
  const name = useQuarterName();
  const { companyId } = useParams();
  const [sp, setSp] = useSearchParams();
  const [lines, setLines] = useState<Line[]>(() => toLines(d.lines));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = lines.filter((l) => l.productId || l.qty).length;
  const draft = useDraft({
    kind: d.can.edit ? "target" : undefined, refId: `${d.employee.id}:${d.quarter}`, ready: true,
    filled: JSON.stringify(lines) !== JSON.stringify(toLines(d.lines)),
    title: [d.employee.name, name(d.quarter), picked ? itemsText(lang, picked) : ""].filter(Boolean).join(" · "),
    form: { lines },
    restore: (f) => setLines(f.lines.map((l: Line) => ({ ...l, discount: l.discount ?? "" }))),
    onDelete: () => { setLines(toLines(d.lines)); setSp({}, { replace: true }); },
  });
  const saveLines = async () => {
    await api(path, { method: "PUT", body: payload(), draft: await draft.claim() });
    draft.done();
    if (sp.has("draft")) setSp({}, { replace: true });
  };
  const copyPrevious = () => run(async () => {
    const prev = await api<Detail>(`/c/${companyId}/targets/${d.employee.id}/${shiftQuarter(d.quarter, -1)}`);
    if (!prev.lines.length) { await ask.alert(t("targetNoPrevious")); return; }
    setLines(toLines(prev.lines.filter((l) => d.products.some((p) => p.id === l.productId))));
  }, false);

  const before = new Map((d.previousResult.byProduct ?? []).map((x) => [x.productId, x]));
  const beforeBp = (x?: { gross: number; billed: number }) => (x && x.gross > 0 ? Math.round(10000 * (1 - x.billed / x.gross)) : null);
  const soldBefore = d.products.filter((p) => (before.get(p.id)?.qty ?? 0) > 0);
  const startFromSales = () => setLines(soldBefore.map((p) => {
    const x = before.get(p.id)!, bp = beforeBp(x);
    return { productId: p.id, qty: String(x.qty), unitValue: String(p.price / 100), discount: bp ? String(Math.round(bp / 10) / 10) : "" };
  }));

  const run = async (fn: () => Promise<unknown>, fresh = true) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (fresh) reload();
    } catch (e) {
      const code = e instanceof ApiError ? e.body?.problems?.[0]?.code : undefined;
      if (code === "draft_done") setError(t("prob_draft_done"));
      else setError(e instanceof ApiError ? t("genericError") + (e.body?.detail ? ` (${e.body.detail})` : "") : t("genericError"));
    } finally {
      setBusy(false);
    }
  };
  const payload = () => ({
    lines: lines.filter((l) => l.productId && Number(l.qty) > 0).map((l) => ({ productId: l.productId, qty: Math.round(Number(l.qty)), unitValue: Math.round(Number(l.unitValue || 0) * 100), discountBp: toBp(l.discount) })),
  });

        const sold = new Map((d.quarterResult.byProduct ?? []).map((x) => [x.productId, x]));
        const soldM = new Map((d.monthResult?.byProduct ?? []).map((x) => [x.productId, x]));
        const edit = d.can.edit;
        // A quarter that has not started has nothing sold yet: only the quarter before is worth showing.
        const begun = d.from <= today();
        const showBefore = edit || !begun;
        const rows = edit
          ? lines.map((l) => ({ ...l, name: d.products.find((p) => p.id === l.productId)?.name ?? "", qtyN: Number(l.qty) || 0, unitN: Math.round(Number(l.unitValue || 0) * 100), bp: toBp(l.discount), real: null as number | null, need: Number(l.qty) || 0, recent: d.products.find((p) => p.id === l.productId)?.recentBp ?? null }))
          : d.lines.map((l) => ({ productId: l.productId, qty: String(l.qty), unitValue: String(l.unitValue / 100), discount: "", name: l.name, qtyN: l.qty, unitN: l.unitValue, bp: l.discountBp, real: l.realDiscountBp, need: l.needQty, recent: null as number | null }));
        const targetValue = rows.reduce((s, r) => s + lineValue(r.qtyN, r.unitN, r.bp), 0);
        const monthTarget = Math.round(targetValue / 3);
        const used = new Set(lines.map((l) => l.productId));
        return (
          <>
            <Card>
              <div className="target-head">
                <StatusBadge status={d.target?.status ?? null} note={d.target?.note} />
                {d.target?.chain.length ? (
                  <span className="chain">
                    {t("approvalChain")}:{" "}
                    {d.target.chain.map((s, i) => (
                      <span key={i} className={`chip ${s.done ? "" : s.current ? "warn" : ""}`}>{s.done ? "✓ " : s.current ? "… " : ""}{s.name ?? t("owner")}</span>
                    ))}
                  </span>
                ) : null}
              </div>
              {d.target?.status === "draft" && d.target.note && <div className="notice warn">{t("returnNote")}: {d.target.note}</div>}
            </Card>

            <div className="kpis">
              <Kpi label={`${t("targetValue")} · ${name(d.quarter)}`} value={egp(targetValue, false)} sub={t("egp")} />
              {showBefore && <Kpi label={`${t("sales")} · ${name(d.previousQuarter)}`} value={egp(d.previousResult.sales, false)} sub={t("egp")} />}
              {begun && <Kpi label={`${t("achieved")} · ${name(d.quarter)}`} value={egp(d.quarterResult.sales, false)} sub={pctOf(d.quarterResult.sales, targetValue) != null ? `${pctOf(d.quarterResult.sales, targetValue)}%` : t("egp")}
                tone={targetValue ? (d.quarterResult.sales >= targetValue ? "good" : undefined) : undefined} />}
              {begun && <Kpi label={`${t("collectionRate")} · ${name(d.quarter)}`} value={rate(d.quarterResult.collectionRate)} sub={`${egp(d.quarterResult.collected, false)} ${t("egp")}`} />}
              {d.monthResult && (
                <>
                  <Kpi label={`${t("monthTarget")} · ${d.month}`} value={egp(monthTarget, false)} sub={t("egp")} />
                  <Kpi label={`${t("achieved")} · ${d.month}`} value={egp(d.monthResult.sales, false)} sub={pctOf(d.monthResult.sales, monthTarget) != null ? `${pctOf(d.monthResult.sales, monthTarget)}%` : t("egp")} />
                  <Kpi label={`${t("collectionRate")} · ${d.month}`} value={rate(d.monthResult.collectionRate)} sub={`${egp(d.monthResult.collected, false)} ${t("egp")}`} />
                </>
              )}
            </div>

            <Card title={t("targetByProduct")}>
              {draft.bar}
              {edit && !lines.length && <p className="muted">{t("targetStart")}</p>}
              {rows.length ? (
                <div className="table-wrap stacked">
                  <table className="target-table">
                    <thead>
                      <tr>
                        <th>{t("product")}</th>
                        {showBefore && <th className="num">{t("soldQty")} · {name(d.previousQuarter)}</th>}
                        <th className="num">{t("targetQty")}</th>
                        <th className="num">{t("unitValue")}</th>
                        <th className="num">{t("targetDiscount")}</th>
                        <th className="num">{t("targetValue")}</th>
                        {begun && <th className="num">{t("soldQty")} · {name(d.quarter)}</th>}
                        {begun && <th className="num">{t("achievement")}</th>}
                        {d.month && <th className="num">{t("monthTarget")}</th>}
                        {d.month && <th className="num">{t("soldQty")} · {d.month}</th>}
                        {edit && <th />}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const s = sold.get(r.productId);
                        const sm = soldM.get(r.productId);
                        return (
                          <tr key={r.productId || i}>
                            <td data-label={t("product")}>
                              {edit ? (
                                <select value={r.productId} onChange={(e) => {
                                  const p = d.products.find((x) => x.id === e.target.value);
                                  setLines(lines.map((l, j) => (j === i ? { ...l, productId: e.target.value, unitValue: l.unitValue || (p ? String(p.price / 100) : "") } : l)));
                                }}>
                                  <option value="">{t("choose")}</option>
                                  {d.products.filter((p) => p.id === r.productId || !used.has(p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                              ) : <span className="strong">{r.name}</span>}
                            </td>
                            {showBefore && <td className="num" data-label={`${t("soldQty")} · ${name(d.previousQuarter)}`}>
                              <div>{n(before.get(r.productId)?.qty ?? 0)}{beforeBp(before.get(r.productId)) != null && <div className="muted small"><bdi dir="auto">{t("discountWas")} {bpText(beforeBp(before.get(r.productId))!)}</bdi></div>}</div>
                            </td>}
                            <td className="num" data-label={t("targetQty")}>
                              {edit ? <input className="num-in" inputMode="numeric" dir="ltr" value={r.qty} onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, qty: e.target.value } : l)))} /> : <div>{n(r.qtyN)}{r.need > r.qtyN && <div className="small bad-text"><bdi dir="auto">{t("needQty")} {n(r.need)} <bdi dir="ltr">(+{n(r.need - r.qtyN)})</bdi></bdi></div>}</div>}
                            </td>
                            <td className="num" data-label={t("unitValue")}>
                              {edit ? <input className="num-in" inputMode="decimal" dir="ltr" value={r.unitValue} onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, unitValue: e.target.value } : l)))} /> : egp(r.unitN)}
                            </td>
                            <td className="num" data-label={t("targetDiscount")}>
                              <div>
                                {edit ? <input className="num-in" inputMode="decimal" dir="ltr" placeholder="%" aria-label={t("targetDiscount")} value={r.discount} onChange={(e) => setLines(lines.map((l, j) => (j === i ? { ...l, discount: e.target.value } : l)))} /> : bpText(r.bp)}
                                {r.recent != null && <div className="muted small"><bdi dir="auto">{t("discountRecent")} {bpText(r.recent)}</bdi></div>}
                                {r.real != null && <div className={`small ${r.need > r.qtyN ? "bad-text" : "muted"}`}><bdi dir="auto">{t("discountReal")} {bpText(r.real)}</bdi></div>}
                              </div>
                            </td>
                            <td className="num" data-label={t("targetValue")}>{egp(lineValue(r.qtyN, r.unitN, r.bp), false)}</td>
                            {begun && <td className="num" data-label={`${t("soldQty")} · ${name(d.quarter)}`}>{n(s?.qty ?? 0)}</td>}
                            {begun && <td className="num" data-label={t("achievement")}><Pct v={pctOf(s?.qty ?? 0, r.need)} /></td>}
                            {d.month && <td className="num" data-label={t("monthTarget")}>{n(Math.round(r.need / 3))}</td>}
                            {d.month && <td className="num" data-label={`${t("soldQty")} · ${d.month}`}>{n(sm?.qty ?? 0)}</td>}
                            {edit && <td><button type="button" className="small" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={t("remove")}>✕</button></td>}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : !edit && <p className="muted">{t("noTarget")}</p>}
              {edit && (
                <div className="entry-actions">
                  <button type="button" onClick={() => setLines([...lines, { productId: "", qty: "", unitValue: "", discount: "" }])}>{t("addLine")}</button>
                  {!lines.length && soldBefore.length > 0 && <button type="button" disabled={busy} onClick={startFromSales}>{t("targetFromSales")} {name(d.previousQuarter)}</button>}
                  {!lines.length && <button type="button" disabled={busy} onClick={copyPrevious}>{t("targetCopy")}</button>}
                  <button type="button" disabled={busy} onClick={() => run(saveLines)}>{t("save")}</button>
                  <button type="button" className="primary" disabled={busy || !payload().lines.length} onClick={() => run(async () => {
                    if (!(await ask.confirm(role === "owner" ? t("targetApproveNow") : t("targetSendConfirm")))) return;
                    await saveLines();
                    await api(`${path}/submit`, { body: {} });
                  })}>{role === "owner" ? t("targetApprove") : t("submitPlan")}</button>
                </div>
              )}
              {d.can.reopen && (
                <div className="entry-actions">
                  <button type="button" disabled={busy} onClick={() => run(async () => {
                    if (await ask.confirm(t("targetReopenConfirm"))) await api(`${path}/reopen`, { body: {} });
                  })}>{t("reopen")}</button>
                </div>
              )}
              {rows.some((r) => r.need > r.qtyN) && <p className="notice warn">{t("needQtyHint")}</p>}
              {error && <div className="form-error">{error}</div>}
              {edit && <p className="muted small">{t("unitValueHint")}</p>}
            </Card>
            {!edit && !d.target && role !== "rep" && <p className="muted">{t("targetNoRight")}</p>}
          </>
        );
}

/** Opens a target from its id (the approvals inbox). */
export function TargetById() {
  const { companyId, targetId } = useParams();
  const q = useApi<{ employeeId: string; quarter: string }>(`/c/${companyId}/targets-ref/${targetId}`);
  return <Async q={q}>{(d) => <Navigate to={`../targets/${d.employeeId}/${d.quarter}`} replace />}</Async>;
}
