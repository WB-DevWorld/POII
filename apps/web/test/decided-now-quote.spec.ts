import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';

/**
 * The words the Reader draws with the marker where a link points (`#span`): the passage's own text runs, without the
 * label a record's mark carries at its start ("◆ Decision · confirmed").
 */
const passageAt = (page: Page) =>
  page.locator('mark#span').evaluate(mark => [...mark.querySelectorAll('[data-o]')].map(run => run.textContent ?? '').join(''));

// ADR-0023 §6 on Records filtered to "Decided now": a record is shown with the quote it came from. Each row quotes the
// words its decision rests on, short, beside the link that opens that passage in the Reader.

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

test('a decided-now row quotes the passage it rests on, and its link opens that passage in the Reader', async ({ page, request }) => {
  const passage = `We keep one region for now and look again in June (${runId}).`;
  const content = `# Hosting call\n\nOwner: ${passage}\nOwner: Backups stay in the same region.\n`;
  const made = await request.post(`${api}/v1/sources`, { data: { title: `Hosting call ${runId}`, kind: 'paste', content } });
  expect(made.ok()).toBe(true);
  const source = (await made.json()) as { id: string };
  const startChar = content.indexOf(passage);
  const created = await request.post(`${api}/v1/records`, {
    data: {
      kind: 'decision', title: `One region for now (${runId})`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar, endChar: startChar + passage.length }],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const record = (await created.json()) as { id: string };
  expect((await request.post(`${api}/v1/records/${record.id}/confirm`, { data: {} })).ok()).toBe(true);

  await page.goto('/records?kind=decision&current=true');
  const row = page.locator(`[data-testid="decision"][data-record-id="${record.id}"]`);
  const evidence = row.getByTestId('current-evidence');
  // The words come right under the sentence (ADR-0023 §6); the main evidence keeps its link under the approval.
  await expect(row.getByTestId('record-row-quote')).toHaveText(passage);
  await expect(evidence.getByTestId('current-quote')).toHaveCount(0);
  await evidence.getByRole('link', { name: /^Main evidence: / }).click();
  await page.waitForURL(new RegExp(`/sources/${source.id}/read\\?.*start=${startChar}&end=${startChar + passage.length}`));
  await expect.poll(() => passageAt(page)).toBe(passage);
});
