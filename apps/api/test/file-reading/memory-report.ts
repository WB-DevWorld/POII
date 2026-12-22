// ADR-0025 §10, the memory report: the reading child's peak resident memory for each case, at the limits of §8 (the
// ADR's defaults) unless settings lower them (POII_FILE_READ_*). Not a test: run it by hand on Linux, where the API can
// see a child's memory (elsewhere the peak reads "not measured"), ideally in the API's own base image with its memory
// limit, as the image's unprivileged user. From apps/api:
//
//   docker run --rm --memory=1g --user node -v "$PWD:/api:ro" -w /api <node:24 alpine image> \
//     node --import ./src/file-reading/source-hooks.mjs test/file-reading/memory-report.ts
//
// Each case runs once, one after another. Cases with no format are the hostile behaviours of hostile-extractors.ts;
// the PDF cases join when the PDF extractor exists (ADR-0025 §11 PR 3).
import { readingLimitsFromEnv } from '../../src/file-reading/limits.js';
import { CHILD_CODE_DIR, FileReadingUnavailable, readInChild, type ChildProgram, type ChildReading } from '../../src/file-reading/run-child.js';

const MB = 1024 * 1024;
const program: ChildProgram = { entry: new URL('./hostile-child.ts', import.meta.url), readable: [CHILD_CODE_DIR, new URL('./', import.meta.url)] };
const limits = readingLimitsFromEnv();

/** A text of about `mb` MB on `pages` pages, for the well-behaved extractor. */
function pagesOfText(mb: number, pages: number): Buffer {
  const line = 'An invented line of text for the memory report, nothing from a real document. ';
  const page = line.repeat(Math.max(1, Math.round((mb * MB) / pages / line.length)));
  return Buffer.from(Array.from({ length: pages }, () => page).join('\f'), 'utf8');
}

const cases: { name: string; extractor: string; input: Buffer; timeMs?: number }[] = [
  { name: 'well-behaved, 1 page, a few bytes', extractor: 'test.echo', input: Buffer.from('One page.') },
  { name: 'well-behaved, 2,000 pages, 15 MB of text', extractor: 'test.echo', input: pagesOfText(15, 2_000) },
  { name: 'heap filled until V8 gives up', extractor: 'test.heap', input: Buffer.alloc(0) },
  { name: 'memory outside the heap, 8 MB at a time up to 2 GB', extractor: 'test.buffers', input: Buffer.from('2048') },
  { name: 'one allocation of 2 GB', extractor: 'test.one-allocation', input: Buffer.from('2048') },
  { name: 'recursion without end', extractor: 'test.deep', input: Buffer.alloc(0) },
  { name: 'never finishes (time limit lowered to 5 s)', extractor: 'test.loop', input: Buffer.alloc(0), timeMs: 5_000 },
];

const mb = (bytes: number | null) => (bytes === null ? 'not measured' : `${Math.round(bytes / MB)} MB`);
console.log(`Node ${process.version}, ${process.platform}/${process.arch}, uid ${process.getuid?.() ?? 'n/a'}`);
console.log(`Limits: heap ${limits.heapMb} MB, resident ${limits.rssMb} MB, kernel data ${limits.dataMb} MB, time ${limits.timeMs} ms, watch every ${limits.watchMs} ms`);
console.log(`API process before: ${mb(process.memoryUsage.rss())}`);
console.log('');
console.log('| Case | State | Reason | How it ended | Child peak resident | Time |');
console.log('| --- | --- | --- | --- | --- | --- |');
let apiPeak = process.memoryUsage.rss();
for (const c of cases) {
  let reading: ChildReading;
  try {
    reading = await readInChild({
      extractor: { name: c.extractor, version: 1, libraries: {} }, input: c.input, inputBytes: c.input.length,
      limits: { ...limits, maxInputBytes: Math.max(limits.maxInputBytes, c.input.length), timeMs: c.timeMs ?? limits.timeMs }, program,
    });
  } catch (error) {
    if (!(error instanceof FileReadingUnavailable)) throw error;
    console.log(`| ${c.name} | | | POII's failure: ${error.detail} | | |`);
    continue;
  }
  apiPeak = Math.max(apiPeak, process.memoryUsage.rss());
  const s = reading.stats;
  const ended = reading.failure ?? 'answered';
  console.log(`| ${c.name} | ${reading.extraction.state} | ${reading.extraction.reason ?? ''} | ${ended} | ${mb(s?.peakRssBytes ?? null)} | ${s?.elapsedMs ?? 0} ms |`);
  if (s && !s.lowPriority) console.log('  (the child did not run at the lowest priority)');
  if (s && process.platform === 'linux' && !(s.oomFirst && s.dataLimited && s.memoryWatched)) {
    console.log(`  (oom first ${s.oomFirst}, kernel data limit ${s.dataLimited}, memory watched ${s.memoryWatched})`);
  }
}
console.log('');
console.log(`API process after: ${mb(process.memoryUsage.rss())}; highest seen between cases: ${mb(apiPeak)}`);
