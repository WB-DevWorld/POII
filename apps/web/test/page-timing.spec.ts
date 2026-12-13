// Real-user page timing in Chromium against the built app, service worker and all (ADR-0015 Targets, page speed;
// lib/page-timing.ts): a page a signed-in person leaves (a link, the back button) or hides sends one report to POII's
// own origin as it goes, under the page policy, holding the route template, the device class and numbers only, and
// the web app and the API take it, the service worker controlling the page (its static route sends /api/* past it,
// public/sw.js); a page without the menu and a page without JavaScript send nothing; the route handler refuses what
// is not a report of one of POII's pages. The arithmetic is unit-tested in page-timing.test.ts, the API side in
// apps/api/test/page-timing.api.test.ts.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { openMenu } from './menu';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

const ENDPOINT = '/api/page-timing';
const isReport = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === ENDPOINT;
const KEYS = new Set(['route', 'device', 'lcpMs', 'inpMs', 'cls']);
const COPIES = 'page-timing-spec';
/**
 * The answers to a report the web app has checked and passed on: 204 when the API records it, 429 when the API refuses
 * it under the per-person limit (more than 60 a minute). The whole browser suite runs as one person and every page it
 * leaves sends a report, so whether a given minute is past the limit depends on the tests before; the limit itself has
 * its own API test (apps/api/test/page-timing.api.test.ts).
 */
const TAKEN = [204, 429];

const API = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;

/**
 * Playwright shows no beacon's body, nor any request a page sends as it unloads (neither do DevTools). So each body
 * the page's script hands to sendBeacon is also kept in sessionStorage, which outlives the page within the tab: the
 * page left is read on the next one. Whether a report arrived is counted at the API (recorded, below).
 */
async function copyReports(context: BrowserContext) {
  await context.addInitScript(key => {
    const parts = new WeakMap<Blob, BlobPart[]>();
    const NativeBlob = window.Blob;
    window.Blob = class extends NativeBlob {
      constructor(blobParts?: BlobPart[], options?: BlobPropertyBag) {
        super(blobParts, options);
        if (blobParts) parts.set(this, blobParts);
      }
    };
    const send = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      const body = data instanceof NativeBlob ? parts.get(data)?.map(String).join('') : undefined;
      if (body !== undefined && new URL(String(url), location.href).pathname === '/api/page-timing') {
        sessionStorage.setItem(key, JSON.stringify([...(JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[]), body]));
      }
      return send(url, data);
    };
  }, COPIES);
}
const reportsSent = (page: Page) => page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[], COPIES);

/**
 * How many reports reached the API, from its GET /metrics with the per-run token playwright.config.ts sets. A report
 * counts only once the web app has checked it (JSON of one of POII's pages) and the API has taken it in: recorded, or
 * refused by the per-person limit (`rate_limited`, more than 60 a minute). The whole browser suite runs as one person
 * and, since every report now reaches the API, can pass that limit within a minute; the limit has its own API test.
 */
async function recorded(): Promise<number> {
  const response = await metrics();
  expect(response.status, 'GET /metrics answers with the token playwright.config.ts sets').toBe(200);
  return (await response.text()).split('\n')
    .filter(line => line.startsWith('poii_web_vitals_reports_total{') && /outcome="(recorded|rate_limited)"/.test(line))
    .reduce((sum, line) => sum + Number(line.trim().split(/\s+/).pop()), 0);
}

async function metrics(): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(`${API}/metrics`, { headers: { authorization: `Bearer ${process.env.POII_METRICS_TOKEN ?? ''}` } });
    } catch (error) {
      if (attempt >= 3) throw error; // A keep-alive connection the API had just closed: once more.
    }
  }
}

/** Leaves the page with `leave` and waits until the API has taken in one report more than before. */
async function leaveAndArrive(leave: () => Promise<unknown>, what: string) {
  const before = await recorded();
  await leave();
  await expect.poll(recorded, { message: `the web app and the API took the report of ${what}`, timeout: 10_000 }).toBeGreaterThan(before);
}

/** Waits until POII's service worker controls the page, as it does for a signed-in person after the first load. */
async function controlledByTheWorker(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });
}

/**
 * Opens `path`, waits until the page's script has run and the service worker controls it, presses a key (an
 * interaction), and leaves by the menu: the report goes as the page unloads, and arrives. Returns the body sent.
 */
async function visitAndLeave(page: Page, path: string): Promise<string> {
  await copyReports(page.context());
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await controlledByTheWorker(page);
  await page.keyboard.press('Shift');
  // On a phone the menu's links are in its drawer: the menu button first, as a person would.
  await openMenu(page);
  await leaveAndArrive(async () => {
    await page.getByTestId('primary-nav').locator('a[href="/files"]:visible').click();
    await page.waitForURL('**/files');
  }, `the page left by a link (${path})`);
  const bodies = await reportsSent(page);
  expect(bodies, 'one report for the page left').toHaveLength(1);
  return bodies[0]!;
}

test('leaving a page sends one report: its route template, the device class and numbers, nothing of the address', async ({ page }) => {
  const seed = await screenSeed();
  const raw = await visitAndLeave(page, `/sources/${seed.sourceId}/read`);
  const body = JSON.parse(raw) as Record<string, unknown>;
  expect(Object.keys(body).every(key => KEYS.has(key)), raw).toBe(true);
  expect(body.route).toBe('/sources/[id]/read');
  expect(body.device).toBe('desktop');
  expect(typeof body.lcpMs).toBe('number');
  expect(body.lcpMs as number).toBeGreaterThan(0);
  expect(typeof body.cls).toBe('number');
  if ('inpMs' in body) expect(typeof body.inpMs).toBe('number');
  for (const secret of [seed.sourceId, seed.sourceTitle, seed.word, 'Mozilla', '127.0.0.1']) expect(raw).not.toContain(secret);
});

test('a phone-sized page reports device phone', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const raw = await visitAndLeave(page, '/start');
  expect(JSON.parse(raw)).toMatchObject({ route: '/start', device: 'phone' });
  await context.close();
});

test('a page left by the back button is reported as it unloads, and the click that leaves a page counts in INP', async ({ page }) => {
  await copyReports(page.context());
  await page.goto('/records');
  await page.waitForLoadState('networkidle');
  await controlledByTheWorker(page);
  // The page's own work on the click that leaves takes 150 ms: an interaction that slow must show in INP.
  const link = page.getByTestId('primary-nav').locator('a[href="/files"]:visible');
  await link.evaluate(a => a.addEventListener('click', () => {
    const end = performance.now() + 150;
    while (performance.now() < end) { /* busy */ }
  }));
  await leaveAndArrive(async () => {
    await link.click();
    await page.waitForURL('**/files');
  }, 'the page left by a slow click');
  await page.waitForLoadState('networkidle');
  await leaveAndArrive(async () => {
    await page.goBack();
    await page.waitForURL('**/records');
  }, 'the page left by the back button');
  const bodies = (await reportsSent(page)).map(body => JSON.parse(body) as Record<string, unknown>);
  expect(bodies.map(body => body.route)).toEqual(['/records', '/files']);
  expect(bodies[0]!.inpMs as number, 'the slow click that left /records').toBeGreaterThanOrEqual(150);
});

test('a page that is hidden (another tab, the home screen) is reported then, once', async ({ page }) => {
  await copyReports(page.context());
  await page.goto('/records');
  await page.waitForLoadState('networkidle');
  const sent = page.waitForRequest(isReport, { timeout: 15_000 });
  const hide = () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  await page.evaluate(hide);
  expect(TAKEN, 'the web app passed the report on').toContain((await (await sent).response())?.status());
  await page.evaluate(hide);
  await page.waitForTimeout(500);
  const bodies = await reportsSent(page);
  expect(bodies, 'hidden again: nothing more').toHaveLength(1);
  expect(JSON.parse(bodies[0]!)).toMatchObject({ route: '/records', device: 'desktop' });
});

test('nothing is sent from a page without the menu, nor from any page without JavaScript', async ({ page, browser, baseURL }) => {
  const reports: string[] = [];
  page.on('request', request => { if (isReport(request)) reports.push(request.postData() ?? ''); });
  await page.goto('/offline');
  await page.waitForLoadState('networkidle');
  await page.goto('/glossary');
  await page.waitForLoadState('networkidle');
  expect(reports, 'the offline page has no menu and sends nothing').toEqual([]);

  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  const noScript = await context.newPage();
  const sent: string[] = [];
  noScript.on('request', request => { if (isReport(request)) sent.push(request.url()); });
  await noScript.goto('/start');
  await noScript.goto('/records');
  await noScript.goto('/glossary');
  expect(sent).toEqual([]);
  await context.close();
});

test('the route handler takes a report of one of POII\'s pages and refuses anything else, never cached', async ({ request }) => {
  const good = { route: '/sources/[id]/read', device: 'phone', lcpMs: 1500, cls: 0.02 };
  const taken = await request.post(ENDPOINT, { data: good });
  expect(TAKEN, 'the web app passed the report on').toContain(taken.status());
  expect(taken.headers()['cache-control']).toContain('no-store');

  const refusals: Array<[unknown, number]> = [
    [{ ...good, route: '/sources/0b6f3c2e-6d1a-4c55-9a52-1c2d3e4f5a6b/read' }, 400],
    [{ ...good, route: '/signin' }, 400],
    [{ ...good, url: 'http://127.0.0.1/sources/1' }, 400],
    [{ ...good, pad: 'x'.repeat(2000) }, 413],
  ];
  for (const [data, status] of refusals) {
    const answer = await request.post(ENDPOINT, { data });
    expect(answer.status(), JSON.stringify(data).slice(0, 80)).toBe(status);
    expect(answer.headers()['cache-control']).toContain('no-store');
    expect((await answer.json()).requestId, 'every refusal carries a request id').toMatch(/^[0-9a-f-]{36}$/);
  }
  const text = await request.post(ENDPOINT, { data: JSON.stringify(good), headers: { 'content-type': 'text/plain' } });
  expect(text.status()).toBe(415);
  // From another site the proxy refuses it before the route handler runs (ADR-0009).
  const crossSite = await request.post(ENDPOINT, { data: good, headers: { 'sec-fetch-site': 'cross-site' } });
  expect(crossSite.status()).toBe(403);
});
