// Unit tests of the service worker (public/sw.js, ADR-0015 §10) and the helpers around it. The worker runs in a
// sandbox with a fake network and a fake Cache Storage, so each caching rule is checked on its own: what installing
// stores, what activating drops, and which requests it answers, from where, and what it keeps. The browser suite
// (test/offline.spec.ts) checks the same against the real built app in Chromium.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { showsMenu } from '../src/lib/navigation';
import { isOfflinePage, OFFLINE_PATH } from '../src/lib/offline';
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
  const href = (input: unknown) => new URL(typeof input === 'string' ? input : (input as { url: string }).url, ORIGIN).href;
  const fetchFake = async (input: unknown, init: RequestInit = {}) => {
    const url = href(input);
    fetched.push({ url, init: { ...init, credentials: init.credentials ?? (input as RequestInit | undefined)?.credentials } });
    // A browser's fetch() gives same-origin answers the type "basic"; Node's Response says "default".
    return Object.defineProperty(await network(url, init), 'type', { value: 'basic' });
  };
  const cacheOf = (entries: Map<string, Response>) => ({
    match: async (input: unknown) => entries.get(href(input))?.clone(),
    put: async (input: unknown, response: Response) => void entries.set(href(input), response),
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
  };
  class SandboxRequest extends Request {
    constructor(input: string, init?: RequestInit) {
      super(new URL(input, ORIGIN), init);
    }
  }
  const self = {
    location: new URL(scriptPath, ORIGIN),
    registration: {},
    clients: { claim: async () => undefined },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
  };
  runInNewContext(code, { self, caches, fetch: fetchFake, Request: SandboxRequest, Response, URL, Set, Error, TypeError });

  async function lifecycle(type: 'install' | 'activate') {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ waitUntil: (p: Promise<unknown>) => waits.push(p) } satisfies Event);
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

  /** Every stored URL, by cache name. */
  const stored = () => Object.fromEntries([...store].map(([name, entries]) => [name, [...entries.keys()].map(url => url.replace(ORIGIN, '')).sort()]));
  return { lifecycle, request, stored, fetched, store };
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

const offline = (): Network => () => Promise.reject(new TypeError('Failed to fetch'));

test('the offline page is /offline, with or without a query, and nothing else', () => {
  assert.equal(OFFLINE_PATH, '/offline');
  for (const path of ['/offline', '/offline?x=1', '/offline#top']) assert.equal(isOfflinePage(path), true, path);
  for (const path of [null, undefined, '', '/', '/offline/x', '/offlines', '/start?next=/offline', 'offline']) assert.equal(isOfflinePage(path), false, String(path));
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

test('requests it must not touch go to the browser as they are: other sites, the API, RSC, server actions, every non-GET', async () => {
  const sw = worker(SERVICE_WORKER_SCRIPT, site());
  await sw.lifecycle('install');
  const before = JSON.stringify(sw.stored());
  const untouched: Array<[string, Parameters<typeof sw.request>[1]]> = [
    ['https://elsewhere.example/x.js', {}],
    ['https://elsewhere.example/', { mode: 'navigate' }],
    ['/api/jobs/1', {}],
    ['/api/jobs/1', { mode: 'navigate' }],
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
  const sw = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? network(url, init) : offline()(url, init)));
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
  const sw = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? network(url.split('?')[0]!, init) : offline()(url, init)));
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
  for (const path of ['/s/poii_shr_x', '/s', '/s/']) assert.equal(registersWorker(path), false, path);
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
  const sw = worker(SERVICE_WORKER_SCRIPT, offline());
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
  const installed = worker(SERVICE_WORKER_SCRIPT, (url, init) => (up ? site()(url, init) : offline()(url, init)));
  await installed.lifecycle('install');
  up = false;
  assert.equal(await (await installed.request('/icons/apple-touch-icon.png'))!.text(), 'file /icons/apple-touch-icon.png');
});

test('the script stays small and hand-written: no imports, no eval, nothing but its own origin', () => {
  assert.doesNotMatch(code, /importScripts|\beval\(|new Function|https?:\/\//);
  assert.ok(code.split('\n').length < 150, 'small enough to read in one go');
});
