import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// The reading view (ADR-0015 §3) against the real built API and web app, AI and peers off. Data is made through
// the API (local-owner), then read in the browser. Every test also fails on a Content-Security-Policy violation.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

function span(content: string, needle: string) {
  const startChar = content.indexOf(needle);
  if (startChar < 0) throw new Error(`not found: ${needle}`);
  return { startChar, endChar: startChar + needle.length };
}

async function record(request: APIRequestContext, sourceId: string, content: string, needle: string, kind: string, extra: Record<string, unknown> = {}) {
  return post(request, '/v1/records', {
    kind, title: `${needle} (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId, ...span(content, needle) }], ...extra,
  });
}

test('a document reads with its marks in place; a mark opens a card that says who said it, who confirmed it and what replaced it', async ({ page, request }) => {
  const content = [
    `# Storage plan ${runId}`,
    '',
    'We keep one region for now. Backups run nightly at 02:30.',
    '',
    'Costs are reviewed every month. <img src="https://example.invalid/x.png"> stays text.',
    '',
  ].join('\n');
  const source = await post(request, '/v1/sources', { title: `Reading ${runId}`, kind: 'paste', content });
  const region = await record(request, source.id, content, 'We keep one region for now.', 'decision');
  // Overlaps the decision: "one region for now. Backups run nightly at 02:30."
  const backups = await record(request, source.id, content, 'one region for now. Backups run nightly at 02:30.', 'requirement');
  const costs = await record(request, source.id, content, 'Costs are reviewed every month.', 'fact');
  await post(request, `/v1/records/${region.id}/confirm`, {}, 200);
  // A confirmed replacement makes the region decision "replaced".
  const successor = await post(request, `/v1/records/${region.id}/supersede`, {
    kind: 'decision', title: `Two regions from next year (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, ...span(content, 'Backups run nightly at 02:30.') }],
  });
  await post(request, `/v1/records/${successor.id}/confirm`, {}, 200);

  await page.goto(`/sources/${source.id}`);
  await page.getByTestId('read-source').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Reading ${runId}`);
  await expect(page.getByTestId('reader-summary')).toContainText('Document');
  await expect(page.getByTestId('reader-summary')).toContainText('4 marked passages');
  await expect(page.getByTestId('reading-text')).toContainText('<img src="https://example.invalid/x.png"> stays text.');

  // Every mark has its own label, overlapping marks included, with kind and state in words for assistive tech.
  const tags = page.getByTestId('mark-tag');
  await expect(tags).toHaveCount(4);
  await expect(page.getByRole('link', { name: new RegExp(`^Decision, replaced: We keep one region for now\\. \\(${runId}\\)$`) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`^Requirement, awaiting review: one region`) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(`^Fact, awaiting review: Costs`) })).toBeVisible();
  // The highlighted text is exactly the quoted passage.
  const costsText = await page.locator(`mark[data-evidence="${costs.evidence[0].id}"]`).allInnerTexts();
  expect(costsText.join('').replace(/^\S+ Fact/, '').trim()).toBe('Costs are reviewed every month.');

  // Open the replaced decision.
  await page.getByRole('link', { name: /^Decision, replaced:/ }).click();
  const card = page.getByTestId('mark-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('mark-state')).toHaveText('Replaced');
  await expect(card.getByTestId('mark-state')).toHaveAttribute('data-code', 'replaced');
  await expect(card.getByTestId('mark-confirmed-by')).not.toHaveText('Not confirmed yet');
  await expect(card.getByTestId('mark-current')).toContainText(`Two regions from next year (${runId})`);
  await expect(card).toContainText('Also marked on this passage');

  // Next mark moves along the text; Close leaves the card.
  await card.getByRole('link', { name: 'Next mark' }).click();
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toContainText('one region for now. Backups run nightly');
  await expect(page.getByTestId('mark-card').getByTestId('mark-confirmed-by')).toHaveText('Not confirmed yet');
  await page.getByTestId('mark-close').click();
  await expect(page.getByTestId('mark-card')).toHaveCount(0);
  await expect(page.getByTestId('mark-list').getByRole('listitem')).toHaveCount(4);
  expect(backups.id).toBeTruthy();
});

test('an imported conversation reads as messages, and on a phone a mark opens as a sheet at the bottom', async ({ page, request }) => {
  const file = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8'));
  const imported = await request.post(`${api}/v1/imports/conversations`, {
    data: { file, fileName: 'conversations.json', conversationIds: ['c0ffee00-0000-4000-8000-00000000c001'] },
  });
  expect(imported.status()).toBe(200);
  const sourceId: string = (await imported.json()).results[0].sourceId;
  const reading = await (await request.get(`${api}/v1/sources/${sourceId}/reading`)).json();
  const firstMessage = reading.layout.blocks.find((b: { type: string }) => b.type === 'message');
  const [s0, e0] = firstMessage.ranges[0];
  const needle = (reading.revision.contentText as string).slice(s0, Math.min(e0, s0 + 30));
  // The import is the same source on every run (re-importing changes nothing), so this run's mark is found by its id.
  const asked = await record(request, sourceId, reading.revision.contentText, needle, 'question');
  const tag = `[data-testid="mark-tag"][data-evidence="${asked.evidence[0].id}"]`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/sources/${sourceId}/read`);
  await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
  const messages = page.getByTestId('message');
  expect(await messages.count()).toBeGreaterThanOrEqual(2);
  await expect(messages.first()).toHaveAttribute('data-role', 'user');
  await expect(messages.first().locator(tag)).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await messages.first().locator(tag).click();
  const card = page.getByTestId('mark-card');
  await expect(card).toBeVisible();
  expect(await card.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
  // The sheet slides up for 120 ms; measure once it has settled.
  await card.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const box = await card.boundingBox();
  expect(box && Math.round(box.y + box.height), 'the sheet sits on the bottom edge of the screen').toBeGreaterThanOrEqual(843);
});
