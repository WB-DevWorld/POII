// POII's service worker (ADR-0015 §10: the installable app, its offline page and offline reading). Hand-written, no
// build step.
//
// Two caches:
// - The shell, one per worker version and release: the offline page (/offline, which names no one: app/offline), the
//   build files it needs to show styled, the icons and the manifest. The next release's worker drops it.
// - The reading store (READING; src/lib/offline-store.ts names the same), kept across releases: copies of the sources
//   and records the signed-in person read, for reading offline. Nothing else a person wrote or read, no page as it
//   was shown, no RSC payload and no API answer is ever stored.
//
// Requests:
// - Page navigations: network first. When the network fails, the kept copy of that source or record answers, else the
//   stored offline page (which lists what is kept), under the address that was asked for. A page is never stored.
// - Share links (ADR-0016: /s/<secret> carries a credential; /sharing lists the owner's links): a page there goes to
//   the network only, and offline gets the same offline page, which never contains the address it is shown under.
//   Nothing else under them is touched. Nothing under them is ever stored or answered from a cache.
// - /_next/static/*: cache first (the shell, then the stylesheets kept with copies): Next names them after their content.
// - The icons and the manifest: the stored copy at once, refreshed from the network for next time.
// - Everything else goes to the network untouched: other sites, /api/*, RSC requests, server actions and every
//   request that is not a GET. Where the browser has static routing (Chromium), /api/* does not even wait for the
//   worker: a page timing report sent as a page unloads was lost while it did (lib/page-timing.ts).
//
// Offline reading. What may leave the server is decided by the server, never here: it makes a copy for the purpose
// (app/offline/source|record/[id]) whose <meta name="poii-offline"> says "keep", for that item and that person, or
// "not kept" (never-send, too long). Only a copy that says "keep", from POII itself and not redirected, is kept.
// - When: a page tells the worker that the person opened a source or a record (lib/service-worker.ts, "poii-page").
// - How: without its scripts, under a policy that runs none and sends no form, with the stylesheets it links. So a
//   copy needs nothing from the release that made it, and makes no request but for those stylesheets.
// - One person: every page says who is signed in; another person's copies go before anything else happens. The
//   sign-in page clears everything ("poii-clear"); so does a check answered 401 (nobody is signed in) or 409.
// - Deleted or never-send since: when POII loads, after a deletion or a change, and at most once a minute otherwise,
//   it asks /offline/check about every copy, drops what is gone or withheld, and makes a new copy of what changed.
// - Bounded for iPhone and iPad: MAX_ITEMS copies, MAX_STORE_BYTES in all, none older than MAX_AGE_DAYS, newest kept;
//   a larger copy than MAX_ITEM_BYTES is not kept; a full quota pushes out the oldest half, then gives up quietly. The
//   device may remove everything at any time (Safari after 7 days without a visit): the list reads what is there.
// - A new store format raises READING's number: activating drops the older store and notes how many it held.

const VERSION = 1; // Raise when what the shell stores changes: activating a new version drops the old caches.
const PREFIX = 'poii-';
// The release, from the registration URL (lib/service-worker.ts): each release installs a worker of its own, which
// stores that release's offline page and build files and drops the last release's. Local builds have none.
const release = new URL(self.location.href).searchParams.get('release') ?? '';
const RELEASE = /^[0-9a-f]{12}$/.test(release) ? release : 'local';
const SHELL = `${PREFIX}shell-v${VERSION}-${RELEASE}`;
const READING = 'poii-reading-v1'; // READING_CACHE in src/lib/offline-store.ts: the store format's version.
const KEEP = new Set([SHELL, READING]);
const OFFLINE = '/offline';
const MANIFEST = '/manifest.webmanifest';
// The names and limits of src/lib/offline-store.ts (STATE_KEY, OFFLINE_HEADER, OFFLINE_META_NAME, MAX_*).
const STATE = '/offline/state.json';
const HEADER = 'x-poii-offline';
const META = 'poii-offline';
const MAX_ITEMS = 20;
const MAX_ITEM_BYTES = 2000000;
const MAX_STORE_BYTES = 10000000;
const MAX_AGE_DAYS = 30;
const CHECK_EVERY = 60000; // At most one check a minute, unless a page asks for one (a deletion, a change, a new load).
// The build files, icons and manifest the offline page links, wherever its HTML names them (tags or Next's payload).
const LINKED_FILES = /\/(?:_next\/static\/[^"'\s<>\\]+|icons\/[^"'\s<>\\]+|icon\.svg)/g;
const ITEM = /^\/(sources|records)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/read)?$/;
const PERSON = /^[0-9a-f]{32}$/;

// /s, /s/… and /sharing…: checked before any rule that could store or answer from a cache.
const isShareLink = path => /^\/(?:s(?:\/|$)|sharing)/.test(path);
const isBuildFile = path => path.startsWith('/_next/static/');
const isIconOrManifest = path => path.startsWith('/icons/') || path === '/icon.svg' || path === MANIFEST;
const storable = response => response.status === 200 && response.type === 'basic';

/** The source or record a page shows (/sources/<id>, /sources/<id>/read, /records/<id>), and where its copy lives. */
function itemOf(path) {
  const m = ITEM.exec(path);
  if (!m || (m[1] === 'records' && m[3])) return null;
  const kind = m[1] === 'sources' ? 'source' : 'record';
  // m[2] is a checked UUID; encoded all the same, so no character of it could ever change the copy's path.
  return { key: `${kind}:${m[2]}`, copy: `/offline/${kind}/${encodeURIComponent(m[2])}` };
}
const itemOfKey = key => (/^source:/.test(key) ? itemOf(`/sources/${key.slice(7)}`) : /^record:/.test(key) ? itemOf(`/records/${key.slice(7)}`) : null);

self.addEventListener('install', event => {
  // /api/* to the network (above); a browser without static routing, or refusing the rule, asks the fetch handler.
  event.waitUntil((async () => event.addRoutes?.({ condition: { urlPattern: '/api/*' }, source: 'network' }))().catch(() => undefined));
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
    let removed = 0; // copies an older store format held: the list says they were removed
    for (const name of await caches.keys()) {
      if (!name.startsWith(PREFIX) || KEEP.has(name)) continue;
      if (name.startsWith(`${PREFIX}reading-`)) removed += (await copiesIn(await caches.open(name))).length;
      await caches.delete(name);
    }
    if (removed) await writeState({ ...(await readState()), removed: { at: Date.now(), count: removed } });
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
    if (request.mode === 'navigate') event.respondWith(fromNetwork(event, null));
    return;
  }
  if (request.mode === 'navigate') event.respondWith(fromNetwork(event, itemOf(url.pathname)));
  else if (isBuildFile(url.pathname)) event.respondWith(cacheFirst(event));
  else if (isIconOrManifest(url.pathname)) event.respondWith(staleWhileRevalidate(event));
});

/** A page: from the network, never stored. When the network fails, the item's kept copy, else the offline page. */
async function fromNetwork(event, item) {
  try {
    return await fetch(event.request);
  } catch {
    const copy = item ? await caches.match(item.copy, { cacheName: READING }) : undefined;
    return copy ?? (await caches.match(OFFLINE, { cacheName: SHELL })) ?? Response.error();
  }
}

async function cacheFirst(event) {
  const cache = await caches.open(SHELL);
  const stored = (await cache.match(event.request, { ignoreVary: true })) ?? (await caches.match(event.request, { cacheName: READING, ignoreVary: true }));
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

// ----- offline reading ---------------------------------------------------------------------------------------------

let epoch = 0; // Raised by every clear: a copy being made while it changes is thrown away.
let queue = Promise.resolve(); // One change to the store at a time, in the order the pages asked.
const serial = task => (queue = queue.then(task).catch(() => undefined));

self.addEventListener('message', event => {
  // Only POII's own pages can reach this worker; a message from any other origin is ignored all the same.
  if (event.origin !== self.location.origin) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'poii-clear') {
    epoch++;
    event.waitUntil(serial(drop));
  } else if (data.type === 'poii-page' && typeof data.person === 'string' && PERSON.test(data.person)) {
    const path = typeof data.path === 'string' ? data.path : '';
    event.waitUntil(serial(() => onPage(data.person, path, data.check === true)));
  }
});

async function onPage(person, path, check) {
  const { person: holder } = await readState();
  if (holder !== undefined && holder !== person) await drop(); // someone else signed in: nothing of theirs stays
  const item = isShareLink(path) ? null : itemOf(path);
  if (item) await keep(item, person);
  if (check || Date.now() - ((await readState()).checkedAt ?? 0) > CHECK_EVERY) await reconcile(person);
}

/** Makes or refreshes the copy of one item, if the server says it may be kept, for this person. */
async function keep(item, person) {
  let at = epoch;
  let response;
  try {
    response = await fetch(item.copy, { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  } catch {
    return; // Offline, or sent to sign-in: what is kept stays as it is (the sign-in page clears it).
  }
  if (response.status === 404 || response.status === 410) return forget(item);
  if (response.status !== 200 || response.type !== 'basic' || !/^text\/html/.test(response.headers.get('content-type') ?? '')) return;
  const html = withoutScripts(await response.text());
  if (/<script/i.test(html)) return; // never expected after withoutScripts; should it happen, nothing is kept
  const meta = metaOf(html);
  if (!meta || meta.item !== item.key) return;
  if (meta.keep !== true) return meta.reason === 'unavailable' ? undefined : forget(item);
  const bytes = new TextEncoder().encode(html).length;
  if (meta.person !== person || bytes > MAX_ITEM_BYTES) return forget(item);
  const sheets = stylesheetsOf(html);
  const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
  if (at !== epoch) return;
  const { person: holder } = await readState();
  if (holder !== undefined && holder !== person) {
    await drop();
    at = epoch;
  }
  const cache = await caches.open(READING);
  for (const sheet of sheets) await keepSheet(cache, sheet);
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': copyPolicy(nonce) };
  headers[HEADER] = encode({ ...meta, storedAt: Date.now(), bytes, sheets });
  if (await putCopy(cache, item.copy, () => new Response(html, { headers }))) await writeState({ ...(await readState()), person });
  await bound(cache);
  if (at !== epoch) await caches.delete(READING); // cleared meanwhile: nothing of this stays
  await notify();
}

/** Asks POII about every copy: drops what was deleted or may no longer be on a device, refreshes what changed. */
async function reconcile(person) {
  if (!(await caches.has(READING))) return;
  const cache = await caches.open(READING);
  const copies = await copiesIn(cache);
  if (!copies.length) return;
  const at = epoch;
  const items = copies.map(({ meta }) => ({ item: meta.item, digest: meta.digest, records: meta.records, sources: meta.sources }));
  let response;
  try {
    response = await fetch('/offline/check', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ person, items }),
    });
  } catch {
    return;
  }
  if (response.status === 401 || response.status === 409) return drop(); // nobody, or someone else, is signed in
  const answer = response.ok && at === epoch ? await response.json().catch(() => null) : null;
  if (!answer || !Array.isArray(answer.results)) return;
  await writeState({ ...(await readState()), checkedAt: Date.now() });
  for (const result of answer.results) {
    const item = result && typeof result.item === 'string' ? itemOfKey(result.item) : null;
    if (!item) continue;
    if (result.status === 'gone' || result.status === 'withheld') await cache.delete(item.copy);
    if (result.status === 'withheld' || result.status === 'changed') await keep(item, person);
  }
  await bound(cache);
  await notify();
}

async function drop() {
  epoch++;
  await caches.delete(READING);
  await notify();
}

async function forget(item) {
  if (!(await caches.has(READING))) return;
  const cache = await caches.open(READING);
  if (!(await cache.delete(item.copy))) return;
  await bound(cache);
  await notify();
}

/** Keeps the limits: newest first, at most MAX_ITEMS, MAX_STORE_BYTES and MAX_AGE_DAYS; then unused stylesheets go. */
async function bound(cache) {
  const now = Date.now();
  const sheets = new Set();
  let bytes = 0;
  let count = 0;
  for (const { request, meta } of await copiesIn(cache)) {
    if (count >= MAX_ITEMS || now - meta.storedAt > MAX_AGE_DAYS * 86400000 || bytes + meta.bytes > MAX_STORE_BYTES) {
      await cache.delete(request);
      continue;
    }
    count++;
    bytes += meta.bytes;
    for (const sheet of meta.sheets) sheets.add(sheet);
  }
  for (const request of await cache.keys()) {
    const url = new URL(request.url);
    if (isBuildFile(url.pathname) && !sheets.has(url.pathname + url.search)) await cache.delete(request);
  }
}

/** The copies a store holds, newest first (of two kept in the same millisecond, the later one: a store lists entries in
 * the order they were put). An entry it cannot read is not a copy, and goes. */
async function copiesIn(cache) {
  const copies = [];
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (!path.startsWith('/offline/') || path === STATE) continue;
    const meta = decode((await cache.match(request))?.headers.get(HEADER) ?? '');
    if (meta && meta.v === 1 && typeof meta.storedAt === 'number' && typeof meta.bytes === 'number' && Array.isArray(meta.sheets)) copies.push({ request, meta });
    else await cache.delete(request);
  }
  return copies.reverse().sort((a, b) => b.meta.storedAt - a.meta.storedAt);
}

/** A full quota: the oldest half goes, and one more try. Failing again, nothing is kept and nothing breaks. */
async function putCopy(cache, key, response) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await cache.put(key, response());
      return true;
    } catch {
      const copies = await copiesIn(cache);
      for (const { request } of copies.slice(Math.floor(copies.length / 2))) await cache.delete(request);
    }
  }
  return false;
}

async function keepSheet(cache, path) {
  if (await cache.match(path)) return;
  const response = (await caches.match(path, { cacheName: SHELL })) ?? (await fetch(path, { credentials: 'omit' }).catch(() => null));
  if (response && storable(response)) await cache.put(path, response);
}

async function readState() {
  const response = await caches.match(STATE, { cacheName: READING });
  const state = response ? await response.json().catch(() => null) : null;
  return state && typeof state === 'object' ? state : {};
}

async function writeState(state) {
  await (await caches.open(READING)).put(STATE, new Response(JSON.stringify(state), { headers: { 'content-type': 'application/json' } }));
}

async function notify() {
  for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'poii-offline-changed' });
}

/**
 * A copy without scripts: they are refused anyway (copyPolicy), and would need the build files of their release. Every
 * script element goes, whatever its end tag looks like (`</script >`, `</script foo>`), then any opening tag left over.
 * Each is repeated until nothing changes, so a removal can never join two halves into a new `<script`. keep() refuses a
 * copy in which `<script` still appears.
 */
function withoutScripts(html) {
  let out = html;
  let previous;
  do {
    previous = out;
    out = out.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, '');
  } while (out !== previous);
  do {
    previous = out;
    out = out.replace(/<script\b[^>]*>?/gi, '');
  } while (out !== previous);
  return out.replace(/<link\b[^>]*>/gi, tag => (/\brel="modulepreload"/i.test(tag) || (/\brel="preload"/i.test(tag) && /\bas="script"/i.test(tag)) ? '' : tag));
}

/** The one <meta name="poii-offline"> of a copy; null when there is none, or more than one. */
function metaOf(html) {
  const tags = [...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => tag).filter(tag => tag.includes(`name="${META}"`));
  const content = tags.length === 1 ? /\bcontent="([A-Za-z0-9_-]+)"/.exec(tags[0])?.[1] : undefined;
  const meta = content ? decode(content) : null;
  return meta && meta.v === 1 && typeof meta.item === 'string' ? meta : null;
}

function stylesheetsOf(html) {
  const sheets = new Set();
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const href = /\brel="stylesheet"/i.test(tag) ? /\bhref="([^"]+)"/i.exec(tag)?.[1]?.replaceAll('&amp;', '&') : undefined;
    if (href && isBuildFile(href)) sheets.add(href);
  }
  return [...sheets];
}

/** What a kept copy may do when it is shown: draw itself with POII's stylesheets and images. No script, no form. */
const copyPolicy = nonce =>
  [
    "default-src 'none'",
    `style-src 'self'${nonce ? ` 'nonce-${nonce}'` : ''}`,
    "img-src 'self' data:",
    "font-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

/** UTF-8 JSON as base64url, as src/lib/offline-store.ts writes it. */
function encode(value) {
  let binary = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(value))) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
  } catch {
    return null;
  }
}
