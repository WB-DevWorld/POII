import { expect, test } from './security-guard';

// ADR-0023 §5: ten routes fold into others, and every old link keeps working with its query and the part after `#`.
// One test per old link. The content of each new place is checked by the specs of the journeys that use it
// (smoke.spec.ts and journey-rest.spec.ts open the decisions in force through the old address on purpose).

test('/decisions opens Records filtered to the decisions in force, keeping its query and the part after #', async ({ page }) => {
  await page.goto('/decisions?offset=0#decisions-list');
  await expect(page).toHaveURL(/\/records\?kind=decision&current=true&offset=0#decisions-list$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Current decisions');
  await expect(page.getByTestId('records-chip-decided')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('navigation', { name: 'Kind of record' }).getByRole('link', { name: 'Decision', exact: true })).toHaveAttribute('aria-current', 'true');
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: 'Current decisions' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'All records' })).not.toHaveAttribute('aria-current', 'page');
});

test('"Decided now" is a filter of Records like the others, and works without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/records');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  // The chip "Decided now" leads to the decisions in force; "Any" kind then widens it to every kind that counts now.
  await page.getByTestId('records-chip-decided').click();
  await expect(page).toHaveURL(/\/records\?kind=decision&current=true$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Current decisions');
  await page.getByRole('navigation', { name: 'Kind of record' }).getByRole('link', { name: 'Any', exact: true }).click();
  await expect(page).toHaveURL(/\/records\?current=true$/);
  // Every kind that counts now; no row is a candidate or a rejected record.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
  await expect(page.getByTestId('decisions-list').locator('[data-code="candidate"], [data-code="rejected"]')).toHaveCount(0);
  await context.close();
});

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('/sources opens All files and folders on the active sources, and its other choices land on theirs', async ({ page }) => {
  await page.goto('/sources?notice=deleted#files-list');
  await expect(page).toHaveURL(/\/files\?archived=active&notice=deleted#files-list$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Files and folders');
  await expect(page.getByTestId('files-archived-filter').locator('[aria-current]')).toHaveText(/^Active \d+$/);
  await expect(page.getByTestId('notice')).toHaveText('Deleted.');
  await page.goto('/sources?archived=true');
  await expect(page).toHaveURL(/\/files\?archived=archived$/);
  await page.goto('/sources?archived=all&offset=50');
  await expect(page).toHaveURL(/\/files\?archived=all$/);
  await expect(page.getByTestId('files-archived-filter').locator('[aria-current]')).toHaveText(/^All \d+$/);
});

test('All files and folders shows archived sources apart, marked in words, and offers "Add a source"', async ({ page, request }) => {
  const make = async (title: string) => {
    const r = await request.post(`${api}/v1/sources`, { data: { title, kind: 'paste', content: `Text of ${title}.` } });
    expect(r.ok()).toBe(true);
    return (await r.json()) as { id: string };
  };
  const active = await make(`Kept in use ${runId}`);
  const archived = await make(`Put away ${runId}`);
  expect((await request.patch(`${api}/v1/sources/${archived.id}`, { data: { archived: true } })).ok()).toBe(true);
  const row = (id: string) => page.locator(`[data-testid="files-row"][data-source="${id}"]`);

  // Left out, the list shows the active sources (the owner's decision 28): Active is the current chip.
  await page.goto(`/files?q=${runId}`);
  await expect(row(active.id)).toBeVisible();
  await expect(row(archived.id)).toHaveCount(0);
  const choices = page.getByTestId('files-archived-filter');
  const choice = (code: string) => choices.locator(`[data-code="${code}"]`);
  // Each choice says how many files it shows here, whichever is chosen (the owner's decision 30): of the two sources
  // the title filter finds, one is active and one archived. The list's foot counts what it shows.
  await expect(choices.getByRole('link')).toHaveText(['Active 1', 'Archived 1', 'All 2']);
  await expect(choices.getByTestId('files-archived-count')).toHaveText(['1', '1', '2']);
  await expect(choice('active')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('files-count')).toHaveText('Showing all 1');

  // The choice is three links as chips (A3): it works without JavaScript, and keeps the words filtered by. All shows
  // both, each archived source marked in words.
  await choice('all').click();
  await expect(page).toHaveURL(new RegExp(`/files\\?q=${runId}&archived=all$`));
  await expect(choice('all')).toHaveAttribute('aria-current', 'true');
  await expect(choices.getByRole('link')).toHaveText(['Active 1', 'Archived 1', 'All 2']);
  await expect(page.getByTestId('files-count')).toHaveText('Showing all 2');
  await expect(row(active.id)).toBeVisible();
  await expect(row(archived.id).getByTestId('files-row-archived')).toHaveText('Archived');
  await expect(row(active.id).getByTestId('files-row-archived')).toHaveCount(0);
  await choice('archived').click();
  await expect(page).toHaveURL(new RegExp(`/files\\?q=${runId}&archived=archived$`));
  await expect(choice('archived')).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('files-count')).toHaveText('Showing all 1');
  await expect(row(archived.id)).toBeVisible();
  await expect(row(active.id)).toHaveCount(0);
  await choice('active').click();
  await expect(page).toHaveURL(new RegExp(`/files\\?q=${runId}&archived=active$`));
  await expect(row(active.id)).toBeVisible();
  await expect(row(archived.id)).toHaveCount(0);
  // A place with nothing active says how many archived files it holds, and leads to All, the words kept.
  await page.goto(`/files?q=${encodeURIComponent(`Put away ${runId}`)}`);
  await expect(page.getByTestId('files-empty')).toHaveText(`No active file here has “Put away ${runId}” in its title. 1 archived file is not shown.`);
  await page.getByTestId('files-show-all').click();
  await expect(page).toHaveURL(/[?&]archived=all$/);
  await expect(row(archived.id)).toBeVisible();
  // The title filter keeps the choice.
  await choice('active').click();
  await page.locator('#files-q').fill(`Kept in use ${runId}`);
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(page).toHaveURL(/archived=active/);
  await expect(row(active.id)).toBeVisible();

  await expect(page.getByTestId('add-source')).toHaveAttribute('href', '/sources/new');
  // "Bring in" is the main action, and leads to the one page of ways to bring something in; "Add a source" is quiet (A2).
  await expect(page.getByTestId('files-bring-in')).toHaveAttribute('href', '/bring-in');
  await expect(page.getByTestId('add-source')).toHaveClass(/\bsecondary\b/);
  // That page leads to every way there is, each at the address it always had.
  await page.getByTestId('files-bring-in').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bring in' })).toBeVisible();
  expect(await page.getByTestId('bring-in-ways').getByRole('link').evaluateAll(links => links.map(a => a.getAttribute('href')))).toEqual([
    '/sources/new', '/imports', '/imports/library/new',
  ]);
  await expect(page.getByRole('link', { name: 'Open the import library' })).toHaveAttribute('href', '/imports/library');
});

test('choosing the source of one more passage for a record, from All files and folders', async ({ page, request }) => {
  const content = `We keep one region for now (${runId}).`;
  const source = await (await request.post(`${api}/v1/sources`, { data: { title: `Region note ${runId}`, kind: 'paste', content } })).json();
  const other = await (await request.post(`${api}/v1/sources`, { data: { title: `Another note ${runId}`, kind: 'paste', content: `More (${runId}).` } })).json();
  const recordTitle = `One region ${runId}`;
  const record = await (
    await request.post(`${api}/v1/records`, {
      data: { kind: 'decision', title: recordTitle, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.id, startChar: 0, endChar: content.length }] },
    })
  ).json();

  await page.goto(`/sources?addTo=${record.id}`);
  await expect(page).toHaveURL(new RegExp(`/files\\?archived=active&addTo=${record.id}$`));
  await expect(page.getByTestId('picking-source')).toContainText(recordTitle);
  await expect(page.getByTestId('add-source')).toHaveCount(0);
  await expect(page.getByTestId('files-bring-in')).toHaveCount(0);
  // Filtering keeps the choosing; a saved view does too.
  await page.locator('#files-q').fill(runId);
  await page.getByRole('button', { name: 'Filter' }).click();
  await expect(page).toHaveURL(new RegExp(`addTo=${record.id}`));
  await expect(page.getByTestId('picking-source')).toBeVisible();
  for (const href of await page.getByTestId('tree-view').evaluateAll(links => links.map(a => a.getAttribute('href')))) {
    expect(href).toContain(`addTo=${record.id}`);
  }
  await page.getByTestId('files-list').getByRole('link', { name: `Another note ${runId}`, exact: true }).click();
  await page.waitForURL(new RegExp(`/sources/${other.id}/read\\?addTo=${record.id}#add-evidence$`));
  await expect(page.getByTestId('add-evidence-record')).toContainText(recordTitle);
});
