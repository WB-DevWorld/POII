// ADR-0020 §8, never-send in a chat: the pure parts of ai/disclosure-chat.ts. Which answers a change withholds, what the
// next request leaves out, and the hashes the message check compares. No database; the API tests
// (chats-never-send.api.test.ts) drive the same rules through real flags.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerFlags, leftOutNow, messageHashes, type ChatState, type ChatStateTurn } from '../src/ai/disclosure-chat.js';
import { normalisedSha256 } from '../src/domain/normalise.js';
import { cutPassages } from '../src/domain/passages.js';

const turn = (turnNo: number, state: string, over: Partial<ChatStateTurn> = {}): ChatStateTurn => ({
  id: `t${turnNo}`, turnNo, state, previewId: state === 'answered' ? `p${turnNo}` : null, answerAiAllowed: true, messageNeverSend: false, ...over,
});
const flagsOf = (state: ChatState) => Object.fromEntries([...answerFlags(state)].map(([id, v]) => [id, v]));

test('an answer without AI is withheld by the items it found and by its own message, never by another turn', () => {
  const state: ChatState = {
    turns: [turn(1, 'answered_without_ai'), turn(2, 'answered_without_ai', { messageNeverSend: true }), turn(3, 'answered_without_ai'), turn(4, 'unsent')],
    previews: new Map(),
    material: [{ previewId: 't1', itemKey: 'M1', allowed: false }, { previewId: 't3', itemKey: 'M2', allowed: true }],
  };
  assert.deepEqual(flagsOf(state), { t1: false, t2: false, t3: true, t4: true });
  assert.deepEqual(leftOutNow(state), [], 'answers without AI are never in a request\'s history');
});

test('an answer from a provider is derived from its whole request: own items, history items, messages and answers', () => {
  const material = [
    { previewId: 'p1', itemKey: 'M1', allowed: false },
    { previewId: 'p1', itemKey: 'M2', allowed: true },
    { previewId: 'p2', itemKey: 'M3', allowed: true },
  ];
  const base = (previews: ChatState['previews']): ChatState => ({
    turns: [turn(1, 'answered'), turn(2, 'answered'), turn(3, 'answered'), turn(4, 'answered')], previews, material,
  });
  // Every preview sends the whole history: M1 (never send now) reaches turns 2 to 4 through it.
  assert.deepEqual(flagsOf(base(new Map())), { t1: false, t2: false, t3: false, t4: false }, 'a preview not held counts the whole history');
  // Turn 2 was trimmed to start at itself; turn 3 left out M1 and turn 1's answer; turn 4 sends everything.
  const previews: ChatState['previews'] = new Map([
    ['p1', { historyFrom: 1, leftOut: [] }],
    ['p2', { historyFrom: 2, leftOut: [] }],
    ['p3', { historyFrom: 1, leftOut: [{ turnNo: 1, itemKeys: ['M1'], answer: true, message: false }] }],
    ['p4', { historyFrom: 1, leftOut: [] }],
  ]);
  assert.deepEqual(flagsOf(base(previews)), { t1: false, t2: true, t3: true, t4: false });
  // Turn 3 left out M1 but sent turn 1's answer, which is withheld: so is turn 3.
  previews.set('p3', { historyFrom: 1, leftOut: [{ turnNo: 1, itemKeys: ['M1'], answer: false, message: false }] });
  assert.equal(answerFlags(base(previews)).get('t3'), false);
  // A history from turn 2 on carries turn 2's answer; withheld, it withholds turn 3 too.
  const late: ChatState = {
    turns: [turn(1, 'answered'), turn(2, 'answered', { messageNeverSend: true }), turn(3, 'answered')],
    previews: new Map([['p2', { historyFrom: 2, leftOut: [] }], ['p3', { historyFrom: 2, leftOut: [] }]]),
    material: [],
  };
  assert.deepEqual(flagsOf(late), { t1: true, t2: false, t3: false }, 'a message in the history withholds the answers that carried it');
  late.previews.set('p3', { historyFrom: 2, leftOut: [{ turnNo: 2, itemKeys: [], answer: true, message: true }] });
  assert.equal(answerFlags(late).get('t3'), true, 'what the request left out does not withhold it');
  // Answers by POII alone and turns without an answer are not in the history.
  const mixed: ChatState = {
    turns: [turn(1, 'answered_without_ai'), turn(2, 'failed'), turn(3, 'answered')],
    previews: new Map([['p3', { historyFrom: 1, leftOut: [] }]]),
    material: [{ previewId: 't1', itemKey: 'M1', allowed: false }],
  };
  assert.deepEqual(flagsOf(mixed), { t1: false, t2: true, t3: true });
});

test('nothing that is gone brings an answer back; something gone does not withhold an allowed one', () => {
  const state = (allowed: boolean | null, was: boolean): ChatState => ({
    turns: [turn(1, 'answered_without_ai', { answerAiAllowed: was })], previews: new Map(), material: [{ previewId: 't1', itemKey: 'M1', allowed }],
  });
  assert.equal(answerFlags(state(null, false)).get('t1'), false, 'withheld, then its never-send source was deleted: stays withheld');
  assert.equal(answerFlags(state(null, true)).get('t1'), true, 'allowed, then an allowed source was deleted: stays allowed');
  assert.equal(answerFlags(state(true, false)).get('t1'), true, 'allowed again: back');
});

test('what the next request leaves out: never-send or gone items, withheld answers and matching messages, by answered turn', () => {
  const state: ChatState = {
    turns: [
      turn(1, 'answered', { answerAiAllowed: false }), turn(2, 'answered', { messageNeverSend: true }), turn(3, 'answered'),
      turn(4, 'answered_without_ai', { answerAiAllowed: false }),
    ],
    previews: new Map(),
    material: [
      { previewId: 'p1', itemKey: 'M10', allowed: false }, { previewId: 'p1', itemKey: 'M2', allowed: null }, { previewId: 'p1', itemKey: 'M1', allowed: true },
      { previewId: 'p3', itemKey: 'M11', allowed: true }, { previewId: 't4', itemKey: 'M12', allowed: false },
    ],
  };
  assert.deepEqual(leftOutNow(state), [
    { turnNo: 1, itemKeys: ['M2', 'M10'], answer: true, message: false },
    { turnNo: 2, itemKeys: [], answer: false, message: true },
  ]);
});

test('the message check compares the whole message and each paragraph, normalised as passages are, never a short one', () => {
  const paragraph = 'The harbour master keeps the spare keys in the blue cabinet by the door.';
  const message = `Could you check this?\n\n${paragraph}\n\nYes, go ahead.`;
  const hashes = messageHashes(message);
  const stored = cutPassages(`Notes\n\n${paragraph}\n`).find(p => p.text === paragraph)!;
  assert.ok(hashes.includes(stored.normalisedSha256), 'a pasted paragraph hashes like the source\'s passage');
  assert.ok(hashes.includes(normalisedSha256(message)), 'the whole message too');
  assert.ok(!hashes.includes(normalisedSha256('Yes, go ahead.')), 'a short paragraph is not compared');
  assert.ok(!hashes.includes(normalisedSha256('Could you check this?')));
  assert.deepEqual(messageHashes('Yes, go ahead.'), []);
  // Line endings, runs of spaces and spaces at line ends do not matter, as for any normalised hash.
  assert.ok(messageHashes(`${paragraph.replace(/ /g, '  ')}  \r\n`).includes(stored.normalisedSha256));
});
