// Service worker for the installable app. The app shell (page + built files)
// is cached so the app opens with weak or no signal. API calls are never
// cached here: the visit queue in the page handles saving visits offline.
const CACHE = "ci-shell-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/", "/icon-192.png"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // Pages: network first (always the newest app), the cached shell when offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("/", copy));
          return res;
        })
        .catch(() => caches.match("/")),
    );
    return;
  }

  // Built files have content hashes in their names: cache first, then keep.
  if (url.pathname.startsWith("/assets/") || url.pathname.endsWith(".png")) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

// Push: show the notice, and open its page when tapped.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { /* shown with the defaults below */ }
  e.waitUntil(
    Promise.all([
      self.registration.showNotification(m.title || "إشعار جديد", {
        body: m.body || "", icon: "/icon-192.png", tag: m.id, dir: "rtl", lang: "ar", data: { link: m.link || "/" },
      }),
      self.clients.matchAll({ type: "window" }).then((all) => all.forEach((w) => w.postMessage("ci:notice"))),
    ]),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.link || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (all) => {
      const w = all[0];
      if (!w) return self.clients.openWindow(url.href);
      await w.focus().catch(() => {});
      // The running app opens the page itself; a page that does not answer is loaded instead.
      const ch = new MessageChannel();
      const answered = new Promise((r) => { ch.port1.onmessage = () => r(true); setTimeout(() => r(false), 800); });
      w.postMessage({ open: url.pathname + url.search }, [ch.port2]);
      if (await answered) return;
      return w.navigate(url.href).catch(() => self.clients.openWindow(url.href));
    }),
  );
});
