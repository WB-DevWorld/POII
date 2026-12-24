import type { APIRequestContext } from '@playwright/test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from './security-guard';

// The sketch details that needed the API (2 Dec 2026), against the real built API and web app: Home's "Since your last
// since your last visit", the current picture's areas and "as it was on", and a decision's "Do your AI tools know?".
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** A confirmed decision quoting a new source of its own; `confirm` is the confirmation's body (say, what it replaces). */
async function decision(request: APIRequestContext, title: string, extra: Record<string, unknown> = {}, confirm: Record<string, unknown> = {}) {
  const needle = `${title} ${runId}`;
  const content = `Plan\n\n${needle}.`;
  const source = await post(request, '/v1/sources', { title: `Plan for ${needle}`, kind: 'paste', content });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }], ...extra,
  });
  await post(request, `/v1/records/${record.id}/confirm`, confirm, 200);
  return { record: record as { id: string; title: string }, sourceId: source.id as string };
}

/** Text as a regular expression that matches it literally. */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type PgClient ={ connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

/** Runs SQL against the API's database under test, to move times back that no API lets anyone move. */
async function withDb(why: string, run: (client: PgClient) => Promise<void>): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, `needs DATABASE_URL (as the API under test does) ${why}`);
  // pg is the API's dependency, not the web app's: load it from there instead of adding a dependency for one test.
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: databaseUrl! });
  await client.connect();
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

/** Ends the current visit as if it had ended `ago` ms ago, so the next page starts a new one (the API's 30-minute gap). */
async function endVisitAgo(ago: number): Promise<string> {
  const at = new Date(Date.now() - ago).toISOString();
  await withDb('to move the last visit back', client =>
    client.query(`UPDATE person_setting SET value = jsonb_set(value, '{lastSeenAt}', to_jsonb($1::text)) WHERE key = 'visit'`, [at]).then(() => undefined));
  return at;
}

/** Moves a record's history and confirmation `days` back, as if it had been made and confirmed then. */
async function backdate(recordId: string, days: number): Promise<void> {
  await withDb('to move a confirmation back', async client => {
    await client.query(`UPDATE record_version SET changed_at = changed_at - make_interval(days => $2) WHERE record_id = $1`, [recordId, days]);
    await client.query(`UPDATE approval SET approved_at = approved_at - make_interval(days => $2) WHERE record_id = $1`, [recordId, days]);
  });
}

test('Home: since your last visit, what changed, what came in and what to check', async ({ page, request }) => {
  await page.goto('/home'); // a visit is under way
  const stale = await decision(request, 'Rotate the backup key every quarter', {
    lifecycleStatus: 'observed', observedAtStatus: 'known', observedAt: new Date(Date.now() - 60 * DAY).toISOString(),
  });
  const fresh = await decision(request, 'Deploy routine changes on merge');
  const old = await decision(request, 'Keep the backups on the server');
  const replacing = await decision(request, 'Send the backups to object storage', {}, { antecedentRecordId: old.record.id, note: 'Off the server.' });
  await endVisitAgo(2 * 60 * 60 * 1000);

  await page.goto('/home');
  const changed = page.getByTestId('start-changed');
  await expect(changed).toHaveAttribute('data-since', 'visit');
  await expect(changed.getByRole('heading', { level: 2 })).toHaveText('Since your last visit');
  // When, on the right of the heading, written out as the New look has it ("Monday 30 November").
  await expect(changed.getByTestId('start-since')).toHaveText(/^(Today, \d\d:\d\d UTC|[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+)$/);
  await expect(changed).toContainText(fresh.record.title);
  // The sketch's sentence for a replacement, in plain words (the New look's rows), and the picture at the right.
  const sentence = changed.getByTestId('replaced-by').filter({ hasText: replacing.record.title });
  // (`has` is looked for inside each row, so it starts from the page, not from the list the row is in.)
  const replacementRow = changed.getByTestId('home-row').filter({ has: page.getByTestId('replaced-by').filter({ hasText: replacing.record.title }) });
  await expect(replacementRow.getByRole('link')).toHaveText(['See the picture']);
  await expect(replacementRow.getByRole('link')).toHaveAttribute('href', '/picture?since=visit');
  await expect(sentence).toHaveText(`“${old.record.title}” was replaced by “${replacing.record.title}”`);
  await expect(sentence.getByRole('link')).toHaveCount(0);
  // Any other change opens its record from the right.
  await expect(changed.getByTestId('home-row').filter({ hasText: fresh.record.title }).getByRole('link', { name: 'Open the record' }).first())
    .toHaveAttribute('href', `/records/${fresh.record.id}`);
  // What came in, by kind, and where to open it: the one project it is all filed in, or every file and folder.
  await expect(changed.getByTestId('start-brought-in')).toContainText(/(conversations?|files?) brought in/);
  await expect(changed.getByTestId('start-brought-in-open')).toHaveAttribute('href', /^\/(projects\/[0-9a-f-]{36}|files)$/);
  await expect(changed.getByTestId('start-check').filter({ hasText: stale.record.title })).toContainText('was last seen working on');
  await expect(changed.getByTestId('start-check').filter({ hasText: stale.record.title }).getByRole('link', { name: 'Check it' })).toHaveAttribute('href', `/records/${stale.record.id}`);
  await expect(changed.getByTestId('start-check').first().locator('[data-code="check"]')).toHaveText('Check');
  // The phone sketch: "64 decisions · 2 changed since your last visit".
  await expect(page.getByTestId('start-decided').locator('p').first()).toHaveText(/^\d+ decisions · \d+ changed since your last visit$/);

  // Within the same visit, the same "since": opening Home again does not move it.
  const since = await changed.getByTestId('start-since').textContent();
  await page.reload();
  await expect(page.getByTestId('start-since')).toHaveText(since!);

  // All changes since the last visit: the picture's list from the same moment, not from the start of that day.
  await page.getByTestId('start-changed').getByRole('link', { name: 'All changes since your last visit' }).click();
  await expect(page).toHaveURL(/\/picture\?since=visit$/);
  const list = page.getByTestId('picture-changed');
  await expect(list.getByRole('heading', { level: 2 })).toHaveText('What changed since your last visit');
  await expect(list.getByTestId('picture-since-visit')).toContainText('when your last visit ended');
  await expect(list).toContainText(fresh.record.title);
  await expect(list.getByTestId('replaced-by').filter({ hasText: replacing.record.title })).toContainText(`“${old.record.title}” was replaced by`);
});

test('the current picture: one area grouped by folder, all areas by project, and as it was on a day', async ({ page, request }) => {
  const project = await post(request, '/v1/projects', { name: `Depot ${runId}` });
  const folder = await post(request, '/v1/folders', { projectId: project.id, name: 'Hosting' });
  const filed = await decision(request, 'Host the depot app on one box');
  await post(request, '/v1/filing', { sourceIds: [filed.sourceId], folderId: folder.id, home: true }, 200);
  const elsewhere = await decision(request, 'Keep the old app read-only');

  // One area: only what is filed there, under its folder.
  await page.goto('/picture');
  await page.getByTestId('picture-view').getByLabel('Area').selectOption({ label: `Depot ${runId}` });
  await page.getByTestId('picture-view').getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(new RegExp(`area=${project.id}`));
  await expect(page.getByTestId('picture-when')).toContainText(`Area: Depot ${runId}`);
  await expect(page.getByTestId('picture-when')).toContainText('As of today');
  const decided = page.getByTestId('picture-decided');
  await expect(decided.getByTestId('picture-group').filter({ hasText: 'Hosting' })).toContainText(filed.record.title);
  await expect(decided).not.toContainText(elsewhere.record.title);

  // All areas: grouped by project, what is filed nowhere last.
  await page.goto('/picture');
  await expect(decided.getByTestId('picture-group').filter({ has: page.getByRole('heading', { name: new RegExp(`^Depot ${runId}`) }) }))
    .toContainText(filed.record.title);
  await expect(decided.getByTestId('picture-group').last()).toContainText('Not in a project yet');
  await expect(decided.getByTestId('picture-group').last()).toContainText(elsewhere.record.title);

  // As it was on yesterday: before these were confirmed. Then back to today.
  const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
  const view = page.getByTestId('picture-view');
  await view.getByLabel('As it was on').check();
  await view.getByLabel('The day').fill(yesterday);
  await view.getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(new RegExp(`when=past&on=${yesterday}`));
  await expect(page.getByTestId('picture-when')).toContainText('As it was on');
  await expect(decided.getByRole('heading', { level: 2 })).toHaveText(/^Decided on \w{3} \d{1,2} \w{3}/);
  await expect(decided).not.toContainText(filed.record.title);
  await expect(page.getByTestId('picture-changed').getByRole('heading', { level: 2 })).toHaveText(/^Changed since /);
  await expect(page.getByTestId('picture-changed')).toContainText(filed.record.title);
  await page.getByTestId('picture-when').getByRole('link', { name: 'Back to today' }).click();
  // The heading carries its count, as every card of the picture does.
  await expect(decided.getByRole('heading', { level: 2 })).toHaveText(/^Decided now,?\s*\d+$/);
  await expect(decided).toContainText(filed.record.title);
  // A screen reader hears the count apart from the words: "Decided now, 3" (Chromium names it "Decided now , 3"), never "Decided now3" (quality audit EA-013).
  await expect(decided.getByRole('heading', { level: 2 })).toHaveAccessibleName(/^Decided now ?, \d+$/);
});

test('the picture names what a decision replaced, and as it was on a day, what has replaced it since', async ({ page, request }) => {
  const old = await decision(request, 'Run the depot app on one box');
  await backdate(old.record.id, 2); // confirmed two days ago
  const replacing = await decision(request, 'Run the depot app on two boxes', {}, { antecedentRecordId: old.record.id, note: 'One box was not enough.' });

  // Today: the replacing decision says what it replaced; the old one is not current.
  await page.goto('/picture');
  const decided = page.getByTestId('picture-decided');
  const item = decided.getByRole('listitem').filter({ has: page.getByRole('link', { name: replacing.record.title, exact: true }) });
  await expect(item.getByTestId('picture-replaced')).toHaveText(new RegExp(`^Replaced “${escape(old.record.title)}” \\(\\d{1,2} \\w{3} \\d{4}\\)\\.$`));
  await expect(item.getByTestId('picture-replaced').getByRole('link')).toHaveAttribute('href', `/records/${old.record.id}`);
  // The old one only appears in that note, not as a decision of its own.
  await expect(decided.getByRole('link', { name: old.record.title, exact: true })).toHaveCount(1);

  // Yesterday: the old one was decided then, and the picture says what has replaced it since.
  const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
  await page.goto(`/picture?when=past&on=${yesterday}`);
  const then = decided.getByRole('listitem').filter({ has: page.getByRole('link', { name: old.record.title, exact: true }) });
  await expect(then.getByTestId('picture-replaced-since')).toHaveText(new RegExp(`^Since replaced by “${escape(replacing.record.title)}” \\(\\d{1,2} \\w{3} \\d{4}\\)\\.$`));
  await expect(then.getByTestId('picture-replaced-since').getByRole('link')).toHaveAttribute('href', `/records/${replacing.record.id}`);
  // The new one was not decided yet then: it only appears in that note.
  await expect(decided.getByRole('link', { name: replacing.record.title, exact: true })).toHaveCount(1);
  // What changed since that day: the replacement, as one sentence.
  await expect(page.getByTestId('picture-changed').getByTestId('replaced-by').filter({ hasText: replacing.record.title }))
    .toHaveText(`“${old.record.title}” was replaced by “${replacing.record.title}”`);
});

test('a very long project name never makes the picture scroll sideways on a 320 px phone', async ({ page, request }) => {
  const name = `The Northern Harbour Depot Rebuild and Everything That Comes With It, Phase Two ${runId}`;
  const project = await post(request, '/v1/projects', { name });
  await page.setViewportSize({ width: 320, height: 568 });
  for (const path of ['/picture', `/picture?area=${project.id}`]) {
    await page.goto(path);
    await expect(page.getByTestId('picture-view')).toBeVisible();
    const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(scroll, `${path}: content ${scroll} px in a ${client} px window`).toBeLessThanOrEqual(client);
  }
});

test('a decision: do your AI tools know? Up to date after an export, out of date after a change, one step to a new pack', async ({ page, request }) => {
  const { record } = await decision(request, 'Cap AI spending at USD 30 a month', { lifecycleStatus: 'decided' });
  await post(request, '/v1/exports/agent-instructions', {});
  await post(request, '/v1/exports/context-pack', { destination: 'ai', recordIds: [record.id], title: `For ChatGPT ${runId}` });

  await page.goto(`/records/${record.id}`);
  const box = page.getByTestId('known-by');
  await expect(box.getByRole('heading', { level: 2 })).toHaveText('Do your AI tools know?');
  await expect(box.getByTestId('known-by-agent-files')).toContainText('AGENTS.md, CLAUDE.md');
  await expect(box.getByTestId('known-by-agent-files').getByTestId('known-by-state')).toHaveText('Up to date');
  const pack = box.getByTestId('known-by-pack').filter({ hasText: `For ChatGPT ${runId}` });
  await expect(pack.getByTestId('known-by-state')).toHaveText('Up to date');
  await expect(pack.getByTestId('known-by-state')).toHaveAttribute('data-code', 'up_to_date');

  // The decision changes: what the tools were given is now behind it.
  await post(request, `/v1/records/${record.id}/status`, { lifecycleStatus: 'implemented' }, 200);
  await page.reload();
  await expect(box.getByTestId('known-by-agent-files').getByTestId('known-by-state')).toHaveText('Out of date');
  await expect(pack.getByTestId('known-by-state')).toHaveText('Out of date');

  await box.getByRole('link', { name: 'Make an updated pack' }).click();
  await expect(page).toHaveURL(/\/export\?for=ai#new-pack$/);
  await expect(page.getByTestId('export-form').getByRole('radio', { name: /^An AI/ })).toBeChecked();
  await page.goBack();
  await expect(page.getByTestId('known-by').getByRole('link', { name: 'Make new files for coding agents' })).toHaveAttribute('href', '/export/agent-instructions');
});

test('a suggestion has no "Do your AI tools know?": only confirmed records go to AI tools', async ({ page, request }) => {
  const needle = `Maybe move to two boxes ${runId}`;
  const content = `Ideas\n\n${needle}.`;
  const source = await post(request, '/v1/sources', { title: `Ideas ${runId}`, kind: 'paste', content });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }],
  });
  await page.goto(`/records/${record.id}`);
  await expect(page.getByTestId('record-title')).toHaveText(needle);
  await expect(page.getByTestId('known-by')).toHaveCount(0);
});
