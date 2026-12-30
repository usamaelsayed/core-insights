import { api, ApiError } from "./api";

// Unfinished forms. Every change is kept on this device at once, and sent to the
// person's account a moment later, so a form can be finished on another device.
// The copy here goes once the account has it.

export type DraftInfo = { id: string; kind: string; refId: string | null; title: string; updatedAt: string };
export type DraftData = { base: string; form: any };
type Local = DraftInfo & { data: DraftData; known: boolean }; // known: the account has it already
export type PushResult = "saved" | "offline" | "gone" | "full";

/** One person in one company. */
export type Owner = { companyId: string; userId: string };
const prefix = (o: Owner) => `ci_draft:${o.companyId}:${o.userId}:`;
const goneKey = (o: Owner) => `ci_draft_gone:${o.companyId}:${o.userId}`;

const parse = <T,>(s: string | null): T | null => {
  try { return s ? (JSON.parse(s) as T) : null; } catch { return null; }
};
const put = (key: string, v: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; } // storage full
};
/** Posted or deleted here, but the account may not know yet. */
const goneIds = (o: Owner) => parse<string[]>(localStorage.getItem(goneKey(o))) ?? [];
const local = (o: Owner, id: string) => memory.get(id) ?? parse<Local>(localStorage.getItem(prefix(o) + id));
const locals = (o: Owner) => Object.keys(localStorage).filter((k) => k.startsWith(prefix(o))).map((k) => parse<Local>(localStorage.getItem(k))).filter((x): x is Local => !!x);
/** What still has to be sent, also when the device has no room to keep it. */
const memory = new Map<string, Local>();

/** One request at a time for each draft, in order. */
const chains = new Map<string, Promise<unknown>>();
function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
  const run = (chains.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
  chains.set(id, run);
  const clear = () => { if (chains.get(id) === run) chains.delete(id); };
  run.then(clear, clear);
  return run;
}

export function keepLocal(o: Owner, d: Omit<Local, "updatedAt">) {
  const row = { ...d, updatedAt: new Date().toISOString() };
  memory.set(d.id, row);
  put(prefix(o) + d.id, row);
}

/** Sends the newest copy to the account. */
export const push = (o: Owner, id: string): Promise<PushResult> => inTurn(id, async () => {
  const d = local(o, id);
  if (!d || goneIds(o).includes(id)) return "saved";
  try {
    await api(`/c/${o.companyId}/drafts/${id}`, { method: "PUT", body: { create: !d.known, kind: d.kind, refId: d.refId, title: d.title, data: d.data } });
    const now = local(o, id);
    if (now && now.updatedAt !== d.updatedAt) {
      const row = { ...now, known: true };
      memory.set(id, row);
      put(prefix(o) + id, row);
    } else {
      memory.delete(id);
      localStorage.removeItem(prefix(o) + id);
    }
    return "saved";
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      memory.delete(id);
      localStorage.removeItem(prefix(o) + id);
      return "gone";
    }
    return e instanceof ApiError && e.body?.error === "too_many" ? "full" : "offline";
  }
});

/** The draft was posted or deleted. */
export function drop(o: Owner, id: string) {
  put(goneKey(o), [...goneIds(o).filter((x) => x !== id), id]);
  memory.delete(id);
  localStorage.removeItem(prefix(o) + id);
  return inTurn(id, async () => {
    await api(`/c/${o.companyId}/drafts/${id}`, { method: "DELETE" });
    put(goneKey(o), goneIds(o).filter((x) => x !== id));
  }).catch(() => {});
}

/** A draft to continue: the newer of this device's copy and the account's. null = posted or deleted already. */
export async function open(o: Owner, id: string): Promise<{ data: DraftData; known: boolean } | null> {
  await chains.get(id)?.catch(() => {});
  if (goneIds(o).includes(id)) return null;
  const here = local(o, id);
  try {
    const there = await api<DraftInfo & { data: DraftData }>(`/c/${o.companyId}/drafts/${id}`);
    return here && here.updatedAt > there.updatedAt ? { data: here.data, known: true } : { data: there.data, known: true };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      if (here && !here.known) return { data: here.data, known: false };
      memory.delete(id);
      localStorage.removeItem(prefix(o) + id);
      return null;
    }
    if (here) return { data: here.data, known: here.known };
    throw e;
  }
}

/** My drafts, newest first, after sending whatever this device still holds. */
export async function list(o: Owner): Promise<DraftInfo[]> {
  const retry = goneIds(o).map((id) => drop(o, id));
  await Promise.all([...retry, ...locals(o).map((d) => push(o, d.id)), ...[...chains.values()].map((p) => p.catch(() => {}))]);
  const there = await api<DraftInfo[]>(`/c/${o.companyId}/drafts`).catch(() => [] as DraftInfo[]);
  const gone = goneIds(o);
  const all = new Map(there.map((d) => [d.id, d]));
  for (const d of locals(o)) all.set(d.id, d);
  return [...all.values()].filter((d) => !gone.includes(d.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const PAGES: Record<string, (ref: string | null) => string> = {
  invoice: (ref) => (ref ? `invoices/${ref}/edit?` : "invoices/new?"),
  sample: () => "sample-invoices/new?",
  receipt: (ref) => (ref ? `receipts/${ref}/edit?` : "receipts/new?"),
  stock_in: (ref) => (ref ? `stock-in?fix=${ref}&` : "stock-in?"),
  return: () => "returns/new?",
  transfer: () => "stock-transfers?",
  adjustment: () => "adjustments?",
  delivery_note: () => "delivery-notes/new?",
};
export const draftLink = (companyId: string, d: DraftInfo) => `/c/${companyId}/${PAGES[d.kind]?.(d.refId) ?? "home?"}draft=${d.id}`;
