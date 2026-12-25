// Unit tests of the service worker (public/sw.js, ADR-0015 §10) and the helpers around it. The worker runs in a
// sandbox with a fake network and a fake Cache Storage, so each caching rule is checked on its own: what installing
// stores, what activating drops, and which requests it answers, from where, and what it keeps. Offline reading too:
// which copies it keeps and which never (never-send, share links, RSC, the API, other sites, other people), the limits,
// clearing at sign-out, a person change, and the check that drops deleted items. The browser suite
// (test/offline.spec.ts) checks the same against the real built app in Chromium; the rules behind the copies are in
// test/offline-store.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { showsMenu } from '../src/lib/navigation';
import { isOfflinePage, OFFLINE_PATH } from '../src/lib/offline';
import {
  encodeMeta, MAX_AGE_DAYS, MAX_ITEM_BYTES, MAX_ITEMS, MAX_STORE_BYTES, OFFLINE_HEADER, OFFLINE_META_NAME, READING_CACHE, STATE_KEY, type CopyMeta, type KeptMeta,
} from '../src/lib/offline-store';
import { registersWorker, SERVICE_WORKER_SCRIPT, serviceWorkerUrl } from '../src/lib/service-worker';

const ORIGIN = 'http://127.0.0.1:3000';
const code = readFileSync(join(__dirname, '..', 'public', 'sw.js'), 'utf8');

/** What a request looks like to the worker. A plain object: Node's Request refuses mode "navigate". */
type FakeRequest = { url: string; method: string; mode: string; headers: Headers };
type Network = (url: string, init: RequestInit) => Response | Promise<Response>;
type Event = Record<string, (value: Promise<unknown>) => void>;

const OFFLINE_HTML = [
  '<!DOCTYPE html><html><head>',
  '<link rel="stylesheet" href="/_next/static/css/app-0a1b.css?dpl=abc" data-precedence="next"/>',
  '<link rel="icon" href="/icon.svg" type="image/svg+xml"/>',
  '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" sizes="180x180"/>',
  '<script src="/_next/static/chunks/main-app-2c3d.js?dpl=abc" async=""></script>',
  '</head><body><main><h1>POII cannot be reached right now.</h1></main>',
  // Next's payload names a client chunk inside an escaped string.
  '<script>self.__next_f.push([1,"2:I[123,[\\"/_next/static/chunks/app/layout-4e5f.js\\"],\\"ServiceWorkerRegistration\\"]"])</script>',
  '</body></html>',
].join('');

/** Loads sw.js as the browser would from `scriptPath`, with `network` standing in for fetch(). */
function worker(scriptPath = SERVICE_WORKER_SCRIPT, network: Network = () => new Response('', { status: 404 })) {
  const handlers = new Map<string, (event: unknown) => void>();
  const store = new Map<string, Map<string, Response>>();
  const fetched: Array<{ url: string; init: RequestInit }> = [];
  /** What the worker posted to the pages. */
  const posted: unknown[] = [];
  /** How many more copies `put` refuses, as a full quota does. */
  const quota = { refuse: 0 };
  const href = (input: unknown) => new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).href;
  const fetchFake = async (input: unknown, init: RequestInit = {}) => {
    const url = href(input);
    fetched.push({ url, init: { ...init, credentials: init.credentials ?? (input as RequestInit | undefined)?.credentials } });
    // A browser's fetch() gives same-origin answers the type "basic"; Node's Response says "default".
    return Object.defineProperty(await network(url, init), 'type', { value: 'basic' });
  };
  // A stored answer keeps its type ("basic"), as in browsers; Node's clone() would say "default".
  const copyOf = (response: Response | undefined) => (response ? Object.defineProperty(response.clone(), 'type', { value: response.type }) : undefined);
  const cacheOf = (entries: Map<string, Response>) => ({
    match: async (input: unknown) => copyOf(entries.get(href(input))),
    put: async (input: unknown, response: Response) => {
      if (quota.refuse > 0 && href(input).includes('/offline/') && !href(input).endsWith(STATE_KEY)) {
        quota.refuse--;
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      // As in browsers, a put replaces an entry by adding it at the end.
      entries.delete(href(input));
      entries.set(href(input), response);
    },
    keys: async () => [...entries.keys()].map(url => ({ url })),
    delete: async (input: unknown) => entries.delete(href(input)),
    addAll: async (inputs: unknown[]) => {
      for (const input of inputs) {
        const response = await fetchFake(input);
        if (!response.ok) throw new TypeError(`${href(input)} answered ${response.status}`);
        entries.set(href(input), response);
      }
    },
  });
  const caches = {
    open: async (name: string) => {
      if (!store.has(name)) store.set(name, new Map());
      return cacheOf(store.get(name)!);
    },
    keys: async () => [...store.keys()],
    delete: async (name: string) => store.delete(name),
    has: async (name: string) => store.has(name),
    // Never creates a cache, as in browsers.
    match: async (input: unknown, options: { cacheName?: string } = {}) => {
      for (const name of options.cacheName ? [options.cacheName] : [...store.keys()]) {
        const found = store.get(name)?.get(href(input));
        if (found) return copyOf(found);
      }
      return undefined;
    },
  };
  class SandboxRequest extends Request {
    constructor(input: string, init?: RequestInit) {
      super(new URL(input, ORIGIN), init);
    }
  }
  const self = {
    location: new URL(scriptPath, ORIGIN),
    registration: {},
    clients: { claim: async () => undefined, matchAll: async () => [{ postMessage: (message: unknown) => posted.push(message) }] },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
  };
  runInNewContext(code, { self, caches, fetch: fetchFake, Request: SandboxRequest, Response, URL, Set, Error, TypeError, TextEncoder, TextDecoder, atob, btoa });

  /** `extra`: what else the browser's event offers, such as InstallEvent.addRoutes (static routing). */
  async function lifecycle(type: 'install' | 'activate', extra: Record<string, unknown> = {}) {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }

  /** Dispatches a fetch event; `answer` is undefined when the worker leaves the request to the browser. */
  async function request(path: string, { method = 'GET', mode = 'cors', headers = {} }: { method?: string; mode?: string; headers?: Record<string, string> } = {}) {
    const fake: FakeRequest = { url: new URL(path, ORIGIN).href, method, mode, headers: new Headers(headers) };
    let answer: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    handlers.get('fetch')!({ request: fake, respondWith: (p: Promise<Response>) => (answer = p), waitUntil: (p: Promise<unknown>) => waits.push(p) });
    const response = answer ? await answer : undefined;
    await Promise.all(waits);
    return response;
  }

  /** A message from a page, as postMessage delivers it (with the page's origin); resolves when the worker is done with it. */
  async function message(data: unknown, origin = ORIGIN) {
    const waits: Promise<unknown>[] = [];
    handlers.get('message')!({ data, origin, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }

  /** Every stored URL, by cache name. */
  const stored = () => Object.fromEntries([...store].map(([name, entries]) => [name, [...entries.keys()].map(url => url.replace(ORIGIN, '')).sort()]));
  /** The copies the reading store keeps, as the list reads them, newest first. Of two kept in the same millisecond, the
   * later one comes first, as in the worker's copiesIn: a store lists entries in the order they were put. */
  const copies = () =>
    [...(store.get(READING_CACHE) ?? new Map<string, Response>()).values()]
      .map(response => response.headers.get(OFFLINE_HEADER))
      .filter((header): header is string => !!header)
      .map(header => JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as KeptMeta)
      .reverse()
      .sort((a, b) => b.storedAt - a.storedAt);
  return { lifecycle, request, message, stored, copies, fetched, store, posted, quota };
}

/** A network that serves the offline page, its files, the manifest and whatever `pages` add; anything else is a 404. */
function site(pages: Record<string, () => Response> = {}): Network {
  return url => {
    const path = url.replace(ORIGIN, '');
    if (pages[path]) return pages[path]!();
    if (path === '/offline') return new Response(OFFLINE_HTML, { headers: { 'content-type': 'text/html' } });
    if (/^\/(_next\/static\/|icons\/|icon\.svg$|manifest\.webmanifest$)/.test(path)) return new Response(`file ${path}`);
    return new Response('not here', { status: 404 });
  };
}

/** The network while the device is offline: every fetch fails, whatever it asks for. */
const down = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'));

test('the offline page is /offline, with or without a query; the copies kept for offline reading live under it', () => {
  assert.equal(OFFLINE_PATH, '/offline');
  for (const path of ['/offline', '/offline?x=1', '/offline#top', '/offline/x']) assert.equal(isOfflinePage(path), true, path);
  for (const path of [null, undefined, '', '/', '/offlines', '/start?next=/offline', 'offline']) assert.equal(isOfflinePage(path), false, String(path));
});

test('each release registers a worker of its own; a local build registers the plain script', () => {
  assert.equal(serviceWorkerUrl('0123456789abcdef0123456789abcdef01234567'), '/sw.js?release=0123456789ab');
  for (const sha of [undefined, '', 'dev', 'smoke', '0123456789ABCDEF0123456789ABCDEF01234567', '0123456789ab']) assert.equal(serviceWorkerUrl(sha), '/sw.js', String(sha));
});

test('installing stores the offline page, fetched without cookies and never redirected, with the files its HTML names and the manifest', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, site());
  await sw.lifecycle('install');
  assert.deepEqual(sw.stored(), {
    'poii-shell-v1-local': [
      '/_next/static/chunks/app/layout-4e5f.js',
      '/_next/static/chunks/main-app-2c3d.js?dpl=abc',
      '/_next/static/css/app-0a1b.css?dpl=abc',
      '/icon.svg',
      '/icons/apple-touch-icon.png',
      '/manifest.webmanifest',
      '/offline',
    ],
  });
  const page = sw.fetched.find(f => f.url === `${ORIGIN}/offline`)!;
  assert.equal(page.init.credentials, 'omit');
  assert.equal(page.init.redirect, 'error');
  for (const f of sw.fetched) assert.equal(f.init.credentials, 'omit', f.url);
});

test('a release names its cache; anything else in the release parameter is ignored', async () => {
  const release = worker('/sw.js?release=0123456789ab', site());
  await release.lifecycle('install');
  assert.deepEqual(Object.keys(release.stored()), ['poii-shell-v1-0123456789ab']);
  const odd = worker('/sw.js?release=../../x', site());
  await odd.lifecycle('install');
  assert.deepEqual(Object.keys(odd.stored()), ['poii-shell-v1-local']);
});

test('installing fails, storing no offline page, when the offline page does not answer 200', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, site({ '/offline': () => new Response('down', { status: 503 }) }));
  await assert.rejects(sw.lifecycle('install'));
  assert.equal(Object.values(sw.stored()).flat().includes('/offline'), false);
});

test('activating drops the older POII caches and leaves other caches alone', async () => {
  const sw = worker('/sw.js?release=0123456789ab', site());
  for (const name of ['poii-shell-v1-local', 'poii-shell-v0-aaaaaaaaaaaa', 'someone-else']) sw.store.set(name, new Map());
  await sw.lifecycle('install');
  await sw.lifecycle('activate');
  assert.deepEqual(Object.keys(sw.stored()).sort(), ['poii-shell-v1-0123456789ab', 'someone-else']);
});

test('where the browser has static routing, installing sends /api/* to the network without the worker; refused or missing, it installs all the same', async () => {
  const rules: unknown[] = [];
  const routed = worker('/sw.js?release=0123456789ab', site());
  await routed.lifecycle('install', { addRoutes: async (rule: unknown) => void rules.push(rule) });
  assert.equal(JSON.stringify(rules), JSON.stringify([{ condition: { urlPattern: '/api/*' }, source: 'network' }]));
  // The browser reads the pattern against the script's address: this origin's /api/*, whatever the release's query.
  const { URLPattern } = globalThis as unknown as { URLPattern: new (input: string, base: string) => { test(url: string): boolean } };
  const pattern = new URLPattern('/api/*', `${ORIGIN}/sw.js?release=0123456789ab`);
  for (const path of ['/api/page-timing', '/api/jobs/1?x=1']) assert.equal(pattern.test(`${ORIGIN}${path}`), true, path);
  for (const url of [`${ORIGIN}/apix`, `${ORIGIN}/records`, `${ORIGIN}/offline`, 'https://elsewhere.example/api/x']) assert.equal(pattern.test(url), false, url);
  assert.ok(routed.stored()['poii-shell-v1-0123456789ab']?.includes('/offline'));
  const refusals = [async () => Promise.reject(new TypeError('unsupported condition')), () => { throw new TypeError('not now'); }];
  for (const addRoutes of refusals) {
    const refused = worker(SERVICE_WORKER_SCRIPT, site());
    await refused.lifecycle('install', { addRoutes });
    assert.ok(refused.stored()['poii-shell-v1-local']?.includes('/offline'), 'the offline page is stored all the same');
  }
});

test('requests it must not touch go to the browser as they are: other sites, the API, RSC, server actions, every non-GET', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, site());
  await sw.lifecycle('install');
  const before = JSON.stringify(sw.stored());
  const untouched: Array<[string, Parameters<typeof sw.request>[1]]> = [
    ['https://elsewhere.example/x.js', {}],
    ['https://elsewhere.example/', { mode: 'navigate' }],
    ['/api/jobs/1', {}],
    ['/api/jobs/1', { mode: 'navigate' }],
    ['/api/page-timing', { method: 'POST' }], // a page timing report, where the browser has no static routing
    ['/records?_rsc=1x2y', {}],
    ['/records', { headers: { RSC: '1', 'Next-Router-State-Tree': '%5B%5D' } }],
    ['/records', { headers: { rsc: '1' }, mode: 'navigate' }],
    ['/sources/new', { method: 'POST', headers: { 'Next-Action': 'abc' } }],
    ['/sources/new', { method: 'POST', mode: 'navigate' }],
    ['/_next/static/chunks/x.js', { method: 'HEAD' }],
    ['/records', { method: 'DELETE' }],
    ['/_next/image?url=%2Ficon.svg&w=64&q=75', {}],
    ['/favicon.ico', {}],
    ['/sw.js', {}],
    ['/records', {}],
  ];
  for (const [path, init] of untouched) assert.equal(await sw.request(path, init), undefined, `${init?.method ?? 'GET'} ${path} ${JSON.stringify(init)}`);
  assert.equal(JSON.stringify(sw.stored()), before);
});

test('a page goes to the network first and is never stored; when the network fails, the stored offline page answers', async () => {
  let up = true;
  const network = site({ '/records': () => new Response('<h1>All records</h1>'), '/broken': () => new Response('oops', { status: 500 }) });
  const sw = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? network(url, init) : down()));
  await sw.lifecycle('install');
  const before = JSON.stringify(sw.stored());

  assert.equal(await (await sw.request('/records', { mode: 'navigate' }))!.text(), '<h1>All records</h1>');
  // A server error is the server's answer, not a lost connection.
  assert.equal((await sw.request('/broken', { mode: 'navigate' }))!.status, 500);
  up = false;
  const shown = await sw.request('/records?x=1', { mode: 'navigate' });
  assert.match(await shown!.text(), /POII cannot be reached/);
  assert.equal(JSON.stringify(sw.stored()), before, 'no page was stored');
});

test('share links are never stored or answered from a cache: a page there goes to the network only, offline the generic offline page', async () => {
  // /s/<secret> carries a credential (ADR-0016); /sharing lists the owner's links.
  const secret = `poii_shr_${'S'.repeat(43)}`;
  const pages = [`/s/${secret}`, `/s/${secret}?view=1`, '/sharing', '/sharing/0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d'];
  let up = true;
  const network = site(Object.fromEntries(pages.map(path => [path.split('?')[0]!, () => new Response(`<h1>Shared ${secret}</h1>`)])));
  const sw = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? network(url.split('?')[0]!, init) : down()));
  await sw.lifecycle('install');
  const before = JSON.stringify(sw.stored());
  // A copy that got into the cache some other way is never served either.
  const shell = sw.store.get('poii-shell-v1-local')!;
  for (const path of [`/s/${secret}`, `/s/${secret}/picture.png`, '/sharing']) shell.set(`${ORIGIN}${path}`, new Response(`planted ${path}`));

  for (const path of pages) assert.equal(await (await sw.request(path, { mode: 'navigate' }))!.text(), `<h1>Shared ${secret}</h1>`, path);
  // Anything else under them goes to the browser untouched, whatever it looks like.
  for (const path of [`/s/${secret}/picture.png`, `/s/${secret}`, '/s/_next/static/chunks/x.js', '/sharing/icons/icon-192.png', '/sharing']) {
    assert.equal(await sw.request(path), undefined, path);
  }
  up = false;
  for (const path of pages) {
    const text = await (await sw.request(path, { mode: 'navigate' }))!.text();
    assert.match(text, /POII cannot be reached/, path);
    assert.equal(text.includes(secret), false, `${path}: the offline page does not contain the address`);
  }
  for (const path of [`/s/${secret}`, '/sharing']) shell.delete(`${ORIGIN}${path}`);
  shell.delete(`${ORIGIN}/s/${secret}/picture.png`);
  assert.equal(JSON.stringify(sw.stored()), before, 'nothing under a share link was stored');
  assert.equal(Object.values(sw.stored()).flat().some(path => /^\/(s\/|sharing)/.test(path)), false);
});

test("a share link's page registers no worker: its guest is not a member; every other page does", () => {
  for (const path of ['/s/poii_shr_x', '/s', '/s/', '/about']) assert.equal(registersWorker(path), false, path);
  for (const path of ['/', '/start', '/sharing', '/sharing/x', '/sources', '/search', '/settings/people', '/offline', '/signin']) {
    assert.equal(registersWorker(path), true, path);
  }
});

test('the offline page shows no menu', () => {
  assert.equal(showsMenu('/offline'), false);
  for (const path of ['/offlines', '/offline/x', '/start', '/signing']) assert.equal(showsMenu(path), true, path);
  for (const path of ['/signin', '/invitations/poii_inv_x']) assert.equal(showsMenu(path), false, path);
});

test('without a stored offline page, a failed page load is a network error, as without a worker', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, down);
  const shown = await sw.request('/records', { mode: 'navigate' });
  assert.equal(shown!.type, 'error');
});

test("Next's build files come from the cache first; only whole answers are stored", async () => {
  let calls = 0;
  const sw = worker(SERVICE_WORKER_SCRIPT, url => {
    calls++;
    if (url.endsWith('/missing.js')) return new Response('', { status: 404 });
    return new Response(`file ${url}`);
  });
  const first = await sw.request('/_next/static/chunks/page-9a8b.js', { headers: {} });
  assert.equal(await first!.text(), `file ${ORIGIN}/_next/static/chunks/page-9a8b.js`);
  const second = await sw.request('/_next/static/chunks/page-9a8b.js');
  assert.equal(await second!.text(), `file ${ORIGIN}/_next/static/chunks/page-9a8b.js`);
  assert.equal(calls, 1, 'the second answer came from the cache');
  assert.equal((await sw.request('/_next/static/chunks/missing.js'))!.status, 404);
  assert.deepEqual(sw.stored(), { 'poii-shell-v1-local': ['/_next/static/chunks/page-9a8b.js'] });
});

test('the icons and the manifest answer from the cache at once and are refreshed for next time', async () => {
  let version = 1;
  const sw = worker(SERVICE_WORKER_SCRIPT, url => new Response(`v${version} ${url.replace(ORIGIN, '')}`));
  for (const path of ['/icons/icon-192.png', '/icon.svg', '/manifest.webmanifest']) {
    assert.equal(await (await sw.request(path))!.text(), `v1 ${path}`);
    version = 2;
    assert.equal(await (await sw.request(path))!.text(), `v1 ${path}`, 'the stored copy answers');
    assert.equal(await (await sw.request(path))!.text(), `v2 ${path}`, 'refreshed in the background');
    version = 1;
  }
  // With the network gone, the copy stored at install still answers.
  let up = true;
  const installed = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? site()(url, init) : down()));
  await installed.lifecycle('install');
  up = false;
  assert.equal(await (await installed.request('/icons/apple-touch-icon.png'))!.text(), 'file /icons/apple-touch-icon.png');
});

test('the script stays small and hand-written: no imports, no eval, nothing but its own origin', () => {
  assert.doesNotMatch(code, /importScripts|\beval\(|new Function|https?:\/\//);
  // It grew with offline reading (about half of it) and the /api/* route, and is still one file to read top to bottom.
  assert.ok(code.split('\n').length < 410, 'small enough to read in one go');
});

// ----- offline reading ---------------------------------------------------------------------------------------------

const PERSON = 'b'.repeat(32);
const OTHER = 'c'.repeat(32);
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SOURCE = uid(1);
const RECORD = uid(101);
const NONCE = 'bm9uY2Utb2YtdGhlLWNvcHk=';
const SHEET = '/_next/static/css/app-0a1b.css?dpl=abc';
const READING_SHELL = 'poii-shell-v1-local';

function keepMeta(item: string, over: Record<string, unknown> = {}): CopyMeta {
  return { v: 1, keep: true, item, person: PERSON, title: `Title of ${item}`, what: 'conversation', savedAt: '2026-12-03T10:00:00.000Z', digest: `d-${item}`, records: [], sources: [], ...over } as CopyMeta;
}

/**
 * A copy as the server sends it (app/offline/source|record/[id]): Next's scripts, preloads and payload, the
 * stylesheet, a form, the meta, and the page's own policy with its nonce. The payload repeats a meta tag (for someone
 * else): only the real tag may count, and only once the scripts are gone.
 */
function copyPage(meta: CopyMeta | null, body = '<main><h1>The copy</h1><form method="post"><button>Confirm</button></form></main>') {
  const html = [
    '<!DOCTYPE html><html><head>',
    `<link rel="stylesheet" href="${SHEET.replaceAll('&', '&amp;')}" data-precedence="next"/>`,
    '<link rel="preload" as="script" fetchPriority="low" href="/_next/static/chunks/webpack-1e2f.js?dpl=abc"/>',
    '<link rel="modulepreload" href="/_next/static/chunks/x.js"/>',
    '<script src="/_next/static/chunks/main-app-2c3d.js?dpl=abc" async=""></script>',
    meta ? `<meta name="${OFFLINE_META_NAME}" content="${encodeMeta(meta)}"/>` : '',
    '</head><body>',
    body,
    `<script>self.__next_f.push([1,"<meta name=\\"${OFFLINE_META_NAME}\\" content=\\"${encodeMeta({ ...keepMeta(`source:${SOURCE}`), person: OTHER })}\\"/>"])</script>`,
    '</body></html>',
  ].join('');
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'self'; script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'; style-src 'self' 'nonce-${NONCE}'` },
  });
}

type CheckBody = { person: string; items: Array<{ item: string; digest: string; records: string[]; sources: string[] }> };

/** POII with copies at their /offline/… addresses and a check; everything else as site(). */
function readingSite(copies: Record<string, () => Response | Promise<Response>>, check: (body: CheckBody) => Response = () => Response.json({ results: [] })): Network {
  return (url, init) => {
    const path = url.replace(ORIGIN, '');
    if (path === '/offline/check') return check(JSON.parse(String(init.body)) as CheckBody);
    if (copies[path]) return copies[path]!();
    return site()(url, init);
  };
}

const read = (path: string, extra: Record<string, unknown> = {}) => ({ type: 'poii-page', person: PERSON, path, check: false, ...extra });
const copyKeys = (sw: ReturnType<typeof worker>) => (sw.stored()[READING_CACHE] ?? []).filter(path => path.startsWith('/offline/') && path !== STATE_KEY);

test('scripts go from a copy whatever their end tag looks like, including halves that join once a script between them goes', async () => {
  const body = '<main><h1>The copy</h1></main><script>a()</script\t\n bar><scr<script>x()</script>ipt>b()</script ><SCRIPT src="/x.js">';
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`), body) }));
  await sw.lifecycle('install');
  await sw.message(read(`/sources/${SOURCE}/read`));
  const html = await sw.store.get(READING_CACHE)!.get(`${ORIGIN}/offline/source/${SOURCE}`)!.clone().text();
  assert.doesNotMatch(html, /<script|a\(\)|b\(\)|x\(\)/i);
  assert.match(html, /<h1>The copy<\/h1>/);
});

test('a message from another origin is ignored: it neither keeps a copy nor clears one', async () => {
  const elsewhere = 'https://elsewhere.example';
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`)) }));
  await sw.lifecycle('install');
  await sw.message(read(`/sources/${SOURCE}/read`), elsewhere);
  assert.deepEqual(copyKeys(sw), []);
  await sw.message(read(`/sources/${SOURCE}/read`));
  assert.deepEqual(copyKeys(sw), [`/offline/source/${SOURCE}`]);
  await sw.message({ type: 'poii-clear' }, elsewhere);
  assert.deepEqual(copyKeys(sw), [`/offline/source/${SOURCE}`]);
});

test('reading a source or a record keeps the copy the server made: no scripts, a policy that runs none, its stylesheet; offline it answers for that item', async () => {
  let up = true;
  const network = readingSite({
    [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`)),
    [`/offline/record/${RECORD}`]: () => copyPage(keepMeta(`record:${RECORD}`, { what: 'decision' }), '<main><h1>The record copy</h1></main>'),
  });
  const sw = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? network(url, init) : down()));
  await sw.lifecycle('install');
  await sw.message(read(`/sources/${SOURCE}/read`));
  await sw.message(read(`/records/${RECORD}`));

  const asked = sw.fetched.find(f => f.url === `${ORIGIN}/offline/source/${SOURCE}`)!;
  assert.equal(asked.init.credentials, 'same-origin', 'with the session: the copy is the person’s');
  assert.equal(asked.init.redirect, 'error', 'never a page it was sent on to (sign-in, say)');
  assert.deepEqual(sw.stored()[READING_CACHE], [SHEET, STATE_KEY, `/offline/record/${RECORD}`, `/offline/source/${SOURCE}`].sort());
  const kept = sw.copies();
  assert.deepEqual(kept.map(m => m.item), [`record:${RECORD}`, `source:${SOURCE}`], 'newest first');
  assert.deepEqual(kept[1]!.sheets, [SHEET]);
  assert.equal(kept[1]!.person, PERSON);
  assert.ok(kept[1]!.bytes > 0 && kept[1]!.storedAt > 0);
  assert.ok(sw.posted.some(m => (m as { type?: string }).type === 'poii-offline-changed'), 'the pages are told, so lists and marks look again');

  const copy = sw.store.get(READING_CACHE)!.get(`${ORIGIN}/offline/source/${SOURCE}`)!.clone();
  const html = await copy.text();
  assert.doesNotMatch(html, /<script|modulepreload|as="script"/);
  assert.match(html, /<h1>The copy<\/h1>/);
  const policy = copy.headers.get('content-security-policy')!;
  for (const part of ["default-src 'none'", `style-src 'self' 'nonce-${NONCE}'`, "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) assert.ok(policy.includes(part), part);
  assert.doesNotMatch(policy, /script-src|connect-src/, 'no script runs, nothing is fetched but stylesheets and images');

  up = false;
  for (const path of [`/sources/${SOURCE}/read?mark=${uid(7)}`, `/sources/${SOURCE}`]) {
    assert.match(await (await sw.request(path, { mode: 'navigate' }))!.text(), /<h1>The copy<\/h1>/, path);
  }
  assert.match(await (await sw.request(`/records/${RECORD}`, { mode: 'navigate' }))!.text(), /The record copy/);
  assert.match(await (await sw.request(`/records/${uid(102)}`, { mode: 'navigate' }))!.text(), /POII cannot be reached/, 'an item not kept: the offline page');
  // The copy's stylesheet answers from the reading store when the shell (a newer release's) does not have it.
  sw.store.get(READING_SHELL)!.delete(`${ORIGIN}${SHEET}`);
  assert.equal(await (await sw.request(SHEET))!.text(), `file ${SHEET}`);
});

test('nothing is kept that the server did not mark "keep" for this item and this person, nor anything too large', async () => {
  const other = (meta: CopyMeta) => () => copyPage(meta);
  const cases: Array<[string, () => Response | Promise<Response>]> = [
    ['never-send', other({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'never_send' })],
    ['too long', other({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'too_long' })],
    ['unavailable', other({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'unavailable' })],
    ['no meta', () => copyPage(null)],
    ['another item', other(keepMeta(`source:${uid(2)}`))],
    ['another person', other(keepMeta(`source:${SOURCE}`, { person: OTHER }))],
    ['two metas', () => copyPage(keepMeta(`source:${SOURCE}`), `<meta name="${OFFLINE_META_NAME}" content="${encodeMeta(keepMeta(`source:${SOURCE}`))}"/>`)],
    ['an older format', other({ ...keepMeta(`source:${SOURCE}`), v: 2 } as unknown as CopyMeta)],
    ['a server error', () => new Response('oops', { status: 500 })],
    ['not a page', () => Response.json(keepMeta(`source:${SOURCE}`))],
    ['sent to sign-in', () => Promise.reject(new TypeError('redirected'))],
    ['larger than MAX_ITEM_BYTES', () => copyPage(keepMeta(`source:${SOURCE}`), `<p>${'x'.repeat(MAX_ITEM_BYTES)}</p>`)],
  ];
  for (const [name, answer] of cases) {
    const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: answer }));
    await sw.lifecycle('install');
    await sw.message(read(`/sources/${SOURCE}/read`));
    assert.deepEqual(copyKeys(sw), [], name);
    assert.equal((sw.stored()[READING_CACHE] ?? []).some(path => path.startsWith('/_next/')), false, `${name}: no stylesheet either`);
  }
});

test('a copy kept before goes when the server says the item is never-send or too long now, is deleted, or belongs to someone else; not when it cannot say', async () => {
  for (const [name, answer, stays] of [
    ['never-send now', () => copyPage({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'never_send' }), false],
    ['too long now', () => copyPage({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'too_long' }), false],
    ['deleted', () => new Response('gone', { status: 404 }), false],
    ['someone else’s', () => copyPage(keepMeta(`source:${SOURCE}`, { person: OTHER })), false],
    ['the API failed', () => copyPage({ v: 1, keep: false, item: `source:${SOURCE}`, reason: 'unavailable' }), true],
    ['a server error', () => new Response('oops', { status: 503 }), true],
    ['offline', () => down(), true],
  ] as Array<[string, () => Response | Promise<Response>, boolean]>) {
    let later = false;
    const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => (later ? answer() : copyPage(keepMeta(`source:${SOURCE}`))) }));
    await sw.lifecycle('install');
    await sw.message(read(`/sources/${SOURCE}/read`));
    assert.deepEqual(copyKeys(sw), [`/offline/source/${SOURCE}`], name);
    later = true;
    await sw.message(read(`/sources/${SOURCE}`));
    assert.deepEqual(copyKeys(sw), stays ? [`/offline/source/${SOURCE}`] : [], name);
    if (!stays) assert.equal((sw.stored()[READING_CACHE] ?? []).includes(SHEET), false, `${name}: its stylesheet went with it`);
  }
});

test('only a page that shows a source or a record makes a copy, and only when a page says so: never a share link, the API, RSC or a navigation', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`)) }));
  await sw.lifecycle('install');
  const secret = `poii_shr_${'S'.repeat(43)}`;
  for (const path of ['/start', '/sources', '/sources/new', `/sources/${SOURCE}/ai`, `/ai/check/${SOURCE}`, `/ai/sent/${SOURCE}`, `/records/${RECORD}/supersede`, `/records/${RECORD}/read`, '/picture', `/s/${secret}`,
    `/s/${SOURCE}`, `/sharing/${SOURCE}`, `/api/sources/${SOURCE}`, `/offline/source/${SOURCE}`, `/sources/${SOURCE.toUpperCase().replace(/0/g, 'A')}`, '']) {
    await sw.message(read(path));
  }
  for (const data of [
    { ...read(`/sources/${SOURCE}/read`), person: 'nobody' }, { ...read(`/sources/${SOURCE}/read`), person: undefined }, { ...read(`/sources/${SOURCE}/read`), type: 'other' },
    null, 'poii-page', { type: 'poii-page', person: PERSON, path: 42 },
  ]) {
    await sw.message(data);
  }
  // Pages, RSC requests and the API pass by: the worker never keeps a page as it was shown.
  await sw.request(`/sources/${SOURCE}/read`, { mode: 'navigate' });
  assert.equal(await sw.request(`/sources/${SOURCE}/read?_rsc=1`, { headers: { RSC: '1' } }), undefined);
  assert.equal(await sw.request(`/api/sources/${SOURCE}`), undefined);
  assert.equal(sw.fetched.some(f => f.url.includes('/offline/source/')), false, 'no copy was even asked for');
  assert.equal(sw.store.has(READING_CACHE), false);
});

test('the store keeps the newest MAX_ITEMS copies and MAX_STORE_BYTES in all, drops copies older than MAX_AGE_DAYS, and unused stylesheets', async () => {
  const many = Array.from({ length: MAX_ITEMS + 2 }, (_, i) => uid(1000 + i));
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite(Object.fromEntries(many.map(id => [`/offline/source/${id}`, () => copyPage(keepMeta(`source:${id}`))]))));
  await sw.lifecycle('install');
  for (const id of many) await sw.message(read(`/sources/${id}/read`));
  assert.equal(sw.copies().length, MAX_ITEMS);
  assert.deepEqual(sw.copies().map(m => m.item).slice(-1), [`source:${many[2]}`], 'the two read first went');

  // An old copy goes the next time the store is kept in bounds.
  const reading = sw.store.get(READING_CACHE)!;
  const old = sw.copies()[0]!;
  reading.set(`${ORIGIN}/offline/source/${uid(5000)}`, new Response('<h1>old</h1>', {
    headers: { [OFFLINE_HEADER]: encodeMeta({ ...old, item: `source:${uid(5000)}`, storedAt: Date.now() - (MAX_AGE_DAYS + 1) * 86_400_000 }) },
  }));
  await sw.message(read(`/sources/${many[0]}/read`));
  assert.equal(copyKeys(sw).includes(`/offline/source/${uid(5000)}`), false);

  // Bytes: copies of 1.5 MB fill MAX_STORE_BYTES after a few.
  const big = Array.from({ length: 8 }, (_, i) => uid(2000 + i));
  const heavy = worker(SERVICE_WORKER_SCRIPT, readingSite(Object.fromEntries(big.map(id => [`/offline/source/${id}`, () => copyPage(keepMeta(`source:${id}`), `<p>${'y'.repeat(1_500_000)}</p>`)]))));
  await heavy.lifecycle('install');
  for (const id of big) await heavy.message(read(`/sources/${id}/read`));
  const fit = Math.floor(MAX_STORE_BYTES / 1_500_100);
  assert.equal(heavy.copies().length, fit);
  assert.ok(heavy.copies().reduce((sum, m) => sum + m.bytes, 0) <= MAX_STORE_BYTES);
  assert.deepEqual(heavy.copies().map(m => m.item), big.slice(-fit).reverse().map(id => `source:${id}`));
});

test('a full quota pushes out the oldest half and tries once more; failing again, nothing is kept and nothing breaks', async () => {
  const ids = Array.from({ length: 5 }, (_, i) => uid(3000 + i));
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite(Object.fromEntries(ids.map(id => [`/offline/source/${id}`, () => copyPage(keepMeta(`source:${id}`))]))));
  await sw.lifecycle('install');
  for (const id of ids.slice(0, 4)) await sw.message(read(`/sources/${id}/read`));
  sw.quota.refuse = 1;
  await sw.message(read(`/sources/${ids[4]}/read`));
  assert.deepEqual(sw.copies().map(m => m.item), [ids[4], ids[3], ids[2]].map(id => `source:${id}`));
  sw.quota.refuse = 10;
  await sw.message(read(`/sources/${uid(3999)}/read`));
  assert.equal(sw.copies().some(m => m.item === `source:${uid(3999)}`), false);
});

test('signing out clears every copy; a copy being made at that moment is thrown away; the shell, which names no one, stays', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => (release = resolve));
  let slow = false;
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({
    [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`)),
    [`/offline/record/${RECORD}`]: async () => {
      if (slow) await gate;
      return copyPage(keepMeta(`record:${RECORD}`));
    },
  }));
  await sw.lifecycle('install');
  await sw.message(read(`/sources/${SOURCE}/read`));
  assert.equal(sw.copies().length, 1);
  await sw.message({ type: 'poii-clear' });
  assert.equal(sw.store.has(READING_CACHE), false);
  assert.ok(sw.store.has(READING_SHELL), 'the offline page and its files stay');

  slow = true;
  const reading = sw.message(read(`/records/${RECORD}`));
  await new Promise(resolve => setTimeout(resolve, 20));
  const clearing = sw.message({ type: 'poii-clear' });
  release();
  await Promise.all([reading, clearing]);
  assert.equal(sw.store.has(READING_CACHE), false, 'the copy that arrived after the clear was not kept');
});

test('another person signed in: their first page drops the copies of the last one, before anything else', async () => {
  let person = PERSON;
  const sw = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`, { person })) }));
  await sw.lifecycle('install');
  await sw.message(read(`/sources/${SOURCE}/read`));
  assert.equal(sw.copies()[0]!.person, PERSON);
  await sw.message({ ...read('/start'), person: OTHER });
  assert.equal(sw.store.has(READING_CACHE), false, 'nothing of the first person stays');
  person = OTHER;
  await sw.message({ ...read(`/sources/${SOURCE}/read`), person: OTHER });
  assert.deepEqual(sw.copies().map(m => m.person), [OTHER]);
});

test('the check: deleted and withheld copies go, changed ones are made again, the rest stay; nobody or someone else signed in drops everything', async () => {
  const [a, b, c, d] = [uid(4001), uid(4002), uid(4003), uid(4004)];
  let later = false;
  let statuses: Record<string, string> = {};
  let checkStatus = 200;
  const bodies: CheckBody[] = [];
  const network = readingSite(
    {
      [`/offline/source/${a}`]: () => (later ? new Response('gone', { status: 404 }) : copyPage(keepMeta(`source:${a}`))),
      [`/offline/source/${b}`]: () => copyPage(later ? { v: 1, keep: false, item: `source:${b}`, reason: 'never_send' } : keepMeta(`source:${b}`)),
      [`/offline/source/${c}`]: () => copyPage(keepMeta(`source:${c}`, later ? { title: 'Renamed', digest: 'd2' } : {})),
      [`/offline/record/${d}`]: () => copyPage(keepMeta(`record:${d}`, { sources: [a] })),
    },
    body => {
      bodies.push(body);
      return checkStatus === 200 ? Response.json({ results: body.items.map(it => ({ item: it.item, status: statuses[it.item] ?? 'same' })) }) : new Response('', { status: checkStatus });
    },
  );
  const sw = worker(SERVICE_WORKER_SCRIPT, network);
  await sw.lifecycle('install');
  for (const path of [`/sources/${a}/read`, `/sources/${b}/read`, `/sources/${c}/read`, `/records/${d}`]) await sw.message(read(path));
  assert.equal(sw.copies().length, 4);

  later = true;
  statuses = { [`source:${a}`]: 'gone', [`source:${b}`]: 'withheld', [`source:${c}`]: 'changed' };
  bodies.length = 0;
  await sw.message(read('/start', { check: true }));
  const sent = bodies.at(-1)!;
  assert.equal(sent.person, PERSON);
  assert.deepEqual(sent.items.map(it => it.item).sort(), [`record:${d}`, `source:${a}`, `source:${b}`, `source:${c}`].sort());
  assert.deepEqual(sent.items.find(it => it.item === `record:${d}`), { item: `record:${d}`, digest: `d-record:${d}`, records: [], sources: [a] });
  const asked = sw.fetched.filter(f => f.url === `${ORIGIN}/offline/check`).at(-1)!;
  assert.equal(asked.init.method, 'POST');
  assert.equal(asked.init.credentials, 'same-origin');
  assert.deepEqual(sw.copies().map(m => m.item).sort(), [`record:${d}`, `source:${c}`].sort());
  assert.equal(sw.copies().find(m => m.item === `source:${c}`)!.title, 'Renamed', 'made again');

  // At most once a minute unless a page asks (a new load, a deletion, a change).
  const checks = () => sw.fetched.filter(f => f.url === `${ORIGIN}/offline/check`).length;
  const before = checks();
  await sw.message(read('/start'));
  assert.equal(checks(), before);
  await sw.message(read('/sources', { check: true }));
  assert.equal(checks(), before + 1);

  checkStatus = 503;
  await sw.message(read('/start', { check: true }));
  assert.equal(sw.copies().length, 2, 'POII could not say: everything stays');
  for (const status of [401, 409]) {
    later = false;
    await sw.message(read(`/sources/${c}/read`));
    assert.ok(sw.copies().length > 0);
    checkStatus = status;
    await sw.message(read('/start', { check: true }));
    assert.equal(sw.store.has(READING_CACHE), false, `${status}: nobody, or someone else, is signed in`);
    checkStatus = 200;
  }
});

test('a new store format drops the older store when it activates and notes how many it held; a new release keeps the store and its stylesheets', async () => {
  const first = worker(SERVICE_WORKER_SCRIPT, readingSite({ [`/offline/source/${SOURCE}`]: () => copyPage(keepMeta(`source:${SOURCE}`)) }));
  await first.lifecycle('install');
  await first.lifecycle('activate');
  await first.message(read(`/sources/${SOURCE}/read`));

  // The next release: the old shell goes, the reading store stays, and its copy still opens offline, styled.
  const next = worker('/sw.js?release=0123456789ab', down);
  for (const [name, entries] of first.store) next.store.set(name, entries);
  next.store.set('poii-shell-v1-0123456789ab', new Map([[`${ORIGIN}/offline`, new Response('<h1>POII cannot be reached right now.</h1>')]]));
  await next.lifecycle('activate');
  assert.deepEqual([...next.store.keys()].sort(), ['poii-shell-v1-0123456789ab', READING_CACHE].sort());
  assert.match(await (await next.request(`/sources/${SOURCE}/read`, { mode: 'navigate' }))!.text(), /The copy/);
  assert.equal(await (await next.request(SHEET))!.text(), `file ${SHEET}`);

  // A store of an older format: its copies go, and the list will say how many.
  const later = worker(SERVICE_WORKER_SCRIPT, site());
  const older = new Map<string, Response>();
  for (const n of [1, 2]) older.set(`${ORIGIN}/offline/source/${uid(n)}`, new Response('x', { headers: { [OFFLINE_HEADER]: encodeMeta({ ...first.copies()[0]!, item: `source:${uid(n)}` }) } }));
  later.store.set('poii-reading-v0', older);
  await later.lifecycle('install');
  await later.lifecycle('activate');
  assert.equal(later.store.has('poii-reading-v0'), false);
  const state = (await later.store.get(READING_CACHE)!.get(`${ORIGIN}${STATE_KEY}`)!.clone().json()) as { removed: { count: number; at: number } };
  assert.equal(state.removed.count, 2);
});

test('the worker names the same store, keys and limits as src/lib/offline-store.ts', () => {
  const constant = (name: string) => new RegExp(`^const ${name} = ([^;]+);`, 'm').exec(code)?.[1]?.replace(/^'|'$/g, '');
  assert.equal(constant('READING'), READING_CACHE);
  assert.equal(constant('STATE'), STATE_KEY);
  assert.equal(constant('HEADER'), OFFLINE_HEADER);
  assert.equal(constant('META'), OFFLINE_META_NAME);
  assert.equal(Number(constant('MAX_ITEMS')), MAX_ITEMS);
  assert.equal(Number(constant('MAX_ITEM_BYTES')), MAX_ITEM_BYTES);
  assert.equal(Number(constant('MAX_STORE_BYTES')), MAX_STORE_BYTES);
  assert.equal(Number(constant('MAX_AGE_DAYS')), MAX_AGE_DAYS);
});
