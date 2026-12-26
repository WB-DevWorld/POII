// ADR-0025 §11 PR 6 and §12 tests 4, 5, 11, 13: the Word and PowerPoint extractors, run as POII runs them, in the
// reading child, by their registered names, on the invented files of office-fixtures.ts. Their rules are tested in
// file-reading-office.unit.test.ts (with the expected hashes of each fixture's text and map); this proves the child
// runs them: locked down, allowed to read only its own code, sax and yauzl, giving the same answer as the extractor,
// with each limit of an office file naming itself, hostile files ending inside the time limit with the child gone,
// and nothing fetched. The child's limits are lowered, as the ADR asks for CI; the file whose text fills memory runs
// only on Linux, where the watcher and the kernel limit hold the child.
import assert from 'node:assert/strict';
import { createServer, type AddressInfo } from 'node:net';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import type { Extraction } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, extractLimits, NODE_RESERVED_MB, type ReadingLimits } from '../src/file-reading/limits.js';
import { DOCX_EXTRACTOR, OFFICE_MEDIA_TYPES, PPTX_EXTRACTOR } from '../src/file-reading/office-info.js';
import { EXTRACTORS } from '../src/file-reading/registry.js';
import { packageDirs, readInChild, type ChildReading } from '../src/file-reading/run-child.js';
import { canonicalMap } from './office-checks.js';
import {
  aRun, contentTypesXml, docx, pptx, relsXml, shape, slidesFixture, SLIDES_FIXTURE_PARTS, TYPES, W_NS, WORD_FIXTURE_BLOCKS, wordFixture,
  wordWithMacrosFixture, XML_HEAD,
} from './office-fixtures.js';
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

const WORD = EXTRACTORS[DOCX_EXTRACTOR.name]!;
const SLIDES = EXTRACTORS[PPTX_EXTRACTOR.name]!;

function read(extractor: typeof WORD, bytes: Uint8Array, limits: Partial<ReadingLimits> = {}): Promise<ChildReading> {
  return readInChild({ extractor, input: bytes, inputBytes: bytes.length, limits: { ...LIMITS, ...limits } });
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

const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const reasonOf = (x: Extraction) => [x.state, x.reason];

const loopDelay = monitorEventLoopDelay({ resolution: 10 });
let rssBefore = 0;
let connections = 0;
const server = createServer(socket => {
  connections++;
  socket.destroy();
});
let remote = '';
/** Linux only: a Word file whose one paragraph is 48 MB of text, made before the API's memory is first measured. */
let bigParagraph: Buffer | null = null;

before(async () => {
  if (LINUX) bigParagraph = docx({ body: '', documentBytes: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${para('a'.repeat(48 * MB))}</w:body></w:document>` });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  remote = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  rssBefore = process.memoryUsage.rss();
  loopDelay.enable();
});

after(async () => {
  loopDelay.disable();
  await new Promise(resolve => server.close(resolve));
});

test('Word and PowerPoint are registered by name; the child may read sax, yauzl and what yauzl needs, and nothing else', () => {
  assert.deepEqual(WORD.mediaTypes, [OFFICE_MEDIA_TYPES.docx]);
  assert.deepEqual(SLIDES.mediaTypes, [OFFICE_MEDIA_TYPES.pptx]);
  for (const entry of [WORD, SLIDES]) assert.deepEqual(Object.keys(entry.libraries).sort(), ['sax', 'yauzl']);
  const names = new Set(packageDirs(['sax', 'yauzl']).map(dir => dir.replace(/\\/g, '/').split('/node_modules/').at(-1)));
  assert.deepEqual([...names].sort(), ['pend', 'sax', 'yauzl']);
});

test('each invented file reads, through the child, exactly as its extractor reads it (§12 test 5)', async () => {
  const cases: [string, typeof WORD, () => Buffer][] = [
    ['word', WORD, wordFixture], ['word with macros', WORD, () => wordWithMacrosFixture(remote)], ['slides', SLIDES, slidesFixture],
  ];
  for (const [name, entry, make] of cases) {
    const bytes = make();
    const reading = await read(entry, bytes);
    assert.equal(reading.failure, null, `${name}: ${reading.answerProblem}`);
    // The same extractor, run here in the test's own process (the API never does), gives the same answer.
    const own = await (await entry.load()).extract(bytes, extractLimits(LIMITS));
    assert.deepEqual(reading.extraction, own, name);
    assert.equal(canonicalMap(reading.extraction.parts), canonicalMap(own.parts), name);
    assert.ok(gone(reading.stats?.pid), name);
  }
  const word = (await read(WORD, wordFixture())).extraction;
  assert.deepEqual([word.state, word.mediaType, word.text], ['read', OFFICE_MEDIA_TYPES.docx, WORD_FIXTURE_BLOCKS.join('\n\n')]);
  const slides = (await read(SLIDES, slidesFixture())).extraction;
  assert.equal(slides.state, 'read_in_part', 'a slide with no text');
  assert.deepEqual(slides.parts.map(p => [p.kind, p.number, slides.text.slice(p.start, p.end)]), SLIDES_FIXTURE_PARTS.map(p => [p.kind, p.number, p.text]));
});

test('a file of the other kind is damaged; a locked file, an encrypted entry and a cut-off file say why (§12 test 13)', async () => {
  assert.deepEqual(reasonOf((await read(WORD, slidesFixture())).extraction), ['not_read', 'damaged'], 'slides given to the Word extractor');
  assert.deepEqual(reasonOf((await read(SLIDES, wordFixture())).extraction), ['not_read', 'damaged'], 'a Word file given to the PowerPoint extractor');
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  assert.deepEqual(reasonOf((await read(WORD, ole)).extraction), ['not_read', 'locked']);
  assert.deepEqual(reasonOf((await read(SLIDES, ole)).extraction), ['not_read', 'locked']);
  const encrypted = docx({ body: para('x'), extra: [{ name: 'word/secret.xml', data: 'x', deflate: true, encrypted: true }] });
  assert.deepEqual(reasonOf((await read(WORD, encrypted)).extraction), ['not_read', 'locked']);
  const whole = wordFixture();
  const cut = await read(WORD, whole.subarray(0, Math.floor(whole.length / 2)));
  assert.equal(cut.failure, null);
  assert.deepEqual([...reasonOf(cut.extraction), cut.extraction.text, cut.extraction.parts], ['not_read', 'damaged', '', []]);
});

test('each limit of an office file makes it too large through the child and names itself', async () => {
  const sized = (bytes: Buffer, limits: Partial<ReadingLimits>, entry = WORD) => read(entry, bytes, limits).then(r => r.extraction);

  const file = wordFixture();
  assert.deepEqual((await sized(file, { maxOfficeBytes: 1_000 })).limit, { name: 'maxOfficeBytes', allowed: 1_000, found: file.length });
  const many = docx({ body: para('x'), extra: Array.from({ length: 30 }, (_, i) => ({ name: `word/media/image${i}.png`, data: 'p' })) });
  assert.deepEqual((await sized(many, { maxOfficeEntries: 20 })).limit, { name: 'maxOfficeEntries', allowed: 20, found: 34 });
  const part = docx({ body: para('y'.repeat(50_000)) });
  const onePart = await sized(part, { maxOfficePartBytes: 20_000 });
  assert.deepEqual([onePart.reason, onePart.limit?.name], ['too_large', 'maxOfficePartBytes']);
  const together = await sized(part, { maxOfficeUnpackedBytes: 20_000 });
  assert.deepEqual([together.reason, together.limit?.name], ['too_large', 'maxOfficeUnpackedBytes']);
  const words = await sized(docx({ body: para('z'.repeat(150_000)) }), {});
  assert.deepEqual([words.reason, words.limit], ['too_large', { name: 'maxTextChars', allowed: 100_000, found: null }]);
  const slides = pptx(Array.from({ length: 5 }, (_, i) => ({ shapes: shape(2, [aRun(`Slide ${i}`)]) })));
  assert.deepEqual((await sized(slides, { maxSlides: 4 }, SLIDES)).limit, { name: 'maxSlides', allowed: 4, found: 5 });
  for (const x of [onePart, together, words]) assert.deepEqual([x.text, x.parts], ['', []], 'nothing of a file over a limit is kept');
});

test('hostile office files end inside the time limit with the child gone (§12 test 4)', async () => {
  const lol = `<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i ? 'b'.repeat(i) : 'a'};`.repeat(10)}">`).join('')}]>`;
  const declaresGigabytes = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
    { name: 'word/document.xml', data: 'tiny', deflate: true, declaredSize: 3_000_000_000 },
  ]);
  const large = `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>${'a'.repeat(8 * MB)}</w:t></w:r></w:p></w:body></w:document>`;
  const unpacksLarge = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
    { name: 'word/document.xml', data: large, deflate: true, declaredSize: 4096 },
  ]);
  const cases: [string, Buffer, string][] = [
    ['a part that declares 3 GB', declaresGigabytes, 'too_large'],
    ['a part that declares 4 KB and unpacks to 8 MB', unpacksLarge, 'damaged'],
    ['an entity bomb in a DOCTYPE', docx({ body: '', documentBytes: `${XML_HEAD}${lol}<w:document xmlns:w="${W_NS}"><w:body>${para('&bbbbbbbbb;')}</w:body></w:document>` }), 'damaged'],
    ['a million nested tags', docx({ body: '', documentBytes: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${'<w:sdt>'.repeat(1_000_000)}` }), 'damaged'],
  ];
  for (const [label, bytes, reason] of cases) {
    assert.ok(bytes.length < LIMITS.maxOfficeBytes, `${label}: ${bytes.length} bytes`);
    const reading = await read(WORD, bytes, { timeMs: 10_000 });
    assert.equal(reading.failure, null, label);
    assert.deepEqual(reasonOf(reading.extraction), ['not_read', reason], label);
    assert.ok(reading.stats!.elapsedMs < 10_000, `${label}: ${reading.stats!.elapsedMs} ms`);
    assert.ok(gone(reading.stats?.pid), label);
  }
});

test('one paragraph of 48 MB, under the part limit: not read, inside the time limit, the child gone (Linux, §12 test 4)', { skip: !LINUX && 'only Linux can hold the child' }, async t => {
  const bytes = bigParagraph!;
  assert.ok(bytes.length < LIMITS.maxOfficeBytes, `${bytes.length} bytes`);
  const reading = await read(WORD, bytes);
  // Too large (its text passed the limit) or stopped (its memory did first): never read, never cut short.
  assert.equal(reading.extraction.state, 'not_read');
  assert.ok(['too_large', 'stopped'].includes(reading.extraction.reason!), String(reading.extraction.reason));
  assert.equal(reading.extraction.text, '');
  assert.ok((reading.stats!.peakRssBytes ?? 0) < LIMITS.dataMb * MB, String(reading.stats!.peakRssBytes));
  assert.ok(reading.stats!.elapsedMs < LIMITS.timeMs, `${reading.stats!.elapsedMs} ms`);
  assert.ok(gone(reading.stats?.pid));
  t.diagnostic(`48 MB paragraph: ${reading.extraction.reason} (${reading.failure ?? 'answered'}), peak ${Math.round((reading.stats!.peakRssBytes ?? 0) / MB)} MB, ${reading.stats!.elapsedMs} ms`);
});

test('macros, a remote template and a linked picture at a watched address, an embedded workbook: nothing run, fetched or opened (§12 test 11)', async () => {
  const reading = await read(WORD, wordWithMacrosFixture(remote));
  assert.equal(reading.failure, null);
  assert.deepEqual([reading.extraction.state, reading.extraction.text], ['read', 'Planting rota for the season.']);
  assert.deepEqual(reading.extraction.leftOut, { embedded_files: 1, macros: 1, linked_content: 2 }, 'the file says what it holds');
  assert.equal(connections, 0, 'no address in the file was opened');
});

test('through all of it the API answered at once and its own memory hardly moved', () => {
  assert.ok(loopDelay.max / 1e6 < 500, `the API's event loop was held up ${Math.round(loopDelay.max / 1e6)} ms`);
  const grew = process.memoryUsage.rss() - rssBefore;
  assert.ok(grew < 96 * MB, `the API grew ${Math.round(grew / MB)} MB`);
});
