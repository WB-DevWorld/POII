import { expect, test } from './security-guard';
import { expectSoundLayout, layoutFaults, openScreen, pathOf, saveScreenshot, SCREEN_PAGES, SCREEN_SIZES, screenSeed, sizeOptions } from './screens';
import { focusFaults, targetFaults } from './wcag';

// Screen sizes (ADR-0015 §7, Targets table): every page at 320, 390, 768, 1024, 1440 and 2560 px wide, in portrait
// and landscape, and at 200% zoom: no sideways scroll, the navigation and the main heading visible without
// clipping or overlap, navigation controls of at least 44 px, and no control or heading anywhere on the page cut or
// overlapping (measureInBrowser in screens.ts). Assertions only, no pixel baselines (see screens.ts).
// And on every page at every size, WCAG 2.2 beyond axe (wcag.ts): every control Tab reaches shows a ring and is not
// hidden behind a sheet or a bar when focused (2.4.7, 2.4.11), and every control is a big enough target (2.5.8).
for (const size of SCREEN_SIZES) {
  test.describe(size.name, () => {
    test.use(sizeOptions(size));

    test(`every page lays out at ${size.name}`, async ({ page }, testInfo) => {
      test.setTimeout(420_000);
      const seed = await screenSeed();
      const shortened: string[] = [];
      let took = 0;
      for (const screen of SCREEN_PAGES) {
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
      testInfo.annotations.push({ type: `measured ${SCREEN_PAGES.length} pages in the browser`, description: `${Math.round(took)} ms` });
      if (shortened.length) await testInfo.attach(`shortened on purpose at ${size.name}`, { body: shortened.join('\n'), contentType: 'text/plain' });
      if (process.env.LAYOUT_LOG) console.log([`[${size.name}] measured in ${Math.round(took)} ms`, ...shortened].join('\n'));
    });
  });
}

test.describe('the layout check itself', () => {
  test.use(sizeOptions(SCREEN_SIZES.find(size => size.width === 390)!));

  test('it finds controls cut, off the window, overlapping, under words or under the bottom bar, and leaves what is hidden or scrolls on purpose', async ({ page }) => {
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
      const shortened = { width: '60px', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' };
      add('div', main, shortened, 'Shortened probe whose words are nowhere else');
      add('div', main, shortened, 'Titled probe with its words in a title').title = 'Titled probe with its words in a title';
      add('input', main, { width: '80px' }).placeholder = 'Placeholder probe, too long for its field';
      const valued = add('input', main, { width: '80px' });
      valued.name = 'Value probe';
      valued.value = 'A value longer than its field, which scrolls in it';
      add('button', document.body, {}, 'Bottom probe'); // after the shell, so past the room it keeps for the bottom bar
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
    expect(faults.filter(found => /"(Hidden|Folded|Scrolled|Titled|Value) probe/.test(found)), 'leaves what is hidden or scrolls on purpose').toEqual([]);
    expect(truncated).toEqual(['div "Titled probe with its words in a title" is shortened with an ellipsis; the full words are in its title']);
  });
});

test.describe('the navigation per device class', () => {
  test('phone: a bottom bar with five ways in and More; More opens a sheet with the rest', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    const bar = await nav.boundingBox();
    expect(bar!.y + bar!.height).toBeCloseTo(844, 0);
    await expect(nav.locator('.nav-primary .nav-short:visible')).toHaveText(['Start', 'Files', 'Waiting', 'Picture', 'Ask', 'More']);
    // Each item is named in full for screen readers, whatever short word shows under its icon.
    await expect(nav.getByRole('link', { name: 'Waiting for review' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'The current picture' })).toHaveAttribute('href', '/picture');
    await expect(nav.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files');
    await expect(nav.getByRole('link', { name: 'Ask POII' })).toHaveAttribute('href', '/ask');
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
    // A page of the lower part of the menu (/decisions was one until it folded into Records, ADR-0023 §5).
    await page.goto('/labels');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link', { name: 'Topics and tags' })).toHaveAttribute('aria-current', 'page');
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
    for (const name of ['Start', 'Files and folders', 'Sources', 'The current picture', 'Ask POII', 'Search', 'Current decisions', 'Topics and tags', 'Rules', 'Import', 'Export', 'Backup', 'Tokens', 'Glossary']) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await page.goto('/records');
    await expect(nav.getByRole('link', { name: 'All records' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Waiting for review' })).not.toHaveAttribute('aria-current', 'page');
  });
});
