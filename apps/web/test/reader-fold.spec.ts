import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './security-guard';

// ADR-0023 §5: the details page of a source (/sources/<id>) folds into the Reader's "Details". Owner rule C3: before
// the fold, every function and link of the old page, where it lands in the Reader, and a test that it works there.
//
//   On the details page                                  In the Reader (/sources/<id>/read)
//   "Read with marks" (read-source)                      the Reader itself
//   Share… (share-item)                                  Details, fold "Share and archive": "Share by link"
//   kind, may go to AI, archived (tags)                  Details, the tags at its top; the head's tag line
//   Created, Records citing it, Revisions (facts)        Details, fold "Where it came from"; the versions' count
//   Media type, Origin entries, lines/bytes/sha          Details, fold "Technical details"
//   revision links (?revision=)                          Details, fold "Versions": "Version N", opens the Reader there
//   ?notice= (after a change)                            the Reader's notice, the same words (lib/notices.ts)
//   the passage of a link (?start=&end=#span)            the Reader at the passage (reading-place.spec.ts)
//   "Draft records with AI" (ai-link)                    Details, fold "AI and this source": "Find decisions in this file"
//   ?addTo=<record>#add-evidence (AddEvidenceForm)       "This passage", and the open mark's "Add another passage…"
//   "Write a record" (CandidateForm, #candidate)         Details, fold "Write a record"
//   Records citing this source (citing-records),         Details, fold "Records that quote it" (citing-records), every
//     each with "Add another passage from this source"     version's, each with the same link; also "Marks" and the card
//   Already in POII (#recognition)                       Details, fold "Already in POII"; the head's "% already"
//   Links (#links, #add-link, ?linkq=, ?linkTo=)         Details, fold "Links to other sources", open while linking
//   Labels (#labels, #suggested)                         Details, fold "Labels"; the head's suggestion link
//   Never send to AI / Allow sending to AI               Details, fold "AI and this source"
//   Archive / Unarchive                                  Details, fold "Share and archive"
//   Add a revision (text or a file, a note)              Details, fold "Versions": "Add a version"
//   Delete (a reason, the check box)                     Details, fold "Delete", with what is lost and what stays
//   the passage marking form without JavaScript          "Write a record" takes the characters typed, as before
//
// The details page's address leads here with its query (lib/folds.ts sourceFold; the last tests below). These tests drive each function from the Reader, against the real built API and web app.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
let seeded = 0;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function seedSource(request: APIRequestContext) {
  const tag = `${runId}-${++seeded}`;
  const content = `Depot rules ${tag}\n\nThe gate opens at six.\nVisitors sign in at the desk.\nThe yard is closed on Sundays.\n`;
  const source = await post(request, '/v1/sources', { title: `Depot rules ${tag}`, kind: 'paste', content });
  return { id: source.id as string, content, title: `Depot rules ${tag}` };
}

const details = (page: Page) => page.getByTestId('reader-details');
const fold = (page: Page, name: string) => details(page).getByTestId(name);
async function openFold(page: Page, name: string) {
  const f = fold(page, name);
  if ((await f.getAttribute('open')) === null) await f.locator('summary').first().click();
  await expect(f).toHaveAttribute('open', '');
  return f;
}

/** Selects `needle` in the Reader's text the way a person would, through the DOM selection. */
async function selectText(page: Page, needle: string) {
  await page.locator('#reading-text').evaluate((root, text) => {
    for (const chunk of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = chunk.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
}

test('never send to AI, then allow it again, and archive, then unarchive: each back in Details with its notice', async ({ page, request }) => {
  const source = await seedSource(request);
  await page.goto(`/sources/${source.id}/read?panel=details`);
  await fold(page, 'details-never-send').getByRole('button', { name: 'Never send to AI' }).click();
  await page.waitForURL(new RegExp(`/sources/${source.id}/read\\?panel=details&notice=updated#reader-panel$`));
  await expect(page.getByText('Source updated.')).toBeVisible();
  await expect(page.getByTestId('reader-never-send')).toHaveText('Never sent to AI');
  await expect(fold(page, 'details-ai-state')).toContainText('never sent to an AI provider');
  await fold(page, 'details-never-send').getByRole('button', { name: 'Allow sending to AI' }).click();
  await page.waitForURL(/notice=updated/);
  await expect(page.getByTestId('reader-never-send')).toHaveCount(0);

  const share = await openFold(page, 'details-share-fold');
  await share.getByRole('button', { name: 'Archive' }).click();
  await page.waitForURL(/panel=details&notice=updated/);
  await expect(page.getByTestId('reader-archived')).toHaveText('Archived');
  await expect(fold(page, 'details-archived')).toContainText('Archived since');
  await (await openFold(page, 'details-share-fold')).getByRole('button', { name: 'Unarchive' }).click();
  await page.waitForURL(/panel=details&notice=updated/);
  await expect(page.getByTestId('reader-archived')).toHaveCount(0);
  const r = await request.get(`${api}/v1/sources/${source.id}`);
  const after = await r.json();
  expect(after.aiAllowed).toBe(true);
  expect(after.archivedAt).toBeNull();
});

test('add a version: the Reader opens at it, Details still open, with the notice and two versions', async ({ page, request }) => {
  const source = await seedSource(request);
  await page.goto(`/sources/${source.id}/read?panel=details`);
  const versions = await openFold(page, 'details-versions-fold');
  await versions.getByTestId('details-add-version').locator('summary').click();
  await page.locator('#rev-content').fill(`${source.content}The gate closes at ten.\n`);
  await page.locator('#rev-note').fill('Closing time added');
  await page.getByRole('button', { name: 'Add revision' }).click();
  await page.waitForURL(new RegExp(`/sources/${source.id}/read\\?panel=details&notice=revision#reader-panel$`));
  await expect(page.getByTestId('reading-text')).toContainText('The gate closes at ten.');
  await expect(fold(page, 'details-version-count')).toHaveText('2');
  await openFold(page, 'details-versions-fold');
  await expect(fold(page, 'details-version').nth(0)).toContainText('Note: Closing time added');
});

test('write a record from a selection in the text', async ({ page, request }) => {
  const source = await seedSource(request);
  await page.goto(`/sources/${source.id}/read?panel=details`);
  const write = await openFold(page, 'details-write-fold');
  await selectText(page, 'Visitors sign in at the desk.');
  await write.getByRole('button', { name: 'Use current selection' }).click();
  const at = source.content.indexOf('Visitors sign in at the desk.');
  await expect(page.locator('#cand-start')).toHaveValue(String(at));
  await expect(page.locator('#cand-end')).toHaveValue(String(at + 'Visitors sign in at the desk.'.length));
  await page.locator('#cand-title').fill(`Visitors sign in (${runId})`);
  await page.locator('#cand-kind').selectOption('requirement');
  await write.getByRole('button', { name: 'Save for review' }).click();
  await page.waitForURL(/\/records\/[0-9a-f-]{36}\?notice=created$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Visitors sign in (${runId})`);
});

test('the anchors of the old page open their folds: #labels, #recognition, and linking opens "Links"', async ({ page, request }) => {
  const source = await seedSource(request);
  const other = await seedSource(request);
  // (#suggested is there only while suggestions wait: organise-suggestions.spec.ts follows the Reader's link to it.)
  for (const [anchor, name] of [['labels', 'details-labels-fold'], ['recognition', 'details-recognition-fold']] as const) {
    await page.goto(`/sources/${source.id}/read?panel=details#${anchor}`);
    await expect(fold(page, name), `#${anchor}`).toHaveAttribute('open', '');
    await expect(page.locator(`#${anchor}`)).toBeInViewport();
  }
  await page.goto(`/sources/${source.id}/read?panel=details&linkq=${encodeURIComponent(other.title)}#add-link`);
  await expect(fold(page, 'details-links-fold')).toHaveAttribute('open', '');
  await expect(page.locator('#add-link')).toBeInViewport();
  await expect(fold(page, 'details-links-fold')).toContainText(other.title);
});

test('a mark adds another passage to its record, from "This passage"', async ({ page, request }) => {
  const source = await seedSource(request);
  const at = source.content.indexOf('The gate opens at six.');
  const record = await post(request, '/v1/records', {
    kind: 'fact', title: `Gate times (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: at, endChar: at + 'The gate opens at six.'.length }],
  });
  await page.goto(`/sources/${source.id}/read?mark=${record.evidence[0].id}`);
  await page.getByTestId('mark-add-passage').click();
  await page.waitForURL(new RegExp(`/sources/${source.id}/read\\?addTo=${record.id}#add-evidence$`));
  const form = page.getByTestId('panel-add-evidence');
  await expect(form.getByTestId('add-evidence-record')).toContainText(`Gate times (${runId})`);
  await selectText(page, 'The yard is closed on Sundays.');
  await form.getByRole('button', { name: 'Use current selection' }).click();
  await form.getByRole('button', { name: 'Add as evidence' }).click();
  await page.waitForURL(new RegExp(`/records/${record.id}\\?notice=evidence-added`));
  const r = await (await request.get(`${api}/v1/records/${record.id}`)).json();
  expect(r.evidence).toHaveLength(2);
});

test('"Records that quote it" lists each record, and "Add another passage from this source" adds one to it', async ({ page, request }) => {
  const source = await seedSource(request);
  const at = source.content.indexOf('Visitors sign in at the desk.');
  const record = await post(request, '/v1/records', {
    kind: 'requirement', title: `Sign-in at the desk (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: at, endChar: at + 'Visitors sign in at the desk.'.length }],
  });
  await page.goto(`/sources/${source.id}/read?panel=details#reader-panel`);
  const f = await openFold(page, 'details-citing-fold');
  const list = f.getByTestId('citing-records');
  await expect(list.locator('li')).toHaveCount(1);
  await expect(list.getByRole('link', { name: `Sign-in at the desk (${runId})`, exact: true })).toHaveAttribute('href', `/records/${record.id}`);
  await expect(list.getByTestId('record-kind')).toHaveText('Requirement');
  await list.getByTestId('citing-add-passage').click();
  await page.waitForURL(new RegExp(`/sources/${source.id}/read\\?addTo=${record.id}#add-evidence$`));
  const form = page.getByTestId('panel-add-evidence');
  await expect(form.getByTestId('add-evidence-record')).toContainText(`Sign-in at the desk (${runId})`);
  await selectText(page, 'The gate opens at six.');
  await form.getByRole('button', { name: 'Use current selection' }).click();
  await form.getByRole('button', { name: 'Add as evidence' }).click();
  await page.waitForURL(new RegExp(`/records/${record.id}\\?notice=evidence-added`));
  const r = await (await request.get(`${api}/v1/records/${record.id}`)).json();
  expect(r.evidence).toHaveLength(2);
});

test('delete: what is lost and what stays are said first; the box must be ticked', async ({ page, request }) => {
  const source = await seedSource(request);
  await page.goto(`/sources/${source.id}/read?panel=details`);
  const del = await openFold(page, 'details-delete-fold');
  await expect(del).toContainText('What is lost');
  await expect(del).toContainText('What stays');
  await del.locator('#del-reason').fill('A test copy');
  await del.getByRole('checkbox').check();
  await del.getByRole('button', { name: 'Delete source' }).click();
  await page.waitForURL(/\/files\?notice=deleted$/);
  expect([404, 410], 'the source is gone').toContain((await request.get(`${api}/v1/sources/${source.id}`)).status());
});

test('the old address leads to the Reader with its query, by a temporary redirect, and the browser keeps the part after #', async ({ page, request, baseURL }) => {
  const source = await seedSource(request);
  const old = `/sources/${source.id}`;
  const cases: Array<[query: string, to: string]> = [
    ['', '?panel=details'],
    ['?start=3&end=9', '?start=3&end=9'],
    [`?addTo=${source.id}`, `?addTo=${source.id}`],
    ['?linkq=rota', '?panel=details&linkq=rota'],
    ['?notice=updated', '?panel=details&notice=updated'],
  ];
  for (const [query, to] of cases) {
    const r = await request.get(`${baseURL}${old}${query}`, { maxRedirects: 0 });
    expect(r.status(), query).toBe(307);
    const landed = new URL(r.headers()['location']!, baseURL);
    expect(landed.pathname + landed.search, query).toBe(`${old}/read${to}`);
  }
  await page.goto(`${old}#labels`);
  await expect(page).toHaveURL(`${baseURL}${old}/read?panel=details#labels`);
  await expect(fold(page, 'details-labels-fold')).toHaveAttribute('open', '');
});

test('no position in characters shows unless asked for, and saving without a passage says what to do', async ({ page, request }) => {
  const source = await seedSource(request);
  await page.goto(`/sources/${source.id}/read?panel=details&fold=write#candidate`);
  const write = fold(page, 'details-write-fold');
  await expect(write).toHaveAttribute('open', '');
  await expect(write.getByRole('button', { name: 'Use current selection' })).toBeVisible();
  await expect(page.locator('#cand-start')).toBeHidden();
  await page.locator('#cand-title').fill('Nothing picked');
  await page.locator('#cand-kind').selectOption('fact');
  await write.getByRole('button', { name: 'Save for review' }).click();
  await expect(write.getByTestId('problem')).toContainText('Select the passage the record rests on');
  await expect(page.locator('#cand-title')).toHaveValue('Nothing picked');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the folds open, never send posts, and "Write a record" takes the characters typed', async ({ page, request }) => {
    const source = await seedSource(request);
    await page.goto(`/sources/${source.id}/read?panel=details`);
    await fold(page, 'details-never-send').getByRole('button', { name: 'Never send to AI' }).click();
    await page.waitForURL(/panel=details&notice=updated/);
    await expect(page.getByTestId('reader-never-send')).toBeVisible();
    const write = await openFold(page, 'details-write-fold');
    const at = source.content.indexOf('The gate opens at six.');
    await write.getByTestId('cand-position').locator('summary').click();
    await write.locator('#cand-start').fill(String(at));
    await write.locator('#cand-end').fill(String(at + 'The gate opens at six.'.length));
    await page.locator('#cand-title').fill(`Gate opens at six (${runId})`);
    await page.locator('#cand-kind').selectOption('fact');
    await write.getByRole('button', { name: 'Save for review' }).click();
    // Without JavaScript the browser follows the action's redirect itself: the record's page, with its notice.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Gate opens at six (${runId})`);
    await expect(page).toHaveURL(/\/records\/[0-9a-f-]{36}/);
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  });
});
