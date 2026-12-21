const CACHE_NAME = "ftree-shell-v1";
const SHELL = ["/app/", "/app/manifest.webmanifest", "/app/assets/styles.css", "/app/assets/app.js", "/app/assets/icon.svg", "/app/assets/icon-192.png", "/app/assets/icon-512.png"];
self.addEventListener("install", (event) => event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith("/app")) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    if (response.ok && (url.pathname === "/app/" || url.pathname.startsWith("/app/assets/") || url.pathname.endsWith(".webmanifest"))) {
      const copy = response.clone(); caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
    }
    return response;
  })));
});