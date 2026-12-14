import type { APIRequestContext, Page } from '@playwright/test';
import { drawerOpen, menuOf, WIDTHS, WORDS } from './menu';
import { pathOf, SCREEN_PAGES_AI_OFF, SCREEN_PAGES_MOCK_MODEL, screenSeed, type ScreenPage, type ScreenSeed } from './screens';
import { expect } from './security-guard';
import { test } from './work-screens';

// Every page with JavaScript switched off in the browser (ADR-0015: everything works without AI and without
// JavaScript where possible). A page has to arrive whole. When a route streams its content behind a loading state
// (a loading.tsx, or a <Suspense> that waits for data), the content comes at the end of the document, after the
// footer, in a hidden part that only Next's own script moves into place. Without JavaScript the loading state then
// stays on screen for good. That is why no route has a loading.tsx.
test.use({ javaScriptEnabled: false });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** A conversation in the importer's layout ("### Message N · role · speaker · time"), which reads as messages. */
function conversation(title: string, messages: Array<[role: 'user' | 'assistant', text: string]>): string {
  const lines = [`# ${title}`, ''];
  messages.forEach(([role, text], i) => {
    lines.push(`### Message ${i + 1} · ${role} · ${role === 'user' ? 'Sam' : 'Assistant'} · time unknown`, '', `> ${text}`, '');
  });
  return lines.join('\n');
}

/** The page arrived whole: its heading is in <main>, no loading state shows, and no part waits for a script. */
async function expectWhole(page: Page, what: string) {
  await expect(page.getByTestId('loading'), `${what}: no loading state`).toHaveCount(0);
  // React's streamed parts are hidden elements with ids "S:0", "S:1", …; only Next's script reveals them.
  await expect(page.locator('[hidden][id^="S:"]'), `${what}: no part of the page waits for a script to show it`).toHaveCount(0);
  await expect(page.locator('main h1').first(), `${what}: its heading is in the page`).toBeVisible();
}

test('without JavaScript, a source, its reading view and the records list show their content, and a fold of messages opens', async ({ page, request }) => {
  const title = `No script ${runId}`;
  const decided = `We keep one region for now (${title}).`;
  const content = conversation(title, [
    ['user', decided],
    ['assistant', 'Noted. One region keeps the costs down.'],
    ['user', 'Unrelated: lunch is at noon on Fridays.'],
    ['assistant', 'The weather is fine today.'],
  ]);
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content });
  const startChar = content.indexOf(decided);
  const recordTitle = `One region, no script (${runId})`;
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: recordTitle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + decided.length }],
  });

  // The source.
  await page.goto(`/sources/${source.id}`);
  await expectWhole(page, 'the source');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

  // The old address of its details leads to the Reader, its Details open.
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details$`));
  await expect(page.getByTestId('reader-details')).toBeVisible();
  await page.goto(`/sources/${source.id}/read`);
  await expectWhole(page, 'the reading view');
  await expect(page.getByTestId('reader')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.getByTestId('message')).toHaveCount(4);
  await expect(page.getByTestId('mark-tag')).toHaveCount(1);

  // The panel's three parts are links: "Details", then "This passage" with the mark open, then "Marks".
  await page.getByTestId('reader-details-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details#reader-panel$`));
  await expect(page.getByTestId('reader-details')).toBeVisible();
  await page.getByTestId('mark-tag').click();
  await expect(page.getByTestId('mark-card')).toBeVisible();
  await expect(page.getByTestId('panel-parts').locator('[aria-current="true"]')).toHaveText('This passage');
  await page.getByTestId('panel-parts').getByRole('link', { name: /^Marks/ }).click();
  await expect(page.getByTestId('mark-list').getByRole('listitem')).toHaveCount(1);
  await page.goto(`/sources/${source.id}/read`);

  // Messages 2 to 4 have no marks and fold into one control; it opens without JavaScript.
  const fold = page.getByTestId('fold');
  await expect(fold).toHaveCount(1);
  const lunch = fold.getByTestId('message').filter({ hasText: 'lunch is at noon' });
  await expect(lunch).toBeHidden();
  await fold.locator('summary').click();
  await expect(fold).toHaveAttribute('open', '');
  await expect(lunch).toBeVisible();

  // The records list, newest first, and the record itself.
  await page.goto('/records');
  await expectWhole(page, 'the records list');
  await expect(page.getByTestId('records-list')).toContainText(recordTitle);
  await page.goto(`/records/${record.id}`);
  await expectWhole(page, 'the record');
  await expect(page.getByRole('heading', { level: 1 })).toContainText(recordTitle);
});

test('without JavaScript, the "Archived projects" fold opens, and an archived project and its folder are browsed like any other', async ({ page }) => {
  const seed = await screenSeed();
  await page.goto('/files');
  await expectWhole(page, 'Files and folders');
  const fold = page.getByTestId('files-archived');
  await expect(fold).not.toHaveAttribute('open');
  await fold.locator('summary').click();
  await expect(fold).toHaveAttribute('open', '');
  await fold.locator(`a[data-testid="tree-project"][href="/files?project=${seed.archivedProjectId}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/files\\?project=${seed.archivedProjectId}$`));
  await expectWhole(page, 'an archived project');
  await expect(page.getByTestId('project-archived')).toHaveText('Archived');
  await page.getByTestId('files-folder-row').filter({ hasText: 'Schedules' }).click();
  await expectWhole(page, 'a folder of an archived project');
  await expect(page.getByTestId('files-place-title')).toHaveText('Schedules');
  await expect(page.getByTestId('files-row').filter({ hasText: `Old van schedule ${seed.runId}` })).toBeVisible();
});

/** Each page answers without a server error and arrives whole. */
async function expectEveryWhole(page: Page, screens: ScreenPage[], seed: ScreenSeed) {
  for (const screen of screens) {
    const response = await page.goto(pathOf(screen, seed));
    expect(response?.status() ?? 0, `${screen.name}: answered without a server error`).toBeLessThan(500);
    await expectWhole(page, screen.name);
  }
}

test('without JavaScript, every page arrives whole: its heading in the page, nothing left for a script to show', async ({ page }) => {
  await expectEveryWhole(page, SCREEN_PAGES_AI_OFF, await screenSeed());
});

// The pages of "Work with a model" that need AI on, on the install with the MOCKED model (work-screens.ts).
test('without JavaScript, every page of Work with a model arrives whole too', async ({ page, workSeed }) => {
  test.skip(!workSeed, 'needs DATABASE_URL (as the API under test does) for the install with the mocked model');
  await expectEveryWhole(page, SCREEN_PAGES_MOCK_MODEL, { ...(await screenSeed()), work: workSeed });
});

// The one menu without JavaScript (ADR-0023 §2): its drawer is a native popover, so the button opens it, "Close the
// menu" and Escape close it, and its links and its search form are plain HTML. The page behind takes no focus and no
// click while it is open, by the stylesheet alone.
for (const size of [
  { name: 'a phone', width: 390, height: 844 },
  { name: 'a tablet', width: WIDTHS.tablet + 100, height: 1024 },
]) {
  test(`without JavaScript, on ${size.name} the menu button opens the drawer, the page behind is out of reach, and a link and the search form work`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/records');
    await expectWhole(page, 'the records list');
    const nav = menuOf(page);
    const button = page.getByTestId('menu-open');
    const close = page.getByTestId('menu-close');
    const underThePerson = nav.getByRole('link', { name: 'Glossary', exact: true });
    await expect(button, 'the menu button').toBeVisible();
    await expect(button).toHaveAccessibleName(/^Open the menu/);
    await expect(close, 'the drawer starts closed').toBeHidden();
    await expect(underThePerson, 'the full list is behind the button').toBeHidden();

    // Open with the keyboard: focus goes into the drawer, and stays in it however far Tab is pressed.
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(close, 'the drawer opened without a script').toBeVisible();
    expect(await drawerOpen(page)).toBe(true);
    await expect(close, 'focus moved into the drawer').toBeFocused();
    await expect(underThePerson).toBeVisible();
    const behind = await page.evaluate(() => {
      const out = (el: Element | null) => (el ? getComputedStyle(el).getPropertyValue('interactivity') : 'missing');
      return { main: out(document.querySelector('main')), header: out(document.querySelector('.site-header')), button: out(document.querySelector('.menu-open')) };
    });
    expect(behind, 'the page behind the drawer, and the button under it, take no focus and no click').toEqual({ main: 'inert', header: 'inert', button: 'inert' });
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const el = document.activeElement;
        return !el || el === document.body || el === document.documentElement ? 'the browser' : el.closest('#menu') ? 'the drawer' : 'the page behind';
      });
      expect(where, `Tab ${i + 1} with the drawer open`).not.toBe('the page behind');
    }

    // Escape closes it and gives focus back to the button; "Close the menu" closes it too.
    await page.keyboard.press('Escape');
    await expect(close).toBeHidden();
    await expect(button, 'focus is back on the menu button').toBeFocused();
    await button.click();
    await expect(close).toBeVisible();
    await close.click();
    await expect(close).toBeHidden();
    await expect(underThePerson).toBeHidden();

    // A link of the drawer.
    await button.click();
    await underThePerson.click();
    await expect(page).toHaveURL(/\/glossary$/);
    await expectWhole(page, 'the glossary');
    await expect(close, 'the drawer is closed on the next page').toBeHidden();

    // "Search or jump to" is a plain form to the search page.
    await page.getByTestId('menu-open').click();
    const field = nav.getByRole('searchbox', { name: WORDS.search });
    await field.fill(`menu ${runId}`);
    await field.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/search\\?q=menu(\\+|%20)${runId}$`));
    await expectWhole(page, 'search');
  });
}

test('without JavaScript, on a desktop the side menu lists every item and its links and search form work', async ({ page }) => {
  await page.setViewportSize({ width: WIDTHS.desktop + 180, height: 800 });
  await page.goto('/records');
  await expectWhole(page, 'the records list');
  const nav = menuOf(page);
  await expect(page.getByTestId('menu-open'), 'no menu button on a desktop').toBeHidden();
  for (const name of [WORDS.home, 'Waiting for review', 'The current picture', WORDS.files, 'All projects', 'All records', 'Glossary']) {
    await expect(nav.getByRole('link', { name, exact: true }), name).toBeVisible();
  }
  await nav.getByRole('link', { name: WORDS.files, exact: true }).click();
  await expect(page).toHaveURL(/\/files$/);
  await expectWhole(page, 'Files and folders');
  const field = nav.getByRole('searchbox', { name: WORDS.search });
  await field.fill(`menu ${runId}`);
  // The side menu draws the magnifier inside the field (the New look); Enter sends the form, with no script.
  await field.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/search\\?q=menu(\\+|%20)${runId}$`));
  await expectWhole(page, 'search');
});

// A page without the menu has a small theme switch at its foot (owner decision 19). A page under a secret link (a
// shared page, an invitation) sends on only POII's origin (strict-origin, #376), so the switch's form, posted without
// script, names POII as its origin and the request proxy lets it through, as on any other page.
test('without JavaScript, a shared page and an invitation show the theme switch, and a choice takes hold there', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  for (const path of [`/s/poii_shr_${'S'.repeat(43)}`, `/invitations/poii_inv_${'S'.repeat(43)}`]) {
    await page.goto(path);
    await expectWhole(page, path);
    const choice = (name: string) => page.getByTestId('page-theme').getByRole('button', { name, exact: true });
    await expect(choice('Dark'), `${path}: shown without script`).toBeVisible();
    await choice('Dark').click();
    await expect(page.locator('html'), `${path}: dark at once`).toHaveAttribute('data-theme', 'dark');
    expect(new URL(page.url()).pathname, `${path}: the page stays where it was`).toBe(path);
    await expectWhole(page, `${path}, dark`);
    await expect(choice('Dark'), `${path}: the choice is shown as made`).toHaveAttribute('aria-pressed', 'true');
    await choice('As the device').click();
    await expect(page.locator('html'), `${path}: back to the device`).not.toHaveAttribute('data-theme');
    expect((await context.cookies()).find(c => c.name === 'poii_theme'), `${path}: nothing kept`).toBeUndefined();
  }
});

// Sign-in ends with its own small switch (owner decision 19): with JavaScript off it keeps the address and its next.
test('without JavaScript, the theme switch at the end of the sign-in page works and keeps the address and its next', async ({ page, context }) => {
  const html = page.locator('html');
  const choice = (name: string) => page.getByTestId('page-theme').getByRole('button', { name, exact: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/signin?next=%2Fglossary');
  await expectWhole(page, 'Sign in');
  await choice('Dark').click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expectWhole(page, 'Sign in, dark');
  await expect(page).toHaveURL(/\/signin\?next=%2Fglossary$/);
  await expect(page.locator('input[name="next"]')).toHaveValue('/glossary');
  expect((await context.cookies()).find(c => c.name === 'poii_theme')?.value).toBe('dark');
  await choice('As the device').click();
  await expect(html).not.toHaveAttribute('data-theme');
  expect((await context.cookies()).find(c => c.name === 'poii_theme')).toBeUndefined();
});

// The theme switch (ADR-0023 §3 and §11): a plain form post. With JavaScript off the choice still takes hold at once,
// because the server reads the device's cookie and writes the theme into the page's first HTML.
test('without JavaScript, the theme switch changes the colours at once, keeps the page and its query, and is kept on this device', async ({ page, context }) => {
  const LIGHT_PAGE = 'rgb(244, 243, 238)';
  const DARK_PAGE = 'rgb(14, 21, 19)';
  const html = page.locator('html');
  const body = page.locator('body');
  const choice = (name: string) => page.getByTestId('theme-switch').getByRole('button', { name, exact: true });
  const themeCookie = async () => (await context.cookies()).find(c => c.name === 'poii_theme');

  // A light device, the side menu in view: nothing chosen, so the page follows the device.
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/records?reviewState=candidate');
  await expectWhole(page, 'Waiting for review');
  // The switch follows the person's fold at the foot of the menu, in sight whether the fold is open or not.
  await expect(page.getByTestId('menu-person')).not.toHaveAttribute('open', '');
  await expect(html).not.toHaveAttribute('data-theme');
  await expect(body).toHaveCSS('background-color', LIGHT_PAGE);
  await expect(page.getByTestId('theme-switch').getByText('Theme', { exact: true }), 'the switch has a label in view').toBeVisible();
  await expect(choice('As the device')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'false');
  expect(await themeCookie()).toBeUndefined();

  // Dark: the same page with its query, dark in its first HTML, and the browser's bars follow.
  await choice('Dark').click();
  await expect(page).toHaveURL(/\/records\?reviewState=candidate$/);
  await expectWhole(page, 'Waiting for review, dark');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);
  await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice('As the device')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(1);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#18362d');
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute('content', 'dark');
  // Kept on this device only: a cookie that scripts cannot read and that holds the one word.
  const kept = await themeCookie();
  expect(kept).toMatchObject({ value: 'dark', path: '/', httpOnly: true, sameSite: 'Lax' });
  expect(kept!.expires, 'kept for about a year').toBeGreaterThan(Date.now() / 1000 + 300 * 24 * 60 * 60);

  // The next page arrives dark too, a page without the menu included.
  await page.goto('/glossary');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);
  await page.goto('/signin');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);

  // On a phone the switch is at the foot of the menu's drawer, which opens without a script. Light, chosen on a dark
  // device.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/glossary');
  await page.getByTestId('menu-open').click();
  await expect(choice('Light')).toBeVisible();
  await choice('Light').click();
  await expect(page).toHaveURL(/\/glossary$/);
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(body).toHaveCSS('background-color', LIGHT_PAGE);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0d4a41');
  expect((await themeCookie())?.value).toBe('light');

  // "As the device": the choice is forgotten (no cookie) and the page follows the device again, which is dark here.
  await page.getByTestId('menu-open').click();
  await choice('As the device').click();
  await expect(html).not.toHaveAttribute('data-theme');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);
  expect(await themeCookie()).toBeUndefined();
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
});

// Settings (owner decision 18): one page that gathers the owner's setup pages and the theme. Without JavaScript its
// rows are plain links, each gathered page leads back with a crumb, and its theme switch is a plain form that comes
// back to Settings. Under local-owner the connector is off, so Assistants is not offered, as in the menu.
test('Settings without JavaScript: the pages it gathers, a crumb back from each, and the theme switch', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/settings');
  await expectWhole(page, 'Settings');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Settings');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
  const links = page.getByTestId('settings-page-link');
  const hrefs = await links.evaluateAll(as => as.map(a => a.getAttribute('href')));
  for (const href of ['/settings/people', '/backup', '/tokens']) expect(hrefs, `Settings leads to ${href}`).toContain(href);
  expect(hrefs, 'the connector is off: no Assistants').not.toContain('/settings/connector');
  for (const href of ['/settings/people', '/backup', '/tokens']) {
    await page.goto(href);
    await expectWhole(page, href);
    await expect(page.getByTestId('settings-crumb').getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('href', '/settings');
  }
  await page.goto('/settings');
  const dark = page.getByTestId('settings-theme').getByRole('button', { name: 'Dark', exact: true });
  await expect(dark).toHaveAttribute('aria-pressed', 'false');
  await dark.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('settings-theme').getByRole('button', { name: 'Dark', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

// The pages have no footer (owner decision 11), so the version of POII that is running sits under "Technical
// details" at the end of Settings: closed until opened, and it opens without JavaScript.
test('Settings without JavaScript: the version under Technical details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/settings');
  await expectWhole(page, 'Settings');
  const details = page.getByTestId('settings-version');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.locator('summary')).toHaveText('Technical details');
  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await expect(details.locator('dt')).toHaveText(['Version']);
  await expect(details.locator('dd')).toHaveText(/^(dev|[0-9a-f]{12})$/);
});
