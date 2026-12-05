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
