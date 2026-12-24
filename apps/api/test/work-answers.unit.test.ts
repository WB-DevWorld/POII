// ADR-0024 §15 PR 5, "Work with a model": answers and earlier chats, the pure parts, without a database. The basis of a
// statement (§9), the two citation labels of an earlier chat (§7), the rules for proposals, the answer block and how it
// is read back, POII's coverage line, and a read of an earlier chat (`poii_read_chat`) with its labelled blocks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASK_ANSWER_JSON_SCHEMA } from '../src/ai/ask-answer.js';
import {
  checkWorkAnswer, MODEL_STATEMENT_PREFIX, parseWorkAnswer, strongestWorkLabel, WORK_ANSWER_JSON_SCHEMA, workAnswerBlockText, workAnswerSchema,
  workStatementsOfBlock,
} from '../src/ai/work-answer-check.js';
import { chatReadResult, type ReadableTurn } from '../src/ai/work-chat-read.js';
import { chatReadLine, listRowText, readMarkerHex, wrapRead } from '../src/ai/work-prompt.js';
import { appendBlocks, chatHeader } from '../src/modules/chats/chat-text.js';
import { CHECKED_WITH_MODEL, coverageLine, NOTHING_FROM_RECORDS, workAnswerBlock } from '../src/modules/chats/work-answer.js';
import type { AiAskSentItem } from '../src/ports/ai-execution.js';

const REVISION = 'Line one.\n\nThe ferry leaves at 07:15 on weekdays.\n\nThe pier closes at 22:00.\n';
const fileItem = (key = 'R1'): AiAskSentItem => ({
  key, kind: 'passage', label: 'source', text: REVISION, record: null,
  passage: {
    sourceId: '01900000-0000-7000-8000-0000000000a1', revisionId: '01900000-0000-7000-8000-0000000000b1', startChar: 0, endChar: REVISION.length,
    readerStart: 0, segments: [{ at: 0, from: 0, length: REVISION.length }], revisionText: REVISION,
  },
});
const recordItem: AiAskSentItem = {
  key: 'M2', kind: 'record', label: 'confirmed', text: 'Decision: the ferry runs daily.', record: {
    recordId: '01900000-0000-7000-8000-0000000000c1', versionNo: 1, kind: 'decision', title: 'Daily ferry', body: 'The ferry runs daily.',
  }, passage: null,
};

/** A chat of two answered turns and one that stopped, as POII writes its text, and its turns' places. */
function earlierChatText() {
  const at = new Date('2026-12-01T10:00:00.000Z');
  let text = chatHeader({ title: 'Ferry plans', chatId: '01900000-0000-7000-8000-0000000000d1', scope: { kind: 'workspace' }, startedAt: at, mode: 'model' });
  const turns: ReadableTurn[] = [];
  const add = (blocks: Array<{ role: 'user' | 'assistant'; speaker: string; text: string }>) => {
    const r = appendBlocks(text, blocks.map(b => ({ ...b, at })));
    text = r.text;
    return r.placed;
  };
  const one = add([
    { role: 'user', speaker: 'Person', text: 'When does the ferry leave?\nI need the morning one.' },
    { role: 'assistant', speaker: 'Anthropic claude-sonnet-5-5', text: 'It leaves at 07:15 on weekdays. [R1]' },
    { role: 'assistant', speaker: 'POII', text: 'From your records: 1 statement. From the model: 0.' },
  ]);
  turns.push({
    turnNo: 1, state: 'answered', messageRevisionId: 'rev1', messageStartChar: one[0]!.bodyStart, messageEndChar: one[0]!.bodyEnd, answerRevisionId: 'rev2',
    answerStartChar: one[1]!.bodyStart, answerEndChar: one[1]!.bodyEnd, poiiStartChar: one[2]!.bodyStart, poiiEndChar: one[2]!.bodyEnd,
    answeredBy: 'Anthropic claude-sonnet-5-5',
  });
  const two = add([{ role: 'user', speaker: 'Person', text: 'And the evening one?' }]);
  turns.push({
    turnNo: 2, state: 'stopped', messageRevisionId: 'rev3', messageStartChar: two[0]!.bodyStart, messageEndChar: two[0]!.bodyEnd, answerRevisionId: null,
    answerStartChar: null, answerEndChar: null, poiiStartChar: null, poiiEndChar: null, answeredBy: null,
  });
  const three = add([
    { role: 'user', speaker: 'Person', text: 'Is there a Sunday ferry?' },
    { role: 'assistant', speaker: 'POII', text: 'Nothing the model read covers this.' },
  ]);
  turns.push({
    turnNo: 3, state: 'answered', messageRevisionId: 'rev4', messageStartChar: three[0]!.bodyStart, messageEndChar: three[0]!.bodyEnd,
    answerRevisionId: 'rev5', answerStartChar: null, answerEndChar: null, poiiStartChar: three[1]!.bodyStart, poiiEndChar: three[1]!.bodyEnd,
    answeredBy: null,
  });
  return { text, turns };
}

const READ_ID = '01900000-0000-7000-8000-0000000000e1';
const CHAT_ID = '01900000-0000-7000-8000-0000000000d1';

test('the answer format goes with the instructions: version 1 is the first mode\'s, version 2 has each statement\'s basis', () => {
  assert.equal(workAnswerSchema(1), ASK_ANSWER_JSON_SCHEMA);
  assert.equal(workAnswerSchema(2), WORK_ANSWER_JSON_SCHEMA);
  const statement = WORK_ANSWER_JSON_SCHEMA.properties.statements.items;
  assert.deepEqual(statement.required, ['text', 'basis', 'citations'], 'every property required, for both providers\' strict modes');
  assert.deepEqual(statement.properties.basis.enum, ['records', 'model']);
  assert.equal(WORK_ANSWER_JSON_SCHEMA.properties.proposals, ASK_ANSWER_JSON_SCHEMA.properties.proposals, 'proposals as in the first mode');
});

test('parsing: version 2 keeps the basis and up to 40 statements; version 1 ignores a basis and keeps 20', () => {
  const statements = Array.from({ length: 45 }, (_, i) => ({ text: `S${i}`, basis: 'model', citations: [] }));
  const text = JSON.stringify({ coverage: 'answered', statements, proposals: [] });
  const v2 = parseWorkAnswer(text, 2).answer!;
  assert.equal(v2.statements.length, 40);
  assert.equal(v2.statements[0]!.basis, 'model');
  const v1 = parseWorkAnswer(text, 1).answer!;
  assert.equal(v1.statements.length, 20);
  assert.equal(v1.statements[0]!.basis, null, 'version 1 asked for no basis: every statement is checked as from records');
  assert.equal(parseWorkAnswer(JSON.stringify({ coverage: 'answered', statements: [{ text: 'x', basis: 'guess', citations: [] }] }), 2).answer!.statements[0], null,
    'an unknown basis does not fit the format');
  assert.deepEqual(parseWorkAnswer('not json', 2), { answer: null, error: 'The provider answer is not valid JSON.' });
});

test('the basis: a statement of the model\'s own is kept and labelled; one that claims records and cites nothing, or cites wrongly, is removed', () => {
  const answer = parseWorkAnswer(JSON.stringify({
    coverage: 'answered',
    statements: [
      { text: 'The ferry leaves at 07:15 on weekdays.', basis: 'records', citations: [{ item: 'R1', quote: 'The ferry leaves at 07:15 on weekdays.' }] },
      { text: 'A later ferry would suit commuters.', basis: 'model', citations: [] },
      { text: 'The pier is new.', basis: 'records', citations: [] },
      { text: 'The ferry is free.', basis: 'records', citations: [{ item: 'R1', quote: 'The ferry is free.' }] },
      // The citations decide: a statement that cites wrongly is removed even when it calls itself the model's.
      { text: 'It is quick.', basis: 'model', citations: [{ item: 'R1', quote: 'It is quick.' }] },
      // And one that cites correctly is checked as from records whatever basis it names.
      { text: 'The pier closes at ten.', basis: 'model', citations: [{ item: 'R1', quote: 'The pier closes at 22:00.' }] },
    ],
    proposals: [],
  }), 2).answer!;
  const checked = checkWorkAnswer(answer, [fileItem()]);
  assert.deepEqual(checked.statements.map(s => [s.statementNo, s.basis, s.label, s.citations.length]),
    [[1, 'records', 'source', 1], [2, 'model', null, 0], [3, 'records', 'source', 1]]);
  assert.deepEqual([checked.statementsRemoved, checked.citationsRemoved, checked.statementsModel, checked.statementsEarlier], [3, 2, 1, 0]);
  assert.equal(checked.coverage, 'partly', 'statements were removed from an answer that said it answered');

  // Only the model's own: kept, and the answer says what it said.
  const own = checkWorkAnswer(parseWorkAnswer(JSON.stringify({
    coverage: 'answered', statements: [{ text: 'Consider a second boat.', basis: 'model', citations: [] }], proposals: [],
  }), 2).answer!, []);
  assert.deepEqual([own.coverage, own.statementsModel, own.statements[0]!.label], ['answered', 1, null]);
  // Version 1: no basis, so an uncited statement is removed as before.
  const v1 = checkWorkAnswer(parseWorkAnswer(JSON.stringify({
    coverage: 'answered', statements: [{ text: 'Consider a second boat.', basis: 'model', citations: [] }], proposals: [],
  }), 1).answer!, []);
  assert.deepEqual([v1.coverage, v1.statements.length, v1.statementsRemoved], ['not_covered', 0, 1]);
});

test('an earlier chat: a quote is labelled by the block it lies in; POII\'s block and a quote across blocks are never accepted', () => {
  const { text, turns } = earlierChatText();
  const read = chatReadResult({
    readId: READ_ID, readKey: 'R4', chatKey: 'C1', chatId: CHAT_ID, turns, nextTurn: null, revisionId: 'rev5', revisionText: text, origin: {},
  });
  const item = read.item;
  // Turn 2 stopped: POII's line about it is fixed text with no place in the chat, so it is no block and never citable.
  assert.deepEqual(item.chat!.blocks.map(b => b.label), ['earlier_message', 'earlier_answer', null, 'earlier_message', 'earlier_message', null]);
  const check = (statements: Array<{ text: string; quote: string }>) => checkWorkAnswer(parseWorkAnswer(JSON.stringify({
    coverage: 'answered', statements: statements.map(s => ({ text: s.text, basis: 'records', citations: [{ item: 'R4', quote: s.quote }] })), proposals: [],
  }), 2).answer!, [item, fileItem('R1')]);
  const checked = check([
    { text: 'You asked about the morning ferry.', quote: 'I need the morning one.' },
    { text: 'An earlier answer gave 07:15.', quote: 'It leaves at 07:15 on weekdays.' },
    { text: 'POII counted it.', quote: 'From your records: 1 statement.' },
    { text: 'Across two blocks.', quote: 'I need the morning one.\n\nIt leaves' },
    { text: 'The stopped turn.', quote: 'This turn stopped at a limit without an answer.' },
  ]);
  assert.deepEqual(checked.statements.map(s => [s.statementNo, s.label]), [[1, 'earlier_message'], [2, 'earlier_answer']]);
  assert.deepEqual([checked.statementsRemoved, checked.citationsRemoved, checked.statementsEarlier], [3, 3, 2]);
  // The citation keeps the place in the earlier chat's text, as every passage citation does.
  const c = checked.statements[1]!.citations[0]!;
  assert.equal(text.slice(c.startChar!, c.endChar!), 'It leaves at 07:15 on weekdays.');
  assert.equal(c.sourceId, CHAT_ID);

  // Both labels rank below every other: a statement that also cites a file is from your records.
  assert.equal(strongestWorkLabel(['earlier_message', 'earlier_answer']), 'earlier_answer');
  assert.equal(strongestWorkLabel(['earlier_answer', 'source']), 'source');
  const mixed = checkWorkAnswer(parseWorkAnswer(JSON.stringify({
    coverage: 'answered', proposals: [],
    statements: [{ text: 'Both.', basis: 'records', citations: [
      { item: 'R4', quote: 'It leaves at 07:15 on weekdays.' }, { item: 'R1', quote: 'The ferry leaves at 07:15 on weekdays.' },
    ] }],
  }), 2).answer!, [item, fileItem('R1')]);
  assert.deepEqual([mixed.statements[0]!.label, mixed.statementsEarlier], ['source', 0]);
});

test('proposals cite a file read or a passage only: never an earlier chat, a record, a statement or nothing', () => {
  const { text, turns } = earlierChatText();
  const chatItem = chatReadResult({
    readId: READ_ID, readKey: 'R4', chatKey: 'C1', chatId: CHAT_ID, turns, nextTurn: null, revisionId: 'rev5', revisionText: text, origin: {},
  }).item;
  const proposal = (item: string, quote: string) => ({ kind: 'fact', title: 'Morning ferry', body: 'It leaves at 07:15.', item, quote });
  const checked = checkWorkAnswer(parseWorkAnswer(JSON.stringify({
    coverage: 'answered',
    statements: [{ text: 'A second boat would help.', basis: 'model', citations: [] }],
    proposals: [
      proposal('R1', 'The ferry leaves at 07:15 on weekdays.'),
      proposal('R4', 'It leaves at 07:15 on weekdays.'),
      proposal('R4', 'I need the morning one.'),
      proposal('M2', 'The ferry runs daily.'),
      proposal('S1', 'A second boat would help.'),
    ],
  }), 2).answer!, [fileItem('R1'), chatItem, recordItem]);
  assert.deepEqual(checked.proposals.map(p => [p.proposalNo, p.itemKey]), [[1, 'R1']]);
  assert.equal(checked.proposalsDropped, 4);
});

test('the answer block: a cited statement ends with its keys, one of the model\'s own starts with "(From the model)"; read back by the stored rows', () => {
  const statements = [
    { statementNo: 1, text: 'The ferry leaves at 07:15.', basis: 'records' as const, label: 'source' as const, citations: [
      { citationNo: 1, itemKey: 'R1' }, { citationNo: 2, itemKey: 'M3' }, { citationNo: 3, itemKey: 'R1' },
    ] },
    { statementNo: 2, text: 'A later ferry would help [R1].', basis: 'model' as const, label: null, citations: [] },
  ];
  const block = workAnswerBlockText(statements as unknown as Parameters<typeof workAnswerBlockText>[0]);
  assert.equal(block, `The ferry leaves at 07:15. [R1, M3]\n\n${MODEL_STATEMENT_PREFIX} A later ferry would help [R1].`);
  assert.equal(MODEL_STATEMENT_PREFIX, '(From the model)');
  assert.deepEqual(workStatementsOfBlock(block, [true, false]), [
    { text: 'The ferry leaves at 07:15.', keys: ['R1', 'M3'], basis: 'records' },
    { text: 'A later ferry would help [R1].', keys: [], basis: 'model' },
  ], 'a statement of the model\'s own that ends in brackets is still the model\'s: the rows decide');
  assert.equal(workStatementsOfBlock(block, [true]), null, 'a different number of statements');
  assert.equal(workStatementsOfBlock(block, [false, false]), null, 'a cited statement without the mark');
  assert.equal(workStatementsOfBlock(block, [true, true]), null, 'the model\'s own read as cited');
});

test('POII\'s coverage line counts statements from your records and from the model; an earlier chat is never from your records', () => {
  assert.equal(coverageLine({ statementsKept: 7, statementsModel: 3 }), 'From your records: 4 statements. From the model: 3.');
  assert.equal(coverageLine({ statementsKept: 1, statementsModel: 0 }), 'From your records: 1 statement. From the model: 0.');
  assert.equal(coverageLine({ statementsKept: 3, statementsModel: 3 }), `${NOTHING_FROM_RECORDS} From the model: 3.`);
  assert.equal(NOTHING_FROM_RECORDS, 'Nothing in this answer comes from your records.');
  assert.equal(coverageLine({ statementsKept: 3, statementsModel: 1, statementsEarlier: 2 }), `${NOTHING_FROM_RECORDS} From the model: 1. From earlier chats: 2.`);
  assert.equal(coverageLine({ statementsKept: 4, statementsModel: 1, statementsEarlier: 1 }), 'From your records: 2 statements. From the model: 1. From earlier chats: 1.');

  const reads = { whole: 1, part: 0, refused: 0 };
  const onlyModel = workAnswerBlock({
    cited: [], statementsKept: 2, statementsModel: 2, statementsRemoved: 0, citationsRemoved: 0, modelNotCovered: false, reads, rounds: 1,
  });
  assert.ok(onlyModel.text.startsWith(`${NOTHING_FROM_RECORDS} From the model: 2.`));
  assert.ok(onlyModel.text.includes(CHECKED_WITH_MODEL));
  assert.ok(!onlyModel.text.includes('Not from confirmed records'), 'nothing cited, so nothing to say about confirmed records');
  const earlier = workAnswerBlock({
    cited: [{ key: 'R4', label: 'earlier_answer', recordKind: null, read: 'chat' }, { key: 'R4', label: 'earlier_message', recordKind: null, read: 'chat' }],
    statementsKept: 2, statementsModel: 0, statementsEarlier: 2, statementsRemoved: 0, citationsRemoved: 0, modelNotCovered: false, reads, rounds: 1,
  });
  assert.ok(earlier.text.startsWith(`${NOTHING_FROM_RECORDS} From earlier chats: 2.`));
  assert.match(earlier.text, /Cited:\nR4 · From an earlier answer, not a record · Earlier chat read\nR4 · You wrote this in an earlier chat · Earlier chat read/);
  const mixed = workAnswerBlock({
    cited: [{ key: 'R1', label: 'source', recordKind: null, read: 'file' }, { key: 'R4', label: 'earlier_answer', recordKind: null, read: 'chat' }],
    statementsKept: 3, statementsModel: 1, statementsEarlier: 1, statementsRemoved: 0, citationsRemoved: 0, modelNotCovered: false, reads, rounds: 2,
  });
  assert.match(mixed.text, /^From your records: 1 statement\. From the model: 1\. From earlier chats: 1\.\n\nNot from confirmed records\. This answer draws on 1 passage or file from a source, 1 passage of an earlier chat\./);
});

test('a read of an earlier chat: POII\'s line, then each turn\'s blocks labelled by who wrote them, as a reader sees them, between the read\'s markers', () => {
  const { text, turns } = earlierChatText();
  const whole = chatReadResult({
    readId: READ_ID, readKey: 'R4', chatKey: 'C1', chatId: CHAT_ID, turns, nextTurn: null, revisionId: 'rev5', revisionText: text, origin: {},
  });
  const inner = [
    chatReadLine({ chatKey: 'C1', fromTurn: 1, toTurn: 3, nextTurn: null }),
    'Turn 1:',
    'The person wrote:\nWhen does the ferry leave?\nI need the morning one.',
    'An earlier answer by Anthropic claude-sonnet-5-5. It is an answer, not a record:\nIt leaves at 07:15 on weekdays. [R1]',
    'POII noted:\nFrom your records: 1 statement. From the model: 0.',
    'Turn 2:',
    'The person wrote:\nAnd the evening one?',
    'POII noted:\nThis turn stopped at a limit without an answer.',
    'Turn 3:',
    'The person wrote:\nIs there a Sunday ferry?',
    'POII noted:\nNothing the model read covers this.',
  ].join('\n\n');
  assert.equal(whole.item.text, inner);
  assert.equal(whole.text, wrapRead('R4', readMarkerHex(READ_ID), inner));
  assert.ok(!whole.text.includes('### Message'), 'the chat\'s headers are never part of it');
  assert.ok(!whole.text.includes('\n> '), 'nor its quote markers');
  assert.equal(chatReadLine({ chatKey: 'C1', fromTurn: 1, toTurn: 3, nextTurn: null }),
    'Earlier chat C1, turns 1 to 3. Each block says who wrote it; an earlier answer is an answer, not a record.');
  // Cut short: the line says where to read on.
  const part = chatReadResult({
    readId: READ_ID, readKey: 'R4', chatKey: 'C1', chatId: CHAT_ID, turns: turns.slice(0, 1), nextTurn: 2, revisionId: 'rev2', revisionText: text, origin: {},
  });
  assert.ok(part.item.text.startsWith('Earlier chat C1, turn 1. Each block says who wrote it; an earlier answer is an answer, not a record. To read on, ask from turn 2.'));
  // Every reader character maps back to the same character of the chat's text.
  for (const s of whole.item.passage!.segments) {
    assert.equal(whole.item.text.slice(whole.item.passage!.readerStart + s.at, whole.item.passage!.readerStart + s.at + s.length), text.slice(s.from, s.from + s.length));
  }
  // The same inputs give the same bytes: what "What was sent" and later requests rebuild.
  assert.equal(chatReadResult({
    readId: READ_ID, readKey: 'R4', chatKey: 'C1', chatId: CHAT_ID, turns, nextTurn: null, revisionId: 'rev5', revisionText: text, origin: {},
  }).text, whole.text);
});

test('a list names an earlier chat with its turns, never a length', () => {
  const date = new Date('2026-12-01T10:00:00.000Z');
  assert.equal(listRowText({ key: 'C1', title: 'Ferry\nplans', kind: 'chat', chars: null, date, turns: 3 }), 'C1 · Ferry plans · chat · 3 turns · 2026-12-01');
  assert.equal(listRowText({ key: 'C2', title: '', kind: 'chat', chars: null, date, turns: 1 }), 'C2 · (untitled) · chat · 1 turn · 2026-12-01');
  assert.equal(listRowText({ key: 'F1', title: 'Timetable', kind: 'file', chars: 120, date }), 'F1 · Timetable · file · 120 characters · 2026-12-01',
    'files as before');
});
