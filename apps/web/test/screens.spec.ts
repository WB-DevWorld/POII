import { expect, test } from './security-guard';
import { expectSoundLayout, openScreen, pathOf, saveScreenshot, SCREEN_PAGES, SCREEN_SIZES, screenSeed, sizeOptions } from './screens';

// Screen sizes (ADR-0015 §7, Targets table): every page at 320, 390, 768, 1024, 1440 and 2560 px wide, in portrait
// and landscape, and at 200% zoom: no sideways scroll, the navigation and the main heading visible without
// clipping or overlap, navigation controls of at least 44 px. Assertions only, no pixel baselines (see screens.ts).
for (const size of SCREEN_SIZES) {
  test.describe(size.name, () => {
    test.use(sizeOptions(size));

    test(`every page lays out at ${size.name}`, async ({ page }) => {
      test.setTimeout(240_000);
      const seed = await screenSeed();
      for (const screen of SCREEN_PAGES) {
        await openScreen(page, pathOf(screen, seed), screen.name);
        await expectSoundLayout(page, `${screen.name} at ${size.name}`, { menu: screen.menu !== false });
        await saveScreenshot(page, `${size.name} ${screen.name}`);
      }
    });
  });
}

test.describe('the navigation per device class', () => {
  test('phone: a bottom bar with four ways in and More; More opens a sheet with the rest', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    const bar = await nav.boundingBox();
    expect(bar!.y + bar!.height).toBeCloseTo(844, 0);
    await expect(nav.locator('.nav-primary .nav-short:visible')).toHaveText(['Start', 'Files', 'Waiting', 'Picture', 'More']);
    // Each item is named in full for screen readers, whatever short word shows under its icon.
    await expect(nav.getByRole('link', { name: 'Waiting for review' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'The current picture' })).toHaveAttribute('href', '/picture');
    await expect(nav.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files');
    await expect(page.getByTestId('header-search')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Glossary' })).toBeHidden();

    await page.getByTestId('nav-more').click();
    const sheet = page.locator('#nav-more');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('link')).toHaveText(
      ['Sources', 'Current decisions', 'All records', 'Topics and tags', 'Rules', 'Import', 'Export', 'Backup', 'Tokens', 'AI spending', 'Glossary', 'People', 'Shared links'],
      { useInnerText: true },
    );
    const box = await sheet.boundingBox();
    expect(box!.y + box!.height).toBeCloseTo(844, 0);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await saveScreenshot(page, 'nav phone');
  });

  test('600–899 px: an icon rail; More opens a side sheet next to it', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/files');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    const rail = await nav.boundingBox();
    expect(rail!.x).toBe(0);
    expect(rail!.width).toBeLessThanOrEqual(96);
    await expect(nav.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Search' })).toBeVisible();
    await expect(page.getByTestId('header-search')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Collapse menu' })).toBeHidden();
    await page.getByTestId('nav-more').click();
    const sheet = page.locator('#nav-more');
    await expect(sheet.getByRole('link', { name: 'Backup' })).toBeVisible();
    const box = await sheet.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(rail!.width - 1);
    await saveScreenshot(page, 'nav rail with sheet');
  });

  test('900–1279 px: a side menu that collapses to the rail and stays collapsed on the next page', async ({ page, context }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/decisions');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link', { name: 'Current decisions' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Glossary' })).toBeVisible();
    await expect(page.getByTestId('nav-more')).toBeHidden();
    const wide = (await nav.boundingBox())!.width;
    expect(wide).toBeGreaterThan(200);

    const toggle = page.getByRole('button', { name: 'Collapse menu' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.click();
    await expect(page.getByRole('button', { name: 'Expand menu' })).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => (await nav.boundingBox())!.width).toBeLessThanOrEqual(96);
    await expect(page.getByTestId('nav-more')).toBeVisible();
    expect((await context.cookies()).find(c => c.name === 'poii_menu')?.value).toBe('collapsed');

    // The next page arrives collapsed, without moving after it loads.
    await page.goto('/sources');
    expect((await nav.boundingBox())!.width).toBeLessThanOrEqual(96);
    await page.getByRole('button', { name: 'Expand menu' }).click();
    await expect.poll(async () => (await nav.boundingBox())!.width).toBeGreaterThan(200);
    expect((await context.cookies()).find(c => c.name === 'poii_menu')?.value).toBe('expanded');
  });

  test('forced colours (Windows high contrast): the current page is still marked, by an outline rather than a tint', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openScreen(page, '/glossary');
    const current = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Glossary' });
    await expect(current).toHaveAttribute('aria-current', 'page');
    const outline = await current.evaluate(el => getComputedStyle(el).outlineStyle);
    expect(outline).toBe('solid');
  });

  test('reduced motion: animations and transitions end at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openScreen(page, '/');
    // A probe with a long, endless animation and a slow transition (set through the style object, which the
    // Content-Security-Policy allows): the reduced-motion rule in globals.css cuts both to an instant, once.
    const motion = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.animation = 'probe-spin 2s linear infinite';
      probe.style.transition = 'opacity 2s';
      document.querySelector('main')!.append(probe);
      const { animationDuration, animationIterationCount, transitionDuration } = getComputedStyle(probe);
      probe.remove();
      return { animationDuration, animationIterationCount, transitionDuration };
    });
    expect(parseFloat(motion.animationDuration)).toBeLessThan(0.001);
    expect(motion.animationIterationCount).toBe('1');
    expect(parseFloat(motion.transitionDuration)).toBeLessThan(0.001);
  });

  test('1280 px and wider: a side menu listing everything, the current page marked', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/records?reviewState=candidate');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link', { name: 'Waiting for review' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'All records' })).not.toHaveAttribute('aria-current', 'page');
    for (const name of ['Start', 'Files and folders', 'Sources', 'The current picture', 'Search', 'Current decisions', 'Topics and tags', 'Rules', 'Import', 'Export', 'Backup', 'Tokens', 'Glossary']) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await page.goto('/records');
    await expect(nav.getByRole('link', { name: 'All records' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Waiting for review' })).not.toHaveAttribute('aria-current', 'page');
  });
});
