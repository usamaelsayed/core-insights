import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { qs } from "../api";
import { Async, Badge, Card, PageHead } from "../components/ui";
import { date as fmtDate, n } from "../format";
import { useI18n, type Key } from "../i18n";
import { useApi } from "../session";
import { ClassTag } from "./Crm";

type Person = { id: string; name: string; planId: string | null; planStatus: string | null };
type Item = { id: string; employeeId: string; date: string; name: string; potential: string | null; area: string | null; visitedOn: string | null; extra: number };
type Data = { month: string; today: string; people: Person[]; items: Item[] };

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
/** The Saturday that starts this date's week. */
const weekOf = (d: string) => iso(ms(d) - ((new Date(ms(d)).getUTCDay() + 1) % 7) * DAY);

/** What each person on my team planned, day by day, against what was done. */
export function TeamPlans() {
  const { t, lang } = useI18n();
  const { companyId } = useParams();
  const [month, setMonth] = useState(() => iso(Date.now()).slice(0, 7));
  const [who, setWho] = useState("");
  const [week, setWeek] = useState<string | null>(null);
  const res = useApi<Data>(/^\d{4}-\d{2}$/.test(month) ? `/c/${companyId}/crm/team-plans${qs({ month })}` : null);
  const dayName = (d: string) => new Date(ms(d)).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

  return (
    <>
      <PageHead title={t("teamPlans")}>
        <label>{t("month")} <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setWeek(null); }} /></label>
      </PageHead>
      <Async q={res}>
        {(x) => {
          if (!x.people.length) return <p className="state">{t("tp_noTeam")}</p>;
          const [y, m] = x.month.split("-").map(Number);
          const first = `${x.month}-01`;
          const last = iso(Date.UTC(y, m, 0));
          const start = week ?? weekOf(x.today >= first && x.today <= last ? x.today : first);
          const days = Array.from({ length: 7 }, (_, i) => iso(ms(start) + i * DAY)).filter((d) => d >= first && d <= last);
          const shown = x.people.filter((p) => !who || p.id === who);
          const missed = (i: Item) => !i.extra && !i.visitedOn && i.date < x.today;
          return (
            <>
              <div className="tp-people">
                {x.people.map((p) => {
                  const mine = x.items.filter((i) => i.employeeId === p.id);
                  const plan = mine.filter((i) => !i.extra);
                  const late = plan.filter(missed).length;
                  return (
                    <Card key={p.id} title={p.name}>
                      <p><Badge value={p.planStatus ?? "cancelled"} label={t(!p.planStatus ? "noPlanYet" : p.planStatus === "pending" ? "waitingApproval" : (p.planStatus as Key))} /></p>
                      <dl className="tp-nums">
                        <dt>{t("plannedVisits")}</dt><dd>{n(plan.length)}</dd>
                        <dt>{t("tp_done")}</dt><dd>{n(plan.filter((i) => i.visitedOn).length)}</dd>
                        <dt>{t("tp_missed")}</dt><dd className={late ? "bad-text" : ""}>{n(late)}</dd>
                        <dt>{t("tp_extra")}</dt><dd>{n(mine.length - plan.length)}</dd>
                      </dl>
                      {p.planStatus === "draft" && plan.length > 0 && <p className="muted small">{t("tp_notSent")}</p>}
                      <div className="row-actions">
                        {p.planId && <Link className="button small" to={`../crm-plan${qs({ month: x.month, employeeId: p.id })}`}>{t("tp_openPlan")}</Link>}
                        {p.planStatus === "pending" && <Link className="button small primary" to="../approvals">{t("decideInApprovals")}</Link>}
                      </div>
                    </Card>
                  );
                })}
              </div>

              <div className="tp-bar">
                <button disabled={start <= first} onClick={() => setWeek(iso(ms(start) - 7 * DAY))}>{t("tp_prevWeek")}</button>
                <strong>{fmtDate(days[0])} – {fmtDate(days[days.length - 1])}</strong>
                <button disabled={days[days.length - 1] >= last} onClick={() => setWeek(iso(ms(start) + 7 * DAY))}>{t("tp_nextWeek")}</button>
                <select value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("rep")}>
                  <option value="">{t("tp_everyone")}</option>
                  {x.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>

              {days.map((d) => {
                const here = x.items.filter((i) => i.date === d && (!who || i.employeeId === who));
                return (
                  <section key={d} className={`tp-day ${d === x.today ? "now" : ""}`}>
                    <h3>{dayName(d)}{d === x.today ? ` · ${t("tp_today")}` : ""} <span className="muted small">{here.length ? n(here.length) : t("tp_nothing")}</span></h3>
                    {here.length > 0 && (
                      <div className="tp-cols">
                        {shown.map((p) => {
                          const list = here.filter((i) => i.employeeId === p.id);
                          return (
                            <div key={p.id} className="tp-col">
                              <div className="tp-col-head">{p.name} <span className="muted small">{n(list.length)}</span></div>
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
            </>
          );
        }}
      </Async>
    </>
  );
}
