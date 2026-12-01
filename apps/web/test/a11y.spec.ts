import { test } from './security-guard';
import { expectNoSeriousAxeFindings, openScreen, pathOf, SCREEN_PAGES, screenSeed } from './screens';

// Accessibility (ADR-0015 Targets: "no serious or critical automated findings on any page"; ADR-0014 §5): axe on
// every page in SCREEN_PAGES, in two shapes of the shell: a desktop side menu in the light theme, and a phone's
// bottom bar in the dark theme, so both colour sets are checked for contrast. WCAG 2.2 target size (24 px) is
// switched on. A new page joins by adding one line to SCREEN_PAGES in screens.ts.
const SHAPES = [
  { name: 'desktop, light', options: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const } },
  { name: 'phone, dark', options: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, hasTouch: true, isMobile: true } },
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

test.describe('open navigation sheets', () => {
  test('axe: the phone "More" sheet, dark', async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/glossary');
    await page.getByTestId('nav-more').click();
    await page.locator('#nav-more').waitFor();
    await expectNoSeriousAxeFindings(page, 'phone More sheet', testInfo);
  });

  test('axe: the collapsed side menu and its side sheet, light', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto('/sources');
    await page.getByRole('button', { name: 'Collapse menu' }).click();
    await page.getByTestId('nav-more').click();
    await page.locator('#nav-more').waitFor();
    await expectNoSeriousAxeFindings(page, 'collapsed menu with its sheet', testInfo);
  });
});
