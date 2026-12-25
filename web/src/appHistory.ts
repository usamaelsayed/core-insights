// Quitting the Android app. Chrome lets a page close itself only while the tab's
// history holds a single entry, so one move inside the app was enough to make the
// quit button fail. In the installed Android app the pages visited are therefore
// kept here instead of in the browser: every move replaces the one entry, and the
// phone's Back button (CloseWatcher) walks our own list. Browsers without
// CloseWatcher, and the site outside the app, keep the normal history.

// The referrer names the app only on the first page, so remember it for the session.
if (document.referrer.startsWith("android-app://")) sessionStorage.setItem("ci-app", "1");
const installed = sessionStorage.getItem("ci-app") === "1" || matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches;
/** Only Android has an app to quit: an iPhone never lets a page close it, and a computer window has its own X. */
export const canQuit = installed && /Android/.test(navigator.userAgent);

type Entry = { url: string; state: unknown; y: number };
type Watcher = { onclose: (() => void) | null; destroy(): void };
const CW = (window as unknown as { CloseWatcher?: new () => Watcher }).CloseWatcher;
const KEY = "ci-stack";
const MAX = 50;
let stack: Entry[] = [];
let watcher: Watcher | null = null;

let forget = () => {};
const announce = () => window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));

if (canQuit && CW) {
  try { stack = JSON.parse(sessionStorage.getItem(KEY) ?? "[]"); } catch { /* start empty */ }
  const changed = () => {
    sessionStorage.setItem(KEY, JSON.stringify(stack));
    if (!stack.length) { watcher?.destroy(); watcher = null; } // nothing to go back to: Back leaves the app
    else if (!watcher) {
      watcher = new CW();
      watcher.onclose = () => { watcher = null; back(1); };
    }
  };
  const back = (steps: number) => {
    let e: Entry | undefined;
    for (let i = 0; i < steps && stack.length; i++) e = stack.pop();
    changed();
    if (!e) return;
    history.replaceState(e.state, "", e.url);
    announce();
    // Return to where the page was, once its rows are back.
    const { y, url } = e;
    let tries = 0;
    const settle = () => {
      if (location.pathname + location.search !== url || !y) return;
      window.scrollTo(0, y);
      if (Math.abs(window.scrollY - y) > 2 && ++tries < 20) setTimeout(settle, 100);
    };
    setTimeout(settle, 50);
  };
  history.pushState = (state, unused, url) => {
    stack = [...stack, { url: location.pathname + location.search, state: history.state, y: window.scrollY }].slice(-MAX);
    history.replaceState(state, unused, url);
    changed();
  };
  forget = () => { stack = []; changed(); };
  history.back = () => back(1);
  history.go = (n) => { if (n && n < 0) back(-n); else if (!n) location.reload(); };
  changed();
}

/** A tapped notification opens its page inside the running app, without a full page load. */
navigator.serviceWorker?.addEventListener("message", (e) => {
  const open = (e.data as { open?: string } | null)?.open;
  if (typeof open !== "string" || !open.startsWith("/") || open.startsWith("//")) return;
  e.ports[0]?.postMessage("ok");
  if (open === location.pathname + location.search) return;
  history.pushState(null, "", open);
  announce();
});

/** Closes the app. Resolves only when the phone refused. */
export async function quitApp() {
  window.close();
  await new Promise((r) => setTimeout(r, 700));
  // Either way, make the next Back press leave the app.
  forget();
  if (history.length > 1 && !CW) history.go(-(history.length - 1));
}
