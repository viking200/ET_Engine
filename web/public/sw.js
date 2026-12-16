// Caches the static UI shell only. API calls (cross-origin, or /api) are never intercepted: NetworkOnly.
const CACHE = "cardledger-shell-v1";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    // the hashed bundle and stylesheet named by the page, so the first visit is enough to open it offline
    const html = await (await cache.match("/")).text();
    await cache.addAll([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("cardledger-") && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  const hashed = url.pathname.startsWith("/assets/"); // content-hashed names never change
  if (!hashed && !SHELL.includes(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(request, { ignoreSearch: url.pathname === "/" });
    if (cached && hashed) return cached; // cache-first
    const fresh = fetch(request).then(async (res) => {
      if (res.ok) await cache.put(hashed ? request : url.pathname, res.clone());
      return res;
    });
    if (!cached) return fresh;
    event.waitUntil(fresh.catch(() => undefined)); // stale-while-revalidate
    return cached;
  })());
});
