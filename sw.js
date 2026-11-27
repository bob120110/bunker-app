// Bunker Atlas service worker: makes the app installable and usable offline.
//
// - App shell (HTML/CSS/JS/icons + MapLibre from the CDN): precached, served
//   cache-first. Bump VERSION on every deploy so users get the new files.
// - Bunker data (everything under data/): network-first, falls back to the
//   cached copy when offline. Country files are cached once they've been loaded.
// - Map tiles, fonts and icons: cached as they are viewed (cache-first), capped
//   so the cache can't grow forever. Areas you've looked at keep working offline.
// - OpenFreeMap style/TileJSON: network-first. They point to versioned tile
//   URLs that change over time, so a stale cached copy would break the map.

const VERSION = 'v15';
const SHELL = `shell-${VERSION}`;
const DATA = 'data';
const TILES = 'tiles';
const MAX_TILES = 3000; // vector tiles are small; ~3000 covers several regions

const SHELL_FILES = [
  './',
  'index.html',
  'css/style.css',
  'js/app.js',
  'js/config.js',
  'fonti.html',
  'js/fonti.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js',
  'https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css',
];
const DATA_FILES = ['data/index.json', 'data/bunkers.geojson'];

const TILE_HOSTS = [
  'tiles.openfreemap.org',
  'tile.openstreetmap.org',
  'tile.opentopomap.org',
  'server.arcgisonline.com',
];
// Map files that describe *where* the tiles are, not tiles themselves.
const isMapIndex = (url) => url.hostname === 'tiles.openfreemap.org'
  && (url.pathname.startsWith('/styles/') || /^\/planet\/?$/.test(url.pathname));

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await (await caches.open(SHELL)).addAll(SHELL_FILES);
    await (await caches.open(DATA)).addAll(DATA_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, DATA, TILES]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Place search is live-only: let the browser handle it (fails cleanly offline).
  if (url.hostname === 'photon.komoot.io') return;

  if (url.origin === location.origin && url.pathname.includes('/data/')) {
    event.respondWith(networkFirst(req, DATA));
  } else if (isMapIndex(url)) {
    event.respondWith(networkFirst(req, TILES));
  } else if (TILE_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
    event.respondWith(tileCacheFirst(req, event));
  } else if (req.mode === 'navigate') {
    // Page loads: cache each page under its own address; offline, fall back to
    // that page, else the map (keeps #id links working offline).
    event.respondWith(networkFirst(req, SHELL, null, ['index.html', './']));
  } else {
    event.respondWith(cacheFirst(req, SHELL));
  }
});

async function cacheFirst(req, cacheName) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && new URL(req.url).origin === location.origin) {
    (await caches.open(cacheName)).put(req, res.clone());
  }
  return res;
}

async function networkFirst(req, cacheName, fallbackPath, offlineFallbacks = []) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(fallbackPath || req, res.clone());
    return res;
  } catch (err) {
    let hit = await cache.match(fallbackPath || req, { ignoreSearch: true });
    for (const f of offlineFallbacks) hit ||= await cache.match(f);
    if (hit) return hit;
    throw err;
  }
}

async function tileCacheFirst(req, event) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // Only cache real (CORS) responses; opaque ones can't be checked and eat quota.
  if (res.ok && res.type !== 'opaque') {
    await cache.put(req, res.clone());
    event.waitUntil(trim(cache));
  }
  return res;
}

let trimming = false;
async function trim(cache) {
  if (trimming) return;
  trimming = true;
  try {
    const keys = await cache.keys();
    // Cache keys come back in insertion order: drop the oldest first.
    for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
  } finally {
    trimming = false;
  }
}
