import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// ADR-0023 §5 and §11: `/sources/[id]/ai` and its "sent" page are folded into "Check before it is sent"
// (`/ai/check/[sourceId]`) and "What was sent" (`/ai/sent/[previewId]`). One test per old link: each old address leads
// to its new one with its whole query, and a fragment the browser holds is carried over. The redirect is temporary (307)
// until the owner has seen the New look on staging: a permanent one (308) stays in browsers if a fold is taken back.
// With AI off (as in CI); no provider is involved. The new pages themselves: ai-consent.spec.ts, ai-send.spec.ts and
// ai-reuse.spec.ts (with a mocked provider), and a11y.spec.ts through SCREEN_PAGES. The links that lead here: the source
// page's (ai.spec.ts) and the Reader's, shown only with AI on (ai-consent.spec.ts).
const apiPort = Number(process.env.SMOKE_API_PORT ?? 3001);
const apiUrl = `http://127.0.0.1:${apiPort}`;
const runId = Date.now().toString(36);
const PREVIEW = '01900000-0000-7000-8000-0000000000aa';
const CONSENT = '01900000-0000-7000-8000-0000000000bb';
let sourceId = '';

async function newSource(request: APIRequestContext): Promise<string> {
  const r = await request.post(`${apiUrl}/v1/sources`, {
    data: { title: `Folded AI page ${runId}`, kind: 'paste', content: `Folded AI page ${runId}.\nDecision: ship weekly.\n` },
  });
  expect(r.ok(), await r.text()).toBeTruthy();
  return (await r.json()).id as string;
}

/** The answer to the old address, without following it: a temporary redirect to `to` (never a permanent one, yet). */
async function expectFolded(request: APIRequestContext, baseURL: string, from: string, to: string) {
  const r = await request.get(`${baseURL}${from}`, { maxRedirects: 0 });
  expect(r.status(), `${from} answers a temporary redirect`).toBe(307);
  expect(new URL(r.headers()['location']!, baseURL).pathname + new URL(r.headers()['location']!, baseURL).search, `${from} leads to ${to}`).toBe(to);
}

test.beforeAll(async ({ request }) => {
  sourceId = await newSource(request);
});

test('the old finding-decisions address leads to "Check before it is sent" for the same file', async ({ page, request, baseURL }) => {
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai`, `/ai/check/${sourceId}`);
  await page.goto(`/sources/${sourceId}/ai`);
  await expect(page).toHaveURL(new RegExp(`/ai/check/${sourceId}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check before it is sent');
  await expect(page.locator('.crumbs')).toContainText('Find decisions in this file');
});

test('the source page’s link with a selection (`?start=&end=`) keeps the part of the file', async ({ page, request, baseURL }) => {
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai?start=3&end=9`, `/ai/check/${sourceId}?start=3&end=9`);
  await page.goto(`/sources/${sourceId}/ai?start=3&end=9`);
  await expect(page).toHaveURL(new RegExp(`/ai/check/${sourceId}\\?start=3&end=9$`));
  // AI is off here: the way back to add records by hand keeps the same part of the file.
  await expect(page.getByTestId('ai-unavailable')).toHaveAttribute('data-reason', 'off');
  await expect(page.getByRole('link', { name: 'Back to the source' })).toHaveAttribute('href', `/sources/${sourceId}?start=3&end=9#span`);
});

test('"Approve again" with its scope keeps every value and the part after #', async ({ page, request, baseURL }) => {
  const query = `?mode=once&provider=anthropic&tier=mid&replaces=${CONSENT}&keep=top&ceiling=2.50&start=3&end=9`;
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai${query}`, `/ai/check/${sourceId}${query}`);
  await page.goto(`/sources/${sourceId}/ai${query}#ask-once`);
  await expect(page).toHaveURL(`${baseURL}/ai/check/${sourceId}${query}#ask-once`);
});

test('a preview, a mode chosen and a withdrawal notice keep their query, repeated names included', async ({ request, baseURL }) => {
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai?preview=${PREVIEW}&provider=openai`, `/ai/check/${sourceId}?preview=${PREVIEW}&provider=openai`);
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai?mode=every_request&withdrawn=${CONSENT}`, `/ai/check/${sourceId}?mode=every_request&withdrawn=${CONSENT}`);
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai?x=1&x=2`, `/ai/check/${sourceId}?x=1&x=2`);
});

test('the old "What was sent" address of a reply or an approval’s use leads to "What was sent" for the request', async ({ page, request, baseURL }) => {
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai/sent/${PREVIEW}`, `/ai/sent/${PREVIEW}`);
  await expectFolded(request, baseURL!, `/sources/${sourceId}/ai/sent/${PREVIEW}?from=approval`, `/ai/sent/${PREVIEW}?from=approval`);
  await page.goto(`/sources/${sourceId}/ai/sent/${PREVIEW}`);
  await expect(page).toHaveURL(new RegExp(`/ai/sent/${PREVIEW}$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('What was sent');
  // Nothing was sent with this id: the page says so, and keeps no source's name in its address any more.
  await expect(page.getByTestId('ai-sent-nothing')).toBeVisible();
});
