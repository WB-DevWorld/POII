import { expect, test } from './security-guard';

// The installable app (ADR-0015 §10), against the real built web app: every page links the manifest, the icons and
// the Apple touch icon with the iOS home-screen tags; the manifest and every file it lists answer 200 with the right
// content type, without a session; and Chromium reads the manifest without errors and finds its icons. What the files
// are (sizes, the maskable safe zone, opacity): test/install.test.ts.
type ImageResource = { src: string; sizes: string; type: string; purpose?: string };
type Manifest = { icons: ImageResource[]; screenshots: ImageResource[] };

test('every page links the manifest, the icons and the Apple touch icon, and each one loads with its content type', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  const links = (rel: string) => page.locator(`link[rel="${rel}"]`).evaluateAll(tags =>
    tags.map(tag => ({ href: tag.getAttribute('href'), sizes: tag.getAttribute('sizes'), type: tag.getAttribute('type') })));
  expect(await links('icon')).toEqual([
    { href: '/icon.svg', sizes: null, type: 'image/svg+xml' },
    { href: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { href: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
  ]);
  expect(await links('apple-touch-icon')).toEqual([{ href: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }]);
  // iOS "Add to Home Screen": the name under the icon and the status bar; the manifest opens it in its own window.
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'POII');
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute('content', 'default');
  await expect(page.locator('meta[name="mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  // The browser's own bars follow the accent, light and dark (layout.tsx generateViewport, lib/theme.ts). With no
  // theme chosen on this device there is one colour for each setting of the device; install.test.ts ties the values
  // to the stylesheet's tokens, the icon and the manifest.
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
  await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')).toHaveAttribute('content', '#0d4a41');
  await expect(page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')).toHaveAttribute('content', '#18362d');
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'light dark');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);

  // ADR-0023 §9: the page and the manifest describe POII in the decided sentence (install.test.ts checks the files).
  const description = 'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.';
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', description);
  expect(((await (await request.get('/manifest.webmanifest')).json()) as { description: string }).description).toBe(description);

  // The request context carries no cookie: these load without a session (the proxy's matcher leaves them out).
  const response = await request.get('/manifest.webmanifest', { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/^application\/manifest\+json\b/);
  const manifest = (await response.json()) as Manifest;
  const files = [...manifest.icons, ...manifest.screenshots, { src: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }];
  expect(files.length).toBeGreaterThanOrEqual(7);
  for (const file of files) {
    const answer = await request.get(file.src, { maxRedirects: 0 });
    expect(answer.status(), file.src).toBe(200);
    expect(answer.headers()['content-type'], file.src).toBe(file.type);
    expect(answer.headers()['x-content-type-options'], file.src).toBe('nosniff');
    expect((await answer.body()).length, file.src).toBeGreaterThan(100);
  }
});

test('Chromium reads the manifest without errors and finds no installability problem with it or its icons', async ({ page }) => {
  await page.goto('/');
  const cdp = await page.context().newCDPSession(page);
  const manifest = await cdp.send('Page.getAppManifest', {});
  expect(manifest.url).toMatch(/\/manifest\.webmanifest$/);
  expect(manifest.errors).toEqual([]);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  expect(installabilityErrors.map(error => error.errorId)).toEqual([]);
});
