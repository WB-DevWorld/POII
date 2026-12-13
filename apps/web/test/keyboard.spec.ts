import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { openScreen, screenSeed } from './screens';

// The keyboard-only journey (ADR-0015 Targets: "the whole journey works by keyboard alone"; WCAG 2.1.1, 2.4.1,
// 2.4.7 and 2.4.11): the skip link, the navigation, opening a source and reaching its main action, with Tab and
// Enter only, on a desktop and on a phone. Every stop shows a visible focus ring and is not hidden behind the
// navigation bar.

/** Presses Tab until the focused element matches `selector` (and has exactly `text`, if given); fails after `max` presses. */
async function tabTo(page: Page, selector: string, max = 250, text?: string): Promise<number> {
  for (let presses = 1; presses <= max; presses++) {
    await page.keyboard.press('Tab');
    const reached = await page.evaluate(
      ([s, t]) => {
        const el = document.activeElement;
        return !!el && el.matches(s!) && (t === undefined || (el.textContent ?? '').trim() === t);
      },
      [selector, text] as const,
    );
    if (reached) return presses;
  }
  throw new Error(`Tab never reached ${selector}${text ? ` "${text}"` : ''} in ${max} presses`);
}

/**
 * How many stops Tab has on the page as it stands: the controls Tab can reach (shown, not disabled, not inert, not
 * taken out of the order). Tab passes each once before it comes round again, so a control on the page is reached
 * within this many presses (and a few more for the browser's own stops at the ends) from wherever focus is.
 */
async function tabStops(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"]',
        ),
      ).filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }))
        .length,
  );
}

/** Waits until the keyboard has taken the browser to the page (pages arrive whole, so its content is there). */
async function arrived(page: Page, url: RegExp) {
  await page.waitForURL(url);
}

/** The focused element has a visible focus ring, sits inside the window and is not covered by the navigation. */
async function expectVisibleFocus(page: Page, what: string) {
  const focus = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="Primary"]');
    const n = nav?.getBoundingClientRect();
    const insideNav = nav?.contains(el) ?? false;
    const covered =
      !insideNav && n && getComputedStyle(nav!).position === 'fixed'
        ? Math.max(0, Math.min(r.bottom, n.bottom) - Math.max(r.top, n.top)) >= r.height - 1
        : false;
    return {
      tag: el.tagName.toLowerCase(),
      text: (el.textContent ?? '').trim().slice(0, 40),
      outline: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      top: r.top,
      bottom: r.bottom,
      height: window.innerHeight,
      covered,
    };
  });
  expect(focus, `${what}: something has focus`).not.toBeNull();
  expect(focus!.outline, `${what}: ${focus!.tag} "${focus!.text}" shows a focus ring`).not.toBe('none');
  expect(focus!.outlineWidth, `${what}: the focus ring is at least 2 px`).toBeGreaterThanOrEqual(2);
  expect(focus!.bottom, `${what}: the focused control is in the window`).toBeGreaterThan(0);
  expect(focus!.top, `${what}: the focused control is in the window`).toBeLessThan(focus!.height);
  expect(focus!.covered, `${what}: the focused control is hidden behind the navigation bar`).toBe(false);
}

const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];

for (const size of SIZES) {
  test(`keyboard only (${size.name}): skip link, navigation, open a source, reach its main action`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size.viewport);
    const seed = await screenSeed();

    // 1. The first Tab reaches the skip link, which appears; Enter moves focus to the page content.
    await openScreen(page, '/');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await expectVisibleFocus(page, 'skip link');
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.querySelector('#main')?.contains(document.activeElement) ?? false), 'the next Tab stays in the page').toBe(true);

    // 2. From the top again, Tab through the header into the navigation; Enter opens Files and folders.
    await openScreen(page, '/');
    await tabTo(page, 'nav[aria-label="Primary"] a[href="/files"]', 20);
    await expectVisibleFocus(page, 'navigation: Files and folders');
    await page.keyboard.press('Enter');
    await arrived(page, /\/files$/);
    await expect(page.locator('nav[aria-label="Primary"] a[href="/files"]')).toHaveAttribute('aria-current', 'page');

    // 3. Tab to this run's source in the list and open it for reading; from there, on to its details page. The
    // folder tree has a stop for every project in the database, and other specs leave theirs behind, so the limit
    // is one pass through the page's own stops, not a fixed number that a busier database outgrows.
    await tabTo(page, `main a[href="/sources/${seed.sourceId}/read"]`, (await tabStops(page)) + 5);
    await expectVisibleFocus(page, 'the source in the list');
    await page.keyboard.press('Enter');
    await arrived(page, new RegExp(`/sources/${seed.sourceId}/read$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);
    await tabTo(page, `main a[href="/sources/${seed.sourceId}"]`, 30);
    await expectVisibleFocus(page, 'the details of this source');
    await page.keyboard.press('Enter');
    await arrived(page, new RegExp(`/sources/${seed.sourceId}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);

    // 4. Tab to the page's main action: saving a passage for review.
    await tabTo(page, 'main button[type="submit"]', 250, 'Save for review');
    await expect(page.getByRole('button', { name: 'Save for review', exact: true })).toBeFocused();
    await expectVisibleFocus(page, 'Save for review');
  });
}

test('keyboard only (phone): More opens with Enter, its links take Tab, Escape closes it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openScreen(page, '/');
  await tabTo(page, '[data-testid="nav-more"]', 30);
  await expectVisibleFocus(page, 'More');
  await page.keyboard.press('Enter');
  const sheet = page.locator('#nav-more');
  await expect(sheet).toBeVisible();
  await tabTo(page, '#nav-more a[href="/glossary"]', 15);
  await expectVisibleFocus(page, 'Glossary in the sheet');
  await page.keyboard.press('Enter');
  await arrived(page, /\/glossary$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Glossary');

  // Escape closes the sheet without choosing anything.
  await tabTo(page, '[data-testid="nav-more"]', 30);
  await page.keyboard.press('Enter');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/\/glossary$/);
});
