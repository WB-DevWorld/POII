// ADR-0025 §11 PR 7 and §12 tests 2, 4, 5, 11, 13: the Excel extractor, run as POII runs it, in the reading child, by
// its registered name, on the invented workbooks of office-fixtures.ts. Its rules are tested in
// file-reading-excel.unit.test.ts (with the expected hashes of the workbook's text and map); this proves the child
// runs it: the same answer as the extractor, places worked out from the child's map, each limit of a workbook naming
// itself, hostile workbooks ending inside the time limit with the child gone, and nothing fetched. The child's limits
// are lowered, as the ADR asks for CI; the workbook whose one string fills memory runs only on Linux, where the
// watcher and the kernel limit hold the child.
import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import type { Extraction } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, extractLimits, NODE_RESERVED_MB, type ReadingLimits } from '../src/file-reading/limits.js';
import { OFFICE_MEDIA_TYPES, XLSX_EXTRACTOR } from '../src/file-reading/office-info.js';
import { placeOf } from '../src/file-reading/places.js';
import { EXTRACTORS } from '../src/file-reading/registry.js';
import { readInChild, type ChildReading } from '../src/file-reading/run-child.js';
import { columnName } from '../src/file-reading/sheet-table.js';
import { canonicalMap } from './office-checks.js';
import { contentTypesXml, relsXml, TYPES, WORKBOOK_FIXTURE_SHEETS, workbookFixture, wordFixture, xc, xlsx, xrow } from './office-fixtures.js';
import { makeZip } from './zip-writer.js';

const LINUX = process.platform === 'linux';
const MB = 1024 * 1024;

/** The ADR's limits, lowered so that every case ends in seconds and uses little memory. */
const LIMITS: ReadingLimits = {
  ...DEFAULT_READING_LIMITS,
  maxTextChars: 100_000,
  maxOfficeBytes: 2 * MB,
  maxInputBytes: 4 * MB,
  maxMapBytes: 256 * 1024,
  timeMs: 30_000,
  heapMb: 128,
  rssMb: 256,
  dataMb: 256 + NODE_RESERVED_MB,
  watchMs: 20,
};

const EXCEL = EXTRACTORS[XLSX_EXTRACTOR.name]!;

function read(bytes: Uint8Array, limits: Partial<ReadingLimits> = {}): Promise<ChildReading> {
  return readInChild({ extractor: EXCEL, input: bytes, inputBytes: bytes.length, limits: { ...LIMITS, ...limits } });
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

const inline = (ref: string, text: string) => xc(ref, text, 't="inlineStr"');
const reasonOf = (x: Extraction) => [x.state, x.reason];

const loopDelay = monitorEventLoopDelay({ resolution: 10 });
let rssBefore = 0;
let connections = 0;
const server = createServer(socket => {
  connections++;
  socket.destroy();
});
let remote = '';
/** Linux only: a workbook whose shared strings part is one string of 48 MB, made before the API's memory is measured. */
let bigString: Buffer | null = null;

before(async () => {
  if (LINUX) bigString = xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: [`<t>${'x'.repeat(48 * MB)}</t>`] });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  remote = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rssBefore = process.memoryUsage.rss();
  loopDelay.enable();
});

after(async () => {
  loopDelay.disable();
  await new Promise(resolve => server.close(resolve));
});

test('Excel is registered by name, for the workbook type, with the libraries the child may read', () => {
  assert.deepEqual(EXCEL.mediaTypes, [OFFICE_MEDIA_TYPES.xlsx]);
  assert.deepEqual(Object.keys(EXCEL.libraries).sort(), ['sax', 'yauzl']);
});

test('the invented workbook reads, through the child, exactly as its extractor reads it, sheet by sheet (§12 test 5)', async () => {
  const bytes = workbookFixture();
  const reading = await read(bytes);
  assert.equal(reading.failure, null, String(reading.answerProblem));
  // The same extractor, run here in the test's own process (the API never does), gives the same answer.
  const own = await (await EXCEL.load()).extract(bytes, extractLimits(LIMITS));
  assert.deepEqual(reading.extraction, own);
  assert.equal(canonicalMap(reading.extraction.parts), canonicalMap(own.parts));
  assert.ok(gone(reading.stats?.pid));
  const { extraction } = reading;
  assert.deepEqual([extraction.state, extraction.mediaType], ['read_in_part', OFFICE_MEDIA_TYPES.xlsx]);
  assert.deepEqual(
    extraction.parts.map(p => [p.kind, p.name, extraction.text.slice(p.start, p.end), p.lineRuns, p.hidden]),
    WORKBOOK_FIXTURE_SHEETS.map(s => ['sheet', s.name, s.text, s.lineRuns, s.hidden]),
  );
  assert.deepEqual(extraction.leftOut, { charts: 1, headers_footers: 1 });
});

test('places from the child\'s map: a selection of cells B2:D9 on sheet "Prices" is "sheet Prices, B2:D9" (§12 test 2)', async () => {
  const { extraction } = await read(workbookFixture());
  const prices = extraction.parts[0]!;
  const lines = extraction.text.slice(prices.start, prices.end).split('\n');
  // B2 is the second field of line 2 (row 2); D9 is the last field of line 8 (row 9).
  const lineStart = (n: number) => prices.start + lines.slice(0, n - 1).reduce((sum, line) => sum + line.length + 1, 0);
  const b2 = lineStart(2) + lines[1]!.indexOf('\t') + 1;
  const d9 = lineStart(8) + lines[7]!.length;
  assert.deepEqual(placeOf(extraction, b2, d9), { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' });
});

test('a Word file, a binary workbook, a locked file and a damaged workbook each say why (§12 test 13)', async () => {
  assert.deepEqual(reasonOf((await read(wordFixture())).extraction), ['not_read', 'damaged'], 'a Word file given to the Excel extractor');
  const binary = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/xl/workbook.bin': TYPES.xlsb }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.bin' }]) },
    { name: 'xl/workbook.bin', data: 'binary' },
  ]);
  assert.deepEqual(reasonOf((await read(binary)).extraction), ['not_read', 'type_not_read'], 'a binary workbook is kept, not read');
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  assert.deepEqual(reasonOf((await read(ole)).extraction), ['not_read', 'locked']);
  const outOfOrder = xlsx({ sheets: [{ name: 'S', rows: xrow(2, inline('A2', 'x')) + xrow(1, inline('A1', 'y')) }] });
  const damaged = await read(outOfOrder);
  assert.equal(damaged.failure, null);
  assert.deepEqual([...reasonOf(damaged.extraction), damaged.extraction.text, damaged.extraction.parts], ['not_read', 'damaged', '', []]);
});

test('each limit of a workbook makes it too large through the child and names itself', async () => {
  const limitOf = (bytes: Buffer, limits: Partial<ReadingLimits> = {}) => read(bytes, limits).then(r => r.extraction);

  const sheets = Array.from({ length: 5 }, (_, i) => ({ name: `S${i + 1}`, rows: xrow(1, inline('A1', 'x')) }));
  assert.deepEqual((await limitOf(xlsx({ sheets }), { maxSheets: 3 })).limit, { name: 'maxSheets', allowed: 3, found: 5 });
  const rows = Array.from({ length: 30 }, (_, i) => xrow(i + 1, inline(`A${i + 1}`, 'r'))).join('');
  assert.deepEqual((await limitOf(xlsx({ sheets: [{ name: 'S', rows }] }), { maxRows: 10 })).limit, { name: 'maxRows', allowed: 10, found: null });
  const cells = xrow(1, ...Array.from({ length: 30 }, (_, i) => inline(`${columnName(i + 1)}1`, 'c')));
  const split = xlsx({ sheets: [{ name: 'A', rows: cells }, { name: 'B', rows: cells }] });
  assert.deepEqual((await limitOf(split, { maxCells: 50 })).limit, { name: 'maxCells', allowed: 50, found: null }, 'cells count over all sheets');
  const file = workbookFixture();
  assert.deepEqual((await limitOf(file, { maxOfficeBytes: 1_000 })).limit, { name: 'maxOfficeBytes', allowed: 1_000, found: file.length });
  const words = await limitOf(xlsx({ sheets: [{ name: 'S', rows: '' }], sharedStrings: [`<t>${'w'.repeat(150_000)}</t>`] }));
  assert.deepEqual([words.reason, words.limit, words.text, words.parts], ['too_large', { name: 'maxTextChars', allowed: 100_000, found: null }, '', []]);
});

test('hostile workbooks end inside the time limit with the child gone (§12 test 4)', async () => {
  const declared = 500 * MB;
  const cases: [string, Buffer, string, string | null][] = [
    [
      'a shared strings part that declares 500 MB',
      xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: ['<t>x</t>'], entryChanges: { 'xl/sharedStrings.xml': { declaredSize: declared } } }),
      'too_large', 'maxOfficePartBytes',
    ],
    ['a cell at XFD in every one of 2,000 rows', xlsx({ sheets: [{ name: 'S', rows: Array.from({ length: 2_000 }, (_, i) => xrow(i + 1, inline(`A${i + 1}`, 'a'), inline(`XFD${i + 1}`, 'b'))).join('') }] }), 'too_large', 'maxTextChars'],
    ['a million nested tags', xlsx({ sheets: [{ name: 'S', rows: '' }], entryChanges: { 'xl/worksheets/sheet1.xml': { data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${'<row>'.repeat(1_000_000)}` } } }), 'damaged', null],
  ];
  for (const [label, bytes, reason, limit] of cases) {
    assert.ok(bytes.length < LIMITS.maxOfficeBytes, `${label}: ${bytes.length} bytes`);
    const reading = await read(bytes, { timeMs: 10_000 });
    assert.equal(reading.failure, null, label);
    assert.deepEqual([...reasonOf(reading.extraction), reading.extraction.limit?.name ?? null], ['not_read', reason, limit], label);
    assert.ok(reading.stats!.elapsedMs < 10_000, `${label}: ${reading.stats!.elapsedMs} ms`);
    assert.ok(gone(reading.stats?.pid), label);
  }
});

test('one shared string of 48 MB, under the part limit: not read, inside the time limit, the child gone (Linux, §12 test 4)', { skip: !LINUX && 'only Linux can hold the child' }, async t => {
  const bytes = bigString!;
  assert.ok(bytes.length < LIMITS.maxOfficeBytes, `${bytes.length} bytes`);
  const reading = await read(bytes);
  // Too large (its text passed the limit) or stopped (its memory did first): never read, never cut short.
  assert.equal(reading.extraction.state, 'not_read');
  assert.ok(['too_large', 'stopped'].includes(reading.extraction.reason!), String(reading.extraction.reason));
  assert.equal(reading.extraction.text, '');
  assert.ok((reading.stats!.peakRssBytes ?? 0) < LIMITS.dataMb * MB, String(reading.stats!.peakRssBytes));
  assert.ok(reading.stats!.elapsedMs < LIMITS.timeMs, `${reading.stats!.elapsedMs} ms`);
  assert.ok(gone(reading.stats?.pid));
  t.diagnostic(`48 MB shared string: ${reading.extraction.reason} (${reading.failure ?? 'answered'}), peak ${Math.round((reading.stats!.peakRssBytes ?? 0) / MB)} MB, ${reading.stats!.elapsedMs} ms`);
});

test('a macro workbook linking another workbook at a watched address, with an embedded object: nothing run, fetched or opened (§12 test 11)', async () => {
  const bytes = xlsx({
    mainType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
    sheets: [{ name: 'Rota', rows: xrow(1, inline('A1', 'Watering rota')) }],
    extra: [
      { name: 'xl/vbaProject.bin', data: 'Attribute VB_Name = "NeverRun"', method: 99 },
      { name: 'xl/embeddings/oleObject1.bin', data: 'nested, never opened', method: 99 },
      { name: 'xl/externalLinks/externalLink1.xml', data: '<externalLink/>', method: 99 },
      {
        name: 'xl/externalLinks/_rels/externalLink1.xml.rels',
        data: relsXml([{ id: 'rId1', type: 'externalLinkPath', target: `${remote}/budget.xlsx`, external: true }]),
      },
    ],
  });
  const reading = await read(bytes);
  assert.equal(reading.failure, null);
  assert.deepEqual([reading.extraction.state, reading.extraction.text, reading.extraction.mediaType], ['read', 'Watering rota', OFFICE_MEDIA_TYPES.xlsx]);
  assert.deepEqual(reading.extraction.leftOut, { embedded_files: 1, macros: 1, linked_content: 1 }, 'the file says what it holds');
  assert.equal(connections, 0, 'no address in the file was opened');
});

test('through all of it the API answered at once and its own memory hardly moved', () => {
  assert.ok(loopDelay.max / 1e6 < 500, `the API's event loop was held up ${Math.round(loopDelay.max / 1e6)} ms`);
  const grew = process.memoryUsage.rss() - rssBefore;
  assert.ok(grew < 96 * MB, `the API grew ${Math.round(grew / MB)} MB`);
});
