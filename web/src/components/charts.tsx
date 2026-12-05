import { useState } from "react";
import { egp, egpShort } from "../format";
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
