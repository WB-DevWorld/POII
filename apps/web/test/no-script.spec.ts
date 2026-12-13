import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './security-guard';
import { pathOf, SCREEN_PAGES, screenSeed } from './screens';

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

  // Its reading view, reached by the link on the source.
  await page.getByTestId('read-source').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read$`));
  await expectWhole(page, 'the reading view');
  await expect(page.getByTestId('reader')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.getByTestId('message')).toHaveCount(4);
  await expect(page.getByTestId('mark-tag')).toHaveCount(1);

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

// The flat list of sources folded into Files and folders (ADR-0023 §5): its old address, Show, "Add a source" and
// choosing a source for a record all work as plain links and forms.
test('without JavaScript, the old list of sources leads to Files and folders, where Show, "Add a source" and choosing a source for a record work', async ({ page, request }) => {
  const seed = await screenSeed();
  const title = `Archived without script ${runId}`;
  const archived = await post(request, '/v1/sources', { title, kind: 'paste', content: `${title}\n\nOwner: Put away.\n` });
  const patched = await request.patch(`${api}/v1/sources/${archived.id}`, { data: { archived: true } });
  expect(patched.ok(), `archiving: ${await patched.text()}`).toBe(true);
  const row = page.locator(`[data-testid="files-row"][data-source="${archived.id}"]`);

  // The old address with the flat list's "Archived sources": the server leads on, no script needed.
  await page.goto('/sources?archived=true');
  await expect(page).toHaveURL(/\/files\?archived=archived$/);
  await expectWhole(page, 'Files and folders, archived sources');
  await expect(row.getByTestId('files-row-archived')).toHaveText('Archived');

  // Show is a plain form: back to sources in use, where the archived one is apart.
  await page.getByTestId('files-show').getByLabel('Show').selectOption({ label: 'Active sources' });
  await page.getByTestId('files-show').getByRole('button', { name: 'Apply' }).click();
  await expect(page).toHaveURL(/\/files\?archived=active$/);
  await expectWhole(page, 'Files and folders, sources in use');
  await expect(row).toHaveCount(0);

  // "Add a source" is a plain link.
  await page.getByTestId('files-add-source').click();
  await expect(page).toHaveURL(/\/sources\/new$/);
  await expectWhole(page, 'Add a source');

  // Choosing a source for a record: the notice, and titles that lead to "Add as evidence" for it.
  await page.goto(`/files?addTo=${seed.candidateId}&q=${encodeURIComponent(seed.sourceTitle)}`);
  await expectWhole(page, 'Files and folders, choosing a source');
  await expect(page.getByTestId('picking-source')).toBeVisible();
  await page.locator(`[data-testid="files-row"][data-source="${seed.sourceId}"]`).getByTestId('files-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${seed.sourceId}\\?addTo=${seed.candidateId}#add-evidence$`));
  await expectWhole(page, 'the source, adding a passage');
  await expect(page.getByTestId('add-evidence-form')).toBeVisible();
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Schedules');
  await expect(page.getByTestId('files-row').filter({ hasText: `Old van schedule ${seed.runId}` })).toBeVisible();
});

test('without JavaScript, every page arrives whole: its heading in the page, nothing left for a script to show', async ({ page }) => {
  const seed = await screenSeed();
  for (const screen of SCREEN_PAGES) {
    const response = await page.goto(pathOf(screen, seed));
    expect(response?.status() ?? 0, `${screen.name}: answered without a server error`).toBeLessThan(500);
    await expectWhole(page, screen.name);
  }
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
  await expect(html).not.toHaveAttribute('data-theme');
  await expect(body).toHaveCSS('background-color', LIGHT_PAGE);
  await expect(page.getByTestId('theme-switch').getByText('Theme', { exact: true }), 'the switch has a label in view').toBeVisible();
  await expect(choice('Device')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'false');
  expect(await themeCookie()).toBeUndefined();

  // Dark: the same page with its query, dark in its first HTML, and the browser's bars follow.
  await choice('Dark').click();
  await expect(page).toHaveURL(/\/records\?reviewState=candidate$/);
  await expectWhole(page, 'Waiting for review, dark');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);
  await expect(choice('Dark')).toHaveAttribute('aria-pressed', 'true');
  await expect(choice('Device')).toHaveAttribute('aria-pressed', 'false');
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

  // On a phone the switch is at the foot of "More", which opens without a script. Light, chosen on a dark device.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/glossary');
  await page.getByTestId('nav-more').click();
  await expect(choice('Light')).toBeVisible();
  await choice('Light').click();
  await expect(page).toHaveURL(/\/glossary$/);
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(body).toHaveCSS('background-color', LIGHT_PAGE);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0d4a41');
  expect((await themeCookie())?.value).toBe('light');

  // Device: the choice is forgotten (no cookie) and the page follows the device again, which is dark here.
  await page.getByTestId('nav-more').click();
  await choice('Device').click();
  await expect(html).not.toHaveAttribute('data-theme');
  await expect(body).toHaveCSS('background-color', DARK_PAGE);
  expect(await themeCookie()).toBeUndefined();
  await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
});
