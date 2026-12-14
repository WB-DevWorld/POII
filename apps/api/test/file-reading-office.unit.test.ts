// ADR-0025 PR 6: the Word and PowerPoint extractors, the office package reader and places (§12 tests 2, 4, 5, 11
// and 13 for these kinds). Every file here is invented and built by test/office-fixtures.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { placeOf as placeFromMap } from '../src/domain/place.js';
import type { Extractor } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, readingLimitsFromEnv } from '../src/file-reading/limits.js';
import { docxExtractor, extractOffice, pptxExtractor, xlsxExtractor } from '../src/file-reading/office.js';
import { DOCX_EXTRACTOR, OFFICE_MEDIA_TYPES, PPTX_EXTRACTOR, XLSX_EXTRACTOR } from '../src/file-reading/office-info.js';
import { EXTRACTORS as REGISTERED, sameExtractor } from '../src/file-reading/registry.js';
import { relsPartOf, resolveTarget } from '../src/file-reading/office-package.js';
import { assertWellFormed, canonicalMap, LIMITS, limits, placeIn } from './office-checks.js';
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
  WORD_STYLES,
  WORD_FIXTURE_BLOCKS,
  wordFixture,
  wordWithMacrosFixture,
  XML_HEAD,
} from './office-fixtures.js';
import { makeZip } from './zip-writer.js';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const extractDocx = (bytes: Uint8Array, given = LIMITS) => docxExtractor.extract(bytes, given);
const extractPptx = (bytes: Uint8Array, given = LIMITS) => pptxExtractor.extract(bytes, given);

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
  // Worked out as the API works it out from the stored map (domain/place.ts, through placeIn).
  const result = await extractDocx(wordFixture());
  const placeOf = (start: number, end: number) => placeIn(result, start, end);
  const spanOf = (words: string, length = words.length) => [result.text.indexOf(words), result.text.indexOf(words) + length] as const;

  assert.deepEqual(placeOf(...spanOf('Bring gloves')), { kind: 'paragraph', from: 3, to: 3, heading: 'Spring planting' });
  assert.deepEqual(placeOf(...spanOf('A\t10 m²')), { kind: 'paragraph', from: 7, to: 7, heading: 'Plot prices' });
  // From the second paragraph into the fourth, starting on the blank line before it.
  const [s] = spanOf('The society');
  const [, e] = spanOf('Bring seeds');
  assert.deepEqual(placeOf(s - 2, e), { kind: 'paragraph', from: 2, to: 4, heading: 'Spring planting' });
  assert.deepEqual(placeOf(...spanOf('Spring')), { kind: 'paragraph', from: 1, to: 1, heading: 'Spring planting' });
  // The footnotes and comments are counted on from the body (the map has no kind for them yet).
  assert.deepEqual(placeOf(...spanOf('Members only.')), { kind: 'paragraph', from: 20, to: 20, heading: 'Contacts' });
  // Only separators: the blank line after the first paragraph belongs to it, as every character on a blank line
  // belongs to the paragraph before it (file-reading/places.ts, removed, gave such a span no place;
  // fixtures/place-agreement.json shows that only such spans differed).
  const [sep] = spanOf('\n\n');
  assert.deepEqual(placeOf(sep, sep + 2), { kind: 'paragraph', from: 1, to: 1, heading: 'Spring planting' });
  // A text source has no map, so no place.
  assert.equal(placeFromMap(null, 'a\n\nb', 0, 1), null);
});

test('places: a small Word file read and then numbered by paragraph gives each passage the paragraph and heading the document shows', async () => {
  // The rule every citation is numbered by (paragraphAt in apps/api/src/domain/place.ts), written out again here so that
  // the document is checked against the rule, not against the code: paragraphs are blocks between blank lines, a line of only spaces and tabs
  // is blank, a character on a blank line belongs to the paragraph before it, and a passage is under the last heading
  // that starts at or before it.
  const ruleParagraphAt = (text: string, offset: number) => {
    const blank = /\n(?:[ \t]*\n)+/g;
    let n = 1;
    for (let m = blank.exec(text); m && m.index + m[0].length <= offset; m = blank.exec(text)) if (m.index > 0) n++;
    return n;
  };
  const tableRow = (...cells: string[]) => `<w:tr>${cells.map(c => `<w:tc><w:p>${c ? `<w:r><w:t xml:space="preserve">${c}</w:t></w:r>` : ''}</w:p></w:tc>`).join('')}</w:tr>`;
  const styled = (text: string, style: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = [
    styled('Allotments', 'Titre1'),
    para('Plots are let by the year.'),
    para(''),
    // A line of spaces between two lines of one paragraph: it must not split the paragraph in two.
    `<w:p><w:r><w:t>First line</w:t><w:br/><w:t xml:space="preserve">   </w:t><w:br/><w:t>Third line</w:t></w:r></w:p>`,
    para('\t'),
    styled('Pricing', 'PlotHeading'),
    `<w:tbl>${tableRow('Plot', 'Price')}${tableRow('  ', '')}${tableRow('A', '4.50')}</w:tbl>`,
    para('   '),
    para('Water is included.'),
  ].join('');
  const result = await extractDocx(docx({ body, styles: WORD_STYLES }));
  assertWellFormed(result);
  assert.ok(!/\n[ \t]*\n[ \t]*\n/.test(result.text) && !/\n[ \t]+\n/.test(result.text), 'blocks are separated by exactly one blank line');

  // What the document shows, paragraph by paragraph, with the heading each one is under.
  const expected: Array<[words: string, paragraph: number, heading: string]> = [
    ['Allotments', 1, 'Allotments'],
    ['Plots are let', 2, 'Allotments'],
    ['First line', 3, 'Allotments'],
    ['Third line', 3, 'Allotments'],
    ['Pricing', 4, 'Pricing'],
    ['Plot\tPrice', 5, 'Pricing'],
    ['A\t4.50', 6, 'Pricing'],
    ['Water is included.', 7, 'Pricing'],
  ];
  const headings = result.parts.filter(p => p.kind === 'heading');
  for (const [words, paragraph, heading] of expected) {
    const at = result.text.indexOf(words);
    assert.ok(at >= 0, words);
    const under = headings.filter(h => h.start <= at).at(-1);
    assert.deepEqual([ruleParagraphAt(result.text, at), under?.name], [paragraph, heading], words);
    assert.deepEqual(placeIn(result, at, at + words.length), { kind: 'paragraph', from: paragraph, to: paragraph, heading });
  }
  // A heading's number in the map is the paragraph the rule gives it.
  assert.deepEqual(headings.map(h => [h.name, h.number, ruleParagraphAt(result.text, h.start)]), [
    ['Allotments', 1, 1],
    ['Pricing', 4, 4],
  ]);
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
  // Worked out as the API works it out from the stored map (domain/place.ts, through placeIn).
  const result = await extractPptx(slidesFixture());
  const at = (words: string) => result.text.indexOf(words);
  assert.deepEqual(placeIn(result, at('Village'), at('Village') + 7), { kind: 'slide', from: 1, to: 1, notes: false });
  assert.deepEqual(placeIn(result, at('tea rota'), at('tea rota') + 8), { kind: 'slide', from: 2, to: 2, notes: true });
  assert.deepEqual(placeIn(result, at('Village'), at('What to') + 4), { kind: 'slide', from: 1, to: 2, notes: false });
  assert.deepEqual(placeIn(result, at('Map on'), at('tea rota') + 3), { kind: 'slide', from: 2, to: 2, notes: false });
  assert.notEqual(placeIn(result, 0, result.text.length), 'invalid_span');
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
  // A workbook is read by the Excel extractor (one with no sheets has no text); a binary workbook is never read.
  const workbook = makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml({ '/xl/workbook.xml': TYPES.xlsx }) },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]) },
    { name: 'xl/workbook.xml', data: `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>` },
  ]);
  const empty = await extractOffice(workbook, LIMITS);
  assert.deepEqual([empty.mediaType, empty.reason], [OFFICE_MEDIA_TYPES.xlsx, 'no_text']);
  assert.equal((await xlsxExtractor.extract(wordFixture(), LIMITS)).reason, 'damaged');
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

test('hostile: the file size, the entry count and the unpacked total each have a limit', async () => {
  const file = wordFixture();
  assert.deepEqual((await extractDocx(file, limits({ maxOfficeBytes: 100 }))).limit, { name: 'maxOfficeBytes', allowed: 100, found: file.length });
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
  // The remote template and the linked picture are counted (never fetched): the file says it links two things.
  assert.deepEqual(result.leftOut, { embedded_files: 1, macros: 1, linked_content: 2 });
  assert.equal(fetches.mock.callCount(), 0);
  assert.equal(connects.mock.callCount(), 0);
  assert.equal(lookups.mock.callCount(), 0);
});

test('the extractors import nothing that could reach the network, run a program or touch the disk', () => {
  // Every module the office extractors load, followed from office.ts through its relative imports.
  const folder = fileURLToPath(new URL('../src/file-reading/', import.meta.url));
  const allowed = new Set(['sax', 'yauzl']);
  const files = new Set(['office.ts']);
  for (const file of files) {
    const source = readFileSync(join(folder, file), 'utf8');
    for (const [, local] of source.matchAll(/from\s+'\.\/([^']+)\.js'/g)) files.add(`${local}.ts`);
    for (const [statement, specifier] of source.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+'([^']+)'/gm)) {
      const typeOnly = /^\s*import\s+type\s/.test(statement);
      assert.ok(specifier!.startsWith('./') || allowed.has(specifier!) || typeOnly, `${file} imports ${specifier}`);
    }
    assert.ok(!/\bimport\(|\brequire\(/.test(source), `${file} loads nothing at run time`);
  }
  for (const file of ['docx.ts', 'pptx.ts', 'xlsx.ts', 'sheet-table.ts', 'office-info.ts', 'office-package.ts', 'xml-stream.ts', 'text-layer.ts', 'extractor.ts']) {
    assert.ok(files.has(file), file);
  }
});

// --- Registered for the reading child (ADR-0025 §5, §8) ------------------------------------------------------

test('the registry: Word, PowerPoint and Excel by name, each loading the extractor that says the same name, version and libraries', async () => {
  for (const [info, extractor] of [[DOCX_EXTRACTOR, docxExtractor], [PPTX_EXTRACTOR, pptxExtractor], [XLSX_EXTRACTOR, xlsxExtractor]] as const) {
    const entry = REGISTERED[info.name];
    assert.ok(entry, `${info.name} is registered`);
    assert.deepEqual([entry.name, entry.version, entry.libraries, entry.mediaTypes], [info.name, info.version, info.libraries, info.mediaTypes]);
    const loaded = await entry.load();
    assert.equal(loaded, extractor, `${info.name} loads its own extractor`);
    assert.ok(sameExtractor(entry, loaded), `${info.name}: the child would run it`);
    assert.deepEqual(loaded.mediaTypes, entry.mediaTypes);
  }
  assert.deepEqual(REGISTERED[DOCX_EXTRACTOR.name]!.mediaTypes, [OFFICE_MEDIA_TYPES.docx]);
  assert.deepEqual(REGISTERED[PPTX_EXTRACTOR.name]!.mediaTypes, [OFFICE_MEDIA_TYPES.pptx]);
  assert.deepEqual(REGISTERED[XLSX_EXTRACTOR.name]!.mediaTypes, [OFFICE_MEDIA_TYPES.xlsx]);
  // The API knows an extractor from office-info.ts without loading it: that file imports nothing.
  const info = readFileSync(fileURLToPath(new URL('../src/file-reading/office-info.ts', import.meta.url)), 'utf8');
  assert.ok(!/^\s*(?:import|export)\s[^;]*?\sfrom\s/m.test(info) && !/\bimport\(|\brequire\(/.test(info), 'office-info.ts imports nothing');
});

test('an office file is read under the limits ADR-0025 §8 gives its kind, and the child takes in a file of that size', () => {
  const MB = 1024 * 1024;
  const { maxOfficeBytes, maxOfficeEntries, maxOfficePartBytes, maxOfficeUnpackedBytes, maxSlides, maxSheets, maxRows, maxCells, maxTextChars } =
    DEFAULT_READING_LIMITS;
  const kinds = { maxOfficeBytes, maxOfficeEntries, maxOfficePartBytes, maxOfficeUnpackedBytes, maxSlides, maxSheets, maxRows, maxCells, maxTextChars };
  assert.deepEqual(kinds, {
    maxOfficeBytes: 25 * MB, maxOfficeEntries: 10_000, maxOfficePartBytes: 64 * MB, maxOfficeUnpackedBytes: 200 * MB, maxSlides: 2_000,
    maxSheets: 200, maxRows: 100_000, maxCells: 500_000, maxTextChars: 20_000_000,
  });
  assert.deepEqual(LIMITS, { ...LIMITS, ...kinds });
  assert.ok(readingLimitsFromEnv({}).maxInputBytes >= maxOfficeBytes, 'an office file at its own limit reaches the extractor, which names that limit');
});

// --- Same bytes, same extractor, same text (§5, §12 test 5) -------------------------------------------------

// The SHA-256 of the text layer and of the map (canonicalMap) each fixture gives. A change to either, from the
// extractor's code or from a library update, fails here until the extractor's version is raised and these are
// reviewed and replaced.
const EXTRACTORS: Record<string, Extractor> = { 'poii.docx-text': docxExtractor, 'poii.pptx-text': pptxExtractor, 'poii.xlsx-text': xlsxExtractor };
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
