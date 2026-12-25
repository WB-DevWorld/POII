import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ReadingBlock, ReadingLayout } from '@poii/contracts';
import { readerPassageHref, renderLines, spanHref, type Span } from '../src/lib/offsets';
import { STATED_NAME_MAX } from '@poii/contracts/reader';
import {
  passageExact, passageNotes, passageRequest, passageWhere, placePassage, writtenSpeakerName, type WrittenNameView,
} from '../src/lib/reader-passage';
import { readingPages } from '../src/lib/reading';

// The API's own layout code, so the placing is checked against the layouts the Reader really gets. A pure file with
// no imports; nothing of the API runs here. It is loaded by a path worked out at run time, not imported, because the
// web app's image is built from apps/web alone and typechecks the tests there, where apps/api is not present.
const { readingLayout } = require(join(__dirname, '..', '..', 'api', 'src', 'domain', 'reading-layout')) as {
  readingLayout: (text: string, origin?: Record<string, unknown>) => ReadingLayout;
};

const fixture = (name: string) => readFileSync(join(__dirname, '..', '..', '..', 'fixtures', name), 'utf8');
const FIXTURES = ['decision-chain.md', 'intent-vs-observed.md', 'price-conflict.md'];

function place(text: string, span: Span, origin: Record<string, unknown> = {}, budget?: number, wantedPage?: number) {
  const blocks = readingLayout(text, origin).blocks as ReadingBlock[];
  const pages = readingPages(blocks, text, [], [], budget);
  return { blocks, pages, placed: placePassage(blocks, text, pages, span, wantedPage) };
}

const between = (text: string, from: string, to: string): Span => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length;
  assert.ok(start >= 0 && end > start, `not found: ${from} … ${to}`);
  return { start, end };
};
const of = (text: string, needle: string): Span => between(text, needle, needle);
const words = (text: string, pieces: ReadonlyArray<{ start: number; end: number }>) => pieces.map(p => text.slice(p.start, p.end));

/** A conversation as the importer stores it: a header line per message, every line of a message quoted with "> ". */
function conversation(messages: Array<[role: 'user' | 'assistant', lines: string[]]>): string {
  const out = ['# A made-up conversation', ''];
  messages.forEach(([role, lines], i) => {
    out.push(`### Message ${i + 1} · ${role} · ${role === 'user' ? 'Sam' : 'Assistant'} · time unknown`, '', ...lines.map(l => (l ? `> ${l}` : '>')), '');
  });
  return out.join('\n');
}

test('the Reader reads start and end by the details page’s rule', () => {
  assert.deepEqual(passageRequest(undefined, undefined, 100), { asked: false });
  assert.deepEqual(passageRequest('3', '9', 100), { asked: true, span: { start: 3, end: 9 }, cut: false });
  assert.deepEqual(passageRequest('90', '150', 100), { asked: true, span: { start: 90, end: 100 }, cut: true }, 'an end past the text stops at its end, and says so');
  for (const [start, end] of [['9', '3'], ['5', '5'], ['100', '120'], ['a', '9'], ['3', undefined], [undefined, '9'], ['-1', '4'], ['1.5', '4']] as const) {
    assert.deepEqual(passageRequest(start, end, 100), { asked: true, span: null }, `${start}–${end} is asked for but is no passage of this text`);
  }
});

test('readerPassageHref carries what spanHref carries, to the Reader: the same query and the same #span', () => {
  const id = '0190a8c0-0000-7000-8000-000000000001';
  assert.equal(readerPassageHref(id, 'r1', 3, 9), `/sources/${id}/read?revision=r1&start=3&end=9#span`);
  assert.equal(readerPassageHref(id, null, 3, 9), `/sources/${id}/read?start=3&end=9#span`);
  for (const revision of ['r1', null, undefined]) {
    const old = new URL(spanHref(id, revision, 12, 40), 'http://poii.test');
    const reader = new URL(readerPassageHref(id, revision, 12, 40), 'http://poii.test');
    assert.equal(reader.pathname, `${old.pathname}/read`);
    assert.equal(reader.search, old.search, 'a redirect that keeps the query lands on the same passage');
    assert.equal(reader.hash, old.hash);
  }
});

for (const name of FIXTURES) {
  test(`${name}: the Reader highlights the words the details page highlights, for a passage anywhere in it`, () => {
    const text = fixture(name);
    const { blocks } = place(text, { start: 0, end: 1 });
    const shown = new Uint8Array(text.length);
    for (const b of blocks) for (const [a, z] of b.ranges) shown.fill(1, a, z);
    // Nothing a person reads is outside what the Reader shows: only line breaks, spaces and a heading's "#".
    for (let i = 0; i < text.length; i++) if (!shown[i]) assert.match(text[i]!, /[\s#]/, `${name}: character ${i} is not shown`);

    // Passages: every line, every pair of lines, every sentence, and a spread of arbitrary ones (a fixed sequence).
    const spans: Span[] = [];
    let at = 0;
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (line.trim()) spans.push({ start: at, end: at + line.length });
      if (line.trim() && i + 2 < lines.length) spans.push({ start: at, end: at + line.length + 1 + lines[i + 1]!.length + 1 + lines[i + 2]!.length });
      at += line.length + 1;
    });
    for (const m of text.matchAll(/[A-Z][^.\n]{8,}\./g)) spans.push({ start: m.index, end: m.index + m[0].length });
    let seed = 12345;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 300; i++) {
      const start = next(text.length - 1);
      spans.push({ start, end: Math.min(text.length, start + 1 + next(400)) });
    }
    assert.ok(spans.length > 320);

    for (const span of spans) {
      const { placed } = place(text, span);
      // What the details page highlights: the passage, line by line (lib/offsets.ts renderLines).
      const detailsPage = renderLines(text, span).flatMap(l => l.segments.filter(sg => sg.highlighted));
      assert.equal(detailsPage.map(sg => sg.text).join(''), text.slice(span.start, span.end).replace(/[\r\n]/g, ''));
      // The Reader highlights exactly the characters of the passage that it shows as text …
      let expected = '';
      for (let i = span.start; i < span.end; i++) if (shown[i]) expected += text[i];
      assert.equal(words(text, placed.pieces).join(''), expected, `${name} ${span.start}–${span.end}`);
      // … each of them inside what the details page highlights, never a character more …
      for (const piece of placed.pieces) {
        assert.ok(detailsPage.some(sg => sg.start <= piece.start && sg.start + sg.text.length >= piece.end), `${name} ${span.start}–${span.end}: ${piece.start}`);
      }
      // … and all it leaves out of the details page's highlight is layout: spaces and heading marks, no words.
      const readerChars = words(text, placed.pieces).join('').replace(/\s/g, '');
      const detailsChars = detailsPage.map(sg => sg.text).join('').replace(/\s/g, '');
      if (!placed.near) assert.equal(detailsChars.replace(/#/g, ''), readerChars.replace(/#/g, ''), `${name} ${span.start}–${span.end}`);
      assert.equal(placed.speakerLine, false);
      assert.equal(placed.page, 1);
      assert.equal(placed.here.length, placed.pieces.length);
      if (placed.near) {
        assert.doesNotMatch(text.slice(span.start, span.end), /[^\s#]/, 'only a passage of blank space or heading marks has nothing to highlight');
        assert.notEqual(placed.anchor, null, 'and the nearest text is found');
      } else {
        assert.equal(placed.anchor, placed.pieces[0]!.start);
        assert.equal(passageExact(placed, false), true);
        assert.deepEqual(passageNotes(placed, false), []);
      }
    }
  });
}

test('decision-chain.md: the owner’s decision, as a record quotes it, is highlighted word for word', () => {
  const text = fixture('decision-chain.md');
  const decision = 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.';
  const { placed } = place(text, of(text, decision));
  assert.deepEqual(words(text, placed.pieces), [decision]);
  assert.equal(passageWhere(placed), '', 'a document names no message');
  // Across the heading line and the speaker line under it: both lines, without the heading's "# ".
  const top = between(text, '# Lanternfish queue decision', 'an AI assistant.');
  assert.deepEqual(words(text, place(text, top).placed.pieces), [
    'Lanternfish queue decision — chat transcript (fictional)',
    'Project: Lanternfish (an invented order-routing service). Participants: Mara (owner), an AI assistant.',
  ]);
});

test('a conversation: a passage in one message, across lines, and starting inside the "> " markers', () => {
  const text = conversation([
    ['user', ['We need a queue.', 'What should we use?']],
    ['assistant', ['Use BullMQ on the Redis you run.', '', 'It avoids a new broker.']],
    ['user', ['Decision: BullMQ for release one.']],
  ]);
  const origin = { importedFrom: 'chatgpt-export' };
  assert.equal(readingLayout(text, origin).kind, 'conversation');

  const one = place(text, of(text, 'BullMQ on the Redis'), origin).placed;
  assert.deepEqual(words(text, one.pieces), ['BullMQ on the Redis']);
  assert.deepEqual(one.messages, [2]);
  assert.equal(passageWhere(one), 'in message 2');
  assert.equal(passageExact(one, false), true);

  // Two lines of one message: the raw passage holds "\n> " between them; the words are highlighted, the marker is not.
  const twoLines = place(text, between(text, 'We need a queue.', 'What should we use?'), origin).placed;
  assert.deepEqual(words(text, twoLines.pieces), ['We need a queue.', 'What should we use?']);
  assert.equal(twoLines.speakerLine, false);
  assert.equal(passageExact(twoLines, false), true, 'quote markers and line breaks are layout: nothing to explain');

  // Starting on the ">" of the quote marker, and one starting on the space after it: the highlight starts at the words.
  const line = text.indexOf('> Use BullMQ');
  for (const start of [line, line + 1]) {
    const inMarker = place(text, { start, end: line + 2 + 'Use BullMQ'.length }, origin).placed;
    assert.deepEqual(words(text, inMarker.pieces), ['Use BullMQ']);
    assert.equal(inMarker.anchor, line + 2);
    assert.equal(passageExact(inMarker, false), true);
  }

  // Over the empty quoted line (">") in the middle of message 2.
  const overBlank = place(text, between(text, 'Use BullMQ', 'a new broker.'), origin).placed;
  assert.deepEqual(words(text, overBlank.pieces), ['Use BullMQ on the Redis you run.', 'It avoids a new broker.']);
  assert.equal(passageExact(overBlank, false), true);
});

test('a conversation: a passage across two messages highlights both and says that the speaker line between is not highlighted', () => {
  const text = conversation([
    ['user', ['We need a queue.', 'What should we use?']],
    ['assistant', ['Use BullMQ on the Redis you run.']],
    ['user', ['Decision: BullMQ for release one.']],
  ]);
  const { placed } = place(text, between(text, 'What should we use?', 'Use BullMQ'));
  assert.deepEqual(words(text, placed.pieces), ['What should we use?', 'Use BullMQ']);
  assert.deepEqual(placed.messages, [1, 2]);
  assert.equal(placed.speakerLine, true);
  assert.equal(placed.near, false);
  assert.equal(passageWhere(placed), 'in messages 1 to 2');
  assert.equal(passageExact(placed, false), false);
  assert.deepEqual(passageNotes(placed, false), [
    'The passage runs from message 1 into message 2. The lines between them that name who is speaking are part of it; the Reader shows those as message headings, so they are not highlighted.',
  ]);

  // From inside a speaker line into its message.
  const fromHeader = place(text, between(text, 'assistant · Assistant', 'Use BullMQ')).placed;
  assert.deepEqual(words(text, fromHeader.pieces), ['Use BullMQ']);
  assert.equal(fromHeader.speakerLine, true);
  assert.match(passageNotes(fromHeader, false)[0]!, /^Part of the passage is a line that names who is speaking\./);
});

test('a passage with nothing to highlight opens the nearest text and says why', () => {
  const text = conversation([
    ['user', ['We need a queue.']],
    ['assistant', ['Use BullMQ on the Redis you run.']],
  ]);
  // Only the line naming the speaker of message 2: the message's first words are the nearest place.
  const header = place(text, of(text, '### Message 2 · assistant · Assistant · time unknown')).placed;
  assert.deepEqual(header.pieces, []);
  assert.equal(header.near, true);
  assert.equal(header.anchor, text.indexOf('Use BullMQ'));
  assert.equal(passageExact(header, false), false);
  assert.match(passageNotes(header, false)[0]!, /^The passage is a line that names who is speaking\./);

  // Only blank space and a quote marker.
  const marker = text.indexOf('> We need');
  const blank = place(text, { start: marker - 1, end: marker + 2 }).placed;
  assert.equal(blank.near, true);
  assert.equal(blank.speakerLine, false);
  assert.equal(blank.anchor, marker + 2);
  assert.match(passageNotes(blank, false)[0]!, /^The passage holds no words/);

  // After the last text: the nearest place is the last text there is.
  const padded = `${text}\n\n\n`;
  const tail = place(padded, { start: padded.length - 2, end: padded.length }).placed;
  assert.equal(tail.near, true);
  assert.equal(tail.anchor, padded.indexOf('Use BullMQ'));

  // A text with nothing to show at all.
  const empty = place('\n\n \n', { start: 0, end: 2 }).placed;
  assert.equal(empty.anchor, null);
  assert.deepEqual(passageNotes(empty, false), ['This version has no text to show it in.']);
  // An end past the end of the text is said too.
  assert.equal(passageNotes(place(text, of(text, 'We need a queue.')).placed, true).length, 1);
});

test('a Claude Code capture: the prompt lines are text, the "--- N · user prompt ---" lines are headings', () => {
  const text = ['--- 1 · user prompt · 2026-03-02T09:14:00.000Z ---', 'Add a retry to the upload.', '', '--- 2 · user prompt · 2026-03-02T09:20:00.000Z ---', 'Now cap it at three tries.', ''].join('\n');
  const origin = { importedFrom: 'claude-code-hook' };
  assert.equal(readingLayout(text, origin).format, 'claude_code_hook');
  const both = place(text, between(text, 'retry to the upload.', 'Now cap it'), origin).placed;
  assert.deepEqual(words(text, both.pieces), ['retry to the upload.', 'Now cap it']);
  assert.deepEqual(both.messages, [1, 2]);
  assert.equal(both.speakerLine, true);
});

test('a long conversation: the passage opens the page it starts on, and one running over a page leads on', () => {
  const sentence = 'the depot opens at six and the drivers load the vans before the morning round. ';
  const long = (n: number) => sentence.repeat(n).trim();
  const text = conversation([
    ['user', [long(40)]],
    ['assistant', [long(400)]],
    ['user', ['Decision: the depot opens at six from March.']],
  ]);
  const budget = 12_000;
  const first = place(text, of(text, 'the depot opens at six and'), {}, budget);
  assert.ok(first.pages.length >= 5, `pages: ${first.pages.length}`);
  assert.equal(first.placed.page, 1);

  // A passage far into the second message, wholly on a later page.
  const start = text.indexOf('> the depot', text.indexOf('### Message 2')) + 2 + sentence.length * 200;
  const middle = place(text, { start, end: start + 60 }, {}, budget).placed;
  assert.ok(middle.page > 2, `page ${middle.page}`);
  assert.deepEqual(words(text, middle.here), [text.slice(start, start + 60)]);
  assert.equal(middle.anchor, start);
  assert.equal(middle.earlierPage, null);
  assert.equal(middle.laterPage, null);
  assert.equal(passageExact(middle, false), true);
  assert.deepEqual(middle.messages, [2]);

  // The decision in the last message is on the last page.
  const last = place(text, of(text, 'Decision: the depot opens at six from March.'), {}, budget);
  assert.equal(last.placed.page, last.pages.length);

  // A passage over the end of a page: it opens where it starts, shows that part, and names the page with the rest.
  const { pages } = first;
  const edge = pages[2]!.start;
  const span = { start: edge - 50, end: edge + 50 };
  const over = place(text, span, {}, budget).placed;
  assert.equal(over.page, 2);
  assert.equal(words(text, over.here).join(''), text.slice(span.start, edge));
  assert.equal(over.laterPage, 3);
  assert.equal(over.earlierPage, null);
  assert.equal(passageExact(over, false), false);
  // Asked for with the next page, the rest is shown there; with a page holding none of it, the passage opens where it starts.
  const rest = place(text, span, {}, budget, 3).placed;
  assert.equal(rest.page, 3);
  assert.equal(words(text, rest.here).join(''), text.slice(edge, span.end));
  assert.equal(rest.anchor, edge);
  assert.equal(rest.earlierPage, 2);
  assert.equal(rest.laterPage, null);
  assert.equal(place(text, span, {}, budget, 5).placed.page, 2);
  // The parts on both pages are the passage, nothing lost at the cut.
  assert.equal(words(text, over.pieces).join(''), text.slice(span.start, span.end));
});

test('the written name of a marked passage: only the source’s own, only of one whole message, never cut', () => {
  const view = (speaker: string, over: { whole?: boolean; format?: WrittenNameView['format']; kind?: WrittenNameView['source']['kind']; origin?: Record<string, unknown> } = {}): WrittenNameView => ({
    source: { kind: over.kind ?? 'paste', origin: over.origin ?? {} }, format: over.format ?? 'conversation_import',
    opened: { message: { index: 1, role: 'user', speaker, at: null, whole: over.whole ?? true } },
  });
  // As the layout really reads it out of a pasted chat.
  const block = readingLayout(conversation([['user', ['The sale moves to Sunday.']]])).blocks.find(b => b.type === 'message');
  assert.ok(block?.type === 'message');
  assert.equal(writtenSpeakerName(view(block.speaker)), 'Sam');
  assert.equal(writtenSpeakerName(view('Mira · site office', { kind: 'upload', origin: { fileName: 'chat.md' } })), 'Mira · site office');

  assert.equal(writtenSpeakerName({ ...view('Mira'), opened: null }), null, 'nothing picked');
  assert.equal(writtenSpeakerName({ ...view('Mira'), opened: { message: null } }), null, 'not in a message');
  assert.equal(writtenSpeakerName(view('Mira', { whole: false })), null, 'it runs on into another message');
  // Lines POII wrote itself name no one.
  assert.equal(writtenSpeakerName(view('Account user (ChatGPT export)', { kind: 'import', origin: { importedFrom: 'chatgpt-export' } })), null);
  assert.equal(writtenSpeakerName(view('the person, as retold by Claude', { kind: 'import', origin: { importedFrom: 'capture' } })), null);
  assert.equal(writtenSpeakerName(view('user prompt', { format: 'claude_code_hook' })), null);
  assert.equal(writtenSpeakerName(view('Owner', { kind: 'chat' })), null);
  // What the API would refuse is not offered.
  assert.equal(writtenSpeakerName(view('x'.repeat(STATED_NAME_MAX)))?.length, STATED_NAME_MAX);
  assert.equal(writtenSpeakerName(view('x'.repeat(STATED_NAME_MAX + 1))), null);
  for (const bad of ['  ', 'Mira\tTobin']) assert.equal(writtenSpeakerName(view(bad)), null);
});
