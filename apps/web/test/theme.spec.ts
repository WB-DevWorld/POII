import type { Page } from '@playwright/test';
import { THEME_COOKIE } from '../src/lib/theme';
import { expect, test } from './security-guard';
import { expectNoSeriousColourFindings } from './other-theme';
import { openPersonMenu } from './menu';
import { openScreen } from './screens';

// The theme (ADR-0023 §3): POII follows the device's setting, and the person can choose "As the device", Light or Dark
// with the theme switch at the foot of the menu, after the person's fold. The choice is a cookie on the device; the
// server writes it into the page's first HTML. Here, with JavaScript on: the switch by keyboard, its size and label,
// the colours the browser really computes for every combination of device and choice (with axe's colour rules where the
// choice goes against the device), forced colours and reduced motion. Without JavaScript: no-script.spec.ts. The token
// values and their contrast: tokens.test.ts. axe in both themes on every page: a11y.spec.ts.

/** Every colour token as the browser computes it on <html>, with the scheme its own parts take. */
async function computedTokens(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const names = new Set<string>();
    for (const sheet of Array.from(document.styleSheets)) {
      const walk = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule && rule.selectorText.startsWith(':root')) {
            for (const name of Array.from(rule.style)) if (name.startsWith('--')) names.add(name);
          } else if (rule instanceof CSSMediaRule) walk(rule.cssRules);
        }
      };
      walk(sheet.cssRules);
    }
    const style = getComputedStyle(document.documentElement);
    const out: Record<string, string> = { 'color-scheme': style.colorScheme };
    for (const name of names) out[name] = style.getPropertyValue(name).trim();
    return out;
  });
}

const LIGHT_PAGE = '#f4f3ee';
const DARK_PAGE = '#0e1513';

test('the colours follow the device unless the person chose; a chosen dark theme is the device\'s dark theme, value for value', async ({ page, context, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const seen = new Map<string, Record<string, string>>();
  for (const device of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: device });
    for (const chosen of [null, 'light', 'dark'] as const) {
      await context.clearCookies({ name: THEME_COOKIE });
      if (chosen) await context.addCookies([{ name: THEME_COOKIE, value: chosen, url: baseURL! }]);
      await openScreen(page, '/glossary');
      const what = `a ${device} device, ${chosen ?? 'nothing'} chosen`;
      const shown = chosen ?? device;
      if (chosen) await expect(page.locator('html'), what).toHaveAttribute('data-theme', chosen);
      else await expect(page.locator('html'), what).not.toHaveAttribute('data-theme');
      const tokens = await computedTokens(page);
      expect(Object.keys(tokens).length, `${what}: the tokens were read`).toBeGreaterThan(80);
      expect(tokens['--bg'], `${what}: the page colour`).toBe(shown === 'dark' ? DARK_PAGE : LIGHT_PAGE);
      expect(tokens['color-scheme'], `${what}: the browser's own parts`).toBe(chosen ?? 'light dark');
      // The choice the switch shows as pressed is the one in force.
      await expect(page.getByTestId('theme-switch').locator('button[aria-pressed="true"]'), what).toHaveAttribute('data-code', chosen ?? 'device');
      delete tokens['color-scheme'];
      seen.set(`${device}/${chosen ?? 'device'}`, tokens);
      // A theme chosen against the device: the menu, the switch and the page pass axe's colour rules as they do
      // when the device sets the theme (a11y.spec.ts, every page).
      if (chosen && chosen !== device) await expectNoSeriousColourFindings(page, what, testInfo);
    }
  }
  // A value the switch never sends is not kept: anything but Light and Dark follows the device.
  await context.clearCookies({ name: THEME_COOKIE });
  await context.addCookies([{ name: THEME_COOKIE, value: 'sepia', url: baseURL! }]);
  await openScreen(page, '/glossary');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  await expect(page.getByTestId('theme-switch').getByRole('button', { name: 'As the device', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // One light theme and one dark theme, however they were reached.
  const light = seen.get('light/device')!;
  const dark = seen.get('dark/device')!;
  expect(dark['--fg']).not.toBe(light['--fg']);
  expect(seen.get('light/dark'), 'dark chosen on a light device = the dark device').toEqual(dark);
  expect(seen.get('dark/dark'), 'dark chosen on a dark device = the dark device').toEqual(dark);
  expect(seen.get('dark/light'), 'light chosen on a dark device = the light device').toEqual(light);
  expect(seen.get('light/light'), 'light chosen on a light device = the light device').toEqual(light);
});

test.describe('the theme switch', () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });

  test('by keyboard: Tab reaches it, Enter chooses, the page stays where it was and changes without loading again', async ({ page, context }) => {
    await openScreen(page, '/records?reviewState=candidate');
    // The switch is in sight at the foot of the menu, after the person's fold; the fold is opened here only for the
    // Glossary link Tab starts from below (on a page of theirs, such as the glossary, it arrives open).
    await openPersonMenu(page);
    const themeSwitch = page.getByTestId('theme-switch');
    const choice = (name: string) => themeSwitch.getByRole('button', { name, exact: true });
    // A label in view, and a group by that name for a screen reader.
    await expect(themeSwitch.getByRole('group', { name: 'Theme' })).toBeVisible();
    await expect(themeSwitch.getByText('Theme', { exact: true })).toBeVisible();
    for (const name of ['As the device', 'Light', 'Dark']) {
      const box = (await choice(name).boundingBox())!;
      expect(box.height, `${name}: at least 44 px tall`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${name}: at least 44 px wide`).toBeGreaterThanOrEqual(44);
    }
    await expect(choice('As the device')).toHaveAttribute('aria-pressed', 'true');
    // The pressed choice is told apart by more than its colour: a tick and a heavier edge.
    const edge = (name: string) => choice(name).evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth));
    expect(await edge('As the device')).toBeGreaterThan(await edge('Dark'));
    await expect(choice('As the device').locator('span[aria-hidden="true"]')).toBeVisible();
    await expect(choice('Dark').locator('span[aria-hidden="true"]')).toBeHidden();

    // Tab from an item near the foot of the menu reaches the three choices in order.
    await page.getByTestId('primary-nav').getByRole('link', { name: 'Glossary', exact: true }).focus();
    const reached: string[] = [];
    for (let i = 0; i < 12 && reached.length < 3; i++) {
      await page.keyboard.press('Tab');
      const code = await page.evaluate(() => (document.activeElement?.closest('[data-testid="theme-switch"]') ? document.activeElement?.getAttribute('data-code') : null));
      if (code) reached.push(code);
    }
    expect(reached, 'Tab reaches As the device, Light and Dark').toEqual(['device', 'light', 'dark']);

    // Enter on Dark (focus is on it): no new document is loaded, the address and the history stay as they were.
    await expect(choice('Dark')).toBeFocused();
    await page.evaluate(() => { (window as unknown as { __sameDocument?: boolean }).__sameDocument = true; });
    const entries = await page.evaluate(() => history.length);
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(14, 21, 19)');
    await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/\/records\?reviewState=candidate$/);
    expect(await page.evaluate(() => (window as unknown as { __sameDocument?: boolean }).__sameDocument), 'the page was not loaded again').toBe(true);
    expect(await page.evaluate(() => history.length), 'Back still leaves the page in one step').toBe(entries);
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)).toMatchObject({ value: 'dark', httpOnly: true, sameSite: 'Lax', path: '/' });

    // The next page arrives dark; "As the device" forgets the choice.
    await openScreen(page, '/glossary');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await choice('As the device').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 243, 238)');
    await expect(choice('As the device')).toHaveAttribute('aria-pressed', 'true');
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)).toBeUndefined();
  });

  test('forced colours: the choice in use is still told apart, and the page takes the system colours; reduced motion: choosing a theme animates nothing', async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: THEME_COOKIE, value: 'dark', url: baseURL! }]);
    await page.emulateMedia({ forcedColors: 'active' });
    await openScreen(page, '/glossary');
    const themeSwitch = page.getByTestId('theme-switch');
    const pressed = themeSwitch.getByRole('button', { name: 'Dark', exact: true });
    const other = themeSwitch.getByRole('button', { name: 'Light', exact: true });
    await expect(pressed).toHaveAttribute('aria-pressed', 'true');
    await expect(pressed.locator('span[aria-hidden="true"]')).toBeVisible();
    const edge = (el: Element) => parseFloat(getComputedStyle(el).borderTopWidth);
    expect(await pressed.evaluate(edge)).toBeGreaterThan(await other.evaluate(edge));
    // The system's colours replace the theme's: the page is not painted in the dark token.
    await expect(page.locator('body')).not.toHaveCSS('background-color', 'rgb(14, 21, 19)');

    // Reduced motion, on the same page with the theme's own colours back: Dark is in use, Light is chosen.
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(14, 21, 19)');
    const motion = await other.evaluate(el => {
      const { transitionDuration, animationName } = getComputedStyle(el);
      return { transition: Math.max(...transitionDuration.split(',').map(parseFloat)), animationName };
    });
    expect(motion.transition).toBeLessThan(0.001);
    expect(motion.animationName).toBe('none');
    await other.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => document.getAnimations().length), 'nothing is animating after the change').toBe(0);
    await themeSwitch.getByRole('button', { name: 'As the device', exact: true }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  });
});

test.describe('the theme switch on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });

  test('at the foot of the menu\'s drawer: Light on a dark phone, then back to the device', async ({ page }) => {
    await openScreen(page, '/glossary');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(14, 21, 19)');
    await page.getByTestId('menu-open').click();
    const themeSwitch = page.getByTestId('theme-switch');
    await expect(themeSwitch).toBeVisible();
    // The foot of the drawer: after the last item of the list.
    const lastItem = (await page.locator('#menu .nav-secondary > li').last().boundingBox())!;
    const box = (await themeSwitch.boundingBox())!;
    expect(box.y, 'the switch is below the last menu item').toBeGreaterThanOrEqual(lastItem.y + lastItem.height - 1);
    expect(box.x + box.width, 'inside the phone').toBeLessThanOrEqual(390);
    for (const name of ['As the device', 'Light', 'Dark']) {
      const target = (await themeSwitch.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(target.height, `${name}: at least 44 px tall`).toBeGreaterThanOrEqual(44);
    }
    await themeSwitch.getByRole('button', { name: 'Light', exact: true }).tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 243, 238)');
    if (!(await themeSwitch.isVisible())) await page.getByTestId('menu-open').click();
    await themeSwitch.getByRole('button', { name: 'As the device', exact: true }).tap();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(14, 21, 19)');
  });
});

// A page without the menu (owner decision 19): nothing there holds the switch, so a small one sits at the foot of the
// page. An invitation and a shared page (for links that do not exist, as screens.ts opens them), and "page not found"
// at a shared page's address. The sign-in page carries its own; the offline pages none (the device keeps them).
const WITHOUT_MENU = [
  { what: 'an invitation link', path: `/invitations/poii_inv_${'S'.repeat(43)}` },
  { what: 'a shared page', path: `/s/poii_shr_${'S'.repeat(43)}` },
  { what: 'page not found at a shared address', path: '/s/poii_shr_x/more' },
];

test.describe('the theme switch on a page without the menu', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true, colorScheme: 'light' });

  test('small and centred under the page, each choice 44 px, and it changes the theme where the person is', async ({ page, context }) => {
    for (const { what, path } of WITHOUT_MENU) {
      await openScreen(page, path, what);
      await expect(page.getByRole('navigation', { name: 'Primary' }), `${what}: no menu`).toHaveCount(0);
      const themeSwitch = page.getByTestId('page-theme');
      await expect(themeSwitch, `${what}: one switch`).toHaveCount(1);
      await expect(themeSwitch.getByRole('group', { name: 'Theme' }), `${what}: a group by its label`).toBeVisible();
      const main = (await page.locator('#main').boundingBox())!;
      const box = (await themeSwitch.boundingBox())!;
      expect(box.y, `${what}: under the page`).toBeGreaterThanOrEqual(main.y + main.height - 1);
      expect(box.x, `${what}: inside the window`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${what}: inside the window`).toBeLessThanOrEqual(320);
      expect(Math.abs(box.x + box.width / 2 - 160), `${what}: centred`).toBeLessThanOrEqual(2);
      for (const name of ['As the device', 'Light', 'Dark']) {
        const target = (await themeSwitch.getByRole('button', { name, exact: true }).boundingBox())!;
        expect(target.height, `${what}, ${name}: at least 44 px tall`).toBeGreaterThanOrEqual(44);
        expect(target.width, `${what}, ${name}: at least 44 px wide`).toBeGreaterThanOrEqual(44);
      }
    }
    // Dark on the shared page: the same address, dark at once, kept on this device; then back to the device.
    const shared = WITHOUT_MENU[1]!;
    await openScreen(page, shared.path, shared.what);
    const choice = (name: string) => page.getByTestId('page-theme').getByRole('button', { name, exact: true });
    await choice('Dark').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(14, 21, 19)');
    await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'true');
    expect(new URL(page.url()).pathname, 'the shared page stays where it was').toBe(shared.path);
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)).toMatchObject({ value: 'dark', httpOnly: true, sameSite: 'Lax', path: '/' });
    await choice('As the device').tap();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 243, 238)');
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)).toBeUndefined();
  });

  test('sign-in ends with its own: centred under the forms, each choice 44 px, and it keeps the address and its next', async ({ page, context }) => {
    const path = '/signin?next=%2Fglossary';
    await openScreen(page, path, 'Sign in');
    const themeSwitch = page.getByTestId('page-theme');
    await expect(themeSwitch, 'one switch').toHaveCount(1);
    await expect(themeSwitch.getByRole('group', { name: 'Theme' })).toBeVisible();
    // The page's last part: after the forms and the note for the person who set up POII, inside the page's column.
    const before = (await page.locator('main section > details').last().boundingBox())!;
    const column = (await page.locator('main section').boundingBox())!;
    const box = (await themeSwitch.boundingBox())!;
    expect(box.y, 'after the page\'s last part').toBeGreaterThanOrEqual(before.y + before.height);
    expect(box.x, 'inside the column').toBeGreaterThanOrEqual(column.x - 0.5);
    expect(box.x + box.width, 'inside the column').toBeLessThanOrEqual(column.x + column.width + 0.5);
    expect(Math.abs(box.x + box.width / 2 - (column.x + column.width / 2)), 'centred').toBeLessThanOrEqual(2);
    for (const name of ['As the device', 'Light', 'Dark']) {
      const target = (await themeSwitch.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(target.height, `${name}: at least 44 px tall`).toBeGreaterThanOrEqual(44);
      expect(target.width, `${name}: at least 44 px wide`).toBeGreaterThanOrEqual(44);
    }
    const choice = (name: string) => themeSwitch.getByRole('button', { name, exact: true });
    await choice('Dark').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'true');
    await expect(page).toHaveURL(/\/signin\?next=%2Fglossary$/);
    await expect(page.locator('input[name="next"]')).toHaveValue('/glossary');
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)?.value).toBe('dark');
    await choice('As the device').tap();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    expect((await context.cookies()).find(c => c.name === THEME_COOKIE)).toBeUndefined();
  });
});
