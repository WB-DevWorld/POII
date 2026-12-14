import { expect, test } from './security-guard';
import { pathOf, SCREEN_PAGES_AI_OFF, screenSeed } from './screens';

// What a shared cache may keep (ADR-0015 §8, Cloudflare proxy): "static files are cached; private pages stay
// no-store". Against the real built web app and API. Every page, route handler and answer of the proxy says no-store,
// so Cloudflare (or any other cache between the browser and POII) never keeps one person's page for another; Next's
// build files, whose names change with their content, are cached for a year. The sign-in redirect: signin.spec.ts.
const PRIVATE = 'private, no-store, max-age=0';

function expectNoStore(cacheControl: string | undefined, what: string) {
  expect(cacheControl ?? '', what).toMatch(/(^|,\s*)no-store(\s*,|$)/);
  expect(cacheControl ?? '', what).not.toMatch(/\bpublic\b|s-maxage/);
}

test('no page, route handler or proxy answer may be kept by a shared cache; build files are cached and immutable', async ({ request, page }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();

  // Every page the suite reaches on its own servers, including sign-in and an unknown address (not the two of "Work with
  // a model" that open on the install with the mocked model, work-screens.ts).
  for (const screen of SCREEN_PAGES_AI_OFF) {
    const path = pathOf(screen, seed);
    const response = await request.get(path, { maxRedirects: 0 });
    const what = `${screen.name}: ${path} (${response.status()})`;
    expect(response.status(), what).toBeLessThan(500);
    expectNoStore(response.headers()['cache-control'], what);
  }

  // Route handlers, both the files they hand out and their refusals.
  const handlers = [
    `/export/${crypto.randomUUID()}/markdown`,
    `/export/${crypto.randomUUID()}/files/AGENTS.md`,
    `/export/${crypto.randomUUID()}/nonsense`,
    '/labels/topics.ttl',
    `/backup/files/${crypto.randomUUID()}`,
    `/api/jobs/${crypto.randomUUID()}`,
    `/api/uploads/${crypto.randomUUID()}`,
  ];
  for (const path of handlers) {
    const response = await request.get(path, { maxRedirects: 0 });
    const what = `${path} (${response.status()})`;
    expect(response.status(), what).toBeLessThan(500);
    expectNoStore(response.headers()['cache-control'], what);
  }
  const topics = await request.get('/labels/topics.ttl');
  expect(topics.ok(), 'the topics file downloads').toBeTruthy();
  expect(topics.headers()['cache-control']).toBe(PRIVATE);

  // The proxy's own refusal of a change from another site.
  const refused = await request.post('/api/uploads', { headers: { 'sec-fetch-site': 'cross-site' }, data: {} });
  expect(refused.status()).toBe(403);
  expect(refused.headers()['cache-control']).toBe(PRIVATE);

  // Next's build files: content-hashed names, so a year and immutable. The public icon and manifest are not private.
  await page.goto('/');
  const scripts = await page.locator('script[src^="/_next/static/"]').evaluateAll(tags => tags.map(tag => tag.getAttribute('src')!));
  expect(scripts.length).toBeGreaterThan(0);
  for (const src of scripts.slice(0, 3)) {
    const response = await request.get(src);
    expect(response.ok(), src).toBeTruthy();
    expect(response.headers()['cache-control'], src).toBe('public, max-age=31536000, immutable');
  }
  const stylesheet = await page.locator('link[rel="stylesheet"][href^="/_next/static/"]').first().getAttribute('href');
  if (stylesheet) expect((await request.get(stylesheet)).headers()['cache-control'], stylesheet).toBe('public, max-age=31536000, immutable');
  for (const path of ['/icon.svg', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png']) {
    const response = await request.get(path);
    expect(response.ok(), path).toBeTruthy();
    expect(response.headers()['cache-control'] ?? '', path).not.toMatch(/no-store|private/);
    expect(response.headers()['content-security-policy'] ?? '', path).toBe("default-src 'none'; frame-ancestors 'none'");
  }
});
