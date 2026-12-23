// The owner's page budgets (2026-12-21; docs/quality/page-budgets.md): one server render of each page of
// test/screens.ts makes at most 6 API calls, in at most 2 rounds, and reads at most 150 KB of JSON. Runs only in the
// budget run (POII_E2E_BUDGET=1 pnpm --filter @poii/web smoke; playwright.config.ts), where every call the web
// server makes passes through test/budget-proxy.mjs, which counts them. A round is a set of calls that start
// together: a call that starts after another has ended is in a later round. A page that redirects is measured up to
// its redirect; where it leads is a page of its own. The table goes to the job summary.
import { appendFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { SCREEN_PAGES, screenSeed, type ScreenSeed } from './screens';

const CALLS = 6;
const ROUNDS = 2;
const JSON_KB = 150;
const proxy = `http://127.0.0.1:${Number(process.env.BUDGET_PROXY_PORT ?? 3002)}`;

type Call = { method: string; path: string; status: number; bytes: number; start: number; end: number };

/**
 * A call that starts within this long after another ended was not waiting for it: the render had not reached it yet.
 * Against a fast local API a call can end before a sibling the same render starts a moment later.
 */
const SAME_ROUND_MS = 15;

/** Each call's round: one more than the latest round of the calls that ended (by SAME_ROUND_MS) before it started. */
export function rounds(calls: Call[]): number[] {
  const order = [...calls].sort((a, b) => a.start - b.start);
  const round = new Map<Call, number>();
  for (const c of order) round.set(c, 1 + Math.max(0, ...order.filter(d => d !== c && d.end + SAME_ROUND_MS <= c.start).map(d => round.get(d) ?? 0)));
  return calls.map(c => round.get(c)!);
}

test('every page renders within its API budget: calls, rounds and JSON', async ({ baseURL }) => {
  test.setTimeout(600_000);
  const seed: ScreenSeed = await screenSeed();
  const rows: string[] = [];
  const over: string[] = [];
  for (const screen of SCREEN_PAGES) {
    const path = typeof screen.path === 'function' ? screen.path(seed) : screen.path;
    await fetch(`${proxy}/__budget/mark`);
    const page = await fetch(`${baseURL}${path}`, { redirect: 'manual' });
    await page.arrayBuffer();
    const calls = (await (await fetch(`${proxy}/__budget/calls`)).json()) as Call[];
    const most = Math.max(0, ...rounds(calls));
    const kb = calls.reduce((n, c) => n + c.bytes, 0) / 1024;
    const fails = [calls.length > CALLS && `${calls.length} calls`, most > ROUNDS && `${most} rounds`, kb > JSON_KB && `${kb.toFixed(0)} KB`].filter(Boolean);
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
