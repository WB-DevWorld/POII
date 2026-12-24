// ADR-0025 §9: one page of a reading at a time (domain/reading-page.ts). Pure. All text is invented.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReadingMark, ReadingPageQuery, ReadingPart } from '@poii/contracts';
import { PAGE_GAP_MAX } from '@poii/contracts/reader';
import { readingLayout } from '../src/domain/reading-layout.js';
import { readingPage } from '../src/domain/reading-page.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const part = (over: Partial<ReadingPart> & Pick<ReadingPart, 'kind' | 'number' | 'startChar' | 'endChar'>): ReadingPart =>
  ({ name: null, level: null, hidden: false, state: 'read', lineRuns: null, ...over });
const mark = (n: number, startChar: number, endChar: number, record: Record<string, unknown> = {}) => ({
  evidenceId: id(n), recordId: id(1000 + n), startChar, endChar, anchorResult: 'exact', role: 'primary',
  record: { id: id(1000 + n), title: `Record ${n}`, kind: 'decision', reviewState: 'confirmed', aiAllowed: true, ...record },
}) as unknown as ReadingMark;
type Given = { text: string; parts?: ReadingPart[]; marks?: ReadingMark[] };
const open = ({ text, parts, marks = [] }: Given, query: Partial<ReadingPageQuery> = {}) =>
  readingPage({ text, origin: {}, parts, marks, elsewhere: [], query: { size: 'full', records: '0', ...query } });
/** Every page, from the first to the last. */
const everyPage = (given: Given) => {
  const first = open(given);
  return [first, ...Array.from({ length: first.pages - 1 }, (_, i) => open(given, { page: i + 2 }))];
};
const partsOf = (page: ReturnType<typeof open>) => page.file?.sections ? page.file.sections.flatMap(s => s.parts) : page.shown;

const conversation = Array.from({ length: 60 }, (_, i) =>
  `### Message ${i + 1} · ${i % 2 ? 'assistant' : 'user'} · ${i % 2 ? 'Helper' : 'Sam'} · time unknown\n\n${Array.from({ length: i === 7 ? 900 : 12 }, (_, k) => `> Line ${k + 1} of message ${i + 1}: words “quoted” & <plain> **strong**, café 🙂.`).join('\n')}`).join('\n\n');
const markdown = Array.from({ length: 80 }, (_, i) => `# Part ${i + 1}\n\n${`A sentence of part ${i + 1}. `.repeat(60)}\n\n\`\`\`\ncode ${i}\n\`\`\``).join('\n\n');
const oneLine = 'word '.repeat(120_000);
const pdf = (() => {
  let text = '';
  const parts: ReadingPart[] = [];
  for (let n = 1; n <= 300; n++) {
    if (text) text += '\n\n';
    const startChar = text.length;
    if (n % 50 !== 0) text += Array.from({ length: 40 }, (_, k) => `Invented page ${n}, line ${k + 1}: the ferry leaves at noon.`).join('\n');
    parts.push(part({ kind: 'page', number: n, startChar, endChar: text.length, state: n % 50 === 0 ? 'no_text' : 'read' }));
  }
  return { text, parts };
})();
const sheet = (() => {
  const rows = Array.from({ length: 3000 }, (_, r) => Array.from({ length: 8 }, (_, c) => `r${r + 1}c${c + 1}`).join('\t'));
  const text = rows.join('\n');
  return { text, parts: [part({ kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: text.length, lineRuns: [[1, 1, 3000]] })] };
})();

describe('one page of a reading', () => {
  for (const [name, given] of Object.entries<Given>({ conversation: { text: conversation }, markdown: { text: markdown }, 'one long line': { text: oneLine }, pdf, sheet })) {
    test(`${name}: the pages together show every character the whole layout shows, once, and each is small`, () => {
      const pages = everyPage(given);
      assert.ok(pages.length > 3, `${pages.length} pages`);
      const whole = readingLayout(given.text, {}, given.parts).blocks.flatMap(b => b.ranges.filter(([a, b2]) => b2 > a).map(([a, b2]) => given.text.slice(a, b2)));
      const shown = pages.flatMap(p => partsOf(p).flatMap(part => part.block.ranges.filter(([a, b]) => b > a).map(([a, b]) => {
        assert.ok(a >= p.text.start && b <= p.text.start + p.text.text.length, 'the page carries the text it shows');
        const words = p.text.text.slice(a - p.text.start, b - p.text.start);
        assert.equal(words, given.text.slice(a, b), 'at the whole text\'s offsets');
        return words;
      })));
      assert.equal(shown.join(''), whole.join(''));
      pages.forEach((p, i) => {
        assert.deepEqual([p.page, p.pages, p.length], [i + 1, pages.length, given.text.length]);
        assert.equal(p.text.line, given.text.slice(0, p.text.start).split('\n').length);
        assert.equal(p.bounds.end, pages[i + 1]?.bounds.start ?? given.text.length + 1);
        const size = Buffer.byteLength(JSON.stringify(p));
        assert.ok(size <= 100_000, `page ${i + 1} is ${size} bytes`);
      });
    });
  }

  test('a file: headings by the whole file, the parts with no text named, whichever page is read', () => {
    const last = open(pdf, { page: 10_000 });
    assert.equal(last.page, last.pages);
    assert.match(last.file!.words!, /to 300 of 300$/);
    assert.equal(last.file!.sections!.at(-1)!.heading, 'Page 300 of 300');
    assert.equal(last.file!.sections!.at(-1)!.noText, true);
    assert.deepEqual(open(pdf).file!.noText, { count: 6, words: ['Pages 50, 100, 150, 200, 250 and 300'] });
    assert.equal(open(pdf).file!.main, 'page');
    const row = open(sheet, { page: 2 }).file!.sections![0]!;
    assert.deepEqual([row.number, row.kind, row.continued, row.heading], [1, 'sheet', true, 'Sheet: Prices, continued']);
    assert.equal(row.rows![0]!.cells.length, 8);
  });

  test('a mark opens the page it starts on, with its words, its place and the way to the next one', () => {
    const at = pdf.text.indexOf('Invented page 210, line 3');
    const marks = [
      mark(1, 0, 10), mark(2, 20, 40, { kind: 'fact', reviewState: 'candidate' }), mark(3, at, at + 25),
      mark(4, at + 100, at + 120, { kind: 'fact' }), mark(5, pdf.text.length - 90, pdf.text.length - 80, { reviewState: 'rejected' }),
    ];
    const got = open({ ...pdf, marks }, { mark: id(3) });
    assert.deepEqual([got.opened?.by, got.opened?.text, got.opened?.message], ['mark', 'Invented page 210, line 3', null]);
    assert.deepEqual(got.opened?.place, { kind: 'page', from: 210, to: 210 });
    assert.ok(got.bounds.start <= at && at < got.bounds.end);
    assert.deepEqual(got.marks.map(m => m.evidenceId), [id(3), id(4)], 'only this page\'s marks');
    assert.deepEqual([got.marked.total, got.marked.waiting, got.marked.kinds, got.marked.copyRecords], [5, 1, { decision: 3, fact: 2 }, 4]);
    assert.deepEqual([got.marked.previous, got.marked.next, got.marked.first, got.marked.last], [id(2), id(4), id(1), id(5)]);
    assert.deepEqual(got.marked.pages, [{ page: 1, marks: 2 }, { page: got.pages, marks: 1 }]);
    // A filter that keeps the open mark moves among those it keeps; one that leaves it out, among all.
    const decisions = open({ ...pdf, marks }, { mark: id(3), show: 'decision' }).marked;
    assert.deepEqual([decisions.listed, decisions.previous, decisions.next], [3, id(1), id(5)]);
    const waiting = open({ ...pdf, marks }, { mark: id(3), show: 'waiting' }).marked;
    assert.deepEqual([waiting.listed, waiting.previous, waiting.next, waiting.pages], [1, id(2), id(4), [{ page: 1, marks: 1 }]]);
    // An unknown mark opens the page asked for.
    assert.deepEqual([open({ ...pdf, marks }, { mark: id(99), page: 2 }).page, open({ ...pdf, marks }, { mark: id(99) }).opened], [2, null]);
    // The records marked here, for "Add to an existing record": rejected ones left out.
    assert.deepEqual(open({ ...pdf, marks }, { records: '1' }).records?.map(r => r.id), [1001, 1002, 1003, 1004].map(id));
    assert.equal(got.records, null);
  });

  test('a picked passage comes before a mark; one that is not a passage of this text is not opened', () => {
    const at = conversation.indexOf('Line 5 of message 40');
    const got = open({ text: conversation, marks: [mark(1, 0, 5)] }, { select: `${at}-${at + 20}`, mark: id(1) });
    assert.deepEqual([got.opened?.by, got.opened?.text, got.opened?.message?.index, got.opened?.message?.whole], ['select', 'Line 5 of message 40', 40, true]);
    assert.ok(got.page > 1);
    for (const select of ['5-5', '9-3', `0-${conversation.length + 1}`, '0-4001']) assert.equal(open({ text: conversation }, { select }).opened, null, select);
  });

  test('a passage a link points to: the page it starts on, and the pages holding the rest', () => {
    const start = String(conversation.indexOf('Line 1 of message 8'));
    const end = String(conversation.indexOf('Line 1 of message 9'));
    const first = open({ text: conversation }, { start, end }).passage!.placed!;
    assert.deepEqual([first.near, first.messages, first.earlierPage], [false, [8], null]);
    assert.ok(first.laterPage);
    const rest = open({ text: conversation }, { start, end, page: first.laterPage! });
    assert.equal(rest.page, first.laterPage);
    assert.ok(rest.passage!.placed!.earlierPage && rest.passage!.placed!.here.length > 0);
    const over = open({ text: conversation }, { start, end: '99999999' });
    assert.deepEqual([over.passage!.cut, over.passage!.placed!.messages], [true, [8, 60]]);
    assert.deepEqual(open({ text: conversation }, { start: 'x', end: '4' }).passage, { cut: false, placed: null });
    assert.equal(open({ text: conversation }).passage, null);
  });

  test('blank text between two blocks is not sent: a long gap starts the next page', () => {
    const got = open({ text: `Before.${'\n'.repeat(PAGE_GAP_MAX * 5)}After.` });
    assert.deepEqual([got.pages, got.text.text], [2, 'Before.']);
    assert.deepEqual([open({ text: '' }).pages, open({ text: '' }).text.text, open({ text: '', parts: [] }).file?.words], [1, '', null]);
  });
});
