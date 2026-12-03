// POII's service worker (ADR-0015 §10, installable app: the app shell and an offline page). Hand-written, no build step.
//
// What it keeps on the device, in one cache per worker version and release: the offline page (/offline, which names
// no one: app/offline), the build files it needs to show styled, the icons and the manifest. Nothing a person wrote
// or read, no page but /offline, no RSC payload and no API answer is ever stored.
//
// - Page navigations: network first. When the network fails, the stored offline page answers instead, under the
//   address that was asked for, so its "Try again" asks for that page again. A page is never stored.
// - Share links (ADR-0016: /s/<secret> carries a credential; /sharing lists the owner's links): a page there goes to
//   the network only, and offline gets the same offline page, which never contains the address it is shown under.
//   Nothing else under them is touched. Nothing under them is ever stored or answered from a cache.
// - /_next/static/*: cache first. Next names these files after their content, so a stored copy never goes stale.
// - The icons and the manifest: the stored copy at once, refreshed from the network for next time.
// - Everything else goes to the network untouched: other sites, /api/*, RSC requests, server actions and every
//   request that is not a GET.
//
// Next slice (offline reading of recent items) stores reading data under its own rules: never-send left out, cleared
// at sign-out and when an item is deleted, never a share link. It gets a cache of its own, added to KEEP so that
// activating keeps it.

const VERSION = 1; // Raise when what this worker stores changes: activating a new version drops the old caches.
const PREFIX = 'poii-';
// The release, from the registration URL (lib/service-worker.ts): each release installs a worker of its own, which
// stores that release's offline page and build files and drops the last release's. Local builds have none.
const release = new URL(self.location.href).searchParams.get('release') ?? '';
const RELEASE = /^[0-9a-f]{12}$/.test(release) ? release : 'local';
const SHELL = `${PREFIX}shell-v${VERSION}-${RELEASE}`;
const KEEP = new Set([SHELL]);
const OFFLINE = '/offline';
const MANIFEST = '/manifest.webmanifest';
// The build files, icons and manifest the offline page links, wherever its HTML names them (tags or Next's payload).
const LINKED_FILES = /\/(?:_next\/static\/[^"'\s<>\\]+|icons\/[^"'\s<>\\]+|icon\.svg)/g;

// /s, /s/… and /sharing…: checked before any rule that could store or answer from a cache, now or in a later slice.
const isShareLink = path => /^\/(?:s(?:\/|$)|sharing)/.test(path);
const isBuildFile = path => path.startsWith('/_next/static/');
const isIconOrManifest = path => path.startsWith('/icons/') || path === '/icon.svg' || path === MANIFEST;
const storable = response => response.status === 200 && response.type === 'basic';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Without cookies, so the stored copy cannot depend on who is signed in, and never a redirect (to sign-in, say).
    const page = await fetch(OFFLINE, { credentials: 'omit', cache: 'no-store', redirect: 'error' });
    if (!page.ok) throw new Error(`The offline page answered ${page.status}`);
    const html = await page.clone().text();
    const files = new Set([MANIFEST]);
    for (const [path] of html.matchAll(LINKED_FILES)) files.add(path.replaceAll('&amp;', '&'));
    const cache = await caches.open(SHELL);
    await cache.addAll([...files].map(path => new Request(path, { credentials: 'omit' })));
    await cache.put(OFFLINE, page);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith(PREFIX) && !KEEP.has(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.searchParams.has('_rsc') || request.headers.has('rsc')) return;
  if (isShareLink(url.pathname)) {
    if (request.mode === 'navigate') event.respondWith(fromNetwork(event));
    return;
  }
  if (request.mode === 'navigate') event.respondWith(fromNetwork(event));
  else if (isBuildFile(url.pathname)) event.respondWith(cacheFirst(event));
  else if (isIconOrManifest(url.pathname)) event.respondWith(staleWhileRevalidate(event));
});

/** A page: from the network, never stored. When the network fails, the stored offline page, the same for every page. */
async function fromNetwork(event) {
  try {
    return await fetch(event.request);
  } catch {
    const offline = await (await caches.open(SHELL)).match(OFFLINE);
    return offline ?? Response.error();
  }
}

async function cacheFirst(event) {
  const cache = await caches.open(SHELL);
  const stored = await cache.match(event.request, { ignoreVary: true });
  if (stored) return stored;
  const response = await fetch(event.request);
  if (storable(response)) event.waitUntil(cache.put(event.request, response.clone()));
  return response;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(SHELL);
  const stored = await cache.match(event.request, { ignoreVary: true });
  const fresh = fetch(event.request).then(async response => {
    if (storable(response)) await cache.put(event.request, response.clone());
    return response;
  });
  event.waitUntil(fresh.catch(() => undefined));
  return stored ?? fresh;
}
