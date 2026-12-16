// The JavaScript budget of ADR-0015 "Targets" for every page of a production build: run after `next build`,
//
//   pnpm --filter @poii/web page-weight
//
// For each route it adds up the JavaScript files a first load of that page needs, as Next.js lists them at build
// time (.next/diagnostics/route-bundle-stats.json), each compressed with gzip, prints a table and fails when a page
// is over 170 KB (or a known overrun grew). test/page-weight.spec.ts checks in a browser that a cold load fetches
// no script that list leaves out. The rules and the arithmetic are in scripts/page-weight.ts.
//
// Then the fonts (ADR-0023 §11): every font file of the build and the ones a page preloads, against the font budget.
// test/fonts.spec.ts checks in a browser that a cold load fetches and preloads no more than that.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  BUNDLE_STATS_FILE, FONT_BUDGET_BYTES, FONT_MANIFEST_FILE, FONT_PRELOAD_BUDGET_BYTES, JS_BUDGET_BYTES, MEDIA_DIR, compressedSizes, fontWeights,
  formatTable, isFontFile, judge, kb, parseBundleStats, parseFontManifest, routeOfPage, routeWeights, type Sizes,
} from './page-weight';

const webDir = join(__dirname, '..');

function pageFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return pageFiles(path);
    return routeOfPage(path) === null ? [] : [relative(webDir, path).replace(/\\/g, '/')];
  });
}

function main(): number {
  const statsFile = join(webDir, BUNDLE_STATS_FILE);
  if (!existsSync(statsFile)) {
    console.error(`${BUNDLE_STATS_FILE} is missing. Run \`next build\` first: Next.js 16 writes it after a Turbopack build (the default).`);
    return 1;
  }
  const routes = parseBundleStats(JSON.parse(readFileSync(statsFile, 'utf8')));
  const problems: string[] = [];

  // Every page in src/app must be measured: a page the list leaves out would never be checked.
  const listed = new Set(routes.map(r => r.route));
  for (const file of pageFiles(join(webDir, 'src', 'app'))) {
    const route = routeOfPage(file)!;
    if (!listed.has(route)) problems.push(`${file} (${route}) is not in ${BUNDLE_STATS_FILE}`);
  }

  const cache = new Map<string, Sizes>();
  const sizeOf = (chunk: string) => {
    let s = cache.get(chunk);
    if (!s) {
      s = compressedSizes(readFileSync(join(webDir, chunk)));
      cache.set(chunk, s);
    }
    return s;
  };
  const weights = routeWeights(routes, sizeOf);

  // The same files as Next counted: its uncompressed total must equal ours.
  for (const w of weights) {
    const theirs = routes.find(r => r.route === w.route)!.uncompressedBytes;
    if (theirs !== w.raw) problems.push(`${w.route}: Next counts ${theirs} bytes uncompressed, these files add up to ${w.raw}`);
  }

  const verdicts = weights.map(w => ({ w, v: judge(`js ${w.route}`, w.gzip, JS_BUDGET_BYTES) }));
  const mark = { within: 'ok', 'known-over': 'KNOWN OVER', over: 'OVER', grew: 'GREW', stale: 'STALE' } as const;
  console.log(`JavaScript a first load needs, per page (ADR-0015 Targets: ≤ ${kb(JS_BUDGET_BYTES)} KB compressed; 1 KB = 1,000 bytes)\n`);
  console.log(
    formatTable(
      ['Route', 'Files', 'JS gzip KB', 'JS brotli KB', 'Budget KB', 'Status'],
      verdicts.map(({ w, v }) => [w.route, String(w.chunks.length), kb(w.gzip), kb(w.brotli), kb(JS_BUDGET_BYTES), mark[v.status]]),
    ),
  );

  // What the heaviest pages are made of, so an overrun can be traced to its files.
  const users = new Map<string, number>();
  for (const w of weights) for (const c of w.chunks) users.set(c, (users.get(c) ?? 0) + 1);
  const largest = [...cache.entries()].sort((a, b) => b[1].gzip - a[1].gzip).slice(0, 6);
  console.log(`\nLargest files (gzip KB, and how many of the ${weights.length} pages load each):`);
  console.log(formatTable(['File', 'gzip KB', 'Pages'], largest.map(([c, s]) => [c, kb(s.gzip), String(users.get(c) ?? 0)])));

  for (const { v } of verdicts) if (v.status === 'known-over') console.log(`\nKnown: ${v.message}`);
  for (const { v } of verdicts) if (!v.ok) problems.push(v.message);

  // The fonts: every font file among the build's media files, as stored (woff2 is sent as it is), and what a page preloads.
  const fontManifest = join(webDir, FONT_MANIFEST_FILE);
  if (!existsSync(fontManifest)) {
    problems.push(`${FONT_MANIFEST_FILE} is missing: Next.js may have changed where it lists the preloaded fonts; adapt scripts/page-weight.ts`);
  } else {
    const mediaDir = join(webDir, MEDIA_DIR);
    const fontFiles = (existsSync(mediaDir) ? readdirSync(mediaDir) : []).filter(isFontFile).map(name => ({ path: `${MEDIA_DIR}/${name}`, bytes: statSync(join(mediaDir, name)).size }));
    const preloads = parseFontManifest(JSON.parse(readFileSync(fontManifest, 'utf8')));
    const fonts = fontWeights(fontFiles, preloads);
    console.log(`\nFont files of the build (ADR-0023 §11; KB as sent: woff2 is compressed already), and how many of the ${preloads.length} pages preload each:\n`);
    console.log(formatTable(['File', 'KB', 'Preloaded by'], fonts.files.map(f => [f.path, kb(f.bytes), String(f.preloadedBy)])));
    const fontVerdicts = [
      judge('fonts, all files', fonts.total, FONT_BUDGET_BYTES),
      judge('fonts, preloaded by a page', fonts.preload, FONT_PRELOAD_BUDGET_BYTES),
    ];
    console.log(`\n${fontVerdicts.map(v => v.message).join('\n')}`);
    for (const v of fontVerdicts) if (!v.ok) problems.push(v.message);
    for (const f of fonts.files) if (!/\.woff2$/i.test(f.path)) problems.push(`${f.path} is not woff2: POII ships its fonts as woff2 only (ADR-0023 §3)`);
    if (fonts.files.length === 0) problems.push(`no font file in ${MEDIA_DIR}: POII serves its own fonts (ADR-0023 §3, src/app/fonts.ts)`);
    else if (fonts.preload === 0) problems.push('no page preloads a font: the first screen needs Geist and Instrument Serif (src/app/fonts.ts)');
  }
  if (problems.length) {
    console.error(`\nPage weight check failed:\n${problems.map(p => `- ${p}`).join('\n')}`);
    return 1;
  }
  const knownOver = verdicts.filter(({ v }) => v.status === 'known-over').length;
  console.log(
    knownOver
      ? `\n${weights.length - knownOver} of ${weights.length} pages are within ${kb(JS_BUDGET_BYTES)} KB of JavaScript (gzip); ${knownOver} are over it, known and not grown (above).`
      : `\nAll ${weights.length} pages are within ${kb(JS_BUDGET_BYTES)} KB of JavaScript (gzip).`,
  );
  console.log(`The fonts are within ${kb(FONT_BUDGET_BYTES)} KB in all and ${kb(FONT_PRELOAD_BUDGET_BYTES)} KB preloaded.`);
  return 0;
}

process.exitCode = main();
