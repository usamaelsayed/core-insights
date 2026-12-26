import { useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Badge, Card, PageHead } from "../components/ui";
import { date as fmtDate, n } from "../format";
import { useI18n, type Key } from "../i18n";
import { useApi } from "../session";
import { ClassTag } from "./Crm";

type Person = { id: string; name: string };
type Week = { id: string; employeeId: string; week: string; status: string };
type Item = { id: string; employeeId: string; date: string; name: string; potential: string | null; area: string | null; visitedOn: string | null; extra: number };
type Data = { month: string; today: string; people: Person[]; items: Item[]; weeks: Week[] };
const label = (s: string | undefined): Key => (!s ? "noPlanYet" : s === "pending" ? "waitingApproval" : (s as Key));

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
/** The Saturday that starts this date's week. */
const weekOf = (d: string) => iso(ms(d) - ((new Date(ms(d)).getUTCDay() + 1) % 7) * DAY);

/** My team's month: how much is planned each day and week, and who planned what on the chosen day. */
export function TeamPlans() {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const [month, setMonth] = useState(() => iso(Date.now()).slice(0, 7));
  const [who, setWho] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const dayRef = useRef<HTMLDivElement>(null);
  const res = useApi<Data>(/^\d{4}-\d{2}$/.test(month) ? `/c/${companyId}/crm/team-plans${qs({ month })}` : null);
  const dayName = (d: string) => new Date(ms(d)).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

  return (
    <>
      <PageHead title={t("teamPlans")}>
        <label>{t("month")} <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setPicked(null); }} /></label>
        <Link className="button" to={`../crm-plan${qs({ mine: "1" })}`}>{t("tp_mine")}</Link>
      </PageHead>
      <Async q={res}>
        {(x) => {
          if (!x.people.length) return <p className="state">{t("tp_noTeam")}</p>;
          const [y, m] = x.month.split("-").map(Number);
          const first = `${x.month}-01`;
          const last = iso(Date.UTC(y, m, 0));
          const inMonth = x.today >= first && x.today <= last;
          const shownItems = x.items.filter((i) => (!who || i.employeeId === who) && i.date >= first && i.date <= last);
          const statusOf = (emp: string, wk: string) => x.weeks.find((w) => w.employeeId === emp && w.week === wk)?.status;
          const planned = (d: string) => shownItems.filter((i) => i.date === d && !i.extra);
          const day = picked ?? (inMonth ? x.today : shownItems[0]?.date ?? first);
          const start = weekOf(first);
          const cells = Array.from({ length: Math.ceil((ms(last) - ms(start) + DAY) / (7 * DAY)) * 7 }, (_, i) => iso(ms(start) + i * DAY));
          const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
          const pick = (d: string) => { setPicked(d); requestAnimationFrame(() => { const top = dayRef.current?.getBoundingClientRect().top ?? 0; if (top < 60 || top > innerHeight * 0.7) dayRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }); };
          const shown = x.people.filter((p) => !who || p.id === who);
          const missed = (i: Item) => !i.extra && !i.visitedOn && i.date < x.today;
          return (
            <>
              <div className="tp-bar">
                <strong>{t("tp_byDay")}</strong>
                <select value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("rep")}>
                  <option value="">{t("tp_everyone")}</option>
                  {x.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <span className="muted small">{t("tp_pickDay")}</span>
              </div>
              <div className="tp-cal">
                {cells.slice(0, 7).map((d) => <div key={d} className="tp-cal-head">{new Date(ms(d)).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", { weekday: "short", timeZone: "UTC" })}</div>)}
                {cells.map((d) => {
                  if (d < first || d > last) return <span key={d} />;
                  const list = planned(d), done = list.filter((i) => i.visitedOn).length;
                  return (
                    <button key={d} type="button" aria-pressed={d === day} aria-label={`${dayName(d)}: ${list.length} ${t("plannedVisits")}`}
                      className={`tp-cell ${list.length ? "" : "none"} ${d === day ? "on" : ""} ${d === x.today ? "now" : ""}`} onClick={() => pick(d)}>
                      <span className="tp-cell-day">{Number(d.slice(8))}</span>
                      <b>{list.length ? n(list.length) : "—"}</b>
                      <span className="tp-cell-done">{done ? `✓ ${n(done)}` : ""}</span>
                    </button>
                  );
                })}
              </div>

              <div ref={dayRef} className="tp-dayref" />
              {[day].map((d) => {
                const here = x.items.filter((i) => i.date === d && (!who || i.employeeId === who));
                return (
                  <section key={d} className={`tp-day ${d === x.today ? "now" : ""}`}>
                    <h3>{dayName(d)}{d === x.today ? ` · ${t("tp_today")}` : ""} <span className="muted small">{here.length ? n(here.length) : t("tp_nothing")}</span></h3>
                    {here.length > 0 && (
                      <div className="tp-cols">
                        {shown.map((p) => {
                          const list = here.filter((i) => i.employeeId === p.id);
                          const st = statusOf(p.id, weekOf(d));
                          return (
                            <div key={p.id} className="tp-col">
                              <div className="tp-col-head">{p.name} <span className="muted small">{n(list.length)}</span>{st && st !== "approved" && list.some((i) => !i.extra) && <> <Badge value={st} label={t(label(st))} /></>}</div>
                              {!list.length && <p className="muted small">{t("tp_nothing")}</p>}
                              {list.map((i) => (
                                <div key={i.id} className={`tp-item ${i.visitedOn ? "done" : missed(i) ? "missed" : ""}`}>
                                  <span>{i.name} <ClassTag p={i.potential} />{i.area && <span className="muted small"> {i.area}</span>}</span>
                                  <span className="small nowrap">
                                    {i.extra ? t("tp_extra") : i.visitedOn ? (i.visitedOn === i.date ? `✓ ${t("tp_done")}` : `✓ ${fmtDate(i.visitedOn)}`) : missed(i) ? t("tp_missed") : ""}
                                  </span>
                                </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}

              <Card title={t("tp_byWeek")}>
                <p className="muted small">{t("tp_byWeekHint")}</p>
                <div className="table-wrap"><table className="tp-weeks">
                  <thead><tr><th>{t("rep")}</th>{weeks.map((wk) => <th key={wk[0]} className="num"><span dir="ltr">{Number(wk[0].slice(8))}–{Number(wk[wk.length - 1].slice(8))}</span></th>)}</tr></thead>
                  <tbody>{shown.map((p) => (
                    <tr key={p.id}><td>{p.name}</td>{weeks.map((wk) => {
                      const c = x.items.filter((i) => i.employeeId === p.id && !i.extra && wk.includes(i.date)).length;
                      const gap = !c && wk[wk.length - 1] >= x.today;
                      const st = statusOf(p.id, wk[0]);
                      return <td key={wk[0]} className={`num ${gap ? "gap" : ""} ${wk.includes(x.today) ? "now" : ""}`}>{gap ? t("tp_noPlan") : !c ? "—" : <Link to={`../crm-plan${qs({ week: wk[0], employeeId: p.id })}`}><b>{n(c)}</b><span className={`tp-st s-${st ?? "draft"}`}>{t(st === "approved" ? "planChipApproved" : st === "pending" ? "planChipPending" : "draft")}</span></Link>}</td>;
                    })}</tr>
                  ))}</tbody>
                </table></div>
              </Card>

              <div className="tp-people">
                {x.people.map((p) => {
                  const mine = x.items.filter((i) => i.employeeId === p.id && i.date >= first && i.date <= last);
                  const wk = inMonth ? weekOf(x.today) : start;
                  const st = statusOf(p.id, wk);
                  const waits = x.weeks.some((w) => w.employeeId === p.id && w.status === "pending");
                  const plan = mine.filter((i) => !i.extra);
                  const late = plan.filter(missed).length;
                  return (
                    <Card key={p.id} title={p.name}>
                      {inMonth && <p>{t("tp_thisWeek")}: <Badge value={st ?? "cancelled"} label={t(label(st))} /></p>}
                      <dl className="tp-nums">
                        <dt>{t("plannedVisits")}</dt><dd>{n(plan.length)}</dd>
                        <dt>{t("tp_done")}</dt><dd>{n(plan.filter((i) => i.visitedOn).length)}</dd>
                        <dt>{t("tp_missed")}</dt><dd className={late ? "bad-text" : ""}>{n(late)}</dd>
                        <dt>{t("tp_extra")}</dt><dd>{n(mine.length - plan.length)}</dd>
                      </dl>
                      <div className="row-actions">
                        <Link className="button small" to={`../crm-plan${qs({ week: wk, employeeId: p.id })}`}>{t("tp_openPlan")}</Link>
                        {waits && <Link className="button small primary" to="../approvals">{t("decideInApprovals")}</Link>}
                      </div>
                    </Card>
                  );
                })}
              </div>
            </>
          );
        }}
      </Async>
    </>
  );
}
