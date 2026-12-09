import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";

// In-app replacement for the browser's alert / confirm / prompt boxes.
// Call from anywhere (no hook needed): `if (!(await ask.confirm(text))) return;`
// <DialogHost/> is mounted once at the root and shows one dialog at a time.

type Req =
  | { kind: "alert"; text: string; resolve: (v: void) => void }
  | { kind: "confirm"; text: string; danger?: boolean; okLabel?: string; resolve: (v: boolean) => void }
  | { kind: "prompt"; text: string; value: string; required?: boolean; multiline?: boolean; okLabel?: string; danger?: boolean; resolve: (v: string | null) => void };

let show: ((r: Req) => void) | null = null;
const queue: Req[] = [];
const push = (r: Req) => (show ? show(r) : queue.push(r));

export const ask = {
  alert: (text: string) => new Promise<void>((resolve) => push({ kind: "alert", text, resolve })),
  confirm: (text: string, o: { danger?: boolean; okLabel?: string } = {}) =>
    new Promise<boolean>((resolve) => push({ kind: "confirm", text, ...o, resolve })),
  /** Resolves to the text typed, or null when cancelled. */
  prompt: (text: string, o: { value?: string; required?: boolean; multiline?: boolean; okLabel?: string; danger?: boolean } = {}) =>
    new Promise<string | null>((resolve) => push({ kind: "prompt", text, value: o.value ?? "", required: o.required, multiline: o.multiline, okLabel: o.okLabel, danger: o.danger, resolve })),
};

export function DialogHost() {
  const { t } = useI18n();
  const [list, setList] = useState<Req[]>([]);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const okBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    show = (r) => setList((l) => [...l, r]);
    if (queue.length) setList(queue.splice(0));
    return () => { show = null; };
  }, []);

  const cur = list[0];
  useEffect(() => {
    if (!cur) return;
    setText(cur.kind === "prompt" ? cur.value : "");
    setTimeout(() => (cur.kind === "prompt" ? input.current?.focus() : okBtn.current?.focus()), 0);
  }, [cur]);

  if (!cur) return null;
  const close = (ok: boolean) => {
    if (cur.kind === "alert") cur.resolve();
    else if (cur.kind === "confirm") cur.resolve(ok);
    else cur.resolve(ok ? text.trim() : null);
    setList((l) => l.slice(1));
  };
  const blocked = cur.kind === "prompt" && cur.required && !text.trim();
  const danger = cur.kind !== "alert" && cur.danger;

  return (
    <div className="dlg-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cur.kind !== "alert" && close(false)}>
      <div className="dlg" role="dialog" aria-modal="true"
        onKeyDown={(e) => {
          if (e.key === "Escape") close(cur.kind === "alert");
          if (e.key === "Enter" && !(cur.kind === "prompt" && cur.multiline) && !blocked) { e.preventDefault(); close(true); }
        }}>
        <p className="dlg-text">{cur.text}</p>
        {cur.kind === "prompt" && (cur.multiline
          ? <textarea ref={input} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          : <input ref={input} value={text} onChange={(e) => setText(e.target.value)} />)}
        <div className="dlg-actions">
          <button ref={okBtn} className={danger ? "danger solid" : "primary"} disabled={blocked} onClick={() => close(true)}>
            {cur.kind !== "alert" && cur.okLabel ? cur.okLabel : cur.kind === "confirm" ? t("yes") : t("ok_btn")}
          </button>
          {cur.kind !== "alert" && <button onClick={() => close(false)}>{t("cancel")}</button>}
        </div>
      </div>
    </div>
  );
}
