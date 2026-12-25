import { api } from "./api";

// Push on this device. The choice is remembered here, so after signing in again
// the phone is linked to the new sign-in without asking twice.
const FLAG = "ci-push";
export type PushState = "on" | "off" | "blocked" | "needs-install" | "unsupported";

const reg = async () => (("serviceWorker" in navigator) ? (await navigator.serviceWorker.getRegistration()) ?? null : null);
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const supported = () => "PushManager" in window && "Notification" in window && "serviceWorker" in navigator;

export async function currentSub() {
  return supported() ? (await (await reg())?.pushManager.getSubscription()) ?? null : null;
}

export async function pushState(): Promise<PushState> {
  if (!supported()) return isIos ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && localStorage.getItem(FLAG) === "1" && (await currentSub()) ? "on" : "off";
}

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function link(companyId: string, publicKey: string) {
  await reg().then((r) => r ?? navigator.serviceWorker.register("/sw.js"));
  const r = await navigator.serviceWorker.ready;
  const want = bytes(publicKey);
  let sub = await r.pushManager.getSubscription();
  const has = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && !(has && has.length === want.length && has.every((b, i) => b === want[i]))) { await sub.unsubscribe(); sub = null; }
  sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  await api(`/c/${companyId}/push/subscribe`, { body: sub.toJSON() });
}

/** Call straight from the tap: phones only show the permission question then. */
export async function turnOn(companyId: string, publicKey: string): Promise<PushState> {
  if ((await Notification.requestPermission()) !== "granted") return pushState();
  await link(companyId, publicKey);
  localStorage.setItem(FLAG, "1");
  return "on";
}

export async function turnOff(companyId: string) {
  localStorage.removeItem(FLAG);
  const sub = await currentSub();
  if (!sub) return;
  await api(`/c/${companyId}/push/unsubscribe`, { body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}

/** On opening the app: link this device to the current sign-in when push was turned on here before. */
export async function relink(companyId: string) {
  if (!supported() || Notification.permission !== "granted" || localStorage.getItem(FLAG) !== "1") return;
  const { publicKey } = await api<{ publicKey: string | null }>(`/c/${companyId}/push`);
  if (publicKey) await link(companyId, publicKey);
}
