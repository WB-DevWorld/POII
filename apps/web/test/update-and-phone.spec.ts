import { expect, test } from './security-guard';

// Two findings of the staff test on staging (26 Nov 2026):
// - Test 23: a form opened before a release and sent after it showed Next's bare "This page couldn't load".
//   The new build answers an unknown Server Action with `X-Nextjs-Action-Not-Found: 1`; this test plays that
//   answer back and expects POII's own explanation instead.
// - Test 28: on a phone, table columns were squeezed; they now keep a readable width and the table scrolls.
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('a form sent to a newer release explains the update and offers a reload', async ({ page }) => {
  await page.goto('/sources/new');
  await page.getByLabel('Title').fill(`Update check ${runId}`);
  await page.getByLabel('Paste text or Markdown').fill(`Text for the update check ${runId}.`);

  // Answer the Server Action POST exactly as a newer build does when it does not know the action id.
  await page.route('**/sources/new', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.headers()['next-action']) {
      await route.fulfill({
        status: 409,
        headers: { 'content-type': 'text/plain', 'x-nextjs-action-not-found': '1' },
        body: 'Server Action unavailable.',
      });
      return;
    }
    await route.continue();
  });

  await page.getByRole('button', { name: 'Save source' }).click();
  const box = page.getByTestId('page-error');
  await expect(box).toContainText('POII was updated while this page was open');
  await expect(box).toContainText('nothing was saved');
  await expect(box.getByRole('button', { name: 'Reload the page' })).toBeVisible();
  // The site navigation stays, so the person is not stranded.
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();

  // Nothing was stored.
  await page.unroute('**/sources/new');
  await page.goto(`/search?q=${encodeURIComponent(runId)}`);
  await expect(page.getByText(`Text for the update check ${runId}`)).toHaveCount(0);
});

test('on a phone, settings list their items as rows and the page never scrolls sideways', async ({ page }) => {
  // The owner's decision 16 (2026-12-15): AI spending, People, Tokens, Shared links and Assistants list rows, not tables.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/settings/ai');
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page.locator('main table')).toHaveCount(0);
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflows).toBe(false);
});

test('on a phone, a table that stays keeps its column widths and scrolls in its own box', async ({ page }) => {
  // The glossary is one of the few tables left; it always has rows.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/glossary');
  const table = page.getByTestId('glossary-table').first(); // one table per group of words
  await expect(table).toBeVisible();

  const widths = await table.locator('thead th').evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width));
  expect(widths.length).toBeGreaterThan(2);
  for (const width of widths) expect(width).toBeGreaterThanOrEqual(7 * 16 - 1);

  // The table's box scrolls sideways when the table is wider; the page itself never does.
  const layout = await page.evaluate(() => {
    const t = document.querySelector('[data-testid="glossary-table"]') as HTMLElement;
    const scroller = (t.closest('.table-wrap') as HTMLElement | null) ?? t;
    return {
      boxScrolls: getComputedStyle(scroller).overflowX === 'auto' || getComputedStyle(scroller).overflowX === 'scroll',
      pageOverflows: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
  expect(layout.boxScrolls).toBe(true);
  expect(layout.pageOverflows).toBe(false);
});
