import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChatReadView, ChatRoundView, ChatWorkView, FolderView } from '@poii/contracts';
import {
  ATTACH_FORM_MAX_BYTES, attachedFiles, attachmentReadingWords, chatsScopeWords, currentStepWords, filesScopeWords, folderPaths, GO_ON_WORDS,
  lookInGroups, lookInValue, modelReads, modeOf, modeParam,
  parseChatsScope, parseInstructions, parseLookIn, parseScope, parseTurnLimit, parseWorkStart, readOutcomeWords, readsWords, readTargetWords,
  roundCheckHref, scopeLine, stepLines, stepNo, stoppedWords, turnAttachments, workCoverageWords, WORK_FIELD_NAMES, type WorkLimits,
} from '../src/lib/ai-work';

// ADR-0024 §3, §4, §6, §9, §11 and §13: the pure helpers of the "Work with a model" screens (src/lib/ai-work.ts).

const CHAT = '01900000-0000-7000-8000-00000000c4a7';
const OTHER = '01900000-0000-7000-8000-00000000c4a8';
const SOURCE = '01900000-0000-7000-8000-0000000000a1';
const SOURCE2 = '01900000-0000-7000-8000-0000000000a2';
const PROJECT = '01900000-0000-7000-8000-0000000000d1';
const FOLDER = '01900000-0000-7000-8000-0000000000d2';
const CHILD = '01900000-0000-7000-8000-0000000000d3';
const CONSENT = '01900000-0000-7000-8000-0000000000f1';
const LIMITS: WorkLimits = {
  scopeMaxFiles: 20, scopeMaxChats: 10, attachmentsPerMessage: 5, attachmentMaxBytes: 5 * 1024 * 1024, instructionsMaxChars: 2000, turnLimitMaxUsd: 100,
};

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const v of Array.isArray(value) ? value : [value]) fd.append(name, v);
  return fd;
}

function folder(id: string, name: string, parentFolderId: string | null): FolderView {
  return { id, name, parentFolderId, projectId: PROJECT } as unknown as FolderView;
}

function read(over: Partial<ChatReadView>): ChatReadView {
  return {
    roundNo: 1, orderNo: 1, kind: 'read_file', target: { kind: 'file', key: 'F1', title: 'Pricing talks, March', available: true }, outcome: 'whole',
    reason: null, readKey: 'R1', startChar: 0, endChar: 1200, totalChars: 1200, chars: 1200, textSha256Prefix: '0123456789ab', fromTurnNo: null, toTurnNo: null, sentInRound: 2, ...over,
  };
}

function round(roundNo: number, endedAs: ChatRoundView['endedAs']): ChatRoundView {
  return {
    roundNo, requestSha256: 'a'.repeat(64), sentAt: '2026-12-13T10:00:00.000Z', endedAs, endedAt: endedAs ? '2026-12-13T10:00:05.000Z' : null,
    replySha256: endedAs ? 'b'.repeat(64) : null, inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10, costUsd: 0.01,
    basis: 'reported', boundUsd: 0.2,
  };
}

function work(over: Partial<ChatWorkView['scope']>): Pick<ChatWorkView, 'scope'> {
  return {
    scope: {
      versionNo: 1, scopeSha256: 'c'.repeat(64), setByActorId: CHAT, setAt: '2026-12-13T10:00:00.000Z',
      scope: { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'none' } }, items: [], ...over,
    },
  };
}

test('the mode of a form and of an address: records unless it says model', () => {
  assert.equal(modeOf(form({ mode: 'model' })), 'model');
  assert.equal(modeOf(form({ mode: 'records' })), 'records');
  assert.equal(modeOf(form({})), 'records');
  assert.equal(modeOf(form({ mode: 'MODEL' })), 'records');
  assert.equal(modeParam('model'), 'model');
  assert.equal(modeParam(undefined), 'records');
  assert.equal(modeParam('anything'), 'records');
});

test('"Look in": its values round-trip, and anything else is refused', () => {
  assert.equal(lookInValue({ kind: 'named', sourceIds: [SOURCE] }), 'named');
  assert.equal(lookInValue({ kind: 'workspace' }), 'workspace');
  assert.equal(lookInValue({ kind: 'folder', folderId: FOLDER }), `folder:${FOLDER}`);
  assert.equal(lookInValue({ kind: 'project', projectId: PROJECT }), `project:${PROJECT}`);
  assert.deepEqual(parseLookIn('named', [SOURCE, SOURCE, 'not-an-id']), { kind: 'named', sourceIds: [SOURCE] }, 'named files once each, ids only');
  assert.deepEqual(parseLookIn(`folder:${FOLDER}`, [SOURCE]), { kind: 'folder', folderId: FOLDER });
  assert.deepEqual(parseLookIn(`project:${PROJECT}`, []), { kind: 'project', projectId: PROJECT });
  assert.deepEqual(parseLookIn('workspace', []), { kind: 'workspace' });
  assert.equal(parseLookIn('folder:../../etc', []), null);
  assert.equal(parseLookIn('somewhere', []), null);
});

test('"Look in" offers what is named first, then projects and their folders by path, then everything; archived projects are left out', () => {
  const folders = new Map([[PROJECT, [folder(FOLDER, 'Contracts', null), folder(CHILD, '2026', FOLDER)]]]);
  const groups = lookInGroups(
    [{ id: PROJECT, name: 'Clients', archivedAt: null }, { id: OTHER, name: 'Old', archivedAt: '2026-01-01T00:00:00.000Z' }], folders,
  );
  assert.deepEqual(groups.map(g => g.label), ['What the model may read', 'One project', 'One folder', 'Everything']);
  assert.deepEqual(groups[0]!.options, [{ value: 'named', label: 'Only what I attach or name' }]);
  assert.deepEqual(groups[1]!.options, [{ value: `project:${PROJECT}`, label: 'Clients' }]);
  assert.deepEqual(groups[2]!.options.map(o => o.label), ['Clients › Contracts', 'Clients › Contracts › 2026']);
  assert.deepEqual(groups[3]!.options, [{ value: 'workspace', label: 'Everything except never-send' }]);
  assert.deepEqual(lookInGroups([], new Map()).map(g => g.label), ['What the model may read', 'Everything'], 'no projects, no project groups');
  assert.deepEqual(folderPaths([folder(CHILD, '2026', FOLDER), folder(FOLDER, 'Contracts', null)]).map(f => f.path).sort(), ['Contracts', 'Contracts › 2026']);
});

test('earlier chats: none by default, the person\'s named chats up to the limit, or all of theirs', () => {
  assert.deepEqual(parseChatsScope(form({}), 10), { ok: true, value: { kind: 'none' } });
  assert.deepEqual(parseChatsScope(form({ chats: 'mine' }), 10), { ok: true, value: { kind: 'mine' } });
  assert.deepEqual(parseChatsScope(form({ chats: 'named', chatIds: [CHAT, CHAT, OTHER] }), 10), { ok: true, value: { kind: 'named', chatIds: [CHAT, OTHER] } });
  assert.equal(parseChatsScope(form({ chats: 'named' }), 10).ok, false, 'naming none is not a choice');
  assert.equal(parseChatsScope(form({ chats: 'named', chatIds: [CHAT, OTHER] }), 1).ok, false, 'at most the limit');
  assert.equal(parseChatsScope(form({ chats: 'others' }), 10).ok, false);
});

test('the scope a form posts: "Look in" with its named files, then the earlier chats', () => {
  assert.deepEqual(parseScope(form({ lookIn: 'named', namedSourceIds: [SOURCE, SOURCE2] }), LIMITS), {
    ok: true, value: { files: { kind: 'named', sourceIds: [SOURCE, SOURCE2] }, chats: { kind: 'none' } },
  });
  assert.deepEqual(parseScope(form({}), LIMITS), { ok: true, value: { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'none' } } }, 'named is the default');
  assert.equal(parseScope(form({ lookIn: 'folder:x' }), LIMITS).ok, false);
  assert.equal(parseScope(form({ lookIn: 'named', namedSourceIds: [SOURCE, SOURCE2] }), { ...LIMITS, scopeMaxFiles: 1 }).ok, false);
});

test('"Your own instructions": absent is no change, empty clears, line ends as one newline, at most the limit', () => {
  assert.deepEqual(parseInstructions(form({}), 2000), { ok: true, value: null });
  assert.deepEqual(parseInstructions(form({ instructions: '  ' }), 2000), { ok: true, value: '' });
  assert.deepEqual(parseInstructions(form({ instructions: 'Answer in French.\r\nBe brief.' }), 2000), { ok: true, value: 'Answer in French.\nBe brief.' });
  assert.equal(parseInstructions(form({ instructions: 'x'.repeat(2001) }), 2000).ok, false);
});

test('the most one question may cost: whole cents, more than zero, up to the limit; empty keeps the default', () => {
  assert.deepEqual(parseTurnLimit('', 100), { ok: true, value: null });
  assert.deepEqual(parseTurnLimit('1', 100), { ok: true, value: 1 });
  assert.deepEqual(parseTurnLimit('$2.50', 100), { ok: true, value: 2.5 });
  assert.deepEqual(parseTurnLimit('0.05', 100), { ok: true, value: 0.05 });
  assert.equal(parseTurnLimit('0', 100).ok, false);
  assert.equal(parseTurnLimit('1.005', 100).ok, false);
  assert.equal(parseTurnLimit('101', 100).ok, false);
  assert.equal(parseTurnLimit('-1', 100).ok, false);
  assert.equal(parseTurnLimit('one', 100).ok, false);
});

test('attachments: the empty part of a file field that chose nothing is dropped; count and the form\'s size are checked before anything is uploaded', () => {
  const file = (name: string, size: number) => ({ name, size, type: 'text/plain' });
  const fd = (files: unknown[]) => ({ getAll: (name: string) => (name === 'attach' ? files : []) });
  assert.deepEqual(attachedFiles(fd([file('', 0)]), LIMITS), { ok: true, value: [] });
  assert.equal(attachedFiles(fd([file('a.txt', 10), 'text']), LIMITS).ok, true);
  assert.equal((attachedFiles(fd([file('a.txt', 10), 'text']), LIMITS) as { value: unknown[] }).value.length, 1, 'only files');
  assert.equal(attachedFiles(fd(Array.from({ length: 6 }, (_, i) => file(`${i}.txt`, 1))), LIMITS).ok, false, 'at most five a message');
  // A PDF or an office file may be larger than a text file: the API decides by its kind. The form sends 64 MB at most.
  assert.equal(attachedFiles(fd([file('report.pdf', LIMITS.attachmentMaxBytes + 1)]), LIMITS).ok, true, 'larger than a text file may be');
  const one = attachedFiles(fd([file('scan.pdf', ATTACH_FORM_MAX_BYTES + 1)]), LIMITS);
  assert.ok(!one.ok && /scan\.pdf is larger than 64 MB/.test(one.message) && /Nothing was attached/.test(one.message));
  const together = attachedFiles(fd([file('a.pdf', ATTACH_FORM_MAX_BYTES / 2), file('b.pdf', ATTACH_FORM_MAX_BYTES / 2 + 1)]), LIMITS);
  assert.ok(!together.ok && /The files are together larger than 64 MB/.test(together.message));
  assert.equal(attachedFiles(fd([file('a.pdf', ATTACH_FORM_MAX_BYTES / 2), file('b.pdf', ATTACH_FORM_MAX_BYTES / 2)]), LIMITS).ok, true, 'exactly 64 MB');
});

test('an attached file that is not text says how much of it POII read; text and a file read whole say nothing', () => {
  assert.equal(attachmentReadingWords(undefined), null);
  assert.equal(attachmentReadingWords(null), null);
  assert.equal(attachmentReadingWords({ state: 'read', reason: null }), null);
  assert.match(attachmentReadingWords({ state: 'not_read', reason: 'damaged' })!, /could not read it, so the model cannot read it either\. Nothing of it was sent\./);
  assert.match(attachmentReadingWords({ state: 'read_in_part', reason: null })!, /^Read in part/);
});

test('a new chat of this mode: its own way of answering, model and approval fields, the scope and the rest', () => {
  const base = { message: 'What did we agree on prices?', lookIn: `folder:${FOLDER}`, chats: 'none', turnLimit: '1.00' };
  const without = parseWorkStart(form({ ...base, [WORK_FIELD_NAMES.how]: 'without_ai' }), LIMITS);
  assert.ok(without.ok);
  assert.deepEqual(without.value.scope, { files: { kind: 'folder', folderId: FOLDER }, chats: { kind: 'none' } });
  assert.equal(without.value.provider, undefined, 'no model without AI');
  assert.equal(without.value.turnLimitUsd, 1);
  const once = parseWorkStart(form({ ...base, [WORK_FIELD_NAMES.how]: 'approve', [WORK_FIELD_NAMES.model]: 'anthropic:mid', instructions: 'Be brief.' }), LIMITS);
  assert.ok(once.ok);
  assert.equal(once.value.provider, 'anthropic');
  assert.equal(once.value.tier, 'mid');
  assert.equal(once.value.instructions, 'Be brief.');
  assert.equal(parseWorkStart(form({ ...base, [WORK_FIELD_NAMES.how]: 'approve' }), LIMITS).ok, false, 'approving names a model');
  assert.equal(parseWorkStart(form({ ...base, [WORK_FIELD_NAMES.how]: 'consent', [WORK_FIELD_NAMES.model]: 'anthropic:mid' }), LIMITS).ok, false, 'an approval in force is named');
  const standing = parseWorkStart(form({ ...base, [WORK_FIELD_NAMES.how]: 'consent', [WORK_FIELD_NAMES.model]: 'anthropic:mid', [WORK_FIELD_NAMES.consentId]: CONSENT }), LIMITS);
  assert.ok(standing.ok);
  assert.equal(standing.value.consentId, CONSENT);
  assert.equal(parseWorkStart(form({ ...base, how: 'without_ai' }), LIMITS).ok, false, 'the first mode\'s field is not this mode\'s');
  assert.equal(parseWorkStart(form({ ...base, message: ' ', [WORK_FIELD_NAMES.how]: 'without_ai' }), LIMITS).ok, false);
});

test('the scope in words, and the scope line at the top of the chat', () => {
  assert.equal(filesScopeWords(work({})), 'Only what I attach or name');
  assert.equal(
    filesScopeWords(work({ scope: { files: { kind: 'folder', folderId: FOLDER }, chats: { kind: 'none' } }, items: [{ kind: 'folder', id: FOLDER, key: 'G1', title: 'Clients', available: true, aiAllowed: null }] })),
    'This folder “Clients”',
  );
  const named = work({
    scope: { files: { kind: 'named', sourceIds: [SOURCE] }, chats: { kind: 'named', chatIds: [OTHER] } },
    items: [
      { kind: 'source', id: SOURCE, key: 'F1', title: 'Pricing talks', available: true, aiAllowed: true },
      { kind: 'chat', id: OTHER, key: 'C1', title: 'Launch plan', available: true, aiAllowed: true },
    ],
  });
  assert.equal(filesScopeWords(named), 'Only what I attach or name: “Pricing talks”');
  assert.equal(chatsScopeWords(named), 'The chats I name: “Launch plan”');
  assert.equal(scopeLine(named), 'Looks in: Only what I attach or name: “Pricing talks” · The chats I name: “Launch plan”');
  assert.equal(chatsScopeWords(work({ scope: { files: { kind: 'workspace' }, chats: { kind: 'mine' } } })), 'All my chats');
  const attachments = [{ turnNo: 1 }, { turnNo: 2 }, { turnNo: 2 }] as unknown as ChatWorkView['attachments'];
  assert.equal(turnAttachments({ attachments }, 2).length, 2);
  assert.deepEqual(turnAttachments(null, 1), []);
});

test('a question that stopped says which limit, in words; Go on puts plain words in the box', () => {
  assert.equal(stoppedWords('work_round_limit').label, 'Did not finish in its steps');
  assert.equal(stoppedWords('work_turn_limit').label, 'Reached its limit in money');
  assert.equal(stoppedWords('something_else').label, 'Stopped at a limit');
  assert.equal(GO_ON_WORDS, 'Go on.');
});

test('a read in words: what it asked for (never the words searched), and how much was sent or why not', () => {
  assert.equal(readTargetWords(read({})), '“Pricing talks, March”');
  assert.equal(readTargetWords(read({ kind: 'list', target: null })), 'the list of what it may read');
  assert.equal(readTargetWords(read({ kind: 'list', target: { kind: 'folder', key: 'G1', title: 'Clients', available: true } })), 'the list of “Clients”');
  assert.equal(readTargetWords(read({ kind: 'search', target: null })), 'a search in what you allowed');
  assert.equal(readTargetWords(read({ kind: 'read_chat', target: { kind: 'chat', key: 'C1', title: 'Launch plan', available: true } })), 'the earlier chat “Launch plan”');
  assert.equal(readTargetWords(read({ kind: 'attachment', roundNo: 0 })), '“Pricing talks, March”, attached by you');
  assert.equal(readTargetWords(read({ target: { kind: 'file', key: 'F2', title: null, available: true } })), 'file F2, not named here', 'a never-send title is not shown');
  assert.equal(readTargetWords(read({ target: null })), 'a file by a key POII never gave');
  assert.equal(readTargetWords(read({ kind: null, target: null })), 'a request POII does not take');
  assert.equal(readOutcomeWords(read({})), 'Sent whole (1,200 characters)');
  assert.equal(readOutcomeWords(read({ outcome: 'part', startChar: 0, endChar: 25000, totalChars: 80000 })), 'Sent in part: characters 0 to 25,000 of 80,000');
  assert.equal(readOutcomeWords(read({ outcome: 'refused', reason: 'never_send' })), 'Not sent: marked never send to AI');
  assert.equal(readOutcomeWords(read({ outcome: 'refused', reason: 'person_refused' })), 'Not sent: you chose not to send it');
  assert.equal(readOutcomeWords(read({ outcome: null })), 'Waiting for your choice');
  assert.equal(readOutcomeWords(read({ kind: 'read_chat', outcome: 'part', fromTurnNo: 1, toTurnNo: 3, chars: 4800 })), 'Sent in part: turns 1 to 3 (4,800 characters)');
  assert.equal(readOutcomeWords(read({ kind: 'read_chat', fromTurnNo: 2, toTurnNo: 2, chars: 900 })), 'Sent whole: turn 2 (900 characters)');
  assert.equal(readsWords(1), '1 read');
  assert.equal(readsWords(5), '5 reads');
});

test('the steps of a question, from its stored rounds: what each read, and the one running now', () => {
  const steps = {
    rounds: [round(1, 'reads'), round(2, 'reads'), round(3, null)],
    reads: [
      read({ roundNo: 0, orderNo: 1, kind: 'attachment', sentInRound: 1 }),
      read({ roundNo: 1, orderNo: 1, kind: 'list', target: null }),
      read({ roundNo: 2, orderNo: 1 }),
      read({ roundNo: 2, orderNo: 2, target: { kind: 'file', key: 'F3', title: 'Notes', available: true } }),
    ],
  };
  const lines = stepLines(steps);
  assert.deepEqual(lines.map(l => l.words), [
    'Step 1: your question, with 1 file you attached',
    'Step 2: reading the list of what it may read',
    'Step 3: reading “Pricing talks, March” and 1 more',
  ]);
  assert.deepEqual(lines.map(l => l.ended), ['Asked to read', 'Asked to read', null]);
  assert.equal(currentStepWords(steps), 'Step 3: reading “Pricing talks, March” and 1 more', 'without a round limit the steps say no more');
  // The turn view carries the round limit its sending runs under: every step says of how many at most.
  assert.deepEqual(stepLines({ ...steps, maxRounds: 5 }).map(l => l.words), [
    'Step 1 of at most 5: your question, with 1 file you attached',
    'Step 2 of at most 5: reading the list of what it may read',
    'Step 3 of at most 5: reading “Pricing talks, March” and 1 more',
  ]);
  assert.equal(currentStepWords({ ...steps, maxRounds: 5 }), 'Step 3 of at most 5: reading “Pricing talks, March” and 1 more');
  assert.equal(currentStepWords({ rounds: [], reads: [] }), null);
  assert.equal(currentStepWords(null), null);
  assert.equal(modelReads(steps).length, 3, 'attachments are not the model\'s reads');
  assert.equal(roundCheckHref(CHAT, 2, 3), `/ask/${CHAT}/turns/2/rounds/3`);
});

test('a question sent again after a failure: its steps count from the first round of the newest sending, as its limit does', () => {
  // The API numbers the rounds of a sending on (rounds 1 and 2 failed earlier): the view holds the newest sending only.
  const again = {
    rounds: [round(3, 'reads'), round(4, null)],
    reads: [read({ roundNo: 0, orderNo: 1, kind: 'attachment', sentInRound: 3 }), read({ roundNo: 3, orderNo: 1, kind: 'list', target: null, sentInRound: 4 })],
    maxRounds: 5,
  };
  assert.deepEqual(stepLines(again).map(l => [l.roundNo, l.words]), [
    [3, 'Step 1 of at most 5: your question, with 1 file you attached'],
    [4, 'Step 2 of at most 5: reading the list of what it may read'],
  ]);
  assert.equal(currentStepWords(again), 'Step 2 of at most 5: reading the list of what it may read');
  assert.deepEqual([stepNo(3, 3), stepNo(4, 3), stepNo(1, 1)], [1, 2, 1]);
});

test('the coverage line of an answer: from your records, from earlier chats, from the model', () => {
  const cite = (label: string) => ({ label }) as never;
  assert.equal(
    workCoverageWords([
      { basis: 'records', citations: [cite('source')] },
      { basis: 'records', citations: [cite('confirmed'), cite('earlier_answer')] },
      { basis: 'model', citations: [] },
    ]),
    'From your records: 2 statements. From the model: 1 statement.',
  );
  assert.equal(
    workCoverageWords([{ basis: 'records', citations: [cite('earlier_answer')] }, { basis: 'model', citations: [] }, { basis: 'model', citations: [] }]),
    'Nothing in this answer comes from your records. From earlier chats: 1 statement. From the model: 2 statements.',
  );
  assert.equal(workCoverageWords([]), 'Nothing in this answer comes from your records.');
});
