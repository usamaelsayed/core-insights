import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { useI18n, useProblems, type Key } from "../i18n";
import { today } from "../format";
import { useDraft } from "./drafts";
import { DateInput } from "./DateInput";

// One form component for every create/edit screen. Values travel in API units:
// money in piastres, percentages in basis points; the inputs show EGP and %.

export type FieldType = "text" | "money" | "int" | "pct" | "date" | "select" | "checkbox" | "textarea";
export type Field = {
  key: string;
  label: string;
  type?: FieldType;
  options?: { value: string; label: string }[];
  required?: boolean;
  wide?: boolean;
  hint?: string;
  placeholder?: string;
  optional?: boolean; // empty → null instead of 0 for numbers
  dir?: "ltr";
  when?: (typed: Record<string, string | boolean>) => boolean; // shown only when this holds; hidden, it is not sent
};

const toInput = (f: Field, v: unknown): string | boolean => {
  if (f.type === "checkbox") return !!v;
  if (v == null) return "";
  if (f.type === "money") return String((v as number) / 100);
  if (f.type === "pct") return String((v as number) / 100);
  return String(v);
};

const fromInput = (f: Field, v: string | boolean): unknown => {
  if (f.type === "checkbox") return !!v;
  const s = String(v).trim();
  if (f.type === "money" || f.type === "pct" || f.type === "int") {
    if (s === "") return f.optional ? null : undefined;
    const n = Number(s.replace(/,/g, ""));
    if (!Number.isFinite(n)) return NaN;
    return f.type === "int" ? n : Math.round(n * 100);
  }
  if (s === "") return f.type === "text" || f.type === "textarea" ? null : undefined;
  return s;
};

export const useFieldError = () => {
  const { t } = useI18n();
  return (code: string | undefined) => {
    if (!code) return "";
    const key = `err_${code}` as Key;
    const text = t(key);
    return text === key ? code : text;
  };
};

/**
 * initial: the record being edited (only changed fields are sent).
 * defaults: starting values for a new record (always sent, like anything typed).
 * later: with no connection, send the finished form with the next sync; onLater then closes it.
 * draft: keep what is typed as a draft (put the form inside FreshForm). show: the fields that name it in the list.
 */
export function EntityForm({ fields, initial, defaults, submitLabel, onSubmit, onCancel, extra, draft: keep }: {
  fields: Field[];
  initial?: Record<string, unknown>;
  defaults?: Record<string, unknown>;
  submitLabel: string;
  onSubmit: (values: Record<string, unknown>, draft?: string) => Promise<unknown>;
  onCancel?: () => void;
  extra?: ReactNode | ((typed: Record<string, string | boolean>) => ReactNode);
  draft?: { kind: string; refId?: string; show: string[]; onDelete: () => void; later?: (values: Record<string, unknown>) => { path: string; body: unknown }; onLater?: () => void };
}) {
  const { t } = useI18n();
  const errText = useFieldError();
  const [state, setState] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(fields.map((f) => [f.key, toInput(f, initial?.[f.key] ?? defaults?.[f.key] ?? (f.type === "select" && f.required ? f.options?.[0]?.value : undefined))])),
  );
  const start = useRef(state).current;
  // A date that started as today is today on whichever day the draft is finished.
  const isToday = (f: Field, v: unknown) => f.type === "date" && !keep?.refId && start[f.key] === today() && v === today();
  const shown = (f: Field | undefined) => {
    const v = f && state[f.key];
    if (!f || !v) return "";
    return f.type === "select" ? f.options?.find((o) => o.value === v)?.label ?? "" : f.type === "money" ? `${v} ${t("egp")}` : String(v);
  };
  const draft = useDraft<Record<string, string | boolean | null>>({
    kind: keep?.kind, refId: keep?.refId ?? null, ready: true,
    filled: JSON.stringify(state) !== JSON.stringify(start),
    title: (keep?.show ?? []).map((k) => shown(fields.find((f) => f.key === k))).filter(Boolean).join(" · "),
    form: Object.fromEntries(fields.map((f) => [f.key, isToday(f, state[f.key]) ? null : state[f.key] ?? ""])),
    restore: (d) => setState({ ...start, ...Object.fromEntries(fields.filter((f) => f.key in d).map((f) => [f.key, d[f.key] ?? today()])) }),
    onDelete: keep?.onDelete ?? (() => {}),
  });
  const problemText = useProblems();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const values: Record<string, unknown> = {};
    const errs: Record<string, string> = {};
    for (const f of fields.filter((x) => !x.when || x.when(state))) {
      const v = fromInput(f, state[f.key]);
      if (Number.isNaN(v)) errs[f.key] = "invalid_number";
      else if (v === undefined || v === null) {
        if (f.required) errs[f.key] = "required";
        else if (initial && initial[f.key] != null) values[f.key] = null; // cleared on edit
        else if (v === null) values[f.key] = null;
      } else values[f.key] = v;
    }
    // On edit, send only what changed.
    if (initial)
      for (const f of fields) {
        if (!(f.key in values)) continue;
        const iv = initial[f.key];
        const same = f.type === "checkbox" ? !!iv === values[f.key] : JSON.stringify(values[f.key]) === JSON.stringify(iv ?? null);
        if (same) delete values[f.key];
      }
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await onSubmit(values, await draft.claim());
      draft.done();
    } catch (e) {
      const l = e instanceof ApiError ? undefined : keep?.later?.(values);
      if (l && draft.later(l.path, l.body)) keep?.onLater?.();
      else if (e instanceof ApiError && e.body?.fields) setErrors(e.body.fields);
      else if (e instanceof ApiError && e.body?.problems) setErrors({ _: problemText(e.body.problems).join(" · ") });
      else setErrors({ _: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="entity-form" onSubmit={submit}>
      {keep && <div className="wide draft-slot">{draft.bar}</div>}
      {fields.filter((f) => !f.when || f.when(state)).map((f) => (
        <label key={f.key} className={`${f.wide ? "wide" : ""} ${f.type === "checkbox" ? "check" : ""}`}>
          {f.type !== "checkbox" && <span>{f.label}{f.required ? " *" : ""}</span>}
          {f.type === "select" ? (
            <select value={String(state[f.key])} onChange={(e) => setState({ ...state, [f.key]: e.target.value })}>
              {(!f.required || !state[f.key]) && <option value="">{f.required ? t("choose") : "—"}</option>}
              {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : f.type === "checkbox" ? (
            <><input type="checkbox" checked={!!state[f.key]} onChange={(e) => setState({ ...state, [f.key]: e.target.checked })} /> {f.label}</>
          ) : f.type === "textarea" ? (
            <textarea value={String(state[f.key])} onChange={(e) => setState({ ...state, [f.key]: e.target.value })} rows={3} />
          ) : f.type === "date" ? (
            <DateInput value={String(state[f.key])} required={f.required} onChange={(e) => setState({ ...state, [f.key]: e.target.value })} />
          ) : (
            <input
              type="text"
              inputMode={f.type === "money" || f.type === "pct" ? "decimal" : f.type === "int" ? "numeric" : undefined}
              dir={f.dir ?? (f.type && f.type !== "text" ? "ltr" : undefined)}
              placeholder={f.placeholder}
              value={String(state[f.key])}
              onChange={(e) => setState({ ...state, [f.key]: e.target.value })}
            />
          )}
          {f.hint && <small className="muted">{f.hint}</small>}
          {errors[f.key] && <small className="field-error">{errText(errors[f.key])}</small>}
        </label>
      ))}
      {typeof extra === "function" ? extra(state) : extra}
      {errors._ && <div className="form-error wide">{errText(errors._)}</div>}
      <div className="entry-actions wide">
        {onCancel && <button type="button" onClick={onCancel}>{t(draft.has ? "close" : "cancel")}</button>}
        <button className="primary" disabled={busy}>{busy ? t("loading") : submitLabel}</button>
      </div>
    </form>
  );
}

/** Small helper: POST/PATCH and then run a callback. */
export const send = (path: string, method: "POST" | "PATCH", body: Record<string, unknown>, draft?: string) => api(path, { method, body, draft });
