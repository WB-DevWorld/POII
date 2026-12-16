import { askWithoutSession, fontsReady } from './fonts-ready';
import { expect, test } from './security-guard';

// POII's fonts under real sign-in (ADR-0023 §3: the files are built into the app's static files, which are served
// without a session, so the sign-in page gets its fonts). Selected by POII_E2E_IDENTITY=local-signin with signin.spec.ts
// (playwright.config.ts: files ending signin.spec.ts). Nobody signs in here, so this makes no sign-in attempt and
// does not count against the sign-in specs' three attempts. fonts.spec.ts holds the rest, under local-owner.
test('signed out, the sign-in page shows in POII’s own fonts: the font files need no session', async ({ page, context, request }) => {
  const fonts: Array<{ path: string; status: number }> = [];
  page.on('response', response => {
    if (response.request().resourceType() === 'font') fonts.push({ path: new URL(response.url()).pathname, status: response.status() });
  });
  // A page behind sign-in sends a signed-out person to /signin: this run really has sessions.
  const start = await page.goto('/files');
  expect(start?.status()).toBe(200);
  await expect(page).toHaveURL(/\/signin(\?|$)/);
  expect(await context.cookies(), 'nobody is signed in').toEqual([]);
  await expect(page.locator('#signin-login')).toBeVisible();

  await fontsReady(page, 'the sign-in page');
  const type = await page.evaluate(() => {
    const first = (el: Element | null) => (el ? getComputedStyle(el).fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, '') : null);
    return {
      loaded: [...new Set([...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/^["']|["']$/g, '')))],
      body: first(document.body),
      heading: first(document.querySelector('h1')),
    };
  });
  expect(type.body).toBe('Geist');
  expect(type.heading).toBe('Instrument Serif');
  expect(type.loaded).toEqual(expect.arrayContaining(['Geist', 'Instrument Serif']));
  expect(fonts.length, 'the page fetched its fonts').toBeGreaterThanOrEqual(2);
  for (const font of fonts) {
    expect(font.path).toMatch(/^\/_next\/static\/media\/[^/]+\.woff2$/);
    expect(font.status, font.path).toBe(200);
    // Asked for again with no cookie at all, as any stranger could: still the file, never a redirect to sign-in.
    const answer = await askWithoutSession(request, font.path);
    expect(answer.status(), `${font.path} without a session`).toBe(200);
    expect(answer.headers()['content-type'], font.path).toBe('font/woff2');
    expect(answer.headers()['cache-control'], font.path).toBe('public, max-age=31536000, immutable');
  }
});
