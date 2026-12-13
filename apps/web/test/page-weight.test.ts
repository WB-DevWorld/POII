// Unit tests of the page-weight check (ADR-0015 Targets, scripts/page-weight.ts): reading Next's per-route list of
// first-load files, the arithmetic per route, the verdict against a budget and the known overruns, and the table.
// No build is needed: the list is a fixture in the shape Next.js 16.4 writes. scripts/check-page-weight.ts runs the
// same functions on a real build in CI; test/page-weight.spec.ts checks the list against a browser.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  FONT_BUDGET_BYTES, FONT_PRELOAD_BUDGET_BYTES, GROWTH_ALLOWANCE, JS_BUDGET_BYTES, KB, KNOWN_OVER_BUDGET, READING_HTML_BUDGET_BYTES, chunkPath, chunkUrlPath,
  compressedSizes, fontPath, fontWeights, formatTable, isFontFile, judge, kb, parseBundleStats, parseFontManifest, routeOfPage, routeWeights,
  type KnownOverBudget, type Sizes,
} from '../scripts/page-weight';

/** As Next writes it on Windows; on Linux the same with forward slashes. */
const stats = [
  {
    route: '/sources/[id]',
    firstLoadUncompressedJsBytes: 600,
    firstLoadChunkPaths: ['.next\\static\\chunks\\shared.js', '.next\\static\\chunks\\source.js', '.next\\static\\chunks\\turbopack-x.js'],
  },
  { route: '/', firstLoadUncompressedJsBytes: 400, firstLoadChunkPaths: ['.next/static/chunks/shared.js', '.next/static/chunks/turbopack-x.js'] },
];

test('the budgets are the ones of ADR-0015, in KB of 1,000 bytes', () => {
  assert.equal(KB, 1000);
  assert.equal(JS_BUDGET_BYTES, 170_000);
  assert.equal(READING_HTML_BUDGET_BYTES, 100_000);
  assert.equal(kb(148_912), '148.9');
  assert.equal(kb(170_000), '170.0');
});

test("Next's list is read with forward slashes, each file once", () => {
  const routes = parseBundleStats([...stats, { ...stats[1], route: '/twice', firstLoadChunkPaths: ['.next/static/chunks/a.js', '.next\\static\\chunks\\a.js'] }]);
  assert.deepEqual(routes[0], {
    route: '/sources/[id]',
    uncompressedBytes: 600,
    chunks: ['.next/static/chunks/shared.js', '.next/static/chunks/source.js', '.next/static/chunks/turbopack-x.js'],
  });
  assert.deepEqual(routes[2]!.chunks, ['.next/static/chunks/a.js']);
});

test('anything unexpected in the list stops the check instead of measuring less', () => {
  const bad: Array<[unknown, RegExp]> = [
    [{}, /non-empty list/],
    [[], /non-empty list/],
    [[{ firstLoadUncompressedJsBytes: 1, firstLoadChunkPaths: ['.next/static/a.js'] }], /has no route/],
    [[{ route: '/', firstLoadChunkPaths: ['.next/static/a.js'] }], /no firstLoadUncompressedJsBytes/],
    [[{ route: '/', firstLoadUncompressedJsBytes: 1, firstLoadChunkPaths: [] }], /no firstLoadChunkPaths/],
    [[{ route: '/', firstLoadUncompressedJsBytes: 1, chunks: ['.next/static/a.js'] }], /no firstLoadChunkPaths/],
    [[{ route: '/', firstLoadUncompressedJsBytes: 1, firstLoadChunkPaths: ['.next/static/a.css'] }], /not a JavaScript file of the build/],
    [[{ route: '/', firstLoadUncompressedJsBytes: 1, firstLoadChunkPaths: ['.next/static/../../.env.js'] }], /not a JavaScript file of the build/],
    [[{ route: '/', firstLoadUncompressedJsBytes: 1, firstLoadChunkPaths: ['/etc/passwd.js'] }], /not a JavaScript file of the build/],
  ];
  for (const [json, message] of bad) assert.throws(() => parseBundleStats(json), message, JSON.stringify(json));
});

test('a build file and the address a browser loads it from', () => {
  assert.equal(chunkPath('.next\\static\\chunks\\0og4383r1ul2f.js'), '.next/static/chunks/0og4383r1ul2f.js');
  assert.equal(chunkPath('./.next/static/chunks/a.js'), '.next/static/chunks/a.js');
  assert.equal(chunkUrlPath('.next/static/chunks/a.js'), '/_next/static/chunks/a.js');
});

test('the route of a page file, as Next names it', () => {
  assert.equal(routeOfPage('src/app/page.tsx'), '/');
  assert.equal(routeOfPage('src/app/sources/[id]/read/page.tsx'), '/sources/[id]/read');
  assert.equal(routeOfPage('C:\\dev\\poii\\apps\\web\\src\\app\\imports\\library\\[batchId]\\page.tsx'), '/imports/library/[batchId]');
  assert.equal(routeOfPage('src/app/(signed-in)/files/page.tsx'), '/files');
  assert.equal(routeOfPage('src/app/@modal/labels/page.tsx'), '/labels');
  assert.equal(routeOfPage('src/app/sources/[id]/read/reading.module.css'), null);
  assert.equal(routeOfPage('src/app/api/uploads/route.ts'), null);
  assert.equal(routeOfPage('src/app/layout.tsx'), null);
});

test('every page file of the app has a route (the check fails when the build leaves one out)', () => {
  const appDir = join(__dirname, '..', 'src', 'app');
  assert.ok(existsSync(appDir));
  const pages = readdirSync(appDir, { recursive: true, encoding: 'utf8' }).map(f => routeOfPage(join('src', 'app', f))).filter(r => r !== null);
  assert.ok(pages.length >= 30, `found ${pages.length} pages`);
  assert.ok(pages.includes('/sources/[id]/read'));
  assert.ok(pages.includes('/'));
});

test('a route weighs the sum of its files, each counted once; a shared file counts for every route', () => {
  const sizes: Record<string, Sizes> = {
    '.next/static/chunks/shared.js': { raw: 300, gzip: 100, brotli: 90 },
    '.next/static/chunks/source.js': { raw: 200, gzip: 70, brotli: 60 },
    '.next/static/chunks/turbopack-x.js': { raw: 100, gzip: 40, brotli: 35 },
  };
  const read: string[] = [];
  const weights = routeWeights(
    [...parseBundleStats(stats), { route: '/again', uncompressedBytes: 400, chunks: ['.next/static/chunks/shared.js', '.next/static/chunks/shared.js', '.next/static/chunks/turbopack-x.js'] }],
    c => {
      read.push(c);
      return sizes[c]!;
    },
  );
  assert.deepEqual(
    weights.map(w => [w.route, w.raw, w.gzip, w.brotli, w.chunks.length]),
    [
      ['/sources/[id]', 600, 210, 185, 3],
      ['/', 400, 140, 125, 2],
      ['/again', 400, 140, 125, 2],
    ],
  );
  assert.equal(read.filter(c => c === '.next/static/chunks/shared.js').length, 3, 'once per route, never twice within one');
});

test('compressed sizes: gzip at the default level as sent, brotli smaller, the raw size as stored', () => {
  const words = 'the reading view keeps every passage exactly as written; ';
  const bytes = Buffer.from(words.repeat(400));
  const s = compressedSizes(bytes);
  assert.equal(s.raw, bytes.length);
  assert.equal(s.gzip, gzipSync(bytes).length);
  assert.deepEqual(gunzipSync(gzipSync(bytes)), bytes);
  assert.ok(s.gzip < s.raw / 10, 'repetitive text compresses well');
  assert.ok(s.brotli <= s.gzip, 'brotli is never the larger here');
});

test('the verdict: within budget, over it, a known overrun that has not grown, one that grew, and one that has gone', () => {
  const known: KnownOverBudget[] = [{ id: 'html long', recordedBytes: 200_000, recordedOn: '2026-12-03', why: 'a reason' }];
  assert.deepEqual(judge('js /', 170_000, JS_BUDGET_BYTES, known), { ok: true, status: 'within', message: 'js /: 170.0 KB against a budget of 170.0 KB' });
  const over = judge('js /', 170_001, JS_BUDGET_BYTES, known);
  assert.equal(over.ok, false);
  assert.equal(over.status, 'over');
  assert.match(over.message, /^js \/: 170\.0 KB against a budget of 170\.0 KB, over budget$/);

  const steady = judge('html long', 205_000, READING_HTML_BUDGET_BYTES, known, 0.05);
  assert.equal(steady.ok, true);
  assert.equal(steady.status, 'known-over');
  assert.match(steady.message, /OVER BUDGET, known since 2026-12-03 \(200\.0 KB\): a reason$/);
  assert.equal(judge('html long', 210_000, READING_HTML_BUDGET_BYTES, known, 0.05).status, 'known-over', 'up to the allowance');
  // Shrinking passes (only growth fails) and says how to tighten the entry.
  const shrunk = judge('html long', 150_000, READING_HTML_BUDGET_BYTES, known, 0.05);
  assert.equal(shrunk.ok, true);
  assert.match(shrunk.message, /a reason\. Smaller than recorded now: set recordedBytes to 150000 to keep the guard tight$/);
  const grew = judge('html long', 210_001, READING_HTML_BUDGET_BYTES, known, 0.05);
  assert.equal(grew.ok, false);
  assert.equal(grew.status, 'grew');
  assert.match(grew.message, /grew from 200\.0 KB \(recorded 2026-12-03\) past 210\.0 KB/);

  const gone = judge('html long', 99_000, READING_HTML_BUDGET_BYTES, known);
  assert.equal(gone.ok, false, 'an entry that is no longer needed has to be removed');
  assert.equal(gone.status, 'stale');
  assert.match(gone.message, /remove its entry from KNOWN_OVER_BUDGET/);
});

test('every known overrun says what it is, when it was measured and why, and is over its budget', () => {
  assert.ok(GROWTH_ALLOWANCE > 0 && GROWTH_ALLOWANCE <= 0.1);
  for (const k of KNOWN_OVER_BUDGET) {
    assert.match(k.id, /^(js \/|html )/, k.id);
    assert.match(k.recordedOn, /^\d{4}-\d{2}-\d{2}$/, k.id);
    assert.ok(k.why.length > 40, `${k.id}: say why`);
    const budget = k.id.startsWith('js ') ? JS_BUDGET_BYTES : READING_HTML_BUDGET_BYTES;
    assert.ok(k.recordedBytes > budget, `${k.id}: an entry is only for something over its budget`);
  }
  assert.equal(new Set(KNOWN_OVER_BUDGET.map(k => k.id)).size, KNOWN_OVER_BUDGET.length);
});

test('the table: one row per route, numbers right-aligned', () => {
  const table = formatTable(
    ['Route', 'JS gzip KB', 'Budget KB'],
    [
      ['/sources/[id]', '148.9', '170.0'],
      ['/', '43.0', '170.0'],
    ],
  );
  assert.equal(
    table,
    ['Route          JS gzip KB  Budget KB', '-------------  ----------  ---------', '/sources/[id]       148.9      170.0', '/                    43.0      170.0'].join('\n'),
  );
});

// ----- fonts (ADR-0023 §3 and §11) -----------------------------------------------------------------------------------

/** As Next.js 16.4 writes next-font-manifest.json: per page, the font files it preloads. */
const fontManifest = {
  app: {
    '[project]/apps/web/src/app/files/page': ['static/media/geist.p.abc.woff2', 'static/media/serif.p.def.woff2'],
    '[project]/apps/web/src/app/tokens/page': ['static/media/geist.p.abc.woff2', 'static\\media\\geist.p.abc.woff2'],
  },
  appUsingSizeAdjust: false,
  pages: {},
  pagesUsingSizeAdjust: false,
};

test('the font budgets sit just above what was measured on 2026-12-06', () => {
  const measured = { total: 43_272, preloaded: 34_260 };
  assert.equal(FONT_BUDGET_BYTES, 45_000);
  assert.equal(FONT_PRELOAD_BUDGET_BYTES, 36_000);
  assert.ok(FONT_PRELOAD_BUDGET_BYTES < FONT_BUDGET_BYTES);
  // Just above: room for a few characters more, not for another weight (about 12 KB) or another family.
  assert.ok(FONT_BUDGET_BYTES - measured.total < 5_000 && FONT_PRELOAD_BUDGET_BYTES - measured.preloaded < 5_000);
});

/** A text as a regular expression that matches it and nothing else: every character with a meaning there is escaped. */
const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

test('the font files in the repository: woff2 only, each one used, licensed beside them, within the budget', () => {
  const dir = join(__dirname, '..', 'src', 'app', 'fonts');
  const declared = readFileSync(join(__dirname, '..', 'src', 'app', 'fonts.ts'), 'utf8');
  const names = readdirSync(dir);
  const fonts = names.filter(isFontFile);
  assert.deepEqual(fonts.sort(), ['geist-latin-wght-400-600.woff2', 'geist-mono-latin-400.woff2', 'instrument-serif-latin-400.woff2']);
  let total = 0;
  let preloaded = 0;
  for (const name of fonts) {
    const bytes = readFileSync(join(dir, name));
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${name} is a woff2 file`);
    // Used: fonts.ts loads it, with font-display: swap, and says whether it is preloaded.
    const call = new RegExp(`localFont\\(\\{\\s*src: './fonts/${escapeRegExp(name)}',[^}]*?display: 'swap',\\s*preload: (true|false),`).exec(declared);
    assert.ok(call, `fonts.ts loads ${name} with display: 'swap' and says whether it is preloaded`);
    total += bytes.length;
    if (call[1] === 'true') preloaded += bytes.length;
  }
  assert.equal(judge('fonts, all files', total, FONT_BUDGET_BYTES).ok, true, `${total} bytes of fonts`);
  assert.equal(judge('fonts, preloaded by a page', preloaded, FONT_PRELOAD_BUDGET_BYTES).ok, true, `${preloaded} bytes preloaded`);
  assert.ok(preloaded > 0 && preloaded < total, 'Geist and Instrument Serif are preloaded, Geist Mono is not');
  // The SIL Open Font License asks that its text travels with the fonts.
  for (const licence of ['OFL-Geist.txt', 'OFL-Instrument-Serif.txt']) {
    assert.ok(names.includes(licence), licence);
    assert.match(readFileSync(join(dir, licence), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
  // Nothing else is kept there: no other weight, no source file.
  assert.deepEqual(names.filter(n => !isFontFile(n)).sort(), ['OFL-Geist.txt', 'OFL-Instrument-Serif.txt']);
});

test("Next's list of preloaded fonts is read as paths in the web app, each file once", () => {
  assert.deepEqual(parseFontManifest(fontManifest), [
    { entry: '[project]/apps/web/src/app/files/page', fonts: ['.next/static/media/geist.p.abc.woff2', '.next/static/media/serif.p.def.woff2'] },
    { entry: '[project]/apps/web/src/app/tokens/page', fonts: ['.next/static/media/geist.p.abc.woff2'] },
  ]);
  assert.deepEqual(parseFontManifest({ app: {}, pages: {} }), []);
  assert.equal(fontPath('static/media/a.woff2'), '.next/static/media/a.woff2');
  assert.equal(fontPath('.next/static/media/a.woff2'), '.next/static/media/a.woff2');
  assert.equal(isFontFile('a.woff2') && isFontFile('a.woff') && isFontFile('A.TTF') && isFontFile('a.otf'), true);
  assert.equal(isFontFile('a.css') || isFontFile('woff2') || isFontFile('a.woff2.txt'), false);
});

test('anything unexpected in the list of preloaded fonts stops the check instead of measuring less', () => {
  const bad: Array<[unknown, RegExp]> = [
    [null, /expected the keys "app" and "pages"/],
    [[], /expected the keys "app" and "pages"/],
    [{ app: {} }, /expected the keys "app" and "pages"/],
    [{ app: { page: 'static/media/a.woff2' }, pages: {} }, /page has no list of files/],
    [{ app: { page: [1] }, pages: {} }, /page has no list of files/],
    [{ app: { page: ['static/chunks/a.js'] }, pages: {} }, /not a font file of the build/],
    [{ app: { page: ['static/media/../../a.woff2'] }, pages: {} }, /not a font file of the build/],
    [{ app: { page: ['/etc/a.woff2'] }, pages: {} }, /not a font file of the build/],
  ];
  for (const [json, message] of bad) assert.throws(() => parseFontManifest(json), message, JSON.stringify(json));
});

test('the fonts weigh the sum of the files; the preloaded part is the most any one page preloads', () => {
  const files = [
    { path: '.next/static/media/mono.ghi.woff2', bytes: 9_000 },
    { path: '.next/static/media/geist.p.abc.woff2', bytes: 20_000 },
    { path: '.next/static/media/serif.p.def.woff2', bytes: 14_000 },
  ];
  const weights = fontWeights(files, parseFontManifest(fontManifest));
  assert.deepEqual(weights, {
    files: [
      { path: '.next/static/media/geist.p.abc.woff2', bytes: 20_000, preloadedBy: 2 },
      { path: '.next/static/media/serif.p.def.woff2', bytes: 14_000, preloadedBy: 1 },
      { path: '.next/static/media/mono.ghi.woff2', bytes: 9_000, preloadedBy: 0 },
    ],
    total: 43_000,
    preload: 34_000,
    preloadEntry: '[project]/apps/web/src/app/files/page',
  });
  assert.equal(judge('fonts, all files', weights.total, FONT_BUDGET_BYTES).status, 'within');
  // Another weight of about 12 KB, preloaded or not, is over.
  assert.equal(judge('fonts, all files', weights.total + 12_000, FONT_BUDGET_BYTES).status, 'over');
  assert.equal(judge('fonts, preloaded by a page', weights.preload + 9_000, FONT_PRELOAD_BUDGET_BYTES).status, 'over');
  assert.deepEqual(fontWeights([], []), { files: [], total: 0, preload: 0, preloadEntry: null });
  assert.throws(() => fontWeights([], parseFontManifest(fontManifest)), /preloads \.next\/static\/media\/geist\.p\.abc\.woff2, which is not in \.next\/static\/media/);
});
