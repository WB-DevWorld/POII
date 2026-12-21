import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// The rest of the staging walk-through (1 Dec 2026), against the real built API and web app: what waits for review
// can be confirmed or rejected from its list; a record awaiting review shows that decision first; Markdown in a source
// is styled while its text stays exactly as saved; and "New project" starts closed.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(201);
  return r.json();
}

async function suggestions(request: APIRequestContext, titles: string[]): Promise<string[]> {
  const content = titles.map(t => `${t}.`).join('\n');
  const source = await post(request, '/v1/sources', { title: `Walk-through ${runId}`, kind: 'paste', content });
  const ids: string[] = [];
  for (const t of titles) {
    const startChar = content.indexOf(t);
    const record = await post(request, '/v1/records', {
      kind: 'decision', title: t, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar, endChar: startChar + t.length }],
    });
    ids.push(record.id);
  }
  return ids;
}

test('the waiting list has its own title, and a suggestion is confirmed or rejected right there, back on the list', async ({ page, request }) => {
  const [keep, drop] = await suggestions(request, [`We keep the Tuesday run ${runId}`, `We drop the Friday run ${runId}`]);
  await page.goto('/records?reviewState=candidate&kind=decision');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Waiting for review');
  await expect(page).toHaveTitle(/^Waiting for review/);

  const keepRow = page.locator(`[data-record-id="${keep}"]`);
  await keepRow.getByTestId('row-confirm').getByRole('button', { name: 'Confirm' }).click();
  // With other decisions in force (the shared test database has some), the notice asks whether it replaces one, and
  // its "Choose which" leads to that record (first-use findings, ADR-0015 step 9).
  await expect(page).toHaveURL(
    new RegExp(`/records\\?kind=decision&reviewState=candidate&notice=confirmed(-others&record=${keep})?$`),
  );
  await expect(page.getByText('Confirmed. Your name and the time were recorded with it.')).toBeVisible();
  if (page.url().includes('confirmed-others')) {
    await expect(page.getByTestId('notice-link')).toHaveAttribute('href', `/records/${keep}?replace=#replace-earlier`);
  }
  await expect(page.locator(`[data-record-id="${keep}"]`)).toHaveCount(0);

  const dropRow = page.locator(`[data-record-id="${drop}"]`);
  await dropRow.locator('summary', { hasText: 'Reject…' }).click();
  await dropRow.getByLabel('Why it is rejected').fill('We still need Fridays.');
  await dropRow.getByTestId('row-reject').getByRole('button', { name: 'Reject' }).click();
  await expect(page).toHaveURL(/\/records\?kind=decision&reviewState=candidate&notice=rejected$/);
  await expect(page.locator(`[data-record-id="${drop}"]`)).toHaveCount(0);

  const states = await Promise.all([keep, drop].map(async id => (await (await request.get(`${api}/v1/records/${id}`)).json()).reviewState));
  expect(states).toEqual(['confirmed', 'rejected']);
});

test("a record awaiting review shows Confirm and Reject before its story, and no lone 'No body text.'", async ({ page, request }) => {
  const [id] = await suggestions(request, [`The depot opens at six ${runId}`]);
  await page.goto(`/records/${id}`);
  const review = page.getByTestId('review-now');
  await expect(review.getByRole('heading', { level: 2 })).toHaveText('Waiting for your review');
  await expect(review.getByRole('form', { name: 'Confirm record' })).toBeVisible();
  await expect(review.getByRole('form', { name: 'Reject record' })).toBeVisible();
  const [reviewBox, storyBox] = await Promise.all([review.boundingBox(), page.getByTestId('record-story').boundingBox()]);
  expect(reviewBox!.y).toBeLessThan(storyBox!.y);
  await expect(page.getByText('No body text.')).toHaveCount(0);
});

test('Markdown in a source is styled, its markers kept faint, and the text stays exactly as saved', async ({ page, request }) => {
  const content = [
    `Rate limit (${runId})`,
    '',
    'Each token gets **100 requests per minute** and a `Retry-After` header.',
    '```',
    'gateway: limit 1000 req/min',
    '```',
  ].join('\n');
  const source = await post(request, '/v1/sources', { title: `Markdown ${runId}`, kind: 'paste', content });
  await page.goto(`/sources/${source.id}/read`);
  const text = page.getByTestId('reading-text');
  // The style of the first piece whose text is exactly `exact`.
  const style = (exact: string) =>
    text.evaluate((root, wanted) => {
      const el = Array.from(root.querySelectorAll('[data-o]')).find(e => e.textContent === wanted);
      if (!el) throw new Error(`no piece reads exactly: ${wanted}`);
      const cs = getComputedStyle(el);
      return { weight: cs.fontWeight, family: cs.fontFamily, color: cs.color };
    }, exact);
  expect((await style('100 requests per minute')).weight).toBe('700');
  expect((await style('Retry-After')).family).toMatch(/mono|Consolas|Menlo/i);
  expect((await style('gateway: limit 1000 req/min')).family).toMatch(/mono|Consolas|Menlo/i);
  const marker = await style('**');
  const plain = await style(' and a ');
  expect(marker.color, 'the markers are faint').not.toBe(plain.color);
  // Nothing removed or rewritten: the pieces still join up to the saved text, markers and fences included.
  expect((await text.locator('[data-o]').allTextContents()).join('')).toBe(content.replace(/\n/g, ''));
});

test('"New project" starts closed, so the files come first on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/files');
  // The tree, with New project, is a sheet behind the place's chip (New look gap A8); opened, New project is closed.
  await expect(page.getByTestId('files-tree')).toBeHidden();
  await page.getByTestId('files-where').click();
  await expect(page.getByTestId('new-project')).not.toHaveAttribute('open', '');
  await expect(page.getByTestId('new-project').locator('summary')).toBeVisible();
});
