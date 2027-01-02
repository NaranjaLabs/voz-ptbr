// Service worker: guarda a página e todos os arquivos do modelo para abrir offline.
// Suba CACHE_VERSION quando qualquer arquivo do site mudar (o sw.js é servido com must-revalidate).
const CACHE_VERSION = "laranja-voz-shell-v2";
const PRECACHE = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "worker.js",
  "tokens.js",
  "player.js",
  "assets/model.json",
  "assets/model.onnx",
  "assets/dizione/engine.js",
  "assets/dizione/g2p.js",
  "assets/dizione/index.js",
  "assets/dizione/normalize.js",
  "assets/dizione/symbols.js",
  "assets/dizione/data/lexicon.tsv",
  "assets/dizione/data/open_table.json",
  "assets/ort/ort.webgpu.min.mjs",
  "assets/ort/ort-wasm-simd-threaded.jsep.mjs",
  "assets/ort/ort-wasm-simd-threaded.jsep.wasm",
  "assets/marca/favicon.svg",
  "assets/marca/naranja-labs.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION && key.startsWith("laranja-voz-shell-")).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// Cache primeiro (funciona offline); o que faltar vai à rede e é guardado.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => {
          if (request.mode === "navigate") return caches.match("index.html");
          throw new Error("offline e fora do cache: " + url.pathname);
        });
    })
  );
});
