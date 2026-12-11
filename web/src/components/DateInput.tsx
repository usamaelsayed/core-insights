import { useEffect, useRef, useState } from "react";

type Change = { target: { value: string } };
type Props = { value: string; onChange: (e: Change) => void; min?: string; max?: string; required?: boolean; disabled?: boolean; className?: string };

/** 2026-12-31 → 31/12/2026 */
export const dmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);

/** Typed text → yyyy-mm-dd, "" when empty, null when it is not a real date. Day comes first. */
function parse(s: string): string | null {
  const v = s.trim().replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
  if (!v) return "";
  let y: number, m: number, d: number;
  const iso = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  const dm = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
  else if (dm) [d, m, y] = [+dm[1], +dm[2], dm[3].length === 2 ? 2000 + +dm[3] : +dm[3]];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/**
 * A date box that always reads day/month/year, whatever language the browser is set to
 * (the browser's own date box follows the browser and often shows month/day/year).
 * Type the date, or pick it from the calendar button. Same value (yyyy-mm-dd) and onChange as a date input.
 */
export function DateInput({ value, onChange, min, max, required, disabled, className }: Props) {
  const native = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(dmy(value));
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(dmy(value)); setBad(false); }, [value]);

  const commit = () => {
    const iso = parse(text);
    if (iso === null || (iso && ((min && iso < min) || (max && iso > max))) || (iso === "" && required)) {
      setBad(true);
      return;
    }
    setBad(false);
    if (iso !== value) onChange({ target: { value: iso } });
    else setText(dmy(value));
  };
  const openPicker = () => {
    const el = native.current;
    if (!el) return;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  };

  return (
    <span className={`date-in ${bad ? "bad" : ""} ${className ?? ""}`}>
      <input
        type="text" inputMode="numeric" dir="ltr" placeholder="dd/mm/yyyy" value={text} required={required} disabled={disabled}
        onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === "Enter") commit(); }}
      />
      <button type="button" className="date-btn" onClick={openPicker} disabled={disabled} tabIndex={-1} aria-label="calendar">
        <svg viewBox="0 0 24 24" aria-hidden><path d="M4 5h16v16H4zM4 10h16M9 3v4M15 3v4" /></svg>
      </button>
      <input
        ref={native} type="date" className="date-native" tabIndex={-1} aria-hidden value={value} min={min} max={max} disabled={disabled}
        onChange={(e) => onChange({ target: { value: e.target.value } })}
      />
    </span>
  );
}
