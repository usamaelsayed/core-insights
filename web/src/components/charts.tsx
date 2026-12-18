import { useState } from "react";
import { egp, egpShort, n } from "../format";
import { useI18n } from "../i18n";

type Month = { m: string; sales: number; collected: number };

/** Grouped bars: sales vs collections per month. Hand-drawn SVG, no chart library. */
export function SalesCollectionsChart({ data }: { data: Month[] }) {
  const { t, lang } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <div className="state">{t("noData")}</div>;
  const W = 720, H = 240, padL = 52, padB = 26, padT = 10;
  const max = Math.max(1, ...data.map((d) => Math.max(d.sales, d.collected)));
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const y = (v: number) => padT + (H - padT - padB) * (1 - Math.max(0, v) / top);
  const band = (W - padL) / data.length;
  const bw = Math.min(26, band * 0.34);
  const rtl = lang === "ar";
  const x0 = (i: number) => (rtl ? W - padL - band * (i + 1) : padL + band * i);
  const months = lang === "ar"
    ? ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"]
    : ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = (m: string) => `${months[+m.slice(5, 7) - 1]}${data.length > 12 || data[0].m.slice(0, 4) !== data[data.length - 1].m.slice(0, 4) ? " " + m.slice(2, 4) : ""}`;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const h = hover == null ? null : data[hover];
  return (
    <div className="chart">
      <div className="legend">
        <span><i className="sw sales" />{t("sales")}</span>
        <span><i className="sw coll" />{t("collected")}</span>
        {h && (
          <span className="tip num">
            {label(h.m)}: {egp(h.sales, false)} / {egp(h.collected, false)} {t("egp")}
          </span>
        )}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("salesVsCollections")}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={rtl ? 0 : padL} x2={rtl ? W - padL : W} y1={y(v)} y2={y(v)} className="grid" />
            <text x={rtl ? W - padL + 6 : padL - 6} y={y(v) + 4} textAnchor={rtl ? "start" : "end"} className="axis">{egpShort(v)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = x0(i) + band / 2;
          return (
            <g key={d.m} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={x0(i)} y={padT} width={band} height={H - padT - padB} className={hover === i ? "hoverband" : "band"} />
              <rect x={cx - bw - 1} y={y(d.sales)} width={bw} height={Math.max(0, y(0) - y(d.sales))} rx={3} className="bar sales" />
              <rect x={cx + 1} y={y(d.collected)} width={bw} height={Math.max(0, y(0) - y(d.collected))} rx={3} className="bar coll" />
              <text x={cx} y={H - 8} textAnchor="middle" className="axis">{label(d.m)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** Horizontal bars for a ranked list. */
export function RankBars({ rows }: { rows: { label: string; value: number; sub?: string; onClick?: () => void }[] }) {
  const { t } = useI18n();
  if (!rows.length) return <div className="state">{t("noData")}</div>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="rankbars">
      {rows.map((r, i) => (
        <li key={i} onClick={r.onClick} className={r.onClick ? "clickable" : undefined}>
          <div className="rb-line">
            <span className="rb-label">{r.label}</span>
            <span className="num">{egp(r.value, false)}</span>
          </div>
          <div className="rb-track"><div className="rb-fill" style={{ width: `${(100 * Math.max(0, r.value)) / max}%` }} /></div>
          {r.sub && <div className="rb-sub">{r.sub}</div>}
        </li>
      ))}
    </ul>
  );
}

export const PIE_COLORS = ["#0f5f5c", "#d98a1c", "#3f7fbf", "#8a5cb8", "#c4504a", "#5a9e4b", "#b0892f", "#6b7a8f"];

/** Share of a total as a donut with a legend (value and percent). Small slices beyond 7 are grouped as "other". */
export function PieChart({ rows, label, count, unit, ordered, onPick }: {
  rows: { label: string; value: number; sub?: string; color?: string }[]; label: string;
  /** Plain counts (doctors, visits) instead of money; `ordered` keeps the given order; `onPick` gets the index in `rows`. */
  count?: boolean; unit?: string; ordered?: boolean; onPick?: (i: number) => void;
}) {
  const { t } = useI18n();
  const [hover, setHover] = useState<number | null>(null);
  const pos = rows.filter((r) => r.value > 0);
  if (!ordered) pos.sort((a, b) => b.value - a.value);
  const pick = (it: (typeof rows)[number]) => { if (onPick && rows.includes(it)) onPick(rows.indexOf(it)); };
  const items: typeof rows = pos.length > 8 ? [...pos.slice(0, 7), { label: t("other"), value: pos.slice(7).reduce((s, r) => s + r.value, 0) }] : pos;
  const total = items.reduce((s, r) => s + r.value, 0);
  if (!total) return <div className="state">{t("noData")}</div>;
  // The centre is the true sum, including any row that returns pushed below zero (it has no slice).
  const net = rows.reduce((s, r) => s + r.value, 0);
  const R = 80, r0 = 48, C = 90;
  let a = -Math.PI / 2;
  const arcs = items.map((it, i) => {
    const a0 = a, a1 = a + (2 * Math.PI * it.value) / total;
    a = a1;
    const big = a1 - a0 > Math.PI ? 1 : 0;
    const p = (ang: number, rad: number) => `${C + rad * Math.cos(ang)} ${C + rad * Math.sin(ang)}`;
    // A full circle cannot be one arc; split it in two.
    const d = items.length === 1
      ? `M ${p(0, R)} A ${R} ${R} 0 1 1 ${p(Math.PI, R)} A ${R} ${R} 0 1 1 ${p(0, R)} M ${p(0, r0)} A ${r0} ${r0} 0 1 0 ${p(Math.PI, r0)} A ${r0} ${r0} 0 1 0 ${p(0, r0)} Z`
      : `M ${p(a0, R)} A ${R} ${R} 0 ${big} 1 ${p(a1, R)} L ${p(a1, r0)} A ${r0} ${r0} 0 ${big} 0 ${p(a0, r0)} Z`;
    return { d, color: it.color ?? PIE_COLORS[i % PIE_COLORS.length], i };
  });
  const h = hover == null ? null : items[hover];
  return (
    <div className="pie">
      <svg viewBox={`0 0 ${C * 2} ${C * 2}`} role="img" aria-label={label}>
        {arcs.map((s) => (
          <path key={s.i} d={s.d} fill={s.color} fillRule="evenodd" stroke="var(--card)" strokeWidth={count && items.length > 1 ? 2 : 0}
            style={onPick && { cursor: "pointer" }} onClick={() => pick(items[s.i])} opacity={hover == null || hover === s.i ? 1 : 0.45}
            onMouseEnter={() => setHover(s.i)} onMouseLeave={() => setHover(null)} />
        ))}
        <text x={C} y={C - 4} textAnchor="middle" className="pie-total num">{h ? `${Math.round((100 * h.value) / total)}%` : count ? n(net) : egpShort(net)}</text>
        <text x={C} y={C + 14} textAnchor="middle" className="axis">{h ? h.label : unit ?? t("egp")}</text>
      </svg>
      <ul className="pie-legend">
        {items.map((it, i) => (
          <li key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} className={`${hover === i ? "on" : ""} ${onPick ? "clickable" : ""}`} onClick={() => pick(it)}>
            <i style={{ background: arcs[i].color }} />
            <span className="pl-label">{it.label}</span>
            <span className="num">{count ? n(it.value) : egp(it.value, false)}</span>
            <span className="num muted">{Math.round((1000 * it.value) / total) / 10}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
