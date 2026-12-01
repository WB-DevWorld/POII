import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './security-guard';

// Found by walking every screen on staging (1 Dec 2026): on a phone or a tablet the text of a source comes before
// the list of its marks, and an unknown address offers the ways back in. Against the real built API and web app.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(201);
  return r.json();
}

async function markedSource(request: APIRequestContext): Promise<string> {
  const lines = ['Pump plan', '', 'We replace the pump in spring.', 'The old pump stays as a spare.', 'Nobody has checked the valve.'];
  const content = lines.join('\n');
  const source = await post(request, '/v1/sources', { title: `Pump plan ${runId}`, kind: 'paste', content });
  for (const [needle, kind] of [['We replace the pump in spring.', 'decision'], ['The old pump stays as a spare.', 'fact'], ['Nobody has checked the valve.', 'question']] as const) {
    const startChar = content.indexOf(needle);
    await post(request, '/v1/records', {
      kind, title: `${needle} (${runId})`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }],
    });
  }
  return source.id;
}

test('on a phone the text comes first; the header leads to the list of marks after it', async ({ page, request }) => {
  const id = await markedSource(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/sources/${id}/read`);
  const [text, list] = await Promise.all([page.getByTestId('reading-text').boundingBox(), page.getByTestId('marks').boundingBox()]);
  expect(text!.y, 'the text starts above the list of marks').toBeLessThan(list!.y);
  expect(text!.y, 'the text starts on the first screen').toBeLessThan(844);

  const toList = page.getByTestId('reader-to-list');
  await expect(toList).toBeVisible();
  await toList.click();
  await expect(page).toHaveURL(/#marks-list$/);
  await expect(page.getByTestId('mark-list')).toBeInViewport();

  // Beside the text on a wide screen, so the link is not needed there.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(toList).toBeHidden();
});

test('an unknown address says so and offers Start, Files and folders and Search', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  const card = page.getByTestId('not-found');
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('This page could not be found.');
  await expect(card.getByRole('link', { name: 'Go to Start' })).toHaveAttribute('href', '/start');
  await expect(card.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files');
  await expect(card.getByRole('link', { name: 'Search' })).toHaveAttribute('href', '/search');
  await expect(page).toHaveTitle(/^Page not found/);
});
