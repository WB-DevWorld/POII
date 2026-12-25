import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadingBlock } from '@poii/contracts';
import { markdownSpans } from '../src/lib/markdown';
import {
  PAGE_COSTS, PAGE_WEIGHT, blockHasMark, coveringMark, filterParam, foldRuns, headingTitle, idParam, markStateOf, matchesFilter, outlineOf, pageOf,
  pageParam, piecesOf, primaryMark, readingPages, readingReturn, shownText, type ReadingPage, importPreamble, waitingIn,
} from '../src/lib/reading';

const mark = (evidenceId: string, startChar: number, endChar: number) => ({ evidenceId, startChar, endChar });

test('a slice is cut where marks start and end; each piece names the marks covering it', () => {
  const marks = [mark('a', 5, 15), mark('b', 10, 30), mark('c', 40, 50)];
  assert.deepEqual(piecesOf([0, 20], marks), [
    { start: 0, end: 5, marks: [] },
    { start: 5, end: 10, marks: ['a'] },
    { start: 10, end: 15, marks: ['a', 'b'] },
    { start: 15, end: 20, marks: ['b'] },
  ]);
  assert.deepEqual(piecesOf([20, 25], marks), [{ start: 20, end: 25, marks: ['b'] }], 'a mark running across the slice');
  assert.deepEqual(piecesOf([30, 40], marks), [{ start: 30, end: 40, marks: [] }], 'marks that only touch the edges');
  assert.deepEqual(piecesOf([7, 7], marks), [{ start: 7, end: 7, marks: [] }], 'an empty line');
  assert.deepEqual(piecesOf([0, 10], [mark('z', 3, 3)]), [{ start: 0, end: 10, marks: [] }], 'an empty passage marks nothing');
});

test('the pieces of a slice put back together are the slice', () => {
  const text = 'The decision: we keep one region. Costs stay low.';
  const marks = [mark('a', 4, 12), mark('b', 14, 33), mark('c', 20, 40)];
  const pieces = piecesOf([0, text.length], marks);
  assert.equal(pieces.map(p => text.slice(p.start, p.end)).join(''), text);
});

test('of overlapping marks the shortest passage is shown', () => {
  const byId = new Map([['a', mark('a', 0, 50)], ['b', mark('b', 10, 20)]]);
  assert.equal(primaryMark(['a', 'b'], byId)?.evidenceId, 'b');
  assert.equal(primaryMark([], byId), undefined);
});

test('the state of a mark: replaced only when a confirmed successor exists', () => {
  assert.equal(markStateOf({ reviewState: 'candidate', supersededByReviewState: null }), 'candidate');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: null }), 'confirmed');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: 'candidate' }), 'confirmed');
  assert.equal(markStateOf({ reviewState: 'confirmed', supersededByReviewState: 'confirmed' }), 'replaced');
  assert.equal(markStateOf({ reviewState: 'rejected', supersededByReviewState: null }), 'rejected');
});

// ----- pages by size -----

/** A document of paragraphs, one line each, blank lines between, and its blocks. */
function paragraphs(lines: readonly string[]): { text: string; blocks: ReadingBlock[] } {
  const blocks: ReadingBlock[] = [];
  let text = '';
  for (const line of lines) {
    if (text) text += '\n\n';
    blocks.push({ type: 'paragraph', start: text.length, end: text.length + line.length, ranges: [[text.length, text.length + line.length]] });
    text += line;
  }
  return { text, blocks };
}

/** Every offset the pages show, in order: the parts' slices, a cut slice put back together. */
function shownOffsets(pages: readonly ReadingPage[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const p of pages) {
    for (const part of p.parts) {
      for (const [a, b] of part.block.ranges) {
        const last = out[out.length - 1];
        if (last && last[1] === a && a !== b) last[1] = b;
        else out.push([a, b]);
      }
    }
  }
  return out;
}

const weightOf = (chars: number) => PAGE_COSTS.block + PAGE_COSTS.line + 2 * chars;

test('a long text is paged by size: whole blocks while they fit, in order, each exactly once', () => {
  const { text, blocks } = paragraphs(Array.from({ length: 50 }, (_, i) => `Paragraph ${String(i).padStart(2, '0')} ${'word '.repeat(30)}`.trim()));
  const budget = weightOf(blocks[0]!.end - blocks[0]!.start) * 7 + 10; // seven paragraphs a page
  const pages = readingPages(blocks, text, [], [], budget);
  assert.deepEqual(pages.map(p => p.parts.length), [7, 7, 7, 7, 7, 7, 7, 1]);
  assert.deepEqual(pages.flatMap(p => p.parts.map(part => part.at)), blocks.map((_, i) => i));
  for (const part of pages.flatMap(p => p.parts)) {
    assert.equal(part.block, blocks[part.at], 'a block that fits is shown whole, as the layout has it');
    assert.equal(part.continued || part.continues, false);
  }
  assert.equal(pages[0]!.start, 0);
  for (let i = 1; i < pages.length; i++) assert.equal(pages[i]!.start, blocks[i * 7 - 1]!.end, 'a page answers from where the one before ends');

  // The default budget holds about 20,000 characters of plain prose, and one page is always there.
  const prose = paragraphs(Array.from({ length: 400 }, () => 'We keep one region for now and review the costs every month.'.repeat(10)));
  const shown = readingPages(prose.blocks, prose.text)[0]!.parts.reduce((n, p) => n + p.block.end - p.block.start, 0);
  assert.ok(shown > 18_000 && shown <= PAGE_WEIGHT / 2, String(shown));
  assert.deepEqual(readingPages([], ''), [{ start: 0, parts: [] }]);
});

test('a block longer than a page is cut into parts between words, and nothing of it is lost or repeated', () => {
  const words = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
  const { text, blocks } = paragraphs(['Before.', words, 'After.']);
  const pages = readingPages(blocks, text, [], [], 4000);
  const parts = pages.flatMap(p => p.parts).filter(p => p.at === 1);
  assert.ok(parts.length > 5, String(parts.length));
  assert.deepEqual(parts.map(p => [p.continued, p.continues]), parts.map((_, i) => [i > 0, i < parts.length - 1]));
  assert.ok(pages.every(p => p.parts.filter(q => q.at === 1).length <= 1), 'at most one part a page');
  for (const part of parts.slice(1)) {
    const [a] = part.block.ranges[0]!;
    assert.equal(text[a - 1], ' ', 'a part begins right after a space');
    assert.notEqual(text[a], ' ');
    assert.equal(part.block.start, blocks[1]!.start, "a part keeps the block's own start and end");
  }
  assert.deepEqual(shownOffsets(pages), blocks.map(b => b.ranges[0]!), 'the parts put back together are the text, every offset unchanged');
  for (const p of pages) assert.ok(p.parts.length > 0);
  // Where a passage opens: the page showing its first character.
  for (const [i, p] of pages.entries()) {
    for (const [a, b] of p.parts.flatMap(part => part.block.ranges)) {
      assert.equal(pageOf(pages, a), i + 1);
      assert.equal(pageOf(pages, b - 1), i + 1);
    }
  }
});

test('a message longer than a page keeps all its lines, and a line longer than a page is cut too', () => {
  const lines = ['short line', 'x'.repeat(9000), 'last line'];
  const header = '### Message 1 · user · Sam · time unknown';
  const text = `${header}\n\n${lines.map(l => `> ${l}`).join('\n')}`;
  let at = header.length + 2;
  const ranges = lines.map(l => {
    const r: [number, number] = [at + 2, at + 2 + l.length];
    at += l.length + 3;
    return r;
  });
  const message: ReadingBlock = { type: 'message', index: 1, role: 'user', speaker: 'Sam', at: null, start: 0, end: text.length, ranges };
  const pages = readingPages([message], text, [], [], 6000);
  assert.ok(pages.length >= 3, String(pages.length));
  assert.deepEqual(shownOffsets(pages), ranges, 'a cut without a space is a hard cut, and still loses nothing');
  assert.equal(pageOf(pages, 0), 1, 'the header opens the first part');
  assert.equal(pageOf(pages, text.length - 1), pages.length);
});

test('a very long line is weighed once, not once a page: three million characters page in well under a second', () => {
  const { text, blocks } = paragraphs(['word '.repeat(600_000).trim()]);
  const started = performance.now();
  const pages = readingPages(blocks, text);
  const took = performance.now() - started;
  assert.ok(pages.length > 100, String(pages.length));
  assert.deepEqual(shownOffsets(pages), blocks.map(b => b.ranges[0]!));
  assert.ok(took < 1500, `${Math.round(took)} ms`);
});

test('a cut avoids the inside of a mark, and never splits a character written as two code units', () => {
  const words = Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ');
  const { text, blocks } = paragraphs([words]);
  const free = readingPages(blocks, text, [], [], 1600);
  const firstCut = free[1]!.parts[0]!.block.ranges[0]![0];
  // A mark around the place it would cut: the cut moves before the mark.
  const mark = { startChar: firstCut - 40, endChar: firstCut + 40, record: { title: 'A decision' } };
  const marked = readingPages(blocks, text, [mark], [], 1600 + PAGE_COSTS.mark + 4 * 'A decision'.length + PAGE_COSTS.marked);
  const cut = marked[1]!.parts[0]!.block.ranges[0]![0];
  assert.ok(cut <= mark.startChar || cut >= mark.endChar, `cut ${cut} is outside the mark ${mark.startChar}-${mark.endChar}`);
  assert.equal(pageOf(marked, mark.startChar), cut <= mark.startChar ? 2 : 1, 'the mark opens the page that shows its start');

  const faces = '😀'.repeat(2000);
  const emoji = paragraphs([faces]);
  const pages = readingPages(emoji.blocks, emoji.text, [], [], 3000);
  for (const p of pages.slice(1)) {
    const [a] = p.parts[0]!.block.ranges[0]!;
    assert.equal(a % 2, 0, 'a part starts on a whole character');
  }
  assert.deepEqual(shownOffsets(pages), emoji.blocks.map(b => b.ranges[0]!));
});

test('what a page holds is weighed as the response sends it: escaped and multi-byte characters, styling and marks weigh more', () => {
  const holds = (line: string, marks: Parameters<typeof readingPages>[2] = [], styled = false) => {
    const { text, blocks } = paragraphs(Array.from({ length: 200 }, () => line));
    const pages = readingPages(blocks, text, marks, styled ? markdownSpans(text) : [], 20_000);
    return pages[0]!.parts.length;
  };
  const plain = holds('a'.repeat(100));
  assert.ok(holds('"'.repeat(100)) < plain / 2, 'quotes are escaped in both copies');
  assert.ok(holds('é'.repeat(100)) < plain, 'two bytes in UTF-8');
  assert.ok(holds('中'.repeat(100)) < holds('é'.repeat(100)), 'three bytes in UTF-8');
  assert.ok(holds('a `b` '.repeat(20), [], true) < holds('a `b` '.repeat(20)), 'each Markdown run is a span of its own');
  const { text } = paragraphs(Array.from({ length: 200 }, () => 'a'.repeat(100)));
  const marks = Array.from({ length: 40 }, (_, i) => ({ startChar: i * 102, endChar: i * 102 + 50, record: { title: 'A decision about the region' } }));
  assert.equal(text.slice(102, 104), 'aa');
  assert.ok(holds('a'.repeat(100), marks) < plain, 'marks add their labels');
});

test('a mark or a passage opens the page it starts on; an address past the text, the last page', () => {
  const { text, blocks } = paragraphs(Array.from({ length: 30 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(40)}`.trim()));
  const pages = readingPages(blocks, text, [], [], weightOf(blocks[0]!.end - blocks[0]!.start) * 4 + 10);
  assert.equal(pages.length, 8);
  assert.equal(pageOf(pages, 0), 1);
  assert.equal(pageOf(pages, blocks[3]!.end - 1), 1);
  assert.equal(pageOf(pages, blocks[4]!.start), 2);
  assert.equal(pageOf(pages, blocks[4]!.start - 1), 2, 'a blank line before a page opens the page after it');
  assert.equal(pageOf(pages, blocks[29]!.start + 3), 8);
  assert.equal(pageOf(pages, 999_999), 8);
  assert.equal(pageOf([{ start: 0, parts: [] }], 5), 1);
  assert.equal(pageParam('2', 3), 2);
  assert.equal(pageParam('9', 3), 3);
  for (const bad of [undefined, '', '0', '-1', '1.5', 'x']) assert.equal(pageParam(bad, 3), 1, String(bad));
});

test('the text shown for a block is its slices joined by line breaks', () => {
  const text = '> first line\n>\n> third';
  assert.equal(shownText(text, { ranges: [[2, 12], [14, 14], [17, 22]] }), 'first line\n\nthird');
});

test('only ids are accepted from the query string', () => {
  const id = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.equal(idParam(id), id);
  assert.equal(idParam(id.toUpperCase()), id);
  for (const bad of [undefined, '', 'x', `${id}x`, '../records']) assert.equal(idParam(bad), undefined);
});

test('a block has a mark when a passage meets one of the slices it shows', () => {
  const block = { ranges: [[10, 20], [22, 30]] as Array<[number, number]> };
  assert.equal(blockHasMark(block, [mark('a', 15, 40)]), true);
  assert.equal(blockHasMark(block, [mark('a', 0, 11)]), true);
  assert.equal(blockHasMark(block, [mark('a', 20, 22)]), false, 'only the hidden "> " between two lines');
  assert.equal(blockHasMark(block, [mark('a', 30, 50), mark('b', 0, 10)]), false, 'touching the edges is not meeting');
  assert.equal(blockHasMark(block, [mark('a', 12, 12)]), false, 'an empty passage marks nothing');
  assert.equal(blockHasMark(block, []), false);
});

test('runs of two or more foldable blocks fold into one; a single one stays, and every block keeps its index', () => {
  const quiet = (b: string) => b.startsWith('q');
  const runs = foldRuns(['m0', 'q1', 'q2', 'q3', 'm4', 'q5', 'm6', 'q7', 'q8'], quiet);
  assert.deepEqual(runs, [
    { fold: false, block: 'm0', at: 0 },
    { fold: true, blocks: [{ block: 'q1', at: 1 }, { block: 'q2', at: 2 }, { block: 'q3', at: 3 }] },
    { fold: false, block: 'm4', at: 4 },
    { fold: false, block: 'q5', at: 5 },
    { fold: false, block: 'm6', at: 6 },
    { fold: true, blocks: [{ block: 'q7', at: 7 }, { block: 'q8', at: 8 }] },
  ]);
  assert.deepEqual(foldRuns([], quiet), []);
  assert.deepEqual(foldRuns(['q0'], quiet), [{ fold: false, block: 'q0', at: 0 }]);
  const all = ['q0', 'q1', 'q2'];
  const flat = foldRuns(all, quiet).flatMap(r => (r.fold ? r.blocks.map(b => b.block) : [r.block]));
  assert.deepEqual(flat, all, 'folding never drops or reorders a block');
});

test('the mark filters: a kind, or waiting for review; anything else shows every mark', () => {
  for (const f of ['decision', 'requirement', 'fact', 'question', 'waiting']) assert.equal(filterParam(f), f);
  for (const bad of [undefined, '', 'all', 'Decision', 'candidate', 'decision ', 'x']) assert.equal(filterParam(bad), undefined, String(bad));
  const m = (kind: 'decision' | 'fact', reviewState: 'candidate' | 'confirmed' | 'rejected') => ({ record: { kind, reviewState } });
  assert.equal(matchesFilter(m('decision', 'confirmed'), 'decision'), true);
  assert.equal(matchesFilter(m('fact', 'candidate'), 'decision'), false);
  assert.equal(matchesFilter(m('fact', 'candidate'), 'waiting'), true);
  assert.equal(matchesFilter(m('decision', 'confirmed'), 'waiting'), false);
  assert.equal(matchesFilter(m('decision', 'rejected'), 'waiting'), false);
});

test('the mark standing for a labelled passage: the one quoting exactly it, else the shortest one around it', () => {
  const marks = [mark('wide', 0, 100), mark('narrow', 10, 40), mark('exact', 20, 30), mark('apart', 50, 60)];
  assert.equal(coveringMark(marks, 20, 30)?.evidenceId, 'exact');
  assert.equal(coveringMark(marks, 15, 35)?.evidenceId, 'narrow');
  assert.equal(coveringMark(marks, 35, 55)?.evidenceId, 'wide');
  assert.equal(coveringMark(marks.slice(1), 35, 55), undefined, 'no mark covers all of it');
  assert.equal(coveringMark([], 0, 1), undefined);
});

test('an action in the reading view goes back to the reading view only, keeping the version, the queue and the filter', () => {
  const source = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const revision = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const review = '2b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const evidence = '3b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return fd;
  };
  assert.equal(readingReturn(form({ readSource: source }), 'passage-labelled'), `/sources/${source}/read?notice=passage-labelled`);
  assert.equal(
    readingReturn(form({ readSource: source, readRevision: revision, readReview: review, readShow: 'fact' }), 'passage-labelled'),
    `/sources/${source}/read?revision=${revision}&review=${review}&show=fact&notice=passage-labelled`,
  );
  assert.equal(
    readingReturn(form({ readSource: source, readMark: evidence }), 'confirmed'),
    `/sources/${source}/read?mark=${evidence}&notice=confirmed#mark-${evidence}`,
  );
  assert.equal(readingReturn(form({ readSource: source }), 'marked', evidence), `/sources/${source}/read?mark=${evidence}&notice=marked#mark-${evidence}`);
  // A form in the panel's "Details" goes back to it; only that part, by its name.
  assert.equal(readingReturn(form({ readSource: source, readPanel: 'details' }), 'updated'), `/sources/${source}/read?panel=details&notice=updated#reader-panel`);
  assert.equal(
    readingReturn(form({ readSource: source, readRevision: revision, readPanel: 'details' }), 'updated'),
    `/sources/${source}/read?revision=${revision}&panel=details&notice=updated#reader-panel`,
  );
  assert.equal(readingReturn(form({ readSource: source, readPanel: 'marks#x' }), 'x'), `/sources/${source}/read?notice=x`);
  // Anything that is not an id or a known filter is dropped; without a source there is no way back.
  assert.equal(
    readingReturn(form({ readSource: source, readRevision: '../x', readReview: 'https://elsewhere.example', readShow: 'everything' }), 'x'),
    `/sources/${source}/read?notice=x`,
  );
  assert.equal(readingReturn(form({ readSource: '../../admin' }), 'x'), null);
  assert.equal(readingReturn(form({}), 'x'), null);
});

test('a heading reads in the outline without its Markdown markers', () => {
  assert.equal(headingTitle('## Standing requirements'), 'Standing requirements');
  assert.equal(headingTitle('# Adapt the **experience**, not the `person` #'), 'Adapt the experience, not the person');
  assert.equal(headingTitle('### snake_case stays'), 'snake_case stays');
  assert.equal(headingTitle('##   '), 'Untitled part');
  assert.equal(headingTitle(`# ${'word '.repeat(30)}`).length, 80);
  for (const [raw, title] of [['## Closed ##', 'Closed'], ['# Closed #  ', 'Closed'], ['# C#', 'C#'], ['# a # b', 'a # b'], ['# #', '#'], ['#', 'Untitled part'], [' ##', 'Untitled part']] as const) {
    assert.equal(headingTitle(raw), title, raw);
  }
});

test('a heading made to be slow to read is read at once: the text comes from imported files', () => {
  const n = 1_000_000;
  const hostile = [`# a${' '.repeat(n)}x`, `# a${' #'.repeat(n)}x`, `# a ${'#'.repeat(n)}x`, `# a${' '.repeat(n)}${'#'.repeat(n)}`, `# a${'\t \n'.repeat(n / 2)}#x`, `# a${'* `'.repeat(n)}`];
  const start = performance.now();
  const titles = hostile.map(headingTitle);
  // A time that grew with the square of the length would be minutes; a slow machine needs well under a second for each.
  assert.ok(performance.now() - start < 5_000, `${Math.round(performance.now() - start)} ms`);
  assert.deepEqual([titles[0], titles[3]], ['a x', 'a']);
  assert.ok(titles.every(title => title.length <= 80));
});

test('a document outline lists its headings, the marks in each part, and the page each is on', () => {
  const text = ['# Plan', 'Intro.', '## Requirements', 'One. Two.', '## Later', 'Three.', '#### Deep', 'Four.'].join('\n');
  const at = (s: string) => text.indexOf(s);
  const block = (type: 'heading' | 'paragraph', s: string, level?: number): ReadingBlock => {
    const start = at(s);
    const end = start + s.length;
    return (type === 'heading' ? { type, level: level!, start, end, ranges: [[start, end]] } : { type, start, end, ranges: [[start, end]] }) as ReadingBlock;
  };
  const blocks = [
    block('heading', '# Plan', 1), block('paragraph', 'Intro.'),
    block('heading', '## Requirements', 2), block('paragraph', 'One. Two.'),
    block('heading', '## Later', 2), block('paragraph', 'Three.'),
    block('heading', '#### Deep', 4), block('paragraph', 'Four.'),
  ];
  const marks = [{ startChar: at('One.') }, { startChar: at('Two.') }, { startChar: at('Four.') }];
  const one = readingPages(blocks, text);
  const outline = outlineOf({ kind: 'document', blocks }, text, marks, one);
  // "Plan" counts every mark under it; "Deep" is three levels down from the top and is left out.
  assert.deepEqual(
    outline.map(e => [e.title, e.depth, e.marks, e.page, e.at]),
    [['Plan', 0, 3, 1, 0], ['Requirements', 1, 2, 1, 2], ['Later', 1, 1, 1, 4]],
  );
  // A conversation, or a document with one heading, has no outline.
  assert.deepEqual(outlineOf({ kind: 'conversation', blocks }, text, marks, one), []);
  assert.deepEqual(outlineOf({ kind: 'document', blocks: blocks.slice(0, 2) }, text, marks, one), []);
  // A heading past the first page opens that page: pages of two blocks each here.
  const twos = readingPages(blocks, text, [], [], 2 * (PAGE_COSTS.block + PAGE_COSTS.line) + 2 * 30);
  assert.deepEqual(twos.map(p => p.parts.length), [2, 2, 2, 2]);
  assert.deepEqual(outlineOf({ kind: 'document', blocks }, text, marks, twos).map(e => e.page), [1, 2, 3]);
});

test('importPreamble takes the two lines the importer wrote, and nothing else', () => {
  const line = 'Imported conversation. Provider: ChatGPT. Origin key: chatgpt:1. Messages: 1. Order: as listed in the export.';
  const text = `Title\n${line}\nhello`;
  const part = (at: number, type: string, start: number, end: number) =>
    ({ at, block: { type, start, end, ranges: [[start, end]] } as unknown as ReadingBlock, continued: false, continues: false });
  const shown = [part(0, 'heading', 0, 5), part(1, 'note', 6, 6 + line.length), part(2, 'message', 7 + line.length, text.length)];
  const slice = (a: number, b: number) => text.slice(a, b);
  const view = { source: { kind: 'import' }, format: 'conversation_import' };
  assert.equal(importPreamble(view, shown, slice), 2);
  assert.equal(importPreamble({ ...view, source: { kind: 'paste' } }, shown, slice), 0, 'not a source the importer made');
  assert.equal(importPreamble({ ...view, format: 'plain' }, shown, slice), 0);
  assert.equal(importPreamble(view, shown, () => 'My own words.'), 0, 'other words before the first message');
  assert.equal(importPreamble(view, shown.slice(1), slice), 0, 'a later page');
  assert.equal(importPreamble(view, [shown[0]!, shown[1]!, part(2, 'note', 0, 1)], slice), 0, 'more than the two lines');
});

test('waitingIn finds each mark in the block its words end in', () => {
  const marks = [{ evidenceId: 'a', startChar: 2, endChar: 8 }, { evidenceId: 'b', startChar: 4, endChar: 14 }];
  assert.deepEqual(waitingIn({ ranges: [[0, 5], [6, 10]] }, marks).map(m => m.evidenceId), ['a']);
  assert.deepEqual(waitingIn({ ranges: [[12, 20]] }, marks).map(m => m.evidenceId), ['b']);
  assert.deepEqual(waitingIn({ ranges: [] }, marks), []);
});
