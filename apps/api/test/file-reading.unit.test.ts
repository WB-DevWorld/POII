// ADR-0025 §8: the checks on a reading child's answer, the answer's wire format, the limits as settings and the
// extractor registry. No child process, no database (the child itself: file-reading-child.test.ts).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { test } from 'node:test';
import { AnswerReader, BadAnswer, checkExtraction, encodeAnswer, textSha256 } from '../src/file-reading/answer.js';
import { EXIT_OWN_FAILURE } from '../src/file-reading/child-host.js';
import { NOTHING_STATED, notRead, storableText, tooLarge, type Extraction, type Part } from '../src/file-reading/extractor.js';
import { REFUSED_MODULES } from '../src/file-reading/harden.js';
import { DEFAULT_READING_LIMITS, NODE_RESERVED_MB, READING_LIMIT_SETTINGS, extractLimits, readingLimitsFromEnv } from '../src/file-reading/limits.js';
import { EXTRACTORS, sameExtractor } from '../src/file-reading/registry.js';
import { FileReadingUnavailable, LIMIT_DATA_SCRIPT, childCommand, packageDirs } from '../src/file-reading/run-child.js';

const LIMITS = { maxTextChars: 1_000, maxMapBytes: 4_096 };

function part(kind: Part['kind'], start: number, end: number, extra: Partial<Part> = {}): Part {
  return {
    kind, number: 1, name: kind === 'sheet' || kind === 'heading' ? 'Name' : null, level: kind === 'heading' ? 1 : null, start, end,
    state: end > start ? 'read' : 'no_text', lineRuns: null, hidden: false, ...extra,
  };
}

function read(text: string, parts: Part[], extra: Partial<Extraction> = {}): Extraction {
  return { state: 'read', reason: null, limit: null, mediaType: 'application/pdf', text, parts, leftOut: {}, stated: NOTHING_STATED, ...extra };
}

function refused(value: unknown, code: string) {
  assert.throws(() => checkExtraction(value, LIMITS), (error: unknown) => error instanceof BadAnswer && error.code === code, code);
}

test('a well-formed answer passes: pages, a file read in part, a file with no text and its pages, too large, what was left out', () => {
  const text = 'Page one.\n\nPage three.';
  const pages = [
    part('page', 0, 9, { number: 1 }), part('page', 11, 11, { number: 2, state: 'no_text' }), part('page', 11, 22, { number: 3 }),
  ];
  assert.equal(checkExtraction(read(text, pages, { state: 'read_in_part' }), LIMITS).text, text);
  checkExtraction(read(text, [pages[0]!, pages[2]!], { leftOut: { pictures: 2, embedded_files: 1 } }), LIMITS);
  checkExtraction(notRead('no_text', { parts: [part('page', 0, 0), part('page', 0, 0, { number: 2 })] }), LIMITS);
  checkExtraction(notRead('locked'), LIMITS);
  checkExtraction(tooLarge({ name: 'maxPdfPages', allowed: 2_000, found: 10_000_000 }), LIMITS);
  checkExtraction(read('Title\n\nBody', [part('heading', 0, 5, { name: 'Title', level: 2 })]), LIMITS);
  checkExtraction(read('Body\n\nTitle', [part('page', 0, 4), part('page', 6, 11, { number: 2 }), part('heading', 6, 11, { name: 'Title' })]), LIMITS);
  checkExtraction(read('a\tb\n\tc\nd', [part('sheet', 0, 8, { name: 'Prices', lineRuns: [[2, 1, 1], [5, 2, 2]], hidden: true })]), LIMITS);
  checkExtraction(read('a\n\nb', [part('sheet', 0, 1, { lineRuns: [[1, 1, 1]] }), part('sheet', 3, 3, { name: 'Empty', number: 2 }), part('sheet', 3, 4, { name: 'Third', number: 3, lineRuns: [[1, 1, 1]] })], { state: 'read_in_part' }), LIMITS);
  checkExtraction(read('Slide.\n\nNotes.', [part('slide', 0, 6, { number: 7 }), part('notes', 8, 14, { number: 7 })]), LIMITS);
});

test('the states and reasons go together as ADR-0025 §1 says', () => {
  refused({ ...notRead('damaged'), reason: null }, 'state_reason');
  refused(read('a', [], { reason: 'damaged' }), 'state_reason');
  refused({ ...notRead('damaged'), reason: 'unknown' }, 'reason');
  refused({ ...notRead('damaged'), state: 'half_read' }, 'state');
  refused({ ...tooLarge({ name: 'maxRows', allowed: 1, found: 2 }), limit: null }, 'limit');
  refused({ ...notRead('damaged'), limit: { name: 'maxRows', allowed: 1, found: 2 } }, 'limit');
  refused(tooLarge({ name: 'maxEverything' as never, allowed: 1, found: 2 }), 'limit_name');
  refused({ ...notRead('damaged'), text: 'words' }, 'not_read_with_text');
  refused(notRead('locked', { parts: [part('page', 0, 0)] }), 'not_read_with_parts');
  refused(read('', []), 'read_without_text');
  refused(read('abc', [part('page', 0, 3), part('page', 3, 3)]), 'read_with_unread_part');
  refused(read('abc', [part('page', 0, 3)], { state: 'read_in_part' }), 'read_in_part_parts');
});

test('the text: within its limit, no NUL, no lone surrogate; and nothing the interface does not name', () => {
  refused(read('x'.repeat(LIMITS.maxTextChars + 1), []), 'text_too_long');
  checkExtraction(read('x'.repeat(LIMITS.maxTextChars), []), LIMITS);
  refused(read('a\u0000b', []), 'text_unstorable');
  refused(read('a\uD800b', []), 'text_unstorable');
  refused(read('a\uDC00b', []), 'text_unstorable');
  checkExtraction(read('a😀b', []), LIMITS);
  refused({ ...read('a', []), extra: 1 }, 'shape');
  refused(null, 'shape');
  refused({ ...read('a', []), mediaType: 'text/html; charset=utf-8' }, 'media_type');
  refused({ ...read('a', []), stated: { ...NOTHING_STATED, title: 'x'.repeat(501) } }, 'stated');
  refused({ ...read('a', []), stated: { ...NOTHING_STATED, title: '' } }, 'stated');
  refused({ ...read('a', []), stated: { ...NOTHING_STATED, subject: 'x' } }, 'stated');
  refused({ ...read('a', []), leftOut: { macros: 0 } }, 'left_out');
  refused({ ...read('a', []), leftOut: { macros: 1.5 } }, 'left_out');
  refused({ ...read('a', []), leftOut: { viruses: 1 } }, 'left_out');
  checkExtraction({ ...read('a', []), leftOut: { linked_content: 2, macros: 1 } }, LIMITS);
  refused({ ...read('a', []), leftOut: [] }, 'left_out');
});

test('the map: every range inside the text and in order, pages never overlapping, sheets and headings well formed', () => {
  refused(read('abc', [part('page', 0, 4)]), 'part_range');
  refused(read('abc', [part('page', 2, 1)]), 'part_range');
  refused(read('abc', [part('page', -1, 2)]), 'part_range');
  refused(read('abc', [part('page', 0.5, 2)]), 'part_range');
  refused(read('abc', [part('page', 0, 2), part('page', 1, 3)]), 'parts_overlap');
  refused(read('abc', [part('page', 2, 3), part('page', 0, 1)]), 'parts_order');
  refused(read('abc', [part('heading', 0, 1), part('page', 0, 3)]), 'parts_order');
  refused(read('abc', [part('slide', 0, 2), part('notes', 1, 3)]), 'parts_overlap');
  refused(read('abc', [part('page', 0, 3, { number: 0 })]), 'part_number');
  refused(read('abc', [part('page', 0, 3, { state: 'no_text' })]), 'part_state_range');
  refused(read('abc', [part('page', 0, 3), part('page', 3, 3, { state: 'read' })], { state: 'read_in_part' }), 'part_state_range');
  refused(read('abc', [{ ...part('page', 0, 3), kind: 'chapter' as never }]), 'part_kind');
  refused(read('abc', [part('page', 0, 3, { name: 'Named' })]), 'part_name');
  refused(read('abc', [part('heading', 0, 3, { name: null })]), 'part_name');
  refused(read('abc', [part('heading', 0, 3, { level: 10 })]), 'part_level');
  refused(read('abc', [part('heading', 0, 3, { name: 'x'.repeat(501) })]), 'part_name');
  refused(read('abc', [part('heading', 0, 3, { name: '' })]), 'part_name');
  refused(read('abc', [part('page', 0, 3), part('heading', 3, 3)]), 'heading_without_text');
  refused(read('abc', [part('page', 0, 3, { level: 1 })]), 'part_level');
  refused(read('abc', [part('page', 0, 3, { hidden: true })]), 'part_hidden');
  refused(read('abc', [part('page', 0, 3, { lineRuns: [[1, 1, 1]] })]), 'sheet_line_runs');
  refused(read('ab\nc', [part('sheet', 0, 4)]), 'sheet_line_runs');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [] })]), 'sheet_line_runs');
  refused(read('a\n\nb', [part('sheet', 0, 1, { lineRuns: [[1, 1, 1]] }), part('sheet', 3, 3, { name: 'Empty', lineRuns: [[1, 1, 1]] })]), 'sheet_line_runs');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [[1, 1, 1]] })]), 'sheet_line_count');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [[2, 1, 1], [2, 2, 1]] })]), 'sheet_rows_order');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [[1, 1, 1], [2, 1, 1]] })]), 'sheet_runs_not_joined');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [[1, 0, 2]] })]), 'sheet_line_runs');
  refused(read('ab\nc', [part('sheet', 0, 4, { lineRuns: [[1, 1]] as never })]), 'sheet_line_runs');
  refused(read('ab\n\ncd', [part('sheet', 0, 2, { lineRuns: [[1, 1, 1]] }), part('sheet', 4, 6, { lineRuns: [[1, 1, 1]] })]), 'sheet_name_twice');
  refused(read('Title\n\nBody', [part('heading', 7, 11), part('heading', 0, 5)]), 'parts_order');
  refused({ ...read('abc', [part('page', 0, 3)]), parts: [{ ...part('page', 0, 3), colour: 'red' }] }, 'part_shape');
});

test('storableText makes NUL characters and lone surrogates U+FFFD, and keeps everything else', () => {
  assert.equal(storableText('a\u0000b\uD800c\uDC00d😀e\tf\ng'), 'a�b�c�d😀e\tf\ng');
  assert.equal(storableText('plain'), 'plain');
});

test('an answer crosses the wire unchanged, however the bytes are cut, even inside a character', () => {
  const text = 'Grüße — 😀 page.\n\nSecond page, with “quotes”.';
  const extraction = read(text, [part('page', 0, 16), part('page', 18, text.length, { number: 2 })]);
  const { head, text: bytes } = encodeAnswer(extraction);
  const wire = Buffer.concat([Buffer.from(head, 'utf8'), bytes]);
  for (const size of [1, 2, 3, 5, 7, 64, wire.length]) {
    const reader = new AnswerReader(LIMITS);
    for (let at = 0; at < wire.length; at += size) assert.equal(reader.push(wire.subarray(at, at + size)), 'more');
    assert.deepEqual(reader.finish(), extraction, `chunks of ${size}`);
  }
  assert.equal(textSha256(text), createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'));
});

test('the reader stops at its limits and refuses what is not an answer', () => {
  const header = (fields: Record<string, unknown>) => {
    const { head } = encodeAnswer(notRead('damaged'));
    return Buffer.from(`${JSON.stringify({ ...JSON.parse(head), ...fields })}\n`);
  };
  const long = new AnswerReader(LIMITS);
  assert.equal(long.push(Buffer.alloc(LIMITS.maxMapBytes + 1, 0x61)), 'over');
  assert.equal(long.passed, 'maxMapBytes');

  const big = new AnswerReader(LIMITS);
  assert.equal(big.push(header({ state: 'read', reason: null, textBytes: 3 * LIMITS.maxTextChars + 1 })), 'over');
  assert.equal(big.passed, 'maxTextChars');

  const more = new AnswerReader(LIMITS);
  more.push(header({ textBytes: 1, textLength: 1 }));
  assert.throws(() => more.push(Buffer.from('ab')), (e: unknown) => e instanceof BadAnswer && e.code === 'text_longer_than_declared');

  const short = new AnswerReader(LIMITS);
  short.push(header({ textBytes: 2, textLength: 2 }));
  short.push(Buffer.from('a'));
  assert.throws(() => short.finish(), (e: unknown) => e instanceof BadAnswer && e.code === 'text_shorter_than_declared');

  const notUtf8 = new AnswerReader(LIMITS);
  notUtf8.push(header({ textBytes: 1, textLength: 1 }));
  notUtf8.push(Buffer.from([0xff]));
  assert.throws(() => notUtf8.finish(), (e: unknown) => e instanceof BadAnswer && e.code === 'text_not_utf8');

  for (const [bytes, code] of [
    [Buffer.from('not json\n'), 'head_not_json'], [header({ v: 2 }), 'head_version'], [header({ extra: true }), 'head_shape'],
    [header({ textSha256: 'abc' }), 'head_text_sha256'],
  ] as const) {
    assert.throws(() => new AnswerReader(LIMITS).push(bytes), (e: unknown) => e instanceof BadAnswer && e.code === code, code);
  }
  assert.throws(() => new AnswerReader(LIMITS).finish(), (e: unknown) => e instanceof BadAnswer && e.code === 'no_head');
});

test('the limits: the ADR\'s defaults, each a setting, refused when not a whole number at least its floor', () => {
  const defaults = readingLimitsFromEnv({});
  assert.deepEqual(defaults, { ...DEFAULT_READING_LIMITS });
  assert.equal(defaults.maxPdfBytes, 50 * 1024 * 1024);
  assert.equal(defaults.maxPdfPages, 2_000);
  assert.equal(defaults.timeMs, 120_000);
  assert.equal(defaults.heapMb, 256);
  assert.equal(defaults.rssMb, 384);
  assert.equal(defaults.maxTextChars, 20_000_000);
  const lowered = readingLimitsFromEnv({ POII_FILE_READ_RSS_MB: '200', POII_FILE_READ_MAX_PDF_BYTES: '1000' });
  assert.equal(defaults.dataMb, 1_024, 'what Node reserves at start, and the resident limit');
  assert.equal(lowered.dataMb, 200 + NODE_RESERVED_MB, 'the kernel limit follows the resident limit');
  assert.equal(lowered.maxInputBytes, 25 * 1024 * 1024, 'the larger of the two kinds');
  assert.throws(() => readingLimitsFromEnv({ POII_FILE_READ_HEAP_MB: '8' }), /POII_FILE_READ_HEAP_MB/);
  assert.throws(() => readingLimitsFromEnv({ POII_FILE_READ_TIME_MS: '1.5e3' }), /POII_FILE_READ_TIME_MS/);
  assert.throws(() => readingLimitsFromEnv({ POII_FILE_READ_MAX_ROWS: 'lots' }), /POII_FILE_READ_MAX_ROWS/);
  assert.throws(() => readingLimitsFromEnv({ POII_FILE_READ_DATA_MB: '512' }), /POII_FILE_READ_DATA_MB/, 'Node could not start under it');
  assert.throws(() => readingLimitsFromEnv({ POII_FILE_READ_RSS_MB: '1000', POII_FILE_READ_DATA_MB: '700' }), /POII_FILE_READ_DATA_MB/);
  assert.ok(Object.values(READING_LIMIT_SETTINGS).every(name => name.startsWith('POII_FILE_READ_')));
  assert.deepEqual(Object.keys(extractLimits(defaults)).sort(), [
    'maxCells', 'maxOfficeBytes', 'maxOfficeEntries', 'maxOfficePartBytes', 'maxOfficeUnpackedBytes', 'maxPdfBytes', 'maxPdfPages', 'maxRows',
    'maxSheets', 'maxSlides', 'maxTextChars',
  ]);
});

test('the registry: a module runs only when it is the version, to every library, that its entry names', () => {
  const entry = { name: 'poii.x', version: 1, libraries: { a: '1.0.0', b: '2.0.0' } };
  assert.ok(sameExtractor(entry, { name: 'poii.x', version: 1, libraries: { b: '2.0.0', a: '1.0.0' } }));
  assert.ok(!sameExtractor(entry, { ...entry, version: 2 }));
  assert.ok(!sameExtractor(entry, { ...entry, libraries: { a: '1.0.1', b: '2.0.0' } }));
  assert.ok(!sameExtractor(entry, { ...entry, libraries: { a: '1.0.0' } }));
  for (const [name, registered] of Object.entries(EXTRACTORS)) assert.equal(registered.name, name);
});

test('the child may read the packages its extractor names and every package they depend on, and no other', () => {
  const dirs = packageDirs(['yauzl']);
  const names = new Set(dirs.map(dir => dir.replace(/\\/g, '/').split('/node_modules/').at(-1)));
  assert.deepEqual([...names].sort(), ['pend', 'yauzl'], 'yauzl and the one package it depends on');
  // Where Node finds each package and where it really lives: the permission model checks both.
  for (const name of names) {
    const real = dirs.filter(dir => dir.replace(/\\/g, '/').endsWith(`/${name}`)).map(dir => realpathSync(dir));
    assert.ok(real.length >= 1 && real.every(dir => dir === real[0]), name);
    assert.ok(dirs.includes(real[0]!), `${name}: its real directory`);
  }
  assert.deepEqual(packageDirs([]), []);
  assert.deepEqual(packageDirs(['no-such-package-here']), []);
});

test('the child refuses the modules that reach the network, other processes, code from strings and its own hooks', () => {
  for (const id of ['net', 'tls', 'dgram', 'dns', 'http', 'https', 'http2', 'child_process', 'worker_threads', 'cluster', 'vm', 'v8', 'module', 'inspector']) {
    assert.ok(REFUSED_MODULES.includes(id), id);
  }
});

test('a PDF page\'s text: its items in order, a line break where PDF.js ends a line, no trailing spaces, one blank line at most', async () => {
  // Loads PDF.js into this test process, which the API never does; the extractor itself runs only in the child.
  const { pageText } = await import('../src/file-reading/pdf.js');
  const item = (str: string, hasEOL = false) => ({ str, hasEOL, dir: 'ltr', transform: [], width: 0, height: 0, fontName: 'f' });
  assert.equal(
    pageText([item('Title  ', true), item('', true), item('', true), item('', true), item('Body'), item(' text', true), { type: 'beginMarkedContent' }, item('End\u0000')]),
    'Title\n\nBody text\nEnd\uFFFD',
  );
  assert.equal(pageText([item('', true), item('  Indented', true), item('', true)]), '  Indented', 'blank lines at the ends go, indents stay');
  assert.equal(pageText([item('   ', true), item('', true)]), '', 'a page of spaces holds no text');
  assert.equal(pageText([]), '');
});

test('on Linux the child starts through limit-data.sh and never without its kernel limit; elsewhere Node starts itself', () => {
  const nodeArguments = ['--permission', 'child-main.js', 'test.echo', '{}'];
  for (const platform of ['win32', 'darwin'] as const) {
    assert.deepEqual(childCommand(nodeArguments, 1024, platform), { command: process.execPath, args: nodeArguments, dataLimited: false }, platform);
  }
  // A Linux system without the script (an image whose build lost it) starts no child: POII's own failure.
  assert.throws(
    () => childCommand(nodeArguments, 1024, 'linux', new URL('./no-such-limit-data.sh', LIMIT_DATA_SCRIPT)),
    (error: unknown) => error instanceof FileReadingUnavailable && error.detail === 'no_data_limit',
  );
  // The script is the whole shell program (run as a file, never with -c); a limit it cannot set is POII's failure.
  const commands = readFileSync(LIMIT_DATA_SCRIPT, 'utf8').split('\n').filter(line => line !== '' && !line.startsWith('#'));
  assert.deepEqual(commands, [`ulimit -d "$1" || exit ${EXIT_OWN_FAILURE}`, 'shift', 'exec /usr/bin/env -i "$@"']);
});
