// The owner's page budgets (2026-12-21; docs/quality/page-budgets.md): one server render of each page of
// test/screens.ts makes at most 6 API calls, in at most 2 rounds, and reads at most 150 KB of JSON. Runs only in the
// budget run (POII_E2E_BUDGET=1 pnpm --filter @poii/web smoke; playwright.config.ts), where every call the web
// server makes passes through test/budget-proxy.mjs, which counts them (rounds: test/budget-rounds.ts). A page that
// redirects is measured up to its redirect; where it leads is a page of its own. A page fails too when it answers
// other than it should, or when the API answers one of its calls with 500 or above. Not checked yet: that the number
// of calls stays the same with ten times as many rows (docs/quality/page-budgets.md). The table goes to the job summary.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { RAW_PAGE_BYTES, STRUCTURE_MAX_BYTES } from '../src/lib/raw-views';
import { brokenAnswer, rounds, type BudgetCall } from './budget-rounds';
import { SCREEN_PAGES_AI_OFF, screenSeed, type ScreenSeed } from './screens';

const CALLS = 6;
const ROUNDS = 2;
const JSON_KB = 150;
const proxy = `http://127.0.0.1:${Number(process.env.BUDGET_PROXY_PORT ?? 3002)}`;

/** The answer a page's own address gives: the page, or where it sends the browser on (measured up to the redirect). */
const PAGE_STATUS = (name: string) => (name === 'Page not found' ? [404] : [200, 301, 302, 303, 307, 308]);

test('every page renders within its API budget: calls, rounds and JSON', async ({ baseURL }) => {
  test.setTimeout(600_000);
  const seed: ScreenSeed = await screenSeed();
  const rows: string[] = [];
  const over: string[] = [];
  for (const screen of SCREEN_PAGES_AI_OFF) {
    const path = typeof screen.path === 'function' ? screen.path(seed) : screen.path;
    await fetch(`${proxy}/__budget/mark`);
    const page = await fetch(`${baseURL}${path}`, { redirect: 'manual' });
    await page.arrayBuffer();
    const calls = (await (await fetch(`${proxy}/__budget/calls`)).json()) as BudgetCall[];
    const most = Math.max(0, ...rounds(calls));
    const kb = calls.reduce((n, c) => n + c.bytes, 0) / 1024;
    const broken = calls.filter(brokenAnswer);
    const fails = [
      !PAGE_STATUS(screen.name).includes(page.status) && `the page answered ${page.status}`,
      broken.length > 0 && `API answered ${broken.map(c => `${c.status} to ${c.method} ${c.path}`).join(', ')}`,
      calls.length > CALLS && `${calls.length} calls`, most > ROUNDS && `${most} rounds`, kb > JSON_KB && `${kb.toFixed(0)} KB`,
    ].filter(Boolean);
    rows.push(`| ${screen.name} | \`${path.replace(/[0-9a-f-]{36}/g, ':id')}\` | ${calls.length} | ${most} | ${kb.toFixed(0)} | ${fails.length ? `over: ${fails.join(', ')}` : 'within'} |`);
    const t0 = Math.min(...calls.map(c => c.start));
    if (fails.length) over.push(`${screen.name} (${path}): ${fails.join(', ')}; ${calls.map(c => `${c.method} ${c.path} ${c.bytes} B ${(c.start - t0).toFixed(0)}-${(c.end - t0).toFixed(0)} ms`).join('; ')}`);
  }
  const table = [
    `### Page budgets: at most ${CALLS} API calls in ${ROUNDS} rounds and ${JSON_KB} KB of JSON a page`, '',
    '| Page | Address | Calls | Rounds | KB | |', '| --- | --- | --- | --- | --- | --- |', ...rows, '',
  ].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
  expect(over, 'pages over the budget').toEqual([]);
});

// ADR-0023 §8: Raw, Structure and Side by side also read the held raw export: a page of its bytes, or one part of it read
// as JSON. Every byte counts, on a raw export near the largest Structure draws, so a view that read the whole of it
// would be far over.
test('the views of a large raw export render within the calls, the rounds and the KB', async ({ baseURL }) => {
  test.setTimeout(120_000);
  const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
  const [fixture] = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  const id = randomUUID();
  // A field the importer does not read, so the raw export is large and the readable copy is not.
  const zz = Array.from({ length: 15_000 }, (_, i) => ({ id: i, text: `${i} ${'a line of the export '.repeat(10)}` }));
  const conversation = { ...fixture, id, conversation_id: id, title: `Budget ${id}`, zz };
  const imported = await fetch(`${api}/v1/imports/conversations`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileText: JSON.stringify([conversation]), fileName: 'conversations.json', conversationIds: [id] }),
  });
  const [result] = ((await imported.json()) as { results: Array<{ sourceId: string; rawExport: string }> }).results;
  expect(result!.rawExport).toBe('held');
  const size = Buffer.byteLength(JSON.stringify(conversation));
  expect(size).toBeGreaterThan(3 * 1024 * 1024);
  expect(size).toBeLessThan(STRUCTURE_MAX_BYTES);
  const late = Math.floor(size / RAW_PAGE_BYTES);
  for (const [address, read] of [
    ['view=read', null], ['view=structure', '/original/structure'], ['view=structure&at=%2Fzz&from=14960', '/original/structure'],
    ['view=raw', '/original'], [`view=raw&rawpage=${late}`, '/original'], [`view=side_by_side&rawpage=${late}`, '/original'],
  ] as const) {
    await fetch(`${proxy}/__budget/mark`);
    const page = await fetch(`${baseURL}/sources/${result!.sourceId}/read?${address}`);
    expect(page.status, address).toBe(200);
    expect(await page.text(), `${address}: the raw export is shown`).toContain(read === null ? 'reading-text' : read === '/original' ? 'raw-text' : 'structure-tree');
    const calls = (await (await fetch(`${proxy}/__budget/calls`)).json()) as BudgetCall[];
    const kb = calls.reduce((n, c) => n + c.bytes, 0) / 1024;
    const raws = calls.filter(c => c.path.includes('/original'));
    console.log(`${address}: ${calls.length} calls, ${Math.max(...rounds(calls))} rounds, ${kb.toFixed(0)} KB, of it the raw export ${(raws.reduce((n, c) => n + c.bytes, 0) / 1024).toFixed(1)} KB`);
    expect(raws.map(c => c.path.slice(c.path.indexOf('/original'))), `${address}: reads of the raw export`).toEqual(read === null ? [] : [read]);
    expect(calls.length, `${address}: calls`).toBeLessThanOrEqual(CALLS);
    expect(Math.max(...rounds(calls)), `${address}: rounds`).toBeLessThanOrEqual(ROUNDS);
    expect(kb, `${address}: KB`).toBeLessThanOrEqual(JSON_KB);
  }
});
