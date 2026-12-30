import { useEffect, useState } from "react";
import { useOwner, Ago } from "./drafts";
import { waitingHere, sendWaiting, list, type Owner } from "../drafts";
import { useI18n, type Key } from "../i18n";
import { flush, queued } from "../offline";

// Work done without a connection: finished visits and requests wait on the phone,
// and unfinished drafts wait to be copied to the account. Everything goes by itself
// when the connection is back; the button does it now and says how it went.

export type SyncDone = { sent: number };
const lastKey = (o: Owner) => `ci_synced:${o.companyId}:${o.userId}`;

const pending = (o: Owner) => {
  const visits = queued(o.companyId);
  const w = waitingHere(o);
  return { visits: visits.filter((v) => !v.error).length, refused: visits.filter((v) => v.error).length + w.refused, requests: w.requests, drafts: w.drafts };
};
const total = (p: ReturnType<typeof pending>) => p.visits + p.requests + p.drafts;

let running: Promise<void> | null = null;
/** Sends everything waiting on this device. One run at a time. */
export function syncAll(o: Owner): Promise<void> {
  running ??= (async () => {
    const sent = (await flush(o.companyId)) + (await sendWaiting(o));
    await list(o); // copies the drafts to the account
    if (!total(pending(o)) && navigator.onLine) try { localStorage.setItem(lastKey(o), new Date().toISOString()); } catch { /* storage full */ }
    window.dispatchEvent(new CustomEvent<SyncDone>("ci:synced", { detail: { sent } }));
  })().finally(() => { running = null; });
  return running;
}

/** Runs `then` after a sync that sent something. */
export function useSynced(then: () => void) {
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent<SyncDone>).detail.sent) then(); };
    window.addEventListener("ci:synced", on);
    return () => window.removeEventListener("ci:synced", on);
  });
}

/** Whatever page is open: send what is waiting when the connection is back, and try again every half minute. */
export function AutoSync() {
  const owner = useOwner();
  useEffect(() => {
    if (!owner.companyId || !owner.userId) return;
    const go = () => { if (navigator.onLine && total(pending(owner))) void syncAll(owner); };
    go();
    const timer = setInterval(go, 30_000);
    window.addEventListener("online", go);
    return () => { clearInterval(timer); window.removeEventListener("online", go); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner.companyId, owner.userId]);
  return null;
}

/** What is still on this phone, and the button that sends it. `always`: also when nothing is waiting. */
export function SyncBar({ always }: { always?: boolean }) {
  const { t } = useI18n();
  const owner = useOwner();
  const [, again] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    const on = () => again((x) => x + 1);
    const names = ["ci:queue", "ci:synced", "online", "offline"];
    names.forEach((n) => window.addEventListener(n, on));
    return () => names.forEach((n) => window.removeEventListener(n, on));
  }, []);
  const p = pending(owner);
  const left = total(p);
  const online = navigator.onLine;
  if (!always && !left && !p.refused) return null;
  const last = localStorage.getItem(lastKey(owner));
  const parts = ([["syncVisits", p.visits], ["syncRequests", p.requests], ["syncDrafts", p.drafts]] as [Key, number][]).filter(([, k]) => k).map(([k, x]) => `${t(k)}: ${x}`);
  const go = async () => {
    setBusy(true);
    await syncAll(owner).catch(() => {});
    setBusy(false);
    setTried(true);
  };
  return (
    <section className={`sync-bar ${left ? "waiting" : ""}`} role="status">
      <div>
        <b>{left ? t("syncWaiting") : online ? `✓ ${t("syncNothing")}` : t("syncOffline")}</b>
        <div className="muted small">
          {left ? parts.join(" · ") : last ? <>{t("syncLast")} <Ago at={last} /></> : null}
          {left > 0 && !online && <> · {t("syncOffline")}</>}
        </div>
        {p.refused > 0 && <div className="small bad-text">{t("syncRefused")}: {p.refused}</div>}
        {tried && left > 0 && !busy && <div className="small bad-text">{t("syncFailed")}</div>}
      </div>
      <button type="button" className={left ? "primary" : ""} disabled={busy} onClick={go}>{busy ? t("syncing") : t("syncAll")}</button>
    </section>
  );
}
