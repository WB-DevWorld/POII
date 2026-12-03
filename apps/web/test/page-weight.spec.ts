import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { APIRequestContext } from '@playwright/test';
import type { ReadingView } from '@poii/contracts';
import {
  BUNDLE_STATS_FILE, JS_BUDGET_BYTES, READING_HTML_BUDGET_BYTES, chunkUrlPath, formatTable, judge, kb, parseBundleStats,
} from '../scripts/page-weight';
import { BLOCKS_PER_PAGE, pageCount } from '../src/lib/reading';
import { expect, test } from './security-guard';

// Page weight, ADR-0015 "Targets" (scripts/page-weight.ts has the budgets and the rules), in a browser against the
// production build:
// 1. A cold load of a sample of pages fetches no JavaScript file that Next's build-time list for its route leaves
//    out. scripts/check-page-weight.ts weighs every page from that list in CI, so this is what makes it trustworthy.
// 2. The HTML of the reading view of a long source, as the browser receives it, before the rest is paged in.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const webDir = join(__dirname, '..');

async function post(request: APIRequestContext, path: string, body: unknown) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(201);
  return r.json();
}

/** Plain made-up sentences, the same every run (a fixed seed), so the measured sizes are stable. */
function prose(seed: number) {
  const words = (
    'we keep one region for now and review the costs every month the backup runs nightly at half past two the team ' +
    'agreed to move the reports into the shared folder after the meeting on friday a later option was to change the ' +
    'storage plan when the budget allows it the question stays open until the owner confirms the decision'
  ).split(' ');
  // mulberry32: 32-bit integer arithmetic only, so the sequence does not repeat within a long text.
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (length: number) => {
    let text = '';
    while (text.length < length) {
      const sentence = Array.from({ length: 8 + Math.floor(next() * 12) }, () => words[Math.floor(next() * words.length)]).join(' ');
      text += `${text ? ' ' : ''}${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`;
    }
    return text;
  };
}

/** A conversation in the importer's layout ("### Message N · role · speaker · time"), which reads as messages. */
function conversation(title: string, messages: number, length: number) {
  const say = prose(messages * length);
  const lines = [`# ${title}`, ''];
  for (let i = 0; i < messages; i++) {
    const role = i % 2 ? 'assistant' : 'user';
    lines.push(`### Message ${i + 1} · ${role} · ${role === 'user' ? 'Sam' : 'Assistant'} · time unknown`, '', `> ${say(length)}`, '');
  }
  return lines.join('\n');
}

test('a cold load of a page fetches only the JavaScript files the build lists for its route, within budget', async ({ browser, baseURL, request }) => {
  test.setTimeout(120_000);
  const listed = new Map(parseBundleStats(JSON.parse(readFileSync(join(webDir, BUNDLE_STATS_FILE), 'utf8'))).map(r => [r.route, r.chunks.map(chunkUrlPath)]));
  const content = `# Weighing ${runId}\n\nWe keep one region for now.\n\nBackups run nightly.`;
  const source = await post(request, '/v1/sources', { title: `Weighing ${runId}`, kind: 'paste', content });
  const startChar = content.indexOf('We keep');
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: `One region (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + 'We keep one region for now.'.length }],
  });
  // The heaviest route (a source), the reading view, pages with and without their own scripts, and Next's not-found.
  const sample: Array<[path: string, route: string]> = [
    ['/', '/'],
    ['/sources', '/sources'],
    [`/sources/${source.id}`, '/sources/[id]'],
    [`/sources/${source.id}/read`, '/sources/[id]/read'],
    [`/records/${record.id}`, '/records/[id]'],
    ['/backup', '/backup'],
    ['/signin', '/signin'],
    ['/offline', '/offline'],
    ['/no-such-page', '/_not-found'],
  ];

  const rows: string[][] = [];
  const problems: string[] = [];
  for (const [path, route] of sample) {
    const expected = listed.get(route);
    expect(expected, `${route} is in ${BUNDLE_STATS_FILE}`).toBeTruthy();
    // A new context has an empty cache. Service workers are blocked: on a first visit none controls the page yet,
    // and the one POII registers would otherwise fetch files of its own while this one is being measured.
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    const page = await context.newPage();
    const scripts: Array<Promise<{ path: string; gzip: number; sent: number }>> = [];
    page.on('response', response => {
      if (response.request().resourceType() !== 'script') return;
      scripts.push(
        (async () => {
          const body = await response.body();
          const sent = (await response.request().sizes()).responseBodySize;
          return { path: new URL(response.url()).pathname, gzip: gzipSync(body).length, sent };
        })(),
      );
    });
    const response = await page.goto(path, { waitUntil: 'networkidle' });
    expect(response?.status() ?? 0, `${path} answers without a server error`).toBeLessThan(500);
    const fetched = await Promise.all(scripts);
    await context.close();

    const unlisted = fetched.filter(f => !expected!.includes(f.path)).map(f => f.path);
    if (unlisted.length) problems.push(`${path} (${route}) fetched scripts the build does not list: ${unlisted.join(', ')}`);
    const gzip = fetched.reduce((sum, f) => sum + f.gzip, 0);
    const verdict = judge(`js ${route}`, gzip, JS_BUDGET_BYTES);
    if (!verdict.ok) problems.push(verdict.message);
    rows.push([route, `${fetched.length}/${expected!.length}`, kb(gzip), kb(fetched.reduce((sum, f) => sum + f.sent, 0)), kb(JS_BUDGET_BYTES)]);
  }
  console.log(`\nJavaScript of a cold load (fetched/listed files; gzip as measured, and as next start sent it):\n${formatTable(['Route', 'Files', 'gzip KB', 'Sent KB', 'Budget KB'], rows)}\n`);
  expect(problems).toEqual([]);
});

// A long conversation as POII imports them: many messages of ordinary length. The reading view pages a source by
// blocks (BLOCKS_PER_PAGE messages or paragraphs a page), so its first page holds the first 120 messages; and
// a conversation of a few very long messages, which that paging never splits.
const LONG_SOURCES = [
  { id: 'html reading view: 400 messages of about 700 characters', messages: 400, length: 700 },
  { id: 'html reading view: 60 messages of about 5,000 characters', messages: 60, length: 5000 },
];

for (const long of LONG_SOURCES) {
  test(`${long.id}: the HTML before the rest is paged in`, async ({ page, request }) => {
    const title = `Long ${runId}`;
    const content = conversation(title, long.messages, long.length);
    expect(content.length, 'well over 100 KB of text').toBeGreaterThan(250_000);
    const source = await post(request, '/v1/sources', { title, kind: 'paste', content });

    const response = await page.goto(`/sources/${source.id}/read`);
    expect(response?.status()).toBe(200);
    const html = await response!.body();
    // What the first page holds: its share of the blocks (the title, then messages), and nothing of the next page.
    const reading: ReadingView = await (await request.get(`${api}/v1/sources/${source.id}/reading`)).json();
    const blocks = reading.layout.blocks;
    const pages = pageCount(blocks);
    const shown = blocks.slice(0, BLOCKS_PER_PAGE).filter(b => b.type === 'message').length;
    await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
    await expect(page.getByTestId('message')).toHaveCount(shown);
    if (pages > 1) {
      await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toContainText(`Page 1 of ${pages}`);
      const next = blocks[BLOCKS_PER_PAGE]!;
      const [start, end] = next.ranges[0]!;
      const nextText = content.slice(start, Math.min(end, start + 80));
      expect(html.includes(Buffer.from(nextText)), 'the next page is not in the HTML').toBe(false);
    } else {
      await expect(page.getByRole('navigation', { name: 'Pages of this source' })).toHaveCount(0);
    }

    // Where the bytes go: the page as HTML, and the same page again as the data React uses to take it over in the
    // browser (Next's inline `self.__next_f.push(…)` scripts).
    const text = html.toString('utf8');
    const flight = [...text.matchAll(/<script\b[^>]*>self\.__next_f\.push\([\s\S]*?<\/script>/g)].reduce((sum, m) => sum + Buffer.byteLength(m[0]), 0);
    const verdict = judge(long.id, html.length, READING_HTML_BUDGET_BYTES);
    console.log(
      `\n${formatTable(
        ['Reading view', 'Text KB', 'Messages shown', 'HTML KB', 'of it inline data KB', 'HTML gzip KB', 'Budget KB'],
        [[long.id.replace(/^html reading view: /, ''), kb(Buffer.byteLength(content)), `${shown} of ${long.messages}`, kb(html.length), kb(flight), kb(gzipSync(html).length), kb(READING_HTML_BUDGET_BYTES)]],
      )}\n${verdict.message}\n`,
    );
    if (verdict.status === 'known-over') test.info().annotations.push({ type: 'known gap', description: verdict.message });
    expect(verdict.ok, verdict.message).toBe(true);
  });
}
