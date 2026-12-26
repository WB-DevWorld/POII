// ADR-0025 §11 PR 3 and §12 tests 3, 4, 5, 13: the PDF extractor, run as POII runs it, in the reading child, on small
// invented PDFs made by pdf-fixtures.ts. Every fixture's bytes, text and map have an expected SHA-256 (§5: same bytes,
// same extractor, same text), and a few texts are spelt out so that a reviewer can see what the rules make. The
// child's limits are lowered, as the ADR asks for CI; the fixtures that unpack to gigabytes run only on Linux, where the
// watcher and the kernel limit hold the child (elsewhere nothing could, and they are skipped).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { type Part } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, NODE_RESERVED_MB, type ReadingLimits } from '../src/file-reading/limits.js';
import { PDF_EXTRACTOR } from '../src/file-reading/pdf-info.js';
import { EXTRACTORS } from '../src/file-reading/registry.js';
import { readInChild, type ChildReading } from '../src/file-reading/run-child.js';
import {
  NOT_READ, READABLE, countSaysTenMillion, inflatingPage, manyPages, nestedPage, scriptsLinksAndAttachment, sha256, sharedPageTree,
} from './file-reading/pdf-fixtures.js';

const PORT = 7101;
const LINUX = process.platform === 'linux';
const MB = 1024 * 1024;

/** The ADR's limits, lowered so that every case ends in seconds and uses little memory. */
const LIMITS: ReadingLimits = {
  ...DEFAULT_READING_LIMITS,
  maxTextChars: 100_000,
  maxPdfBytes: 2 * MB,
  maxPdfPages: 200,
  maxInputBytes: 4 * MB,
  maxMapBytes: 256 * 1024,
  timeMs: 30_000,
  heapMb: 128,
  rssMb: 256,
  dataMb: 256 + NODE_RESERVED_MB,
  watchMs: 20,
};

const registered = EXTRACTORS[PDF_EXTRACTOR.name]!;

function read(bytes: Uint8Array, limits: Partial<ReadingLimits> = {}): Promise<ChildReading> {
  return readInChild({ extractor: registered, input: bytes, inputBytes: bytes.length, limits: { ...LIMITS, ...limits } });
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

/** The map as it is stored, in a fixed order, for its hash. */
const mapOf = (parts: readonly Part[]) =>
  JSON.stringify(parts.map(p => [p.kind, p.number, p.name, p.level, p.start, p.end, p.state, p.lineRuns, p.hidden]));

/** Pages that are pictures: their numbers. */
const noTextPages = (parts: readonly Part[]) => parts.filter(p => p.state === 'no_text').map(p => p.number);

// The expected SHA-256 of each fixture's bytes, its text and its map. A change to pdf-fixtures.ts changes the first;
// a change to pdf.ts's rules or to PDF.js changes the others, and must raise the extractor's version (pdf-info.ts).
const EXPECTED: Record<string, { state: string; leftOut: Record<string, number>; file: string; text: string; map: string }> = {
  'three-pages': {
    state: 'read', leftOut: {},
    file: '2f01dfb67b1cc30f77256c8d863c7dcb6aa2e8113ba1751ad595c5ef9a1c20c9',
    text: '2245675ba388bdc998546c50cd56330994d60c72120d2594de1459b18431ab23',
    map: '603b0a31c14ad42ad388b31bf08e55b3fd22825072b1f7db7ebb5ab8f29866d9',
  },
  'two-picture-pages-of-ten': {
    state: 'read_in_part', leftOut: {},
    file: '344848851429f7c5e7aa54c385a81d5fb2bab526b50a81c7bbea6962b1be51d4',
    text: 'a22ac1dac4551f6b9f20033582fe24dc1ca34105ea5b673d4bcbd0bf159c8109',
    map: '4ece213073f26da765afddcb822cad864787d017bf07ee35f86e07c2c77d677f',
  },
  'characters': {
    state: 'read', leftOut: {},
    file: '5e09b500deddd1d5b7dec96cfb32ff766983bbd6c259b2a6364bb1f5b9e16957',
    text: '22b0189b6bc2a9311d9d1efbc6706a3e752928bcb9b88896a1181c3712373184',
    map: 'f3fb562e81433258dc9218c87ba603bf62fce905ed0941f940cf0be5ae4e7b65',
  },
  'escapes': {
    state: 'read', leftOut: {},
    file: '5a8bb9f25f881672b3b45deb9b493036be5e545ecd3e21ff935f24b815f5c441',
    text: '42c034023c7adb20877b22cd2ca50d6cf20b82636edf7c0b08de200c00c56516',
    map: 'b1a003fb391e457cb52ac753f8669157291c3b6d787edcd183b8e89ba323e34e',
  },
  'form-and-attachment': {
    state: 'read', leftOut: { embedded_files: 1, form_fields: 2 },
    file: 'fc1d3e5eccfed374dc84270d0c49f3f644e9afc4ae13ebc6f6be82e4b845bab3',
    text: 'd2b17d73019801e853a57eacc9e9f03c04be4712341811b1ef9155e3c59dd323',
    map: '33224f42d9e4eeeece251db696ac975c453abb1753a31a86d75b0e098beccc47',
  },
};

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

test('the registered PDF extractor names the PDF.js that is installed', () => {
  const installed = (createRequire(import.meta.url)('pdfjs-dist/package.json') as { version: string }).version;
  assert.equal(PDF_EXTRACTOR.libraries['pdfjs-dist'], installed, 'raise the extractor version with PDF.js (ADR-0025 §5)');
  assert.deepEqual(registered.mediaTypes, ['application/pdf']);
  // The child loads the module and refuses to run it unless it says the same (child-host.ts); every test below would
  // fail as POII's own failure if it did not. PDF.js is never loaded in the API process, here included.
});

test('each invented PDF reads, through the child, to the text and the map expected of it (§12 test 5)', async () => {
  for (const [name, make] of Object.entries(READABLE)) {
    const bytes = make();
    const reading = await read(bytes);
    assert.equal(reading.failure, null, name);
    const { extraction } = reading;
    const got = {
      state: extraction.state, leftOut: extraction.leftOut, file: sha256(bytes), text: sha256(extraction.text), map: sha256(mapOf(extraction.parts)),
    };
    assert.deepEqual(got, EXPECTED[name], `${name}: ${JSON.stringify(extraction.text.slice(0, 300))} ${mapOf(extraction.parts)}`);
    assert.equal(extraction.mediaType, 'application/pdf');
    assert.ok(gone(reading.stats?.pid));
  }
});

test('the rules, spelt out: pages joined by a blank line, lines kept, the stated title, author and dates', async () => {
  const { extraction } = await read(READABLE['three-pages']!());
  assert.equal(extraction.text, [
    'A short invented report\nIt has three pages.',
    [1, 2, 3].map(n => `Invented page 2, line ${n}: the quarterly figures were checked twice.`).join('\n'),
    'The end of the report.',
  ].join('\n\n'));
  assert.deepEqual(extraction.parts.map(p => [p.kind, p.number, extraction.text.slice(p.start, p.end).split('\n')[0]]), [
    ['page', 1, 'A short invented report'],
    ['page', 2, 'Invented page 2, line 1: the quarterly figures were checked twice.'],
    ['page', 3, 'The end of the report.'],
  ]);
  assert.deepEqual(extraction.stated, {
    title: 'An invented report', author: 'Nobody in particular', created: '2026-12-01T09:30:00.000Z', modified: '2026-12-02T09:15:00.000Z',
  });
  assert.deepEqual(extraction.leftOut, {});

  const form = await read(READABLE['form-and-attachment']!());
  assert.equal(form.extraction.text, 'An invented form. Its fields and its attachment are not read.', 'neither field values nor the attachment');
  assert.deepEqual(form.extraction.leftOut, { embedded_files: 1, form_fields: 2 }, 'the file says what it holds (§12 test 11)');

  const characters = await read(READABLE['characters']!());
  assert.equal(characters.extraction.text, [
    'Grüße aus Köln — “quoted” and ‘single’ – €12.50\nCafé, naïve, façade, Øresund, smörgåsbord',
    'Japanese, read through a character map:\n日本語の文章です。\n東京と大阪',
  ].join('\n\n'));
});

test('the same bytes read twice give the same text and map (§12 test 5)', async () => {
  const bytes = READABLE['two-picture-pages-of-ten']!();
  const [first, second] = [await read(bytes), await read(bytes)];
  assert.equal(second.extraction.text, first.extraction.text);
  assert.equal(mapOf(second.extraction.parts), mapOf(first.extraction.parts));
});

test('pages that are pictures: read in part, and the map says which pages hold no text (§12 test 3)', async () => {
  const { extraction } = await read(READABLE['two-picture-pages-of-ten']!());
  assert.equal(extraction.state, 'read_in_part');
  assert.equal(extraction.parts.length, 10);
  assert.deepEqual(noTextPages(extraction.parts), [3, 7]);
  for (const part of extraction.parts.filter(p => p.state === 'no_text')) assert.equal(part.start, part.end);
  const scanned = await read(NOT_READ['scanned']!.make());
  assert.deepEqual([scanned.extraction.state, scanned.extraction.reason, scanned.extraction.text], ['not_read', 'no_text', '']);
  assert.deepEqual(noTextPages(scanned.extraction.parts), [1, 2], 'a scan keeps its pages, each without text');
});

test('files that cannot be read say why: a password, a file cut off, not a PDF (§12 test 13)', async () => {
  for (const name of ['locked-file', 'cut-off', 'not-a-pdf']) {
    const reading = await read(NOT_READ[name]!.make());
    assert.equal(reading.failure, null, name);
    assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', NOT_READ[name]!.reason], name);
    assert.deepEqual([reading.extraction.text, reading.extraction.parts], ['', []], name);
  }
  assert.equal((await read(NOT_READ['not-a-pdf']!.make())).extraction.mediaType, null, 'not a PDF: no type is claimed');
});

test('a whole PDF padded at its end with NUL bytes or blank lines is read; one cut off and then padded is still damaged', async () => {
  const whole = READABLE['three-pages']!();
  const text = (await read(whole)).extraction.text;
  for (const padding of [Buffer.alloc(5_000), Buffer.from('\r\n'.repeat(2_500), 'latin1')]) {
    const padded = await read(Buffer.concat([whole, padding]));
    assert.deepEqual([padded.extraction.state, padded.extraction.text], ['read', text]);
  }
  const cut = await read(Buffer.concat([NOT_READ['cut-off']!.make(), Buffer.alloc(5_000)]));
  assert.deepEqual([cut.extraction.state, cut.extraction.reason], ['not_read', 'damaged']);
});

test('each limit makes the file too large and names itself: its size, its pages, its text', async () => {
  const big = manyPages(40, 60_000);
  assert.ok(big.length > LIMITS.maxPdfBytes && big.length < LIMITS.maxInputBytes);
  const size = await read(big);
  assert.deepEqual([size.extraction.reason, size.extraction.limit], ['too_large', { name: 'maxPdfBytes', allowed: LIMITS.maxPdfBytes, found: big.length }]);

  const pages = await read(sharedPageTree(3));
  assert.deepEqual([pages.extraction.reason, pages.extraction.limit], ['too_large', { name: 'maxPdfPages', allowed: 200, found: 1_000 }]);

  const words = await read(manyPages(30, 5_000));
  assert.deepEqual([words.extraction.reason, words.extraction.limit], ['too_large', { name: 'maxTextChars', allowed: 100_000, found: null }]);
  assert.equal(words.extraction.text, '', 'nothing of a file over a limit is kept');
});

test('hostile PDFs end inside the time limit with the child gone (§12 test 4)', async () => {
  const cases: [string, Uint8Array, string, string | null][] = [
    ['ten million pages', NOT_READ['ten-million-pages']!.make(), 'not_read', 'too_large'],
    ['a page tree that loops', NOT_READ['page-tree-loop']!.make(), 'not_read', 'damaged'],
    ['arrays nested 200,000 deep', nestedPage(200_000), 'not_read', 'no_text'],
    // PDF.js checks the stated count against the last page and counts the pages there are: the one page is read.
    ['a count of ten million over one page', countSaysTenMillion(), 'read', null],
  ];
  for (const [label, bytes, state, reason] of cases) {
    const reading = await read(bytes, { timeMs: 10_000 });
    assert.equal(reading.failure, null, label);
    assert.deepEqual([reading.extraction.state, reading.extraction.reason], [state, reason], label);
    assert.ok(reading.stats!.elapsedMs < 10_000, `${label}: ${reading.stats!.elapsedMs} ms`);
    assert.ok(gone(reading.stats?.pid), label);
  }
  const ten = await read(NOT_READ['ten-million-pages']!.make());
  assert.deepEqual(ten.extraction.limit, { name: 'maxPdfPages', allowed: 200, found: 10_000_000 });
});

test('a page that inflates to gigabytes is stopped at the memory limit (Linux, §12 test 4)', { skip: !LINUX && 'only Linux can hold the child' }, async () => {
  const bytes = inflatingPage(2_048); // about 2 MB that inflate to 2 GB
  const maxPdfBytes = 4 * MB;
  assert.ok(bytes.length < maxPdfBytes, `${bytes.length} bytes`);
  const reading = await read(bytes, { maxPdfBytes });
  assert.ok(reading.failure === 'memory_limit' || reading.failure === null, String(reading.failure));
  assert.deepEqual([reading.extraction.state, reading.extraction.reason], ['not_read', 'stopped']);
  assert.ok((reading.stats!.peakRssBytes ?? 0) < LIMITS.dataMb * MB, String(reading.stats!.peakRssBytes));
  assert.ok(reading.stats!.elapsedMs < LIMITS.timeMs);
  assert.ok(gone(reading.stats?.pid));
});

test('a script, links and an attachment that unpacks large: nothing is run, followed or unpacked', async () => {
  const bytes = scriptsLinksAndAttachment(PORT, 512);
  assert.ok(bytes.length < LIMITS.maxPdfBytes);
  const reading = await read(bytes);
  assert.equal(reading.failure, null);
  assert.deepEqual([reading.extraction.state, reading.extraction.text], ['read', 'A page with a script, links and an attachment, none of which is used.']);
  assert.deepEqual(reading.extraction.leftOut, { embedded_files: 1 }, 'the attachment is counted, by name only');
  assert.equal(connections, 0, 'no address in the file was opened');
  if (reading.stats!.peakRssBytes !== null) assert.ok(reading.stats!.peakRssBytes < 200 * MB, 'the attachment was never unpacked');
});

test('through all of it the API answered at once and its own memory hardly moved', () => {
  assert.ok(loopDelay.max / 1e6 < 500, `the API's event loop was held up ${Math.round(loopDelay.max / 1e6)} ms`);
  const grew = process.memoryUsage.rss() - rssBefore;
  assert.ok(grew < 96 * MB, `the API grew ${Math.round(grew / MB)} MB`);
});
