import { expect, test } from './security-guard';
import { expectNoSeriousColourFindings, otherScheme, showInScheme, type Scheme } from './other-theme';
import { expectNoSeriousAxeFindings, openScreen, pathOf, SCREEN_PAGES, screenSeed } from './screens';

// Accessibility (ADR-0015 Targets: "no serious or critical automated findings on any page"; ADR-0014 §5): axe on
// every page in SCREEN_PAGES, in both themes on both shapes of the shell (ADR-0023 §11): a desktop's side menu and a
// phone's bottom bar, each in the light and in the dark theme, so both colour sets are checked for contrast on both
// layouts. WCAG 2.2 target size (24 px) is switched on. A new page joins by adding one line to SCREEN_PAGES in
// screens.ts.
//
// Each page is opened once on each shape. All of axe runs in the shape's first theme (a desktop in the light theme,
// a phone in the dark one); then the device's setting is turned over where the page stands, and axe runs again for
// the rules that depend on the colours (other-theme.ts). The rest of axe reads the HTML and the boxes, which are the
// same in both themes, so a second full pass would prove nothing more; opening every page again for it took as long
// as the first pass.
//
// The dark theme here is the device's setting. A theme the person chose with the theme switch takes the same
// values by another rule (test/tokens.test.ts proves the two copies equal; test/theme.spec.ts that the browser
// computes the same colours, and runs the colour rules on a page with a theme chosen against the device).
const SHAPES = [
  { name: 'desktop', first: 'light' as Scheme, options: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const } },
  { name: 'phone', first: 'dark' as Scheme, options: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, hasTouch: true, isMobile: true } },
];

for (const shape of SHAPES) {
  const second = otherScheme(shape.first);
  test.describe(`${shape.name}, ${shape.first} then ${second}`, () => {
    test.use(shape.options);
    for (const screen of SCREEN_PAGES) {
      test(`axe: ${screen.name} (${shape.name}, ${shape.first} then ${second})`, async ({ page }, testInfo) => {
        const seed = await screenSeed();
        await openScreen(page, pathOf(screen, seed), screen.name);
        await expectNoSeriousAxeFindings(page, `${screen.name} (${shape.name}, ${shape.first})`, testInfo);
        await showInScheme(page, second, `${screen.name} (${shape.name})`);
        await expectNoSeriousColourFindings(page, `${screen.name} (${shape.name}, ${second})`, testInfo);
      });
    }
  });
}

test.describe('open navigation sheets', () => {
  test('axe: the phone "More" sheet, dark then light', async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/glossary');
    await page.getByTestId('nav-more').click();
    await page.locator('#nav-more').waitFor();
    await expect(page.getByTestId('theme-switch')).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'phone More sheet, dark', testInfo);
    await showInScheme(page, 'light', 'phone More sheet');
    await expect(page.locator('#nav-more'), 'the sheet is still open').toBeVisible();
    await expectNoSeriousColourFindings(page, 'phone More sheet, light', testInfo);
  });

  test('axe: the collapsed side menu and its side sheet, light then dark', async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto('/sources');
    await page.getByRole('button', { name: 'Collapse menu' }).click();
    await page.getByTestId('nav-more').click();
    await page.locator('#nav-more').waitFor();
    await expect(page.getByTestId('theme-switch')).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'collapsed menu with its sheet, light', testInfo);
    await showInScheme(page, 'dark', 'collapsed menu with its sheet');
    await expect(page.locator('#nav-more'), 'the sheet is still open').toBeVisible();
    await expectNoSeriousColourFindings(page, 'collapsed menu with its sheet, dark', testInfo);
  });
});
