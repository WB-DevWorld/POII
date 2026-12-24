import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiConsentView, ChatCitationLabel, ChatCitationView, ChatTurnView, ReadingBlock } from '@poii/contracts';
import {
  announcement, answerEnd, answerHeading, answerModel, approvalBody, carriedWords, checkSheetHref, checkSummary, citedByWords, citeParam, itemCodeNames,
  numberedPlaces, passageContext, replyCostLine,
  shortTime, sourcesWords, withoutItemCodes, ASK_MESSAGE_MAX, askHref, attachmentFailureCode, beforeParam, chatHref, chatReadingHref, consentCovers,
  consentModelWords, consentsForChat, coveringConsent, coversNewChat, failureOpening, failureWords, howOf, leftOutWords, leftWordsAll, mayChooseTier,
  modelChoices, modelsLeftOut, offersTopModel, sentSinceDrawn, shortModelName,
  turnPageBefore, evidenceHref, evidenceParam, evidenceTurn,
  formKeyOf, howChoice, howChoices, itemName, labelCountWords, leftWords, lookedLines, modelValue, notFromConfirmed, parseMessage, parseModel, parseStartForm,
  pinnedOf, placeHref, placeName, previewHref, readingParam, removedWords, replacedConsent, scopeHref, sentHref, startingHow, taskOfMode, turnAnchor, turnParam,
  type HowContext,
} from '../src/lib/ai-ask';
import { enterSends } from '../src/lib/ai-ask-enter';

// ADR-0020 §7 and §9: the pure helpers of the Ask POII screens (src/lib/ai-ask.ts).

const CHAT = '01900000-0000-7000-8000-00000000c4a7';
const OTHER_CHAT = '01900000-0000-7000-8000-00000000c4a8';
const SOURCE = '01900000-0000-7000-8000-0000000000a1';
const REVISION = '01900000-0000-7000-8000-0000000000b1';
const ME = '01900000-0000-7000-8000-0000000000e1';
const SOMEONE = '01900000-0000-7000-8000-0000000000e2';
const HOURS = { once: { default: 24, max: 720 }, standing: { default: 2160, max: 8760 } };
const LIMITS = { expiryHours: HOURS, maxCeilingUsd: 1000 };
const NOW = new Date('2026-12-04T10:00:00.000Z');

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.set(name, value);
  return fd;
};

function consent(over: Partial<AiConsentView>): AiConsentView {
  return {
    id: '01900000-0000-7000-8000-0000000000f1',
    mode: 'once',
    state: 'in_force',
    grantedByActorId: ME,
    grantedByDisplayName: 'The owner',
    subject: { kind: 'chat', id: CHAT, title: null },
    provider: 'anthropic',
    tasks: [{ task: 'ask', tier: 'mid', model: 'claude-sonnet-5-5' }],
    priceVersion: '2026-11-01',
    ceilingUsd: 1,
    spentUsd: 0,
    reservedUsd: 0,
    estimatedUsd: 0,
    remainingUsd: 1,
    calls: 0,
    perRequestMaxUsd: 0.5,
    needsRenewal: null,
    createdAt: '2026-12-04T09:00:00.000Z',
    expiresAt: '2026-12-05T09:00:00.000Z',
    endedAt: null,
    endedByActorId: null,
    endReason: null,
    replacesConsentId: null,
    ...over,
  } as AiConsentView;
}

const context = (over: Partial<HowContext> = {}): HowContext => ({
  aiOn: true, mayUseAi: true, canGrant: true, chatMaySendAi: true, consent: null, starting: false, ...over,
});

test('the ways a person may choose: Find only, no AI always; AI only when it is on, they may spend, and the chat may send', () => {
  assert.deepEqual(howChoices(context()), ['approve', 'every_request', 'without_ai']);
  assert.deepEqual(howChoices(context({ consent: { id: 'x', mode: 'once' } })), ['consent', 'approve', 'every_request', 'without_ai']);
  assert.deepEqual(howChoices(context({ canGrant: false })), ['every_request', 'without_ai']);
  for (const off of [{ aiOn: false }, { mayUseAi: false }, { chatMaySendAi: false }]) {
    assert.deepEqual(howChoices(context({ ...off, consent: { id: 'x', mode: 'once' } })), ['without_ai'], JSON.stringify(off));
  }
});

test('the way a form starts with: an approval in force, then Ask once for a new chat (§7), then Ask every time, else Find only, no AI', () => {
  assert.equal(startingHow(context({ consent: { id: 'x', mode: 'once' } })), 'consent');
  assert.equal(startingHow(context({ starting: true })), 'approve');
  assert.equal(startingHow(context()), 'every_request', 'a chat whose approval ended asks every time');
  assert.equal(startingHow(context({ canGrant: false, starting: true })), 'every_request');
  assert.equal(startingHow(context({ aiOn: false, starting: true })), 'without_ai');
  // A choice kept in the address wins when it is offered, and only then.
  assert.equal(startingHow(context({ starting: true }), 'without_ai'), 'without_ai');
  assert.equal(startingHow(context({ aiOn: false }), 'approve'), 'without_ai');
  assert.equal(startingHow(context(), 'consent'), 'every_request');
});

test('each way has plain words; an approval says it sends and spends, never that it confirms', () => {
  assert.equal(howChoice('approve').label, 'Ask once: approve for this chat');
  assert.equal(howChoice('every_request').label, 'Ask every time');
  assert.equal(howChoice('without_ai').label, 'Find only, no AI');
  assert.match(howChoice('without_ai').meaning, /Nothing is sent to an AI provider/);
  assert.equal(howChoice('consent', 'standing').label, 'Under your standing approval');
  assert.equal(howChoice('consent', 'once').label, 'Under your approval for this chat');
  for (const how of ['consent', 'approve', 'every_request', 'without_ai'] as const) assert.doesNotMatch(howChoice(how).meaning, /confirm/i);
});

test('approvals: only the person’s own, in force and naming Ask POII; the chat’s own before a standing one, at the chat’s model', () => {
  const own = consent({});
  const standing = consent({ id: '01900000-0000-7000-8000-0000000000f2', mode: 'standing', subject: { kind: 'workspace', id: null, title: null } });
  const otherChat = consent({ id: '01900000-0000-7000-8000-0000000000f3', subject: { kind: 'chat', id: OTHER_CHAT, title: null } });
  const someoneElse = consent({ id: '01900000-0000-7000-8000-0000000000f4', grantedByActorId: SOMEONE });
  const ended = consent({ id: '01900000-0000-7000-8000-0000000000f5', state: 'ended' });
  const findDecisions = consent({ id: '01900000-0000-7000-8000-0000000000f6', mode: 'standing', subject: { kind: 'workspace', id: null, title: null }, tasks: [{ task: 'find_decisions', tier: 'mid', model: 'm' }] });
  const mine = consentsForChat([own, standing, otherChat, someoneElse, ended, findDecisions], ME, CHAT);
  assert.deepEqual(mine.map(c => c.id), [own.id, standing.id]);
  assert.equal(coveringConsent(mine, 'anthropic', 'mid')?.id, own.id);
  assert.equal(coveringConsent([standing], 'anthropic', 'mid')?.id, standing.id);
  assert.equal(coveringConsent(mine, 'anthropic', 'top'), null, 'another model asks again');
  assert.equal(coveringConsent(mine, 'openai', 'mid'), null, 'another provider asks again');
  assert.equal(coveringConsent(mine, null, null), null);
  assert.equal(coveringConsent([consent({ needsRenewal: 'price_changed' as AiConsentView['needsRenewal'] })], 'anthropic', 'mid'), null);
  // "This did not help" switched the model: approving again replaces the chat's own approval for that provider.
  assert.equal(replacedConsent(mine, CHAT, 'anthropic')?.id, own.id);
  assert.equal(replacedConsent(mine, CHAT, 'openai'), null);
});

test('a message: line ends as one character, 1 to 4,000 characters, not only white space', () => {
  assert.deepEqual(parseMessage(form({ message: 'Why?\r\nAnd when?' })), { ok: true, message: 'Why?\nAnd when?' });
  assert.equal(parseMessage(form({ message: '  \r\n ' })).ok, false);
  assert.equal(parseMessage(form({})).ok, false);
  assert.equal(parseMessage(form({ message: 'x'.repeat(ASK_MESSAGE_MAX) })).ok, true);
  const long = parseMessage(form({ message: 'x'.repeat(ASK_MESSAGE_MAX + 1) }));
  assert.equal(long.ok, false);
  assert.match(long.message, /at most 4,000 characters; this one has 4,001/);
  // A browser counts a line break as one character: 3,999 characters and one CRLF fit.
  assert.equal(parseMessage(form({ message: `${'x'.repeat(ASK_MESSAGE_MAX - 1)}\r\n` })).ok, true);
});

test('the form key is the Idempotency-Key of one drawing of a form, or none', () => {
  const drawn = crypto.randomUUID();
  assert.equal(formKeyOf(form({ formKey: drawn })), drawn);
  for (const bad of ['', 'short', 'has space in it', 'a'.repeat(101), 'semi;colon-1234']) assert.equal(formKeyOf(form({ formKey: bad })), null, bad);
});

test('an approval to ask once for one chat: its model, USD 1.00 and 24 hours unless changed, and the approval it replaces (§7)', () => {
  const given = approvalBody(form({ ceiling: '1.00', expiry: '24' }), CHAT, 'anthropic', 'mid', LIMITS, NOW);
  assert.ok(given.ok);
  // The default end (24 hours) is the API's own, so it is not sent.
  assert.deepEqual(given.body, { mode: 'once', subject: { kind: 'chat', id: CHAT }, provider: 'anthropic', tasks: [{ task: 'ask', tier: 'mid' }], ceilingUsd: 1 });
  const again = approvalBody(form({ ceiling: '', expiry: '1', keep: 'mid', replaces: CHAT }), CHAT, 'anthropic', 'top', LIMITS, NOW);
  assert.ok(again.ok);
  assert.deepEqual(again.body.tasks, [{ task: 'ask', tier: 'mid' }, { task: 'ask', tier: 'top' }]);
  assert.equal(again.body.ceilingUsd, null);
  assert.equal(again.body.replacesConsentId, CHAT);
  assert.equal(again.body.expiresAt, '2026-12-04T11:00:00.000Z');
  assert.equal(approvalBody(form({ ceiling: '0.001' }), CHAT, 'anthropic', 'mid', LIMITS, NOW).ok, false);
  assert.equal(approvalBody(form({ ceiling: '1', expiry: '5' }), CHAT, 'anthropic', 'mid', LIMITS, NOW).ok, false);
});

test('the provider and model select: "anthropic:mid", nothing else', () => {
  assert.equal(modelValue('openai', 'top'), 'openai:top');
  assert.deepEqual(parseModel('anthropic:mid'), { provider: 'anthropic', tier: 'mid' });
  for (const bad of ['', 'anthropic', 'mindmesh:mid', 'anthropic:best', 'anthropic:mid:x']) assert.equal(parseModel(bad), null, bad);
});

test('the /ask form: the question, the way, the scope, a pinned passage only within that one source, and the model when it is sent with AI', () => {
  const workspace = parseStartForm(form({ message: 'What did we decide?', how: 'without_ai', model: 'anthropic:mid' }));
  assert.ok(workspace.ok);
  assert.deepEqual(workspace.form, { message: 'What did we decide?', how: 'without_ai', scope: { kind: 'workspace' } });
  const pinned = parseStartForm(form({
    message: 'Why this?', how: 'every_request', scopeSourceId: SOURCE, pinnedSourceId: SOURCE, pinnedRevisionId: REVISION, pinned: '10-42', model: 'openai:mid',
  }));
  assert.ok(pinned.ok);
  assert.deepEqual(pinned.form, {
    message: 'Why this?', how: 'every_request', scope: { kind: 'source', sourceId: SOURCE },
    pinned: { sourceId: SOURCE, revisionId: REVISION, startChar: 10, endChar: 42 }, provider: 'openai', tier: 'mid',
  });
  assert.equal(parseStartForm(form({ message: 'x', how: 'every_request', pinnedSourceId: SOURCE, pinnedRevisionId: REVISION, pinned: '1-2' })).ok, false,
    'a pinned passage needs its source as the scope');
  assert.equal(parseStartForm(form({ message: 'x', how: 'approve' })).ok, false, 'approving names the model');
  assert.equal(parseStartForm(form({ message: 'x', how: 'consent', model: 'anthropic:mid' })).ok, false, 'under an approval, its id');
  assert.equal(parseStartForm(form({ message: 'x', how: 'sometimes' })).ok, false);
  assert.equal(parseStartForm(form({ message: 'x', how: 'every_request', model: 'anthropic:best' })).ok, false);
  // "Find only, no AI" under the message box: the button's own field wins over the way chosen under the model.
  const findOnly = parseStartForm(form({ message: 'x', how: 'approve', model: 'anthropic:mid', findOnly: '1' }));
  assert.ok(findOnly.ok);
  assert.deepEqual(findOnly.form, { message: 'x', how: 'without_ai', scope: { kind: 'workspace' } });
  assert.equal(howOf(form({ how: 'every_request', findOnly: '1' })), 'without_ai');
  assert.equal(howOf(form({ how: 'every_request', findOnly: '' })), 'every_request');
});

test('a pinned passage: one revision, at most 4,000 characters', () => {
  assert.deepEqual(pinnedOf(SOURCE, REVISION, '0-4000'), { sourceId: SOURCE, revisionId: REVISION, startChar: 0, endChar: 4000 });
  for (const bad of ['0-4001', '5-5', '9-3', '', 'a-b', '1-']) assert.equal(pinnedOf(SOURCE, REVISION, bad), null, bad);
  assert.equal(pinnedOf('nope', REVISION, '1-2'), null);
  assert.equal(pinnedOf(SOURCE, undefined, '1-2'), null);
});

test('the addresses: /ask, a chat at a turn, its preview and what was sent, and the reading view', () => {
  assert.equal(askHref(), '/ask');
  assert.equal(askHref({ all: true }), '/ask?all=1');
  assert.equal(askHref({ source: SOURCE, revision: REVISION, select: '1-9' }), `/ask?source=${SOURCE}&revision=${REVISION}&select=1-9`);
  assert.equal(turnAnchor(3), 'turn-3');
  assert.equal(chatHref(CHAT), `/ask/${CHAT}`);
  assert.equal(chatHref(CHAT, {}, turnAnchor(2)), `/ask/${CHAT}#turn-2`);
  assert.equal(chatHref(CHAT, { again: 2, notice: 'ask-top' }, 'ask-message'), `/ask/${CHAT}?again=2&notice=ask-top#ask-message`);
  // Only a code goes into the address, never text.
  assert.equal(chatHref(CHAT, { failed: 'cap_reached' }), `/ask/${CHAT}?failed=cap_reached`);
  // The jobs reading files attached (ADR-0024 §6 with ADR-0025): only ids, at most five.
  const J = (n: number) => `01a27669-6794-706c-a7a8-6eedf74ef4${String(n).padStart(2, '0')}`;
  assert.equal(chatHref(CHAT, { reading: [J(1), 'nope', J(2)] }, turnAnchor(1)), `/ask/${CHAT}?reading=${J(1)}%2C${J(2)}#turn-1`);
  assert.equal(chatHref(CHAT, { reading: [] }), `/ask/${CHAT}`);
  assert.deepEqual(readingParam(`${J(1)},${J(1)},x,${J(2)}`), [J(1), J(2)]);
  assert.equal(readingParam([1, 2, 3, 4, 5, 6].map(J).join(',')).length, 5);
  assert.deepEqual(readingParam(undefined), []);
  // A reading that ended without attaching: its refusal, or POII's own failure.
  assert.equal(attachmentFailureCode('attachment_never_send'), 'attachment_never_send');
  assert.equal(attachmentFailureCode('attachment_too_large'), 'attachment_too_large');
  assert.equal(attachmentFailureCode('reading_failed'), 'attachment_failed');
  assert.equal(attachmentFailureCode(null), 'attachment_failed');
  assert.equal(chatHref(CHAT, { failed: 'Your message contains…', notice: '<b>' }), `/ask/${CHAT}`);
  assert.equal(previewHref(CHAT, 4), `/ask/${CHAT}/turns/4/preview`);
  // Owner decision 34: with JavaScript, "Ask every time" opens the check as a sheet over the chat.
  assert.equal(checkSheetHref(CHAT, 4), `/ask/${CHAT}?check=4#turn-4`);
  assert.equal(sentHref(CHAT, 4), `/ask/${CHAT}/turns/4/sent`);
  assert.equal(chatReadingHref(CHAT), `/sources/${CHAT}/read`);
  assert.equal(chatReadingHref(CHAT, SOURCE), `/sources/${CHAT}/read?mark=${SOURCE}#mark-${SOURCE}`);
  assert.equal(turnParam('1'), 1);
  assert.equal(turnParam('50'), 50);
  for (const bad of ['0', '51', '', '1.5', '-1', '007', undefined]) assert.equal(turnParam(bad), null, String(bad));
});

test('an answer’s head says with which model and when, as people say them; POII’s own answers say so', () => {
  const at = '2026-12-04T09:02:00.000Z';
  assert.equal(answerHeading({ provider: 'anthropic', model: 'claude-sonnet-5-5', answeredAt: at }, 'answered', NOW), 'answered with Anthropic Sonnet 5.5, 09:02 UTC');
  assert.equal(answerHeading({ provider: 'openai', model: 'gpt-5.1-mini', answeredAt: at }, 'answered', NOW), 'answered with OpenAI GPT-5.1 mini, 09:02 UTC');
  assert.equal(answerHeading({ provider: null, model: null, answeredAt: at }, 'answered_without_ai', NOW), 'found this without AI, 09:02 UTC');
  assert.equal(answerHeading({ provider: null, model: null, answeredAt: at }, 'answered', NOW), 'answered, 09:02 UTC');
  assert.equal(answerHeading({ provider: 'anthropic', model: 'claude-sonnet-5-5', answeredAt: '2026-12-01T18:30:00.000Z' }, 'answered', NOW),
    'answered with Anthropic Sonnet 5.5, 1 Dec 2026, 18:30 UTC', 'an earlier day names the day');
  assert.equal(answerModel('anthropic', 'claude-opus-5-5'), 'Anthropic Opus 5.5');
  assert.equal(answerModel('anthropic', 'some-new-model'), 'Anthropic some-new-model', 'an unknown id as it is');
  assert.equal(shortTime('not a time', NOW), 'not a time');
});

test('a citation names the source and revision, or the record and version, and opens the Reader at the passage', () => {
  const passage = {
    recordId: null, recordVersionNo: null, sourceId: SOURCE, revisionId: REVISION, revisionNo: 2, startChar: 5, endChar: 30, title: 'Meeting notes', available: true,
  };
  assert.equal(placeName(passage), 'Meeting notes, revision 2');
  assert.equal(placeHref(passage), `/sources/${SOURCE}/read?revision=${REVISION}&start=5&end=30#span`);
  const record = { ...passage, recordId: CHAT, recordVersionNo: 3, sourceId: null, revisionId: null, revisionNo: null, startChar: null, endChar: null, title: 'Ship on Friday' };
  assert.equal(placeName(record), 'Ship on Friday, version 3');
  assert.equal(placeHref(record), `/records/${CHAT}`);
  assert.equal(placeName({ ...passage, available: false }), 'No longer available');
  assert.equal(placeHref({ ...passage, available: false }), null);
});

test('ADR-0025 §3: a cited passage of a file, and a turn\'s passage item, also name where it lies, in the Reader\'s words', () => {
  const passage = {
    recordId: null, recordVersionNo: null, sourceId: SOURCE, revisionId: REVISION, revisionNo: 1, startChar: 5, endChar: 30, title: 'Harbour report', available: true,
  };
  assert.equal(placeName({ ...passage, place: { kind: 'page', from: 3, to: 3 } }), 'Harbour report, revision 1, page 3');
  assert.equal(placeName({ ...passage, place: { kind: 'page', from: 4, to: 5 } }), 'Harbour report, revision 1, pages 4 to 5');
  assert.equal(placeName({ ...passage, place: { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' } }), 'Harbour report, revision 1, sheet Prices, B2:D9');
  assert.equal(placeName({ ...passage, place: { kind: 'slide', from: 7, to: 7, notes: true } }), 'Harbour report, revision 1, slide 7, notes');
  assert.equal(placeName({ ...passage, place: { kind: 'paragraph', from: 12, to: 12, heading: 'Pricing' } }), "Harbour report, revision 1, paragraph 12, under 'Pricing'");
  const item = { ...passage, key: 'M2', kind: 'passage' as const, label: 'source' as const, place: { kind: 'page' as const, from: 3, to: 3 } };
  assert.equal(itemName(item), 'Harbour report, revision 1, page 3');
  // Once gone, nothing of where it was.
  assert.equal(placeName({ ...passage, available: false, place: { kind: 'page', from: 3, to: 3 } }), 'No longer available');
});

const counts = (over: Partial<ChatTurnView['counts']> = {}): ChatTurnView['counts'] => ({
  statementsKept: 0, statementsModel: 0, statementsRemoved: 0, citationsKept: 0, citationsRemoved: 0,
  found: { confirmed: 0, replaced: 0, candidate: 0, source: 0 }, sent: { confirmed: 0, replaced: 0, candidate: 0, source: 0 }, neverSendLeftOut: 0, ...over,
});

test('"Where POII looked" comes from the turn’s own counts: the scope, the words, what it found and sent, and the never-send matches as a count', () => {
  assert.equal(labelCountWords({ confirmed: 0, replaced: 0, candidate: 0, source: 0 }), 'nothing');
  assert.equal(labelCountWords({ confirmed: 2, replaced: 0, candidate: 1, source: 3 }), '2 confirmed records, 1 record awaiting review and 3 passages of sources');
  const lines = lookedLines({
    state: 'answered', searchWords: ['ship', 'beta'],
    counts: counts({ found: { confirmed: 1, replaced: 0, candidate: 0, source: 2 }, sent: { confirmed: 1, replaced: 0, candidate: 0, source: 1 }, neverSendLeftOut: 2 }),
  }, 'workspace');
  assert.deepEqual(lines, [
    'POII searched the whole workspace for your words: ship, beta.',
    'It found 1 confirmed record and 2 passages of sources.',
    'It sent 1 confirmed record and 1 passage of a source with your question.',
    '2 matches were left out because they are marked never send to AI.',
  ]);
  const none = lookedLines({ state: 'answered_without_ai', searchWords: [], counts: counts() }, 'source');
  assert.deepEqual(none, ['POII searched the one source this chat is about and the records that quote it, but your question has no words to search for.', 'It found nothing.']);
});

test('what the citation check removed, and "Not from confirmed records"', () => {
  assert.equal(removedWords(counts()), null);
  assert.match(removedWords(counts({ citationsRemoved: 2, statementsRemoved: 1 }))!, /^POII removed 2 citations and 1 statement it could not check/);
  const st = (...labels: ChatCitationLabel[]) => ({ citations: labels.map(label => ({ label })) });
  assert.equal(notFromConfirmed([st('source'), st('candidate')]), true);
  assert.equal(notFromConfirmed([st('source', 'confirmed')]), false);
  assert.equal(notFromConfirmed([]), false);
  // ADR-0024 §7 and §9: an earlier chat is never a confirmed record; a statement of the model's own cites nothing and
  // carries its own label, so an answer made only of those is not "Not from confirmed records".
  assert.equal(notFromConfirmed([st('earlier_answer'), st('earlier_message')]), true);
  assert.equal(notFromConfirmed([st(), st()]), false);
  assert.equal(notFromConfirmed([st(), st('confirmed')]), false);
  assert.equal(notFromConfirmed([st(), st('source')]), true);
});

test('why there is no answer, in plain words; an unknown code is shown, never hidden', () => {
  assert.match(failureWords('cap_reached'), /spending limit/);
  assert.match(failureWords('ai_not_allowed'), /never send to AI/);
  assert.match(failureWords('preview_stale'), /Send again/);
  assert.equal(failureWords('something_new'), 'There is no answer (code: something_new).');
  assert.equal(failureWords(null), 'There is no answer.');
});

test('the live region announces a new answer, or that there is none; nothing while it waits', () => {
  const answer = { statements: [{}, {}] } as unknown as ChatTurnView['answer'];
  assert.equal(announcement({ turnNo: 3, state: 'answered', answer }), 'The answer to question 3 is here, with 2 statements.');
  assert.equal(announcement({ turnNo: 1, state: 'answered_without_ai', answer: { statements: [] } as unknown as ChatTurnView['answer'] }), 'The answer to question 1 is here.');
  assert.equal(announcement({ turnNo: 2, state: 'failed', answer: null }), 'There is no answer to question 2.');
  assert.equal(announcement({ turnNo: 2, state: 'waiting', answer: null }), '');
  assert.equal(announcement(undefined), '');
});

test('what is left with one provider today and this month', () => {
  const usage = {
    providers: [{ provider: 'anthropic', capUsd: 20, remainingUsd: 19.5, daily: { capUsd: 2, remainingUsd: 1.98 } }],
  } as unknown as Parameters<typeof leftWords>[0];
  assert.equal(leftWords(usage, 'anthropic'), 'Anthropic: $1.98 of $2.00 today, $19.50 of $20.00 this month');
  assert.equal(leftWords(usage, 'openai'), null);
  assert.equal(leftWords(null, 'anthropic'), null);
});

test('a turn’s answer ends where the next question starts, on the page or, on an earlier page, in the chat’s layout', () => {
  // A chat's text: the header, then question 1 (user), its answer (assistant) and POII's note (assistant), question 2.
  const block = (role: 'user' | 'assistant', start: number, end: number) =>
    ({ type: 'message' as const, index: 0, role, speaker: role === 'user' ? 'Person' : 'POII', at: null, start, end, ranges: [[start + 40, end] as [number, number]] });
  const blocks = [
    { type: 'heading' as const, level: 1, start: 0, end: 20, ranges: [[2, 20] as [number, number]] },
    { type: 'note' as const, start: 22, end: 80, ranges: [[22, 80] as [number, number]] },
    block('user', 82, 160), block('assistant', 162, 300), block('assistant', 302, 400), block('user', 402, 480), block('assistant', 482, 600),
  ];
  const chat = { turnCount: 2, blocks, textLength: 601 };
  const one = { turnNo: 1, message: { startChar: 122, endChar: 160 } };
  const two = { turnNo: 2, message: { startChar: 442, endChar: 480 } };
  assert.equal(answerEnd(one, two, chat), 442, 'the next turn on the page');
  assert.equal(answerEnd(one, undefined, chat), 402, 'not on this page: the next question in the layout, past both answer blocks');
  assert.equal(answerEnd(two, undefined, chat), 601, 'the newest turn runs to the end of the text');
  // An earlier page whose next question the layout does not hold (an older text, or none): no end, so no marks.
  assert.equal(answerEnd(one, undefined, { ...chat, blocks: blocks.slice(0, 4) }), null);
  assert.equal(answerEnd(one, undefined, { ...chat, blocks: [] }), null);
  // The newest turn of the chat ends at a question the layout already holds (asked meanwhile), else at the text's end.
  assert.equal(answerEnd({ ...one, turnNo: 2 }, undefined, chat), 402);
  assert.equal(answerEnd(two, undefined, { ...chat, blocks: [] }), 601);
});

test('a paid failure never says nothing was spent: after the call the words say no answer was saved, not that nothing was', () => {
  for (const code of ['refused', 'truncated', 'malformed', 'provider_error', 'network_error', 'interrupted', 'something_new']) {
    assert.doesNotMatch(failureWords(code), /Nothing was saved/, code);
  }
  assert.match(failureWords('malformed'), /No answer was saved\./);
});

test('the failure banner opens with what is known: nothing was sent, or POII cannot tell', () => {
  assert.equal(failureOpening('consent_out_of_scope'), 'Nothing was sent.');
  assert.equal(failureOpening('role_not_allowed'), 'Nothing was sent.');
  for (const code of ['api_timeout', 'api_unreachable', 'idempotency_mismatch', 'send_in_progress']) {
    assert.equal(failureOpening(code), 'It is not known whether it was sent.', code);
  }
  assert.match(failureWords('idempotency_mismatch'), /already used/);
  // 409 send_in_progress: a second press while the first is still on its way did nothing itself (API: the Idempotency-Key
  // is claimed first); the words say so, never "There is no answer (code: …)".
  assert.match(failureWords('send_in_progress'), /first press is still on its way, so this one did nothing/);
  assert.doesNotMatch(failureWords('send_in_progress'), /code:/);
});

test('the most capable model: chosen only with ai_top_tier, and the refusal says which allowance is missing', () => {
  assert.equal(mayChooseTier(['ai_execute'], 'top'), false);
  assert.equal(mayChooseTier(['ai_execute', 'ai_top_tier'], 'top'), true);
  assert.equal(mayChooseTier(undefined, 'top'), false);
  assert.equal(mayChooseTier(['ai_execute'], 'mid'), true);
  assert.match(failureWords('role_not_allowed', { topTierMissing: true }), /does not include the most capable model/);
  assert.doesNotMatch(failureWords('role_not_allowed', { topTierMissing: true }), /Only someone who may spend/);
  assert.match(failureWords('role_not_allowed'), /Only someone who may spend on AI/);

  const providers = [{
    provider: 'anthropic' as const,
    tiers: [
      { tier: 'small' as const, model: 'claude-haiku', available: true },
      { tier: 'mid' as const, model: 'claude-sonnet', available: true },
      { tier: 'top' as const, model: 'claude-opus', available: true },
    ],
  }];
  // ADR-0024 §8: only the models that can be used are offered; the rest are counted, to say once why they are not.
  const without = modelChoices(providers, 'mid', ['ai_execute'], 'anthropic');
  assert.deepEqual(without.map(o => [o.value, o.name, o.hint, o.recommended]), [
    ['anthropic:small', 'claude-haiku', 'Quick', false],
    ['anthropic:mid', 'claude-sonnet', 'Standard', true],
  ]);
  assert.equal(modelsLeftOut(providers, ['ai_execute']), 1, 'the most capable model, not in the allowance');
  assert.equal(leftOutWords(1), 'One more model is not offered here: not set up on this POII, or not in your AI allowance.');
  assert.equal(leftOutWords(3), '3 more models are not offered here: not set up on this POII, or not in your AI allowance.');
  assert.equal(modelChoices(providers, 'mid', ['ai_execute', 'ai_top_tier']).length, 3);
  assert.equal(modelsLeftOut(providers, ['ai_execute', 'ai_top_tier']), 0);
  const openai = { provider: 'openai' as const, tiers: [{ tier: 'mid' as const, model: 'gpt-6.2-sol', available: true }, { tier: 'top' as const, model: null, available: false }] };
  assert.deepEqual(modelChoices([openai], 'mid', ['ai_top_tier']).map(o => o.value), ['openai:mid']);
  assert.equal(modelsLeftOut([openai], ['ai_top_tier']), 2, 'a tier with no model and a tier not set up');
  // With two providers the provider is said too, and only the settings' provider's model at Ask POII's tier is recommended.
  const both = modelChoices([...providers, openai], 'mid', ['ai_execute'], 'anthropic');
  assert.deepEqual(both.map(o => [o.value, o.hint, o.recommended]), [
    ['anthropic:small', 'Anthropic · Quick', false], ['anthropic:mid', 'Anthropic · Standard', true], ['openai:mid', 'OpenAI · Standard', false],
  ]);
});

test('a model is named short in the message box, as people say it', () => {
  assert.equal(shortModelName('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(shortModelName('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(shortModelName('claude-opus-5'), 'Opus 5');
  assert.equal(shortModelName('gpt-6.2-sol'), 'GPT-6.2 Sol');
  assert.equal(shortModelName('gpt-5.1-mini'), 'GPT-5.1 mini');
  assert.equal(shortModelName('mistral-large'), 'mistral-large');
});

test('"This did not help" is offered only to someone whose allowance includes the most capable model', () => {
  const base = { ai: true, mayTop: true, newest: true, answeredByProvider: true, chatTier: 'mid' as const, topReady: true, aiAllowedRequested: true, archived: false };
  assert.equal(offersTopModel(base), true);
  assert.equal(offersTopModel({ ...base, mayTop: false }), false, 'without ai_top_tier the chat would be stuck on a model it may not send to');
  assert.equal(offersTopModel({ ...base, chatTier: 'top' }), false);
  assert.equal(offersTopModel({ ...base, newest: false }), false);
  assert.equal(offersTopModel({ ...base, answeredByProvider: false }), false);
  assert.equal(offersTopModel({ ...base, topReady: false }), false);
  assert.equal(offersTopModel({ ...base, archived: true }), false);
});

test('a standing approval starts a new chat only when it covers the provider and model the form sends with', () => {
  const standing = consent({ id: '01900000-0000-7000-8000-0000000000f2', mode: 'standing', subject: { kind: 'workspace', id: null, title: null } as AiConsentView['subject'] });
  const openai = consent({ id: '01900000-0000-7000-8000-0000000000f3', mode: 'standing', provider: 'openai', subject: standing.subject });
  const renew = consent({ id: '01900000-0000-7000-8000-0000000000f4', mode: 'standing', subject: standing.subject, needsRenewal: 'price_changed' as AiConsentView['needsRenewal'] });
  const once = consent({});
  // The page's default (coveringConsent over the standing ones): only one that covers the selected model.
  assert.equal(coveringConsent(consentsForChat([openai, standing], ME, ''), 'anthropic', 'mid')?.id, standing.id, 'not the first one: the one that covers it');
  assert.equal(coveringConsent(consentsForChat([openai], ME, ''), 'anthropic', 'mid'), null, 'another provider');
  assert.equal(coveringConsent(consentsForChat([renew], ME, ''), 'anthropic', 'mid'), null, 'waiting to be renewed');
  assert.equal(coveringConsent(consentsForChat([standing], ME, ''), 'anthropic', 'top'), null, 'another model');
  assert.equal(consentCovers(standing, 'anthropic', 'mid'), true);
  assert.equal(consentCovers(standing, null, 'mid'), false);
  // The action's check before it makes the chat.
  assert.equal(coversNewChat([standing], ME, standing.id, 'anthropic', 'mid'), true);
  assert.equal(coversNewChat([standing], ME, standing.id, 'anthropic', 'small'), false, 'the select changed the model without JavaScript');
  assert.equal(coversNewChat([renew], ME, renew.id, 'anthropic', 'mid'), false);
  assert.equal(coversNewChat([openai], ME, openai.id, 'anthropic', 'mid'), false);
  assert.equal(coversNewChat([once], ME, once.id, 'anthropic', 'mid'), false, 'an approval for one chat never starts another');
  assert.equal(coversNewChat([standing], SOMEONE, standing.id, 'anthropic', 'mid'), false, 'only the person who gave it');
  assert.equal(coversNewChat([standing], ME, '01900000-0000-7000-8000-0000000000ff', 'anthropic', 'mid'), false);
  assert.equal(consentModelWords(consent({ tasks: [{ task: 'ask', tier: 'top', model: 'x' }, { task: 'ask', tier: 'mid', model: 'y' }] as AiConsentView['tasks'] })),
    'Anthropic · Standard, Most capable');
});

test('what is left is shown for every provider /ask may choose', () => {
  const usage = {
    providers: [
      { provider: 'anthropic', remainingUsd: 19.5, capUsd: 20, daily: { remainingUsd: 1.98, capUsd: 2 } },
      { provider: 'openai', remainingUsd: 9, capUsd: 10, daily: { remainingUsd: 1, capUsd: 1 } },
    ],
  } as unknown as Parameters<typeof leftWordsAll>[0];
  assert.equal(leftWordsAll(usage, ['anthropic', 'openai']), 'Anthropic: $1.98 of $2.00 today, $19.50 of $20.00 this month; OpenAI: $1.00 of $1.00 today, $9.00 of $10.00 this month');
  assert.equal(leftWordsAll(usage, ['openai']), 'OpenAI: $1.00 of $1.00 today, $9.00 of $10.00 this month');
  assert.equal(leftWordsAll(null, ['anthropic']), null);
});

test('back to the chat, and after proposing, on the page that shows the turn', () => {
  // 25 turns: the newest page holds 16 to 25, then 6 to 15 (before=16), then 1 to 5 (before=6).
  assert.equal(turnPageBefore(25, 25), undefined);
  assert.equal(turnPageBefore(16, 25), undefined);
  assert.equal(turnPageBefore(15, 25), 16);
  assert.equal(turnPageBefore(6, 25), 16);
  assert.equal(turnPageBefore(5, 25), 6);
  assert.equal(turnPageBefore(1, 25), 6);
  assert.equal(turnPageBefore(1, 11), 2);
  assert.equal(turnPageBefore(2, 11), undefined);
  assert.equal(turnPageBefore(3, 3), undefined);
  assert.equal(beforeParam('2'), 2);
  assert.equal(beforeParam('51'), 51);
  for (const bad of ['1', '52', 'x', '', undefined, '2.5']) assert.equal(beforeParam(bad), undefined, String(bad));
  assert.equal(chatHref(CHAT, { before: 6, notice: 'ask-proposed' }, 'proposal-1-1'), `/ask/${CHAT}?before=6&notice=ask-proposed#proposal-1-1`);
});

test('a second press of an Ask once form after the first one sent only opens the turn', () => {
  const job = '01900000-0000-7000-8000-0000000000a9';
  assert.equal(sentSinceDrawn({ state: 'unsent', jobId: null }, ''), false, 'not sent yet: approve and send');
  for (const state of ['waiting', 'answered', 'answered_without_ai'] as const) assert.equal(sentSinceDrawn({ state, jobId: job }, ''), true, state);
  assert.equal(sentSinceDrawn({ state: 'failed', jobId: job }, ''), true, 'the first press sent it, and it failed');
  assert.equal(sentSinceDrawn({ state: 'failed', jobId: job }, job), false, 'the failure the form was drawn under: Send again');
  assert.equal(sentSinceDrawn({ state: 'failed', jobId: null }, ''), false);
});

test('ADR-0023 §4: the evidence panel opens by a link, at a view and a question, on the page of turns it is on', () => {
  assert.equal(evidenceParam('where'), 'where');
  assert.equal(evidenceParam('marks'), 'marks');
  assert.equal(evidenceParam('sent'), 'sent');
  for (const bad of [undefined, '', 'all', 'WHERE', 'sent ']) assert.equal(evidenceParam(bad), null, String(bad));
  assert.equal(evidenceHref(CHAT, { view: 'where' }), `/ask/${CHAT}?evidence=where#ask-evidence`);
  assert.equal(evidenceHref(CHAT, { before: 12, view: 'sent', turn: 3 }), `/ask/${CHAT}?before=12&evidence=sent&turn=3#ask-evidence`);
  assert.equal(evidenceHref(CHAT, { before: null, view: 'marks', turn: 1 }), `/ask/${CHAT}?evidence=marks&turn=1#ask-evidence`);
  assert.equal(evidenceHref(CHAT, { view: 'where', turn: 2, cite: 3 }), `/ask/${CHAT}?evidence=where&turn=2&cite=3#ask-evidence`, 'at a numbered place');
  assert.equal(citeParam('1'), 1);
  assert.equal(citeParam('100'), 100);
  for (const bad of ['0', '101', '', '1.5', '-1', 'x', '0001', undefined]) assert.equal(citeParam(bad), null, String(bad));
});

const cited = (over: Partial<ChatCitationView>): ChatCitationView => ({
  citationNo: 1, itemKey: 'source:1', label: 'source', recordId: null, recordVersionNo: null, sourceId: SOURCE, revisionId: REVISION, revisionNo: 1,
  startChar: 10, endChar: 20, title: 'Meeting notes', quote: 'ship on Friday', available: true, ...over,
});

test('the places an answer cites are numbered once each, in the order it first cites them, for its chips and the panel', () => {
  const a = cited({});
  const b = cited({ citationNo: 2, itemKey: 'record:1', label: 'confirmed', recordId: CHAT, recordVersionNo: 2, sourceId: null, revisionId: null, revisionNo: null,
    startChar: null, endChar: null, title: 'Ship on Friday', quote: null });
  const c = cited({ citationNo: 3, startChar: 40, endChar: 52, quote: 'not on Monday' });
  const { places, numberOf } = numberedPlaces([
    { statementNo: 1, citations: [b, a] },
    { statementNo: 2, citations: [{ ...a, citationNo: 4 }, c] },
  ]);
  assert.deepEqual(places.map(p => [p.no, p.name, p.label, p.statements]), [
    [1, 'Ship on Friday, version 2', 'confirmed', [1]],
    [2, 'Meeting notes, revision 1', 'source', [1, 2]],
    [3, 'Meeting notes, revision 1', 'source', [2]],
  ]);
  assert.equal(numberOf(a), 2);
  assert.equal(numberOf({ ...a, citationNo: 9 }), 2, 'the same place, cited again');
  assert.equal(numberOf(c), 3);
  assert.equal(numberOf(cited({ startChar: 0, endChar: 1, quote: 'elsewhere' })), 0, 'a place the answer does not cite');
  assert.deepEqual(numberedPlaces([]).places, []);
  assert.equal(sourcesWords(1), '1 source');
  assert.equal(sourcesWords(3), '3 sources');
  assert.equal(citedByWords([2]), 'Cited by statement 2');
  assert.equal(citedByWords([1, 3]), 'Cited by statements 1, 3');
});

test('a code POII gave the model for an item reads as the item’s name; other words stay as they are', () => {
  const names = itemCodeNames({
    items: [{ key: 'M2', kind: 'record', label: 'confirmed', recordId: CHAT, recordVersionNo: 3, sourceId: null, revisionId: null, startChar: null, endChar: null,
      revisionNo: null, title: 'Ship on Friday', available: true }],
    statements: [{ citations: [cited({ itemKey: 'M1' })] }],
  });
  assert.deepEqual([...names], [['M1', 'Meeting notes, revision 1'], ['M2', 'Ship on Friday, version 3']]);
  assert.equal(withoutItemCodes('POII found this in M1: ship on Friday (see M2).', names), 'POII found this in Meeting notes, revision 1: ship on Friday (see Ship on Friday, version 3).');
  assert.equal(withoutItemCodes('M3 and A4 are not codes of this turn; M10x is not a code.', names), 'M3 and A4 are not codes of this turn; M10x is not a code.');
  assert.equal(withoutItemCodes('M1', new Map()), 'M1');
});

test('a reply’s cost in one line: what it cost and what is left today', () => {
  const cost = { callUsd: 0.011, daily: { remainingUsd: 1.989, capUsd: 2, resetsAt: '2026-12-05T00:00:00.000Z' } };
  assert.equal(replyCostLine(cost), 'This reply $0.0110. Left today $1.99 of $2.00.');
});

test('where a passage sits: the words around it in its block, and the message it is in', () => {
  const text = 'Title line\nuser prompt: We said we would ship on Friday, not on Monday, because of the review.\nassistant: Fine.';
  const start = text.indexOf('ship on Friday');
  const end = start + 'ship on Friday'.length;
  const header = 'user prompt: '.length;
  const msgStart = text.indexOf('user prompt');
  const msgEnd = text.indexOf('\nassistant');
  const blocks: ReadingBlock[] = [
    { type: 'note', start: 0, end: 10, ranges: [[0, 10]] },
    { type: 'message', index: 1, role: 'user', speaker: 'user prompt', at: '2026-12-04T09:00:00.000Z', start: msgStart, end: msgEnd, ranges: [[msgStart + header, msgEnd]] },
    { type: 'message', index: 2, role: 'assistant', speaker: 'assistant', at: null, start: msgEnd + 1, end: text.length, ranges: [[msgEnd + 12, text.length]] },
  ];
  const at = passageContext(text, blocks, start, end);
  assert.deepEqual(at, {
    before: 'We said we would ',
    after: ', not on Monday, because of the review.',
    message: { index: 1, speaker: 'user prompt', at: '2026-12-04T09:00:00.000Z' },
  }, 'the message’s header line is left out');
  const short = passageContext(text, blocks, start, end, 10);
  assert.equal(short?.before, '…we would ', 'long words around it are shortened at a space');
  assert.equal(short?.after, ', not on…');
  assert.equal(passageContext('plain words here', [{ type: 'paragraph', start: 0, end: 16, ranges: [[0, 16]] }], 6, 11)?.message, null, 'a document has no message');
  assert.equal(passageContext(text, [], start, end), null, 'no block holds it');
});

test('the evidence panel shows the question the address names when the page shows it, else the newest answered one', () => {
  const turns = [{ turnNo: 1, answer: {} }, { turnNo: 2, answer: {} }, { turnNo: 3, answer: null }];
  assert.equal(evidenceTurn(turns, 1)?.turnNo, 1);
  assert.equal(evidenceTurn(turns, 3)?.turnNo, 3, 'a question without an answer, when named');
  assert.equal(evidenceTurn(turns, null)?.turnNo, 2, 'the newest with an answer');
  assert.equal(evidenceTurn(turns, 9)?.turnNo, 2, 'a question this page does not show');
  assert.equal(evidenceTurn([{ turnNo: 1, answer: null }], null)?.turnNo, 1, 'with no answer yet, the newest');
  assert.equal(evidenceTurn([], 1), undefined);
});

test('owner decision 35: in the message box Enter sends, Shift+Enter starts a new line, and an input method keeps its Enter', () => {
  const press = { key: 'Enter', shiftKey: false, altKey: false, isComposing: false, keyCode: 13 };
  assert.equal(enterSends(press), true, 'Enter sends');
  assert.equal(enterSends({ ...press, keyCode: undefined }), true, 'with no key code at all');
  assert.equal(enterSends({ ...press, shiftKey: true }), false, 'Shift+Enter starts a new line');
  assert.equal(enterSends({ ...press, altKey: true }), false, 'Alt+Enter is the browser’s');
  assert.equal(enterSends({ ...press, isComposing: true, keyCode: 229 }), false, 'the Enter that ends a word in an input method');
  assert.equal(enterSends({ ...press, keyCode: 229 }), false, 'the same in Safari, which says it is not composing');
  assert.equal(enterSends({ ...press, key: 'a', keyCode: 65 }), false, 'any other key is typed');
});

test('owner decision 34: the short sheet of Check before it is sent says what goes, to which model, at most what and what is left today', () => {
  const FILE_A = '01900000-0000-7000-8000-0000000000a1';
  const FILE_B = '01900000-0000-7000-8000-0000000000b2';
  const passage = (sourceId: string) => ({ kind: 'passage' as const, sourceId });
  const record = { kind: 'record' as const, sourceId: null };
  const first = { turnNo: 1, historyFrom: 1, items: [] };
  assert.equal(carriedWords(first), 'Your question');
  assert.equal(carriedWords({ ...first, items: [passage(FILE_A)] }), 'Your question and 1 passage from 1 file');
  assert.equal(carriedWords({ turnNo: 3, historyFrom: 1, items: [passage(FILE_A), passage(FILE_B), passage(FILE_A)] }), 'Your question, the chat so far and 3 passages from 2 files');
  assert.equal(carriedWords({ turnNo: 3, historyFrom: 1, items: [record, record, passage(FILE_A)] }), 'Your question, the chat so far, 2 records and 1 passage from 1 file');
  assert.equal(carriedWords({ turnNo: 9, historyFrom: 4, items: [record] }), 'Your question, the chat from question 4 on and 1 record', 'the history trimmed');
  assert.equal(carriedWords({ turnNo: 2, historyFrom: 2, items: [] }), 'Your question', 'no history goes with it');
  assert.equal(
    checkSummary({ turnNo: 2, historyFrom: 1, items: [passage(FILE_A), passage(FILE_B)], model: 'claude-sonnet-5-5', estimatedCostUsd: 0.0412, remainingDailyCapUsd: 1.2 }),
    'Your question, the chat so far and 2 passages from 2 files to Claude Sonnet 5.5, at most $0.0412. Left today $1.20.',
  );
});

test('ADR-0024 §3: "Work with a model" has its own task, its own words for the ways of answering, and its own approvals', () => {
  assert.equal(taskOfMode('model'), 'work');
  assert.equal(taskOfMode('records'), 'ask');
  assert.equal(howChoice('approve', undefined, 'model').label, 'Ask once: approve for this chat');
  assert.match(howChoice('approve', undefined, 'model').meaning, /what the model may read/);
  assert.match(howChoice('every_request', undefined, 'model').meaning, /before every step/);
  assert.match(howChoice('consent', 'standing', 'model').label, /standing/);
  assert.equal(howChoice('approve').label, howChoice('approve', undefined, 'records').label, 'the first mode keeps its words');
  const work = consent({ id: '01900000-0000-7000-8000-0000000000f2', tasks: [{ task: 'work', tier: 'mid', model: 'claude-sonnet-5-5' }] });
  const ask = consent({});
  assert.deepEqual(consentsForChat([ask, work], ME, CHAT, 'work').map(c => c.id), [work.id], 'an approval for the first mode never covers this one');
  assert.deepEqual(consentsForChat([ask, work], ME, CHAT).map(c => c.id), [ask.id], 'and the other way round');
  assert.equal(coveringConsent([work], 'anthropic', 'mid', 'work')?.id, work.id);
  assert.equal(coveringConsent([work], 'anthropic', 'mid'), null);
  assert.equal(consentCovers(work, 'anthropic', 'mid', 'work'), true);
  assert.equal(consentCovers(work, 'anthropic', 'top', 'work'), false);
});

test('ADR-0024 §13: the addresses of the scope page, of asking once, and of Go on', () => {
  assert.equal(scopeHref(CHAT), `/ask/${CHAT}/scope`);
  assert.equal(previewHref(CHAT, 2, 'approve'), `/ask/${CHAT}/turns/2/preview?how=approve`);
  assert.equal(previewHref(CHAT, 2), `/ask/${CHAT}/turns/2/preview`);
  assert.equal(chatHref(CHAT, { goOn: true }, 'ask-message'), `/ask/${CHAT}?goon=1#ask-message`);
});

test('ADR-0024: each refusal of this mode is told in words, and says that nothing was sent where nothing was', () => {
  for (const code of ['attachment_not_text', 'attachment_never_send', 'attachment_too_large', 'attachment_limit', 'attachment_failed', 'attachment_reading', 'instructions_never_send', 'turn_limit_too_low', 'chat_scope_too_large', 'chat_mode_fixed']) {
    const words = failureWords(code);
    assert.ok(words && !words.includes(code), `${code} has words of its own`);
  }
  assert.match(failureWords('attachment_not_text'), /Nothing was attached and nothing was sent/);
  assert.match(failureWords('attachment_not_text'), /PDFs, Word, PowerPoint and Excel files/, 'it no longer says only text is taken');
  assert.match(failureWords('attachment_reading'), /still reading a file you attached/);
  assert.match(failureWords('turn_limit_too_low'), /What the model may read/);
});
