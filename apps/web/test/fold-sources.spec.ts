import { request, type APIRequestContext, type Page } from '@playwright/test';
import { expect, test } from './security-guard';

// The flat list of sources (/sources) folded into Files and folders (ADR-0023 §5). One test per function the flat list
// had, in its new place, and one per old link, proving that the redirect keeps its query. Without JavaScript:
// no-script.spec.ts. What the list showed was:
// - Show: Active sources (the default), Archived sources, All sources; archived sources marked "archived";
// - "Add a source";
// - `?addTo=<record>`: choosing the source of one more passage of a record, kept through the filter and the pages;
// - pages of 50, newest first, with Previous and Next;
// - an empty list and a notice (after a deletion);
// - per source its title (to its details), "Read", what waits for review, how it came in, when, its revisions, its
//   records and whether it may be sent to AI.
// It showed the same to everyone: no part of it depended on the person's role.
const apiUrl = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function withApi<T>(work: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    return await work(api);
  } finally {
    await api.dispose();
  }
}

async function call(api: APIRequestContext, method: 'post' | 'patch', path: string, data: unknown) {
  const response = await api[method](path, { data });
  expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as { id: string };
}

const paste = (api: APIRequestContext, title: string, extra: Record<string, unknown> = {}) =>
  call(api, 'post', '/v1/sources', { title, kind: 'paste', content: `${title}\n\nOwner: ${title} is kept here.\n`, ...extra });

/** A project of this test with the given sources filed in it, so the test reads only its own rows. */
async function projectWith(api: APIRequestContext, name: string, sourceIds: string[]): Promise<string> {
  const project = await call(api, 'post', '/v1/projects', { name: `${name} ${runId}` });
  if (sourceIds.length) await call(api, 'post', '/v1/filing', { sourceIds, projectId: project.id });
  return project.id;
}

/** A record awaiting review that quotes its own source: the record a source is chosen for. */
async function waitingRecord(api: APIRequestContext, title: string): Promise<{ recordId: string; sourceId: string }> {
  const line = `We keep the shelf tidy (${runId}).`;
  const content = `${title}\n\nOwner: ${line}\n`;
  const source = await call(api, 'post', '/v1/sources', { title: `${title}, the source`, kind: 'paste', content });
  const startChar = content.indexOf(line);
  const record = await call(api, 'post', '/v1/records', {
    kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
  });
  return { recordId: record.id, sourceId: source.id };
}

/** The page is /files with exactly this query, in any order (a form sends its fields in the order they stand). */
async function expectFiles(page: Page, query: Record<string, string>) {
  await expect.poll(() => {
    const url = new URL(page.url());
    return { path: url.pathname, query: Object.fromEntries([...url.searchParams].sort(([a], [b]) => a.localeCompare(b))) };
  }).toEqual({ path: '/files', query: Object.fromEntries(Object.entries(query).sort(([a], [b]) => a.localeCompare(b))) });
}

const row = (page: Page, sourceId: string) => page.locator(`[data-testid="files-row"][data-source="${sourceId}"]`);

async function show(page: Page, choice: 'Active sources' | 'Archived sources' | 'All sources') {
  const form = page.getByTestId('files-show');
  await form.getByLabel('Show').selectOption({ label: choice });
  await form.getByRole('button', { name: 'Apply' }).click();
}

test.describe.configure({ mode: 'serial' });

test('Show: sources in use by default, archived ones apart and marked, or all of them; the choice stays from place to place', async ({ page }) => {
  const { keptId, oldId, projectId } = await withApi(async api => {
    const kept = await paste(api, `Kept note ${runId}`);
    const old = await paste(api, `Old note ${runId}`);
    await call(api, 'patch', `/v1/sources/${old.id}`, { archived: true });
    return { keptId: kept.id, oldId: old.id, projectId: await projectWith(api, 'Shelf', [kept.id, old.id]) };
  });

  // Sources in use, as the flat list showed by default: the archived one is not listed.
  await page.goto(`/files?project=${projectId}`);
  await expect(page.getByTestId('files-show').getByLabel('Show')).toHaveValue('active');
  await expect(row(page, keptId)).toBeVisible();
  await expect(row(page, oldId)).toHaveCount(0);
  await expect(page.getByTestId('files-count')).toHaveText('Showing all 1');

  // Archived sources: only the archived one, marked in a word.
  await show(page, 'Archived sources');
  await expectFiles(page, { project: projectId, archived: 'archived' });
  await expect(row(page, oldId)).toBeVisible();
  await expect(row(page, oldId).getByTestId('files-row-archived')).toHaveText('Archived');
  await expect(row(page, keptId)).toHaveCount(0);
  await expect(page.getByTestId('files-show').getByLabel('Show')).toHaveValue('archived');
  // Its details say since when, and what archiving means.
  await row(page, oldId).getByTestId('files-details-link').click();
  await expect(page).toHaveURL(new RegExp(`archived=archived&item=${oldId}`));
  await expect(page.getByTestId('details-source-archived')).toContainText('Left out of the default list and of context packs; nothing is deleted.');

  // All sources: both, and only the archived one is marked.
  await show(page, 'All sources');
  await expectFiles(page, { project: projectId, archived: 'all' });
  await expect(row(page, keptId)).toBeVisible();
  await expect(row(page, oldId)).toBeVisible();
  await expect(row(page, keptId).getByTestId('files-row-archived')).toHaveCount(0);
  await expect(page.getByTestId('files-count')).toHaveText('Showing all 2');

  // The choice stays when the person moves to another place, and so do the saved views' counts with it.
  await expect(page.getByTestId('files-crumbs').getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files?archived=all');
  await expect(page.getByTestId('files-views').getByRole('link', { name: /^Not in a folder yet/ })).toHaveAttribute('href', '/files?view=unfiled&archived=all');
  await expect(page.getByTestId('files-tree').getByTestId('tree-project').filter({ hasText: `Shelf ${runId}` })).toHaveAttribute(
    'href',
    `/files?project=${projectId}&archived=all`,
  );

  // Back to sources in use: the archived one is apart again.
  await show(page, 'Active sources');
  await expectFiles(page, { project: projectId, archived: 'active' });
  await expect(row(page, oldId)).toHaveCount(0);
  await expect(row(page, keptId)).toBeVisible();
});

test('an empty choice says so: nothing archived here', async ({ page }) => {
  const projectId = await withApi(async api => projectWith(api, 'Tidy shelf', [(await paste(api, `Tidy note ${runId}`)).id]));
  await page.goto(`/files?project=${projectId}&archived=archived`);
  await expect(page.getByTestId('files-empty')).toHaveText('Nothing here is archived. A source is archived on its own page; it is kept and stays searchable.');
  await expect(page.getByTestId('files-row')).toHaveCount(0);
});

test('"Add a source" is on Files and folders and leads to the page that adds one', async ({ page }) => {
  await page.goto('/files');
  const add = page.getByTestId('files-add-source');
  await expect(add).toHaveText('Add a source');
  await expect(add).toHaveAttribute('href', '/sources/new');
  await page.getByRole('link', { name: 'Add a source', exact: true }).click();
  await expect(page).toHaveURL(/\/sources\/new$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Add a source');
});

test('a record chooses the source of one more passage in Files and folders; the choice stays through places, filters and pages', async ({ page }) => {
  const title = `Shelf rule ${runId}`;
  const { recordId, otherId, projectId } = await withApi(async api => {
    const { recordId: id } = await waitingRecord(api, title);
    const other = await paste(api, `Shelf log ${runId}`);
    return { recordId: id, otherId: other.id, projectId: await projectWith(api, 'Shelf picks', [other.id]) };
  });

  // From the record: "Another source…" opens Files and folders in picking mode.
  await page.goto(`/records/${recordId}`);
  await page.getByTestId('cite-another').getByRole('link', { name: 'Another source…' }).click();
  await expect(page).toHaveURL(new RegExp(`/files\\?addTo=${recordId}$`));
  const picking = page.getByTestId('picking-source');
  await expect(picking).toHaveText(`Choose the source that holds the passage to add to ${title}.`);
  await expect(picking.getByRole('link', { name: title })).toHaveAttribute('href', `/records/${recordId}`);

  // Browsing to a project keeps it; so do the title filter and Show.
  await page.getByTestId('files-tree').getByTestId('tree-project').filter({ hasText: `Shelf picks ${runId}` }).click();
  await expect(page).toHaveURL(new RegExp(`/files\\?project=${projectId}&addTo=${recordId}$`));
  await expect(picking).toBeVisible();
  await page.getByRole('searchbox', { name: 'Filter by title' }).fill(`Shelf log ${runId}`);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  await expectFiles(page, { project: projectId, q: `Shelf log ${runId}`, addTo: recordId });
  await expect(picking).toBeVisible();
  await show(page, 'All sources');
  await expectFiles(page, { project: projectId, q: `Shelf log ${runId}`, addTo: recordId, archived: 'all' });
  await expect(picking).toBeVisible();

  // Each title leads to that source's "Add as evidence" form for the record.
  const open = row(page, otherId).getByTestId('files-open');
  await expect(open).toHaveAttribute('href', `/sources/${otherId}?addTo=${recordId}#add-evidence`);
  await open.click();
  await expect(page).toHaveURL(new RegExp(`/sources/${otherId}\\?addTo=${recordId}#add-evidence$`));
  await expect(page.getByTestId('add-evidence-record')).toContainText(title);

  // A record that is not there leaves the page as it always is: no picking, titles open the reading view.
  const missing = `${'0'.repeat(8)}-0000-7000-8000-${'0'.repeat(12)}`;
  await page.goto(`/files?project=${projectId}&addTo=${missing}`);
  await expect(page.getByTestId('picking-source')).toHaveCount(0);
  await expect(row(page, otherId).getByTestId('files-open')).toHaveAttribute('href', `/sources/${otherId}/read`);
  await expect(page.getByTestId('files-tree').getByTestId('tree-project').filter({ hasText: `Shelf picks ${runId}` })).toHaveAttribute(
    'href',
    `/files?project=${projectId}`,
  );
});

test('pages of 50, newest first, with Previous and Next that keep Show and the record a source is chosen for', async ({ page }) => {
  test.setTimeout(120_000);
  const { ids, recordId, projectId } = await withApi(async api => {
    const made: string[] = [];
    // One after another, so each is newer than the one before.
    for (let i = 1; i <= 51; i++) made.push((await paste(api, `Page note ${i} ${runId}`)).id);
    const { recordId: id } = await waitingRecord(api, `Paging rule ${runId}`);
    return { ids: made, recordId: id, projectId: await projectWith(api, 'Paging', made) };
  });

  await page.goto(`/files?project=${projectId}&archived=all&addTo=${recordId}`);
  await expect(page.getByTestId('files-count')).toHaveText('Showing 1–50 of 51');
  await expect(page.getByTestId('files-row')).toHaveCount(50);
  // Newest first: the last one made leads, the first one made is on the next page.
  await expect(page.getByTestId('files-row').first()).toHaveAttribute('data-source', ids[50]!);
  await expect(row(page, ids[0]!)).toHaveCount(0);
  const pages = page.getByRole('navigation', { name: 'Pages of this list' });
  await expect(pages.getByRole('link', { name: 'Previous' })).toHaveCount(0);
  await expect(pages.getByRole('link', { name: 'Next' })).toHaveAttribute('href', `/files?project=${projectId}&archived=all&offset=50&addTo=${recordId}`);
  await pages.getByRole('link', { name: 'Next' }).click();
  await expect(page.getByTestId('files-count')).toHaveText('Showing 51–51 of 51');
  await expect(page.getByTestId('files-row')).toHaveCount(1);
  await expect(row(page, ids[0]!)).toBeVisible();
  await expect(page.getByTestId('picking-source')).toBeVisible();
  await expect(page.getByTestId('files-show').getByLabel('Show')).toHaveValue('all');
  await expect(pages.getByRole('link', { name: 'Next' })).toHaveCount(0);
  await expect(pages.getByRole('link', { name: 'Previous' })).toHaveAttribute('href', `/files?project=${projectId}&archived=all&addTo=${recordId}`);
});

test('what the flat list showed of each source is on its row and in its details', async ({ page }) => {
  const title = `Pantry rule ${runId}`;
  const { recordId, sourceId, projectId } = await withApi(async api => {
    const line = `We label every jar (${runId}).`;
    const content = `${title}\n\nOwner: ${line}\n`;
    const source = await call(api, 'post', '/v1/sources', { title, kind: 'paste', content, aiAllowed: false });
    await call(api, 'post', `/v1/sources/${source.id}/revisions`, { content: `${content}Owner: And we date them.\n` });
    const startChar = content.indexOf(line);
    const record = await call(api, 'post', '/v1/records', {
      kind: 'decision', title: `Jars are labelled (${runId})`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar, endChar: startChar + line.length }],
    });
    return { recordId: record.id, sourceId: source.id, projectId: await projectWith(api, 'Pantry', [source.id]) };
  });
  expect(recordId).toMatch(UUID);

  await page.goto(`/files?project=${projectId}&item=${sourceId}`);
  const it = row(page, sourceId);
  // "Read" (the reading view with its marks) is the row's title; how it came in, when, and never-send are under it.
  await expect(it.getByTestId('files-open')).toHaveText(title);
  await expect(it.getByTestId('files-open')).toHaveAttribute('href', `/sources/${sourceId}/read`);
  await expect(it.locator('[data-code="paste"]')).toHaveText('Pasted');
  await expect(it).toContainText('Never sent to AI');
  // What waits for review.
  await expect(it).toContainText('1 waiting');

  // The rest is in its details: revisions, records and AI, and its own page, where the title of the list led.
  const details = page.getByTestId('files-details');
  await expect(details.getByRole('heading', { level: 2 })).toHaveText(title);
  await expect(details).toContainText('Kept unchanged, with 2 versions');
  await expect(details.getByTestId('details-marked')).toHaveText('One record is marked in it; it waits for your review.');
  await expect(details).toContainText('Never sent to AI');
  await expect(details.getByRole('link', { name: 'Source details' })).toHaveAttribute('href', `/sources/${sourceId}`);
});

// ----- every old link to the flat list, through the redirect -------------------------------------------------------

/** Each old address, where it was linked from, and where it leads now. `record` stands for a record's id. */
const OLD_LINKS: Array<{ from: string; old: (record: string) => string; now: (record: string) => string }> = [
  {
    from: 'the menu\'s "Sources", Start\'s "All sources", the records list, the import page\'s crumbs, "Cancel" on Add a source, and the crumbs and "Back to sources" of a source, its reading view and its AI pages',
    old: () => '/sources',
    now: () => '/files',
  },
  { from: 'a record\'s "Another source…"', old: r => `/sources?addTo=${r}`, now: r => `/files?addTo=${r}` },
  { from: 'the page a deletion led to', old: () => '/sources?notice=deleted', now: () => '/files?notice=deleted' },
  { from: 'the list\'s Show form, Active sources', old: () => '/sources?archived=false', now: () => '/files' },
  { from: 'the list\'s Show form, Archived sources', old: () => '/sources?archived=true', now: () => '/files?archived=archived' },
  { from: 'the list\'s Show form, All sources, while choosing for a record', old: r => `/sources?addTo=${r}&archived=all`, now: r => `/files?addTo=${r}&archived=all` },
  {
    from: 'the list\'s Next and Previous',
    old: r => `/sources?archived=true&offset=50&addTo=${r}`,
    now: r => `/files?archived=archived&offset=50&addTo=${r}`,
  },
  { from: 'a link with a part after #', old: () => '/sources?archived=all#top', now: () => '/files?archived=all#top' },
];

let pickFor: Promise<string> | undefined;
const recordForLinks = () => (pickFor ??= withApi(async api => (await waitingRecord(api, `Link rule ${runId}`)).recordId));

for (const link of OLD_LINKS) {
  test(`old link (${link.from}): ${link.old('<record>')} leads to ${link.now('<record>')}`, async ({ page }) => {
    const record = await recordForLinks();
    const old = link.old(record);
    const now = link.now(record);

    // Temporary (307) until the owner has seen the New look on staging, with the query in the words of /files. The
    // part after # never reaches the server.
    const answer = await page.request.get(old.split('#')[0]!, { maxRedirects: 0 });
    expect(answer.status(), old).toBe(307);
    expect(answer.headers()['location'], old).toBe(now.split('#')[0]);

    // In the browser, which carries the part after # over itself, onto the page that has every function of the list.
    await page.goto(old);
    await expect(page).toHaveURL(new RegExp(`${now.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files and folders');
    await expect(page.getByTestId('files-add-source')).toBeVisible();
    if (now.includes('addTo=')) await expect(page.getByTestId('picking-source')).toContainText(`Link rule ${runId}`);
    if (now.includes('notice=deleted')) await expect(page.getByTestId('notice')).toHaveText('Deleted.');
    const shown = new URL(now, 'http://poii.test').searchParams.get('archived') ?? 'active';
    await expect(page.getByTestId('files-show').getByLabel('Show')).toHaveValue(shown);
  });
}
