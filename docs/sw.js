const prefix = `daymark:${self.registration.scope}:`;
const cacheName = `${prefix}v21`;
const shell = new URL("./index.html", self.registration.scope).href;
const paths = ["./index.html", "./manifest.webmanifest", "./assets/styles.css", "./assets/app.mjs",
  "./assets/model.mjs", "./assets/storage.mjs", "./assets/view.mjs", "./assets/mark.svg",
  "./assets/icon-192.png", "./assets/icon-512.png", "./assets/alpine.webp", "./assets/dashboard.css", "./assets/journal.css", "./assets/capture.mjs",
  "./assets/commands.mjs", "./assets/sync.mjs", "./assets/google-sign-in.png", "./assets/site-usage.mjs", "./assets/light.css",
  "./privacy.html", "./delete-account.html", "./android.html"];
const assets = new Set(paths.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) =>
    cache.addAll([...assets].map((url) => new Request(url, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const address = url.origin + url.pathname;
  const page = event.request.mode === "navigate" && (address === self.registration.scope || address === shell);
  if (!page && !assets.has(url.href)) return;
  event.respondWith(caches.open(cacheName).then(async (cache) =>
    (await cache.match(page ? shell : url.href)) ?? fetch(event.request)));
});
