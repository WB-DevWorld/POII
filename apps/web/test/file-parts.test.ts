import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Place, ReadingLayout, ReadingPart } from '@poii/contracts';
import {
  broughtInNotice, citationWhere, columnName, downloadWords, fileKindWords, fileLayout, filePageWords, filePages, fileStateSentences, LIBRARY_ACCEPT,
  noTextSentence, numbersWords, originalHref, partHeading, placeOf, placeWords, sourceKindWords, sourceTextName, tooLargeSentence,
} from '../src/lib/file-parts';
import { lineRange } from '../src/lib/format';
import { pageOf, PAGE_WEIGHT } from '../src/lib/reading';
import { placePassage } from '../src/lib/reader-passage';

// ADR-0025 §1, §3 and §4: the words of a file's states, the places a passage of a file is cited by, and the Reader's
// pages of a file, part by part. Every text here is made up in this file.

// The API's own layout code, so the Reader's layout of a file is checked against the one the API sends to every other
// screen. A pure file with no imports; nothing of the API runs here. Loaded by a path worked out at run time, not
// imported, because the web app's image is built from apps/web alone (as in reader-passage.test.ts).
const { readingLayout } = require(join(__dirname, '..', '..', 'api', 'src', 'domain', 'reading-layout')) as {
  readingLayout: (text: string, origin?: Record<string, unknown>, parts?: readonly ReadingPart[] | null) => ReadingLayout;
};

const part = (p: Partial<ReadingPart> & Pick<ReadingPart, 'kind' | 'number' | 'startChar' | 'endChar'>): ReadingPart => ({
  name: null, level: null, hidden: false, state: p.endChar > p.startChar ? 'read' : 'no_text', lineRuns: null, ...p,
});

/** A PDF's text layer as the extractor joins it: pages with text one after the other, a blank line between two. */
function pdf(pages: Array<string | null>): { text: string; parts: ReadingPart[] } {
  let text = '';
  const parts: ReadingPart[] = [];
  pages.forEach((page, i) => {
    if (page === null) {
      parts.push(part({ kind: 'page', number: i + 1, startChar: text.length, endChar: text.length }));
      return;
    }
    if (text) text += '\n\n';
    parts.push(part({ kind: 'page', number: i + 1, startChar: text.length, endChar: text.length + page.length }));
    text += page;
  });
  return { text, parts };
}

test('ADR-0025 §9: the import library\'s upload field names what the library reads, as the API recognises it', () => {
  const accept = LIBRARY_ACCEPT.split(',');
  assert.equal(new Set(accept).size, accept.length, 'no kind twice');
  const api = (path: string) => readFileSync(new URL(`../../api/src/${path}`, import.meta.url), 'utf8');
  // The text documents are the API's own list (domain/export-library.ts DOCUMENT_EXTENSIONS); the files are those
  // ADR-0025 §1 reads: PDF, Word, Excel and PowerPoint.
  const documents = /DOCUMENT_EXTENSIONS = \[([^\]]+)\]/.exec(api('domain/export-library.ts'))![1]!.match(/'\.[a-z]+'/g)!.map(e => e.slice(1, -1));
  const files = ['.pdf', '.docx', '.docm', '.xlsx', '.xlsm', '.pptx', '.pptm'];
  assert.deepEqual(accept.filter(a => a.startsWith('.')).sort(), ['.zip', '.json', ...documents, ...files].sort());
  // Each file kind is one the API recognises by its name as a kind its extractors read (file-reading/recognise.ts),
  // and the field names those kinds' media types as the API writes them.
  const recognise = api('file-reading/recognise.ts');
  for (const ext of files) assert.match(recognise, new RegExp(`\\b${ext.slice(1)}: (PDF|DOCX|XLSX|PPTX)\\b`), ext);
  for (const kind of ['PDF', 'DOCX', 'XLSX', 'PPTX']) {
    const type = new RegExp(`export const ${kind} = '([^']+)'`).exec(recognise)![1]!;
    assert.ok(accept.includes(type), `${kind}: ${type}`);
  }
  // Nothing the library only lists as not read: pictures, old Office files, OpenDocument and the like.
  for (const kept of ['.doc', '.xls', '.ppt', '.png', '.jpg', '.heic', '.odt', '.ods', '.odp', '.rtf', '.epub', 'image/*']) {
    assert.ok(!accept.includes(kept), kept);
  }
  // The page's size words are the API's default for the largest file kept as its original (config.ts), above which
  // the library lists a file as not read.
  const mb = Number(/DEFAULT_FILE_MAX_BYTES = (\d+) \* 1024 \* 1024;/.exec(api('config.ts'))![1]);
  const page = readFileSync(new URL('../src/app/imports/library/new/page.tsx', import.meta.url), 'utf8');
  assert.match(page, new RegExp(`up to ${mb} MB; a larger one is listed as not read`));
  assert.match(page, /accept=\{LIBRARY_ACCEPT\}/, 'the page gives the field this list');
});

test('numbers in words: runs of three or more as "from to"', () => {
  assert.equal(numbersWords([3]), '3');
  assert.equal(numbersWords([3, 7, 8, 9]), '3 and 7 to 9');
  assert.equal(numbersWords([1, 3, 5]), '1, 3 and 5');
  assert.equal(numbersWords([5, 6]), '5 and 6');
  assert.equal(numbersWords([9, 3, 3, 8, 7]), '3 and 7 to 9');
  assert.equal(numbersWords([1, 3, 5, 7], 2), '1, 3 and 2 more');
});

test('ADR-0025 §1: what the Reader says of each state, in the words of the table', () => {
  const { parts } = pdf(['One', 'Two', null, 'Four', 'Five', 'Six', null, null, null, 'Ten']);
  const none = { limit: null };
  assert.deepEqual(fileStateSentences({ state: 'read', reason: null, ...none }, pdf(['One', 'Two']).parts), [
    'This is the text POII read from the file, page by page. The layout, pictures and formatting are in the original.',
  ]);
  const inPart = fileStateSentences({ state: 'read_in_part', reason: null, ...none }, parts);
  assert.equal(
    inPart[0],
    'Pages 3 and 7 to 9 hold no text (they may be pictures or blank). POII kept them but did not read them. Nothing on those pages can be found by search or quoted.',
  );
  assert.equal(inPart[1], 'The rest is the text POII read from the file, page by page. The layout, pictures and formatting are in the original.');
  assert.equal(inPart.length, 2);
  const one = fileStateSentences({ state: 'read_in_part', reason: null, ...none }, pdf(['One', null]).parts);
  assert.equal(one[0], 'Page 2 holds no text (it may be a picture or blank). POII kept it but did not read it. Nothing on that page can be found by search or quoted.');
  assert.deepEqual(fileStateSentences({ state: 'not_read', reason: 'no_text', ...none }, []), [
    'This file is made of pictures of pages. POII kept it unchanged but did not read it: it does not read text from pictures yet. It cannot be found by its words or quoted. Download the original to read it.',
  ]);
  const locked = fileStateSentences({ state: 'not_read', reason: 'locked', ...none }, []);
  assert.equal(
    locked[0],
    'POII kept the file unchanged. It does not open files that need a password, or files in the old Office formats (.doc, .xls, .ppt). Save a copy without a password, or as .docx, .xlsx or .pptx, and bring that in.',
  );
  // A file that was not read can be found by browsing, not by its words: the Reader says so.
  for (const reason of ['locked', 'damaged', 'too_large', 'type_not_read', 'stopped'] as const) {
    const said = fileStateSentences({ state: 'not_read', reason, ...none }, []);
    assert.match(said.join(' '), /found by browsing, not by its words/, reason);
  }
  assert.equal(fileStateSentences({ state: 'not_read', reason: 'damaged', ...none }, [])[0], 'POII kept the file unchanged but could not read it: it is damaged, or not the kind of file its name says.');
  assert.equal(fileStateSentences({ state: 'not_read', reason: 'type_not_read', ...none }, [])[0], 'POII does not read this kind of file yet. It kept the file unchanged.');
  assert.equal(fileStateSentences({ state: 'not_read', reason: 'stopped', ...none }, [])[0], 'Reading took too long or too much memory, so POII stopped. The file is kept unchanged.');
});

test('"too large to read" names the limit that was passed and the file\'s own figure', () => {
  assert.equal(tooLargeSentence({ name: 'maxPdfPages', allowed: 2000, found: 10_000_000 }), 'POII kept the file unchanged but did not read it: it reads PDF files of up to 2,000 pages; this one has 10,000,000 pages.');
  assert.equal(tooLargeSentence({ name: 'maxPdfBytes', allowed: 50 * 1024 * 1024, found: 61 * 1024 * 1024 }), 'POII kept the file unchanged but did not read it: it reads PDF files of up to 50.0 MB; this one is 61.0 MB.');
  assert.equal(tooLargeSentence({ name: 'maxPdfPages', allowed: 2000, found: null }), 'POII kept the file unchanged but did not read it: it reads PDF files of up to 2,000 pages.');
  assert.equal(tooLargeSentence({ name: 'maxSomethingNew', allowed: 1, found: 2 }), 'POII kept the file unchanged but did not read it: the file passed one of the limits on reading a file.');
  assert.equal(tooLargeSentence(null), 'POII kept the file unchanged but did not read it: the file passed one of the limits on reading a file.');
});

test('the original: its kind, its size and its link', () => {
  assert.equal(downloadWords({ mediaType: 'application/pdf', byteLength: Math.round(2.3 * 1024 * 1024) }), 'Download the original (PDF, 2.3 MB)');
  assert.equal(fileKindWords('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'Excel');
  assert.equal(fileKindWords('application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'Word');
  assert.equal(fileKindWords('application/vnd.openxmlformats-officedocument.presentationml.presentation'), 'PowerPoint');
  assert.equal(fileKindWords('image/png'), 'picture (PNG)');
  assert.equal(fileKindWords('application/x-unknown'), 'file');
  const id = '00000000-0000-4000-8000-000000000001';
  assert.equal(originalHref(id, id), `/sources/${id}/original?revision=${id}`);
});

test('ADR-0025 §3: a place in the words a citation uses', () => {
  assert.equal(placeWords({ kind: 'page', from: 4, to: 4 }), 'page 4');
  assert.equal(placeWords({ kind: 'page', from: 4, to: 5 }), 'pages 4 to 5');
  assert.equal(placeWords({ kind: 'sheet', sheet: 'Prices', range: 'B2:D9' }), 'sheet Prices, B2:D9');
  assert.equal(placeWords({ kind: 'slide', from: 7, to: 7, notes: false }), 'slide 7');
  assert.equal(placeWords({ kind: 'slide', from: 7, to: 7, notes: true }), 'slide 7, notes');
  assert.equal(placeWords({ kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' }), "paragraph 12, under 'Pricing'");
  // A name from a file is shown on one line.
  assert.equal(placeWords({ kind: 'sheet', sheet: 'Q1\nPrices ', range: 'A1' }), 'sheet Q1 Prices, A1');
  assert.equal(citationWhere({ startLine: 3, endLine: 5 }), 'lines 3–5');
  assert.equal(citationWhere({ startLine: 3, endLine: 5, place: { kind: 'page', from: 2, to: 2 } }), 'page 2');
});

test('a citation as the record page and its offline copy say it: a text source by its lines, exactly as before; a file by its place', () => {
  // A text source's locator has no place: its lines, in the words lineRange has always given.
  for (const [a, b] of [[1, 1], [3, 3], [3, 5], [120, 241]] as const) assert.equal(citationWhere({ startLine: a, endLine: b }), lineRange(a, b));
  assert.equal(citationWhere({ startLine: 3, endLine: 3 }), 'line 3');
  assert.equal(citationWhere({ startLine: 3, endLine: 5 }), 'lines 3–5');
  // A file's locator names its place (ADR-0025 §3), and its lines are not shown.
  const lines = { startLine: 9, endLine: 9 };
  assert.equal(citationWhere({ ...lines, place: { kind: 'page', from: 5, to: 5 } }), 'page 5');
  assert.equal(citationWhere({ ...lines, place: { kind: 'page', from: 4, to: 5 } }), 'pages 4 to 5');
  assert.equal(citationWhere({ ...lines, place: { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' } }), 'sheet Prices, B2:D9');
  assert.equal(citationWhere({ ...lines, place: { kind: 'slide', from: 7, to: 7, notes: true } }), 'slide 7, notes');
  assert.equal(citationWhere({ ...lines, place: { kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' } }), "paragraph 12, under 'Pricing'");
});

test('ADR-0025 §3: a passage of a PDF is on the pages it touches; its edges name none of their own', () => {
  const { text, parts } = pdf(['Invented page one.', 'Invented page two.', null, 'Invented page four.']);
  const two = text.indexOf('page two');
  assert.deepEqual(placeOf(parts, text, two, two + 8), { kind: 'page', from: 2, to: 2 });
  assert.deepEqual(placeOf(parts, text, text.indexOf('one'), text.indexOf('four') + 4), { kind: 'page', from: 1, to: 4 });
  // The blank line after page one, then page two: page two only.
  assert.deepEqual(placeOf(parts, text, text.indexOf('one.') + 4, two + 4), { kind: 'page', from: 2, to: 2 });
  assert.equal(placeOf(undefined, text, 0, 5), null);
  assert.equal(placeOf(parts, text, 5, 5), null);
});

test('ADR-0025 §3: a passage of a sheet names its block of cells; one from a sheet into another has no place', () => {
  // Sheet "Prices": row 2 from column B (B2, C2, D2), row 3 from column B; sheet "Notes": row 1 from column A.
  const prices = 'Item\tPrice\tUnit\nTea\t4.5\tbox';
  const notes = 'Invented note';
  const text = `${prices}\n\n${notes}`;
  const parts: ReadingPart[] = [
    part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: prices.length, lineRuns: [[2, 2, 2]] }),
    part({ kind: 'sheet', number: 2, name: 'Notes', startChar: prices.length + 2, endChar: text.length, lineRuns: [[1, 1, 1]] }),
  ];
  assert.deepEqual(placeOf(parts, text, 0, prices.length), { kind: 'sheet', sheet: 'Prices', range: 'B2:D3' });
  assert.deepEqual(placeOf(parts, text, prices.indexOf('4.5'), prices.indexOf('4.5') + 3), { kind: 'sheet', sheet: 'Prices', range: 'C3' });
  // Tabs at the edges of a selection name no cell.
  assert.deepEqual(placeOf(parts, text, prices.indexOf('Price') - 1, prices.indexOf('Price') + 6), { kind: 'sheet', sheet: 'Prices', range: 'C2' });
  assert.equal(placeOf(parts, text, prices.indexOf('box'), text.length), null);
  assert.equal(columnName(1), 'A');
  assert.equal(columnName(27), 'AA');
  assert.equal(columnName(16_384), 'XFD');
});

test('ADR-0025 §3: slides and their notes; a Word file by its paragraphs under their heading', () => {
  const text = 'Invented slide one\n\nSpeaker notes for one\n\nInvented slide two';
  const parts: ReadingPart[] = [
    part({ kind: 'slide', number: 1, startChar: 0, endChar: 18 }),
    part({ kind: 'notes', number: 1, startChar: 20, endChar: 41 }),
    part({ kind: 'slide', number: 2, startChar: 43, endChar: text.length }),
  ];
  assert.deepEqual(placeOf(parts, text, 25, 30), { kind: 'slide', from: 1, to: 1, notes: true });
  assert.deepEqual(placeOf(parts, text, 0, text.length), { kind: 'slide', from: 1, to: 2, notes: false });

  const word = 'Invented title\n\nPricing\n\nTea costs more.\n\nIt costs 4.5 a box.';
  const headings: ReadingPart[] = [part({ kind: 'heading', number: 2, name: 'Pricing', level: 1, startChar: 16, endChar: 23 })];
  assert.deepEqual(placeOf(headings, word, word.indexOf('Tea'), word.length), { kind: 'paragraph', from: 3, to: 4, heading: 'Pricing' });
  assert.deepEqual(placeOf(headings, word, 0, 8), { kind: 'paragraph', from: 1, to: 1, heading: null });
  // A Word file with no headings has an empty map, and is still read by its paragraphs, as the API names them.
  assert.deepEqual(placeOf([], word, word.indexOf('Tea'), word.length), { kind: 'paragraph', from: 3, to: 4, heading: null });
});

test('ADR-0025 §3: the Reader names the places the API names, on the 9,661 spans of fixtures/place-agreement.json', () => {
  // The API's one implementation (apps/api/src/domain/place.ts) is checked against the same file. A span from one sheet
  // into another ("invalid_span"), which the API refuses, has no place in the Reader.
  type Recorded = Place | null | 'invalid_span';
  const fixture = JSON.parse(readFileSync(new URL('../../../fixtures/place-agreement.json', import.meta.url), 'utf8')) as {
    documents: Array<{ name: string; text: string; map: ReadingPart[]; places: Array<[number, Recorded]> }>;
  };
  let spans = 0;
  for (const d of fixture.documents) {
    const recorded = d.places.flatMap(([n, place]) => Array.from({ length: n }, () => place));
    // The fixture's spans, in its order: from each word, to the end of the 1st to the 24th word from it; the first
    // three also widened by one character on each side, when both stay inside the text.
    const words = [...d.text.matchAll(/\S+/g)].map(m => [m.index, m.index + m[0].length] as const);
    const differ: string[] = [];
    let i = 0;
    const check = (start: number, end: number) => {
      const want = recorded[i++];
      const got = placeOf(d.map, d.text, start, end);
      if (JSON.stringify(got) !== JSON.stringify(want === 'invalid_span' ? null : want)) differ.push(`[${start}, ${end}): ${JSON.stringify(want)}, Reader ${JSON.stringify(got)}`);
    };
    for (let w = 0; w < words.length; w++) {
      for (let n = 1; n <= 24 && w + n - 1 < words.length; n++) {
        const start = words[w]![0];
        const end = words[w + n - 1]![1];
        check(start, end);
        if (n <= 3 && start > 0 && end < d.text.length) check(start - 1, end + 1);
      }
    }
    assert.equal(i, recorded.length, `${d.name}: one recorded place per span`);
    assert.deepEqual(differ.slice(0, 10), [], `${d.name}: ${differ.length} spans differ`);
    spans += i;
  }
  assert.equal(spans, 9_661);
});

test('ADR-0025 §4: the headings parts are read under', () => {
  const { parts } = pdf(['a', 'b', null, null, 'e']);
  assert.equal(partHeading(parts, parts[0]!), 'Page 1 of 5');
  assert.equal(partHeading(parts, parts[2]!, parts[3]!), 'Pages 3 to 4 of 5');
  assert.equal(partHeading([], part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: 1 })), 'Sheet: Prices');
  assert.equal(partHeading([], part({ kind: 'sheet', number: 2, name: 'Old', hidden: true, startChar: 0, endChar: 1 })), 'Sheet: Old (hidden sheet)');
  assert.equal(partHeading([], part({ kind: 'slide', number: 7, startChar: 0, endChar: 1 })), 'Slide 7');
  assert.equal(partHeading([], part({ kind: 'notes', number: 7, startChar: 0, endChar: 1 })), 'Slide 7, notes');
  assert.match(noTextSentence('page', false), /^This page holds no text/);
  assert.match(noTextSentence('page', true), /^These pages hold no text/);
});

test('ADR-0025 §4: a file is read a part at a time, whole parts while they fit, under their headings; every offset is the text\'s own', () => {
  const { text, parts } = pdf(['Invented page one.\nIts second line.', 'Invented page two.', null, null, 'Invented page five.']);
  const file = fileLayout(parts, text);
  assert.equal(file.paged, true);
  // Each page's paragraphs are its own blocks; nothing is read as Markdown ("# " is not a heading in a PDF).
  for (const b of file.layout.blocks) assert.equal(b.type, 'paragraph');
  assert.deepEqual(file.layout.blocks[0]!.ranges, [[0, 18], [19, 35]]);
  const pages = filePages(parts, file, text, [], PAGE_WEIGHT);
  assert.equal(pages.length, 1);
  assert.deepEqual(pages[0]!.sections.map(s => [s.heading, s.noText]), [
    ['Page 1 of 5', false], ['Page 2 of 5', false], ['Pages 3 to 4 of 5', true], ['Page 5 of 5', false],
  ]);
  assert.equal(filePageWords(parts, pages[0]!), 'Pages 1 to 5 of 5');

  // A small budget: one part a page, and a part longer than a page goes on under "continued".
  const long = pdf([`${'Invented words for a long page. '.repeat(60)}`, 'Invented page two.']);
  const longFile = fileLayout(long.parts, long.text);
  const small = filePages(long.parts, longFile, long.text, [], 2_000);
  assert.ok(small.length >= 3, `${small.length} pages`);
  assert.equal(small[0]!.sections[0]!.heading, 'Page 1 of 2');
  assert.equal(small[1]!.sections[0]!.heading, 'Page 1 of 2, continued');
  assert.equal(small[small.length - 1]!.sections.at(-1)!.heading, 'Page 2 of 2');
  // Every character of the text shows on exactly one page, and a passage opens the page it starts on.
  const shown = small.flatMap(p => p.parts.flatMap(pp => pp.block.ranges));
  let covered = 0;
  for (const [a, b] of shown) covered += b - a;
  assert.equal(covered, long.text.replace(/\n\n/g, '').length);
  const two = long.text.indexOf('Invented page two');
  assert.equal(pageOf(small, two), small.length);
  const placed = placePassage(longFile.layout.blocks, long.text, small, { start: two, end: two + 8 });
  assert.equal(placed.page, small.length);
  assert.deepEqual(placed.here.map(p => long.text.slice(p.start, p.end)), ['Invented']);
});

test('ADR-0025 §4: a sheet is a table: each filled row a block, its cells ranges of the text', () => {
  const prices = 'Item\tPrice\nTea\t4.5\n\t\tnote';
  const parts: ReadingPart[] = [part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: prices.length, lineRuns: [[2, 2, 2], [9, 1, 1]] })];
  const file = fileLayout(parts, prices);
  const rows = file.rowsOf.get(0)!;
  assert.deepEqual(rows.map(r => r.row), [2, 3, 9]);
  assert.deepEqual(rows[1]!.cells.map(c => [columnName(c.column), prices.slice(c.start, c.end)]), [['B', 'Tea'], ['C', '4.5']]);
  assert.deepEqual(rows[2]!.cells.map(c => [columnName(c.column), prices.slice(c.start, c.end)]), [['A', ''], ['B', ''], ['C', 'note']]);
  const [page] = filePages(parts, file, prices, [], PAGE_WEIGHT);
  assert.equal(page!.sections[0]!.heading, 'Sheet: Prices');
  assert.equal(page!.sections[0]!.rows!.length, 3);
});

test('a Word file is read by paragraphs, its headings shown as headings at their level', () => {
  const word = 'Invented title\n\nPricing\n\nTea costs more.';
  const parts: ReadingPart[] = [part({ kind: 'heading', number: 2, name: 'Pricing', level: 2, startChar: 16, endChar: 23 })];
  const file = fileLayout(parts, word);
  assert.equal(file.paged, false);
  assert.deepEqual(file.layout.blocks.map(b => [b.type, word.slice(b.start, b.end)]), [
    ['paragraph', 'Invented title'], ['heading', 'Pricing'], ['paragraph', 'Tea costs more.'],
  ]);
});

test('after a file is brought in, the Reader opens with the notice that fits', () => {
  const base = { outcome: 'created', deduplicated: false, neverSendTightened: false, reading: { state: 'read', reason: null }, nameDisagrees: false };
  assert.equal(broughtInNotice(base), 'file-read');
  assert.equal(broughtInNotice({ ...base, reading: { state: 'read_in_part', reason: null } }), 'file-read-in-part');
  assert.equal(broughtInNotice({ ...base, reading: { state: 'not_read', reason: 'no_text' } }), 'file-not-read');
  assert.equal(broughtInNotice({ ...base, reading: null }), 'created-read');
  assert.equal(broughtInNotice({ ...base, nameDisagrees: true }), 'file-name-disagrees');
  assert.equal(broughtInNotice({ ...base, outcome: 'same_content', deduplicated: true }), 'deduplicated');
  assert.equal(broughtInNotice({ ...base, outcome: 'same_content', deduplicated: true, neverSendTightened: true }), 'deduplicated-never-send');
  assert.equal(broughtInNotice({ ...base, outcome: 'revision_added' }, true), 'file-revision');
  assert.equal(broughtInNotice({ ...base, outcome: 'same_content', deduplicated: true }, true), 'file-same');
  // Added from a project's page: filed there once read; a never-send project says so; a project gone meanwhile says the
  // file was saved but not filed, as for text added there (createSourceAction).
  assert.equal(broughtInNotice({ ...base, filing: { filed: true, neverSendTightened: false } }), 'file-read');
  assert.equal(broughtInNotice({ ...base, filing: { filed: true, neverSendTightened: true } }), 'filed-never-send');
  assert.equal(broughtInNotice({ ...base, filing: { filed: false, neverSendTightened: false } }), 'created-not-filed');
  assert.equal(
    broughtInNotice({ ...base, outcome: 'same_content', deduplicated: true, neverSendTightened: true, filing: { filed: true, neverSendTightened: false } }),
    'deduplicated-never-send',
  );
});

test('ADR-0025 §4: the Reader lays a file out with exactly the API\'s blocks, so every screen reads its "# " lines as text', () => {
  const words = (text: string, layout: ReadingLayout) => layout.blocks.map(b => [b.type, b.ranges.map(([a, z]) => text.slice(a, z)).join('\n')]);
  const markup = pdf(['# Not a heading\nIts second line.', null, '## Not a heading either', '### Message 1 · user · Someone · time unknown', '> Looks quoted.']);
  const prices = '# Item\tPrice\nTea\t4.5\n\t\tnote';
  const word = '# Invented title\n\nPricing\n\nTea costs more.';
  const slides = '# Slide one\n\nIts notes.\n\nSlide two.';
  const two = '# Not one\n\nFirst heading\n\n# Body one.\n\nSecond heading\n\nBody two.';
  const cases: Array<{ name: string; text: string; parts: ReadingPart[] }> = [
    { name: 'a PDF with "# " lines and a page with no text', ...markup },
    { name: 'a sheet', text: prices, parts: [part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: prices.length, lineRuns: [[2, 2, 2], [9, 1, 1]] })] },
    { name: 'a Word file with a heading in its map', text: word, parts: [part({ kind: 'heading', number: 2, name: 'Pricing', level: 2, startChar: 18, endChar: 25 })] },
    { name: 'a Word file with no headings', text: word, parts: [] },
    {
      name: 'a Word file with two headings and "# " lines between', text: two, parts: [
        part({ kind: 'heading', number: 2, name: 'First heading', level: 1, startChar: two.indexOf('First heading'), endChar: two.indexOf('First heading') + 13 }),
        part({ kind: 'heading', number: 4, name: 'Second heading', level: 3, startChar: two.indexOf('Second heading'), endChar: two.indexOf('Second heading') + 14 }),
      ],
    },
    {
      name: 'slides and notes', text: slides, parts: [
        part({ kind: 'slide', number: 1, startChar: 0, endChar: 11 }), part({ kind: 'notes', number: 1, startChar: 13, endChar: 23 }),
        part({ kind: 'slide', number: 2, startChar: 25, endChar: slides.length }),
      ],
    },
    { name: 'a file that was not read', text: '', parts: [] },
  ];
  for (const { name, text, parts } of cases) {
    const api = readingLayout(text, {}, parts);
    assert.deepEqual(fileLayout(parts, text).layout, api, name);
    assert.ok(api.blocks.every(b => b.type !== 'message' && !(b.type === 'heading' && text.slice(b.start, b.end).startsWith('#'))), `${name}: no "# " line is a heading`);
  }
  assert.deepEqual(words(markup.text, readingLayout(markup.text, {}, markup.parts)), [
    ['paragraph', '# Not a heading\nIts second line.'], ['paragraph', '## Not a heading either'],
    ['paragraph', '### Message 1 · user · Someone · time unknown'], ['paragraph', '> Looks quoted.'],
  ]);
  // A text or Markdown source, which has no map, keeps its headings as before.
  assert.deepEqual(words(word, readingLayout(word)), [['heading', 'Invented title'], ['paragraph', 'Pricing'], ['paragraph', 'Tea costs more.']]);
});

test('a source is named as the Reader names it, on the offline copy and a share link too', () => {
  const message = (index: number) => ({ type: 'message' as const, index, role: 'user' as const, speaker: 'Sam', at: null, start: 0, end: 1, ranges: [[0, 1]] as Array<[number, number]> });
  const conversation = { kind: 'conversation' as const, blocks: [message(1), message(2)] };
  const document = { kind: 'document' as const, blocks: [] };
  assert.equal(sourceKindWords(conversation, null), 'Conversation · 2 messages');
  assert.equal(sourceKindWords({ kind: 'conversation', blocks: [message(1)] }, null), 'Conversation · 1 message');
  assert.equal(sourceKindWords(document, 'application/pdf'), 'PDF');
  assert.equal(sourceKindWords(document, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'Word');
  assert.equal(sourceKindWords(document, null), 'Document');
  assert.equal(sourceKindWords(document, undefined), 'Document');
  // The name of the whole text, for a screen reader: a file's text is the text read from it, as its source page says.
  assert.equal(sourceTextName('conversation', false), 'The conversation');
  assert.equal(sourceTextName('document', false), 'The document');
  assert.equal(sourceTextName('document', true), 'Text read from the file');
});

test('ADR-0025 §4: a file shown whole (the offline copy, a share link) is one page of every part under its heading, each block once', () => {
  const ten = pdf(Array.from({ length: 10 }, (_, i) => (i === 2 || i === 6 ? null : `Invented page ${i + 1}.\n\nIts second paragraph.`)));
  const file = fileLayout(ten.parts, ten.text);
  const pages = filePages(ten.parts, file, ten.text, [], Number.POSITIVE_INFINITY);
  assert.equal(pages.length, 1, 'all of it on one page');
  const sections = pages[0]!.sections;
  assert.deepEqual(sections.map(s => [s.heading, s.noText]), Array.from({ length: 10 }, (_, i) => [`Page ${i + 1} of 10`, i === 2 || i === 6]));
  assert.ok(sections.every(s => !s.continued && !s.continues), 'no part is cut');
  // Every block of the layout, once, in order: what the API sends, under the page it is on.
  assert.deepEqual(sections.flatMap(s => s.parts.map(p => p.at)), file.layout.blocks.map((_, i) => i));
  assert.deepEqual(file.layout, readingLayout(ten.text, {}, ten.parts));

  // A sheet keeps its table, whole; a Word file has no pages (it is read by paragraphs, its headings drawn as headings).
  const sheet = 'Name\tPrice\nTea\t3';
  const sheetParts = [part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: sheet.length, lineRuns: [[1, 1, 2]] })];
  const sheetFile = fileLayout(sheetParts, sheet);
  const [only] = filePages(sheetParts, sheetFile, sheet, [], Number.POSITIVE_INFINITY);
  assert.deepEqual(only!.sections.map(s => [s.heading, s.rows?.length]), [['Sheet: Prices', 2]]);
  assert.equal(fileLayout([], 'Some words.').paged, false);
});
