import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

// The service worker and the offline page (ADR-0015 §10), against the real built web app and API in Chromium. The
// worker registers in a production build; after one visit, every page shows the stored offline page, styled, while
// the browser is offline, and loads normally once it is back. What it stores is the offline page, Next's build files,
// the icons and the manifest: no other page, no RSC payload, no API answer, nothing that names the person, and
// nothing under a share link (/s/, /sharing). Each caching rule on its own: test/service-worker.test.ts. Without JavaScript the offline page is a page like any other
// (SCREEN_PAGES: no-script.spec.ts, a11y.spec.ts, screens.spec.ts, caching.spec.ts).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const OFFLINE_HEADING = 'POII cannot be reached right now.';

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
  const start = await (await request.get('/start')).text();
  for (const marker of ['primary-nav', 'manage_tokens', 'ai-pill']) expect(start.includes(marker), `${marker} is in /start`).toBe(true);

  await page.goto('/offline');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(OFFLINE_HEADING);
  await expect(page.getByTestId('offline')).toContainText('Nothing was lost');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
  await expect(page.getByTestId('try-again')).toHaveAttribute('href', '');
  await expect(page.getByRole('link', { name: 'Go to Start' })).toHaveAttribute('href', '/start');
});

test('the worker registers; offline, every page shows the stored offline page, styled; online again, pages load', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));

  await page.goto('/start');
  const worker = await controlled(page);
  expect(new URL(worker.script).pathname).toBe('/sw.js');
  expect(worker.scope).toBe(new URL('/', baseURL).href);

  // Browse online, with the worker in control: pages, an RSC request and API calls, none of which it may keep.
  await page.goto(`/sources/${seed.sourceId}/read`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);
  await page.goto('/records');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  const sideRequests = await page.evaluate(async id => {
    const rsc = await fetch(`/sources/${id}?_rsc=offline-check`, { headers: { RSC: '1' } });
    const job = await fetch(`/api/jobs/${crypto.randomUUID()}`);
    return [rsc.status, job.status];
  }, seed.sourceId);
  expect(sideRequests[0]).toBe(200);

  // Offline: any page, one seen before or not, shows the offline page under its own address.
  await context.setOffline(true);
  for (const path of ['/records', '/picture', `/sources/${seed.sourceId}`]) {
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
  await expect(page).toHaveURL(new URL(`/sources/${seed.sourceId}`, baseURL).href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);
  await page.goto('/records');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();

  // Nothing personal is stored: only the offline page, Next's build files, the icons and the manifest.
  const stored = await storedUrls(page);
  expect(Object.keys(stored)).toHaveLength(1);
  expect(Object.keys(stored)[0]).toMatch(/^poii-shell-v\d+-(local|[0-9a-f]{12})$/);
  const urls = Object.values(stored).flat().map(href => new URL(href));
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
  await page.goto('/start');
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
