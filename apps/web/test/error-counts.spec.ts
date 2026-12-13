// Error counts (ADR-0015 Targets, errors: under 0.5% of requests fail on POII's side) in Chromium against the built
// app: an error thrown in a signed-in person's page, an unhandled rejection, and the error page after a form whose
// post never reached POII are each sent once to POII's own origin as a route template and a kind, and counted on the
// API's /metrics; a server error of the web app is counted by the web server itself; nothing private is sent or
// counted (no message, no address or query, no id, no title, no user agent); a page without the menu sends nothing; the
// route handler refuses anything else. Unit tests: error-tracking-counts.test.ts; the API: web-errors.api.test.ts.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

const ENDPOINT = '/api/web-errors';
const API = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
// The middle part is not hexadecimal on purpose: request, event and trace ids are hex, and a hex canary turns up in
// them by chance (one failed CI on 2026-12-13), which would fail the test with nothing leaked. As in #295.
const CANARY = 'CANARY-4k1v source text';
const CANARY_PARTS = ['CANARY', '4k1v', 'source text', 'source%20text', 'source+text', 'Mozilla', '127.0.0.1'];
const isCount = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname === ENDPOINT;

/**
 * A context whose pages may run a test's own inline script (bypassCSP), to throw a real error from a script of the
 * page's origin. Playwright shows a beacon's request but not its body, so each body the page hands to sendBeacon for
 * the counts is also kept in the page.
 */
async function countingContext(context: BrowserContext) {
  await context.addInitScript(endpoint => {
    const parts = new WeakMap<Blob, BlobPart[]>();
    const NativeBlob = window.Blob;
    window.Blob = class extends NativeBlob {
      constructor(blobParts?: BlobPart[], options?: BlobPropertyBag) {
        super(blobParts, options);
        if (blobParts) parts.set(this, blobParts);
      }
    };
    const sent: string[] = [];
    (window as unknown as { __counts: string[] }).__counts = sent;
    const send = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      const body = data instanceof NativeBlob ? parts.get(data)?.map(String).join('') : undefined;
      if (body !== undefined && new URL(String(url), location.href).pathname === endpoint) sent.push(body);
      return send(url, data);
    };
  }, ENDPOINT);
}
/**
 * Puts the canary where a script of the page can read it (`window.__canary`), so the scripts the tests add to the page
 * are fixed text: no value is ever written into code.
 */
const holdCanary = (page: Page) => page.evaluate(canary => { (window as unknown as { __canary: string }).__canary = canary; }, CANARY);
const countsSent = (page: Page) => page.evaluate(() => (window as unknown as { __counts: string[] }).__counts);

/**
 * The API's figures, read as the monitoring agent reads them. With Node's fetch, as page-timing.spec.ts does: a call
 * of a Playwright context (page.request) is in the trace with its headers, the metrics token included.
 */
async function scrape(): Promise<string> {
  const headers = { authorization: `Bearer ${process.env.POII_METRICS_TOKEN ?? ''}` };
  const answer = await fetch(`${API}/metrics`, { headers })
    .catch(() => fetch(`${API}/metrics`, { headers })); // A keep-alive connection the API had just closed: once more.
  expect(answer.status, 'the API runs with metrics on (playwright.config.ts)').toBe(200);
  return answer.text();
}
const sample = (text: string, series: string) => {
  const line = text.split('\n').find(l => l.startsWith(`${series} `));
  return line === undefined ? 0 : Number(line.slice(series.length + 1));
};
function expectNothingPrivate(text: string, where: string, extra: string[] = []) {
  for (const part of [...CANARY_PARTS, ...extra]) expect(text, `${where} holds ${part}`).not.toContain(part);
}

test('an error and a rejection thrown in a signed-in person\'s page are sent once each, as a template and a kind, and counted', async ({ browser, baseURL }) => {
  const seed = await screenSeed();
  const context = await browser.newContext({ baseURL, bypassCSP: true });
  await countingContext(context);
  const page = await context.newPage();
  const series = 'poii_web_browser_errors_total{kind="error",route="/sources/[id]/read"}';
  const before = sample(await scrape(), series);

  await page.goto(`/sources/${seed.sourceId}/read?q=${encodeURIComponent(CANARY)}`);
  await page.waitForLoadState('networkidle');
  expect(await countsSent(page), 'a page that works sends nothing').toEqual([]);
  const answers: Array<Promise<number | undefined>> = [];
  page.on('request', request => { if (isCount(request)) answers.push(request.response().then(r => r?.status())); });
  // Real errors from a script of the page's own origin, with the canary and the page's title in their message.
  await holdCanary(page);
  await page.addScriptTag({ content: 'for (let i = 0; i < 3; i++) setTimeout(() => { throw new Error(window.__canary + document.title); });' });
  await page.addScriptTag({ content: 'Promise.reject(new Error(window.__canary + location.href));' });
  await expect.poll(() => countsSent(page)).toHaveLength(2);
  await page.waitForTimeout(500);
  const bodies = await countsSent(page);
  expect(bodies.map(b => JSON.parse(b)).sort((a, b) => a.kind.localeCompare(b.kind)), 'one per kind, however often it happens').toEqual([
    { kind: 'error', route: '/sources/[id]/read' },
    { kind: 'rejection', route: '/sources/[id]/read' },
  ]);
  for (const body of bodies) expectNothingPrivate(body, 'a count', [seed.sourceId, seed.sourceTitle, seed.word]);
  expect(await Promise.all(answers), 'the web app and the API took them').toEqual([204, 204]);

  const text = await scrape();
  expect(sample(text, series)).toBe(before + 1);
  expect(sample(text, 'poii_web_browser_errors_total{kind="rejection",route="/sources/[id]/read"}')).toBeGreaterThanOrEqual(1);
  expectNothingPrivate(text, '/metrics', [seed.sourceId, seed.sourceTitle, seed.word]);
  await context.close();
});

test('the error page after a form sent to a newer release (its action is gone) is counted as form', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await countingContext(context);
  const page = await context.newPage();
  const before = sample(await scrape(), 'poii_web_browser_errors_total{kind="form",route="/labels"}');
  await page.goto('/labels');
  await page.waitForLoadState('networkidle');
  // Answered as a newer build answers an action id it does not know (update-and-phone.spec.ts): nothing ran on the
  // server, which counted nothing; only the browser sees the error page.
  await page.route(url => url.pathname === '/labels', async route => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action']) {
      await route.fulfill({ status: 409, headers: { 'content-type': 'text/plain', 'x-nextjs-action-not-found': '1' }, body: 'Server Action unavailable.' });
    } else {
      await route.continue();
    }
  });
  const box = page.getByTestId('new-tag');
  await box.locator('summary').click();
  await box.getByLabel('Name').fill(CANARY);
  await box.getByRole('button', { name: 'Create tag' }).click();
  await expect(page.getByTestId('page-error')).toContainText('POII was updated while this page was open');
  await expect.poll(() => countsSent(page)).toHaveLength(1);
  await page.waitForTimeout(500);
  expect(await countsSent(page), 'only the form: nothing else went wrong').toHaveLength(1);
  const [body] = await countsSent(page);
  expect(JSON.parse(body!)).toEqual({ kind: 'form', route: '/labels' });
  expectNothingPrivate(body!, 'a count');
  await expect.poll(async () => sample(await scrape(), 'poii_web_browser_errors_total{kind="form",route="/labels"}')).toBe(before + 1);
  await context.close();
});

test('a server error of the web app is counted by the web server, as a template and a kind, nothing of the request', async ({ page, request }) => {
  const seed = await screenSeed();
  const series = 'poii_web_server_errors_total{kind="page",route="/sources/[id]"}';
  const before = sample(await scrape(), series);
  // A navigation request inside the app (RSC) whose router state cannot be read: Next fails it on the server with a
  // 500 and hands the error to onRequestError, as for any page that throws while it renders.
  const failed = await request.get(`/sources/${seed.sourceId}?q=${encodeURIComponent(CANARY)}`, {
    headers: { rsc: '1', 'next-router-state-tree': CANARY, 'user-agent': `Mozilla/5.0 ${CANARY}` },
  });
  expect(failed.status()).toBe(500);
  await expect.poll(async () => sample(await scrape(), series), { timeout: 10_000 }).toBe(before + 1);
  // Next logs this error twice (the page's handler and the server's own log), but hands it to onRequestError once.
  await page.waitForTimeout(1500);
  const text = await scrape();
  expect(sample(text, series), 'counted once').toBe(before + 1);
  expectNothingPrivate(text, '/metrics', [seed.sourceId, seed.sourceTitle]);
});

test('nothing is sent from a page without the menu', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, bypassCSP: true });
  await countingContext(context);
  const page = await context.newPage();
  const requests: string[] = [];
  page.on('request', request => { if (isCount(request)) requests.push(request.url()); });
  await page.goto('/offline');
  await page.waitForLoadState('networkidle');
  await holdCanary(page);
  await page.addScriptTag({ content: "setTimeout(() => { throw new Error(window.__canary); }); Promise.reject(new Error('x'));" });
  await page.waitForTimeout(1000);
  expect(await countsSent(page)).toEqual([]);
  expect(requests).toEqual([]);
  await context.close();
});

test('the route handler takes a count of one of POII\'s pages and refuses anything else, never cached', async ({ request }) => {
  const good = { kind: 'rejection', route: '/start' };
  const taken = await request.post(ENDPOINT, { data: good });
  expect(taken.status()).toBe(204);
  expect(taken.headers()['cache-control']).toContain('no-store');

  const refusals: Array<[unknown, number]> = [
    [{ ...good, message: CANARY }, 400],
    [{ ...good, stack: CANARY }, 400],
    [{ ...good, side: 'server' }, 400],
    [{ ...good, kind: 'action' }, 400],
    [{ ...good, route: '/sources/0b6f3c2e-6d1a-4c55-9a52-1c2d3e4f5a6b/read' }, 400],
    [{ ...good, route: '/signin' }, 400],
    [{ ...good, pad: 'x'.repeat(300) }, 413],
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
