import type { APIRequestContext, Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { changeKindTerms, importBatchStatusTerms, importDecisionTerms, reviewStateTerms, sourceKindTerms } from '../src/lib/labels';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Home's two lists (ADR-0023 §4, §9 item 2) against the real built API and web app (local-owner, AI off):
// - "Where you stopped": what the person opened last, where they were (GET /v1/me/recent); their own chats by when
//   each was last used (order=last_used); the records they worked on (GET /v1/changes?mine=1); the export they are
//   going through at the step where they stopped, dated by when they last chose in it (lastDecidedAt); newest first,
//   the words leading (§6), then how far the person got (owner decision 24), each a plain link that works without
//   JavaScript;
// - "Since your last visit": an export read since then, counted and listed;
// - both lists in the light and the dark theme, on a computer and on a phone, with axe and the layout rules.
// The order of Home and the rows of files: home.spec.ts. The first visit and an empty workspace: start-picture.spec.ts.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
/** When, short, as Home says it (lib/format shortWhen): "today 15:02 UTC", "yesterday", "Tue 8 Dec", "30 Nov", "30 Dec 2025". */
const DAY_WORDS = /(today \d\d:\d\d UTC|yesterday|[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}|\d{1,2} [A-Z][a-z]{2}( \d{4})?)/.source;
let made = 0;

async function call(request: APIRequestContext, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, headers?: Record<string, string>) {
  const r = await request.fetch(`${api}${path}`, { method, ...(body === undefined ? {} : { data: body }), ...(headers ? { headers } : {}) });
  expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.json();
}

const PASSAGE = 'we keep the shop open late on Fridays';

/** A pasted source, brought in by the person (local-owner: every call is the owner's), with one passage to point at. */
async function source(request: APIRequestContext, title: string): Promise<{ id: string; title: string; start: number; end: number }> {
  made += 1;
  const full = `${title} ${runId}-${made}`;
  const content = `Notes\n\n${full}: ${PASSAGE}.`;
  const created = await call(request, 'POST', '/v1/sources', { title: full, kind: 'paste', content });
  const start = content.indexOf(PASSAGE);
  return { id: created.id as string, title: full, start, end: start + PASSAGE.length };
}

/** A record the person marks in a source, left awaiting review: a change of their own. */
async function record(request: APIRequestContext, from: { id: string; start: number; end: number }, title: string): Promise<{ id: string; title: string }> {
  const created = await call(request, 'POST', '/v1/records', {
    kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: from.id, startChar: from.start, endChar: from.end }],
  });
  return { id: created.id as string, title };
}

/** An Ask POII chat started by the person, with its first question saved (nothing is sent: AI is off). */
async function chat(request: APIRequestContext, question: string): Promise<string> {
  return (await call(request, 'POST', '/v1/chats', { message: question, scope: { kind: 'workspace' } })).chatId as string;
}

/**
 * An export as the import library takes it: the ChatGPT fixture's two conversations, with fresh ids so they are new
 * to POII, uploaded in one part, then read into a batch. Resolves once the batch is read.
 */
async function exportBatch(request: APIRequestContext, fileName: string): Promise<{ id: string }> {
  const conversations = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  const fresh = conversations.map((c, i) => ({ ...c, conversation_id: `home-${runId}-${made}-${i}`, id: `home-${runId}-${made}-${i}`, title: `${String(c.title)} ${runId}` }));
  made += 1;
  const bytes = Buffer.from(JSON.stringify(fresh), 'utf8');
  const upload = await call(request, 'POST', '/v1/uploads', { fileName, mediaType: 'application/json', byteLength: bytes.length });
  expect(upload.chunkCount, 'a small export goes in one part').toBe(1);
  await call(request, 'PUT', `/v1/uploads/${upload.id}/parts/0`, bytes, { 'content-type': 'application/octet-stream' });
  await call(request, 'POST', `/v1/uploads/${upload.id}/complete`, {});
  await expect.poll(async () => (await call(request, 'GET', `/v1/uploads/${upload.id}`)).status, { timeout: 30_000 }).toBe('complete');
  const batch = await call(request, 'POST', '/v1/import-batches', { uploadIds: [upload.id] });
  await expect.poll(async () => (await call(request, 'GET', `/v1/import-batches/${batch.id}`)).status, { timeout: 30_000 }).toBe('ready');
  return { id: batch.id as string };
}

type PgClient = { connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

/** Ends the current visit as if it had ended `ago` ms ago, so the next page starts a new one (the API's 30-minute gap). */
async function endVisitAgo(ago: number): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to move the last visit back');
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: databaseUrl! });
  await client.connect();
  try {
    await client.query(`UPDATE person_setting SET value = jsonb_set(value, '{lastSeenAt}', to_jsonb($1::text)) WHERE key = 'visit'`, [new Date(Date.now() - ago).toISOString()]);
  } finally {
    await client.end();
  }
}

/** Both lists in both themes, with axe and the layout rules. */
async function checkBothThemes(page: Page, where: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.reload();
    await expect(page.getByTestId('start-continue')).toBeVisible();
    await expectSoundLayout(page, `Home's lists ${where}, ${colorScheme}`);
    await expectNoSeriousAxeFindings(page, `Home's lists ${where}, ${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: null });
}

test.describe('where you stopped', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('what you opened, your chat, the record you worked on and the export you are going through, newest first, the words leading', async ({ page, request }) => {
    test.setTimeout(120_000);
    const file = await source(request, 'Opening hours');
    const decision = await record(request, file, `Open late on Fridays (${runId})`);
    const question = `When do we close on Fridays (${runId})?`;
    const chatId = await chat(request, question);
    const exportName = `home-${runId}.json`;
    const batch = await exportBatch(request, exportName);
    // One item of the export chosen: the export was last worked on now.
    const { items } = await call(request, 'GET', `/v1/import-batches/${batch.id}/items`) as { items: Array<{ id: string }> };
    await call(request, 'POST', `/v1/import-batches/${batch.id}/decisions`, { decision: 'skip', itemIds: [items[0]!.id] });
    // Last of all, the file is opened in the Reader at a passage.
    await page.goto(`/sources/${file.id}/read?select=${file.start}-${file.end}`);
    await page.goto('/home');

    const stopped = page.getByTestId('start-continue');
    await expect(stopped.getByRole('heading', { level: 2 })).toHaveText('Where you stopped');
    // The list says what it covers.
    await expect(stopped.getByTestId('home-stopped-covers')).toHaveText(
      'What you opened last, your latest chats, the records you worked on and the exports you are going through, newest first.',
    );

    // The file, opened last: its title, then where it is filed and when it was opened, then how it came in. It leads
    // back to the passage where the person was.
    const fileRow = stopped.getByRole('link', { name: new RegExp(escapeRegExp(file.title)) });
    await expect(fileRow).toHaveAttribute('href', `/sources/${file.id}/read?start=${file.start}&end=${file.end}#span`);
    await expect(fileRow.locator('> span').first()).toHaveText(file.title);
    // How far the person got: the second of its two passages ("Notes", then the line with the passage they picked).
    await expect(fileRow.getByTestId('home-row-reached')).toHaveText('Passage 2 of 2');
    // It is drawn where it is read: under the title, above where the file is filed, and the tile keeps its width.
    {
      const title = (await fileRow.locator('> span').first().boundingBox())!;
      const reached = (await fileRow.getByTestId('home-row-reached').boundingBox())!;
      const meta = (await fileRow.getByTestId('start-row-meta').boundingBox())!;
      expect(reached.y, 'the sentence is under the title').toBeGreaterThanOrEqual(title.y + title.height - 1);
      expect(reached.y + reached.height, 'the sentence is above where the file is').toBeLessThanOrEqual(meta.y + 1);
      expect(title.x, 'the title starts beside the 40 px tile, not further in').toBeLessThan(reached.x + 80);
    }
    await expect(fileRow.getByTestId('start-row-meta')).toHaveText(new RegExp(`^Not in a folder yet · opened ${DAY_WORDS}$`));
    await expect(fileRow.getByTestId('home-row-origin')).toHaveText(sourceKindTerms.paste.label);
    await expect(fileRow.getByTestId('home-row-waiting')).toHaveText('1 awaiting review');

    // The export, last worked on: its files, then how far it has come and when an item was last chosen, then where it stands.
    const exportRow = stopped.getByRole('link', { name: new RegExp(escapeRegExp(exportName)) });
    await expect(exportRow).toHaveAttribute('href', `/imports/library/${batch.id}?decision=undecided`);
    await expect(exportRow.locator('> span').first()).toHaveText(exportName);
    await expect(exportRow.getByTestId('start-row-meta')).toHaveText(new RegExp(`^1 of 2 still to choose · worked on ${DAY_WORDS}$`));
    await expect(exportRow.getByTestId('home-row-reached'), 'an export says how far it has come in its own words').toHaveCount(0);
    await expect(exportRow.getByTestId('home-row-state')).toHaveText(importDecisionTerms.undecided.label);
    await expect(exportRow.getByTestId('home-row-state')).toHaveAttribute('data-code', 'undecided');

    // The chat: its question leads, then where it is filed and when it was last used, then what it is.
    const chatRow = stopped.getByRole('link', { name: new RegExp(escapeRegExp(question)) });
    await expect(chatRow).toHaveAttribute('href', `/ask/${chatId}`);
    await expect(chatRow.locator('> span').first()).toHaveText(question);
    await expect(chatRow.getByTestId('home-row-reached')).toHaveText('Question 1 in this chat');
    await expect(chatRow.getByTestId('start-row-meta')).toHaveText(new RegExp(`^Not in a folder yet · last used ${DAY_WORDS}$`));
    await expect(chatRow.getByTestId('home-row-origin')).toHaveText(sourceKindTerms.chat.label);
    await expect(chatRow.getByTestId('home-row-origin')).toHaveAttribute('data-code', 'chat');

    // The record the person marked: its words, then where it is filed and when, then what they did and that it waits.
    const recordRow = stopped.getByRole('link', { name: new RegExp(escapeRegExp(decision.title)) });
    await expect(recordRow).toHaveAttribute('href', `/records/${decision.id}`);
    await expect(recordRow.locator('> span').first()).toHaveText(decision.title);
    await expect(recordRow.getByTestId('home-row-reached'), 'a record has no place to stop in').toHaveCount(0);
    await expect(recordRow.getByTestId('start-row-meta')).toHaveText(new RegExp(`^Not in a folder yet · worked on ${DAY_WORDS}$`));
    await expect(recordRow.getByTestId('home-row-state')).toHaveText(changeKindTerms.create!.label);
    await expect(recordRow.getByTestId('home-row-state')).toHaveAttribute('data-code', 'create');
    await expect(recordRow.getByTestId('home-row-also')).toHaveText(reviewStateTerms.candidate.label);

    // Newest first: the file, the export, the chat, the record, ahead of anything older; each row's kind is known.
    const rows = stopped.getByTestId('home-row');
    for (const [n, kind, words] of [[0, 'file', file.title], [1, 'export', exportName], [2, 'chat', question], [3, 'record', decision.title]] as const) {
      await expect(rows.nth(n)).toHaveAttribute('data-kind', kind);
      await expect(rows.nth(n)).toContainText(words);
    }
    expect(await rows.count()).toBeLessThanOrEqual(6);
    // No row shows an id, and every link is at least 44 px tall.
    for (const text of await rows.allInnerTexts()) expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    for (const box of await stopped.locator('ul a').evaluateAll(els => els.map(el => el.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);

    // Opened again, the record comes first, as opened, with its kind and that it waits.
    await page.goto(`/records/${decision.id}`);
    await page.goto('/home');
    const opened = page.getByTestId('start-continue').getByTestId('home-row').first();
    await expect(opened).toHaveAttribute('data-kind', 'record');
    await expect(opened.getByTestId('start-row-meta')).toHaveText(new RegExp(`^Not in a folder yet · opened ${DAY_WORDS}$`));
    await expect(opened.getByTestId('home-row-state')).toHaveAttribute('data-code', 'decision');
    await expect(opened.getByTestId('home-row-reached')).toHaveCount(0);
    await expect(page.getByTestId('start-continue').getByRole('link', { name: new RegExp(escapeRegExp(decision.title)) })).toHaveCount(1);

    await checkBothThemes(page, 'on a computer');

    // The export's row leads to the items still to choose, where the person stopped.
    await page.getByTestId('start-continue').getByRole('link', { name: new RegExp(escapeRegExp(exportName)) }).click();
    await expect(page).toHaveURL(new RegExp(`/imports/library/${batch.id}\\?decision=undecided$`));
    await expect(page.getByTestId('item')).toHaveCount(1);
    for (const choice of await page.getByTestId('item').evaluateAll(els => els.map(el => el.getAttribute('data-decision')))) expect(choice).toBe('undecided');
  });

  test('on a phone, in both themes, and without JavaScript: plain links that lead where you stopped', async ({ browser, request, baseURL }) => {
    const file = await source(request, 'Delivery rota');
    const question = `Who drives the van on Mondays (${runId})?`;
    const chatId = await chat(request, question);
    // The file is where the person stopped once they have opened it.
    await call(request, 'POST', '/v1/me/visit', { opened: { kind: 'source', id: file.id } });

    const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, baseURL });
    try {
      const page = await phone.newPage();
      await page.goto('/home');
      const stopped = page.getByTestId('start-continue');
      await expect(stopped.getByRole('link', { name: new RegExp(file.title) })).toBeVisible();
      // Opened at its top: no position, so it was opened at the start.
      await expect(stopped.getByRole('link', { name: new RegExp(file.title) }).getByTestId('home-row-reached')).toHaveText('Opened at the start');
      await expect(stopped.getByRole('link', { name: new RegExp(`Who drives the van on Mondays \\(${runId}\\)`) })).toBeVisible();
      await checkBothThemes(page, 'on a phone');
    } finally {
      await phone.close();
    }

    const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, baseURL });
    try {
      const page = await noScript.newPage();
      await page.goto('/home');
      const stopped = page.getByTestId('start-continue');
      await expect(stopped.getByTestId('home-stopped-covers')).toBeVisible();
      // Said by the server: the sentence needs no script.
      await expect(stopped.getByRole('link', { name: new RegExp(`Who drives the van on Mondays \\(${runId}\\)`) }).getByTestId('home-row-reached'))
        .toHaveText('Question 1 in this chat');
      await stopped.getByRole('link', { name: new RegExp(`Who drives the van on Mondays \\(${runId}\\)`) }).click();
      await expect(page).toHaveURL(new RegExp(`/ask/${chatId}`));
      await page.goto('/home');
      await page.getByTestId('start-continue').getByRole('link', { name: new RegExp(file.title) }).click();
      await expect(page).toHaveURL(new RegExp(`/sources/${file.id}/read`));
    } finally {
      await noScript.close();
    }
  });
});

test.describe('since your last visit', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('an export read since then is counted and listed, its files first, then what it holds, then that it is ready', async ({ page, request }) => {
    test.setTimeout(120_000);
    await page.goto('/home'); // a visit is under way
    const exportName = `since-${runId}.json`;
    const batch = await exportBatch(request, exportName);
    await endVisitAgo(2 * 60 * 60 * 1000);
    await page.goto('/home');

    const changed = page.getByTestId('start-changed');
    await expect(changed).toHaveAttribute('data-since', 'visit');
    await expect(changed.getByTestId('home-since-count')).toHaveText(/\b\d+ exports? (was|were) read\b/);
    const news = changed.getByTestId('home-export-news').filter({ hasText: exportName });
    await expect(news).toHaveCount(1);
    await expect(news.locator('> span').first()).toHaveText(exportName);
    // Its words are plain; the row opens the export by its link at the right.
    await expect(news.getByRole('link')).toHaveCount(1);
    await expect(news.getByRole('link', { name: 'Open the export' })).toHaveAttribute('href', `/imports/library/${batch.id}`);
    await expect(news.locator('> span').nth(1)).toHaveText(new RegExp(`^2 conversations to go through · read ${DAY_WORDS}$`));
    await expect(news.locator('[data-code="ready"]')).toHaveText(importBatchStatusTerms.ready.label);

    // It is also where the person stopped: nothing in it is chosen yet.
    await expect(page.getByTestId('start-continue').getByRole('link', { name: new RegExp(escapeRegExp(exportName)) }))
      .toHaveAttribute('href', `/imports/library/${batch.id}?decision=undecided`);
    await checkBothThemes(page, 'since the last visit, on a computer');
  });
});

/** Every character a regular expression gives a meaning to, escaped, so a name is matched as written. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
