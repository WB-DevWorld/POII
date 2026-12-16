import type { APIRequestContext } from '@playwright/test';
import { countWords, waitingInApi } from './menu';
import { expect, test } from './security-guard';

// The menu's Recent (ADR-0023 §4, §9 item 2) against the real built API and web app (local-owner, AI off): what the
// person opened last (GET /v1/me/recent), not what the workspace brought in last. Newest first, at most five, each
// leading back where the person was; the page being shown is already in it; plain links that work without
// JavaScript. The menu's count of what waits for review stays the API's exact count.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function post(request: APIRequestContext, path: string, body: unknown) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(201);
  return r.json();
}

const NEEDLE = 'We close the shop at noon on Saturdays.';

/** A pasted source with one sentence to point at. */
async function source(request: APIRequestContext, n: number): Promise<{ id: string; title: string; start: number; end: number }> {
  const title = `Opening hours ${n} ${runId}`;
  // Each its own text: the API keeps one source per text (a second paste of the same text answers 200 with the first).
  const content = `Notes ${runId}-${n}\n\n${NEEDLE}\n`;
  const created = await post(request, '/v1/sources', { title, kind: 'paste', content });
  const start = content.indexOf(NEEDLE);
  return { id: created.id as string, title, start, end: start + NEEDLE.length };
}

test.describe("the menu's Recent", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('what you opened last, newest first, at most five, each leading back where you were; the page shown is in it', async ({ page, request, browser, baseURL }) => {
    test.setTimeout(120_000);
    const sources: Array<Awaited<ReturnType<typeof source>>> = [];
    for (let n = 1; n <= 5; n += 1) sources.push(await source(request, n));
    const first = sources[0]!;
    const record = await post(request, '/v1/records', {
      kind: 'decision', title: `Close at noon on Saturdays (${runId})`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: first.id, startChar: first.start, endChar: first.end }],
    });

    // Opened in this order: the first source at a passage, the four others at their top, then the record.
    await page.goto(`/sources/${first.id}/read?select=${first.start}-${first.end}`);
    for (const s of sources.slice(1)) await page.goto(`/sources/${s.id}/read`);
    await page.goto(`/records/${record.id}`);

    const recent = page.getByTestId('menu-recent');
    await expect(page.locator('#menu-recent')).toHaveText('Recent');
    const links = recent.getByRole('link');
    // Exactly five, as before: the record being shown leads (the visit is noted before the list is read), then the
    // sources newest first; the first source, opened earliest, is the sixth and is not listed.
    await expect(links).toHaveText([record.title, ...sources.slice(1).reverse().map(s => s.title)]);
    await expect(links.first()).toHaveAttribute('href', `/records/${record.id}`);
    await expect(links.nth(1)).toHaveAttribute('href', `/sources/${sources[4]!.id}/read`);

    // Opened again, the first source comes back to the top, with the passage it was opened at.
    await page.goto(`/sources/${first.id}/read?select=${first.start}-${first.end}`);
    await page.goto('/files'); // a page that names no item, so it adds nothing to the list
    await expect(links).toHaveCount(5);
    await expect(links.first()).toHaveText(first.title);
    await expect(links.first()).toHaveAttribute('href', `/sources/${first.id}/read?start=${first.start}&end=${first.end}#span`);
    await expect(links.nth(1)).toHaveText(record.title);

    // The menu's count of what waits for review is still the API's own, exact.
    const words = countWords(await waitingInApi(page));
    if (words.item) {
      await expect(page.getByRole('link', { name: 'Waiting for review', exact: true })).toHaveAccessibleDescription(words.item);
      await expect(page.getByTestId('menu-waiting-count')).toContainText(words.figure!);
    } else {
      await expect(page.getByTestId('menu-waiting-count')).toHaveCount(0);
    }

    // Without JavaScript: the same plain links, and one leads to the record.
    const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 }, baseURL });
    try {
      const plain = await noScript.newPage();
      await plain.goto('/files');
      const plainLinks = plain.getByTestId('menu-recent').getByRole('link');
      await expect(plainLinks).toHaveCount(5);
      await plainLinks.filter({ hasText: record.title }).click();
      await expect(plain).toHaveURL(new RegExp(`/records/${record.id}$`));
      await expect(plain.getByTestId('menu-recent').getByRole('link').first()).toHaveText(record.title);
    } finally {
      await noScript.close();
    }
  });
});
