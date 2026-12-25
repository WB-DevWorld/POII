import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { expectSoundLayout, openScreen, pathOf, saveScreenshot, SCREEN_PAGES_AI_OFF, screenSeed, sizeOptions } from './screens';
import { focusFaults, setTextSize, targetFaults, textSize, textSizeFaults } from './wcag';

// WCAG 1.4.4 resize text: text resized to 200% without loss of content or function. screens.spec.ts zooms whole
// pages to 200%; this is the other way to resize text, the browser's own text size setting (Chrome's "Font size"
// under Appearance, raised from 16 to 32 px; setTextSize in wcag.ts says why that and not a style on the page). It
// enlarges the text and whatever is sized by it (rem and em, the media queries too), but not the window. Every page
// of SCREEN_PAGES on the suite's own servers (SCREEN_PAGES_AI_OFF: not the two of "Work with a model" that need the
// mocked model) is opened with the setting on, at 1280×800 (40em wide: a phone's menu button and drawer, not the
// side menu) and on a 390×844 phone (12em wide: the menu button in a row of its own above the header, globals.css
// section 8), and checked as screens.spec.ts checks every size: no sideways scroll, the menu and the main heading in
// sight, not clipped and not overlapping,
// the menu's controls 44 px or more (expectSoundLayout); every control Tab reaches shows its ring and is not hidden
// or out of the window when focused (focusFaults) and is a large enough target (targetFaults); and no text is cut,
// or runs out of its box over what is beside it, that is not so at the usual 16 px (textSizeFaults).
const USUAL = 16;
const DOUBLED = 32;
const SHAPES = [
  { name: '1280×800 desktop', size: { name: '1280×800 desktop', width: 1280, height: 800 }, phone: false },
  { name: '390×844 phone', size: { name: '390×844 phone', width: 390, height: 844, touch: true }, phone: true },
];

// One allowance, on the phone. A sheet the person opened (a mark's card, a passage picked to mark, an item's details) covers the lower 60% of a phone, and
// with the text at 200% the page's title starts lower than that. Nothing is lost: the page scrolls above the sheet,
// and the sheet closes. But "nothing covers the main heading", which expectSoundLayout asserts for the usual text
// size, cannot hold there, so the layout is measured with the sheet set aside (hidden through its style object,
// which the Content-Security-Policy allows). The sheet itself is checked like the rest: focus, targets, cut text.
const SHEETS = '[data-testid="reader-panel"], [data-testid="mark-card"], [data-testid="files-details"]';
const setSheetsAside = (page: Page, aside: boolean) =>
  page.evaluate(
    ([selector, hide]) => {
      for (const sheet of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        if (getComputedStyle(sheet).position === 'fixed' || !hide) sheet.style.visibility = hide ? 'hidden' : '';
      }
    },
    [SHEETS, aside] as const,
  );

for (const shape of SHAPES) {
  test.describe(`text at 200% on a ${shape.name}`, () => {
    test.use(sizeOptions(shape.size));

    test(`every page with the browser's text size doubled (${shape.name})`, async ({ page }) => {
      test.setTimeout(600_000);
      const seed = await screenSeed();
      for (const screen of SCREEN_PAGES_AI_OFF) {
        const what = `${screen.name}, text at 200%, ${shape.name}`;
        await setTextSize(page, DOUBLED);
        await openScreen(page, pathOf(screen, seed), screen.name);
        // The setting took: the root's text and the em of the media queries are both doubled.
        expect(await textSize(page), `${what}: the page is laid out with the doubled text size`).toEqual({ root: DOUBLED, media: DOUBLED });
        await saveScreenshot(page, `text 200% ${shape.name} ${screen.name}`);
        if (shape.phone) await setSheetsAside(page, true);
        await expectSoundLayout(page, what, { menu: screen.menu !== false });
        if (shape.phone) await setSheetsAside(page, false);
        expect.soft((await focusFaults(page)).faults, `${what}: every control Tab reaches is shown and in sight when focused`).toEqual([]);
        expect.soft((await targetFaults(page)).faults, `${what}: target size`).toEqual([]);
        expect.soft((await textSizeFaults(page, USUAL)).faults, `${what}: text cut or running out of its box, not so at ${USUAL} px`).toEqual([]);
      }
    });
  });
}
