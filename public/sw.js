// Sakshi service worker: keeps the app shell usable offline so a thought can always be recorded.
// Pages: network first, last good copy cached, /capture as the offline fallback.
// Static build assets: cache first (their URLs are content-hashed).
// API, Supabase and non-GET requests: untouched.
// components/app-boot.tsx also stores /capture and its assets on every online open (sign-in and
// in-app navigation never reach this handler). Upgrade path: Serwist precaching.
const PAGES = "sakshi-pages-v1";
const ASSETS = "sakshi-assets-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(ASSETS).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !res.redirected) caches.open(PAGES).then((c) => c.put(url.pathname, res.clone()));
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(PAGES);
          return (await cache.match(url.pathname)) ?? (await cache.match("/capture")) ?? Response.error();
        }),
    );
  }
});

// Reminders (web push from the tick, lib/push.ts): show the nudge; a tap focuses the open app and goes to its screen,
// or opens the app there. The payload is {title, body, url, tag}; a newer one with the same tag replaces the old.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || "Saxi", {
    requireInteraction: Boolean(data.stay),                   // the order's morning line: on a computer until it's closed
    body: data.body || "",
    tag: data.tag || "saxi",
    renotify: true,                                           // heard again when it replaces an unread one; needs a tag
    icon: "/icons/icon-192.png",
    badge: "/icons/badge-96.png",
    data: { url: data.url || "/today" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/today", self.location.origin).href;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const app = open.find((c) => new URL(c.url).origin === self.location.origin);
    if (app) {
      await app.focus();
      return app.navigate(url).catch(() => self.clients.openWindow(url));
    }
    return self.clients.openWindow(url);
  })());
});
