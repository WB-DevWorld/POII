import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './security-guard';

// The rest of the reading-first sketch details that need no new API (2 Dec 2026), against the real built API and
// web app (local-owner): Start's ways in and origins (sketches 1 and 13); the reader's "In this document" outline,
// "How marking works", and "Add as evidence to an existing record" (sketch 3); its keys and the current-picture
// pane at 1920 px (sketch 11).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
let made = 0;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** A pasted source with text no other test uses, so it is never deduplicated. */
async function source(request: APIRequestContext, title: string, content: string, extra: Record<string, unknown> = {}) {
  made += 1;
  return post(request, '/v1/sources', { title: `${title} ${runId}-${made}`, kind: 'paste', content: `${content}\n\n(${runId}-${made})`, ...extra });
}

async function mark(request: APIRequestContext, sourceId: string, content: string, passage: string, kind = 'decision', title = passage) {
  const startChar = content.indexOf(passage);
  expect(startChar).toBeGreaterThanOrEqual(0);
  return post(request, '/v1/records', {
    kind, title, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId, startChar, endChar: startChar + passage.length }],
  });
}

const DOC = [
  '# Chameleon standard',
  'Software that adapts to the person.',
  '## Standing requirements',
  'The accessibility target is WCAG 2.2 AA for every screen.',
  'Largest content is shown within 2.5 seconds.',
  '## Adapt the experience',
  'Adaptation changes presentation, never authority.',
].join('\n\n');

async function selectText(page: Page, words: string) {
  await page.evaluate(w => {
    const root = document.getElementById('reading-text')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(w);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(n, i);
      range.setEnd(n, i + w.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`not found: ${w}`);
  }, words);
}

test('Home: paste, upload and an export as the ways in, where each source came from, and the sample in reach', async ({ page, request }) => {
  const standup = await source(request, 'Standup notes', 'We agreed to move the standup.', { origin: { platform: 'Slack' } });
  await page.setViewportSize({ width: 1280, height: 900 });
  // Opened, so it is where the person stopped (GET /v1/me/recent).
  await page.goto(`/sources/${standup.id}/read`);
  await page.goto('/home');
  const bring = page.getByTestId('start-bring');
  await expect(bring.getByRole('link', { name: 'Paste a chat' })).toHaveAttribute('href', '/sources/new#src-content');
  await expect(bring.getByRole('link', { name: 'Upload a file' })).toHaveAttribute('href', '/sources/new#src-file');
  await expect(bring.getByRole('link', { name: 'Open an export' })).toHaveAttribute('href', '/imports');
  // The title leads; then where it is filed and when it was opened; where it came from is a tag after them (ADR-0023 §6).
  const row = page.getByTestId('start-continue').getByRole('link', { name: new RegExp(`Standup notes ${runId}`) });
  await expect(row.locator('> span').first()).toHaveText(new RegExp(`^Standup notes ${runId}-\\d+$`));
  await expect(row.getByTestId('start-row-meta')).toHaveText(/^Not in a folder yet · opened today \d\d:\d\d UTC$/);
  await expect(row.getByTestId('home-row-origin')).toHaveText('Slack');
  await expect(page.getByTestId('start-new-here').getByRole('button', { name: 'Try the two-minute sample conversation' })).toBeVisible();
  // The title is what POII is for (owner decision 21), on a computer and on a phone alike: exactly one main heading,
  // and no greeting on either.
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
  await expect(page.getByTestId('home-purpose')).toBeVisible();
  await expect(page.getByTestId('start-greeting')).toHaveCount(0);
});

test('a document lists its parts with their marks, and says how marking works', async ({ page, request }) => {
  const doc = await source(request, 'Chameleon', DOC);
  const text = `${DOC}\n\n(${runId}-${made})`;
  await mark(request, doc.id, text, 'The accessibility target is WCAG 2.2 AA for every screen.', 'requirement');
  await mark(request, doc.id, text, 'Largest content is shown within 2.5 seconds.', 'requirement');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sources/${doc.id}/read`);
  const outline = page.getByTestId('reader-outline');
  await expect(outline.getByRole('heading', { level: 2 })).toHaveText('In this document');
  await expect(outline.getByRole('listitem')).toHaveText(['Chameleon standard · 2 marks', 'Standing requirements · 2 marks', 'Adapt the experience']);
  await outline.getByRole('link', { name: /Adapt the experience/ }).click();
  await expect(page).toHaveURL(/#part-\d+$/);
  await expect(page.locator(':target')).toHaveText('Adapt the experience');
  await expect(page.getByTestId('reader-how')).toContainText('The document itself never changes.');

  // A text without headings has no outline.
  const plain = await source(request, 'No parts', 'Just one paragraph.');
  await page.goto(`/sources/${plain.id}/read`);
  await expect(page.getByTestId('reader-outline')).toHaveCount(0);
});

test('a selected passage is added as evidence to a record that already exists, and opens as its mark', async ({ page, request }) => {
  const first = await source(request, 'Depot plan', 'Depot plan.\n\nWe ship the depot app in March.');
  const firstText = `Depot plan.\n\nWe ship the depot app in March.\n\n(${runId}-${made})`;
  const title = `Depot app ships in March ${runId}`;
  const record = await mark(request, first.id, firstText, 'We ship the depot app in March.', 'decision', title);
  const second = await source(request, 'Depot follow-up', 'Follow-up.\n\nThe March release of the depot app is still on.');

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sources/${second.id}/read`);
  await selectText(page, 'The March release of the depot app is still on.');
  const cite = page.getByTestId('select-to-mark').getByRole('link', { name: 'Add as evidence to an existing record…' });
  await expect(cite).toHaveAttribute('href', /select=\d+-\d+&cite=1#new-evidence$/);
  await cite.click();

  const card = page.getByTestId('new-evidence');
  await expect(card.getByRole('heading', { level: 2 })).toHaveText('Add as evidence to an existing record');
  await expect(card.getByTestId('new-evidence-none')).toContainText('No record is marked in this source yet');
  await card.getByRole('searchbox', { name: 'Find the record' }).fill(`Depot app ships ${runId}`);
  await card.getByRole('button', { name: 'Find' }).click();
  await expect(page).toHaveURL(/find=/);
  await page.getByTestId('new-evidence').getByRole('radio', { name: new RegExp(title) }).check();
  await page.getByTestId('new-evidence').getByRole('button', { name: 'Add as evidence' }).click();

  // Back in the reading view, the passage now marked and open as the record's evidence.
  await expect(page).toHaveURL(new RegExp(`/sources/${second.id}/read\\?mark=.*notice=evidence-added`));
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText(title);
  const after = await (await request.get(`${api}/v1/records/${record.id}`)).json();
  expect(after.evidence.map((e: { sourceId: string }) => e.sourceId).sort()).toEqual([first.id, second.id].sort());
});

/** Presses a key once the page's script runs (the keys hint shows then), so a key is never pressed too early. */
async function press(page: Page, key: string) {
  await expect(page.getByTestId('reader-keys-hint')).toBeVisible();
  await page.keyboard.press(key);
}

test('keys move between marks and sources; ? lists them', async ({ page, request }) => {
  const content = 'Plan.\n\nAlpha goes first.\n\nBeta goes second.';
  const one = await source(request, 'Keys one', content);
  const text = `${content}\n\n(${runId}-${made})`;
  const a = await mark(request, one.id, text, 'Alpha goes first.');
  await mark(request, one.id, text, 'Beta goes second.');
  const two = await source(request, 'Keys two', 'Another source in the folder.');
  const project = await post(request, '/v1/projects', { name: `Keys ${runId}` });
  const folder = await post(request, '/v1/folders', { projectId: project.id, name: 'Keys' });
  await post(request, '/v1/filing', { sourceIds: [one.id, two.id], folderId: folder.id, home: true }, 200);

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/sources/${one.id}/read`);
  await expect(page.getByTestId('reader-keys-hint')).toContainText('shows all keys');
  await press(page, 'j');
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText('Alpha goes first.');
  await press(page, 'j');
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText('Beta goes second.');
  await press(page, 'k');
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText('Alpha goes first.');
  expect(page.url()).toContain(`mark=${a.evidence[0].id}`);
  await press(page, 'Escape');
  await expect(page.getByTestId('mark-card')).toHaveCount(0);

  await press(page, '?');
  const keys = page.getByTestId('reader-keys');
  await expect(keys).toBeVisible();
  await expect(keys.getByRole('heading', { level: 2 })).toHaveText('Keys for reading');
  await press(page, 'Escape');
  await expect(keys).toBeHidden();

  // [ and ] follow the folder pane's order.
  const order = await page.getByTestId('reader-place').getByRole('link').evaluateAll(links =>
    links.map(l => l.getAttribute('href')).filter((h): h is string => !!h && h.endsWith('/read')),
  );
  const here = order.indexOf(`/sources/${one.id}/read`);
  const neighbour = order[here + 1] ?? order[here - 1];
  await press(page, order[here + 1] ? ']' : '[');
  await expect(page).toHaveURL(new RegExp(`${neighbour}$`));

  // Typing in a field is left alone.
  await page.goto(`/sources/${one.id}/read`);
  await selectText(page, 'Alpha goes first.');
  await page.getByTestId('select-to-mark').getByRole('link', { name: /Decision/ }).click();
  await page.getByLabel('Short title').fill('jk');
  await expect(page.getByLabel('Short title')).toHaveValue('jk');
  await expect(page.getByTestId('mark-card')).toHaveCount(0);
});

test('from 1920 px the current picture sits beside the marks, and leads to the whole picture', async ({ page, request }) => {
  const content = 'Plan.\n\nWe keep the monthly caps.';
  const doc = await source(request, 'Caps', content);
  const record = await mark(request, doc.id, `${content}\n\n(${runId}-${made})`, 'We keep the monthly caps.');
  await post(request, `/v1/records/${record.id}/confirm`, {}, 200);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/sources/${doc.id}/read`);
  await expect(page.getByTestId('reader-picture')).toBeHidden();

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/sources/${doc.id}/read`);
  const pane = page.getByTestId('reader-picture');
  await expect(pane).toBeVisible();
  await expect(pane.getByRole('heading', { level: 2 })).toHaveText('The current picture');
  await expect(pane.getByRole('heading', { level: 3 }).first()).toHaveText(/^Decided now · \d+$/);
  await expect(pane.getByRole('link', { name: 'Open the whole picture' })).toHaveAttribute('href', '/picture');
  // A column of its own after the marks: the text keeps its measure, and nothing runs off the page.
  const [paneBox, railBox, textBox] = await Promise.all([
    pane.boundingBox(),
    page.getByRole('complementary', { name: 'Marked passages' }).boundingBox(),
    page.getByTestId('reading-text').boundingBox(),
  ]);
  expect(paneBox!.x).toBeGreaterThanOrEqual(railBox!.x + railBox!.width - 1);
  expect(railBox!.x).toBeGreaterThanOrEqual(textBox!.x + textBox!.width - 1);
  expect(textBox!.width).toBeGreaterThan(500);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
