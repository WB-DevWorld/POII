import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { openScreen, screenSeed } from './screens';

// The keyboard-only journey (ADR-0015 Targets: "the whole journey works by keyboard alone"; WCAG 2.1.1, 2.4.1,
// 2.4.7 and 2.4.11): the skip link, the menu, opening a source and reaching its main action, with Tab and Enter
// only, on a desktop (the side menu), a tablet (the rail) and a phone (the menu button and its drawer). Every stop
// shows a visible focus ring and is not hidden behind the menu.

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

/**
 * The focused element has a visible focus ring, sits inside the window and is not covered by the menu: not by the
 * open drawer (a control of the page under it), and not by anything else drawn over its middle.
 */
async function expectVisibleFocus(page: Page, what: string) {
  const focus = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const drawer = document.querySelector('#menu:popover-open');
    const d = drawer?.getBoundingClientRect();
    const underDrawer = !!drawer && !drawer.contains(el) && !!d && r.left < d.right && r.right > d.left && r.top < d.bottom && r.bottom > d.top;
    const hit = document.elementFromPoint(Math.min(Math.max((r.left + r.right) / 2, 0), window.innerWidth - 1), Math.min(Math.max((r.top + r.bottom) / 2, 0), window.innerHeight - 1));
    const covered = underDrawer || (!!hit && !el.contains(hit) && !hit.contains(el));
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
  expect(focus!.covered, `${what}: the focused control is hidden behind the menu or something else`).toBe(false);
}

const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'tablet', viewport: { width: 768, height: 1024 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];
const MENU_BUTTON = 'nav[aria-label="Primary"] [data-testid="menu-open"]';
const FILES_LINK = 'nav[aria-label="Primary"] a[href="/files"]';

for (const size of SIZES) {
  test(`keyboard only (${size.name}): skip link, the menu, open a source, reach its main action`, async ({ page }) => {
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

    // 2. From the top again, Tab into the menu, which comes first; Enter opens All files and folders. On a desktop and
    //    on a tablet's rail the link is there; on a phone the menu button comes first, Enter opens the drawer, focus
    //    goes into it ("Close the menu"), and Tab goes on to the link.
    await openScreen(page, '/');
    if (size.name === 'phone') {
      await tabTo(page, MENU_BUTTON, 3);
      await expectVisibleFocus(page, 'the menu button');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'Close the menu' })).toBeFocused();
      await expectVisibleFocus(page, 'Close the menu');
    }
    await tabTo(page, FILES_LINK, 20);
    await expectVisibleFocus(page, 'the menu: All files and folders');
    await page.keyboard.press('Enter');
    await arrived(page, /\/files$/);
    await expect(page.locator(FILES_LINK)).toHaveAttribute('aria-current', 'page');

    // 3. Tab to this run's source in the list and open it for reading; from there, on to its details page. The
    // folder tree has a stop for every project in the database, and other specs leave theirs behind, so the limit
    // is one pass through the page's own stops, not a fixed number that a busier database outgrows. The list shows
    // the newest FILES_PAGE (50) first, and the seed is made once per worker, by the first spec that asks for it, so
    // the specs before this one can push its source onto a later page. Then Tab reaches the list's "Next" and Enter
    // turns the page, as a person would, until the source is on the page.
    const sourceInList = `main a[href="/sources/${seed.sourceId}/read"]`;
    while ((await page.locator(sourceInList).count()) === 0) {
      await tabTo(page, 'main nav[aria-label="Pages of this list"] a', (await tabStops(page)) + 5, 'Next');
      await expectVisibleFocus(page, 'the next page of the list');
      const next = await page.evaluate(() => document.activeElement?.getAttribute('href'));
      await page.keyboard.press('Enter');
      await page.waitForURL(url => `${url.pathname}${url.search}` === next);
    }
    await tabTo(page, sourceInList, (await tabStops(page)) + 5);
    await expectVisibleFocus(page, 'the source in the list');
    await page.keyboard.press('Enter');
    await arrived(page, new RegExp(`/sources/${seed.sourceId}/read$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);
    // (On a desktop Tab goes through the whole side menu first, some 35 stops; the skip link of step 1 is the short way.)
    // The details of the source are the Reader's own panel, its part "Details" (ADR-0023 §5).
    await tabTo(page, 'main [data-testid="reader-details-open"]', 80);
    await expectVisibleFocus(page, 'the details of this source');
    await page.keyboard.press('Enter');
    await arrived(page, new RegExp(`/sources/${seed.sourceId}/read\\?panel=details#reader-panel$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(seed.sourceTitle);

    // 4. Open "Write a record" and Tab to its main action: saving a passage for review.
    await tabTo(page, 'main [data-testid="details-write-fold"] > summary', 250);
    await page.keyboard.press('Enter');
    await tabTo(page, 'main button[type="submit"]', 250, 'Save for review');
    await expect(page.getByRole('button', { name: 'Save for review', exact: true })).toBeFocused();
    await expectVisibleFocus(page, 'Save for review');
  });
}

for (const size of SIZES.filter(size => size.name !== 'desktop')) {
  test(`keyboard only (${size.name}): the menu button opens the drawer with Enter, Tab stays in it, its links take Enter, Escape closes it`, async ({ page }) => {
    await page.setViewportSize(size.viewport);
    await openScreen(page, '/');
    // On a phone it follows the skip link; on a tablet it closes the rail, after the mark and the ways in (the New look).
    await tabTo(page, MENU_BUTTON, 10);
    await expectVisibleFocus(page, 'the menu button');
    await expect(page.locator(MENU_BUTTON)).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    // "Close the menu" shows only while the menu is open as a drawer (on a tablet the closed menu is the rail).
    const close = page.getByRole('button', { name: 'Close the menu' });
    await expect(close).toBeVisible();
    await expect(page.locator(MENU_BUTTON)).toHaveAttribute('aria-expanded', 'true');
    // Focus is in the drawer at once, on "Close the menu", and Tab goes through the drawer's own controls.
    await expect(close).toBeFocused();
    await expectVisibleFocus(page, 'Close the menu');
    // The glossary is in the person's list, folded under their name: Enter on their row opens it (a <details>).
    await tabTo(page, '#menu [data-testid="menu-person"] > summary', 60);
    await expectVisibleFocus(page, 'the person\'s row in the drawer');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('menu-person')).toHaveAttribute('open', '');
    await tabTo(page, '#menu a[href="/glossary"]', 60);
    await expectVisibleFocus(page, 'Glossary in the drawer');
    // Past the drawer's last control Tab leaves for the browser and comes back into the drawer: never to the page
    // behind it, which takes no focus while the drawer is open.
    for (let presses = 0; presses < 80; presses++) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const el = document.activeElement;
        return !el || el === document.body ? 'the browser' : el.closest('#menu') ? 'the drawer' : `the page behind (${el.tagName.toLowerCase()})`;
      });
      expect(['the browser', 'the drawer'], `Tab ${presses + 1} with the drawer open`).toContain(where);
    }
    await tabTo(page, '#menu a[href="/glossary"]', 80);
    await page.keyboard.press('Enter');
    await arrived(page, /\/glossary$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Glossary');
    await expect(close).toBeHidden();

    // Escape closes the drawer without choosing anything, and focus is back on the menu button.
    await tabTo(page, MENU_BUTTON, 10);
    await page.keyboard.press('Enter');
    await expect(close).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(close).toBeHidden();
    await expect(page.locator(MENU_BUTTON)).toBeFocused();
    await expectVisibleFocus(page, 'the menu button, after Escape');
    await expect(page).toHaveURL(/\/glossary$/);
    // "Close the menu" takes Enter too.
    await page.keyboard.press('Enter');
    await expect(close).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(close).toBeHidden();
    await expect(page.locator(MENU_BUTTON)).toBeFocused();
  });
}

for (const size of SIZES.filter(size => size.name !== 'desktop')) {
  test(`Escape (${size.name}): with a mark open in the Reader, Escape closes the menu drawer first and leaves the mark open`, async ({ page }) => {
    await page.setViewportSize(size.viewport);
    const seed = await screenSeed();
    const reading = `/sources/${seed.sourceId}/read?mark=${seed.decisionEvidenceId}`;
    await openScreen(page, reading);
    await expect(page.getByTestId('mark-close')).toBeVisible();
    // Escape on the Reader alone closes the open mark (components/ReaderKeys.tsx): it works before the drawer is opened.
    await page.locator(MENU_BUTTON).click();
    const close = page.locator('#menu [data-testid="menu-close"]');
    await expect(close).toBeVisible();
    // The drawer is on top: Escape closes only it.
    await page.keyboard.press('Escape');
    await expect(close).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`\\?mark=${seed.decisionEvidenceId}`));
    await expect(page.getByTestId('mark-close')).toBeVisible();
    // Then, with nothing over it, Escape closes the mark.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Escape');
    await expect(page).not.toHaveURL(/mark=/);
  });
}
