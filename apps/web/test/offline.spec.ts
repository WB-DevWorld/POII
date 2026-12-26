import type { APIRequestContext, Page } from '@playwright/test';
import type { RecordDetail } from '@poii/contracts';
import { MAX_TEXT_CHARS, READING_CACHE, STATE_KEY } from '../src/lib/offline-store';
import { readerPassageHref } from '../src/lib/offsets';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

// The service worker, the offline page and offline reading (ADR-0015 §10), against the real built web app and API in
// Chromium. The worker registers in a production build; after one visit, every page shows the stored offline page,
// styled, while the browser is offline, and loads normally once it is back. Its shell holds the offline page, Next's
// build files, the icons and the manifest: no other page, no RSC payload, no API answer, nothing that names the
// person, and nothing under a share link (/s/, /sharing). Offline reading adds a second store: a script-free copy of
// each source or record the person read (made by the server at /offline/source|record/<id>), never of a never-send
// one, gone at sign-out and when the item is deleted, listed on /offline. Each rule on its own:
// test/service-worker.test.ts and test/offline-store.test.ts. Without JavaScript the offline page and the copies are
// pages like any other (SCREEN_PAGES: no-script.spec.ts, a11y.spec.ts, screens.spec.ts, caching.spec.ts).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const OFFLINE_HEADING = 'POII cannot be reached right now.';
/** How long the worker may take to fetch and keep a copy after a page is shown. */
const KEEPING = { timeout: 20_000 };
// What the offline mark (app/offline/OfflineMark.tsx) and a copy page refusing an item (CopyParts.tsx) say, word for word.
const MARK_NEVER_SEND = 'Not kept for reading offline: never sent to AI.';
const MARK_TOO_LONG = 'Too long to keep for reading offline.';
const COPY_NEVER_SEND = 'This item is never sent to AI, and what is never sent to AI is never kept on a device either.';
const COPY_TOO_LONG = 'This item is too long to keep on this device.';

/** The copy page of an item refuses it, with the reason in its data and in words, and shows nothing of the item. */
async function refusedCopy(page: Page, path: string, reason: 'never_send' | 'too_long', words: string, word: string) {
  await page.goto(path);
  const refused = page.getByTestId('offline-not-kept');
  await expect(refused, path).toHaveAttribute('data-reason', reason);
  await expect(refused.getByRole('heading', { level: 1 }), path).toHaveText('Not kept for reading offline');
  await expect(refused.locator('p').first(), path).toHaveText(words);
  expect((await page.content()).includes(word), `${path}: nothing of the item`).toBe(false);
}

/** Waits until the service worker controls the page; its script URL and scope. */
async function controlled(page: Page): Promise<{ script: string; scope: string }> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    return { script: registration.active?.scriptURL ?? '', scope: registration.scope };
  });
}

/** The paths in the reading store (copies, their stylesheets, the store's state); empty when there is none. */
async function readingPaths(page: Page): Promise<string[]> {
  return page.evaluate(async name => {
    if (!(await caches.has(name))) return [];
    return (await (await caches.open(name)).keys()).map(request => new URL(request.url).pathname);
  }, READING_CACHE);
}

/** What POII keeps in the browser beyond the shell: reading stores and IndexedDB databases, by name. */
async function deviceStores(page: Page): Promise<{ reading: string[]; databases: string[] }> {
  return page.evaluate(async () => ({
    reading: (await caches.keys()).filter(name => name.startsWith('poii-reading')),
    databases: (await indexedDB.databases()).map(db => db.name ?? '').filter(name => name.startsWith('poii')),
  }));
}

/** Reads an item's page and waits until the worker says it keeps the copy (the page's small mark). */
async function readAndKeep(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByTestId('offline-mark'), path).toHaveAttribute('data-state', 'kept', KEEPING);
}

async function post(request: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as { id: string };
}

/** A source of its own for one test, with a decision quoting one line of it. */
async function sourceWithDecision(request: APIRequestContext, title: string, line: string, { aiAllowed = true } = {}) {
  const content = `${title}\n\nOwner: ${line}\n`;
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content, aiAllowed });
  const startChar = content.indexOf(line);
  const record = await post(request, '/v1/records', {
    kind: 'decision',
    title: `Decided: ${title}`,
    lifecycleStatus: 'decided',
    statedRole: 'owner',
    statementMode: 'quoted',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
  });
  return { sourceId: source.id, recordId: record.id };
}

/** Every URL in the browser's Cache Storage for POII, by cache name. */
async function storedUrls(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map(request => request.url);
    return out;
  });
}

/** What the page frame carries when it is the person's: the menu, their role's capabilities, the AI status. */
const PERSONAL_MARKERS = ['primary-nav', 'manage_tokens', 'ai-pill', 'header-search', 'sign-out'];

test('the service worker script is served outside the proxy, with no-cache and its own policy', async ({ request }) => {
  for (const path of ['/sw.js', '/sw.js?release=0123456789ab']) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(200);
    const headers = response.headers();
    expect(headers['content-type'], path).toMatch(/^application\/javascript\b/);
    expect(headers['cache-control'], path).toBe('no-cache');
    // The proxy would have set the page policy with a nonce: this is next.config.ts's fixed one for the worker.
    expect(headers['content-security-policy'], path).toBe("default-src 'self'; frame-ancestors 'none'");
    expect(headers['x-content-type-options'], path).toBe('nosniff');
    expect(await response.text(), path).toContain("const OFFLINE = '/offline';");
  }
});

test('the offline page names no one: no menu, no AI status, not the owner; shared caches never keep it', async ({ page, request }) => {
  const me = (await (await request.get(`${api}/v1/me`)).json()) as { actor: { displayName: string } };
  const owner = me.actor.displayName.trim();
  expect(owner.length).toBeGreaterThan(0);

  // Fetched as the service worker does, without a cookie.
  const response = await request.get('/offline', { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toBe('private, no-store, max-age=0');
  expect(response.headers()['content-security-policy']).toMatch(/worker-src 'self'/);
  const html = await response.text();
  // A boolean, so a failure never prints the name.
  expect(html.includes(owner), "the owner's display name is not in the offline page").toBe(false);
  for (const marker of PERSONAL_MARKERS) expect(html.includes(marker), `${marker} is not in the offline page`).toBe(false);
  // The same markers are in an ordinary page, so the check above would catch them.
  const home = await (await request.get('/home')).text();
  for (const marker of ['primary-nav', 'manage_tokens', 'ai-pill']) expect(home.includes(marker), `${marker} is in /home`).toBe(true);

  await page.goto('/offline');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OFFLINE_HEADING);
  await expect(page.getByTestId('offline')).toContainText('Nothing was lost');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
  await expect(page.getByTestId('try-again')).toHaveAttribute('href', '');
  await expect(page.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/home');
});

test('the worker registers; offline, every page shows the stored offline page, styled; online again, pages load', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));

  await page.goto('/home');
  const worker = await controlled(page);
  expect(new URL(worker.script).pathname).toBe('/sw.js');
  expect(worker.scope).toBe(new URL('/', baseURL).href);

  // Browse online, with the worker in control: pages, an RSC request and API calls, none of which it may keep, apart
  // from the copy of the source read (offline reading).
  await page.goto(`/sources/${seed.sourceId}/read`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);
  await expect(page.getByTestId('offline-mark')).toHaveAttribute('data-state', 'kept', KEEPING);
  await page.goto('/records');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  const sideRequests = await page.evaluate(async id => {
    const rsc = await fetch(`/sources/${id}?_rsc=offline-check`, { headers: { RSC: '1' } });
    const job = await fetch(`/api/jobs/${crypto.randomUUID()}`);
    return [rsc.status, job.status];
  }, seed.sourceId);
  expect(sideRequests[0]).toBe(200);

  // Offline: any page that is not a kept item, one seen before or not, shows the offline page under its own address.
  // (The source read above is kept for reading offline: the next test.)
  await context.setOffline(true);
  for (const path of ['/picture', `/sources/${seed.sourceId}/ai`, '/records']) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(page.url(), `${path}: the address stays the page asked for`).toBe(new URL(path, baseURL).href);
    await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(OFFLINE_HEADING);
    await expect(page.getByRole('navigation', { name: 'Primary' }), path).toHaveCount(0);
    // Styled: the stored stylesheet applies (the card's border comes from globals.css).
    const card = page.getByTestId('offline');
    expect(await card.evaluate(el => getComputedStyle(el).borderTopStyle), path).toBe('solid');
    expect(await page.evaluate(() => [...document.styleSheets].filter(sheet => sheet.href?.includes('/_next/static/')).length), path).toBeGreaterThan(0);
  }
  expect(problems, 'the stored offline page runs without errors offline').toEqual([]);

  // Back online: "Try again" asks for the same page, which loads.
  await context.setOffline(false);
  await page.getByTestId('try-again').click();
  await expect(page).toHaveURL(new URL('/records', baseURL).href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();

  // The shell holds nothing personal: only the offline page, Next's build files, the icons and the manifest. The
  // reading store beside it holds the copy of the source read, its stylesheet and the store's state, nothing else.
  const stored = await storedUrls(page);
  expect(Object.keys(stored)).toHaveLength(2);
  const shellName = Object.keys(stored).find(name => name !== READING_CACHE) ?? '';
  expect(shellName).toMatch(/^poii-shell-v\d+-(local|[0-9a-f]{12})$/);
  for (const href of stored[READING_CACHE] ?? []) {
    const url = new URL(href);
    const allowed = url.pathname === STATE_KEY || url.pathname === `/offline/source/${seed.sourceId}` || /^\/_next\/static\/.+\.css$/.test(url.pathname);
    expect(allowed, `${url.pathname}: only the copy of what was read, its stylesheet and the state`).toBe(true);
  }
  const urls = (stored[shellName] ?? []).map(href => new URL(href));
  for (const url of urls) {
    const what = url.href;
    expect(url.origin, what).toBe(new URL(baseURL!).origin);
    const allowed =
      (url.pathname === '/offline' && url.search === '') ||
      url.pathname.startsWith('/_next/static/') ||
      url.pathname.startsWith('/icons/') ||
      url.pathname === '/icon.svg' ||
      url.pathname === '/manifest.webmanifest';
    expect(allowed, `${what}: only the offline page, build files, icons and the manifest`).toBe(true);
    expect(url.search, what).not.toContain('_rsc');
    expect(url.pathname, what).not.toMatch(/^\/api\//);
  }
  expect(urls.filter(url => url.pathname === '/offline')).toHaveLength(1);
  expect(urls.some(url => url.pathname.startsWith('/_next/static/') && url.pathname.endsWith('.css')), 'the stylesheet is stored').toBe(true);
  expect(urls.some(url => url.pathname === '/manifest.webmanifest'), 'the manifest is stored').toBe(true);
  expect(urls.some(url => url.pathname.startsWith('/icons/')), 'the icons the page links are stored').toBe(true);

  // The stored copy of the offline page names no one either.
  const me = (await (await page.request.get(`${api}/v1/me`)).json()) as { actor: { displayName: string } };
  const storedPage = await page.evaluate(async () => (await (await caches.match('/offline'))?.text()) ?? '');
  expect(storedPage).toContain(OFFLINE_HEADING.replace('.', ''));
  expect(storedPage.includes(me.actor.displayName.trim()), "the owner's display name is not in the stored page").toBe(false);
  for (const marker of PERSONAL_MARKERS) expect(storedPage.includes(marker), `${marker} is not in the stored page`).toBe(false);
});

test('share links are never stored: online and offline, nothing under /s/ or /sharing reaches the cache, and the offline page shown for one does not contain its address', async ({ page, context }) => {
  // /s/<secret> carries a credential (ADR-0016); /sharing lists the owner's links. A secret of the right shape that
  // names no link: the page answers whatever it answers for an unknown link, which is all this test needs.
  const secret = `poii_shr_${'Q'.repeat(43)}`;
  const paths = [`/s/${secret}`, `/s/${secret}?view=1`, '/sharing'];
  await page.goto('/home');
  await controlled(page);

  for (const path of paths) {
    const response = await page.goto(path);
    expect(response?.status() ?? 0, path).toBeLessThan(500);
  }
  // Fetched by the page as well, with the worker in control.
  await page.evaluate(async address => void (await fetch(address)), `/s/${secret}`);

  await context.setOffline(true);
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(OFFLINE_HEADING);
    expect(new URL(page.url()).pathname, path).toBe(path.split('?')[0]);
    expect((await page.content()).includes(secret), `${path}: the offline page does not contain the address`).toBe(false);
    // Following one of its links passes no address (the secret) on.
    await expect(page.locator('meta[name="referrer"]'), path).toHaveAttribute('content', 'no-referrer');
  }
  await context.setOffline(false);

  const urls = Object.values(await storedUrls(page)).flat().map(href => new URL(href));
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    expect(url.pathname, url.href).not.toMatch(/^\/(s\/|s$|sharing)/);
    expect(url.href.includes(secret), 'no stored address contains the secret').toBe(false);
  }
});

test("a guest opening a share link gets no service worker and nothing in the browser's Cache Storage", async ({ browser, baseURL }) => {
  const guest = await (await browser.newContext({ baseURL })).newPage();
  try {
    await guest.goto(`/s/poii_shr_${'G'.repeat(43)}`);
    await guest.waitForLoadState('networkidle');
    const state = () => guest.evaluate(async () => ({ workers: (await navigator.serviceWorker.getRegistrations()).length, caches: (await caches.keys()).length }));
    expect(await state()).toEqual({ workers: 0, caches: 0 });
    // The same browser registers it on any other page, so the check above would see one.
    await guest.goto('/offline');
    await controlled(guest);
    expect((await state()).workers).toBe(1);
  } finally {
    await guest.context().close();
  }
});

// ----- offline reading (ADR-0015 §10, step 5) ------------------------------------------------------------------------

test('a source and a record read online open offline from the device: script-free copies, styled, that say what they are; /offline lists them', async ({ page, context, baseURL, request }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  // The record's copy cites a text source's passage by its lines, exactly as it always has (ADR-0025 §3 changes only files).
  const decision = (await (await request.get(`${api}/v1/records/${seed.decisionId}`)).json()) as RecordDetail;
  const citedLines = decision.evidence.filter(e => e.available).map(({ locator: { startLine: a, endLine: b } }) => (a === b ? `line ${a}` : `lines ${a}–${b}`));
  expect(citedLines.length, 'the decision quotes a text source').toBeGreaterThan(0);
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto('/home');
  await controlled(page);

  await readAndKeep(page, `/sources/${seed.sourceId}/read`);
  await expect(page.getByTestId('offline-mark')).toContainText('Kept on this device for reading offline');
  await readAndKeep(page, `/records/${seed.decisionId}`);

  // What the device keeps: the server's copy with every script taken out, under a policy that runs none.
  const copies = await page.evaluate(async name => {
    const cache = await caches.open(name);
    const out: Array<{ path: string; policy: string; text: string }> = [];
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname;
      if (!/^\/offline\/(source|record)\//.test(path)) continue;
      const response = (await cache.match(request))!;
      out.push({ path, policy: response.headers.get('content-security-policy') ?? '', text: await response.text() });
    }
    return out;
  }, READING_CACHE);
  expect(copies.map(copy => copy.path).sort()).toEqual([`/offline/record/${seed.decisionId}`, `/offline/source/${seed.sourceId}`].sort());
  for (const copy of copies) {
    expect(copy.text, copy.path).not.toMatch(/<script\b/i);
    expect(copy.policy, copy.path).toMatch(/^default-src 'none'; style-src 'self' 'nonce-[^']+'; /);
    expect(copy.policy, copy.path).not.toContain('script-src');
  }

  await context.setOffline(true);
  // Both addresses of the source open its copy, under their own address.
  for (const path of [`/sources/${seed.sourceId}/read`, `/sources/${seed.sourceId}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    expect(page.url(), path).toBe(new URL(path, baseURL).href);
    await expect(page.getByTestId('offline-copy'), path).toHaveAttribute('data-item', `source:${seed.sourceId}`);
    await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(seed.sourceTitle);
    await expect(page.getByTestId('offline-copy-notice'), path).toContainText('Copy kept on this device');
    await expect(page.getByTestId('offline-text'), path).toContainText('We keep the weekly delivery on Tuesdays.');
    await expect(page.getByTestId('offline-copy-mark').first(), path).toContainText('Weekly delivery on Tuesdays');
    // ADR-0023 §6: a mark leads with its words; its kind comes after, as a tag.
    expect(await page.getByTestId('offline-copy-mark').first().evaluate(mark => {
      const title = [...mark.querySelectorAll('strong')][1];
      const kind = mark.querySelector('[data-testid="record-kind"]');
      return !!title && !!kind && (title.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    }), `${path}: the title comes before the kind`).toBe(true);
    await expect(page.getByRole('navigation', { name: 'Primary' }), path).toHaveCount(0);
    expect(await page.evaluate(() => document.scripts.length), `${path}: no script`).toBe(0);
    // Styled: the stylesheet kept with the copy applies (the notice's border comes from globals.css).
    expect(await page.getByTestId('offline-copy-notice').evaluate(el => getComputedStyle(el).borderLeftStyle), path).toBe('solid');
  }
  await page.goto(`/records/${seed.decisionId}`);
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `record:${seed.decisionId}`);
  await expect(page.getByTestId('record-title')).toContainText('Weekly delivery on Tuesdays');
  await expect(page.getByTestId('offline-evidence')).toContainText('We keep the weekly delivery on Tuesdays.');
  await expect(page.getByTestId('offline-evidence-where')).toHaveText(citedLines);
  // ADR-0023 §6: a quoted passage leads with its words, and a line of the history with when it happened.
  expect(await page.getByTestId('offline-evidence').locator('li').first().evaluate(li => li.firstElementChild?.tagName)).toBe('BLOCKQUOTE');
  await expect(page.getByTestId('offline-history').locator('thead th').first()).toHaveText('When');
  // A quoted passage links to that passage in the Reader, as the record page links it (a text source's too). Offline
  // the worker matches the path, not the query: the link opens the source's kept copy, under the passage's own address.
  const quoted = decision.evidence.find(e => e.available)!;
  expect(quoted.sourceId, 'the decision quotes the source kept here').toBe(seed.sourceId);
  const passageHref = readerPassageHref(seed.sourceId, quoted.revisionId ?? quoted.locator.revisionId, quoted.locator.startChar, quoted.locator.endChar);
  await expect(page.getByTestId('offline-evidence-link').first()).toHaveAttribute('href', passageHref);
  await page.getByTestId('offline-evidence-link').first().click();
  await expect(page).toHaveURL(new URL(passageHref, baseURL).href);
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `source:${seed.sourceId}`);
  // The Reader's address of a passage at the locator's revision: offline, the same kept copy; for a source not kept,
  // the offline page.
  await page.goto(readerPassageHref(seed.sourceId, quoted.locator.revisionId, quoted.locator.startChar, quoted.locator.endChar));
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `source:${seed.sourceId}`);
  await page.goto(readerPassageHref(seed.linkedSourceId, null, 0, 4));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OFFLINE_HEADING);

  // A page never read is not there: the offline page.
  await page.goto(`/records/${seed.candidateId}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OFFLINE_HEADING);

  // The offline page lists what is kept, newest first, and opens it.
  await page.goto('/offline');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OFFLINE_HEADING);
  const items = page.getByTestId('offline-list-item');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toHaveAttribute('data-item', `record:${seed.decisionId}`);
  await expect(items.nth(1)).toHaveAttribute('data-item', `source:${seed.sourceId}`);
  await items.nth(1).getByRole('link').click();
  await expect(page).toHaveURL(new URL(`/sources/${seed.sourceId}/read`, baseURL).href);
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `source:${seed.sourceId}`);
  expect(problems, 'offline, the copies and the offline page run without errors').toEqual([]);

  // Online again, the page itself.
  await context.setOffline(false);
  await page.goto(`/sources/${seed.sourceId}/read`);
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByTestId('offline-copy')).toHaveCount(0);
});

test('never-send material is never kept: its pages say so, offline it is not there, and a source turned never-send leaves the device', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  const word = `neversend${Date.now().toString(36)}`;
  const secret = await sourceWithDecision(request, `Board minutes ${word}`, `The acquisition talks continue (${word}).`, { aiAllowed: false });
  const later = await sourceWithDecision(request, `Supplier call ${word}`, `We change the supplier in March (${word}).`);

  // The server says "not kept" for both, and shows nothing of either: the worker has nothing to keep.
  for (const path of [`/offline/source/${secret.sourceId}`, `/offline/record/${secret.recordId}`]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    const html = await response.text();
    expect(html, path).toContain('data-reason="never_send"');
    expect(html.includes(word), `${path}: nothing of the item`).toBe(false);
  }
  // In words: the copy pages refuse both for the reason the marks give below.
  await refusedCopy(page, `/offline/source/${secret.sourceId}`, 'never_send', COPY_NEVER_SEND, word);
  await refusedCopy(page, `/offline/record/${secret.recordId}`, 'never_send', COPY_NEVER_SEND, word);

  await page.goto('/home');
  await controlled(page);
  await page.goto(`/sources/${secret.sourceId}/read`);
  await expect(page.getByTestId('offline-mark')).toHaveAttribute('data-state', 'never-send');
  await expect(page.getByTestId('offline-mark')).toHaveText(MARK_NEVER_SEND);
  // A record quoting it inherits never-send, and its page says so in the same words.
  await page.goto(`/records/${secret.recordId}`);
  await expect(page.getByTestId('offline-mark')).toHaveAttribute('data-state', 'never-send');
  await expect(page.getByTestId('offline-mark')).toHaveText(MARK_NEVER_SEND);
  // Read last: once its copy is there, the worker has dealt with the pages before it (it works one at a time).
  await readAndKeep(page, `/sources/${later.sourceId}/read`);
  await readAndKeep(page, `/sources/${seed.sourceId}/read`);
  const paths = await readingPaths(page);
  expect(paths).toContain(`/offline/source/${later.sourceId}`);
  expect(paths.filter(path => path.includes(secret.sourceId) || path.includes(secret.recordId))).toEqual([]);
  const stored = await page.evaluate(async () => {
    const texts: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) if (!new URL(request.url).pathname.startsWith('/_next/static/')) texts.push(await (await cache.match(request))!.text());
    }
    return texts;
  });
  expect(stored.some(text => text.includes(`Board minutes ${word}`)), 'nothing stored names the never-send source').toBe(false);

  // Turned never-send elsewhere (here: through the API): its copy goes when POII next loads, and no new one is made.
  const patched = await request.patch(`${api}/v1/sources/${later.sourceId}`, { data: { aiAllowed: false } });
  expect(patched.ok()).toBe(true);
  await page.goto('/home');
  await expect.poll(() => readingPaths(page), KEEPING).not.toContain(`/offline/source/${later.sourceId}`);
  expect(await readingPaths(page)).toContain(`/offline/source/${seed.sourceId}`);

  await context.setOffline(true);
  for (const path of [`/sources/${secret.sourceId}/read`, `/records/${secret.recordId}`, `/sources/${later.sourceId}/read`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(OFFLINE_HEADING);
    await expect(page.getByTestId('offline-copy'), path).toHaveCount(0);
    expect((await page.content()).includes(word), `${path}: nothing of it`).toBe(false);
  }
  await context.setOffline(false);
});

test('a source whose text is too long to keep says so on its Reader, and its copy page refuses it for the same reason', async ({ page, request }) => {
  test.setTimeout(120_000);
  const word = `toolong${Date.now().toString(36)}`;
  // One request: a pasted text just over MAX_TEXT_CHARS, in paragraphs of about a thousand characters.
  const paragraph = `${'A long paste, written for the offline limit and nothing else. '.repeat(16)}\n\n`;
  const content = `Long notes ${word}\n\n${paragraph.repeat(Math.ceil(MAX_TEXT_CHARS / paragraph.length) + 1)}`;
  expect(content.length).toBeGreaterThan(MAX_TEXT_CHARS);
  const source = await post(request, '/v1/sources', { title: `Long notes ${word}`, kind: 'paste', content });
  try {
    await refusedCopy(page, `/offline/source/${source.id}`, 'too_long', COPY_TOO_LONG, word);
    await page.goto(`/sources/${source.id}/read`);
    await expect(page.getByTestId('offline-mark')).toHaveAttribute('data-state', 'too-long');
    await expect(page.getByTestId('offline-mark')).toHaveText(MARK_TOO_LONG);
  } finally {
    // A text this long is not left for the specs after this one.
    const deleted = await request.delete(`${api}/v1/sources/${source.id}`, { data: {} });
    expect(deleted.ok(), await deleted.text()).toBe(true);
  }
});

test('after signing out nothing stays on the device: no copy, no reading store, no database; offline, nothing read before opens', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  // Under local-owner nobody signs in. A session cookie (which local-owner ignores) makes the menu offer "Sign out",
  // and its action is the real one: it drops the cookie and ends on /signin?signedOut=1, as a sign-out under
  // local-signin does (signin.spec.ts).
  await context.addCookies([{ name: 'poii_session', value: 'offline-spec', url: baseURL! }]);
  await page.goto('/home');
  await controlled(page);
  await readAndKeep(page, `/sources/${seed.sourceId}/read`);
  await readAndKeep(page, `/records/${seed.decisionId}`);
  // A database of POII's, as typed drafts will keep one (a later step): it goes too.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('poii-drafts-check', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('drafts');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const write = db.transaction('drafts', 'readwrite');
          write.objectStore('drafts').put('A draft typed before signing out', 'one');
          write.oncomplete = () => {
            db.close();
            resolve();
          };
          write.onerror = () => reject(write.error);
        };
      }),
  );
  expect(await deviceStores(page)).toEqual({ reading: [READING_CACHE], databases: ['poii-drafts-check'] });

  await openPersonMenu(page); // Sign out is under the person's name
  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/signin\?signedOut=1$/);
  await expect(page.getByTestId('notice')).toHaveText('Signed out.');
  await expect.poll(() => deviceStores(page), KEEPING).toEqual({ reading: [], databases: [] });

  await context.setOffline(true);
  for (const path of [`/sources/${seed.sourceId}/read`, `/records/${seed.decisionId}`]) {
    // Clear-Site-Data may have removed the worker as well: then the browser shows its own error page, empty too.
    const shown = await page.goto(path).then(
      () => true,
      () => false,
    );
    if (!shown) continue;
    await expect(page.getByRole('heading', { level: 1 }), path).toHaveText(OFFLINE_HEADING);
    await expect(page.getByTestId('offline-copy'), path).toHaveCount(0);
    expect((await page.content()).includes(seed.sourceTitle), `${path}: nothing of what was read`).toBe(false);
  }
  await context.setOffline(false);
});

test('the sign-in page after a sign-out tells the browser to clear what POII stored, only when POII itself led there', async ({ request }) => {
  const cases = [
    { path: '/signin?signedOut=1', site: 'same-origin', clears: true },
    { path: '/signin?signedOut=all', site: 'same-origin', clears: true },
    { path: '/signin?signedOut=accesslobby', site: 'same-origin', clears: true },
    // A link from another site, or an address typed in: the page still clears the reading store, the header does not.
    { path: '/signin?signedOut=1', site: 'cross-site', clears: false },
    { path: '/signin?signedOut=1', site: 'none', clears: false },
    { path: '/signin', site: 'same-origin', clears: false },
    { path: '/home?signedOut=1', site: 'same-origin', clears: false },
  ];
  for (const { path, site, clears } of cases) {
    const response = await request.get(path, { headers: { 'sec-fetch-site': site }, maxRedirects: 0 });
    expect(response.status(), `${path} (${site})`).toBe(200);
    expect(response.headers()['clear-site-data'], `${path} (${site})`).toBe(clears ? '"storage"' : undefined);
  }
});

test('a deleted item leaves the device: at once when deleted here, and when POII next loads when deleted elsewhere', async ({ page, request }) => {
  test.setTimeout(120_000);
  const word = `deletecheck${Date.now().toString(36)}`;
  const here = await sourceWithDecision(request, `Deleted here ${word}`, `This source is deleted on this device (${word}).`);
  const elsewhere = await sourceWithDecision(request, `Deleted elsewhere ${word}`, `This source is deleted on another device (${word}).`);
  await page.goto('/home');
  await controlled(page);
  for (const id of [here.sourceId, elsewhere.sourceId]) await readAndKeep(page, `/sources/${id}/read`);
  await page.goto('/offline');
  await expect(page.getByTestId('offline-list-item')).toHaveCount(2);

  // Deleted on this device: the page the deletion leads to has the worker check at once.
  await page.goto(`/sources/${here.sourceId}/read?panel=details`);
  await page.getByTestId('details-delete-fold').locator('summary').click();
  await page.getByLabel('I understand that derived evidence becomes unavailable').check();
  await page.getByRole('button', { name: 'Delete source' }).click();
  await expect(page).toHaveURL(/\/files\?notice=deleted$/);
  await expect.poll(() => readingPaths(page), KEEPING).not.toContain(`/offline/source/${here.sourceId}`);
  expect(await readingPaths(page)).toContain(`/offline/source/${elsewhere.sourceId}`);

  // Deleted elsewhere (another device; here through the API): gone once POII loads on this device again.
  const deleted = await request.delete(`${api}/v1/sources/${elsewhere.sourceId}`, { data: {} });
  expect(deleted.ok()).toBe(true);
  await page.goto('/home');
  await expect.poll(() => readingPaths(page), KEEPING).not.toContain(`/offline/source/${elsewhere.sourceId}`);

  await page.goto('/offline');
  await expect(page.getByTestId('offline-list-empty')).toBeVisible();
  await expect(page.getByTestId('offline-list-item')).toHaveCount(0);
});

test('the check answers only for the person signed in, and is never stored', async ({ page, request }) => {
  const seed = await screenSeed();
  await page.goto('/home');
  await controlled(page);
  await readAndKeep(page, `/sources/${seed.sourceId}/read`);
  // The store's state names whose copies it holds (a hash of the workspace and the person: lib/offline-person.ts).
  const person = await page.evaluate(
    async ([name, key]) => ((await (await caches.match(key!, { cacheName: name! }))!.json()) as { person: string }).person,
    [READING_CACHE, STATE_KEY],
  );
  expect(person).toMatch(/^[0-9a-f]{32}$/);
  const missing = crypto.randomUUID();
  const items = [
    { item: `source:${seed.sourceId}`, digest: 'an older copy', records: [], sources: [] },
    { item: `record:${missing}`, digest: 'a copy', records: [], sources: [] },
  ];
  const answer = await request.post('/offline/check', { data: { person, items } });
  expect(answer.status()).toBe(200);
  expect(answer.headers()['cache-control']).toBe('private, no-store, max-age=0');
  expect(await answer.json()).toEqual({
    results: [
      { item: `source:${seed.sourceId}`, status: 'changed' },
      { item: `record:${missing}`, status: 'gone' },
    ],
  });
  // Someone else's store: the worker drops it.
  const other = await request.post('/offline/check', { data: { person: 'c'.repeat(32), items } });
  expect(other.status()).toBe(409);
  expect(await other.json()).toEqual({ error: 'other_person' });
  expect((await request.post('/offline/check', { data: { person, items: 'all' } })).status()).toBe(400);
  // From another site: refused before it is read.
  expect((await request.post('/offline/check', { data: { person, items }, headers: { 'sec-fetch-site': 'cross-site' } })).status()).toBe(403);
});

test('someone else signed in on this device: the worker drops what the last person kept', async ({ page }) => {
  const seed = await screenSeed();
  await page.goto('/home');
  await controlled(page);
  await readAndKeep(page, `/sources/${seed.sourceId}/read`);
  // What every page tells the worker (lib/service-worker.ts pageMessage), with another person's key.
  await page.evaluate(() => navigator.serviceWorker.controller!.postMessage({ type: 'poii-page', person: 'c'.repeat(32), path: '/home', check: false }));
  await expect.poll(() => readingPaths(page), KEEPING).toEqual([]);
});

test('offline, a page says so and sends no form: changes need a connection', async ({ page, context }) => {
  await page.goto('/home');
  await controlled(page);
  await page.goto('/sources/new');
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  await context.setOffline(true);
  await expect(page.getByTestId('offline-banner')).toContainText('This device is offline. Changes need a connection to POII.');
  await page.getByLabel('Title').fill('Typed while offline');
  await page.getByRole('button', { name: 'Save source' }).click();
  await expect(page.getByTestId('offline-banner')).toContainText('Not sent: changes need a connection to POII.');
  await expect(page).toHaveURL(/\/sources\/new$/);
  await context.setOffline(false);
  await expect(page.getByTestId('offline-banner')).toHaveCount(0);
});
