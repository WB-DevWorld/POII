import type { APIRequestContext } from '@playwright/test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from './security-guard';

// The sketch details that needed the API (2 Dec 2026), against the real built API and web app: Start's "What changed
// since your last visit", the current picture's areas and "as it was on", and a decision's "Do your AI tools know?".
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** A confirmed decision quoting a new source of its own. */
async function decision(request: APIRequestContext, title: string, extra: Record<string, unknown> = {}) {
  const needle = `${title} ${runId}`;
  const content = `Plan\n\n${needle}.`;
  const source = await post(request, '/v1/sources', { title: `Plan for ${needle}`, kind: 'paste', content });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }], ...extra,
  });
  await post(request, `/v1/records/${record.id}/confirm`, {}, 200);
  return { record: record as { id: string; title: string }, sourceId: source.id as string };
}

type PgClient = { connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

/** Ends the current visit as if it had ended `ago` ms ago, so the next page starts a new one (the API's 30-minute gap). */
async function endVisitAgo(ago: number): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to move the last visit back');
  // pg is the API's dependency, not the web app's: load it from there instead of adding a dependency for one test.
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: databaseUrl! });
  const at = new Date(Date.now() - ago).toISOString();
  await client.connect();
  try {
    await client.query(`UPDATE person_setting SET value = jsonb_set(value, '{lastSeenAt}', to_jsonb($1::text)) WHERE key = 'visit'`, [at]);
  } finally {
    await client.end();
  }
  return at;
}

test('Start: what changed since your last visit, with what came in and what to check', async ({ page, request }) => {
  await page.goto('/start'); // a visit is under way
  const stale = await decision(request, 'Rotate the backup key every quarter', {
    lifecycleStatus: 'observed', observedAtStatus: 'known', observedAt: new Date(Date.now() - 60 * DAY).toISOString(),
  });
  const fresh = await decision(request, 'Deploy routine changes on merge');
  await endVisitAgo(2 * 60 * 60 * 1000);

  await page.goto('/start');
  const changed = page.getByTestId('start-changed');
  await expect(changed).toHaveAttribute('data-since', 'visit');
  await expect(changed.getByRole('heading', { level: 2 })).toContainText('What changed since your last visit');
  await expect(changed.getByTestId('start-since')).toHaveText(/· since (\d\d:\d\d UTC today|\w{3} \d{1,2} \w{3})/);
  await expect(changed).toContainText(fresh.record.title);
  await expect(changed.getByTestId('start-brought-in')).toContainText(/sources? brought in/);
  await expect(changed.getByTestId('start-check').filter({ hasText: stale.record.title })).toContainText('was last seen working on');
  await expect(changed.getByTestId('start-check').first().locator('[data-code="check"]')).toHaveText('Check');
  await expect(changed.getByRole('link', { name: 'All changes' })).toHaveAttribute('href', /^\/picture\?since=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByTestId('start-decided-since')).toContainText('changed since your last visit');

  // Within the same visit, the same "since": opening Start again does not move it.
  const since = await changed.getByTestId('start-since').textContent();
  await page.reload();
  await expect(page.getByTestId('start-since')).toHaveText(since!);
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
  await expect(decided.getByRole('heading', { level: 2 })).toHaveText('Decided now');
  await expect(decided).toContainText(filed.record.title);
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
