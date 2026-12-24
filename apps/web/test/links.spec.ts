import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './security-guard';

// Recognition and typed links between sources on the source page (ADR-0015 §6), against the real built API and web
// app: recognition's "same as" suggestions for the same text after normalisation, confirmed and rejected; a
// "replaces" link added by hand without JavaScript, read from both sources, refused for a source linked to itself
// and removed; the share of a text other sources already hold; and the same source found by its cleaned link.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function post(request: APIRequestContext, path: string, data: unknown, status = 201): Promise<{ id: string }> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.status(), `${path}: ${await response.text()}`).toBe(status);
  return response.json();
}

/** A plain document: a short first line (not compared) and paragraphs separated by blank lines. */
const doc = (first: string, paragraphs: string[]) => [first, '', ...paragraphs.flatMap(p => [p, ''])].join('\n');

async function addSource(request: APIRequestContext, title: string, content: string, origin?: Record<string, unknown>) {
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content, ...(origin ? { origin } : {}) });
  return { id: source.id, title };
}

async function openLinks(page: Page, sourceId: string) {
  await page.goto(`/sources/${sourceId}#links`);
  await expect(page.getByTestId('source-links')).toBeVisible();
}

/** The fold "Already in POII", beside the links in the Reader's Details. */
const openRecognition = (page: Page) => page.getByTestId('details-recognition-fold').locator('summary').first().click();

const suggestion = (page: Page, title: string) => page.getByTestId('link-suggestion').filter({ hasText: title });
const confirmedLink = (page: Page, title: string) => page.getByTestId('link').filter({ hasText: title });

test('recognition suggests "same as" for the same text after normalisation; one is confirmed, another rejected', async ({ page, request }) => {
  const text = doc(`Rota ${runId}`, [
    'The depot opens at six on weekdays and at eight on Saturdays.',
    'Drivers swap routes only after telling the planner the day before.',
  ]);
  const first = await addSource(request, `Rota ${runId} first`, text);
  // The same text, saved with spaces at the ends of its lines, and with Windows line endings.
  const second = await addSource(request, `Rota ${runId} second`, text.replace(/\n/g, '  \n'));
  const third = await addSource(request, `Rota ${runId} third`, text.replace(/\n/g, '\r\n'));

  // The second source: the same text elsewhere, and recognition's suggestions with its reason.
  await openLinks(page, second.id);
  await openRecognition(page);
  const sameText = page.getByTestId('same-text');
  await expect(sameText.getByRole('link', { name: first.title, exact: true })).toHaveAttribute('href', `/sources/${first.id}/read`);
  await expect(sameText.getByRole('link', { name: third.title, exact: true })).toBeVisible();
  await expect(page.getByTestId('link-suggestions').getByRole('heading')).toHaveText('Suggestions waiting · 2');
  const withFirst = suggestion(page, first.title);
  await expect(withFirst.getByTestId('link-phrase')).toHaveText(`Same as ${first.title}`);
  await expect(withFirst.getByTestId('link-phrase')).toHaveAttribute('data-code', 'same_as');
  await expect(withFirst.getByTestId('link-made-by')).toHaveText('Suggested by POII');
  await expect(withFirst.getByTestId('link-made-by')).toHaveAttribute('data-code', 'recognition');
  await expect(withFirst.getByTestId('link-reason')).toContainText('The same text, saved differently');
  await expect(withFirst.getByTestId('link-reason')).toContainText('recognition level 2');

  // Confirm it: it counts at once, read the same way from both sources.
  await withFirst.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${second.id}/read\\?panel=details&fold=links&linked=confirmed#links$`));
  await expect(page.getByTestId('links-notice')).toContainText('Confirmed. The link counts now.');
  await expect(confirmedLink(page, first.title).getByTestId('link-phrase')).toHaveText(`Same as ${first.title}`);
  await expect(suggestion(page, first.title)).toHaveCount(0);
  await expect(suggestion(page, third.title)).toHaveCount(1);
  await openLinks(page, first.id);
  await expect(confirmedLink(page, second.title).getByTestId('link-phrase')).toHaveText(`Same as ${second.title}`);

  // The third source: reject its suggestion with the first one. It moves to the rejected suggestions.
  await openLinks(page, third.id);
  await expect(page.getByTestId('link-suggestion')).toHaveCount(2);
  await suggestion(page, first.title).getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${third.id}/read\\?panel=details&fold=links&linked=rejected#links$`));
  await expect(page.getByTestId('links-notice')).toContainText('POII will not suggest this link again');
  await expect(page.getByTestId('link-suggestion')).toHaveCount(1);
  await expect(suggestion(page, second.title)).toHaveCount(1);
  const rejected = page.getByTestId('links-rejected');
  await expect(rejected.locator('summary')).toHaveText('Rejected suggestions · 1');
  await rejected.locator('summary').click();
  await expect(rejected.getByTestId('link-rejected').getByTestId('link-phrase')).toHaveText(`Same as ${first.title}`);
  await expect(page.getByTestId('no-links')).toBeVisible();

  // The API agrees: one confirmed, one rejected, one still waiting.
  const states = async (id: string) =>
    ((await (await request.get(`${api}/v1/sources/${id}/links`)).json()) as Array<{ state: string; fromSource: { id: string }; toSource: { id: string } }>)
      .map(l => `${[l.fromSource.id, l.toSource.id].includes(first.id) ? 'first' : 'second'}:${l.state}`)
      .sort();
  expect(await states(third.id)).toEqual(['first:rejected', 'second:suggested']);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('a "replaces" link is added by hand, read from both sources, refused for the source itself, and removed', async ({ page, request }) => {
    const older = await addSource(request, `Opening hours 2025 ${runId}`, doc(`Opening hours ${runId}`, ['The shop opens at nine on weekdays and stays closed on Sundays.']));
    const newer = await addSource(request, `Opening hours 2026 ${runId}`, doc(`Opening hours ${runId}`, ['From March the shop opens at eight on weekdays and at ten on Sundays.']));

    // Find the older source by words of its title, and choose it.
    await openLinks(page, newer.id);
    const add = page.getByTestId('add-link');
    await add.getByLabel('Find the other source by words from its title or its text').fill(`hours 2025 ${runId}`);
    await add.getByRole('button', { name: 'Find', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`\\?panel=details&linkq=hours\\+2025\\+${runId}#add-link$`));
    const candidate = add.getByTestId('link-candidate').filter({ hasText: older.title });
    await expect(candidate).toHaveCount(1);
    await candidate.getByRole('link', { name: `Choose ${older.title}` }).click();
    await expect(page).toHaveURL(new RegExp(`linkTo=${older.id}#add-link$`));
    await expect(add.getByTestId('link-chosen')).toContainText(`Linking this source with ${older.title}.`);

    // "This replaces …", with a note.
    await add.getByLabel('How are they linked?').selectOption({ label: `This replaces “${older.title}”` });
    await add.getByLabel('Note (optional)').fill('The 2026 hours take over in March.');
    await add.getByRole('button', { name: 'Add link', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${newer.id}/read\\?panel=details&fold=links&linked=added#links$`));
    await expect(page.getByTestId('links-notice')).toHaveText('Linked. Neither source changed.');
    const fromNewer = confirmedLink(page, older.title);
    await expect(fromNewer.getByTestId('link-phrase')).toHaveText(`This replaces ${older.title}`);
    await expect(fromNewer).toHaveAttribute('data-direction', 'from');
    await expect(fromNewer.getByTestId('link-made-by')).toHaveText('Linked by a person');
    await expect(fromNewer).toContainText('Note: The 2026 hours take over in March.');

    // The older source reads it the other way round, and links back.
    await fromNewer.getByRole('link', { name: older.title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${older.id}/read$`));
    await openLinks(page, older.id);
    const fromOlder = confirmedLink(page, newer.title);
    await expect(fromOlder.getByTestId('link-phrase')).toHaveText(`${newer.title} replaces this`);
    await expect(fromOlder).toHaveAttribute('data-direction', 'to');

    // A source does not link to itself: the API's 400, in plain words, and nothing changes.
    await page.goto(`/sources/${newer.id}?linkTo=${newer.id}#add-link`);
    await add.getByLabel('How are they linked?').selectOption({ label: `Same as “${newer.title}”` });
    await add.getByRole('button', { name: 'Add link', exact: true }).click();
    const problem = page.getByTestId('add-link-form').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'link_to_itself');
    await expect(problem).toContainText('A source cannot be linked to itself. Choose another source. Nothing was changed.');
    await openLinks(page, newer.id);
    await expect(page.getByTestId('link')).toHaveCount(1);

    // Removed from the older source, it is gone from both.
    await openLinks(page, older.id);
    await confirmedLink(page, newer.title).getByRole('button', { name: 'Remove link', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${older.id}/read\\?panel=details&fold=links&linked=removed#links$`));
    await expect(page.getByTestId('links-notice')).toHaveText('Link removed. Neither source changed.');
    await expect(page.getByTestId('link')).toHaveCount(0);
    await openLinks(page, newer.id);
    await expect(page.getByTestId('link')).toHaveCount(0);
    await expect(page.getByTestId('no-links')).toBeVisible();
  });
});

test('the share already in POII shows for a source that shares paragraphs with another', async ({ page, request }) => {
  // The run's id in every paragraph: only this run's two sources share them.
  const shared = [
    `Seeds go in the cold frame in late February, never before the frost ends (${runId}).`,
    `Every bed gets a layer of compost in autumn, after the last harvest (${runId}).`,
    `The water butts are checked each Monday and emptied before a hard frost (${runId}).`,
  ];
  const notes = await addSource(request, `Garden notes ${runId}`, doc(`Garden ${runId}`, [...shared, 'Tomatoes are staked once they reach a hand high.']));
  const plan = await addSource(request, `Garden plan ${runId}`, doc(`Plan ${runId}`, [...shared, 'Next year the herb bed moves next to the kitchen door.']));

  await page.goto(`/sources/${plan.id}/read?panel=details&fold=recognition`);
  const recognition = page.getByTestId('recognition');
  await expect(recognition.getByRole('heading', { level: 2 })).toHaveText('Already in POII');
  await expect(recognition.getByTestId('overlap-share')).toHaveText(
    '75% of this text is already in POII: 3 of its 4 paragraphs and messages are also in another source.',
  );
  const holders = recognition.getByTestId('overlap-sources');
  await expect(holders.getByRole('listitem')).toHaveCount(1);
  await expect(holders.getByRole('link', { name: notes.title, exact: true })).toHaveAttribute('href', `/sources/${notes.id}/read`);
  await expect(holders).toContainText('3 paragraphs and messages');
  // Not the same text, so nothing is suggested.
  await expect(recognition).toContainText('No other source holds this same text.');
  await expect(page.getByTestId('link-suggestion')).toHaveCount(0);

  // The reading view's header says it too, and leads to it.
  await page.goto(`/sources/${plan.id}/read`);
  const summary = page.getByTestId('reader-links');
  await expect(summary).toHaveText('75% already in POII');
  await summary.click();
  // It leads to the panel's Details, whose fold "Already in POII" the browser opens for the anchor.
  await expect(page).toHaveURL(new RegExp(`/sources/${plan.id}/read\\?panel=details&fold=recognition#recognition$`));
  await expect(page.getByTestId('overlap-share')).toContainText('75%');
});

test('the same source is found by its cleaned link, with what matched, and suggested as the same', async ({ page, request }) => {
  const report = await addSource(request, `Supplier report ${runId}`, doc(`Supplier report ${runId}`, ['Deliveries were on time in nine weeks out of ten this quarter.']), {
    url: `https://www.example.org/reports/${runId}/?utm_source=mail`,
  });
  const again = await addSource(request, `Supplier report, saved from the web ${runId}`, doc(`Report ${runId}`, ['The full report, as published, with every table and its notes.']), {
    url: `http://example.org/reports/${runId}#summary`,
  });

  await openLinks(page, again.id);
  await openRecognition(page);
  const recognition = page.getByTestId('recognition');
  const sameSource = recognition.getByTestId('same-source');
  await expect(sameSource.getByRole('link', { name: report.title, exact: true })).toBeVisible();
  await expect(sameSource).toContainText(`the same link example.org/reports/${runId}`);
  await expect(recognition.getByTestId('identifiers')).toContainText(`example.org/reports/${runId}`);
  await expect(recognition.getByTestId('identifiers').locator('[data-code="url"]')).toHaveText('Link');
  const suggested = suggestion(page, report.title);
  await expect(suggested.getByTestId('link-reason')).toHaveText(
    `Why: The same source: the same link example.org/reports/${runId} (recognition level 5).`,
  );
});
