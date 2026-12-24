import { startCleanInstall, type CleanInstall } from './clean-install';
import { expect, test } from './security-guard';

// ADR-0015 §8, search at size: when more passages match than one search ranks, every list built from a search says so
// in the same plain sentence that suggests more words, with JavaScript off: the search page, the reading view's "Find
// the record" (adding a passage as evidence) and "Add a link" on a source. A clean install whose API ranks at most 3
// matches, so four passages cross the limit; the API the other specs use keeps its default.
test.use({ javaScriptEnabled: false });

const runId = Date.now().toString(36);
let clean: CleanInstall | undefined;

const FOUND = 'More than 3 passages contain these words, so these are the best matches among the first 3 found (mostly the earliest added); add another word to narrow the search.';
const NONE = 'More than 3 passages contain these words and none of the first 3 found (mostly the earliest added) matches; add another word to narrow the search.';

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('a search with more matches than the rank limit says the list was cut wherever it is listed; a narrower one does not', async ({ page, request }) => {
  test.setTimeout(240_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the empty database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `search_cut_${runId}`, { env: () => ({ POII_SEARCH_RANK_LIMIT: '3' }) });
  const content = ['Notes', 'Tallowmere one.', 'Tallowmere two.', 'Tallowmere three.', 'Tallowmere four, with brindlecap.'].join('\n\n');
  const created = await request.post(`${clean.apiUrl}/v1/sources`, { data: { kind: 'paste', title: `Search cut ${runId}`, content } });
  expect(created.status(), await created.text()).toBe(201);
  const source = (await created.json()) as { id: string };

  await page.goto(`${clean.webUrl}/search?q=tallowmere`);
  const cut = page.getByTestId('search-truncated');
  await expect(cut).toHaveText(FOUND);
  await expect(cut).toHaveAttribute('data-code', 'truncated');
  await expect(page.getByTestId('source-hit')).toHaveCount(1);

  await page.goto(`${clean.webUrl}/search?q=${encodeURIComponent('tallowmere brindlecap')}`);
  await expect(page.getByTestId('source-hit')).toHaveCount(1);
  await expect(page.getByTestId('search-truncated')).toHaveCount(0);

  // A phrase whose words stand together only past the limit: nothing found, and the page says why that may be.
  const words = ['Notes', 'Quarrystone and marlowfen.', 'Marlowfen near quarrystone.', 'Quarrystone, then marlowfen.', 'The quarrystone marlowfen gate.'];
  const phraseSource = await request.post(`${clean.apiUrl}/v1/sources`, {
    data: { kind: 'paste', title: `Search cut phrase ${runId}`, content: words.join('\n\n') },
  });
  expect(phraseSource.status(), await phraseSource.text()).toBe(201);
  const other = (await phraseSource.json()) as { id: string };
  await page.goto(`${clean.webUrl}/search?q=${encodeURIComponent('"quarrystone marlowfen"')}`);
  await expect(page.getByTestId('source-hit')).toHaveCount(0);
  await expect(page.getByTestId('search-truncated')).toHaveText(NONE);

  // The reading view's "Find the record", for adding a picked passage as evidence: a record found among a cut search
  // is offered under the same sentence; words that narrow the search take it away.
  const quoted = 'Tallowmere one.';
  const startChar = content.indexOf(quoted);
  const record = await request.post(`${clean.apiUrl}/v1/records`, {
    data: {
      kind: 'decision', title: `Tallowmere finding ${runId}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar, endChar: startChar + quoted.length }],
    },
  });
  expect(record.status(), await record.text()).toBe(201);
  const find = (q: string) => `${clean!.webUrl}/sources/${other.id}/read?select=0-5&cite=1&find=${encodeURIComponent(q)}#new-evidence`;
  await page.goto(find('tallowmere'));
  const card = page.getByTestId('new-evidence');
  await expect(card.getByTestId('search-truncated')).toHaveText(FOUND);
  await expect(card.getByTestId('search-truncated')).toHaveAttribute('data-code', 'truncated');
  await expect(card.getByRole('radio', { name: new RegExp(`Tallowmere finding ${runId}`) })).toHaveCount(1);
  await page.goto(find('tallowmere finding'));
  await expect(card.getByRole('radio', { name: new RegExp(`Tallowmere finding ${runId}`) })).toHaveCount(1);
  await expect(card.getByTestId('search-truncated')).toHaveCount(0);

  // "Add a link" on a source: the sources found by their text, under the same sentence; nothing found past the limit
  // says so too; narrower words take it away.
  const linkFind = (on: string, q: string) => `${clean!.webUrl}/sources/${on}/read?panel=details&linkq=${encodeURIComponent(q)}#add-link`;
  await page.goto(linkFind(other.id, 'tallowmere'));
  const add = page.getByTestId('add-link');
  await expect(add.getByTestId('search-truncated')).toHaveText(FOUND);
  await expect(add.getByTestId('search-truncated')).toHaveAttribute('data-code', 'truncated');
  await expect(add.getByTestId('link-candidate')).toHaveCount(1);
  await page.goto(linkFind(source.id, '"quarrystone marlowfen"'));
  await expect(add.getByTestId('search-truncated')).toHaveText(NONE);
  await expect(add.getByTestId('link-no-candidates')).toBeVisible();
  await page.goto(linkFind(other.id, 'tallowmere brindlecap'));
  await expect(add.getByTestId('link-candidate')).toHaveCount(1);
  await expect(add.getByTestId('search-truncated')).toHaveCount(0);
});
