import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AddChatAttachmentRequest, AiConsentGrantRequest, AiConsentGrantTask, AiConsentScopeReason, AiPreviewRequest, AiSpanTask, AiTask,
  CHAT_INSTRUCTIONS_MAX_CHARS, CHAT_MESSAGE_MAX_CHARS, CHAT_PINNED_MAX_CHARS, CHAT_WORK_TURN_LIMIT_MAX_USD, ChatAttachmentSavedResponse,
  ChatCitationLabel, ChatCitationView, ChatCreatedResponse, ChatErrorCode, ChatInstructionsSavedResponse, ChatItemLabel, ChatModelScope,
  ChatProposalSavedResponse, ChatReadView, ChatRoundChoiceRequest, ChatScopeSavedResponse, ChatStatementView, ChatTurnCounts, ChatTurnLimitUsd,
  ChatTurnItemView, ChatTurnReadsView, ChatTurnSavedResponse, ChatTurnSentResponse, ChatTurnState, ChatTurnWorkView,
  ChatUpdatedResponse, ChatView, ChatWorkView, CreateChatRequest, CreateModelChatRequest, CreateRecordsChatRequest, SendChatTurnRequest,
  SetChatInstructionsRequest, UpdateChatRequest,
} from '../src/index.js';

// ADR-0020 §10: Ask POII's contract. Replies of POST and PATCH are stored for Idempotency-Key replay, so they carry ids
// and states only; the strict objects refuse any text added to them.
const id = '019277a0-0000-7000-8000-000000000000';

test('the replies of starting, saving, sending, proposing and changing a chat carry no text', () => {
  const replies = [
    [ChatCreatedResponse, { chatId: id, turnNo: 1, state: 'unsent' }],
    [ChatTurnSavedResponse, { chatId: id, turnNo: 2, state: 'unsent' }],
    [ChatTurnSentResponse, { chatId: id, turnNo: 2, state: 'waiting', jobId: id }],
    [ChatProposalSavedResponse, { chatId: id, turnNo: 2, proposalNo: 1, recordId: id }],
    [ChatUpdatedResponse, { chatId: id, provider: null, tier: null, updatedAt: '2026-12-04T10:00:00.000Z' }],
  ] as const;
  for (const [schema, reply] of replies) {
    assert.equal(schema.safeParse(reply).success, true);
    for (const text of ['message', 'title', 'answer', 'text']) {
      assert.equal(schema.safeParse({ ...reply, [text]: 'words of the chat' }).success, false, `${text} is refused`);
    }
  }
});

test('a message is 1 to CHAT_MESSAGE_MAX_CHARS characters and not blank; a pinned passage is at most CHAT_PINNED_MAX_CHARS', () => {
  const start = { scope: { kind: 'workspace' } };
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'What did we decide?' }).success, true);
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'x'.repeat(CHAT_MESSAGE_MAX_CHARS) }).success, true);
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'x'.repeat(CHAT_MESSAGE_MAX_CHARS + 1) }).success, false);
  assert.equal(CreateChatRequest.safeParse({ ...start, message: '   ' }).success, false);
  assert.equal(CreateChatRequest.safeParse({ scope: { kind: 'source' }, message: 'Why?' }).success, false);
  const pinned = { sourceId: id, revisionId: id, startChar: 10 };
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'Why?', pinned: { ...pinned, endChar: 10 + CHAT_PINNED_MAX_CHARS } }).success, true);
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'Why?', pinned: { ...pinned, endChar: 11 + CHAT_PINNED_MAX_CHARS } }).success, false);
  assert.equal(CreateChatRequest.safeParse({ ...start, message: 'Why?', pinned: { ...pinned, endChar: 10 } }).success, false);
  assert.equal(UpdateChatRequest.safeParse({}).success, false);
});

test('a turn is sent under one of a preview, a consent, or without AI', () => {
  assert.equal(SendChatTurnRequest.safeParse({ previewId: id }).success, true);
  assert.equal(SendChatTurnRequest.safeParse({ consentId: id }).success, true);
  assert.equal(SendChatTurnRequest.safeParse({ withoutAi: true }).success, true);
  assert.equal(SendChatTurnRequest.safeParse({ withoutAi: false }).success, false);
  assert.equal(SendChatTurnRequest.safeParse({ previewId: id, consentId: id }).success, false);
  assert.equal(SendChatTurnRequest.safeParse({}).success, false);
});

test('the task `ask` exists, but span previews and a consent for a source cannot name it (a chat is sent only through Ask POII)', () => {
  assert.deepEqual(AiTask.options, ['find_decisions', 'ask', 'organise', 'work']);
  assert.deepEqual(AiSpanTask.options, ['find_decisions', 'organise']);
  const preview = { sourceId: id, startChar: 0, endChar: 5 };
  assert.equal(AiPreviewRequest.parse(preview).task, 'find_decisions');
  assert.equal(AiPreviewRequest.safeParse({ ...preview, task: 'ask' }).success, false);
  assert.equal(AiPreviewRequest.safeParse({ ...preview, task: 'work' }).success, false);
  const grant = { mode: 'once', subject: { kind: 'source', id }, provider: 'anthropic' };
  assert.equal(AiConsentGrantRequest.safeParse({ ...grant, tasks: [{ task: 'find_decisions', tier: 'small' }] }).success, true);
  assert.equal(AiConsentGrantRequest.safeParse({ ...grant, tasks: [{ task: 'ask', tier: 'small' }] }).success, false);
});

test('ADR-0020 §7: a once consent may name one chat, with the task ask only; a standing one may name ask beside other tasks', () => {
  const chatGrant = { mode: 'once', subject: { kind: 'chat', id }, provider: 'anthropic' };
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, tasks: [{ task: 'ask', tier: 'mid' }] }).success, true);
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, tasks: [{ task: 'find_decisions', tier: 'mid' }] }).success, false);
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, tasks: [{ task: 'ask', tier: 'mid' }, { task: 'find_decisions', tier: 'mid' }] }).success, false);
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, subject: { kind: 'chat' }, tasks: [{ task: 'ask', tier: 'mid' }] }).success, false);
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, mode: 'standing', currentPassword: 'test-only', tasks: [{ task: 'ask', tier: 'mid' }] }).success, false);
  const standing = { mode: 'standing', subject: { kind: 'workspace' }, provider: 'openai', currentPassword: 'test-only' };
  assert.equal(AiConsentGrantRequest.safeParse({ ...standing, tasks: [{ task: 'ask', tier: 'mid' }, { task: 'find_decisions', tier: 'mid' }] }).success, true);
});

// ADR-0024 §12 ("Work with a model", §15 PR 1): the codes and limits of the second mode, and the requests of PR 2.

test('ADR-0024 §3: a consent names `work` for one chat (once) or the workspace (standing), never for a source', () => {
  assert.deepEqual(AiConsentGrantTask.options, ['find_decisions', 'ask', 'organise', 'work']);
  const chatGrant = { mode: 'once', subject: { kind: 'chat', id }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }] };
  assert.equal(AiConsentGrantRequest.safeParse(chatGrant).success, true);
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, subject: { kind: 'source', id } }).success, false, 'a consent for a source cannot name work');
  assert.equal(AiConsentGrantRequest.safeParse({ ...chatGrant, tasks: [{ task: 'work', tier: 'mid' }, { task: 'find_decisions', tier: 'mid' }] }).success, false);
  const standing = { mode: 'standing', subject: { kind: 'workspace' }, provider: 'openai', currentPassword: 'test-only' };
  assert.equal(AiConsentGrantRequest.safeParse({ ...standing, tasks: [{ task: 'work', tier: 'mid' }] }).success, true);
  // Every task at every tier, once each, is still the most a grant names.
  const all = AiConsentGrantTask.options.flatMap(task => ['small', 'mid', 'top'].map(tier => ({ task, tier })));
  assert.equal(AiConsentGrantRequest.safeParse({ ...standing, tasks: all }).success, true);
  assert.equal(AiConsentGrantRequest.safeParse({ ...standing, tasks: [...all, { task: 'work', tier: 'mid' }] }).success, false);
  assert.ok(AiConsentScopeReason.options.includes('scope'));
});

test('ADR-0024: two turn states, the new error codes, and citation labels that rank an earlier chat below every other', () => {
  assert.deepEqual(ChatTurnState.options.slice(-2), ['to_check', 'stopped']);
  for (const code of [
    'chat_mode_fixed', 'chat_scope_too_large', 'attachment_not_text', 'attachment_never_send', 'attachment_too_large',
    'attachment_limit', 'instructions_never_send', 'turn_limit_too_low', 'attachment_reading',
  ]) assert.ok(ChatErrorCode.options.includes(code as never), code);
  assert.deepEqual(ChatCitationLabel.options.slice(0, ChatItemLabel.options.length), ChatItemLabel.options);
  assert.deepEqual(ChatCitationLabel.options.slice(ChatItemLabel.options.length), ['earlier_answer', 'earlier_message']);
});

test('ADR-0024 §3: a scope names files one way and earlier chats another; named ids are named once each', () => {
  assert.deepEqual(ChatModelScope.parse({ files: { kind: 'named' } }), { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'none' } });
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'named', sourceIds: [id] }, chats: { kind: 'mine' } }).success, true);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'named', sourceIds: [id, id] } }).success, false);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'folder', folderId: id } }).success, true);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'folder' } }).success, false);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'project', projectId: id } }).success, true);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'workspace' }, chats: { kind: 'named', chatIds: [id] } }).success, true);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'workspace' }, chats: { kind: 'named', chatIds: [] } }).success, false);
  // The first mode's scope is not this one: no source scope, and no extra keys.
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'source', sourceId: id } }).success, false);
  assert.equal(ChatModelScope.safeParse({ files: { kind: 'workspace' }, title: 'x' }).success, false);
});

test('ADR-0024 §4 and §10: a turn limit in whole cents up to the highest daily cap; instructions up to CHAT_INSTRUCTIONS_MAX_CHARS', () => {
  assert.equal(ChatTurnLimitUsd.safeParse(1).success, true);
  assert.equal(ChatTurnLimitUsd.safeParse(0).success, false);
  assert.equal(ChatTurnLimitUsd.safeParse(1.005).success, false);
  assert.equal(ChatTurnLimitUsd.safeParse(CHAT_WORK_TURN_LIMIT_MAX_USD).success, true);
  assert.equal(ChatTurnLimitUsd.safeParse(CHAT_WORK_TURN_LIMIT_MAX_USD + 1).success, false);
  assert.equal(SetChatInstructionsRequest.safeParse({ text: '' }).success, true, 'empty clears them');
  assert.equal(SetChatInstructionsRequest.safeParse({ text: 'x'.repeat(CHAT_INSTRUCTIONS_MAX_CHARS) }).success, true);
  assert.equal(SetChatInstructionsRequest.safeParse({ text: 'x'.repeat(CHAT_INSTRUCTIONS_MAX_CHARS + 1) }).success, false);
  assert.equal(AddChatAttachmentRequest.safeParse({ turnNo: 1, uploadId: id }).success, true);
  assert.equal(AddChatAttachmentRequest.safeParse({ turnNo: 1, uploadId: id, content: 'text' }).success, false);
});

test('ADR-0024: the replies of setting a scope, instructions and an attachment carry no text', () => {
  const sha = 'a'.repeat(64);
  const replies = [
    [ChatScopeSavedResponse, { chatId: id, versionNo: 2, scopeSha256: sha, changed: true, widened: false }],
    [ChatInstructionsSavedResponse, { chatId: id, versionNo: 1, textSha256: sha, set: true, changed: true }],
    [ChatInstructionsSavedResponse, { chatId: id, versionNo: null, textSha256: null, set: false, changed: false }],
    [ChatAttachmentSavedResponse, { chatId: id, turnNo: 1, sourceId: id, revisionId: id, key: 'F1', sameContent: false }],
  ] as const;
  for (const [schema, reply] of replies) {
    assert.equal(schema.safeParse(reply).success, true);
    for (const text of ['message', 'title', 'text', 'fileName']) {
      assert.equal(schema.safeParse({ ...reply, [text]: 'words of the chat' }).success, false, `${text} is refused`);
    }
  }
  assert.equal(ChatAttachmentSavedResponse.safeParse({ ...replies[3][1], key: 'R1' }).success, false, 'a file key starts with F');
});

test('ADR-0024: a chat starts in one of two modes; "From my records" reads as before, with or without naming its mode', () => {
  const records = { message: 'What did we decide?', scope: { kind: 'workspace' } };
  assert.equal(CreateRecordsChatRequest.safeParse(records).success, true);
  assert.equal(CreateRecordsChatRequest.safeParse({ ...records, mode: 'records' }).success, true);
  assert.equal(CreateRecordsChatRequest.safeParse({ ...records, mode: 'model' }).success, false);
  assert.equal(CreateChatRequest.safeParse({ ...records, mode: 'other' }).success, false);
  const model = { mode: 'model', message: 'Summarise the attached notes', scope: { files: { kind: 'named' } } };
  const parsed = CreateModelChatRequest.parse(model);
  assert.deepEqual(parsed.scope, { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'none' } }, 'nothing named, no earlier chats: the defaults');
  assert.equal(CreateChatRequest.safeParse(model).success, true);
  assert.equal(CreateChatRequest.safeParse({ ...model, turnLimitUsd: 2.5, instructions: 'Answer in English.', tier: 'top' }).success, true);
  assert.equal(CreateChatRequest.safeParse({ ...model, scope: { kind: 'workspace' } }).success, false, 'the first mode\'s scope is not this mode\'s');
  assert.equal(CreateChatRequest.safeParse({ ...model, pinned: { sourceId: id, revisionId: id, startChar: 0, endChar: 5 } }).success, false,
    'a chat of this mode names the file in its scope instead');
  assert.equal(CreateChatRequest.safeParse({ ...model, turnLimitUsd: 0.001 }).success, false);
  assert.equal(CreateChatRequest.safeParse({ ...model, instructions: 'x'.repeat(CHAT_INSTRUCTIONS_MAX_CHARS + 1) }).success, false);
  assert.equal(CreateChatRequest.safeParse({ ...records, turnLimitUsd: 1 }).success, false, 'the first mode has no turn limit');
});

test('ADR-0024: PATCH may name the mode (never another) and a turn limit; its reply names the limit only in the second mode', () => {
  assert.equal(UpdateChatRequest.safeParse({ mode: 'records' }).success, true);
  assert.equal(UpdateChatRequest.safeParse({ turnLimitUsd: 3 }).success, true);
  assert.equal(UpdateChatRequest.safeParse({ turnLimitUsd: 0 }).success, false);
  const reply = { chatId: id, provider: 'anthropic', tier: 'mid', updatedAt: '2026-12-04T10:00:00.000Z' };
  assert.equal(ChatUpdatedResponse.safeParse(reply).success, true);
  assert.equal(ChatUpdatedResponse.safeParse({ ...reply, turnLimitUsd: 1 }).success, true);
});

test('ADR-0024: a chat\'s view says its mode and turn limit; the work view holds the scope, own instructions and attachments', () => {
  const view = {
    id, title: 'A chat', scope: { kind: 'workspace', sourceId: null }, createdByActorId: id, createdByDisplayName: null, provider: null,
    tier: null, aiAllowed: true, aiAllowedRequested: true, archivedAt: null, turnCount: 1, createdAt: '2026-12-04T10:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
  };
  assert.equal(ChatView.safeParse(view).success, false, 'the mode is always said');
  assert.equal(ChatView.safeParse({ ...view, mode: 'records', turnLimitUsd: null }).success, true);
  assert.equal(ChatView.safeParse({ ...view, mode: 'model', turnLimitUsd: 1 }).success, true);
  const sha = 'b'.repeat(64);
  const work = {
    scope: {
      versionNo: 2, scopeSha256: sha, scope: { files: { kind: 'folder', folderId: id }, chats: { kind: 'none' } },
      items: [{ kind: 'folder', id, key: 'G1', title: 'Clients', available: true, aiAllowed: null }], setByActorId: id, setAt: '2026-12-04T10:00:00.000Z',
    },
    instructions: { versionNo: 1, text: 'Answer briefly.', textSha256: sha, setAt: '2026-12-04T10:00:00.000Z' },
    attachments: [{
      turnNo: 1, sourceId: id, revisionId: id, key: 'F1', title: null, available: false, aiAllowed: null, attachedByActorId: id,
      attachedAt: '2026-12-04T10:00:00.000Z',
    }],
  };
  assert.equal(ChatWorkView.safeParse(work).success, true);
  assert.equal(ChatWorkView.safeParse({ ...work, instructions: { ...work.instructions, text: '' } }).success, false, 'cleared instructions are null');
});

test('ADR-0024 §9: a statement from your records has a label and citations; one of the model\'s own has neither; counts name both', () => {
  const citation = {
    citationNo: 1, itemKey: 'R1', label: 'earlier_answer', recordId: null, recordVersionNo: null, sourceId: id, revisionId: id, revisionNo: 2,
    startChar: 10, endChar: 40, title: 'An earlier chat', quote: 'It leaves at 07:15.', available: true,
  };
  const records = { statementNo: 40, text: 'An earlier answer said 07:15.', basis: 'records', label: 'earlier_answer', citations: [citation] };
  const model = { statementNo: 2, text: 'A later ferry would help.', basis: 'model', label: null, citations: [] };
  assert.equal(ChatStatementView.safeParse(records).success, true, 'a citation may point to an earlier chat; up to 40 statements');
  assert.equal(ChatStatementView.safeParse(model).success, true);
  assert.equal(ChatStatementView.safeParse({ ...records, statementNo: 41 }).success, false);
  assert.equal(ChatStatementView.safeParse({ ...records, citations: [] }).success, false, 'from your records with no citation');
  assert.equal(ChatStatementView.safeParse({ ...records, label: null }).success, false, 'from your records with no label');
  assert.equal(ChatStatementView.safeParse({ ...model, label: 'source' }).success, false, 'the model\'s own with a label');
  assert.equal(ChatStatementView.safeParse({ ...model, citations: [citation] }).success, false, 'the model\'s own with a citation');
  assert.equal(ChatStatementView.safeParse({ ...records, basis: undefined }).success, false, 'the basis is always named');
  const counts = {
    statementsKept: 3, statementsModel: 1, statementsRemoved: 0, citationsKept: 2, citationsRemoved: 0,
    found: { confirmed: 0, replaced: 0, candidate: 0, source: 0 }, sent: { confirmed: 0, replaced: 0, candidate: 0, source: 0 }, neverSendLeftOut: 0,
  };
  assert.equal(ChatTurnCounts.safeParse(counts).success, true);
  const { statementsModel: _left, ...without } = counts;
  assert.equal(ChatTurnCounts.safeParse(without).success, false, 'the count of the model\'s own statements is always given');
});

test('ADR-0024 §3 (§15 PR 6): the person\'s choice on a round names the request it saw and nothing else', () => {
  const sha = 'a'.repeat(64);
  assert.equal(ChatRoundChoiceRequest.safeParse({ choice: 'send', requestSha256: sha }).success, true);
  assert.equal(ChatRoundChoiceRequest.safeParse({ choice: 'without', requestSha256: sha }).success, true);
  assert.equal(ChatRoundChoiceRequest.safeParse({ choice: 'send' }).success, false, 'the request seen is named');
  assert.equal(ChatRoundChoiceRequest.safeParse({ choice: 'all', requestSha256: sha }).success, false);
  assert.equal(ChatRoundChoiceRequest.safeParse({ choice: 'send', requestSha256: sha, reads: ['R1'] }).success, false, 'strict');
  assert.equal(ChatErrorCode.safeParse('chat_round_not_waiting').success, true);
});

test('ADR-0024 §11 (§15 PR 6): a read in the list has its round, outcome, sizes and hash prefix; a waiting read has no outcome', () => {
  const read = {
    roundNo: 1, orderNo: 1, kind: 'read_file', target: { kind: 'file', key: 'F2', title: null, available: true }, outcome: null, reason: null,
    readKey: null, startChar: null, endChar: null, totalChars: null, fromTurnNo: null, toTurnNo: null, chars: null, textSha256Prefix: null,
    sentInRound: null,
  };
  assert.equal(ChatReadView.safeParse(read).success, true);
  assert.equal(ChatReadView.safeParse({ ...read, outcome: 'whole', readKey: 'R1', chars: 120, textSha256Prefix: '0123456789ab', sentInRound: 2 }).success, true);
  assert.equal(ChatReadView.safeParse({ ...read, textSha256Prefix: '0'.repeat(64) }).success, false, 'a prefix of 12 characters');
  assert.equal(ChatReadView.safeParse({ ...read, target: { ...read.target, key: 'R1' } }).success, false, 'a target is a key POII issued');
  assert.equal(ChatTurnReadsView.safeParse({ chatId: id, turnNo: 1, previewId: null, rounds: [], reads: [read], maxRounds: 5 }).success, true);
  // The round limit the sending runs under ("Step 2 of at most 5"): always in a turn's view; null in the reads route before a sending.
  assert.equal(ChatTurnReadsView.safeParse({ chatId: id, turnNo: 1, previewId: null, rounds: [], reads: [], maxRounds: null }).success, true);
  assert.equal(ChatTurnWorkView.safeParse({ rounds: [], reads: [read], maxRounds: 5 }).success, true);
  assert.equal(ChatTurnWorkView.safeParse({ rounds: [], reads: [read] }).success, false, 'a turn view carries its round limit');
  assert.equal(ChatTurnWorkView.safeParse({ rounds: [], reads: [read], maxRounds: 0 }).success, false);
  // ADR-0024 §7: an earlier chat read names the turns it sent; its title is null while it is never send to AI.
  const chatRead = { ...read, kind: 'read_chat', target: { kind: 'chat', key: 'C1', title: null, available: true }, outcome: 'part', readKey: 'R2', fromTurnNo: 2, toTurnNo: 4, chars: 900 };
  assert.equal(ChatReadView.safeParse(chatRead).success, true);
  assert.equal(ChatReadView.safeParse({ ...chatRead, fromTurnNo: 0 }).success, false, 'turns count from 1');
  const { fromTurnNo: _from, ...noTurns } = chatRead;
  assert.equal(ChatReadView.safeParse(noTurns).success, false, 'the turns are always named, null when not a chat read');
});

test('ADR-0025 §3: a cited passage and a turn\'s passage item of a file name their place; one of a text source names none', () => {
  const citation = {
    citationNo: 1, itemKey: 'M2', label: 'source', recordId: null, recordVersionNo: null, sourceId: id, revisionId: id, revisionNo: 1,
    startChar: 10, endChar: 40, title: 'Harbour report', quote: 'The quillon order is signed.', available: true,
  };
  const item = {
    key: 'M2', kind: 'passage', label: 'source', recordId: null, recordVersionNo: null, sourceId: id, revisionId: id, startChar: 10, endChar: 40,
    revisionNo: 1, title: 'Harbour report', available: true,
  };
  for (const [schema, view] of [[ChatCitationView, citation], [ChatTurnItemView, item]] as const) {
    assert.equal(schema.safeParse(view).success, true, 'a text source: no place');
    for (const place of [
      { kind: 'page', from: 3, to: 3 },
      { kind: 'sheet', sheet: 'Prices', range: 'B3:C3' },
      { kind: 'slide', from: 2, to: 2, notes: true },
      { kind: 'paragraph', from: 4, to: 5, heading: null },
    ]) {
      assert.deepEqual(schema.parse({ ...view, place }).place, place);
    }
    assert.equal(schema.safeParse({ ...view, place: { kind: 'page', from: 4, to: 3 } }).success, false, 'a place is the contract\'s Place');
    assert.equal(schema.safeParse({ ...view, place: 'page 3' }).success, false, 'never words');
  }
});
