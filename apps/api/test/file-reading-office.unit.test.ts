// ADR-0025 PR 6: the Word and PowerPoint extractors, the office package reader and places (§12 tests 2, 4, 5, 11
// and 13 for these kinds). Every file here is invented and built by test/office-fixtures.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LEFT_OUT_KINDS, MAX_PART_NAME, type Extraction, type ExtractLimits, type Extractor, type Part } from '../src/file-reading/extractor.js';
import { docxExtractor, extractOffice, pptxExtractor } from '../src/file-reading/office.js';
import { OFFICE_MEDIA_TYPES, relsPartOf, resolveTarget } from '../src/file-reading/office-package.js';
import { INVALID_SPAN, paragraphAt, placeOf } from '../src/file-reading/places.js';
import {
  aRun,
  contentTypesXml,
  docx,
  pptx,
  relsXml,
  shape,
  slidesFixture,
  SLIDES_FIXTURE_PARTS,
  TYPES,
  W_NS,
  WORD_FIXTURE_BLOCKS,
  wordFixture,
  wordWithMacrosFixture,
  XML_HEAD,
} from './office-fixtures.js';
import { makeZip } from './zip-writer.js';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** ADR-0025 §8's defaults, as the reading child passes them (limits.ts of the child process). */
const LIMITS: ExtractLimits = Object.freeze({
  maxTextChars: 20_000_000,
  maxPdfPages: 2_000,
  maxOfficeEntries: 10_000,
  maxOfficePartBytes: 64 * 1024 * 1024,
  maxOfficeUnpackedBytes: 200 * 1024 * 1024,
  maxSheets: 200,
  maxRows: 100_000,
  maxCells: 500_000,
  maxSlides: 2_000,
});
const limits = (overrides: Partial<ExtractLimits>): ExtractLimits => ({ ...LIMITS, ...overrides });
const extractDocx = (bytes: Uint8Array, given = LIMITS) => docxExtractor.extract(bytes, given);
const extractPptx = (bytes: Uint8Array, given = LIMITS) => pptxExtractor.extract(bytes, given);

/** The map in one fixed form, field by field, for the expected hashes. */
const canonicalMap = (parts: readonly Part[]) =>
  JSON.stringify(parts.map(p => [p.kind, p.number, p.name, p.level, p.start, p.end, p.state, p.lineRuns, p.hidden]));

/**
 * The rules the reading child checks of every answer (checkExtraction, ADR-0025 PR 2), restated so these tests stand on
 * their own until the branches are stacked: exact keys, offsets in range, the map in order of start, pages, sheets,
 * slides and notes never overlapping, headings numbered as the paragraph they are, names of 1 to MAX_PART_NAME
 * characters, no NUL or lone surrogate, states that go with their reason.
 */
function assertWellFormed(result: Extraction) {
  assert.deepEqual(Object.keys(result).sort(), ['leftOut', 'limit', 'mediaType', 'parts', 'reason', 'state', 'stated', 'text']);
  for (const [kind, count] of Object.entries(result.leftOut)) {
    assert.ok((LEFT_OUT_KINDS as readonly string[]).includes(kind) && Number.isSafeInteger(count) && count! >= 1, `left out: ${kind}`);
  }
  for (const value of Object.values(result.stated)) assert.ok(value === null || (value.length >= 1 && value.length <= MAX_PART_NAME));
  assert.ok(!/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(result.text), 'storable text');
  assert.equal(result.state === 'not_read', result.reason !== null);
  let spanEnd = 0;
  let previousStart = 0;
  for (const [i, part] of result.parts.entries()) {
    assert.deepEqual(Object.keys(part).sort(), ['end', 'hidden', 'kind', 'level', 'lineRuns', 'name', 'number', 'start', 'state']);
    assert.ok(Number.isSafeInteger(part.number) && part.number >= 1, `part ${i} numbered`);
    assert.ok(0 <= part.start && part.start <= part.end && part.end <= result.text.length, `part ${i} in range`);
    assert.ok(part.start >= previousStart, `part ${i} in order of start`);
    previousStart = part.start;
    assert.equal(part.state === 'read', part.end > part.start);
    assert.equal(part.hidden && part.kind !== 'sheet', false);
    assert.equal(part.name !== null, part.kind === 'sheet' || part.kind === 'heading');
    if (part.name !== null) assert.ok(part.name.length >= 1 && part.name.length <= MAX_PART_NAME);
    if (part.kind === 'heading') {
      assert.equal(part.state, 'read');
      assert.equal(part.number, paragraphAt(result.text, part.start), 'a heading is numbered as the paragraph it is');
    } else {
      assert.ok(part.start >= spanEnd, `part ${i} does not overlap the one before`);
      spanEnd = part.end;
    }
  }
}

// --- Word ----------------------------------------------------------------------------------------------------

test('Word: the fixture reads block by block, body then footnotes then comments, with its headings in the map', async () => {
  const result = await extractDocx(wordFixture());
  assert.equal(result.state, 'read');
  assert.equal(result.reason, null);
  assert.equal(result.limit, null);
  assert.equal(result.mediaType, OFFICE_MEDIA_TYPES.docx);
  assert.equal(result.text, WORD_FIXTURE_BLOCKS.join('\n\n'));
  assertWellFormed(result);

  const at = (words: string) => result.text.indexOf(words);
  assert.deepEqual(
    result.parts.map(h => [h.kind, h.number, h.name, h.level, result.text.slice(h.start, h.end)]),
    [
      ['heading', 1, 'Spring planting', 1, 'Spring planting'],
      ['heading', 5, 'Plot prices', 2, 'Plot prices'],
      ['heading', 11, 'Contacts', 1, 'Contacts'],
    ],
  );
  assert.ok(result.text.endsWith('\n\n Members only.\n\nCheck the price with the treasurer.'), 'footnotes, then comments, after the body');
  assert.deepEqual(result.stated, { title: 'Spring notes', author: 'Society secretary', created: '2026-03-01T09:00:00.000Z', modified: '2026-03-02T10:30:00.000Z' });

  // Not read: the tracked deletion, the form field's typed value, the field code, the header, the VML copy.
  for (const absent of ['exclude water', 'typed into the form', 'HYPERLINK', 'example.invalid', 'Allotment society']) {
    assert.equal(at(absent), -1, `${absent} is not read`);
  }
  assert.equal(result.text.split('Notice board').length, 2, 'the text box is read once, not twice');
  assert.deepEqual(result.leftOut, { pictures: 1, headers_footers: 1, tracked_deletions: 1, form_fields: 1 });
});

test('Word: no blank line inside a block, so "paragraph N" can be counted from the text', async () => {
  const result = await extractDocx(wordFixture());
  for (const block of result.text.split('\n\n')) {
    assert.ok(block.length > 0 && !block.startsWith('\n') && !block.endsWith('\n'), JSON.stringify(block));
  }
});

test('places: a Word passage is "paragraph N, under its heading" (§3, §12 test 2)', async () => {
  const result = await extractDocx(wordFixture());
  const layer = { mediaType: result.mediaType, text: result.text, parts: result.parts };
  const spanOf = (words: string, length = words.length) => [result.text.indexOf(words), result.text.indexOf(words) + length] as const;

  assert.deepEqual(placeOf(layer, ...spanOf('Bring gloves')), { kind: 'paragraph', from: 3, to: 3, heading: 'Spring planting' });
  assert.deepEqual(placeOf(layer, ...spanOf('A\t10 m²')), { kind: 'paragraph', from: 7, to: 7, heading: 'Plot prices' });
  // From the second paragraph into the fourth, starting on the blank line before it.
  const [s] = spanOf('The society');
  const [, e] = spanOf('Bring seeds');
  assert.deepEqual(placeOf(layer, s - 2, e), { kind: 'paragraph', from: 2, to: 4, heading: 'Spring planting' });
  assert.deepEqual(placeOf(layer, ...spanOf('Spring')), { kind: 'paragraph', from: 1, to: 1, heading: 'Spring planting' });
  // The footnotes and comments are counted on from the body (the map has no kind for them yet).
  assert.deepEqual(placeOf(layer, ...spanOf('Members only.')), { kind: 'paragraph', from: 20, to: 20, heading: 'Contacts' });
  // Only separators: no place.
  const [sep] = spanOf('\n\n');
  assert.equal(placeOf(layer, sep, sep + 2), null);
  // A text source has no place.
  assert.equal(placeOf({ mediaType: 'text/plain', text: 'a\n\nb', parts: [] }, 0, 1), null);
});

test('Word: headings are found by style name, "based on", and outline level, not by a style id in English', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="A"><w:name w:val="A"/><w:basedOn w:val="B"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="B"><w:name w:val="B"/><w:basedOn w:val="A"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Deep"><w:name w:val="Deep"/><w:pPr><w:outlineLvl w:val="8"/></w:pPr></w:style>';
  const body = ['berschrift1', 'A', 'Deep', 'Missing'].map(id => `<w:p><w:pPr><w:pStyle w:val="${id}"/></w:pPr><w:r><w:t>${id} words</w:t></w:r></w:p>`).join('');
  const result = await extractDocx(docx({ body, styles }));
  assert.deepEqual(
    result.parts.map(p => [p.kind, p.number, p.name, p.level]),
    [
      ['heading', 1, 'berschrift1 words', 1],
      ['heading', 3, 'Deep words', 9],
    ],
  );
});

test('Word: a part in UTF-16 is read; strict OOXML namespaces are read like transitional ones', async () => {
  const xml = `<?xml version="1.0" encoding="UTF-16" standalone="yes"?>\n<w:document xmlns:w="${W_NS}"><w:body>${para('Sixteen bits: Ω')}</w:body></w:document>`;
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]);
  assert.equal((await extractDocx(docx({ body: '', documentBytes: utf16 }))).text, 'Sixteen bits: Ω');

  const strictW = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
  const strict = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: '/word/document.xml' }], 'http://purl.oclc.org/ooxml/officeDocument/relationships/') },
    { name: 'word/document.xml', data: `${XML_HEAD}<w:document xmlns:w="${strictW}"><w:body>${para('Strict and plain')}</w:body></w:document>` },
  ]);
  assert.equal((await extractDocx(strict)).text, 'Strict and plain');
});

test('Word: invisible control characters are dropped and broken surrogate pairs replaced; nothing else changes', async () => {
  const result = await extractDocx(docx({ body: para('bell\u0007 and tab-free &amp; &lt;kept&gt; &#x1F331;') }));
  assert.equal(result.text, 'bell and tab-free & <kept> \u{1F331}');
  const lone = await extractDocx(docx({ body: para('half &#xD800; pair') }));
  // sax refuses a character reference that is not an XML character, so the part is damaged.
  assert.equal(lone.reason, 'damaged');
});

// --- PowerPoint -----------------------------------------------------------------------------------------------

test('PowerPoint: slides in the slide list order, notes after their slide, a hidden picture slide "read in part"', async () => {
  const result = await extractPptx(slidesFixture());
  assert.equal(result.mediaType, OFFICE_MEDIA_TYPES.pptx);
  assert.equal(result.state, 'read_in_part');
  assertWellFormed(result);
  assert.deepEqual(
    result.parts.map(p => ({ kind: p.kind, number: p.number, text: result.text.slice(p.start, p.end) })),
    SLIDES_FIXTURE_PARTS.map(p => ({ ...p })),
  );
  assert.deepEqual(
    result.parts.map(p => p.state),
    ['read', 'read', 'read', 'no_text'],
  );
  assert.equal(result.text, SLIDES_FIXTURE_PARTS.map(p => p.text).filter(Boolean).join('\n\n'));
  assert.deepEqual(result.leftOut, { pictures: 1 });
  assert.deepEqual(result.stated, { title: null, author: null, created: null, modified: null });
  assert.ok(!result.text.includes('\n2\n') && !result.text.endsWith('2'), 'the notes page slide number is not read');
});

test('PowerPoint: a presentation of pictures only lists its slides, each with no text', async () => {
  const result = await extractPptx(pptx([{ shapes: '' }, { shapes: shape(2, ['<a:endParaRPr/>']) }]));
  assert.equal(result.state, 'not_read');
  assert.equal(result.reason, 'no_text');
  assert.deepEqual(result.parts.map(p => [p.kind, p.number, p.start, p.end, p.state]), [
    ['slide', 1, 0, 0, 'no_text'],
    ['slide', 2, 0, 0, 'no_text'],
  ]);
  assertWellFormed(result);
});

test('places: a PowerPoint passage is "slide N" or "slide N, notes", and may run over several slides (§3)', async () => {
  const result = await extractPptx(slidesFixture());
  const layer = { mediaType: result.mediaType, text: result.text, parts: result.parts };
  const at = (words: string) => result.text.indexOf(words);
  assert.deepEqual(placeOf(layer, at('Village'), at('Village') + 7), { kind: 'slide', from: 1, to: 1, notes: false });
  assert.deepEqual(placeOf(layer, at('tea rota'), at('tea rota') + 8), { kind: 'slide', from: 2, to: 2, notes: true });
  assert.deepEqual(placeOf(layer, at('Village'), at('What to') + 4), { kind: 'slide', from: 1, to: 2, notes: false });
  assert.deepEqual(placeOf(layer, at('Map on'), at('tea rota') + 3), { kind: 'slide', from: 2, to: 2, notes: false });
  assert.notEqual(placeOf(layer, 0, result.text.length), INVALID_SPAN);
});

test('PowerPoint: more slides than the limit is too large, before any slide is read', async () => {
  const slides = Array.from({ length: 5 }, (_, i) => ({ shapes: shape(2, [aRun(`Slide ${i}`)]) }));
  const result = await extractPptx(pptx(slides), limits({ maxSlides: 4 }));
  assert.equal(result.reason, 'too_large');
  assert.deepEqual(result.limit, { name: 'maxSlides', allowed: 4, found: 5 });
});

// --- Recognition by content, and states ----------------------------------------------------------------------

test('recognition: the content decides the kind, never the name; a reader of one kind calls another kind damaged', async () => {
  assert.equal((await extractOffice(slidesFixture(), LIMITS)).mediaType, OFFICE_MEDIA_TYPES.pptx);
  assert.equal((await extractOffice(wordFixture(), LIMITS)).mediaType, OFFICE_MEDIA_TYPES.docx);
  const wrong = await extractDocx(slidesFixture());
  assert.equal(wrong.state, 'not_read');
  assert.equal(wrong.reason, 'damaged');
  // Until the Excel extractor lands (PR 7) a workbook is kept, not read; a binary workbook is never read.
  const workbook = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/xl/workbook.xml': TYPES.xlsx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]) },
    { name: 'xl/workbook.xml', data: `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>` },
  ]);
  assert.equal((await extractOffice(workbook, LIMITS)).reason, 'type_not_read');
  const binary = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/xl/workbook.bin': TYPES.xlsb }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.bin' }]) },
    { name: 'xl/workbook.bin', data: 'binary' },
  ]);
  const xlsb = await extractOffice(binary, LIMITS);
  assert.equal(xlsb.reason, 'type_not_read');
  assert.equal(xlsb.mediaType, null);
});

test('password and damage (§12 test 13): a locked office file, an encrypted entry and a cut-off file each end with their reason', async () => {
  // A password-protected OOXML file is an OLE compound file, like the old formats.
  const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
  for (const result of [await extractOffice(ole, LIMITS), await extractDocx(ole)]) {
    assert.equal(result.state, 'not_read');
    assert.equal(result.reason, 'locked');
    assert.equal(result.text, '');
    assert.deepEqual(result.parts, []);
  }
  const encrypted = docx({ body: para('x'), extra: [{ name: 'word/secret.xml', data: 'x', deflate: true, encrypted: true }] });
  assert.equal((await extractDocx(encrypted)).reason, 'locked');

  const whole = wordFixture();
  for (const cut of [whole.subarray(0, Math.floor(whole.length / 2)), whole.subarray(0, whole.length - 10), Buffer.from('not a zip at all')]) {
    assert.equal((await extractDocx(cut)).reason, 'damaged');
  }
  const noTypes = makeZip([{ name: 'word/document.xml', data: `${XML_HEAD}<w:document xmlns:w="${W_NS}"/>` }]);
  assert.equal((await extractDocx(noTypes)).reason, 'damaged');
  const plainArchive = makeZip([{ name: 'notes.txt', data: 'just an archive' }]);
  assert.equal((await extractOffice(plainArchive, LIMITS)).reason, 'damaged');
  const twice = docx({ body: para('x'), extra: [{ name: 'WORD/DOCUMENT.XML', data: 'other' }] });
  assert.equal((await extractDocx(twice)).reason, 'damaged', 'two entries with one name');
  const badUtf8 = docx({ body: '', documentBytes: Buffer.concat([Buffer.from(`${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>`), Buffer.from([0xc3, 0x28]), Buffer.from('</w:t></w:r></w:p></w:body></w:document>')]) });
  assert.equal((await extractDocx(badUtf8)).reason, 'damaged');
  const unknownEntity = docx({ body: para('a&nbsp;b') });
  assert.equal((await extractDocx(unknownEntity)).reason, 'damaged');
});

test('a file with no text at all is "not read: no text in it"', async () => {
  const result = await extractDocx(docx({ body: '<w:p/><w:p><w:r><w:t xml:space="preserve">   </w:t></w:r></w:p>' }));
  assert.equal(result.state, 'not_read');
  assert.equal(result.reason, 'no_text');
  assert.equal(result.text, '');
  assert.deepEqual(result.parts, []);
});

// --- Hostile files (§12 test 4, with the limits lowered as in CI) -------------------------------------------

test('hostile: a part that declares gigabytes is refused before a byte is unpacked', async () => {
  const claimed = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
    { name: 'word/document.xml', data: 'tiny', deflate: true, declaredSize: 3_000_000_000 },
  ]);
  const result = await extractDocx(claimed);
  assert.equal(result.reason, 'too_large');
  assert.deepEqual(result.limit, { name: 'maxOfficePartBytes', allowed: LIMITS.maxOfficePartBytes, found: 3_000_000_000 });
});

test('hostile: a part that declares a small size and unpacks large is stopped as it unpacks', async () => {
  const large = `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>${'a'.repeat(8 * 1024 * 1024)}</w:t></w:r></w:p></w:body></w:document>`;
  const lying = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
    { name: 'word/document.xml', data: large, deflate: true, declaredSize: 4096 },
  ]);
  assert.ok(lying.length < 100_000, 'the file itself is small');
  const result = await extractDocx(lying);
  assert.equal(result.state, 'not_read');
  assert.equal(result.reason, 'damaged');
});

test('hostile: an entity bomb in a DOCTYPE, a million nested tags, one enormous text', async () => {
  const lol = `<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i ? 'b'.repeat(i) : 'a'};`.repeat(10)}">`).join('')}]>`;
  const entityBomb = docx({ body: '', documentBytes: `${XML_HEAD}${lol}<w:document xmlns:w="${W_NS}"><w:body>${para('&bbbbbbbbb;')}</w:body></w:document>` });
  assert.equal((await extractDocx(entityBomb)).reason, 'damaged');

  const nested = docx({ body: '', documentBytes: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${'<w:sdt>'.repeat(1_000_000)}` });
  const started = Date.now();
  assert.equal((await extractDocx(nested)).reason, 'damaged');
  assert.ok(Date.now() - started < 10_000, 'stopped at the depth limit, not at the end of the part');

  const enormous = docx({ body: para('x'.repeat(3_000_000)) });
  const result = await extractDocx(enormous, limits({ maxTextChars: 1_000_000 }));
  assert.equal(result.reason, 'too_large');
  assert.deepEqual(result.limit, { name: 'maxTextChars', allowed: 1_000_000, found: null });
});

test('hostile: the entry count and the unpacked total each have a limit (the file size is the reading child\'s)', async () => {
  const many = docx({ body: para('x'), extra: Array.from({ length: 30 }, (_, i) => ({ name: `word/media/image${i}.png`, data: 'p' })) });
  assert.deepEqual((await extractDocx(many, limits({ maxOfficeEntries: 20 }))).limit, { name: 'maxOfficeEntries', allowed: 20, found: 34 });
  const big = docx({ body: para('y'.repeat(50_000)) });
  const result = await extractDocx(big, limits({ maxOfficeUnpackedBytes: 20_000 }));
  assert.equal(result.reason, 'too_large');
  assert.equal(result.limit?.name, 'maxOfficeUnpackedBytes');
});

// --- Macros, links and nested files (§12 test 11) -----------------------------------------------------------

test('macros, a remote template, a linked picture and an embedded workbook: read with nothing run, fetched or opened', async t => {
  const fetches = mock.method(globalThis, 'fetch', async () => {
    throw new Error('no network');
  });
  const connects = mock.method(net.Socket.prototype, 'connect', function () {
    throw new Error('no network');
  });
  const lookups = mock.method(dns, 'lookup', () => {
    throw new Error('no network');
  });
  t.after(() => mock.restoreAll());

  const result = await extractOffice(wordWithMacrosFixture(), LIMITS);
  // The macro project and the embedded workbook are stored with a compression method nobody reads: had either been
  // opened, the whole file would be damaged.
  assert.equal(result.state, 'read');
  assert.equal(result.text, 'Planting rota for the season.');
  assert.equal(result.mediaType, OFFICE_MEDIA_TYPES.docx, 'a .docm is recorded as its plain twin');
  // The remote template and the linked picture are counted inside (never fetched), but the interface has no kind for
  // them yet.
  assert.deepEqual(result.leftOut, { embedded_files: 1, macros: 1 });
  assert.equal(fetches.mock.callCount(), 0);
  assert.equal(connects.mock.callCount(), 0);
  assert.equal(lookups.mock.callCount(), 0);
});

test('the extractors import nothing that could reach the network, run a program or touch the disk', () => {
  const folder = fileURLToPath(new URL('../src/file-reading/', import.meta.url));
  const allowed = new Set(['sax', 'yauzl']);
  for (const file of readdirSync(folder).filter(f => f.endsWith('.ts'))) {
    const source = readFileSync(join(folder, file), 'utf8');
    for (const [statement, specifier] of source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      const typeOnly = /^\s*import\s+type\s/.test(statement);
      assert.ok(specifier!.startsWith('./') || allowed.has(specifier!) || typeOnly, `${file} imports ${specifier}`);
    }
    assert.ok(!/\bimport\(|\brequire\(/.test(source), `${file} loads nothing at run time`);
  }
});

// --- Same bytes, same extractor, same text (§5, §12 test 5) -------------------------------------------------

// The SHA-256 of the text layer and of the map (canonicalMap) each fixture gives. A change to either, from the
// extractor's code or from a library update, fails here until the extractor's version is raised and these are
// reviewed and replaced.
const EXTRACTORS: Record<string, Extractor> = { 'poii.docx-text': docxExtractor, 'poii.pptx-text': pptxExtractor };
const EXPECTED: Record<string, { extractor: string; version: number; text: string; map: string; build: () => Buffer }> = {
  word: {
    extractor: 'poii.docx-text',
    version: 1,
    text: '423e84e67be94bc9903484c9ee29ec75e8eacc4cbfc926d1f5390efdc02f9d5f',
    map: 'bcbb1b6f4a4a16144bf384259bf8a69e64a3dd0c762c049caf13d7c674cf25b6',
    build: wordFixture,
  },
  wordWithMacros: {
    extractor: 'poii.docx-text',
    version: 1,
    text: '7e6470c766da9dccb04e72558a94ee0d88aa93faee560f1011e82d69b0a8c989',
    map: '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
    build: wordWithMacrosFixture,
  },
  slides: {
    extractor: 'poii.pptx-text',
    version: 1,
    text: '2157f7114a2c3098af47e33524a71fc77bcb9ca039bfef780460d6e85e353e88',
    map: 'e1f6751e9fc4b963c1ee262539f480c0bdcbfc567301e37c2f5c53d8ceb66b2a',
    build: slidesFixture,
  },
};

test('same bytes, same extractor version: the same text and the same map, to the hash', async () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const bytes = expected.build();
    const extractor = EXTRACTORS[expected.extractor]!;
    const first = await extractor.extract(bytes, LIMITS);
    const second = await extractor.extract(Buffer.from(bytes), LIMITS);
    assert.equal(second.text, first.text);
    assert.equal(canonicalMap(second.parts), canonicalMap(first.parts));
    assert.equal(extractor.version, expected.version, `${name}: the version changed; review the new text and map, then update the hashes`);
    assert.deepEqual(
      { text: sha256(first.text), map: sha256(canonicalMap(first.parts)) },
      { text: expected.text, map: expected.map },
      `${name}: the text or the map changed; raise the extractor's version and review the new result`,
    );
  }
});

test('the library versions an extractor records are the ones installed', () => {
  const require = createRequire(import.meta.url);
  const installed = (name: string) => (require(`${name}/package.json`) as { version: string }).version;
  for (const info of Object.values(EXTRACTORS)) {
    for (const [library, version] of Object.entries(info.libraries)) assert.equal(installed(library), version, `${info.name} records ${library} ${version}`);
  }
});

// --- The package's own paths ---------------------------------------------------------------------------------

test('package paths: relationship targets resolve inside the package and never leave it', () => {
  assert.equal(relsPartOf(''), '_rels/.rels');
  assert.equal(relsPartOf('word/document.xml'), 'word/_rels/document.xml.rels');
  assert.equal(relsPartOf('/ppt/slides/slide1.xml'), 'ppt/slides/_rels/slide1.xml.rels');
  assert.equal(resolveTarget('', 'word/document.xml'), 'word/document.xml');
  assert.equal(resolveTarget('ppt/slides/slide1.xml', '../notesSlides/notesSlide1.xml'), 'ppt/notesslides/notesslide1.xml');
  assert.equal(resolveTarget('word/document.xml', '/word/Media/Image%201.png'), 'word/media/image 1.png');
  assert.equal(resolveTarget('word/document.xml', '../../../outside.xml'), null);
  assert.equal(resolveTarget('word/document.xml', '%E0%A4%A'), null);
});
