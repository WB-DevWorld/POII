import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// Correcting a source that a decision rests on (docs/quality/experience-audit.md, EA-003), against the real built web app
// and API in Chromium. A new version of the source drops the line a decision quotes. Every place a reader meets that
// line must say it is no longer in the source, and none may show it as the source's current words: the record's story,
// the Reader at the quoted place, the newest Reader, and search. The re-anchoring itself (exact, moved, lost) is
// tested in the API (apps/api/test/api.invariants.test.ts).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;

async function post(request: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const response = await request.post(`${api}${path}`, { data });
  expect(response.ok(), `${path}: ${response.status()}`).toBe(true);
  return (await response.json()) as { id: string };
}

test('a corrected source: the decision says its quote is gone, the quote opens the earlier version, and search no longer finds it in the source', async ({ page, request }) => {
  const run = Date.now();
  const word = `zephyrine${run}`; // one word only the dropped line holds
  const title = `Correction ${run}`;
  const kept = 'We meet every Monday.';
  const dropped = `We store the ${word} archive in one region.`;
  const v1 = `${title}\n\nOwner: ${kept}\n\nOwner: ${dropped}\n`;
  const source = await post(request, '/v1/sources', { title, kind: 'paste', content: v1, aiAllowed: false });
  const startChar = v1.indexOf(dropped);
  const record = await post(request, '/v1/records', {
    kind: 'decision',
    title: `Decided: one region for the ${word} archive`,
    lifecycleStatus: 'decided',
    statedRole: 'owner',
    statementMode: 'quoted',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + dropped.length }],
  });

  // The correction: a new version without that line.
  const v2 = `${title}\n\nOwner: ${kept}\n\nOwner: We store the archive in two regions.\n`;
  const added = await request.post(`${api}/v1/sources/${source.id}/revisions`, { data: { content: v2, note: 'corrected' } });
  expect(added.status()).toBe(201);
  expect(((await added.json()) as { reanchored: { lost: number } }).reanchored.lost).toBe(1);

  // The record's story keeps the quote, and says it is not in the newest version.
  await page.goto(`/records/${record.id}`);
  const story = page.getByTestId('record-story');
  await expect(story.locator('blockquote', { hasText: dropped })).toBeVisible();
  await expect(story.getByText('not found in the newest version of the source')).toBeVisible();

  // "Where it was said" opens the version the quote is from, and says it is an earlier one.
  await story.getByTestId('story-read').first().click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read`));
  await expect(page.getByText('(an earlier version)').first()).toBeVisible();
  await expect(page.getByText(dropped).first()).toBeVisible();

  // The source as it is now no longer holds the line.
  await page.goto(`/sources/${source.id}/read`);
  const text = page.getByRole('article', { name: 'Source text' });
  await expect(text).toContainText(kept);
  await expect(text).not.toContainText(dropped);
  await expect(page.getByText('(an earlier version)')).toHaveCount(0);
  // Its panel says a passage is quoted from another version, so the decision is not lost from sight.
  await expect(page.getByText('1 passage quoted from another version')).toBeVisible();

  // Search reads current versions only: the source is not found by the dropped word, the decision still is.
  await page.goto(`/search?q=${word}`);
  await expect(page.getByTestId('record-hits')).toContainText(word);
  await expect(page.getByTestId('source-hits')).toHaveCount(0);
});
