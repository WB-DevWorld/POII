// The public page (app/about) in the running app: whole without JavaScript, the same for everyone, and out of search
// engines unless the setting says otherwise. Layout, axe and WCAG run on it with every page of screens.ts.
import { expect, test } from './security-guard';

const INDEXED = process.env.POII_PUBLIC_PAGE_INDEXED === 'true';

test('it says what POII is, and Sign in leads into POII', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', request => asked.push(new URL(request.url()).pathname));
  await page.goto('/about');
  await expect(page).toHaveTitle('What POII is · POII');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Decisions get lost in chats. POII keeps them.');
  await expect(page.getByTestId('about-example').getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const link of await page.getByRole('main').getByRole('link', { name: 'Sign in' }).all()) await expect(link).toHaveAttribute('href', '/');
  await page.waitForLoadState('networkidle');
  expect(asked.filter(path => path !== '/about' && !/^\/(_next\/static|icons)\/|^\/(icon\.svg|manifest\.webmanifest)$/.test(path)), 'nothing asked beyond the page and its files').toEqual([]);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 'nothing left on a visitor’s device').toBe(0);
});

test('it is the same page whoever asks', async ({ request }) => {
  const text = async (headers: Record<string, string>) =>
    (await (await request.get('/about', { headers })).text()).replace(/<script[\s\S]*?<\/script>/g, '').replace(/nonce="[^"]*"/g, '');
  expect(await text({ cookie: 'poii_session=made.up' })).toBe(await text({}));
});

test('search engines: the public page by its setting, everything else never', async ({ request }) => {
  const robotsOf = async (path: string) => (await request.get(path, { maxRedirects: 0 })).headers()['x-robots-tag'];
  expect(await robotsOf('/about')).toBe(INDEXED ? 'index, follow' : 'noindex, nofollow');
  for (const path of ['/', '/home', '/signin', '/files', '/offline', '/no-such-page', '/icon.svg']) expect(await robotsOf(path), path).toBe('noindex, nofollow');
  expect(await robotsOf(`/s/poii_shr_${'S'.repeat(43)}`)).toBe('noindex, nofollow, noarchive');
  const robots = await request.get('/robots.txt');
  expect(robots.status()).toBe(200);
  expect(robots.headers()['content-type']).toContain('text/plain');
  expect((await robots.text()).includes('Sitemap:')).toBe(INDEXED);
  expect((await request.get('/sitemap.xml')).status()).toBe(INDEXED ? 200 : 404);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, colorScheme: 'light' });

  test('it is whole, and the theme switch works', async ({ page }) => {
    await page.goto('/about');
    await expect(page.getByRole('heading', { name: 'Who can see your data' })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', INDEXED ? 'index, follow' : 'noindex, nofollow');
    await page.getByTestId('page-theme').getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(new URL(page.url()).pathname).toBe('/about');
  });
});
