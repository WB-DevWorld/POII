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

let made = 0;

/** A source with three marks. Its text differs on every call: POII keeps one copy of the same text (deduplicated). */
async function markedSource(request: APIRequestContext): Promise<string> {
  made += 1;
  const lines = [`Pump plan ${runId}-${made}`, '', 'We replace the pump in spring.', 'The old pump stays as a spare.', 'Nobody has checked the valve.'];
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

test('a fold-out heading laid out as a row still shows its arrow, turned when it opens', async ({ page, request }) => {
  const id = await markedSource(request);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/sources/${id}/read`);
  await page.getByRole('link', { name: /^Decision, awaiting review: We replace the pump in spring/ }).click();
  const reject = page.getByTestId('mark-card').locator('summary', { hasText: 'Reject' });
  const arrow = () => reject.evaluate(el => {
    const cs = getComputedStyle(el, '::before');
    return { content: cs.content, transform: cs.transform };
  });
  expect((await arrow()).content).toContain('▸');
  expect((await arrow()).transform).toBe('none');
  await reject.click();
  await expect.poll(async () => (await arrow()).transform).not.toBe('none');
  // The heading's name for assistive tech is still just its words.
  await expect(reject).toHaveAccessibleName('Reject');
});

test('on a phone the text comes first; the header opens the list of marks as a sheet', async ({ page, request }) => {
  const id = await markedSource(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/sources/${id}/read`);
  await expect(page.getByTestId('reading-text')).toBeVisible();
  expect((await page.getByTestId('reading-text').boundingBox())!.y, 'the text starts in the first half of the screen').toBeLessThan(422);
  await expect(page.getByTestId('marks'), 'the panel is closed until asked for').toBeHidden();

  const toList = page.getByTestId('reader-to-list');
  await expect(toList).toBeVisible();
  await toList.click();
  await expect(page).toHaveURL(/\?panel=marks#reader-panel$/);
  await expect(page.getByTestId('mark-list')).toBeInViewport();

  // Beside the text on a wide screen, so the link is not needed there.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(toList).toBeHidden();
});

test('an unknown address says so and offers Home, All files and folders and Search or jump to', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  const card = page.getByTestId('not-found');
  await expect(card.getByRole('heading', { level: 1 })).toHaveText('This page could not be found.');
  await expect(card.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/home');
  await expect(card.getByRole('link', { name: 'All files and folders', exact: true })).toHaveAttribute('href', '/files');
  await expect(card.getByRole('link', { name: 'Search or jump to', exact: true })).toHaveAttribute('href', '/search');
  await expect(page).toHaveTitle(/^Page not found/);
});
