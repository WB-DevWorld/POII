// ADR-0025 §8 and §12 test 4, before any file format exists: the reading child under lowered limits, as the ADR asks
// for CI. Each hostile behaviour (hostile-extractors.ts, raw-child.ts) must end as a state for the file inside the time
// limit, with the child gone, the API process still answering at once, its own memory barely moved, no network
// connection made and nothing outside the child's code read or written. Nothing here writes a large file: every
// allocation is inside a child, and the ones that could grow past a few hundred MB run only on Linux, where the kernel
// limit and the watcher hold them (elsewhere the watcher cannot see a child's memory, and they are skipped).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_READING_LIMITS, NODE_RESERVED_MB, type ReadingLimits } from '../src/file-reading/limits.js';
import { EXIT_OWN_FAILURE } from '../src/file-reading/child-host.js';
import { CHILD_CODE_DIR, FileReadingUnavailable, LIMIT_DATA_SCRIPT, childCommand, readInChild, type ChildProgram, type ChildReading } from '../src/file-reading/run-child.js';

const PORT = 7100;
const LINUX = process.platform === 'linux';
const MB = 1024 * 1024;

/** The ADR's limits, lowered so that every hostile case ends in seconds and uses little memory. */
const LIMITS: ReadingLimits = {
  ...DEFAULT_READING_LIMITS,
  maxTextChars: 100_000,
  maxInputBytes: 1 * MB,
  maxMapBytes: 64 * 1024,
  timeMs: 8_000,
  heapMb: 32,
  rssMb: 160,
  dataMb: 160 + NODE_RESERVED_MB,
  watchMs: 20,
};

const TEST_DIR = new URL('./file-reading/', import.meta.url);
const HOSTILE: ChildProgram = { entry: new URL('./hostile-child.ts', TEST_DIR), readable: [CHILD_CODE_DIR, TEST_DIR] };
const RAW: ChildProgram = { entry: new URL('./raw-child.ts', TEST_DIR), readable: [TEST_DIR] };

function read(name: string, input: string | Uint8Array, limits: Partial<ReadingLimits> = {}, program = HOSTILE): Promise<ChildReading> {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return readInChild({
    extractor: { name, version: 1, libraries: {} }, input: bytes, inputBytes: bytes.length, limits: { ...LIMITS, ...limits }, program,
  });
}

function gone(pid: number | null | undefined): boolean {
  assert.ok(typeof pid === 'number');
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

// The API stays well: its event loop is never held up, and its memory hardly moves, whatever a child does.
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
let rssBefore = 0;
let connections = 0;
const server = createServer(socket => {
  connections++;
  socket.destroy();
});

before(async () => {
  await new Promise<void>(resolve => server.listen(PORT, '127.0.0.1', resolve));
  rssBefore = process.memoryUsage.rss();
  loopDelay.enable();
});

after(async () => {
  loopDelay.disable();
  await new Promise(resolve => server.close(resolve));
});

test('a well-behaved extractor: its text, its pages and its state come back, and the child is gone', async () => {
  const reading = await read('test.echo', 'Page one.\fPage two.');
  assert.equal(reading.failure, null);
  assert.equal(reading.extraction.state, 'read');
  assert.equal(reading.extraction.text, 'Page one.\n\nPage two.');
  assert.deepEqual(reading.extraction.parts.map(p => [p.kind, p.number, p.start, p.end, p.state]), [
    ['page', 1, 0, 9, 'read'], ['page', 2, 11, 20, 'read'],
  ]);
  assert.deepEqual(reading.extractor, { name: 'test.echo', version: 1, libraries: {} });
  assert.equal(reading.stats?.exitCode, 0);
  assert.equal(reading.stats?.lowPriority, true, 'the child runs at the lowest CPU priority');
  if (LINUX) {
    assert.equal(reading.stats?.memoryWatched, true);
    assert.equal(reading.stats?.dataLimited, true);
    assert.equal(reading.stats?.oomFirst, true, 'the child is first in line for the out-of-memory killer');
  }
  assert.ok(gone(reading.stats?.pid));
});

test('read in part, and not read because no page holds text, with the pages it has', async () => {
  const part = await read('test.echo', 'One.\f\fThree.\f');
  assert.equal(part.extraction.state, 'read_in_part');
  assert.deepEqual(part.extraction.parts.filter(p => p.state === 'no_text').map(p => p.number), [2, 4]);
  const none = await read('test.echo', '\f\f');
  assert.equal(none.extraction.state, 'not_read');
  assert.equal(none.extraction.reason, 'no_text');
  assert.equal(none.extraction.parts.length, 3);
});

test('the bytes may come as a stream, as they are read from storage', async () => {
  async function* chunks() {
    for (const piece of ['Stre', 'amed ', 'pa', 'ge.']) yield Buffer.from(piece);
  }
  const reading = await readInChild({
    extractor: { name: 'test.echo', version: 1, libraries: {} }, input: chunks(), inputBytes: 13, limits: LIMITS, program: HOSTILE,
  });
  assert.equal(reading.extraction.text, 'Streamed page.');
});

test('a file larger than the child may be given is too large before any child starts; a stream that grows past it is stopped', async () => {
  const big = Buffer.alloc(LIMITS.maxInputBytes + 1, 0x61);
  const before = await read('test.echo', big);
  assert.equal(before.failure, 'input_limit');
  assert.equal(before.stats, null);
  assert.deepEqual([before.extraction.reason, before.extraction.limit], ['too_large', { name: 'maxInputBytes', allowed: LIMITS.maxInputBytes, found: big.length }]);

  async function* growing() {
    for (let i = 0; i < 4; i++) yield Buffer.alloc(LIMITS.maxInputBytes / 2, 0x61);
  }
  const during = await readInChild({
    extractor: { name: 'test.echo', version: 1, libraries: {} }, input: growing(), inputBytes: 10, limits: LIMITS, program: HOSTILE,
  });
  assert.equal(during.extraction.reason, 'too_large');
  assert.equal(during.extraction.limit?.name, 'maxInputBytes');
  assert.ok(gone(during.stats?.pid));
});

test('the child checks its extractor: a part outside the text or a NUL makes the file damaged; text over the limit, too large', async () => {
  const base = { state: 'read', reason: null, limit: null, mediaType: null, leftOut: {}, stated: { title: null, author: null, created: null, modified: null } };
  const page = (start: number, end: number) => ({ kind: 'page', number: 1, name: null, level: null, start, end, state: 'read', lineRuns: null, hidden: false });
  const outside = await read('test.answer', JSON.stringify({ ...base, text: 'abc', parts: [page(0, 4)] }));
  assert.deepEqual([outside.failure, outside.extraction.state, outside.extraction.reason], [null, 'not_read', 'damaged']);
  const nul = await read('test.answer', JSON.stringify({ ...base, text: 'a\u0000b', parts: [page(0, 3)] }));
  assert.equal(nul.extraction.reason, 'damaged');
  const long = 'x'.repeat(LIMITS.maxTextChars + 1);
  const tooLong = await read('test.answer', JSON.stringify({ ...base, text: long, parts: [page(0, long.length)] }), { maxInputBytes: 2 * MB });
  assert.equal(tooLong.extraction.reason, 'too_large');
  assert.deepEqual(tooLong.extraction.limit, { name: 'maxTextChars', allowed: LIMITS.maxTextChars, found: long.length });
  assert.equal(tooLong.extraction.text, '', 'a text layer is never cut short');
});

test('an extractor that throws makes the file damaged, and the file\'s words never leave the child', async () => {
  const reading = await read('test.throws', 'words from the file');
  assert.deepEqual([reading.failure, reading.extraction.reason], [null, 'damaged']);
  assert.ok(!JSON.stringify(reading).includes('words from the file'));
});

test('recursion without end stops the reading', async () => {
  const reading = await read('test.deep', '');
  assert.deepEqual([reading.failure, reading.extraction.state, reading.extraction.reason], [null, 'not_read', 'stopped']);
});

test('a heap filled to its limit kills the child: stopped', async () => {
  // V8 collects garbage over and over before it gives up: about 8 s on one CPU at this heap limit (measured in the
  // Node 24 image), well under a second on several. The clock is set beyond that, so that it is the heap that ends it.
  const timeMs = 30_000;
  const reading = await read('test.heap', '', { timeMs });
  assert.ok(reading.failure === 'crashed' || reading.failure === 'memory_limit', String(reading.failure));
  assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', 'stopped']);
  assert.ok(reading.stats!.elapsedMs < timeMs, 'ended by the heap limit, not the clock');
  assert.ok(gone(reading.stats?.pid));
});

test('an extractor that never finishes is killed at the time limit: stopped', async () => {
  const reading = await read('test.loop', '', { timeMs: 1_500 });
  assert.equal(reading.failure, 'time_limit');
  assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', 'stopped']);
  assert.ok(reading.stats!.elapsedMs >= 1_500 && reading.stats!.elapsedMs < 1_500 + 3_000, String(reading.stats!.elapsedMs));
  assert.ok(gone(reading.stats?.pid));
});

test('memory filled outside the heap is killed by the watcher past its resident limit (Linux)', { skip: !LINUX && 'the watcher reads /proc' }, async () => {
  const reading = await read('test.buffers', '1024');
  assert.equal(reading.failure, 'memory_limit');
  assert.equal(reading.extraction.reason, 'stopped');
  assert.ok(reading.stats!.peakRssBytes! > LIMITS.rssMb * MB);
  assert.ok(reading.stats!.peakRssBytes! < LIMITS.dataMb * MB, 'held under the kernel limit too');
  assert.ok(gone(reading.stats?.pid));
});

test('one allocation of a gigabyte fails inside the child, under the kernel limit (Linux)', { skip: !LINUX && 'RLIMIT_DATA is Linux' }, async () => {
  const reading = await read('test.one-allocation', '1024');
  assert.equal(reading.failure, null, 'the allocation failed with a RangeError the child turned into its answer');
  assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', 'stopped']);
  assert.ok((reading.stats!.peakRssBytes ?? 0) < LIMITS.dataMb * MB, String(reading.stats!.peakRssBytes));
  assert.ok(gone(reading.stats?.pid));
});

test('the child has no network, no other file, no process, no code from strings and no environment', async () => {
  const canary = 'POII_FILE_READING_TEST_CANARY';
  process.env[canary] = 'visible-only-to-the-api';
  const outside = fileURLToPath(import.meta.url);
  const writeTo = join(tmpdir(), `poii-file-reading-${process.pid}.txt`);
  try {
    const reading = await read('test.escape', JSON.stringify({ port: PORT, outside, writeTo }));
    assert.equal(reading.failure, null);
    const lines = reading.extraction.text.split('\n');
    assert.ok(lines.length >= 40, `every attempt reported (${lines.length})`);
    assert.deepEqual(lines.filter(line => !line.endsWith(': refused')), [], 'every attempt was refused');
    assert.equal(connections, 0, 'no connection reached the port');
    assert.equal(existsSync(writeTo), false, 'nothing was written');
  } finally {
    delete process.env[canary];
  }
});

test('the API holds whatever a child writes: endless output, a huge text, more than announced, not an answer', async () => {
  const flood = await read('raw.flood', '', {}, RAW);
  assert.equal(flood.failure, 'output_limit');
  assert.deepEqual(flood.extraction.limit, { name: 'maxMapBytes', allowed: LIMITS.maxMapBytes, found: null });
  assert.ok(gone(flood.stats?.pid));

  const huge = await read('raw.huge-text', '', {}, RAW);
  assert.equal(huge.failure, 'output_limit');
  assert.equal(huge.extraction.limit?.name, 'maxTextChars');

  for (const [how, problem] of [['raw.more-than-declared', 'text_longer_than_declared'], ['raw.not-json', 'head_not_json'], ['raw.wrong-hash', 'text_sha256']]) {
    const reading = await read(how!, '', {}, RAW);
    assert.equal(reading.failure, 'bad_answer', how);
    assert.equal(reading.answerProblem, problem, how);
    assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', 'damaged'], how);
  }

  const valid = await read('raw.valid', '', {}, RAW);
  assert.deepEqual([valid.failure, valid.extraction.reason], [null, 'damaged']);
});

test('a child that crashes is the file\'s failure; one that cannot do its own work is POII\'s', async () => {
  const crashed = await read('raw.exit-1', '', {}, RAW);
  assert.deepEqual([crashed.failure, crashed.extraction.reason], ['crashed', 'stopped']);
  const unavailable = (detail: string) => (error: unknown) => error instanceof FileReadingUnavailable && error.detail === detail;
  await assert.rejects(read('raw.own-failure', '', {}, RAW), unavailable('child_own_failure'));
  await assert.rejects(read('test.wrong-version', ''), unavailable('child_own_failure'), 'a module that says another version never runs');
  await assert.rejects(read('test.no-such-extractor', ''), unavailable('child_own_failure'));
  // Before it is ready the child has not seen the file: however it ends, the failure is POII's.
  await assert.rejects(read('raw.dies-before-ready', '', {}, RAW), unavailable('child_start_failed'));
  await assert.rejects(read('raw.not-ready', '', {}, RAW), unavailable('child_start_failed'));
});

test('a child that cannot start under its kernel limit is POII\'s failure, never the file\'s (Linux)', { skip: !LINUX && 'RLIMIT_DATA is Linux' }, async () => {
  await assert.rejects(
    read('test.echo', 'words', { dataMb: 256 }),
    (error: unknown) => error instanceof FileReadingUnavailable && error.detail === 'child_start_failed',
  );
});

test('on Linux the child starts as `/bin/sh limit-data.sh`, never through `sh -c`; a limit it cannot set, or no script, is POII\'s failure (Linux)', { skip: !LINUX && 'RLIMIT_DATA is Linux' }, async () => {
  const launch = childCommand(['child-main.js'], 512);
  assert.deepEqual(launch, { command: '/bin/sh', args: [fileURLToPath(LIMIT_DATA_SCRIPT), String(512 * 1024), process.execPath, 'child-main.js'], dataLimited: true });
  // The script itself: a limit the kernel refuses ends it with POII's own exit code, before Node starts.
  const refused = spawnSync('/bin/sh', [fileURLToPath(LIMIT_DATA_SCRIPT), 'not-a-number', process.execPath, '-e', 'process.exit(0)'], { env: {} });
  assert.equal(refused.status, EXIT_OWN_FAILURE);
  // An image whose build lost the script reads no file, rather than reading it without the limit.
  const unavailable = (error: unknown) => error instanceof FileReadingUnavailable && error.detail === 'no_data_limit';
  const bytes = Buffer.from('words', 'utf8');
  await assert.rejects(readInChild({
    extractor: { name: 'test.echo', version: 1, libraries: {} }, input: bytes, inputBytes: bytes.length, limits: LIMITS, program: HOSTILE,
    dataLimitScript: new URL('./no-such-limit-data.sh', TEST_DIR),
  }), unavailable);
});

test('a child that answers but does not end is killed at the time limit, and its answer is not taken', async () => {
  // Long enough for the child to start and say it is ready on a busy machine: a time limit passed before that is
  // POII's failure (the child never saw the file), which is not what this test is about.
  const reading = await read('raw.linger', '', { timeMs: 4_000 }, RAW);
  assert.equal(reading.failure, 'time_limit');
  assert.equal(reading.extraction.reason, 'stopped');
});

test('a cancelled job kills its child at once', async () => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('cancelled')), 300);
  const started = Date.now();
  await assert.rejects(
    readInChild({
      extractor: { name: 'test.loop', version: 1, libraries: {} }, input: Buffer.alloc(0), inputBytes: 0, limits: LIMITS, program: HOSTILE,
      signal: controller.signal,
    }),
    /cancelled/,
  );
  // It returns only once the child has exited, and the extractor never ends by itself.
  assert.ok(Date.now() - started < LIMITS.timeMs / 2, `${Date.now() - started} ms`);
});

test('through all of it the API answered at once and its own memory hardly moved', () => {
  assert.ok(loopDelay.max / 1e6 < 500, `longest event-loop delay ${Math.round(loopDelay.max / 1e6)} ms`);
  const grown = process.memoryUsage.rss() - rssBefore;
  assert.ok(grown < 64 * MB, `the API grew by ${Math.round(grown / MB)} MB`);
});
