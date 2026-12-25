import { useState } from "react";
import { today, yearStart } from "../format";
import { useI18n } from "../i18n";
import { isPhone } from "./ui";

const back = (d: string, n: number) => new Date(Date.parse(d) - n * 86_400_000).toISOString().slice(0, 10);

/**
 * The dates a long list covers. A phone opens on this month, a computer on the whole year.
 * While the dates are still the ones the page opened with, a search looks at every date,
 * so an old invoice is found without changing them first.
 */
export function usePeriod() {
  const [range, setRange] = useState(() => ({ from: isPhone() ? today().slice(0, 8) + "01" : yearStart(), to: today() }));
  const [chosen, setChosen] = useState(false);
  const set = (from: string, to: string) => { setRange({ from, to }); setChosen(true); };
  const everything = (q: string) => !!q && !chosen;
  return { range, set, everything, params: (q: string) => (everything(q) ? { from: "2000-01-01", to: "2999-12-31", q } : { ...range, q }) };
}

/** One tap for the usual periods. */
export function PeriodChips({ range, set }: { range: { from: string; to: string }; set: (from: string, to: string) => void }) {
  const { t } = useI18n();
  const day = today(), month = day.slice(0, 8) + "01", last = back(month, 1);
  const list = [["in_p_month", month, day], ["in_p_last", last.slice(0, 8) + "01", last], ["in_p_year", yearStart(), day]] as const;
  return (
    <div className="chips periods">
      {list.map(([k, from, to]) => (
        <button key={k} type="button" className={`chip ${range.from === from && range.to === to ? "on" : ""}`} onClick={() => set(from, to)}>{t(k)}</button>
      ))}
    </div>
  );
}
