import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// The last sketch details that need no new API (2 Dec 2026), against the real built API and web app: the story's
// "Where does it stand?" beside it, which moves the stage in one press and keeps the observed time; Home's first line;
// and the reader's "Find decisions in this file", which only shows when AI is on (it is off in this suite).
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function decision(request: APIRequestContext, extra: Record<string, unknown> = {}) {
  const needle = `We ship the depot app in March ${runId}-${Math.random().toString(36).slice(2, 6)}`;
  const content = `Depot plan\n\n${needle}.`;
  const source = await post(request, '/v1/sources', { title: `Depot plan ${runId}`, kind: 'paste', content });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }], ...extra,
  });
  return { record, sourceId: source.id as string };
}

test('beside the story: where it stands, moved in one press, keeping when it was seen', async ({ page, request }) => {
  const { record } = await decision(request, { lifecycleStatus: 'decided', observedAtStatus: 'known', observedAt: '2026-06-02T14:07:00.000Z' });
  await post(request, `/v1/records/${record.id}/confirm`, {}, 200);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/records/${record.id}`);
  const side = page.getByTestId('story-side');
  // First in the panel; "Do your AI tools know?" follows it on a confirmed record.
  await expect(side.getByRole('heading', { level: 2 }).first()).toHaveText('Where does it stand?');
  await expect(side.getByTestId('stage-now')).toContainText('Decided');
  // Beside the story from 1200 px, not under it.
  const [sideBox, storyBox] = await Promise.all([side.boundingBox(), page.getByTestId('record-story').boundingBox()]);
  expect(sideBox!.x).toBeGreaterThan(storyBox!.x + storyBox!.width - 1);

  await side.getByTestId('stage-implemented').getByRole('button', { name: /Implemented/ }).click();
  await expect(page).toHaveURL(/notice=status/);
  await expect(page.getByTestId('story-side').getByTestId('stage-now')).toContainText('Implemented');
  const after = await (await request.get(`${api}/v1/records/${record.id}`)).json();
  expect(after.lifecycleStatus).toBe('implemented');
  expect(after.observedAtStatus).toBe('known');
  expect(after.observedAt).toBe('2026-06-02T14:07:00.000Z');

  // Its links lead to the edit form (opened), the replacement and more evidence.
  await side.getByRole('link', { name: 'Edit its stage and times' }).click();
  await expect(page.locator('details#edit')).toHaveAttribute('open', '');
  await expect(page.getByTestId('story-side').getByRole('link', { name: 'Replace with a newer decision' })).toHaveAttribute('href', `/records/${record.id}/supersede`);
  await expect(page.getByTestId('story-side').getByRole('link', { name: 'Add more evidence' })).toHaveAttribute('href', '#cite-another');
});

test('on a phone the panel follows the story', async ({ page, request }) => {
  const { record } = await decision(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/records/${record.id}`);
  const [sideBox, storyBox] = await Promise.all([page.getByTestId('story-side').boundingBox(), page.getByTestId('record-story').boundingBox()]);
  expect(sideBox!.y).toBeGreaterThan(storyBox!.y + storyBox!.height - 1);
});

test('Home leads with what POII is for, and greets no one (ADR-0023, open point 9)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/home');
  // The sentence that says what POII is for is the page's one large title (owner decision 21), and the page starts with
  // it. No greeting, by name or otherwise; the window's title stays "Home".
  await expect(page.getByRole('heading', { level: 1 })).toHaveAttribute('data-testid', 'home-purpose');
  await expect(page.getByTestId('home-purpose')).toHaveText(/^POII keeps what you said, what you decided and where it came from/);
  await expect(page.locator('[data-testid="home"] :is(h1, h2, p)').first()).toHaveAttribute('data-testid', 'home-purpose');
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByTestId('start-greeting')).toHaveCount(0);
});

test('"Find decisions in this file" is not offered while AI is switched off', async ({ page, request }) => {
  const { sourceId } = await decision(request);
  await page.goto(`/sources/${sourceId}/read`);
  await expect(page.getByTestId('reader')).toBeVisible();
  await expect(page.getByTestId('reader-ai')).toHaveCount(0);
});
