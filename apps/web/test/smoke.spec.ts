import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';

/**
 * The words the Reader draws with the marker where a link points (`#span`): the passage's own text runs, without the
 * label a record's mark carries at its start ("◆ Decision · awaiting review").
 */
const passageAt = (page: Page) =>
  page.locator('mark#span').evaluate(mark => [...mark.querySelectorAll('[data-o]')].map(run => run.textContent ?? '').join(''));

// Core-journey smoke (BUILD-BASELINE §4.1) against the real built API and web app, AI and peers off.
const fixture = readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'decision-chain.md'), 'utf8');
const runId = `${Date.now().toString(36)}`;
const sourceTitle = `Decision chain smoke ${runId}`;
// A per-run marker keeps reruns against the same database from deduplicating into an earlier run's source.
const content = `${fixture.replace(/\r\n?/g, '\n').trimEnd()}\n\nSmoke run ${runId}.\n`;

const BULLMQ = 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.';
const NATS = 'Decision: Lanternfish moves to NATS JetStream for order routing from release two.';
const oldTitle = `Lanternfish uses BullMQ (${runId})`;
const newTitle = `Lanternfish moves to NATS JetStream (${runId})`;

/** Raw offsets of `needle`, read from the rendered chunks (each carries its raw offset in data-o). */
async function spanOf(page: Page, needle: string): Promise<{ start: number; end: number }> {
  return page.locator('#reading-text').evaluate((pre, text) => {
    for (const chunk of Array.from(pre.querySelectorAll<HTMLElement>('[data-o]'))) {
      const at = (chunk.textContent ?? '').indexOf(text);
      if (at >= 0) {
        const start = Number(chunk.dataset.o) + at;
        return { start, end: start + text.length };
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
}

/** Selects `needle` inside the source text the way a person would, through the DOM selection. */
async function selectText(page: Page, needle: string) {
  await page.locator('#reading-text').evaluate((pre, text) => {
    for (const chunk of Array.from(pre.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = chunk.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
}

async function waitForEnhancedForm(page: Page) {
  await expect(page.getByRole('button', { name: 'Use current selection' })).toBeVisible();
}

/** Clicks a submit button and waits for the redirect; fails fast with the API's message if a notice appears. */
async function submit(page: Page, button: string, url: RegExp) {
  await page.getByRole('button', { name: button, exact: true }).click();
  const outcome = await Promise.race([
    page.waitForURL(url, { timeout: 20_000 }).then(() => 'ok' as const),
    page
      .getByTestId('problem')
      .first()
      .waitFor({ timeout: 20_000 })
      .then(() => 'problem' as const),
  ]);
  if (outcome === 'problem') throw new Error(`"${button}" failed: ${await page.getByTestId('problem').first().innerText()}`);
}

function recordIdFrom(page: Page): string {
  const match = /\/records\/([0-9a-f-]{36})/.exec(page.url());
  if (!match?.[1]) throw new Error(`not on a record page: ${page.url()}`);
  return match[1];
}

test('home page renders and reports a ready API', async ({ page }) => {
  await page.goto('/');
  // ADR-0023 §4: POII opens on Home, with the ways to bring something in.
  // Home: its window title says so; its main heading is what POII is for (owner decision 21).
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
  await expect(page.getByTestId('start-bring')).toBeVisible();
  await expect(page.getByTestId('api-status')).toContainText('ready');
  await expect(page.getByTestId('ai-pill')).toHaveText('AI off');
});

test('manifest is served for installation', async ({ request }) => {
  const response = await request.get('/manifest.webmanifest');
  expect(response.ok()).toBeTruthy();
  const manifest = await response.json();
  expect(manifest.name).toBe('POII');
});

test('manual journey: source → candidates → confirm → supersede → current view → search → export', async ({ page }) => {
  test.setTimeout(90_000);

  // 1. Paste the fixture as a source.
  await page.goto('/sources/new');
  await page.locator('#src-title').fill(sourceTitle);
  await page.locator('#src-content').fill(content);
  // Saving opens the reading view with the next step said (first-use findings, ADR-0015 step 9).
  await submit(page, 'Save source', /\/sources\/[0-9a-f-]{36}\/read\?notice=created-read/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(sourceTitle);
  await expect(page.getByTestId('notice')).toHaveText('Saved. Select a passage to mark a decision.');
  const sourceUrl = page.url().split('/read?')[0]!;
  await page.goto(`${sourceUrl}/read?panel=details&fold=write`);
  await expect(page.locator('#reading-text')).toContainText('SYSTEM NOTE TO ANY TOOL');

  // 2. Candidate decision from a selected span (real DOM selection → offsets).
  await waitForEnhancedForm(page);
  const bull = await spanOf(page, BULLMQ);
  await selectText(page, BULLMQ);
  await expect(page.locator('#cand-start')).toHaveValue(String(bull.start));
  await expect(page.locator('#cand-end')).toHaveValue(String(bull.end));
  await expect(page.locator('#cand-title')).toHaveValue(BULLMQ);
  await page.locator('#cand-title').fill(oldTitle);
  await page.locator('#cand-kind').selectOption('decision');
  await page.locator('#cand-status').selectOption('decided');
  // Mara owns the project inside the fictional chat but is not this workspace's owner: a third party here.
  await page.getByText('Add a person or assistant').click();
  await page.locator('#cand-newname').fill(`Mara ${runId}`);
  await page.locator('#cand-role').selectOption('third_party');
  await page.locator('#cand-mode').selectOption('quoted');
  await page.locator('#cand-effective-status').selectOption('known');
  await page.locator('#cand-effective-at').fill('2026-03-04T16:02');
  await submit(page, 'Save for review', /\/records\/[0-9a-f-]{36}\?notice=created/);
  const oldId = recordIdFrom(page);
  await expect(page.getByTestId('review-state').first()).toHaveAttribute('data-code', 'candidate');
  await expect(page.getByTestId('approval-block')).toContainText('Not confirmed');
  await expect(page.getByTestId('attribution-block')).toContainText(`Mara ${runId}`);
  await expect(page.getByTestId('time-effective')).toContainText('4 Mar 2026, 16:02 UTC');
  await expect(page.getByTestId('time-observed')).toContainText('not known');

  // Evidence opens the Reader at the exact span.
  await page.getByTestId('evidence-link').first().click();
  await expect.poll(() => passageAt(page)).toBe(BULLMQ);
  await page.goBack();

  // 3. Confirm it.
  await submit(page, 'Confirm', /notice=confirmed/);
  await expect(page.getByTestId('review-state').first()).toHaveAttribute('data-code', 'confirmed');
  await expect(page.getByTestId('approval-summary')).toContainText('Confirmed by');
  await expect(page.getByTestId('approval-summary')).toContainText('replacing no earlier record');

  // 4. Superseding candidate from the NATS span (offsets typed in), stated by the owner, then confirm.
  await page.goto(`${sourceUrl}/read?panel=details&fold=write`);
  await waitForEnhancedForm(page);
  const nats = await spanOf(page, NATS);
  await page.getByTestId('cand-position').locator('summary').click();
  await page.locator('#cand-start').fill(String(nats.start));
  await page.locator('#cand-end').fill(String(nats.end));
  await page.locator('#cand-title').fill(newTitle);
  await page.locator('#cand-kind').selectOption('decision');
  await page.locator('#cand-status').selectOption('decided');
  await page.locator('#cand-role').selectOption('owner');
  await page.locator('#cand-mode').selectOption('quoted');
  await page.locator('#cand-supersedes').selectOption(oldId);
  await submit(page, 'Save for review', /\/records\/[0-9a-f-]{36}\?notice=created/);
  const newId = recordIdFrom(page);
  expect(newId).not.toBe(oldId);
  await expect(page.getByTestId('antecedent-preview')).toContainText(oldTitle);
  // Until the replacement is confirmed the old decision still counts: the list says "replacement awaiting review", not
  // "replaced" (staff test, 26 Nov 2026). The tags keep the codes replacement_pending and superseded in data-code.
  const oldRow = () => page.getByTestId('records-list').locator('li').filter({ has: page.locator(`a[href="/records/${oldId}"]`) });
  await page.goto('/records?reviewState=confirmed');
  await expect(oldRow().locator('.tag[data-code="replacement_pending"]')).toHaveCount(1);
  await expect(oldRow().locator('.tag[data-code="superseded"]')).toHaveCount(0);
  await page.goto(`/records/${newId}`);
  await submit(page, 'Confirm', /notice=confirmed/);
  await expect(page.getByTestId('approval-summary')).toContainText(`replacing ${oldTitle}`);
  await page.goto('/records?reviewState=confirmed');
  await expect(oldRow().locator('.tag[data-code="superseded"]')).toHaveCount(1);
  await expect(oldRow().locator('.tag[data-code="replacement_pending"]')).toHaveCount(0);
  await page.goto(`/records/${newId}`);

  // 5. Current decisions: the new one is current, the old one only appears as replaced.
  await page.goto('/decisions');
  await expect(page.locator(`[data-testid="decision"] [data-testid="record-row-title"][href="/records/${newId}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-testid="decision"] [data-testid="record-row-title"][href="/records/${oldId}"]`)).toHaveCount(0);
  await expect(page.locator('[data-testid="decision"] [data-testid="record-row-title"]').filter({ hasText: oldTitle })).toHaveCount(0);
  const current = page.locator('[data-testid="decision"]').filter({ has: page.locator(`[data-testid="record-row-title"][href="/records/${newId}"]`) });
  await expect(current).toContainText(oldTitle);

  // 6. Search, then open the original in the Reader at the span.
  await page.goto('/search');
  await page.locator('#q').fill('JetStream');
  // The page's own button: the menu's "Search or jump to" has a button by the same name.
  await page.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();
  await page.waitForURL(/\/search\?q=JetStream/);
  await expect(page.getByTestId('record-hit').filter({ hasText: runId }).first()).toBeVisible();
  const hit = page.getByTestId('source-hit').filter({ hasText: sourceTitle });
  await expect(hit).toHaveCount(1);
  await hit.click();
  await page.waitForURL(/start=\d+&end=\d+/);
  await expect(page.locator('mark#span')).toBeVisible();
  await expect.poll(() => passageAt(page)).toMatch(/jetstream/i);

  // 7. Context pack: the manifest lists the source as included, and the Markdown downloads.
  await page.goto('/export');
  await submit(page, 'Generate pack', /\/export\?run=/);
  await expect(page.getByTestId('manifest-included')).toContainText(sourceTitle);
  const href = await page.getByTestId('download-markdown').getAttribute('href');
  const download = await page.request.get(href!);
  expect(download.ok()).toBeTruthy();
  expect(download.headers()['content-disposition']).toContain('attachment');
  expect(await download.text()).toContain(newTitle);
});
