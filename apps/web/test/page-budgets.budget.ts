// The owner's page budgets (2026-12-21; docs/quality/page-budgets.md): one server render of each page of
// test/screens.ts makes at most 6 API calls, in at most 2 rounds, and reads at most 150 KB of JSON. Runs only in the
// budget run (POII_E2E_BUDGET=1 pnpm --filter @poii/web smoke; playwright.config.ts), where every call the web
// server makes passes through test/budget-proxy.mjs, which counts them (rounds: test/budget-rounds.ts). A page that
// redirects is measured up to its redirect; where it leads is a page of its own. A page fails too when it answers
// other than it should, or when the API answers one of its calls with 500 or above. Not checked yet: that the number
// of calls stays the same with ten times as many rows (docs/quality/page-budgets.md). The table goes to the job summary.
import { appendFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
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
