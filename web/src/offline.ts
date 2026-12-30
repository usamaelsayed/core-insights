import { api, ApiError } from "./api";

// Visits saved on the phone while there is no signal, sent as soon as the
// connection is back. Each keeps the day it was logged, so the server records
// it on the right date (within the late-logging window).

export type QueuedVisit = { id: string; companyId: string; name: string; body: Record<string, unknown>; savedAt: string; error?: string };
const KEY = "ci_visit_queue";

const read = (): QueuedVisit[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
};
const write = (q: QueuedVisit[]) => {
  localStorage.setItem(KEY, JSON.stringify(q));
  window.dispatchEvent(new Event("ci:queue"));
};

export const queued = (companyId: string) => read().filter((v) => v.companyId === companyId);

export function enqueue(companyId: string, name: string, body: Record<string, unknown>) {
  write([...read(), { id: crypto.randomUUID(), companyId, name, body, savedAt: new Date().toISOString() }]);
}

export const dropQueued = (id: string) => write(read().filter((v) => v.id !== id));

/** True when the request never reached the server (no signal), as opposed to the server saying no. */
export const isNetworkError = (e: unknown) => !(e instanceof ApiError);

let flushing = false;
/** Sends what is waiting. Returns how many were sent. Stops at the first network failure. */
export async function flush(companyId: string): Promise<number> {
  if (flushing || !navigator.onLine) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const v of queued(companyId).filter((x) => !x.error)) {
      try {
        await api(`/c/${companyId}/crm/visits`, { body: v.body });
        dropQueued(v.id);
        sent++;
      } catch (e) {
        if (isNetworkError(e)) break;
        // Already there (sent before the answer got lost) counts as sent.
        const code = e instanceof ApiError ? (Object.values(e.body?.fields ?? {})[0] as string | undefined) ?? e.body?.error : "error";
        if (code === "already_visited") {
          dropQueued(v.id);
          sent++;
        } else write(read().map((x) => (x.id === v.id ? { ...x, error: String(code) } : x)));
      }
    }
  } finally {
    flushing = false;
  }
  return sent;
}

/** Signing out, or someone else signing in: the last person's copies go. */
export const cacheClear = () => {
  for (const k of Object.keys(localStorage)) if (k.startsWith("ci_cache:")) localStorage.removeItem(k);
};

/** Last good copy of a GET answer, for opening a screen without signal. */
export const cacheGet = <T,>(key: string): T | undefined => {
  try {
    const s = localStorage.getItem(`ci_cache:${key}`);
    return s ? (JSON.parse(s) as T) : undefined;
  } catch {
    return undefined;
  }
};
export const cachePut = (key: string, data: unknown) => {
  try {
    localStorage.setItem(`ci_cache:${key}`, JSON.stringify(data));
  } catch {
    /* storage full: skip */
  }
};
