// Keeps the two pages, their bundles and seen place photos on the device, so a
// day that was opened once also opens without a network. The day itself lives
// in the page's own storage; answers from /api/ are never kept or replayed.
const CACHE_NAME = "parranda-v37";
const MAX_ENTRIES = 120;
const SLOW_NETWORK_MS = 6000;
const KEPT_PAGES = new Set(["/", "/anywhere"]);

// Place photos (/media/, docs/PLACE_MEDIA.md): network-first in their own
// bounded cache, so a photo the server no longer serves (404/410) also leaves
// the device, and an offline view still shows the photos it has seen.
const MEDIA_CACHE_NAME = "parranda-media-v1";
const MEDIA_CACHE_MAX_ENTRIES = 200;

// The newest HTML per page, held back until the page reports that everything
// it uses is stored. A half-fetched release never replaces a working copy.
const freshPages = new Map();

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== MEDIA_CACHE_NAME)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

// One copy per page and language. Places, positions and share links in the
// address are never written down here.
function pageKey(url, lang = /^sv(-|$)/i.test(url.searchParams.get("lang") || "") ? "sv" : "en") {
  return KEPT_PAGES.has(url.pathname) ? `/__page${url.pathname}?lang=${lang}` : null;
}

function isUsablePage(response) {
  return response.ok && !response.redirected && (response.headers.get("content-type") || "").includes("text/html");
}

async function keptPage(url) {
  const cache = await caches.open(CACHE_NAME);
  for (const key of [pageKey(url), pageKey(url, "en"), pageKey(url, "sv")]) {
    const page = await cache.match(key);
    if (page) return page;
  }
  return undefined;
}

async function networkFirstPage(request, url) {
  const network = fetch(request).then(async (response) => {
    if (isUsablePage(response)) freshPages.set(pageKey(url), response.clone());
    return response.status >= 500 ? (await keptPage(url)) || response : response;
  });
  network.catch(() => {});
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(resolve, SLOW_NETWORK_MS); })
    .then(async () => (await keptPage(url)) || network);
  try {
    return await Promise.race([network, slow]);
  } catch (error) {
    const kept = await keptPage(url);
    if (kept) return kept;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function keepPage(address, assets) {
  const url = new URL(address, self.location.origin);
  const key = url.origin === self.location.origin && pageKey(url);
  if (!key) return;
  const bundles = assets
    .map((asset) => new URL(asset, self.location.origin))
    .filter((asset) => asset.origin === self.location.origin && asset.pathname.startsWith("/_astro/"));
  const stored = await Promise.all(bundles.map((asset) => cacheFirst(new Request(asset))));
  const page = freshPages.get(key) || await fetch(url);
  freshPages.delete(key);
  if (!stored.every((response) => response.ok) || !isUsablePage(page)) return;
  const cache = await caches.open(CACHE_NAME);
  await cache.put(key, page);
  await trimCache(cache, MAX_ENTRIES);
}

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  // Cache keys keep insertion order and a put moves the key to the end, so the
  // front holds the photos fetched longest ago.
  await Promise.all(keys.slice(0, Math.max(0, keys.length - maxEntries)).map((key) => cache.delete(key)));
}

async function networkFirstMedia(request) {
  const cache = await caches.open(MEDIA_CACHE_NAME);
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
  if (response.status === 404 || response.status === 410) {
    await cache.delete(request);
    return response;
  }
  if (response.ok) {
    await cache.put(request, response.clone());
    await trimCache(cache, MEDIA_CACHE_MAX_ENTRIES);
    return response;
  }
  // Upstream down (503) or rate limited (429): a photo seen before still shows.
  return (await cache.match(request)) || response;
}

self.addEventListener("message", (event) => {
  if (event.data?.type !== "parranda:keep-page" || !Array.isArray(event.data.assets)) return;
  event.waitUntil(keepPage(event.data.url, event.data.assets).catch(() => {}));
});

// Everything not named here goes to the network as if there were no worker.
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    if (KEPT_PAGES.has(url.pathname)) event.respondWith(networkFirstPage(request, url));
    return;
  }

  if (url.pathname.startsWith("/media/")) {
    event.respondWith(networkFirstMedia(request));
    return;
  }

  if (url.pathname.startsWith("/_astro/")) {
    event.respondWith(cacheFirst(request));
  }
});
