import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CaptureChatView, CaptureConnectionView, ConnectorGrantView } from '@poii/contracts';
import {
  captureHref, captureListState, captureProblem, captureView, chatGaps, chatSummary, connectionsOf, connectionSummary, DEFAULT_TOKEN_DAYS, ENV_FILE, envFileText, grantsToAllow,
  HOOK_PATH_PLACEHOLDER, hookSettingsText, optInFileText, parseConnectAssistant, parseConnectHook, stoppedBecause, TOOL_LISTS, waitingWords,
} from '../src/lib/connector-capture';

// Saving chats from connected tools on the Assistants page (ADR-0026 §5): each tool's lists word for word, the connect
// forms, the text to paste into Claude Code, and the words for the API's answers. The API's own rules:
// apps/api/test/capture.api.test.ts. The page in a browser: saving-chats.signin.spec.ts.

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [name, value] of Object.entries(fields)) fd.set(name, value);
  return fd;
};
const GRANT = '6f9c1b2a-3d4e-4f50-8a1b-2c3d4e5f6a7b';
const when = (iso: string) => iso.slice(11, 16);

const connection = (over: Partial<CaptureConnectionView> = {}): CaptureConnectionView => ({
  id: '0b0c0d0e-0f10-4111-8213-141516171819', tool: 'claude_code', way: 'hook', fidelity: 'exact', state: 'waiting', saving: true, aiAllowed: false,
  assistantActorId: '1b0c0d0e-0f10-4111-8213-141516171819', assistantDisplayName: 'Claude Code, through the POII hook', connectorGrantId: null,
  token: { id: '2b0c0d0e-0f10-4111-8213-141516171819', secretPrefix: 'poii_abcdefg', expiresAt: '2027-03-13T10:00:00.000Z', lastUsedAt: null, revokedAt: null, status: 'active' },
  chats: 0, messages: 0, lastMessageAt: null, createdByActorId: '3b0c0d0e-0f10-4111-8213-141516171819', createdAt: '2026-12-13T10:00:00.000Z',
  stoppedAt: null, stoppedByActorId: null, ...over,
});

const chat = (over: Partial<CaptureChatView> = {}): CaptureChatView => ({
  id: '4b0c0d0e-0f10-4111-8213-141516171819', connectionId: '0b0c0d0e-0f10-4111-8213-141516171819', chat: 'C-4F2A90', tool: 'claude_code',
  fidelity: 'exact', state: 'saving', sourceId: '5b0c0d0e-0f10-4111-8213-141516171819', title: 'A chat', aiAllowed: false, neverSendReason: 'connection',
  saves: ['prompts', 'answers'], messages: 12, characters: 900, waiting: 0, promptsWithoutAnswer: 0,
  notSaved: { changed: 0, too_large: 0, deleted: 0, alone: 0, limit: 0 }, firstMessageAt: '2026-12-13T13:00:00.000Z', lastMessageAt: '2026-12-13T14:02:00.000Z',
  lastSettledAt: '2026-12-13T14:00:00.000Z', settlesBy: null, endedAt: null, createdAt: '2026-12-13T13:00:00.000Z', ...over,
});

const grant = (over: Partial<ConnectorGrantView> = {}): ConnectorGrantView => ({
  id: GRANT, clientId: 'client_1', assistantActorId: '6b0c0d0e-0f10-4111-8213-141516171819', assistantDisplayName: 'Team assistant, through the connector',
  scopes: ['read', 'propose'], state: 'active', createdAt: '2026-12-13T09:00:00.000Z', lastUsedAt: null, revokedAt: null, ...over,
} as ConnectorGrantView);

test('ADR-0026 §5, word for word: what each tool saves, what POII leaves out, and what the tool does not give POII', () => {
  assert.equal(TOOL_LISTS.claude_code.saves, 'each prompt you type, as you sent it, with pasted text; Claude’s final answer to each prompt; when each reached the hook; the session and the project folder’s name.');
  assert.equal(TOOL_LISTS.claude_code.leftOut, 'tool calls and their output, including file contents; Claude’s thinking and its notes between tool calls; subagents; summaries made when a session is compacted; any line that looks like a password, key or token (it is replaced by a note saying a line was withheld).');
  assert.equal(TOOL_LISTS.claude_code.notGivenBy, 'Claude Code does not give POII');
  assert.equal(TOOL_LISTS.claude_code.notGiven, 'pictures and files in a prompt; an answer you interrupted; sessions in Claude Code on the web; projects without the opt-in file; anything while POII could not be reached, unless the end-of-session check finds it.');
  assert.equal(TOOL_LISTS.claude.saves, 'what Claude writes into POII’s save tool when you ask it to save this chat: its copy of your messages and its answers, with a title. Ask again later to add newer messages, or ask it to keep saving.');
  assert.equal(TOOL_LISTS.claude.leftOut, 'nothing Claude sends, except text over the size limits, which is marked.');
  assert.equal(TOOL_LISTS.claude.notGivenBy, 'Claude does not give POII');
  assert.equal(TOOL_LISTS.claude.notGiven, 'the chat itself. Every word is Claude’s retelling, and POII cannot check it against what was said. No times per message. No pictures, files or artifacts unless Claude writes them out. Nothing unless you ask, and Claude can forget to keep saving. A very long chat may need several saves.');
  // ChatGPT: "as Claude, plus" its own confirmation, where it works, and deep research.
  assert.equal(TOOL_LISTS.chatgpt.notGivenBy, 'ChatGPT does not give POII');
  assert.equal(TOOL_LISTS.chatgpt.leftOut, 'nothing ChatGPT sends, except text over the size limits, which is marked.');
  assert.match(TOOL_LISTS.chatgpt.notGiven, /^the chat itself\. Every word is ChatGPT’s retelling, and POII cannot check it/);
  assert.equal(TOOL_LISTS.chatgpt.also, 'ChatGPT asks you to confirm each save unless you let it remember for this chat; it works on ChatGPT on the web, on the plans where ChatGPT allows custom connectors that write; deep research cannot save.');
  assert.equal(TOOL_LISTS.claude.also, undefined);
  for (const lists of Object.values(TOOL_LISTS)) assert.doesNotMatch(Object.values(lists).join(' '), /Claude Claude|ChatGPT Claude|\{|\}/);
});

test('connecting Claude Code: the never-send choice is required and never chosen for the person; the token expires within the days offered', () => {
  const now = Date.parse('2026-12-13T10:00:00.000Z');
  const kept = parseConnectHook(form({ aiAllowed: 'false', days: '30' }), now);
  assert.deepEqual(kept, { ok: true, body: { tool: 'claude_code', aiAllowed: false, expiresAt: '2027-01-12T10:00:00.000Z' } });
  const allowed = parseConnectHook(form({ aiAllowed: 'true' }), now);
  assert.ok(allowed.ok);
  assert.equal(allowed.body.aiAllowed, true);
  assert.equal(allowed.body.expiresAt, new Date(now + DEFAULT_TOKEN_DAYS * 86_400_000).toISOString(), 'no choice of days: 90');
  assert.ok(parseConnectHook(form({ aiAllowed: 'true', days: '365' }), now).ok);
  for (const fields of [{}, { aiAllowed: '' }, { aiAllowed: 'yes' }, { aiAllowed: 'on', days: '30' }] as Record<string, string>[]) {
    const refused = parseConnectHook(form(fields), now);
    assert.equal(refused.ok, false, JSON.stringify(fields));
    if (!refused.ok) assert.match(refused.message, /Choose whether chats from this tool may be sent to AI\. Nothing is chosen for you\./);
  }
  for (const days of ['0', '7', '366', '400', 'many']) {
    const refused = parseConnectHook(form({ aiAllowed: 'false', days }), now);
    assert.equal(refused.ok, false, days);
    if (!refused.ok) assert.deepEqual(refused.values, { aiAllowed: 'false', days, grant: '' }, 'what was chosen comes back');
  }
});

test('allowing Claude or ChatGPT to save: a connection of the connector and the never-send choice, both required', () => {
  assert.deepEqual(parseConnectAssistant(form({ tool: 'claude', grant: GRANT, aiAllowed: 'false' })), {
    ok: true, body: { tool: 'claude', aiAllowed: false, connectorGrantId: GRANT },
  });
  assert.deepEqual(parseConnectAssistant(form({ tool: 'chatgpt', grant: GRANT, aiAllowed: 'true' })), {
    ok: true, body: { tool: 'chatgpt', aiAllowed: true, connectorGrantId: GRANT },
  });
  for (const fields of [
    { tool: 'claude_code', grant: GRANT, aiAllowed: 'false' },
    { tool: 'claude', grant: '', aiAllowed: 'false' },
    { tool: 'claude', grant: '../tokens', aiAllowed: 'false' },
    { tool: 'claude', grant: GRANT },
  ] as Record<string, string>[]) assert.equal(parseConnectAssistant(form(fields)).ok, false, JSON.stringify(fields));
});

test('the text to paste into Claude Code: the env file holds the address and the token, the opt-in file is hook version 2, the hook has its three events', () => {
  const sample = `poii_${'x'.repeat(43)}`;
  assert.equal(envFileText('https://poii.example.test', sample), `POII_API_URL=https://poii.example.test\nPOII_TOKEN=${sample}\n`);
  const optIn = JSON.parse(optInFileText());
  assert.deepEqual(optIn, {
    enabled: true, version: 2, events: ['UserPromptSubmit', 'Stop', 'SessionEnd'], capture: ['prompts', 'answers'], envFile: ENV_FILE,
  });
  assert.equal(ENV_FILE, '.poii/capture.env.local');
  assert.ok(!('aiAllowed' in optIn), 'no aiAllowed: the connection’s choice decides, and the file can only tighten it');
  const hooks = JSON.parse(hookSettingsText()).hooks;
  const command = `node "${HOOK_PATH_PLACEHOLDER}"`;
  assert.deepEqual(hooks, {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command, async: true }] }],
    Stop: [{ hooks: [{ type: 'command', command, async: true }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command, timeout: 15 }] }],
  });
  assert.equal(JSON.parse(hookSettingsText('C:/dev/poii/scripts/poii-hook.mjs')).hooks.Stop[0].hooks[0].command, 'node "C:/dev/poii/scripts/poii-hook.mjs"');
  // Only the env file carries the token: the two files that may be committed or shared never do.
  assert.ok(!optInFileText().includes('poii_') && !hookSettingsText().includes('poii_'));
  assert.doesNotMatch(hookSettingsText(), /"http"/, 'never the http hook type (ADR-0026 §3)');
});

test('the secret goes nowhere but the action’s answer: the actions and the page log nothing, redirect nowhere, and keep no URL with it', () => {
  const dir = new URL('../src/app/settings/connector/', import.meta.url);
  const files = readdirSync(dir).filter(f => /^Capture|^capture-/.test(f) && /\.tsx?$/.test(f));
  assert.deepEqual(files.sort(), ['CaptureConnectForm.tsx', 'CaptureSection.tsx', 'capture-actions.ts']);
  const lib = readFileSync(new URL('../src/lib/connector-capture.ts', import.meta.url), 'utf8');
  for (const [file, text] of [...files.map(f => [f, readFileSync(new URL(f, dir), 'utf8')] as const), ['connector-capture.ts', lib] as const]) {
    assert.doesNotMatch(text, /console\.|redirect\(|searchParams|localStorage|sessionStorage|indexedDB|caches\.|idempotencyKey|history\.(push|replace)State/, `${file}`);
  }
  const actions = readFileSync(new URL('capture-actions.ts', dir), 'utf8');
  assert.match(actions, /^'use server';/);
});

test('a tool’s connections: those not stopped first, newest first; a connector connection already saving is not offered again', () => {
  const stopped = connection({ id: 'a', stoppedAt: '2026-12-13T11:00:00.000Z', state: 'stopped', createdAt: '2026-12-13T12:00:00.000Z' });
  const live = connection({ id: 'b', createdAt: '2026-12-13T09:00:00.000Z' });
  const other = connection({ id: 'c', tool: 'claude', way: 'connector', fidelity: 'retold', token: null, connectorGrantId: GRANT });
  assert.deepEqual(connectionsOf([stopped, live, other], 'claude_code').map(c => c.id), ['b', 'a']);
  assert.deepEqual(connectionsOf([stopped, live, other], 'claude').map(c => c.id), ['c']);
  const second = grant({ id: '7f9c1b2a-3d4e-4f50-8a1b-2c3d4e5f6a7b' });
  const revoked = grant({ id: '8f9c1b2a-3d4e-4f50-8a1b-2c3d4e5f6a7b', state: 'revoked' });
  assert.deepEqual(grantsToAllow([grant(), second, revoked], [other]).map(g => g.id), [second.id]);
  assert.deepEqual(grantsToAllow([grant()], [{ ...other, stoppedAt: '2026-12-13T11:00:00.000Z' }]).map(g => g.id), [GRANT], 'stopped: it may save again');
});

test('a connection says why it does not save, and what it saved', () => {
  assert.equal(stoppedBecause(connection(), null), null);
  assert.match(stoppedBecause(connection({ state: 'stopped', stoppedAt: '2026-12-13T11:00:00.000Z' }), null)!, /stopped for good/);
  assert.match(stoppedBecause(connection({ state: 'stopped', saving: false }), null)!, /switched off/);
  const expired = connection({ state: 'stopped', token: { ...connection().token!, status: 'expired' } });
  assert.match(stoppedBecause(expired, null)!, /expired\. To go on saving, connect Claude Code again/);
  const revoked = connection({ state: 'stopped', tool: 'claude', way: 'connector', token: null, connectorGrantId: GRANT });
  assert.match(stoppedBecause(revoked, new Set())!, /connector connection was revoked/);
  assert.equal(connectionSummary(connection(), when), 'No chat saved yet.');
  assert.equal(connectionSummary(connection({ chats: 3, messages: 12, lastMessageAt: '2026-12-13T14:02:00.000Z' }), when), '3 chats, 12 messages, the last at 14:02.');
  assert.equal(connectionSummary(connection({ chats: 1, messages: 1, lastMessageAt: null }), when), '1 chat, 1 message.');
});

test('a saved chat: its count, what waits and by when, and its gaps in words', () => {
  assert.equal(chatSummary(chat(), when), '12 messages saved, the last at 14:02.');
  assert.equal(waitingWords(chat(), when), null);
  assert.equal(waitingWords(chat({ waiting: 3, settlesBy: '2026-12-13T14:40:00.000Z' }), when), '3 newer messages are saved and will show by 14:40.');
  assert.equal(waitingWords(chat({ waiting: 1, settlesBy: null }), when), '1 newer message is saved and will show once saving chats is on again.');
  assert.deepEqual(chatGaps(chat()), []);
  assert.deepEqual(chatGaps(chat({ promptsWithoutAnswer: 1, notSaved: { changed: 1, too_large: 0, deleted: 0, alone: 2, limit: 0 } })), [
    { code: null, count: 1, words: '1 prompt without an answer' },
    { code: 'alone', count: 2 },
    { code: 'changed', count: 1 },
  ]);
  assert.equal(chatGaps(chat({ promptsWithoutAnswer: 2 }))[0]!.words, '2 prompts without an answer');
});

test('the API’s answers in the page’s words: saving off, not allowed, stopped for good, a deleted chat', () => {
  assert.equal(captureListState({ code: 'not_found', message: 'Not found', status: 404 }), 'off');
  assert.equal(captureListState({ code: 'role_not_allowed', message: 'x', status: 403 }), 'not_allowed');
  assert.equal(captureListState({ code: 'api_unreachable', message: 'x' }), 'problem');
  assert.match(captureProblem({ code: 'role_not_allowed', message: 'x', status: 403 }, 'stop').message, /^Only the owner connects tools/);
  assert.match(captureProblem({ code: 'capture_off', message: 'x', status: 409 }, 'saving').message, /connect the tool again/);
  assert.match(captureProblem({ code: 'capture_chat_deleted', message: 'x', status: 409 }, 'settle').message, /deleted in POII, so it is not brought back/);
  assert.match(captureProblem({ code: 'not_found', message: 'x', status: 404 }, 'connect').message, /off on this POII now, so nothing was connected/);
  assert.match(captureProblem({ code: 'invalid_expiry', message: 'x', status: 400 }, 'connect').message, /within 366 days/);
  const other = { code: 'api_timeout', message: 'slow' };
  assert.deepEqual(captureProblem(other, 'connect'), other);
});

test('which page of the lists the address asks for; anything malformed counts as not given', () => {
  assert.deepEqual(captureView({}), { connectionsFrom: 0, chatsOf: null, chatsFrom: 0 });
  assert.deepEqual(captureView({ from: '20', chats: GRANT, chatsFrom: '50' }), { connectionsFrom: 20, chatsOf: GRANT, chatsFrom: 50 });
  assert.deepEqual(captureView({ from: '-1', chats: '../x', chatsFrom: '50' }), { connectionsFrom: 0, chatsOf: null, chatsFrom: 0 });
  assert.deepEqual(captureView({ from: ['20', '40'], chatsFrom: '1e3' }), { connectionsFrom: 0, chatsOf: null, chatsFrom: 0 });
  assert.equal(captureHref({}), '/settings/connector#capture-title');
  assert.equal(captureHref({ connectionsFrom: 20, chatsOf: GRANT, chatsFrom: 50 }), `/settings/connector?from=20&chats=${GRANT}&chatsFrom=50#capture-title`);
});
