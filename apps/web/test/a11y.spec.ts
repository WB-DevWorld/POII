import type { BrowserContext } from '@playwright/test';
import { THEME_COOKIE } from '../src/lib/theme';
import { expect, test } from './security-guard';
import { expectNoSeriousAxeFindings, openScreen, pathOf, SCREEN_PAGES, screenSeed } from './screens';

// Accessibility (ADR-0015 Targets: "no serious or critical automated findings on any page"; ADR-0014 §5): axe on
// every page in SCREEN_PAGES, in both themes on both shapes of the shell (ADR-0023 §11): a desktop's side menu and a
// phone's bottom bar, each in the light and in the dark theme, so both colour sets are checked for contrast on both
// layouts. WCAG 2.2 target size (24 px) is switched on. A new page joins by adding one line to SCREEN_PAGES in
// screens.ts.
//
// The dark theme here is the device's setting. A theme the person chose with the theme switch takes the same
// values by another rule (test/tokens.test.ts proves the two copies equal; test/theme.spec.ts that the browser
// computes the same colours), so it is checked on the menu's sheets below, not on every page a third time.
const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const SHAPES = [
  { name: 'desktop, light', options: { ...DESKTOP, colorScheme: 'light' as const } },
  { name: 'desktop, dark', options: { ...DESKTOP, colorScheme: 'dark' as const } },
  { name: 'phone, light', options: { ...PHONE, colorScheme: 'light' as const } },
  { name: 'phone, dark', options: { ...PHONE, colorScheme: 'dark' as const } },
];

for (const shape of SHAPES) {
  test.describe(shape.name, () => {
    test.use(shape.options);
    for (const screen of SCREEN_PAGES) {
      test(`axe: ${screen.name} (${shape.name})`, async ({ page }, testInfo) => {
        const seed = await screenSeed();
        await openScreen(page, pathOf(screen, seed), screen.name);
        await expectNoSeriousAxeFindings(page, `${screen.name} (${shape.name})`, testInfo);
      });
    }
  });
}

/** The theme the person chose on this device, as the theme switch keeps it (lib/theme.ts). */
async function chooseTheme(context: BrowserContext, baseURL: string | undefined, theme: 'light' | 'dark') {
  await context.addCookies([{ name: THEME_COOKIE, value: theme, url: baseURL! }]);
}

test.describe('open navigation sheets', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`axe: the phone "More" sheet, ${colorScheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/glossary');
      await page.getByTestId('nav-more').click();
      await page.locator('#nav-more').waitFor();
      await expect(page.getByTestId('theme-switch')).toBeVisible();
      await expectNoSeriousAxeFindings(page, `phone More sheet, ${colorScheme}`, testInfo);
    });

    test(`axe: the collapsed side menu and its side sheet, ${colorScheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 1100, height: 800 });
      await page.goto('/sources');
      await page.getByRole('button', { name: 'Collapse menu' }).click();
      await page.getByTestId('nav-more').click();
      await page.locator('#nav-more').waitFor();
      await expect(page.getByTestId('theme-switch')).toBeVisible();
      await expectNoSeriousAxeFindings(page, `collapsed menu with its sheet, ${colorScheme}`, testInfo);
    });
  }

  // The chosen theme against the device's setting: the dark theme on a light device and the light theme on a dark one.
  for (const [theme, device] of [['dark', 'light'], ['light', 'dark']] as const) {
    test(`axe: the phone "More" sheet, ${theme} chosen on a ${device} device`, async ({ page, context, baseURL }, testInfo) => {
      await chooseTheme(context, baseURL, theme);
      await page.emulateMedia({ colorScheme: device });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/glossary');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.getByTestId('nav-more').click();
      await page.locator('#nav-more').waitFor();
      await expectNoSeriousAxeFindings(page, `phone More sheet, ${theme} chosen`, testInfo);
    });

    test(`axe: a desktop's side menu and a reading page, ${theme} chosen on a ${device} device`, async ({ page, context, baseURL }, testInfo) => {
      await chooseTheme(context, baseURL, theme);
      await page.emulateMedia({ colorScheme: device });
      await page.setViewportSize({ width: 1280, height: 800 });
      const seed = await screenSeed();
      await openScreen(page, `/sources/${seed.sourceId}/read?mark=${seed.decisionEvidenceId}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByTestId('theme-switch')).toBeVisible();
      await expectNoSeriousAxeFindings(page, `reading a source with a mark open, ${theme} chosen`, testInfo);
    });
  }
});
