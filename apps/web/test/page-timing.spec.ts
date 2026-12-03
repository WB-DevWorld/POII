// Real-user page timing in Chromium against the built app, service worker and all (ADR-0015 Targets, page speed;
// lib/page-timing.ts): a page a signed-in person leaves by a link, or hides, sends one report to POII's own origin,
// under the page policy, holding the route template, the device class and numbers only, and the web app and the API
// take it; a page without the menu and a page without JavaScript send nothing; the route handler refuses what is not
// a report of one of POII's pages. The arithmetic is unit-tested in page-timing.test.ts, the API side in
// apps/api/test/page-timing.api.test.ts.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

const ENDPOINT = '/api/page-timing';
const isReport = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === ENDPOINT;
const KEYS = new Set(['route', 'device', 'lcpMs', 'inpMs', 'cls']);
const COPIES = 'page-timing-spec';

/**
 * Playwright shows a beacon's request but not its body. So each body the page's script hands to sendBeacon is also
 * kept in sessionStorage, which outlives the page within the tab: the page left by a link is read on the next one.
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
 * Opens `path`, waits until the page's script has run, presses a key (an interaction), and leaves by the menu.
 * Returns the request seen and the body sent.
 */
async function visitAndLeave(page: Page, path: string): Promise<{ request: Request; raw: string }> {
  await copyReports(page.context());
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await page.keyboard.press('Shift');
  const sent = page.waitForRequest(isReport, { timeout: 15_000 });
  await page.getByTestId('primary-nav').locator('a[href="/files"]:visible').click();
  const request = await sent;
  await page.waitForURL('**/files');
  const bodies = await reportsSent(page);
  expect(bodies, 'one report for the page left').toHaveLength(1);
  return { request, raw: bodies[0]! };
}

test('leaving a page sends one report: its route template, the device class and numbers, nothing of the address', async ({ page }) => {
  const seed = await screenSeed();
  const { request, raw } = await visitAndLeave(page, `/sources/${seed.sourceId}/read`);
  const body = JSON.parse(raw) as Record<string, unknown>;
  expect(Object.keys(body).every(key => KEYS.has(key)), raw).toBe(true);
  expect(body.route).toBe('/sources/[id]/read');
  expect(body.device).toBe('desktop');
  expect(typeof body.lcpMs).toBe('number');
  expect(body.lcpMs as number).toBeGreaterThan(0);
  expect(typeof body.cls).toBe('number');
  if ('inpMs' in body) expect(typeof body.inpMs).toBe('number');
  for (const secret of [seed.sourceId, seed.sourceTitle, seed.word, 'Mozilla', '127.0.0.1']) expect(raw).not.toContain(secret);
  expect(request.headers()['content-type']).toMatch(/^application\/json/);
  const response = await request.response();
  expect(response?.status(), 'the web app and the API took it').toBe(204);
});

test('a phone-sized page reports device phone', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const { raw } = await visitAndLeave(page, '/start');
  expect(JSON.parse(raw)).toMatchObject({ route: '/start', device: 'phone' });
  await context.close();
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
  expect((await (await sent).response())?.status()).toBe(204);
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
  expect(taken.status()).toBe(204);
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
