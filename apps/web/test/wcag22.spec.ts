import { expect, test } from './security-guard';
import { otherScheme, showInScheme, type Scheme } from './other-theme';
import { openScreen, pathOf, SCREEN_PAGES_AI_OFF, screenSeed } from './screens';
import { focusFaults, hoverRevealRules, nameAndFieldFaults, pageFacts, spacingFaults, tabWalkFaults } from './wcag';

// WCAG 2.2 AA beyond what axe decides (docs/accessibility-audit.md has one row per criterion: how each is checked,
// the result, what is left). axe itself runs on every page in a11y.spec.ts; focus visible, focus not obscured and
// target size run on every page at every size in screens.spec.ts; the criteria decided by the code are read from
// the source in wcag-source.test.ts. Here, on every page of SCREEN_PAGES on the suite's own servers (SCREEN_PAGES_AI_OFF:
// not the two of "Work with a model" that need the mocked model), on a desktop in the light theme and on a phone in the
// dark theme:
// - 2.1.1, 2.1.2 and 3.2.1: Tab goes round the page, reaches every control, is never trapped, never navigates;
// - 1.4.12: with the criterion's text spacing, nothing is cut that was not and nothing scrolls sideways;
// - 1.4.13: no style rule shows content because something else is hovered or focused;
// - 2.4.4, 2.5.3, 1.4.11, 1.3.1 and 4.1.2: names say where a link leads and hold the words shown, fields have a
//   visible edge, an id pointed to is on one element, and no name sits on an element that cannot carry one;
// - 2.4.2, 2.4.6, 3.2.3 and 3.2.6: every page has a title of its own and a main heading, and the same menu (with
//   the Glossary, the help) in the same order.
// What depends on the colours is checked in both themes on both shapes (ADR-0023 §11). The page is not opened a
// second time for it: the device's setting is turned over where the page stands (other-theme.ts), and turned back.
// - 1.4.11: every field has an edge with 3:1 against what is around it: in the shape's own theme with the names,
//   and in the other theme (so in the light and the dark theme on a desktop and on a phone);
// - 2.4.7, 2.4.11 and 1.4.11: every control shows a focus ring with 3:1 against what is behind it, and is not
//   hidden: here in the dark theme on both shapes. In the light theme screens.spec.ts does it at every size.
// The Tab round, text spacing, the hover rules, titles and menus do not change with the colours.
// And on their own: the main forms' errors (3.3.1, 3.3.3, 3.3.7), signing in (3.3.8) and the reading view's single
// keys (2.1.4).
const SHAPES = [
  { name: 'desktop, light', first: 'light' as Scheme, options: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const } },
  { name: 'phone, dark', first: 'dark' as Scheme, options: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, hasTouch: true, isMobile: true } },
];

for (const shape of SHAPES) {
  test.describe(shape.name, () => {
    test.use(shape.options);

    test(`every page, beyond axe: keyboard round, text spacing, hover, names, titles and menus (${shape.name})`, async ({ page }, testInfo) => {
      test.setTimeout(600_000);
      const seed = await screenSeed();
      const menus = new Map<string, string[]>();
      const titles: string[] = [];
      const hover = new Set<string>();
      const second = otherScheme(shape.first);
      let controls = 0;
      /** The focus ring of every control, in the theme the page is shown in at that moment. */
      const focusRings = async (what: string) => {
        const focus = await focusFaults(page);
        controls += focus.controls;
        expect.soft(focus.faults, `${what}: focus shown, with 3:1, and not hidden (2.4.7, 2.4.11, 1.4.11)`).toEqual([]);
      };
      for (const screen of SCREEN_PAGES_AI_OFF) {
        const what = `${screen.name} (${shape.name})`;
        await openScreen(page, pathOf(screen, seed), screen.name);
        const facts = await pageFacts(page);
        titles.push(`${screen.name}: ${facts.title}`);
        expect.soft(facts.title, `${what}: the page has a title of its own (2.4.2)`).toMatch(/\S.* · POII$|^Shared from POII$/);
        expect.soft(facts.heading, `${what}: the page has a main heading (2.4.6)`).not.toBe('');
        if (screen.menu !== false) menus.set(screen.name, facts.menu);
        for (const rule of await hoverRevealRules(page)) hover.add(rule);
        expect.soft((await nameAndFieldFaults(page)).faults, `${what}: names, ids and fields (2.4.4, 2.5.3, 1.4.11, 1.3.1, 4.1.2)`).toEqual([]);
        // The colours: the dark theme's focus rings, and the fields' edges in the other theme too.
        if (shape.first === 'dark') await focusRings(what);
        await showInScheme(page, second, what);
        expect.soft((await nameAndFieldFaults(page)).faults, `${what}, in the ${second} theme: fields have an edge (1.4.11)`).toEqual([]);
        if (second === 'dark') await focusRings(`${what}, in the dark theme`);
        await showInScheme(page, shape.first, what);
        expect.soft((await tabWalkFaults(page)).faults, `${what}: Tab round the page (2.1.1, 2.1.2, 3.2.1)`).toEqual([]);
        expect.soft((await spacingFaults(page)).faults, `${what}: text spacing (1.4.12)`).toEqual([]);
      }
      await testInfo.attach('page titles', { body: titles.join('\n'), contentType: 'text/plain' });
      expect(controls, 'controls were found and focused in the dark theme').toBeGreaterThan(SCREEN_PAGES_AI_OFF.length);
      // 1.4.13: the shell and the pages show nothing on hover or focus of something else. The skip link shows itself
      // when it has focus (it is the focused control, not added content), and title tooltips are the browser's own.
      expect([...hover], 'style rules that show content on hover or focus (1.4.13): review each one').toEqual([]);
      // 3.2.3 and 3.2.6: one menu, the same links in the same order on every page that has it.
      const [firstName, first] = [...menus.entries()][0]!;
      expect(first, 'the menu leads to the Glossary (help)').toContain('/glossary');
      for (const [name, menu] of menus) expect.soft(menu, `${name}: the same menu as ${firstName} (3.2.3, 3.2.6)`).toEqual(first);
    });
  });
}

test.describe('errors on the main forms', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('3.3.1, 3.3.3 and 3.3.7: a form says what is wrong and how to put it right, focus goes to it, and what was typed stays', async ({ page }) => {
    // Add a source: a title and only spaces as the text. Sent with Enter, from the button.
    await page.goto('/sources/new');
    await page.locator('#src-title').fill('A title kept after the error');
    await page.locator('#src-content').fill('   ');
    await page.getByRole('button', { name: 'Save source', exact: true }).focus();
    await page.keyboard.press('Enter');
    const problem = page.getByTestId('problem');
    await expect(problem).toContainText('Paste some text or choose a file.');
    await expect(problem).toHaveAttribute('role', 'alert');
    await expect(problem, 'the button lost focus while it worked: focus goes to the problem').toBeFocused();
    await expect(page.locator('#src-title'), 'what was typed stays (3.3.7)').toHaveValue('A title kept after the error');
    await expect(page).toHaveURL(/\/sources\/new$/);

    // A new project with only spaces as its name.
    await page.goto('/files');
    await page.locator('summary', { hasText: 'New project' }).focus();
    await page.keyboard.press('Enter');
    await page.locator('#new-project-name').fill('   ');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('problem')).toContainText('Give the project a name.');
    await expect(page.locator('#new-project-name')).toHaveValue('   ');

    // A required field left empty: the browser stops the form, puts focus on the field and says what it needs.
    await page.goto('/tokens');
    await page.locator('#token-name').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#token-name')).toBeFocused();
    expect(await page.locator('#token-name').evaluate(el => (el as HTMLInputElement).validationMessage)).not.toBe('');
    await expect(page.getByTestId('problem')).toHaveCount(0);
  });
});

test.describe('signing in', () => {
  test.use({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });

  test('3.3.8: the password can be pasted and filled in by a password manager, with no puzzle to solve', async ({ page }) => {
    await page.goto('/signin');
    await expect(page.locator('#signin-login')).toHaveAttribute('autocomplete', 'username');
    const password = page.locator('#signin-password');
    await expect(password).toHaveAttribute('autocomplete', 'current-password');
    await expect(password).toHaveAttribute('type', 'password');
    // A made-up value, pasted from the clipboard with the keyboard; nothing is sent.
    await page.evaluate(() => navigator.clipboard.writeText('pasted-not-a-password'));
    await password.focus();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(password).toHaveValue('pasted-not-a-password');
    // Nothing to transcribe, recognise or solve: no picture, puzzle or frame in the form.
    await expect(page.getByTestId('signin-form').locator('img, canvas, iframe, audio, video')).toHaveCount(0);
  });
});

test.describe('the reading view\'s single keys', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('2.1.4: J, K, [, ] and ? can be turned off beside their hint, and on again in the list of keys', async ({ page }) => {
    const seed = await screenSeed();
    const read = `/sources/${seed.sourceId}/read`;
    const hint = page.getByTestId('reader-keys-hint');
    // The hint shows once the page's script runs, so no key is pressed before anything listens.
    await page.goto(read);
    await expect(hint).toBeVisible();
    await page.keyboard.press('j');
    await expect(page, 'J opens the first mark').toHaveURL(/[?&]mark=/);
    await page.goto(read);
    await expect(hint).toBeVisible();
    const toggle = page.getByTestId('reader-keys-toggle');
    await expect(toggle).toHaveText('Turn the single keys off');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(hint).toContainText('are off');
    await expect(toggle, 'the switch keeps focus').toBeFocused();
    await page.keyboard.press('j');
    await page.keyboard.press('?');
    await expect(page.getByTestId('reader-keys')).not.toBeVisible();
    expect(new URL(page.url()).searchParams.get('mark'), 'J does nothing while the keys are off').toBeNull();
    // Kept in this browser: the next reading view opens with the keys off, and the switch turns them on.
    await page.reload();
    await expect(page, 'nor later: the page reloaded is still the one without a mark').not.toHaveURL(/[?&]mark=/);
    await expect(page.getByTestId('reader-keys-toggle')).toHaveText('Turn them on');
    await page.getByTestId('reader-keys-toggle').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('?');
    const list = page.getByTestId('reader-keys');
    await expect(list).toBeVisible();
    await expect(list.getByTestId('reader-single-keys')).toBeChecked();
    // 2.1.2: the list is a modal dialog, and Escape closes it.
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
  });

  test('2.1.4: with the site\'s data blocked, the switch still turns the single keys off, until the page is left', async ({ page }) => {
    // As a browser that blocks this site's data answers: reading localStorage at all throws.
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); },
      });
    });
    const seed = await screenSeed();
    const hint = page.getByTestId('reader-keys-hint');
    await page.goto(`/sources/${seed.sourceId}/read`);
    await expect(hint).toBeVisible();
    expect(await page.evaluate(() => { try { return typeof window.localStorage; } catch { return 'blocked'; } })).toBe('blocked');
    const toggle = page.getByTestId('reader-keys-toggle');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(hint).toContainText('are off');
    await expect(toggle).toHaveText('Turn them on');
    await page.keyboard.press('j');
    await page.keyboard.press('?');
    await expect(page.getByTestId('reader-keys')).not.toBeVisible();
    expect(new URL(page.url()).searchParams.get('mark'), 'J does nothing while the keys are off').toBeNull();
    // And on again: J opens the first mark.
    await expect(toggle, 'the switch keeps focus').toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveText('Turn the single keys off');
    await page.keyboard.press('j');
    await expect(page, 'J opens the first mark').toHaveURL(/[?&]mark=/);
  });
});
