import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { draftLink, drop, keepLocal, list, open, push, sendLater, type DraftInfo, type Owner, type PushResult } from "../drafts";
import { useI18n, type Key } from "../i18n";
import { useSession } from "../session";
import { today } from "../format";
import { ask } from "./dialog";
import { Card } from "./ui";

export const useOwner = (): Owner => {
  const { companyId } = useParams();
  const { me } = useSession();
  return { companyId: companyId!, userId: me?.user.id ?? "" };
};

/** Drafts started by the form on screen: getting its own id in the address must not restart it. */
const born = new Set<string>();

/** Starts the form over when the address points at another draft, or at an empty form. */
export function FreshForm({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const id = useSearchParams()[0].get("draft");
  const last = useRef(id);
  const turn = useRef(0);
  if (id !== last.current) {
    if (!(last.current === null && id && born.has(id))) turn.current++;
    if (id) born.delete(id);
    last.current = id;
  }
  return <Fragment key={`${pathname}:${turn.current}`}>{children}</Fragment>;
}

/** The form open on a list page is kept in the address, so Back closes it and a draft leads to it: ?form=new, or ?form=<id>. */
export function useFormParam() {
  const [params, setParams] = useSearchParams();
  const go = (form: string | null, replace = !form) => {
    const p = new URLSearchParams(params);
    p.delete("draft");
    p.delete("form");
    if (form) p.set("form", form);
    setParams(p, { replace });
  };
  return [params.get("form"), go] as const;
}

/** "صنفين", "3 أصناف"… for a draft's title. */
export const itemsText = (lang: string, k: number) =>
  lang !== "ar" ? `${k} item${k === 1 ? "" : "s"}` : k === 1 ? "صنف واحد" : k === 2 ? "صنفين" : k <= 10 ? `${k} أصناف` : `${k} صنف`;

/** A date left on "today" stays today, whichever day the draft is finished. */
export const draftDate = (d: string) => (d === today() ? null : d);

/**
 * Saves a form while it is typed and brings it back. Without a kind it does nothing.
 * ready: what the form starts from has loaded. filled: something worth keeping was entered.
 * form: plain values (no React keys); restore puts them back into the form.
 */
export function useDraft<T>({ kind, refId = null, ready, filled, title, form, restore, onDelete }: {
  kind: string | undefined; refId?: string | null; ready: boolean; filled: boolean; title: string;
  form: T; restore: (form: T) => void | Promise<void>; onDelete: () => void;
}) {
  const { t } = useI18n();
  const owner = useOwner();
  const [params, setParams] = useSearchParams();
  const json = JSON.stringify(form);
  const id = useRef<string | null>(kind ? params.get("draft") : null);
  const known = useRef(false);
  const base = useRef("");
  const last = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [phase, setPhase] = useState<"start" | "opening" | "opened" | "on" | "off">("start");
  const [state, setState] = useState<PushResult | "saving" | null>(null);
  const [note, setNote] = useState<"draftGone" | "draftOpenFailed" | "draftSourceChanged" | null>(null);
  const [other, setOther] = useState<DraftInfo | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const send = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!id.current) return null;
    const r = await push(owner, id.current);
    if (r === "saved") known.current = true;
    if (alive.current) {
      setState(r);
      if (r === "gone") { setPhase("off"); setNote("draftGone"); }
    }
    return r;
  };

  // The form is ready: open the draft in the address, if there is one.
  useEffect(() => {
    if (!kind || !ready || phase !== "start") return;
    base.current = last.current = json;
    if (!id.current) {
      setPhase("on");
      if (refId) list(owner).then((ds) => alive.current && setOther(ds.find((d) => d.kind === kind && d.refId === refId && d.id !== id.current) ?? null));
      return;
    }
    setPhase("opening");
    (async () => {
      try {
        const d = await open(owner, id.current!);
        if (!alive.current) return;
        if (!d) { setNote("draftGone"); id.current = null; setPhase("off"); return; }
        known.current = d.known;
        if (refId && d.data.base !== base.current) setNote("draftSourceChanged");
        base.current = d.data.base;
        await restore(d.data.form as T);
        if (alive.current) setPhase("opened");
      } catch {
        if (alive.current) { setNote("draftOpenFailed"); setPhase("off"); }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, phase]);

  // The draft is on screen: from here, only a change is saved.
  useEffect(() => {
    if (phase !== "opened") return;
    last.current = json;
    setState("saved");
    setPhase("on");
  }, [phase, json]);

  useEffect(() => {
    if (!kind || phase !== "on" || json === last.current || (!id.current && !filled)) return;
    last.current = json;
    if (!id.current) {
      id.current = crypto.randomUUID();
      born.add(id.current);
      const p = new URLSearchParams(params);
      p.set("draft", id.current);
      setParams(p, { replace: true });
    }
    keepLocal(owner, { id: id.current, kind, refId, title, known: known.current, data: { base: base.current, form } });
    setState("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(send, 1000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json, phase, filled]);

  // Leaving the page or the app sends what is waiting now; the connection coming back does too.
  useEffect(() => {
    const now = () => { if (timer.current) void send(); };
    const hidden = () => { if (document.visibilityState === "hidden") now(); };
    const online = () => { if (id.current) void send(); };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("online", online);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("online", online); now(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Before posting: the draft's id once the account has it, so the same draft cannot be posted twice. */
  const claim = async () => {
    if (!id.current || phase !== "on") return undefined;
    await send();
    return known.current ? id.current ?? undefined : undefined;
  };
  /** Posted: the draft is finished. */
  const done = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (id.current) void drop(owner, id.current);
    id.current = null;
    setPhase("off");
  };
  /** Finished without a connection: kept to be sent with the next sync. false = it could not be kept. */
  const later = (path: string, body: unknown) => {
    if (!id.current || !sendLater(owner, id.current, { path, body })) return false;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    id.current = null;
    setPhase("off");
    return true;
  };
  const remove = async () => {
    if (!(await ask.confirm(t("draftDeleteConfirm"), { danger: true, okLabel: t("draftDelete") }))) return;
    done();
    onDelete();
  };

  const opening = phase === "opening" || (phase === "start" && !!id.current);
  const bar = (
    <>
      {note && <p className="notice" role="status">{t(note)}</p>}
      {other && !state && (
        <p className="notice">{t(kind === "visit" ? "draftOtherVisit" : "draftOther")} <Ago at={other.updatedAt} />. <Link to={draftLink(owner.companyId, other)} replace>{t("draftContinue")}</Link></p>
      )}
      {(state || opening) && phase !== "off" && (
        <div className="draft-bar" role="status">
          <span className={state === "offline" || state === "full" ? "warn-text" : "muted"}>
            {opening ? t("loading") : t(state === "offline" ? "draftOffline" : state === "full" ? "draftFull" : state === "saving" ? "draftSaving" : "draftSaved")}
          </span>
          {!opening && <button type="button" className="link" onClick={remove}>{t("draftDelete")}</button>}
        </div>
      )}
    </>
  );
  return { bar, claim, done, later, has: !!state && phase === "on" };
}

export function Ago({ at }: { at: string }) {
  const { lang, t } = useI18n();
  const min = Math.floor((Date.now() - Date.parse(at)) / 60_000);
  if (min < 1) return <>{t("draftNow")}</>;
  const f = new Intl.RelativeTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en", { numeric: "always" });
  return <>{min < 60 ? f.format(-min, "minute") : min < 1440 ? f.format(-Math.floor(min / 60), "hour") : f.format(-Math.floor(min / 1440), "day")}</>;
}

/** My unfinished work, to continue or delete. Shows nothing when there is none. `kinds`: only these. */
export function Drafts({ kinds }: { kinds?: string[] }) {
  const { t } = useI18n();
  const owner = useOwner();
  const here = useSearchParams()[0].get("draft");
  const [rows, setRows] = useState<DraftInfo[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => list(owner).then((r) => live && setRows(r));
    void load();
    window.addEventListener("online", load);
    window.addEventListener("ci:synced", load);
    return () => { live = false; window.removeEventListener("online", load); window.removeEventListener("ci:synced", load); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner.companyId, owner.userId, here]);
  const mine = rows.filter((d) => (!kinds || kinds.includes(d.kind)) && d.id !== here);
  if (!mine.length) return null;
  const remove = async (d: DraftInfo) => {
    if (!(await ask.confirm(t("draftDeleteConfirm"), { danger: true, okLabel: t("draftDelete") }))) return;
    setRows((rs) => rs.filter((x) => x.id !== d.id));
    void drop(owner, d.id);
  };
  return (
    <Card title={t("drafts")}>
      <ul className="draft-list">
        {mine.map((d) => (
          <li key={d.id}>
            <Link to={draftLink(owner.companyId, d)}>
              <b>{t(`draft_${d.kind}${d.refId ? "_edit" : ""}` as Key)}</b>{d.title && <> · <bdi>{d.title}</bdi></>}
              <span className="muted small">{d.waiting ? `⏳ ${t("draftWaiting")}` : <Ago at={d.updatedAt} />}</span>
              {d.refused && <span className="bad-text small">{t("draftRefused")}</span>}
            </Link>
            <Link className="button small" to={draftLink(owner.companyId, d)}>{t("draftContinue")}</Link>
            <button type="button" className="small danger" onClick={() => remove(d)}>{t("draftClear")}</button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
