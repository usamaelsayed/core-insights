import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n, type Key } from "../i18n";
import { DateInput } from "./DateInput";

export function Loading() {
  const { t } = useI18n();
  return <div className="state">{t("loading")}</div>;
}

export function ErrorBox({ error }: { error?: Error }) {
  const { t } = useI18n();
  return <div className="state error">{error?.message && error.message !== "internal" ? `${t("genericError")} (${error.message})` : t("genericError")}</div>;
}

/** Renders loading / error / content for a useApi result. */
export function Async<T>({ q, children }: { q: { data?: T; error?: Error; loading: boolean }; children: (d: T) => ReactNode }) {
  if (q.error) return <ErrorBox error={q.error} />;
  if (q.data === undefined) return <Loading />;
  return <div className={`loaded ${q.loading ? "refreshing" : ""}`}>{children(q.data)}</div>;
}

export function Card({ title, extra, children, className }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      {(title || extra) && (
        <header className="card-head">
          <h2>{title}</h2>
          {extra}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className={`kpi ${tone ?? ""}`}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num">{value}</div>
      {sub && <div className="kpi-sub">{sub}</div>}
    </div>
  );
}

const TONES: Record<string, string> = {
  over_limit: "bad", collect_90: "bad", expired: "bad", out: "bad", void: "bad", critical: "bad", stop_credit: "bad",
  near_limit: "warn", follow_up: "warn", expiring: "warn", reorder: "warn", dormant: "muted", sold_out: "muted", inactive: "muted",
  ok: "good", posted: "good", active: "good", approved: "good", paid: "good",
  pending: "warn", draft: "warn", rejected: "bad", cancelled: "muted",
};
export function Badge({ value, label }: { value: string; label?: string }) {
  const { t } = useI18n();
  return <span className={`badge ${TONES[value] ?? ""}`}>{label ?? t(value as Key) ?? value}</span>;
}

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      <div className="toolbar">{children}</div>
    </div>
  );
}

export function DateRange({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const { t } = useI18n();
  return (
    <div className="daterange">
      <label>
        {t("from")} <DateInput value={from} onChange={(e) => onChange(e.target.value, to)} />
      </label>
      <label>
        {t("to")} <DateInput value={to} onChange={(e) => onChange(from, e.target.value)} />
      </label>
    </div>
  );
}

export type Col<T> = {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  value?: (row: T) => string | number | null; // for sorting
  num?: boolean;
  total?: (rows: T[]) => ReactNode;
  className?: string;
};

/** How a row reads on a phone: two lines. A tap opens the row's page, or its full details when it has none. */
export type Brief = { title: ReactNode; side?: ReactNode; sub?: ReactNode; badge?: ReactNode; off?: boolean; lead?: ReactNode };

const PHONE = "(max-width: 760px)";
export const isPhone = () => window.matchMedia(PHONE).matches;
export function usePhone() {
  const [on, setOn] = useState(isPhone);
  useEffect(() => {
    const m = window.matchMedia(PHONE);
    const f = () => setOn(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return on;
}

const PAGE = 40;
function BriefList<T>({ rows, cols, brief, onRow, first = PAGE, headline }: { rows: T[]; cols: Col<T>[]; brief: (r: T) => Brief; onRow?: (r: T) => void; first?: number; headline?: string }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(first);
  const [open, setOpen] = useState<string | null>(null);
  const all = cols.filter((c) => c.total);
  const totals = headline ? cols.filter((c) => c.key === headline && c.total) : all.length > 2 ? all.slice(0, 1) : all; // more than two are already on the cards above the list
  return (
    <div className="brief-list">
      <div className="brief-total">
        <span>{t("total")} ({rows.length})</span>
        {totals.map((c) => <span key={c.key}>{(headline || totals.length > 1) && c.label !== t("total") && <small>{c.label} </small>}<b className="num">{c.total!(rows)}</b></span>)}
      </div>
      {rows.slice(0, shown).map((r, i) => {
        const b = brief(r);
        const id = String((r as any).id ?? i);
        const on = open === id;
        return (
          <div key={id} className={`brief ${b.off ? "off" : ""} ${on ? "open" : ""}`}>
            {b.lead}
            <button type="button" className="brief-row" aria-expanded={onRow ? undefined : on} onClick={() => (onRow ? onRow(r) : setOpen(on ? null : id))}>
              <span className="brief-line"><b className="brief-title">{b.title}</b>{b.side != null && <b className="num">{b.side}</b>}</span>
              <span className="brief-line"><span className="brief-sub">{b.sub}</span>{b.badge}</span>
            </button>
            {on && (
              <dl className="brief-more">
                {cols.map((c) => (c.label
                  ? <div key={c.key}><dt>{c.label}</dt><dd>{(c.render ? c.render(r) : (r as any)[c.key]) || "—"}</dd></div>
                  : <div key={c.key} className="acts">{c.render?.(r)}</div>))}
              </dl>
            )}
          </div>
        );
      })}
      {rows.length > shown && <button type="button" className="brief-next" onClick={() => setShown(shown + PAGE)}>{t("showMore")} ({rows.length - shown})</button>}
    </div>
  );
}

/** A sortable table with an optional totals row. */
export function Table<T>({ rows, cols, onRow, empty, initialSort, brief, briefFirst, briefTotal }: {
  rows: T[]; cols: Col<T>[]; onRow?: (r: T) => void; empty?: string; initialSort?: { key: string; dir: 1 | -1 };
  /** Give this for long lists: a phone then shows two lines per row instead of a tall card. */
  brief?: (r: T) => Brief;
  /** Rows a phone shows before "show more", and the one column whose total heads the list. */
  briefFirst?: number; briefTotal?: string;
}) {
  const phone = usePhone();
  const { t } = useI18n();
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | undefined>(initialSort);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const col = cols.find((c) => c.key === sort.key);
    const get = col?.value ?? ((r: T) => (r as any)[sort.key]);
    return [...rows].sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [rows, cols, sort]);
  // On a phone, a table wider than the screen turns into one card per row.
  const wrapRef = useRef<HTMLDivElement>(null);
  const natural = useRef(0);
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const w = wrapRef.current;
    if (!w) return;
    const check = () => {
      const tbl = w.querySelector("table");
      if (!tbl) return;
      if (!w.classList.contains("stacked")) natural.current = tbl.scrollWidth;
      setStacked(window.innerWidth <= 760 && natural.current > w.clientWidth + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(w);
    return () => ro.disconnect();
  }, [sorted, cols.length]);
  if (!rows.length) return <div className="state">{empty ?? t("noData")}</div>;
  if (brief && phone) return <BriefList rows={sorted} cols={cols} brief={brief} onRow={onRow} first={briefFirst} headline={briefTotal} />;
  const hasTotals = cols.some((c) => c.total);
  return (
    <div className={`table-wrap ${stacked ? "stacked" : ""}`} ref={wrapRef}>
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th
                key={c.key}
                className={`${c.num ? "num" : ""} ${c.className ?? ""}`}
                onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key ? (-s.dir as 1 | -1) : c.num ? -1 : 1 }))}
              >
                {c.label}
                {sort?.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r, i) => (
            <tr key={(r as any).id ?? i} onClick={onRow ? () => onRow(r) : undefined} className={onRow ? "clickable" : undefined}>
              {cols.map((c) => (
                <td key={c.key} data-label={c.label} className={`${c.num ? "num" : ""} ${c.className ?? ""}`}>
                  {c.render ? c.render(r) : (r as any)[c.key] ?? "—"}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {hasTotals && (
          <tfoot>
            <tr>
              {cols.map((c, i) => (
                <td key={c.key} data-label={i === 0 ? "" : c.label} className={`${c.num ? "num" : ""} ${c.className?.includes("col-minor") ? "col-minor" : ""}`}>
                  {c.total ? c.total(rows) : i === 0 ? `${t("total")} (${rows.length})` : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

export const sum = <T,>(rows: T[], f: (r: T) => number | null | undefined) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
