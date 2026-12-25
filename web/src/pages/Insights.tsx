import { useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { RankBars } from "../components/charts";
import { Card, Kpi, Table, sum, type Col } from "../components/ui";
import { date, egp, n, pct } from "../format";
import { useI18n, type Key } from "../i18n";

/** The detailed sections of the dashboard, fed by /insights. */

type Tone = "bad" | "warn" | "info";
type Pulse = { from: string; to: string; sales: number; collected: number; invoices: number; customers: number; avgInvoice: number; profit: number | null; newCustomers: number };
type Product = {
  id: string; name: string; units: number; sales: number; share: number; trend: number | null; avgPrice: number | null; discount: number | null;
  profit: number | null; margin: number | null; customers: number; onHand: number; perMonth: number; isNew: boolean; stockDays: number; cover: number | null; reorderLevel: number; value: number | null; runsOut: string | null;
};
type Area = {
  id: string; area: string; rep: string | null; sales: number; share: number; trend: number | null; collected: number; collectionRate: number | null; balance: number; over90: number;
  customers: number; allCustomers: number; invoices: number; avgInvoice: number | null; profit: number | null; margin: number | null;
};
type Cust = {
  id: string; name: string; area: string; rep: string | null; sales: number; share: number; trend: number | null; collected: number; invoices: number; balance: number; over90: number;
  lastOrder: string | null; silent: number | null; gap: number | null; bought: number; state: string;
};
type Month = { m: string; invoices: number; customers: number; sales: number; collected: number; profit: number | null; expenses: number | null; net: number | null };
type Person = {
  id: string; name: string; visits: number; days: number; planned: number; fromPlan: number; doctors: number; doctorsA: number; seen: number; seenA: number;
  target: number | null; quarterSales: number; quarterCollected: number;
};
export type InsightsData = {
  trendFrom: string | null; prevFrom: string; prevTo: string; to: string; quarter: string;
  decisions: { kind: string; tone: Tone; count?: number; amount?: number | null; rate?: number; names?: string[]; to: string }[];
  position: { cash: number; cheques: number; receivables: number; stock: number; payables: number; funding: number; invested: number; total: number; slowStock: number; newStock: number; monthlyExpenses: number | null; monthlySales: number | null; breakEven: number | null } | null;
  pulse: { now: Pulse; before: Pulse };
  totals: { invoices: number; avgInvoice: number | null; returned: number; returnRate: number | null; grossProfit: number | null; newCustomers: number; dso: number | null; expenses: number | null; net: number | null; netMargin: number | null };
  monthly: Month[]; products: Product[]; areas: Area[]; people: Person[];
  batches: { product: string; batch: string; expiry: string; days: number; onHand: number; left: number; tooNew: boolean; value: number | null; atRisk: number | null }[];
  matrix: { products: { id: string; name: string }[]; cells: { area: string; values: number[] }[] };
  debt: { balance: number; b0_30: number; b31_60: number; b61_90: number; b90: number; overdue: number };
  groups: { state: string; count: number; sales: number }[];
  customers: Cust[]; customerCount: number; top3: number; chase: Cust[]; chaseCount: number;
  expenses: { name: string; amount: number }[] | null;
};

const MONTHS = {
  ar: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};
const monthName = (m: string, lang: string) => `${MONTHS[lang === "ar" ? "ar" : "en"][+m.slice(5, 7) - 1]} ${m.slice(2, 4)}`;

/** Up or down against before: arrow and figure, so it never relies on colour alone. */
export function Trend({ v }: { v: number | null | undefined }) {
  if (v == null) return <span className="muted">—</span>;
  if (Math.abs(v) < 0.005) return <span className="trend muted num">0%</span>;
  return <span className={`trend num ${v > 0 ? "up" : "down"}`}>{v > 0 ? "▲" : "▼"} {v > 2 ? `${n(v + 1)}×` : `${Math.round(Math.abs(v) * 100)}%`}</span>;
}
const ratio = (now: number, before: number) => (before > 0 ? now / before - 1 : null);

function Share({ v }: { v: number }) {
  return <span className="share"><i><b style={{ width: `${Math.max(0, Math.min(1, v)) * 100}%` }} /></i><span className="num">{pct(v)}</span></span>;
}

/** Arabic counting: one, two, 3–10, then 11 and up. */
const COUNT: Record<string, [string, string, string, string, string, string]> = {
  customer: ["عميل واحد", "عميلين", "عملاء", "عميل", "customer", "customers"],
  product: ["صنف واحد", "صنفين", "أصناف", "صنف", "product", "products"],
  batch: ["تشغيلة واحدة", "تشغيلتين", "تشغيلات", "تشغيلة", "batch", "batches"],
  rep: ["مندوب واحد", "مندوبين", "مناديب", "مندوب", "rep", "reps"],
};
const counted = (k: string, v: number, lang: string) => {
  const c = COUNT[k];
  if (lang !== "ar") return `${v} ${v === 1 ? c[4] : c[5]}`;
  return v === 1 ? c[0] : v === 2 ? c[1] : v <= 10 ? `${v} ${c[2]}` : `${v} ${c[3]}`;
};
const NOUN: Record<string, string> = { oldDebt: "customer", stopped: "customer", late: "customer", runningOut: "product", expiryRisk: "batch", noTarget: "rep" };

export function Decisions({ x, worth }: { x: InsightsData; worth: number | null }) {
  const { t, lang } = useI18n();
  const nav = useNavigate();
  const [all, setAll] = useState(false);
  const fill = (key: string, d: InsightsData["decisions"][number]) => t(key as Key)
    .replace("{n}", d.count != null && NOUN[d.kind] ? counted(NOUN[d.kind], d.count, lang) : "")
    .replace("{amt}", d.amount != null ? egp(Math.abs(d.amount), false) : "—")
    .replace("{rate}", d.rate != null ? `${Math.round(Math.abs(d.rate) * 100)}%` : "")
    .replace("{names}", (d.names ?? []).join(lang === "ar" ? "، " : ", "));
  // Expenses above gross profit: say so plainly, then set it against the profit still inside the stock.
  const inStock = x.position && worth != null ? worth - x.position.stock : null;
  const isLoss = (d: InsightsData["decisions"][number]) => d.kind === "loss";
  const covered = (d: InsightsData["decisions"][number]) => inStock != null && inStock >= Math.abs(d.amount ?? 0);
  const order = { bad: 0, warn: 1, info: 2 };
  const list = x.decisions.map((d) => (isLoss(d) && covered(d) ? { ...d, tone: "warn" as const } : d)).sort((a, b) => order[a.tone] - order[b.tone]);
  const lossText = (d: InsightsData["decisions"][number]) => [
    t("in_d_loss_do").replace("{gross}", egp(x.totals.grossProfit, false)).replace("{exp}", egp(x.totals.expenses, false)),
    inStock != null && inStock > 0 ? t(covered(d) ? "in_d_loss_covered" : "in_d_loss_partly").replace("{hid}", egp(inStock, false)) : "",
  ].join(" ");
  const rows = all ? list : list.slice(0, 8);
  return (
    <Card title={`${t("in_decisions")} (${x.decisions.length})`}>
      {!x.decisions.length && <div className="state">{t("in_allGood")}</div>}
      <ul className="decisions">
        {rows.map((d, i) => (
          <li key={i} className={d.tone} onClick={() => nav(`../${d.to}`)}>
            <span className={`badge ${d.tone === "info" ? "" : d.tone}`}>{t(`in_tone_${d.tone}` as Key)}</span>
            <div>
              <b>{fill(`in_d_${d.kind}`, d)}</b>
              <p>{isLoss(d) ? lossText(d) : fill(d.kind === "expiryRisk" && d.amount == null ? "in_d_expiryRisk_noCost" : `in_d_${d.kind}_do`, d)}</p>
            </div>
          </li>
        ))}
      </ul>
      {x.decisions.length > 8 && <button className="link-btn" onClick={() => setAll(!all)}>{all ? t("in_less") : `${t("in_more")} (${x.decisions.length - 8})`}</button>}
    </Card>
  );
}

export function MoreKpis({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const k = x.totals;
  return (
    <>
      {k.net != null && <Kpi label={t("in_net")} value={egp(k.net, false)} sub={`${t("in_netSub")} ${pct(k.netMargin)}`} tone={k.net < 0 ? "bad" : "good"} />}
      {k.expenses != null && <Kpi label={t("in_expenses")} value={egp(k.expenses, false)} sub={t("egp")} />}
      <Kpi label={t("in_invoices")} value={n(k.invoices)} sub={`${t("in_avgInvoice")}: ${egp(k.avgInvoice, false)}`} />
      <Kpi label={t("in_dso")} value={k.dso == null ? "—" : `${Math.round(k.dso)} ${t("in_day")}`} sub={t("in_dsoSub")} />
      <Kpi label={t("in_newCustomers")} value={n(k.newCustomers)} sub={t("in_newCustomersSub")} />
      <Kpi label={t("in_returns")} value={egp(k.returned, false)} sub={`${t("in_ofSales")}: ${pct(k.returnRate)}`} />
    </>
  );
}

/** What the company owns beside the loss: cash, debts, goods, the profit still in the goods, and the sales that cover expenses. */
function Position({ x, worth }: { x: InsightsData; worth: number | null }) {
  const { t } = useI18n();
  const p = x.position;
  if (!p) return null;
  const line = (label: string, v: number, cls = "") => (
    <li className={cls}><span>{label}</span><span className="num">{egp(v, false)}</span></li>
  );
  const back = worth != null ? p.total + worth - p.stock - p.invested : null;
  const gap = p.breakEven != null && p.monthlySales != null ? p.breakEven - p.monthlySales : null;
  return (
    <div className="position">
      <Card title={t("in_pos_now")}>
        <ul className="sumlist">
          {line(t("in_pos_cash"), p.cash)}
          {p.cheques !== 0 && line(t("in_pos_cheques"), p.cheques)}
          {line(t("in_pos_recv"), p.receivables)}
          {line(t("in_pos_stock"), p.stock)}
          {p.payables !== 0 && line(t("in_pos_pay"), -p.payables)}
          {line(t("in_pos_total"), p.total, "sum")}
        </ul>
        <p className="muted small">{t("in_pos_nowHint")}</p>
      </Card>
      {worth != null && (
        <Card title={t("in_pos_hidden")}>
          <ul className="sumlist">
            {line(t("in_pos_worth"), worth)}
            {line(t("in_pos_costLine"), -p.stock)}
            {line(t("in_pos_profit"), worth - p.stock, "sum")}
            {p.newStock > 0 && line(t("in_pos_new"), p.newStock)}
            {p.slowStock > 0 && line(t("in_pos_slow"), p.slowStock, "warn-text")}
          </ul>
          <p className="muted small">{t("in_pos_hiddenHint")}</p>
        </Card>
      )}
      {worth != null && p.invested > 0 && (
        <Card title={t("in_pos_capital")}>
          <ul className="sumlist">
            {line(t("in_pos_invested"), p.invested)}
            {line(t("in_pos_total_now"), p.total)}
            {line(t("in_pos_profit_plus"), worth - p.stock)}
            {line(t("in_pos_ifSold"), p.total + worth - p.stock, "strong")}
            {line(t(back! < 0 ? "in_pos_left" : "in_pos_above"), Math.abs(back!), `sum ${back! < 0 ? "bad-text" : "good-text"}`)}
          </ul>
          <p className="muted small">{t("in_pos_capitalHint")}</p>
        </Card>
      )}
      <Card title={t("in_pos_even")}>
        {gap == null ? <p className="muted">{t("in_pos_short")}</p> : (
          <>
            <ul className="sumlist">
              {line(t("in_pos_exp"), p.monthlyExpenses!)}
              {line(t("in_pos_need"), p.breakEven!, "strong")}
              {line(t("in_pos_avg"), p.monthlySales!)}
              {line(t(gap > 0 ? "in_pos_gap" : "in_pos_over"), Math.abs(gap), `sum ${gap > 0 ? "bad-text" : "good-text"}`)}
            </ul>
            <p className="muted small">{t("in_pos_evenHint")}</p>
          </>
        )}
      </Card>
    </div>
  );
}

function PulseCard({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const { now, before } = x.pulse;
  const items: [string, string, number, number][] = [
    [t("sales"), egp(now.sales, false), now.sales, before.sales],
    [t("collected"), egp(now.collected, false), now.collected, before.collected],
    ...(now.profit != null ? [[t("grossProfit"), egp(now.profit, false), now.profit, before.profit ?? 0] as [string, string, number, number]] : []),
    [t("in_invoices"), n(now.invoices), now.invoices, before.invoices],
    [t("in_avgInvoice"), egp(now.avgInvoice, false), now.avgInvoice, before.avgInvoice],
    [t("in_buyers"), n(now.customers), now.customers, before.customers],
  ];
  return (
    <Card title={t("in_pulse")} extra={<span className="muted small num">{date(now.from)} → {date(now.to)}</span>}>
      <div className="pulse">
        {items.map(([label, value, a, b]) => (
          <div key={label}>
            <span className="kpi-label">{label}</span>
            <strong className="num">{value}</strong>
            <Trend v={ratio(a, b)} />
          </div>
        ))}
      </div>
      <p className="muted small">{t("in_pulseHint")}</p>
    </Card>
  );
}

function MonthTable({ x }: { x: InsightsData }) {
  const { t, lang } = useI18n();
  // A month still running is not compared with a full one.
  const monthEnd = new Date(Date.UTC(+x.to.slice(0, 4), +x.to.slice(5, 7), 0)).toISOString().slice(0, 10);
  const open = x.to < monthEnd ? x.to.slice(0, 7) : "";
  const before = new Map(x.monthly.map((m, i) => [m.m, i && m.m !== open ? ratio(m.sales, x.monthly[i - 1].sales) : null]));
  const cost = x.monthly.some((m) => m.profit != null), fin = x.monthly.some((m) => m.net != null);
  const cols: Col<Month>[] = [
    { key: "m", label: t("month"), className: "strong", render: (r) => <>{monthName(r.m, lang)}{r.m === open && <span className="muted small"> · {t("in_notClosed")}</span>}</> },
    { key: "sales", label: t("sales"), num: true, render: (r) => egp(r.sales, false), total: (a) => egp(sum(a, (r) => r.sales), false) },
    { key: "chg", label: t("in_vsMonth"), num: true, value: (r) => before.get(r.m) ?? null, render: (r) => <Trend v={before.get(r.m)} /> },
    { key: "collected", label: t("collected"), num: true, render: (r) => egp(r.collected, false), total: (a) => egp(sum(a, (r) => r.collected), false) },
    { key: "rate", label: t("collectionRate"), num: true, value: (r) => (r.sales > 0 ? r.collected / r.sales : null), render: (r) => (r.sales > 0 ? pct(r.collected / r.sales) : "—"), total: (a) => pct(sum(a, (r) => r.collected) / (sum(a, (r) => r.sales) || 1)) },
    { key: "invoices", label: t("in_invoices"), num: true, total: (a) => n(sum(a, (r) => r.invoices)) },
    { key: "customers", label: t("in_buyers"), num: true },
    ...(cost ? [{ key: "profit", label: t("grossProfit"), num: true, render: (r: Month) => egp(r.profit, false), total: (a: Month[]) => egp(sum(a, (r) => r.profit), false) }] : []),
    ...(fin ? [
      { key: "expenses", label: t("in_expenses"), num: true, render: (r: Month) => egp(r.expenses, false), total: (a: Month[]) => egp(sum(a, (r) => r.expenses), false) },
      { key: "net", label: t("in_net"), num: true, render: (r: Month) => <strong className={(r.net ?? 0) < 0 ? "bad-text" : "good-text"}>{egp(r.net, false)}</strong>, total: (a: Month[]) => egp(sum(a, (r) => r.net), false) },
    ] : []),
  ];
  return <Card title={t("in_monthly")}><Table rows={x.monthly} cols={cols} initialSort={{ key: "m", dir: -1 }} /></Card>;
}

function ProductTable({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const cost = x.products.some((p) => p.profit != null);
  return (
    <Card title={t("in_products")}>
      <Table<Product> rows={x.products} initialSort={{ key: "sales", dir: -1 }} cols={[
        { key: "name", label: t("product"), className: "strong" },
        { key: "sales", label: t("sales"), num: true, render: (r) => egp(r.sales, false), total: (a) => egp(sum(a, (r) => r.sales), false) },
        { key: "share", label: t("in_share"), render: (r) => <Share v={r.share} />, value: (r) => r.share },
        { key: "trend", label: t("in_trend"), num: true, render: (r) => <Trend v={r.trend} /> },
        { key: "units", label: t("units"), num: true, render: (r) => n(r.units), total: (a) => n(sum(a, (r) => r.units)) },
        { key: "avgPrice", label: t("in_avgPrice"), num: true, render: (r) => egp(r.avgPrice) },
        { key: "discount", label: t("avgDiscount"), num: true, render: (r) => pct(r.discount) },
        ...(cost ? [
          { key: "profit", label: t("grossProfit"), num: true, render: (r: Product) => egp(r.profit, false), total: (a: Product[]) => egp(sum(a, (r) => r.profit), false) },
          { key: "margin", label: t("grossMargin"), num: true, render: (r: Product) => pct(r.margin) },
        ] : []),
        { key: "customers", label: t("in_buyers"), num: true },
      ]} />
    </Card>
  );
}

function AreaTable({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const cost = x.areas.some((a) => a.profit != null);
  return (
    <Card title={t("in_areas")}>
      <Table<Area> rows={x.areas} initialSort={{ key: "sales", dir: -1 }} cols={[
        { key: "area", label: t("area"), className: "strong" },
        { key: "rep", label: t("rep"), render: (r) => r.rep ?? t("unassigned") },
        { key: "sales", label: t("sales"), num: true, render: (r) => egp(r.sales, false), total: (a) => egp(sum(a, (r) => r.sales), false) },
        { key: "share", label: t("in_share"), render: (r) => <Share v={r.share} /> },
        { key: "trend", label: t("in_trend"), num: true, render: (r) => <Trend v={r.trend} /> },
        { key: "collected", label: t("collected"), num: true, render: (r) => egp(r.collected, false), total: (a) => egp(sum(a, (r) => r.collected), false) },
        { key: "collectionRate", label: t("collectionRate"), num: true, render: (r) => <span className={r.collectionRate != null && r.collectionRate < 0.8 ? "bad-text" : ""}>{pct(r.collectionRate)}</span> },
        { key: "balance", label: t("in_owed"), num: true, render: (r) => egp(r.balance, false), total: (a) => egp(sum(a, (r) => r.balance), false) },
        { key: "over90", label: t("over90"), num: true, render: (r) => (r.over90 ? <span className="bad-text">{egp(r.over90, false)}</span> : "0"), total: (a) => egp(sum(a, (r) => r.over90), false) },
        { key: "customers", label: t("in_buyersOfAll"), num: true, render: (r) => `${r.customers} / ${r.allCustomers}` },
        { key: "avgInvoice", label: t("in_avgInvoice"), num: true, render: (r) => egp(r.avgInvoice, false) },
        ...(cost ? [{ key: "margin", label: t("grossMargin"), num: true, render: (r: Area) => pct(r.margin) }] : []),
      ]} />
    </Card>
  );
}

/** Area × product: the darker the cell, the more it sells. One hue; the figure is always printed. */
function Matrix({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const { products, cells } = x.matrix;
  if (!products.length || !cells.length) return null;
  const max = Math.max(1, ...cells.flatMap((c) => c.values));
  return (
    <Card title={t("in_matrix")}>
      <div className="table-wrap matrix">
        <table>
          <thead><tr><th>{t("product")}</th>{cells.map((c) => <th key={c.area} className="num">{c.area}</th>)}</tr></thead>
          <tbody>
            {products.map((p, i) => (
              <tr key={p.id}>
                <td className="strong">{p.name}</td>
                {cells.map((c) => {
                  const v = c.values[i], k = Math.max(0, v) / max;
                  return <td key={c.area} className="num" title={`${p.name} · ${c.area}: ${egp(v, false)}`}
                    style={v > 0 ? { background: `rgba(19,138,131,${0.08 + 0.82 * k})`, color: k > 0.55 ? "#fff" : undefined } : undefined}>{v ? egp(v, false) : <span className="muted">0</span>}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">{t("in_matrixHint")}</p>
    </Card>
  );
}

function Customers({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const nav = useNavigate();
  const open = (r: Cust) => nav(`../customers/${r.id}`);
  return (
    <>
      <div className="kpis compact">
        {x.groups.map((g) => (
          <Kpi key={g.state} label={t(`in_g_${g.state}` as Key)} value={n(g.count)} sub={t(`in_g_${g.state}_hint` as Key)} tone={g.state === "stopped" && g.count ? "bad" : g.state === "late" && g.count ? "warn" : undefined} />
        ))}
        <Kpi label={t("in_top3")} value={pct(x.top3)} sub={t("in_top3Hint")} tone={x.top3 > 0.5 ? "warn" : undefined} />
      </div>
      <Card title={t("in_chase")} extra={<span className="muted small">{x.chase.length < x.chaseCount ? `${x.chase.length} / ${x.chaseCount}` : x.chaseCount}</span>}>
        <p className="muted small">{t("in_chaseHint")}</p>
        <Long rows={x.chase}>{(rows) => <Table<Cust> rows={rows} onRow={open} cols={[
          { key: "name", label: t("customer"), className: "strong" },
          { key: "state", label: t("in_state"), render: (r) => <span className={`badge ${r.state === "stopped" ? "bad" : "warn"}`}>{t(`in_st_${r.state}` as Key)}</span> },
          { key: "area", label: t("area") },
          { key: "rep", label: t("rep"), render: (r) => r.rep ?? t("unassigned") },
          { key: "silent", label: t("in_silent"), num: true, render: (r) => n(r.silent) },
          { key: "gap", label: t("in_gap"), num: true, render: (r) => (r.gap == null ? "—" : Math.round(r.gap)) },
          { key: "bought", label: t("in_bought"), num: true, render: (r) => egp(r.bought, false) },
          { key: "balance", label: t("in_owed"), num: true, render: (r) => egp(r.balance, false) },
        ]} />}</Long>
      </Card>
      <Card title={t("in_topCustomers")} extra={<span className="muted small">{x.customers.length < x.customerCount ? `${x.customers.length} / ${x.customerCount}` : x.customerCount}</span>}>
        <Long rows={x.customers}>{(rows) => <Table<Cust> rows={rows} onRow={open} initialSort={{ key: "sales", dir: -1 }} cols={[
          { key: "name", label: t("customer"), className: "strong" },
          { key: "area", label: t("area") },
          { key: "sales", label: t("sales"), num: true, render: (r) => egp(r.sales, false) },
          { key: "share", label: t("in_share"), render: (r) => <Share v={r.share} /> },
          { key: "trend", label: t("in_trend"), num: true, render: (r) => <Trend v={r.trend} /> },
          { key: "invoices", label: t("in_invoices"), num: true },
          { key: "collected", label: t("collected"), num: true, render: (r) => egp(r.collected, false) },
          { key: "balance", label: t("in_owed"), num: true, render: (r) => egp(r.balance, false) },
          { key: "over90", label: t("over90"), num: true, render: (r) => (r.over90 ? <span className="bad-text">{egp(r.over90, false)}</span> : "0") },
          { key: "lastOrder", label: t("lastOrder"), render: (r) => date(r.lastOrder) },
        ]} />}</Long>
      </Card>
    </>
  );
}

/** What customers owe, by age. Darker means older; the part past 90 days wears the alert colour. */
function DebtBar({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  const d = x.debt;
  const parts: [string, number, string][] = [["0–30", d.b0_30, "#8fc9c4"], ["31–60", d.b31_60, "#3f9d96"], ["61–90", d.b61_90, "#0f5f5c"], ["+90", d.b90, "#b42318"]];
  const all = parts.reduce((s, p) => s + p[1], 0);
  return (
    <Card title={t("in_debtAge")}>
      {!all ? <div className="state">{t("noData")}</div> : (
        <>
          <div className="agebar" role="img" aria-label={t("in_debtAge")}>
            {parts.filter((p) => p[1] > 0).map(([k, v, c]) => <i key={k} style={{ flexGrow: v, background: c }} title={`${k}: ${egp(v, false)} (${pct(v / all)})`} />)}
          </div>
          <ul className="pie-legend">
            {parts.map(([k, v, c]) => (
              <li key={k}><i style={{ background: c }} /><span><span className="num">{k}</span> {t("in_day")}</span><span className="num">{egp(v, false)}</span><span className="num muted">{pct(v / all)}</span></li>
            ))}
          </ul>
          <p className="small"><b>{t("in_overdue")}:</b> <span className="num">{egp(d.overdue, false)}</span> {t("egp")}</p>
          <p className="muted small">{t("in_overdueHint")}</p>
        </>
      )}
    </Card>
  );
}

function Stock({ x, critical }: { x: InsightsData; critical: number }) {
  const { t } = useI18n();
  const cost = x.products.some((p) => p.value != null);
  const state = (p: Product) =>
    p.onHand <= 0 ? ["bad", "in_s_out"] : p.isNew && !(p.perMonth > 0 && p.cover! < 1.5) ? ["", "in_s_new"] : p.perMonth <= 0 ? ["warn", "in_s_still"] : p.cover! < 1.5 ? ["bad", "in_s_order"] : p.cover! > 12 ? ["warn", "in_s_slow"] : ["good", "in_s_ok"];
  return (
    <>
      <Card title={t("in_stock")}>
        <p className="muted small">{t("in_stockHint")}</p>
        <Table<Product> rows={x.products} initialSort={{ key: "cover", dir: 1 }} cols={[
          { key: "name", label: t("product"), className: "strong" },
          { key: "onHand", label: t("onHand"), num: true, render: (r) => n(r.onHand) },
          { key: "perMonth", label: t("in_perMonth"), num: true, render: (r) => n(Math.round(r.perMonth)) },
          { key: "stockDays", label: t("in_stockDays"), num: true },
          { key: "cover", label: t("monthsCover"), num: true, render: (r) => (r.cover == null ? "—" : r.isNew ? <span className="muted">~{n(r.cover)}</span> : n(r.cover)) },
          { key: "runsOut", label: t("in_runsOut"), render: (r) => date(r.runsOut) },
          { key: "state", label: t("in_state"), value: (r) => r.cover ?? 999, render: (r) => { const [c, k] = state(r); return <span className={`badge ${c}`}>{t(k as Key)}</span>; } },
          ...(cost ? [{ key: "value", label: t("in_stockCost"), num: true, render: (r: Product) => egp(r.value, false), total: (a: Product[]) => egp(sum(a, (r) => r.value), false) }] : []),
        ]} />
      </Card>
      <Card title={t("in_batches")}>
        <p className="muted small">{t("in_batchesHint")}</p>
        <Table rows={x.batches} initialSort={{ key: "expiry", dir: 1 }} cols={[
          { key: "product", label: t("product"), className: "strong" },
          { key: "batch", label: t("batch") },
          { key: "expiry", label: t("expiry"), render: (r) => <span className={r.days <= critical ? "bad-text" : ""}>{date(r.expiry)}</span> },
          { key: "days", label: t("in_daysLeft"), num: true, render: (r) => n(r.days) },
          { key: "onHand", label: t("onHand"), num: true, render: (r) => n(r.onHand) },
          { key: "left", label: t("in_left"), num: true, render: (r) => r.tooNew ? <span className="muted">{t("in_s_new")}</span> : (r.left ? <strong className="bad-text">{n(r.left)}</strong> : "0") },
          ...(cost ? [{ key: "atRisk", label: t("in_atRisk"), num: true, render: (r: InsightsData["batches"][number]) => (r.atRisk ? <span className="bad-text">{egp(r.atRisk, false)}</span> : "0"), total: (a: InsightsData["batches"]) => egp(sum(a, (r) => r.atRisk), false) }] : []),
        ]} />
      </Card>
    </>
  );
}

function People({ x }: { x: InsightsData }) {
  const { t } = useI18n();
  if (!x.people.length) return null;
  const rate = (a: number, b: number) => (b ? `${a} / ${b} (${Math.round((100 * a) / b)}%)` : "—");
  return (
    <Card title={t("in_people")}>
      <p className="muted small">{t("in_peopleHint").replace("{q}", x.quarter)}</p>
      <Table<Person> rows={x.people} initialSort={{ key: "quarterSales", dir: -1 }} cols={[
        { key: "name", label: t("rep"), className: "strong" },
        { key: "quarterSales", label: t("in_qSales"), num: true, render: (r) => egp(r.quarterSales, false) },
        { key: "target", label: t("in_target"), num: true, render: (r) => (r.target ? egp(r.target, false) : <span className="muted">{t("in_noTarget")}</span>) },
        { key: "ach", label: t("achievement"), num: true, value: (r) => (r.target ? r.quarterSales / r.target : null), render: (r) => (r.target ? pct(r.quarterSales / r.target) : "—") },
        { key: "quarterCollected", label: t("in_qCollected"), num: true, render: (r) => egp(r.quarterCollected, false) },
        { key: "visits", label: t("in_visits"), num: true },
        { key: "perDay", label: t("in_perDay"), num: true, value: (r) => (r.days ? r.visits / r.days : null), render: (r) => (r.days ? n(r.visits / r.days) : "—") },
        { key: "fromPlan", label: t("in_fromPlan"), num: true, value: (r) => (r.planned ? r.fromPlan / r.planned : null), render: (r) => rate(r.fromPlan, r.planned) },
        { key: "seen", label: t("in_seen"), num: true, value: (r) => (r.doctors ? r.seen / r.doctors : null), render: (r) => rate(r.seen, r.doctors) },
        { key: "seenA", label: t("in_seenA"), num: true, value: (r) => (r.doctorsA ? r.seenA / r.doctorsA : null), render: (r) => rate(r.seenA, r.doctorsA) },
      ]} />
    </Card>
  );
}

/** A long list starts with its first rows; the rest open on request. */
function Long<T>({ rows, children }: { rows: T[]; children: (rows: T[]) => ReactNode }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  return (
    <>
      {children(all ? rows : rows.slice(0, 8))}
      {rows.length > 8 && <button className="link-btn" onClick={() => setAll(!all)}>{all ? t("in_less") : `${t("in_all")} (${rows.length})`}</button>}
    </>
  );
}

const SECTIONS = ["decisions", "position", "time", "products", "areas", "customers", "debt", "stock", "money", "team"] as const;
export type SectionId = (typeof SECTIONS)[number];

function Section({ id, cur, children }: { id: SectionId; cur: SectionId; children: ReactNode }) {
  const { t } = useI18n();
  return <section id={`s-${id}`} className={`dash-section ${cur === id ? "cur" : ""}`}><h2 className="dash-title">{t(`in_sec_${id}` as Key)}</h2>{children}</section>;
}

/** Everything under the headline figures. The older charts are passed in so each sits beside its details. */
export function Insights({ x, charts, critical, worth }: {
  x: InsightsData; critical: number; worth: number | null; // worth: stock on hand at selling price after discount
  charts: { monthly: ReactNode; byProduct: ReactNode; salesByArea: ReactNode; collectedByArea: ReactNode; debtors: ReactNode; alerts: ReactNode };
}) {
  const { t } = useI18n();
  const shown = SECTIONS.filter((s) => (s === "position" ? x.position : s === "money" ? x.expenses?.length : s === "team" ? x.people.length : true));
  // One section at a time, like tabs. The choice sits in the address, so Back from a customer returns to it.
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab") as SectionId;
  const cur: SectionId = shown.includes(asked) ? asked : "decisions"; // a rep filter can empty the section that was open
  const go = (s: SectionId, chip: HTMLElement) => {
    setParams((p) => { p.set("tab", s); return p; }, { replace: true });
    // Keep the chosen chip fully in view in the sliding row.
    const row = chip.parentElement!, a = chip.getBoundingClientRect(), b = row.getBoundingClientRect();
    row.scrollBy({ left: a.left + a.width / 2 - b.left - b.width / 2 });
    // Move the page only when the section would start out of sight.
    requestAnimationFrame(() => {
      const el = document.getElementById(`s-${s}`), top = el?.getBoundingClientRect().top ?? 0;
      if (top < 100 || top > innerHeight * 0.6) el?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };
  return (
    <>
      <p className="muted small dash-note">{x.trendFrom
        ? <>{t("in_trendNote")} <span className="num">{x.trendFrom} → {x.to}</span> {t("in_against")} <span className="num">{x.prevFrom} → {x.prevTo}</span></>
        : t("in_noTrend")}</p>
      <nav className="dash-nav" aria-label={t("in_jump")}>
        {shown.map((s) => <button key={s} className={`chip ${cur === s ? "cur" : ""}`} aria-pressed={cur === s} onClick={(e) => go(s, e.currentTarget)}>{t(`in_sec_${s}` as Key)}</button>)}
      </nav>

      <Section id="decisions" cur={cur}><Decisions x={x} worth={worth} /></Section>
      {x.position && <Section id="position" cur={cur}><Position x={x} worth={worth} /></Section>}
      <Section id="time" cur={cur}><PulseCard x={x} />{charts.monthly}<MonthTable x={x} /></Section>
      <Section id="products" cur={cur}><ProductTable x={x} /><div className="grid2">{charts.byProduct}<Matrix x={x} /></div></Section>
      <Section id="areas" cur={cur}><AreaTable x={x} /><div className="grid2">{charts.salesByArea}{charts.collectedByArea}</div></Section>
      <Section id="customers" cur={cur}><Customers x={x} /></Section>
      <Section id="debt" cur={cur}><div className="grid2"><DebtBar x={x} />{charts.debtors}</div></Section>
      <Section id="stock" cur={cur}><Stock x={x} critical={critical} />{charts.alerts}</Section>
      {!!x.expenses?.length && (
        <Section id="money" cur={cur}>
          <Card title={t("in_expensesByCat")}>
            <RankBars rows={x.expenses.map((e) => ({ label: e.name, value: e.amount, sub: `${pct(e.amount / (x.totals.expenses || 1))} ${t("in_ofExpenses")}` }))} />
          </Card>
        </Section>
      )}
      {x.people.length > 0 && <Section id="team" cur={cur}><People x={x} /></Section>}
    </>
  );
}
