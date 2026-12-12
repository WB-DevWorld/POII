import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AiConsentGrantRequest, AiPreviewRequest, AiSpanTask, AiTask, CHAT_MESSAGE_MAX_CHARS, CHAT_PINNED_MAX_CHARS,
  ChatCreatedResponse, ChatProposalSavedResponse, ChatTurnSavedResponse, ChatTurnSentResponse, ChatUpdatedResponse,
  CreateChatRequest, SendChatTurnRequest, UpdateChatRequest,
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
  assert.deepEqual(AiTask.options, ['find_decisions', 'ask', 'organise']);
  assert.deepEqual(AiSpanTask.options, ['find_decisions', 'organise']);
  const preview = { sourceId: id, startChar: 0, endChar: 5 };
  assert.equal(AiPreviewRequest.parse(preview).task, 'find_decisions');
  assert.equal(AiPreviewRequest.safeParse({ ...preview, task: 'ask' }).success, false);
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
