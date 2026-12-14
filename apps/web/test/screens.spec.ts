import type { Page, TestInfo } from '@playwright/test';
import { countWords, menuLink, menuOf, openPersonMenu, waitingInApi, WIDTHS, WORDS } from './menu';
import {
  expectSoundLayout, layoutFaults, openScreen, pathOf, saveScreenshot, SCREEN_PAGES_AI_OFF, SCREEN_PAGES_MOCK_MODEL, SCREEN_SIZES, screenSeed, sizeOptions,
  type ScreenPage, type ScreenSeed, type ScreenSize,
} from './screens';
import { expect } from './security-guard';
import { focusFaults, targetFaults } from './wcag';
import { test } from './work-screens';

// Screen sizes (ADR-0015 §7, Targets table): every page at 320, 390, 768, 1024, 1440 and 2560 px wide, in portrait
// and landscape, and at 200% zoom: no sideways scroll, the menu (its button, its rail or the side menu, by device
// class) and the main heading visible without clipping or overlap, menu controls of at least 44 px, and no control or
// heading anywhere on the page cut or overlapping (measureInBrowser in screens.ts). Assertions only, no pixel
// baselines (see screens.ts). The menu itself, opened and per device class, is at the end of this file.
// And on every page at every size, WCAG 2.2 beyond axe (wcag.ts): every control Tab reaches shows a ring and is not
// hidden behind a sheet or a bar when focused (2.4.7, 2.4.11), and every control is a big enough target (2.5.8).
// The pages of "Work with a model" that need AI on (SCREEN_PAGES_MOCK_MODEL) have a test of their own at each size, on the
// install with the MOCKED model (work-screens.ts), so the walk of every other page needs no model.

/** Lays out each of `screens` at this size and checks it; what is shortened on purpose and the measuring time go in the report. */
async function layOutEvery(page: Page, testInfo: TestInfo, size: ScreenSize, screens: ScreenPage[], seed: ScreenSeed) {
  const shortened: string[] = [];
  let took = 0;
  for (const screen of screens) {
    const what = `${screen.name} at ${size.name}`;
    await openScreen(page, pathOf(screen, seed), screen.name);
    const found = await expectSoundLayout(page, what, { menu: screen.menu !== false });
    shortened.push(...found.truncated.map(line => `${screen.name}: ${line}`));
    took += found.took;
    await saveScreenshot(page, `${size.name} ${screen.name}`);
    expect.soft((await focusFaults(page)).faults, `${what}: focus shown and not hidden (2.4.7, 2.4.11)`).toEqual([]);
    expect.soft((await targetFaults(page)).faults, `${what}: target size (2.5.8)`).toEqual([]);
  }
  // For a person to read: what is shortened on purpose (and where its full words are), and the measuring time.
  testInfo.annotations.push({ type: `measured ${screens.length} pages in the browser`, description: `${Math.round(took)} ms` });
  if (shortened.length) await testInfo.attach(`shortened on purpose at ${size.name}`, { body: shortened.join('\n'), contentType: 'text/plain' });
  if (process.env.LAYOUT_LOG) console.log([`[${size.name}] measured in ${Math.round(took)} ms`, ...shortened].join('\n'));
}

for (const size of SCREEN_SIZES) {
  test.describe(size.name, () => {
    test.use(sizeOptions(size));

    test(`every page lays out at ${size.name}`, async ({ page }, testInfo) => {
      test.setTimeout(420_000);
      await layOutEvery(page, testInfo, size, SCREEN_PAGES_AI_OFF, await screenSeed());
    });

    // The pages of "Work with a model" that need a model's answer, on the install with the MOCKED model (work-screens.ts).
    test(`every page of Work with a model lays out at ${size.name}`, async ({ page, workSeed }, testInfo) => {
      test.skip(!workSeed, 'needs DATABASE_URL (as the API under test does) for the install with the mocked model');
      await layOutEvery(page, testInfo, size, SCREEN_PAGES_MOCK_MODEL, { ...(await screenSeed()), work: workSeed });
    });
  });
}

test.describe('the layout check itself', () => {
  test.use(sizeOptions(SCREEN_SIZES.find(size => size.width === 390)!));

  test('it finds controls cut, off the window, overlapping, under words or under a bar fixed to the window, and leaves what is hidden or scrolls on purpose', async ({ page }) => {
    await openScreen(page, '/glossary');
    expect(await layoutFaults(page), 'the page as it is').toEqual({ faults: [], truncated: [] });
    // Made-up faults, styled through the style object (the Content-Security-Policy allows it, not style="").
    await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const add = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element, style: Partial<CSSStyleDeclaration>, text = '') => {
        const el = document.createElement(tag);
        Object.assign(el.style, style);
        el.textContent = text;
        parent.append(el);
        return el;
      };
      const narrow = add('div', main, { width: '150px', overflow: 'hidden' });
      add('button', narrow, { width: '260px' }, 'Cut probe');
      add('button', narrow, { width: '260px' }, 'Hidden probe').className = 'visually-hidden';
      const closed = add('details', narrow, {});
      add('summary', closed, {}, 'Fold');
      add('button', closed, { width: '260px' }, 'Folded probe');
      add('button', add('div', main, { width: '150px', overflowX: 'auto' }), { width: '260px' }, 'Scrolled probe');
      add('button', document.body, { position: 'fixed', top: '200px', right: '-40px', width: '120px' }, 'Off probe');
      const stack = add('div', main, { position: 'relative' });
      add('button', stack, {}, 'Under probe');
      add('a', stack, { position: 'absolute', top: '4px', left: '20px' }, 'Over probe').href = '#';
      const worded = add('div', main, { position: 'relative', marginTop: '24px' });
      add('button', worded, {}, 'Worded probe');
      add('span', worded, { position: 'absolute', top: '4px', left: '8px' }, 'Loose words');
      // Words straight inside a closed fold, with a control laid where they would be if it were open.
      const foldedWords = add('div', main, { position: 'relative', width: '150px', height: '200px' });
      const fold = add('details', foldedWords, {});
      add('summary', fold, {}, 'Note');
      fold.append('Folded words that a closed fold does not draw, long enough to wrap onto several lines here');
      add('button', foldedWords, { position: 'absolute', top: '56px', left: '0', width: '150px', height: '120px' }, 'Folded words probe');
      const shortened = { width: '60px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' };
      add('div', main, shortened, 'Shortened probe whose words are nowhere else');
      add('div', main, shortened, 'Titled probe with its words in a title').title = 'Titled probe with its words in a title';
      add('input', main, { width: '80px' }).placeholder = 'Placeholder probe, too long for its field';
      const valued = add('input', main, { width: '80px' });
      valued.name = 'Value probe';
      valued.value = 'A value longer than its field, which scrolls in it';
      // A bar fixed to the foot of the window (as the bar for marking a selection is), and a control at the very end
      // of the document, which no scrolling brings clear of it. (The shell itself has no such bar any more.)
      add('button', add('div', document.body, { position: 'fixed', left: '0', right: '0', bottom: '0', height: '60px' }), {}, 'Bar probe');
      add('button', document.body, {}, 'Bottom probe');
    });
    const { faults, truncated } = await layoutFaults(page);
    for (const fault of [
      'button "Cut probe" is cut at the side by div',
      'button "Off probe" runs off the window sideways',
      'button "Under probe" and a "Over probe" overlap',
      'the words "Loose words" are drawn over button "Worded probe"',
      'div "Shortened probe whose words are nowhere else": its words are cut (an ellipsis, and the full words are nowhere else)',
      'input "Placeholder probe, too long for its field": its placeholder is cut',
      'button "Bottom probe" stays under a bar fixed to the window',
    ]) {
      expect(faults.some(found => found.startsWith(fault)), `finds: ${fault}\nfound:\n${faults.join('\n')}`).toBe(true);
    }
    expect(faults.filter(found => /"(Hidden|Folded|Scrolled|Titled|Value) probe|"Folded words/.test(found)), 'leaves what is hidden or scrolls on purpose').toEqual([]);
    expect(truncated).toEqual(['div "Titled probe with its words in a title" is shortened with an ellipsis; the full words are in its title']);
  });
});

// The one menu (ADR-0023 §2 and §4), per device class: a menu button and a drawer on a phone, an icon rail whose
// button opens the same drawer on a tablet, a side menu on a desktop. Under local-owner (as here) the owner has no
// session cookie, so Account and Sign out are not offered, and the connector is off, so neither is Assistants.
const WAYS_IN = [WORDS.home, 'Waiting for review', 'The current picture', WORDS.files];
const UNDER_THE_PERSON = ['Settings', 'Sources', 'Current decisions', 'All records', 'Topics and tags', 'Import', 'Export', 'Backup', 'AI spending', 'People',
  // Under "Advanced", in the same fold.
  'Rules', 'Tokens', 'Glossary', 'Shared links'];
/** The menu's fixed items in their order; the person's projects and what they opened last stand between them. */
const FIXED = [WORDS.newChat, ...WAYS_IN, 'All projects', WORDS.spendingToday, ...UNDER_THE_PERSON];

/** The words of the menu's links in order, without the mark at its head, the projects and the recent items (they are the person's own). */
const fixedLinks = (page: Page) =>
  page.getByTestId('menu').locator('a[href]').evaluateAll(links =>
    links
      .filter(a => !a.closest('[data-testid="menu-recent"], [data-testid="menu-brand"]') && (!a.closest('[data-testid="menu-projects"]') || a.getAttribute('href') === '/files#projects'))
      .map(a => (a.querySelector('.nav-label')?.textContent ?? '').trim()),
  );

/** Every control the open menu shows is at least 44 px wide and high. */
async function expectLargeControls(page: Page, what: string) {
  const small = await page.getByTestId('primary-nav').locator('a[href], button, input').evaluateAll(controls =>
    controls
      .filter(el => el.checkVisibility({ visibilityProperty: true }))
      .map(el => ({ name: (el.getAttribute('aria-label') ?? el.textContent ?? el.getAttribute('placeholder') ?? '').trim().slice(0, 40), box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44)
      .map(({ name, box }) => `${name} is ${Math.round(box.width)}×${Math.round(box.height)} px`),
  );
  expect(small, `${what}: every menu control is at least 44 px`).toEqual([]);
}

/** Tab, `presses` times: where focus was each time, as "menu", "page" (anything behind the drawer) or "browser". */
async function tabWalk(page: Page, presses: number): Promise<Set<string>> {
  const seen = new Set<string>();
  for (let i = 0; i < presses; i++) {
    await page.keyboard.press('Tab');
    seen.add(await page.evaluate(() => {
      const el = document.activeElement;
      return !el || el === document.body ? 'browser' : el.closest('#menu') ? 'menu' : 'page';
    }));
  }
  return seen;
}

test.describe('the one menu per device class', () => {
  test('phone: a menu button with the count in the top bar; it opens the drawer with everything; Close, Escape and a tap beside it close it', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await screenSeed();
    await page.goto('/');
    const nav = menuOf(page);
    const button = page.getByTestId('menu-open');
    const menu = page.getByTestId('menu');
    // The landmark is in sight and holds the button; the button stands at the start of the top bar.
    await expect(nav).toBeVisible();
    await expect(nav.getByTestId('menu-open')).toBeVisible();
    const at = (await button.boundingBox())!;
    expect(at.x).toBeLessThan(40);
    expect(at.y + at.height).toBeLessThanOrEqual((await page.locator('.site-header').boundingBox())!.height + 1);
    expect(Math.min(at.width, at.height)).toBeGreaterThanOrEqual(44);
    // No bar at the foot of the screen any more.
    expect(await nav.evaluate(el => getComputedStyle(el).position)).not.toBe('fixed');
    // The count: in the button's name in words, and as a figure beside its icon.
    const count = await waitingInApi(page);
    expect(count, 'the seed has records awaiting review').toBeGreaterThan(0);
    const words = countWords(count);
    await expect(button).toHaveAccessibleName(words.button);
    await expect(button.locator('.menu-count')).toHaveText(words.figure!);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    // Closed: none of the menu's items is in sight or takes Tab; the way to search stands in the top bar.
    await expect(menu).toBeHidden();
    await expect(nav.getByRole('link', { name: 'Glossary' })).toBeHidden();
    await expect(page.getByTestId('header-search')).toBeVisible();
    await expect(page.getByTestId('header-search')).toHaveAccessibleName(WORDS.search);
    // The top bar: the menu button, the page's title, search and New chat (ADR-0023 §2). Home's title is its menu
    // label, whatever its heading says; elsewhere the bar takes the page's own heading.
    await expect(page.getByTestId('top-title')).toBeVisible();
    await expect(page.getByTestId('top-title')).toHaveText(WORDS.home);
    await expect(page.getByTestId('header-new-chat')).toHaveAccessibleName(WORDS.newChat);
    await expect(page.getByTestId('header-new-chat')).toHaveAttribute('href', '/ask');

    await button.click();
    await expect(menu).toBeVisible();
    // A drawer from the left edge, the height of the screen, 304 px or 86% of a narrow screen.
    const box = (await menu.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.y).toBe(0);
    expect(box.height).toBeCloseTo(844, 0);
    expect(box.width).toBeCloseTo(Math.min(304, 390 * 0.86), 0);
    // Focus goes into the drawer, to "Close the menu"; the button says the menu is open.
    await expect(page.getByRole('button', { name: 'Close the menu' })).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    // Everything, in the decided order, each named in full; the drawer is headed by the mark.
    expect(await fixedLinks(page)).toEqual(FIXED);
    await expect(page.getByTestId('menu-brand')).toBeVisible();
    await expect(nav.getByRole('searchbox', { name: WORDS.search })).toBeVisible();
    // The person's lists are folded under their name until asked for.
    await expect(nav.getByRole('link', { name: 'Glossary', exact: true })).toBeHidden();
    await openPersonMenu(page);
    await expect(nav.getByRole('link', { name: 'Glossary', exact: true })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Waiting for review', exact: true })).toHaveAccessibleDescription(words.item!);
    await expect(page.getByTestId('menu-waiting-count')).toContainText(words.figure!);
    await expect(nav.getByRole('link', { name: 'The current picture', exact: true })).toHaveAttribute('href', '/picture');
    await expect(nav.getByRole('link', { name: WORDS.files, exact: true })).toHaveAttribute('href', '/files');
    await expect(nav.getByRole('link', { name: WORDS.newChat, exact: true })).toHaveAttribute('href', '/ask');
    await expect(nav.getByRole('link', { name: WORDS.home, exact: true })).toHaveAttribute('aria-current', 'page');
    await expectLargeControls(page, 'the phone drawer');
    // The page behind takes no focus: Tab stays in the drawer (or leaves for the browser's own controls).
    expect([...(await tabWalk(page, 60))].sort(), 'Tab never reaches the page behind the drawer').not.toContain('page');
    await saveScreenshot(page, 'menu phone drawer');

    // Escape closes it and focus is back on the menu button.
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    // "Close the menu" closes it.
    await button.click();
    await page.getByRole('button', { name: 'Close the menu' }).click();
    await expect(menu).toBeHidden();
    // A tap beside the drawer closes it, and goes nowhere.
    await button.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(380, 600);
    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/\/$/);
    // A link in it leads to its page, which arrives with the drawer closed.
    await (await menuLink(page, 'Glossary')).click();
    await expect(page).toHaveURL(/\/glossary$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Glossary');
    await expect(page.getByTestId('menu')).toBeHidden();
  });

  for (const size of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }]) {
    test(`tablet (${size.width}×${size.height}): an icon rail with the ways in; its button, with the count, opens the same drawer`, async ({ page }) => {
      await page.setViewportSize(size);
      await screenSeed();
      await page.goto('/files');
      const nav = menuOf(page);
      const rail = (await nav.boundingBox())!;
      expect(rail.x).toBe(0);
      expect(rail.width).toBeCloseTo(76, 0); // 76 px, its edge included
      // Icons over a short word; each link named in full for a screen reader and for speech. The mark heads the rail and
      // the menu button closes it (the New look), in that order for the eye and for Tab.
      await expect(nav.locator('.nav-short:visible')).toHaveText(['New chat', 'Search', 'Home', 'Waiting', 'Picture', 'Files', 'Menu']);
      await expect(page.getByTestId('menu-brand')).toBeVisible();
      for (const name of [WORDS.newChat, ...WAYS_IN]) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(nav.getByRole('link', { name: WORDS.files, exact: true })).toHaveAttribute('aria-current', 'page');
      // What the rail has no room for is not in sight; the way to search is the rail's magnifier, which opens the search
      // page, and there is no bar over the page (the New look).
      await expect(nav.getByRole('link', { name: 'Glossary' })).toBeHidden();
      await expect(nav.getByRole('searchbox')).toBeHidden();
      await expect(nav.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
      await expect(page.getByTestId('header-search')).toBeHidden();
      await expect(page.getByTestId('top-title')).toBeHidden();
      await expectLargeControls(page, 'the rail');
      const button = page.getByTestId('menu-open');
      const words = countWords(await waitingInApi(page));
      await expect(button).toHaveAccessibleName(words.button);
      await expect(button.locator('.menu-count')).toHaveText(words.figure!);

      // The button opens the drawer the phone uses, over the rail, with every item.
      await button.click();
      const menu = page.getByTestId('menu');
      const box = (await menu.boundingBox())!;
      expect(box.x).toBe(0);
      expect(box.width).toBeCloseTo(304, 0);
      expect(box.height).toBeCloseTo(size.height, 0);
      await expect(page.getByRole('button', { name: 'Close the menu' })).toBeFocused();
      expect(await fixedLinks(page)).toEqual(FIXED);
      await expect(nav.getByRole('searchbox', { name: WORDS.search })).toBeVisible();
      await openPersonMenu(page);
      await expect(nav.getByRole('link', { name: 'Backup', exact: true })).toBeVisible();
      await expectLargeControls(page, 'the tablet drawer');
      expect([...(await tabWalk(page, 60))].sort(), 'Tab never reaches the page behind the drawer').not.toContain('page');
      await saveScreenshot(page, `menu rail with drawer ${size.width}`);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Close the menu' })).toBeHidden();
      await expect(button).toBeFocused();
      // The page did not move when the drawer opened and closed: the rail kept its place.
      expect((await nav.boundingBox())!.width).toBeCloseTo(rail.width, 0);
    });
  }

  test('desktop: a side menu listing everything, no menu button, the current page marked', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await screenSeed();
    await page.goto('/records?reviewState=candidate');
    const nav = menuOf(page);
    const side = (await nav.boundingBox())!;
    expect(side.x).toBe(0);
    expect(side.width).toBeCloseTo(272, 0); // 272 px, its edge included
    await expect(page.getByTestId('menu-open')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Close the menu' })).toBeHidden();
    await expect(page.getByTestId('header-search')).toBeHidden();
    await expect(page.getByTestId('menu-brand')).toBeVisible();
    expect(await fixedLinks(page)).toEqual(FIXED);
    // The person's lists are folded under their initials and name, and open on a click (a <details>, no script).
    await expect(nav.getByRole('link', { name: 'Glossary', exact: true })).toBeHidden();
    await openPersonMenu(page);
    for (const name of FIXED) await expect(nav.getByRole('link', { name, exact: name !== WORDS.spendingToday })).toBeVisible();
    // A window of 900 px: the side menu scrolls with the page, never in a box of its own.
    expect(await page.locator('.nav-scroll').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await expect(nav.getByRole('searchbox', { name: WORDS.search })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Waiting for review', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'All records', exact: true })).not.toHaveAttribute('aria-current', 'page');
    const words = countWords(await waitingInApi(page));
    await expect(nav.getByRole('link', { name: 'Waiting for review', exact: true })).toHaveAccessibleDescription(words.item!);
    await expect(page.getByTestId('menu-waiting-count')).toContainText(words.figure!);
    // AI spending today is the menu's own line, with a figure; the page keeps its name and its own item.
    await expect(page.getByTestId('menu-spending')).toHaveAttribute('href', '/settings/ai');
    await expect(page.getByTestId('menu-spending')).toContainText(new RegExp(`${WORDS.spendingToday}\\s*USD \\d+\\.\\d\\d`));
    // Whether AI is on: one quiet line under it, in words, not a pill; and no footer under the page (owner decision 11).
    const ai = page.getByTestId('ai-pill');
    await expect(ai).toHaveText('AI off');
    expect(await ai.evaluate(el => ({ tag: el.tagName, inFoot: !!el.closest('.menu-foot'), edge: getComputedStyle(el).borderTopStyle }))).toEqual({ tag: 'P', inFoot: true, edge: 'none' });
    const spending = (await page.getByTestId('menu-spending').boundingBox())!;
    expect((await ai.boundingBox())!.y, 'the AI line is under what AI cost today').toBeGreaterThanOrEqual(spending.y + spending.height - 1);
    await expect(page.locator('footer')).toHaveCount(0);
    await expectLargeControls(page, 'the side menu');
    await page.goto('/records');
    // On a page it holds, the person's list arrives open.
    await expect(page.getByTestId('menu-person')).toHaveAttribute('open', '');
    await expect(nav.getByRole('link', { name: 'All records', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Waiting for review', exact: true })).not.toHaveAttribute('aria-current', 'page');
    // One page, one current item: on AI spending, the item under the person, not the line with the figure.
    await page.goto('/settings/ai');
    await expect(nav.locator('[aria-current="page"]')).toHaveText(['AI spending']);
    await saveScreenshot(page, 'menu side');
  });

  test(`the three classes switch at ${WIDTHS.tablet} and ${WIDTHS.desktop} px`, async ({ page }) => {
    const shape = async (width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/glossary');
      return {
        button: await page.getByTestId('menu-open').isVisible(),
        waysIn: await menuOf(page).getByRole('link', { name: 'The current picture', exact: true }).isVisible(),
        everything: await menuOf(page).getByRole('link', { name: 'Glossary', exact: true }).isVisible(),
      };
    };
    expect(await shape(WIDTHS.tablet - 1), `${WIDTHS.tablet - 1} px: a phone`).toEqual({ button: true, waysIn: false, everything: false });
    expect(await shape(WIDTHS.tablet), `${WIDTHS.tablet} px: a tablet`).toEqual({ button: true, waysIn: true, everything: false });
    expect(await shape(WIDTHS.desktop - 1), `${WIDTHS.desktop - 1} px: a tablet`).toEqual({ button: true, waysIn: true, everything: false });
    expect(await shape(WIDTHS.desktop), `${WIDTHS.desktop} px: a desktop`).toEqual({ button: false, waysIn: true, everything: true });
  });

  test('the count on the menu button and on "Waiting for review" is the review queue', async ({ page, request }) => {
    const seed = await screenSeed();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/glossary');
    const before = await waitingInApi(page);
    await expect(page.getByTestId('menu-open')).toHaveAccessibleName(countWords(before).button);
    // One more record awaiting review: the next page says one more.
    const api = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
    const added = await request.post(`${api}/v1/records`, {
      data: { kind: 'requirement', title: `Counted in the menu ${Date.now().toString(36)}`, statementMode: 'quoted', statedRole: 'third_party', evidence: [{ sourceId: seed.sourceId, startChar: 0, endChar: 5 }] },
    });
    expect(added.status(), await added.text()).toBe(201);
    await page.goto('/glossary');
    expect(await waitingInApi(page)).toBe(before + 1);
    await expect(page.getByTestId('menu-open')).toHaveAccessibleName(countWords(before + 1).button);
    await expect(page.getByTestId('menu-open').locator('.menu-count')).toHaveText(countWords(before + 1).figure!);
    await (await menuLink(page, 'Waiting for review')).click();
    await expect(page).toHaveURL(/\/records\?reviewState=candidate$/);
  });

  test('"Search or jump to" loads the search page; Ctrl K moves to it, opens the drawer for it, and can be switched off', async ({ page }) => {
    const seed = await screenSeed();
    await page.setViewportSize({ width: 1280, height: 800 });
    await openScreen(page, '/glossary');
    const field = menuOf(page).getByRole('searchbox', { name: WORDS.search });
    await expect(page.getByTestId('menu-search-hint')).toHaveText('Ctrl K moves here');
    await page.keyboard.press('Control+k');
    await expect(field).toBeFocused();
    await page.keyboard.type(seed.word);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/search\\?q=${seed.word}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Search results');
    await expect(page.getByTestId('source-hits')).toContainText(seed.sourceTitle);

    // On a phone the field is in the closed drawer: Ctrl K opens it and moves there.
    await page.setViewportSize({ width: 390, height: 844 });
    await openScreen(page, '/glossary');
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('menu')).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.press('Escape');

    // Switched off with the reading view's keys: nothing happens, and the hint is gone.
    await page.evaluate(() => window.localStorage.setItem('poii-reader-keys', 'off'));
    await openScreen(page, '/glossary');
    await expect(page.getByTestId('menu-search-hint')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('menu')).toBeHidden();
    await page.evaluate(() => window.localStorage.removeItem('poii-reader-keys'));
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
    // Content-Security-Policy allows): the reduced-motion rule in globals.css takes both away.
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
});
