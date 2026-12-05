import { startCleanInstall, type CleanInstall } from './clean-install';
import { expect, test } from './security-guard';

// ADR-0015 §8, search at size: when more passages match than one search ranks, the search page says so in one plain
// sentence that suggests more words, with JavaScript off. A clean install whose API ranks at most 3 matches, so four
// passages cross the limit; the API the other specs use keeps its default.
test.use({ javaScriptEnabled: false });

const runId = Date.now().toString(36);
let clean: CleanInstall | undefined;

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('a search with more matches than the rank limit says the list was cut; a narrower one does not', async ({ page, request }) => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the empty database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `search_cut_${runId}`, { env: () => ({ POII_SEARCH_RANK_LIMIT: '3' }) });
  const content = ['Notes', 'Tallowmere one.', 'Tallowmere two.', 'Tallowmere three.', 'Tallowmere four, with brindlecap.'].join('\n\n');
  const created = await request.post(`${clean.apiUrl}/v1/sources`, { data: { kind: 'paste', title: `Search cut ${runId}`, content } });
  expect(created.status(), await created.text()).toBe(201);

  await page.goto(`${clean.webUrl}/search?q=tallowmere`);
  const cut = page.getByTestId('search-truncated');
  await expect(cut).toHaveText(
    'More than 3 passages contain these words, so these are the best matches among the first 3 found (mostly the earliest added); add another word to narrow the search.',
  );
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
  await page.goto(`${clean.webUrl}/search?q=${encodeURIComponent('"quarrystone marlowfen"')}`);
  await expect(page.getByTestId('source-hit')).toHaveCount(0);
  await expect(page.getByTestId('search-truncated')).toHaveText(
    'More than 3 passages contain these words and none of the first 3 found (mostly the earliest added) matches; add another word to narrow the search.',
  );
});
