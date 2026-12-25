import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  actorName,
  conflictLines,
  conflictSourceList,
  conflictsFor,
  countLabel,
  describeTime,
  explainCode,
  formatDay,
  messageTime,
  fullDayWords,
  formatTime,
  headlineParts,
  humanize,
  inputFromIso,
  isoFromInput,
  latestPerRecord,
  lineRange,
  midSentence,
  modelName,
  parseConflictLines,
  searchCutAt,
  searchCutSentence,
  shortWhen,
  sinceWords,
  sourceOrigin,
  weekdayDay,
} from '../src/lib/format';
import { guessMediaType } from '../src/lib/upload';

test('since your last visit: the time today, the weekday and day this year, the full day before that (UTC)', () => {
  const now = new Date('2026-12-02T15:00:00.000Z');
  assert.equal(sinceWords('2026-12-02T09:05:00.000Z', now), 'since 09:05 UTC today');
  assert.equal(sinceWords('2026-11-26T18:30:00.000Z', now), 'since Thu 26 Nov');
  assert.equal(sinceWords('2025-12-30T10:00:00.000Z', now), 'since 30 Dec 2025');
  assert.equal(sinceWords('not a time', now), 'since not a time');
  assert.equal(weekdayDay('2026-11-26', now), 'Thu 26 Nov');
  assert.equal(weekdayDay('2025-11-26', now), '26 Nov 2025');
  // Home's date beside "Since your last visit", written out as the New look has it.
  assert.equal(fullDayWords('2026-12-02T09:05:00.000Z', now), 'Today, 09:05 UTC');
  assert.equal(fullDayWords('2026-11-30T18:30:00.000Z', now), 'Monday 30 November');
  assert.equal(fullDayWords('2025-12-30T10:00:00.000Z', now), 'Tuesday 30 December 2025');
  assert.equal(fullDayWords('not a time', now), 'not a time');
});

test('a row on Home says when, short: the time today, yesterday, the weekday this week, the day this year, the year before', () => {
  const now = new Date('2026-12-14T15:30:00.000Z');
  assert.equal(shortWhen('2026-12-14T15:02:00.000Z', now), 'today 15:02 UTC');
  assert.equal(shortWhen('2026-12-13T23:59:00.000Z', now), 'yesterday');
  assert.equal(shortWhen('2026-12-08T10:00:00.000Z', now), 'Tue 8 Dec');
  assert.equal(shortWhen('2026-11-30T10:00:00.000Z', now), '30 Nov');
  assert.equal(shortWhen('2025-12-30T10:00:00.000Z', now), '30 Dec 2025');
  assert.equal(shortWhen(null, now), '');
  assert.equal(shortWhen('not a time', now), 'not a time');
});

test('model ids and AI assistants read as people say them; every other name stays exactly as saved', () => {
  assert.equal(modelName('claude-opus-5-5'), 'Claude Opus 5.5');
  assert.equal(modelName('claude-haiku-4-5-20251001'), 'Claude Haiku 4.5');
  assert.equal(modelName('claude-sonnet-5'), 'Claude Sonnet 5');
  assert.equal(modelName('gpt-5.1-mini'), 'GPT-5.1 mini');
  assert.equal(modelName('gpt-4o'), 'GPT-4o');
  assert.equal(modelName('llama-3'), 'llama-3');
  assert.equal(actorName('Anthropic claude-opus-5-5'), 'Claude Opus 5.5 (Anthropic)');
  assert.equal(actorName('OpenAI gpt-5.1'), 'GPT-5.1 (OpenAI)');
  assert.equal(actorName('Anthropic some-new-model'), 'Anthropic some-new-model');
  assert.equal(actorName('Harbor Supply orders desk'), 'Harbor Supply orders desk');
  assert.equal(actorName('Owner'), 'Owner');
});

test('what changed lists each record once, at its latest change, newest first', () => {
  const change = (id: string, kind: string) => ({ record: { id }, kind });
  assert.deepEqual(
    latestPerRecord([change('a', 'edit'), change('b', 'reject'), change('a', 'create'), change('c', 'confirm'), change('b', 'create')]),
    [change('a', 'edit'), change('b', 'reject'), change('c', 'confirm')],
  );
  assert.deepEqual(latestPerRecord([]), []);
});

test('a label inside a sentence keeps its acronyms, and one line is "line"', () => {
  assert.equal(midSentence('Drafted by AI'), 'drafted by AI');
  assert.equal(midSentence('Exact quote'), 'exact quote');
  assert.equal(midSentence(''), '');
  assert.equal(lineRange(20, 20), 'line 20');
  assert.equal(lineRange(13, 15), 'lines 13–15');
});

test('formatDay names the UTC day, and passes null and non-dates through like formatTime', () => {
  assert.equal(formatDay('2026-11-30T23:30:00-02:00'), '1 Dec 2026');
  assert.equal(formatDay('2026-10-09T08:00:00Z'), '9 Oct 2026');
  assert.equal(formatDay(null), '');
  assert.equal(formatDay('not a date'), 'not a date');
});

test('formatTime renders UTC regardless of the server time zone', () => {
  assert.equal(formatTime('2026-03-04T16:02:00+01:00'), '4 Mar 2026, 15:02 UTC');
  assert.equal(formatTime(null), '');
  assert.equal(formatTime('not a date'), 'not a date');
});

test('describeTime keeps unknown, not applicable and conflicting explicit', () => {
  assert.deepEqual(describeTime('2026-03-04T16:02:00Z', 'known'), { text: '4 Mar 2026, 16:02 UTC', tone: 'known', conflicts: [] });
  assert.equal(describeTime(null, 'unknown').text, 'not known');
  assert.equal(describeTime('2026-03-04T16:02:00Z', 'unknown').text, 'not known');
  assert.equal(describeTime(null, 'not_applicable').text, 'not applicable');
  assert.equal(describeTime(null, 'known').tone, 'unknown');
  const conflicting = describeTime(null, 'conflicting', [
    { value: '2026-03-04T00:00:00Z', note: 'chat' },
    { value: '2026-03-06T00:00:00Z' },
    { value: null, note: 'ticket has no date' },
  ]);
  assert.equal(conflicting.text, 'sources disagree');
  assert.deepEqual(conflicting.conflicts, ['4 Mar 2026, 00:00 UTC (chat)', '6 Mar 2026, 00:00 UTC', 'no date (ticket has no date)']);
  assert.equal(describeTime(null, undefined).text, 'not known');
});

test('isoFromInput reads datetime-local and dates as UTC and rejects nonsense', () => {
  assert.equal(isoFromInput('2026-03-04T16:02'), '2026-03-04T16:02:00.000Z');
  assert.equal(isoFromInput('2026-03-04'), '2026-03-04T00:00:00.000Z');
  assert.equal(isoFromInput('2026-03-04 16:02:30'), '2026-03-04T16:02:30.000Z');
  assert.equal(isoFromInput('2026-02-30'), null);
  assert.equal(isoFromInput('yesterday'), null);
  assert.equal(isoFromInput(''), null);
  assert.equal(inputFromIso('2026-03-04T16:02:00.000Z'), '2026-03-04T16:02');
  assert.equal(inputFromIso(null), '');
});

test('parseConflictLines reads one value per line and reports bad lines', () => {
  const parsed = parseConflictLines('2026-03-04 16:02 chat says\n\n2026-03-06 — ticket says\nlast week');
  assert.deepEqual(parsed.conflicts, [
    { value: '2026-03-04T16:02:00.000Z', note: 'chat says' },
    { value: '2026-03-06T00:00:00.000Z', note: 'ticket says' },
  ]);
  assert.deepEqual(parsed.invalid, ['last week']);
});

test('parseConflictLines reads a value without a date, and conflictLines writes it back the same way', () => {
  const parsed = parseConflictLines('2026-07-08 supplier e-mail\nno date catalogue page\nUndated: scan\nNo date\nnodate x\nundatedly');
  assert.deepEqual(parsed.conflicts, [
    { value: '2026-07-08T00:00:00.000Z', note: 'supplier e-mail' },
    { value: null, note: 'catalogue page' },
    { value: null, note: 'scan' },
    { value: null },
  ]);
  assert.deepEqual(parsed.invalid, ['nodate x', 'undatedly']);
  // What the API journey test stores: a note that itself starts with "undated" survives the round trip.
  const stored = [{ value: '2026-07-08T00:00:00.000Z', note: 'supplier e-mail' }, { value: null, note: 'undated catalogue' }, { value: null }];
  const lines = conflictLines(stored);
  assert.equal(lines, '2026-07-08 00:00 supplier e-mail\nno date undated catalogue\nno date');
  assert.deepEqual(parseConflictLines(lines), { conflicts: stored, invalid: [], unknownSource: [] });
});

test('a competing value names its source by number, and only among the sources offered', () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const typed = [
    '2026-07-08 supplier e-mail [1]',
    'no date catalogue page [2]',
    'no date [1]',
    '2026-07-15 memo',
    '2026-07-16 other [3]',
    '2026-07-17 [0]',
    '[1]',
  ].join('\n');
  const parsed = parseConflictLines(typed, [a, b]);
  const stored = [
    { value: '2026-07-08T00:00:00.000Z', sourceId: a, note: 'supplier e-mail' },
    { value: null, sourceId: b, note: 'catalogue page' },
    { value: null, sourceId: a },
    { value: '2026-07-15T00:00:00.000Z', note: 'memo' },
  ];
  assert.deepEqual(parsed.conflicts, stored);
  // A number that is not offered is reported as such; a line that is only a number says nothing.
  assert.deepEqual(parsed.unknownSource, ['2026-07-16 other [3]', '2026-07-17 [0]']);
  assert.deepEqual(parsed.invalid, ['[1]']);

  // The edit form writes the numbers back, and reading that gives the same values.
  const lines = conflictLines(stored, [a, b]);
  assert.equal(lines, '2026-07-08 00:00 supplier e-mail [1]\nno date catalogue page [2]\nno date [1]\n2026-07-15 00:00 memo');
  assert.deepEqual(parseConflictLines(lines, [a, b]), { conflicts: stored, invalid: [], unknownSource: [] });

  // Where no source is offered, "[1]" is ordinary note text and a stored source is not written out.
  assert.deepEqual(parseConflictLines('2026-07-08 see footnote [1]').conflicts, [{ value: '2026-07-08T00:00:00.000Z', note: 'see footnote [1]' }]);
  assert.equal(conflictLines(stored.slice(0, 1)), '2026-07-08 00:00 supplier e-mail');
});

test('conflictSourceList offers the cited sources first, once each, then any other source a stored value names', () => {
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const list = conflictSourceList(
    [{ id: a, title: 'Widget prices' }, { id: a, title: 'Widget prices' }],
    [{ value: null, sourceId: b }, { value: null, sourceId: a }, { value: null }, { value: null, sourceId: b }],
  );
  assert.deepEqual(list, [{ id: a, title: 'Widget prices' }, { id: b, title: null }]);
  assert.deepEqual(conflictSourceList([], null), []);
});

test('conflictsFor separates effective and observed values by note tag', () => {
  const all = [
    { value: '2026-03-04T00:00:00.000Z', note: 'effective: chat' },
    { value: '2026-03-05T00:00:00.000Z', note: 'observed' },
    { value: '2026-03-06T00:00:00.000Z', note: 'imported elsewhere' },
  ];
  assert.deepEqual(conflictsFor('effective', all), [
    { value: '2026-03-04T00:00:00.000Z', note: 'chat' },
    { value: '2026-03-06T00:00:00.000Z', note: 'imported elsewhere' },
  ]);
  assert.deepEqual(conflictsFor('observed', all), [
    { value: '2026-03-05T00:00:00.000Z' },
    { value: '2026-03-06T00:00:00.000Z', note: 'imported elsewhere' },
  ]);
  assert.equal(conflictLines(conflictsFor('effective', all)), '2026-03-04 00:00 chat\n2026-03-06 00:00 imported elsewhere');
});

test('headlineParts only turns <b> markers into hits and leaves other markup as text', () => {
  assert.deepEqual(headlineParts('uses <b>BullMQ</b> on <script>x</script>'), [
    { text: 'uses ', hit: false },
    { text: 'BullMQ', hit: true },
    { text: ' on <script>x</script>', hit: false },
  ]);
});

/** What the API sends for a snippet: the same escaping as safeHeadline in apps/api/src/domain/search-span.ts. */
const apiHeadline = (raw: string) =>
  raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\u0002/g, '<b>').replace(/\u0003/g, '</b>');

test('headlineParts shows source text exactly as written, markup and entities included, with only POII hits highlighted', () => {
  const raw = 'Tom & Jerry say <b>bold</b>, "x < y" &amp; <img src="https://example.invalid/x.png"> before \u0002JetStream\u0003 &lt;3';
  const parts = headlineParts(apiHeadline(raw));
  assert.equal(parts.map(p => p.text).join(''), raw.replace(/[\u0002\u0003]/g, ''));
  assert.deepEqual(parts.filter(p => p.hit), [{ text: 'JetStream', hit: true }]);
  // A <b> written in the source arrives escaped, so it never becomes a highlight.
  assert.ok(parts.some(p => !p.hit && p.text.includes('<b>bold</b>')));
  assert.deepEqual(headlineParts(apiHeadline('a \u0002x\u0003 &quot; b')), [
    { text: 'a ', hit: false },
    { text: 'x', hit: true },
    { text: ' &quot; b', hit: false },
  ]);
});

test('small labels', () => {
  assert.equal(humanize('third_party'), 'third party');
  assert.equal(countLabel(3, 200), '3');
  assert.equal(countLabel(200, 200), '200+');
  assert.match(explainCode('workspace_not_empty') ?? '', /empty workspace/);
  assert.equal(explainCode('something_else'), null);
});

test('the search page says when the list was cut, with the limit, and suggests more words', () => {
  const sentence = searchCutSentence(5_000);
  assert.equal(
    sentence,
    'More than 5,000 passages contain these words, so these are the best matches among the first 5,000 found (mostly the earliest added); add another word to narrow the search.',
  );
  assert.equal((sentence.match(/[.!?](\s|$)/g) ?? []).length, 1, 'one sentence');
  assert.match(searchCutSentence(5), /More than 5 passages contain these words/);
  const none = searchCutSentence(5_000, false);
  assert.equal(
    none,
    'More than 5,000 passages contain these words and none of the first 5,000 found (mostly the earliest added) matches; add another word to narrow the search.',
  );
  assert.equal((none.match(/[.!?](\s|$)/g) ?? []).length, 1, 'one sentence');
});

test('every list built from a search shows the sentence only when the answer says it was cut', () => {
  assert.equal(searchCutAt({ truncated: true, rankLimit: 5_000 }), 5_000);
  assert.equal(searchCutAt({ truncated: true, rankLimit: 3 }), 3);
  assert.equal(searchCutAt({ truncated: false, rankLimit: 5_000 }), null, 'not cut');
  assert.equal(searchCutAt({}), null, 'an API older than the rank limit');
  assert.equal(searchCutAt({ truncated: true }), null, 'no limit to name');
  assert.equal(searchCutAt({ truncated: true, rankLimit: 0 }), null);
  assert.equal(searchCutAt(null), null);
  assert.equal(searchCutAt(undefined), null);
});

test('upload helpers', () => {
  assert.equal(guessMediaType('notes.MD', ''), 'text/markdown');
  assert.equal(guessMediaType('a.txt', 'text/plain'), 'text/plain');
  assert.equal(guessMediaType('a', ''), 'text/plain');
  // Whether a chosen file is text at all: test/upload.test.ts.
});

test('where a source came from, said once: the chat app, a named platform, the sample, or how it came in', () => {
  assert.deepEqual(sourceOrigin({ title: 'ChatGPT · Lanternfish backup window', origin: { provider: 'chatgpt' } }, 'Chat import'), {
    label: 'ChatGPT',
    title: 'Lanternfish backup window',
  });
  assert.deepEqual(sourceOrigin({ title: 'Claude · Plans', origin: { provider: 'claude' } }, 'Chat import'), { label: 'Claude', title: 'Plans' });
  // A title that is only the prefix, or that a person renamed, is kept as it is.
  assert.deepEqual(sourceOrigin({ title: 'ChatGPT · ', origin: { provider: 'chatgpt' } }, 'Chat import'), { label: 'ChatGPT', title: 'ChatGPT · ' });
  assert.deepEqual(sourceOrigin({ title: 'Depot plan', origin: { provider: 'chatgpt' } }, 'Chat import'), { label: 'ChatGPT', title: 'Depot plan' });
  assert.deepEqual(sourceOrigin({ title: 'Standup', origin: { platform: '  Slack ' } }, 'Pasted'), { label: 'Slack', title: 'Standup' });
  assert.deepEqual(sourceOrigin({ title: 'Try POII', origin: { sample: true } }, 'Pasted'), { label: 'Sample', title: 'Try POII' });
  assert.deepEqual(sourceOrigin({ title: 'notes.md', origin: {} }, 'Uploaded file'), { label: 'Uploaded file', title: 'notes.md' });
  assert.deepEqual(sourceOrigin({ title: 'x', origin: null }, 'Pasted'), { label: 'Pasted', title: 'x' });
});

test('messageTime gives the UTC day and minute, with the year only when it is not this one', () => {
  const now = new Date('2026-12-25T00:00:00Z');
  assert.equal(messageTime('2026-12-06T13:51:10.000Z', now), '6 Dec, 13:51');
  assert.equal(messageTime('2025-12-06T03:05:00.000Z', now), '6 Dec 2025, 03:05');
  assert.equal(messageTime('2026-01-01T00:30:00+02:00', now), '31 Dec 2025, 22:30');
  assert.equal(messageTime('not a date', now), 'not a date');
});
