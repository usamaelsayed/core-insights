import { api, ApiError } from "./api";

// Unfinished forms. Every change is kept on this device at once, and sent to the
// person's account a moment later, so a form can be finished on another device.
// A copy stays here after the account has it, so it can be continued without a connection.

export type DraftInfo = { id: string; kind: string; refId: string | null; title: string; updatedAt: string; waiting?: boolean; refused?: boolean };
/** A finished form that could not be sent for lack of a connection. */
type Send = { path: string; body: unknown };
export type DraftData = { base: string; form: any };
type Local = DraftInfo & { data: DraftData; known: boolean; synced?: boolean; send?: Send }; // known: the account has had it. synced: it has this very version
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
  if (!d || d.synced || goneIds(o).includes(id)) return "saved";
  try {
    await api(`/c/${o.companyId}/drafts/${id}`, { method: "PUT", body: { create: !d.known, kind: d.kind, refId: d.refId, title: d.title, data: d.data } });
    const now = local(o, id);
    if (now && now.updatedAt !== d.updatedAt) {
      const row = { ...now, known: true };
      memory.set(id, row);
      put(prefix(o) + id, row);
    } else {
      memory.delete(id);
      if (!put(prefix(o) + id, { ...d, known: true, synced: true })) localStorage.removeItem(prefix(o) + id);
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
    return here && !here.synced && here.updatedAt > there.updatedAt ? { data: here.data, known: true } : { data: there.data, known: true };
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
  await Promise.all([...retry, ...locals(o).filter((d) => !d.synced).map((d) => push(o, d.id)), ...[...chains.values()].map((p) => p.catch(() => {}))]);
  const there = await api<DraftInfo[]>(`/c/${o.companyId}/drafts`).catch(() => null);
  const gone = goneIds(o);
  const all = new Map<string, DraftInfo>((there ?? []).map((d) => [d.id, d]));
  for (const d of locals(o)) {
    if (!there || !d.synced) all.set(d.id, d);
    else if (all.has(d.id)) all.set(d.id, { ...all.get(d.id)!, waiting: !!d.send, refused: d.refused });
    else localStorage.removeItem(prefix(o) + d.id); // finished on another device
  }
  return [...all.values()].map((d) => ({ ...d, waiting: d.waiting || !!(d as Local).send })).filter((d) => !gone.includes(d.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The form is finished but there is no connection: it goes with the next sync. Changing it again makes it a draft again. */
export function sendLater(o: Owner, id: string, send: Send) {
  const d = local(o, id);
  if (!d) return false;
  const row: Local = { ...d, send, refused: false };
  if (memory.has(id)) memory.set(id, row);
  const kept = put(prefix(o) + id, row);
  window.dispatchEvent(new Event("ci:queue"));
  return kept;
}

/** What this device still holds: finished requests, and drafts the account does not have. */
export function waitingHere(o: Owner) {
  const gone = goneIds(o);
  const ds = locals(o).filter((d) => !gone.includes(d.id));
  return { requests: ds.filter((d) => d.send).length, drafts: ds.filter((d) => !d.send && !d.synced).length, refused: ds.filter((d) => d.refused).length };
}

/** Sends the finished requests. The draft goes first, so the server can refuse a second copy. Returns how many went. */
export async function sendWaiting(o: Owner): Promise<number> {
  let sent = 0;
  for (const d of locals(o).filter((x) => x.send && !goneIds(o).includes(x.id))) {
    const r = await push(o, d.id);
    if (r === "offline") break;
    if (r === "full") continue;
    if (r !== "gone") {
      try {
        await api(d.send!.path, { method: "POST", body: d.send!.body, draft: d.id });
      } catch (e) {
        if (!(e instanceof ApiError) || e.status >= 500 || e.status === 401) break;
        if (e.body?.problems?.[0]?.code !== "draft_done") {
          // Refused (a rule, or something changed): back to a draft, to be corrected.
          const now = local(o, d.id);
          if (now) put(prefix(o) + d.id, { ...now, send: undefined, refused: true });
          continue;
        }
      }
    }
    void drop(o, d.id);
    sent++;
  }
  return sent;
}

/** Signing out: what the account already has does not stay on the device. */
export function forgetSaved() {
  for (const k of Object.keys(localStorage)) if (k.startsWith("ci_draft:") && (({ synced, send }) => synced && !send)(parse<Local>(localStorage.getItem(k)) ?? ({} as Local))) localStorage.removeItem(k);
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
  visit: (ref) => `crm-today?visit=${ref}&`,
  customer: (ref) => (ref ? `customers/${ref}/edit?` : "customers/new?"),
  doctor: (ref) => (ref ? `doctors?id=${ref}&edit=1&` : "doctors?form=new&"),
  activity: (ref) => (ref ? `crm-activities/${ref}?form=edit&` : "crm-activities?form=new&"),
  leave: () => "my-requests?form=leave&",
  allowance: () => "my-requests?form=allowance&",
  advance: () => "my-requests?form=advance&",
  cash: (ref) => `cash-book?form=${ref ?? "new"}&`,
  cash_move: (ref) => `cash-book?form=move${ref ? `:${ref}` : ""}&`,
  supplier: (ref) => `suppliers?form=${ref ?? "supplier"}&`,
  supplier_bill: () => "suppliers?form=bill&",
  supplier_payment: () => "suppliers?form=payment&",
  target: (ref) => `targets/${ref!.replace(":", "/")}?`,
  product: (ref) => `products?form=${ref ?? "new"}&`,
  employee: (ref) => `employees?form=${ref ?? "new"}&`,
};
export const draftLink = (companyId: string, d: DraftInfo) => `/c/${companyId}/${PAGES[d.kind]?.(d.refId) ?? "home?"}draft=${d.id}`;
