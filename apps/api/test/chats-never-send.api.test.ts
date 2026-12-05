// ADR-0020 Ask POII, build step 4 (never-send for chats, §8), through the real HTTP API on a fresh, migrated database.
// Every flag here is changed through the API (the source page, records' evidence, new sources, deleting); the database is
// written by hand only to make fixtures the API cannot make yet: consents on a chat (step 5 builds them) and turns
// answered by a provider (step 5), made from turns POII answered without AI.
// - The message check: a new message that pastes a paragraph of a never-send source is refused (409 ai_not_allowed,
//   in the ADR's words) and nothing is saved or sent; a message in the history that matches later withholds its answer
//   and leaves the next turn's search words.
// - Answer flags and the kept flag, both ways: a source or a record becoming never-send withholds every answer whose
//   request held it, the chat counts as never send to AI outside it (AI-context reads, the source's own flag, records
//   quoting it, and through them other chats), and allowing again brings them back; nothing gone brings one back.
// - The person's flag: written by the source page, it ends the chat's consents (subject `chat` and `source`) and stops
//   sending with AI; a withheld answer alone does neither. Find without AI goes on either way.
// - What the next request leaves out, the notes, and that a withheld answer stays readable by people.
// Nothing here calls a provider: AI is off.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, ChatDetail, ChatTurnView, ChatView, RecordDetail, SourceDetail, WITHHELD_HEADER } from '@poii/contracts';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import {
  CHAT_NEVER_SEND_NOTE, LEFT_OUT_NOTE, MESSAGE_NEVER_SEND, WITHHELD_ANSWER_NOTE,
} from '../src/ai/disclosure-chat.js';
import { newId } from '../src/common/util.js';
import { aiConsent, auditEvent, chat, chatTurn, source, sourceRevision } from '../src/db/schema/index.js';
import { allowAnswer, answeredChat, recordQuotingChat, withholdAnswer } from './chat-fixtures.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
/** Appears only in the never-send source: never in a chat's text or in a reply. */
const NEVER_WORD = 'Gorsewickbank';
const NEVER_PARA = `The ${NEVER_WORD} supplier contract renews every March at the old rate.`;
const SHORT_LINE = 'Thanks, noted.';

/** Letters only, so that the words a chat searches for stay whole words. */
const letters = (tag: string) => tag.replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);

describe('Ask POII never-send for chats (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  let owner: string;
  let workspaceId: string;
  /** Every reply body of a chat route, for the leak check at the end. */
  const replies: string[] = [];
  const fx = {} as { never: string; allowedPara: string };

  async function call<T = any>(method: 'get' | 'post' | 'patch', path: string, body?: unknown, headers?: Record<string, string>) {
    const reply = method === 'get' ? await c.get<T>(path, headers) : method === 'post' ? await c.post<T>(path, body, headers) : await c.patch<T>(path, body, headers);
    if (path.startsWith('/v1/chats')) replies.push(JSON.stringify(reply.body));
    return reply;
  }
  async function paste(title: string, content: string, aiAllowed = true): Promise<{ id: string }> {
    const reply = await c.post('/v1/sources', { title, kind: 'paste', content, aiAllowed });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return { id: reply.body.id as string };
  }
  async function start(message: string): Promise<string> {
    const reply = await call('post', '/v1/chats', { message, scope: { kind: 'workspace' } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.chatId as string;
  }
  async function addTurn(chatId: string, message: string) {
    const reply = await call('post', `/v1/chats/${chatId}/turns`, { message });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.turnNo as number;
  }
  async function sendWithoutAi(chatId: string, turnNo: number) {
    const reply = await call('post', `/v1/chats/${chatId}/turns/${turnNo}/send`, { withoutAi: true });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
  }
  async function turnOf(chatId: string, turnNo: number): Promise<ChatTurnView> {
    const reply = await call('get', `/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  async function detailOf(chatId: string): Promise<ChatDetail> {
    const reply = await call('get', `/v1/chats/${chatId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatDetail.parse(reply.body);
  }
  const flagOf = async (sourceId: string) => SourceDetail.parse((await c.get(`/v1/sources/${sourceId}`)).body).aiAllowed;
  const recordFlag = async (id: string) => RecordDetail.parse((await c.get(`/v1/records/${id}`)).body).aiAllowed;
  const counts = async () => ({
    sources: Number((await api.db.orm.select({ n: count() }).from(source))[0]!.n),
    chats: Number((await api.db.orm.select({ n: count() }).from(chat))[0]!.n),
    turns: Number((await api.db.orm.select({ n: count() }).from(chatTurn))[0]!.n),
    revisions: Number((await api.db.orm.select({ n: count() }).from(sourceRevision))[0]!.n),
  });
  function refusedMessage(reply: { status: number; body: any }) {
    assert.equal(reply.status, 409, JSON.stringify(reply.body));
    assert.equal(reply.body.error, 'ai_not_allowed');
    assert.equal(reply.body.message, MESSAGE_NEVER_SEND);
    assert.deepEqual(reply.body.details, { check: 'message' });
  }
  /** Fixture: an AI consent in force on the chat (subject `chat`, as step 5 gives) and on its source (subject `source`). */
  async function consentsOn(chatId: string): Promise<string[]> {
    const tasks = [{ task: 'ask', tier: 'mid', model: 'test-model' }];
    const rows = await api.db.orm.insert(aiConsent).values([
      { id: newId(), workspaceId, grantedByActorId: owner, mode: 'once', subjectKind: 'chat', subjectId: chatId, provider: 'anthropic', tasks, priceVersion: '2026-12-03', expiresAt: new Date(Date.now() + 86_400_000) },
      { id: newId(), workspaceId, grantedByActorId: owner, mode: 'once', subjectKind: 'source', subjectId: chatId, provider: 'openai', tasks, priceVersion: '2026-12-03', expiresAt: new Date(Date.now() + 86_400_000) },
    ]).returning({ id: aiConsent.id });
    return rows.map(r => r.id);
  }
  const consentRows = (ids: string[]) => api.db.orm.select().from(aiConsent).where(inArray(aiConsent.id, ids));
  /**
   * Fixture (step 5 builds the answer path): turn `turnNo`, answered by POII without AI, as if a provider had answered
   * it: a preview of task `ask` with its history and what it left out, the turn's items kept under it.
   */
  async function asProviderAnswer(chatId: string, turnNo: number, historyFrom: number, leftOut: unknown[]) {
    const previewId = newId();
    await api.db.orm.execute(sql`
      INSERT INTO ai_preview (id, workspace_id, created_by_actor_id, provider, model, source_id, revision_id, start_char, end_char,
        prompt_sha256, prompt_chars, input_tokens_estimate, max_output_tokens, estimated_cost_micro_usd, expires_at, task, tier,
        chat_turn_id, history_from, left_out)
      SELECT ${previewId}, t.workspace_id, t.asked_by_actor_id, 'anthropic', 'test-model', t.chat_id, t.message_revision_id,
        t.message_start_char, t.message_end_char, ${'0'.repeat(64)}, 1, 1, 1, 0, now() + interval '1 hour', 'ask', 'mid',
        t.id, ${historyFrom}, ${JSON.stringify(leftOut)}::jsonb
      FROM chat_turn t WHERE t.chat_id = ${chatId} AND t.turn_no = ${turnNo} AND t.state = 'answered_without_ai'`);
    await api.db.orm.execute(sql`UPDATE chat_material m SET preview_id = ${previewId}
      FROM chat_turn t WHERE t.chat_id = ${chatId} AND t.turn_no = ${turnNo} AND m.chat_turn_id = t.id AND m.preview_id = t.id`);
    const updated = await api.db.orm.execute(sql`UPDATE chat_turn SET state = 'answered', preview_id = ${previewId}, coverage = 'answered'
      WHERE chat_id = ${chatId} AND turn_no = ${turnNo} AND state = 'answered_without_ai'`);
    assert.equal(updated.rowCount, 1);
  }

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url);
    c = client(api.base);
    const me = (await c.get('/v1/me')).body;
    owner = me.actor.id;
    workspaceId = me.workspace.id;
    const tag = nonce();
    fx.never = (await paste('Supplier notes', `Private ${tag}\n\n${NEVER_PARA}\n\n${SHORT_LINE}\n`, false)).id;
    fx.allowedPara = `The Lindenquay harbour master keeps the spare keys in the blue cabinet ${letters(tag)}.`;
    await paste('Harbour notes', `Harbour ${tag}\n\n${fx.allowedPara}\n`);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('a new message that pastes a paragraph of a never-send source is refused in the ADR\'s words, and nothing is saved or sent', async () => {
    const before = await counts();
    refusedMessage(await call('post', '/v1/chats', { message: `Could you check this?\n\n${NEVER_PARA}\n\nThanks.`, scope: { kind: 'workspace' } }));
    // The whole message, with runs of spaces and Windows line ends: normalised as passages are.
    refusedMessage(await call('post', '/v1/chats', { message: `  ${NEVER_PARA.replace(/ /g, '  ')}  \r\n`, scope: { kind: 'workspace' } }));
    assert.deepEqual(await counts(), before, 'no chat, source, turn or revision was saved');

    // A short line is never compared; a paragraph of an allowed source is no never-send material.
    const short = await start(SHORT_LINE);
    const pasted = await start(`About the keys:\n\n${fx.allowedPara}`);
    // A new message in a chat is checked the same way, before anything is saved.
    const turnsBefore = (await detailOf(short)).turnCount;
    const revisionsBefore = (await counts()).revisions;
    refusedMessage(await call('post', `/v1/chats/${short}/turns`, { message: `And this one:\n\n${NEVER_PARA}` }));
    assert.equal((await detailOf(short)).turnCount, turnsBefore);
    assert.equal((await counts()).revisions, revisionsBefore);
    // Repeating a chat's own message is never refused: a chat's own text is not never-send material.
    assert.equal(await addTurn(pasted, `About the keys:\n\n${fx.allowedPara}`), 2);
  });

  test('a source becoming never-send withholds the answer that found it: the chat counts as never send to AI outside, goes on inside, and comes back', async () => {
    const f = await answeredChat(c, nonce());
    const consents = await consentsOn(f.chatId);
    const allowedChat = await start(`Is the ${letters(nonce())} ferry late again today?`);
    assert.equal((await call('get', `/v1/chats/${allowedChat}`, undefined, AI)).status, 200, 'an allowed chat is read in AI context');

    await withholdAnswer(c, f);
    // People still read the answer, with a note; the chat says what it no longer sends.
    const turn = await turnOf(f.chatId, 1);
    assert.equal(turn.answerAiAllowed, false);
    assert.equal(turn.withheldNote, WITHHELD_ANSWER_NOTE);
    assert.ok(turn.answer?.poiiText?.startsWith('Found without AI.'), 'the withheld answer stays readable');
    const detail = await detailOf(f.chatId);
    assert.equal(detail.neverSendNote, LEFT_OUT_NOTE);
    assert.deepEqual(detail.leftOut, [], 'POII\'s own answers are never in a request\'s history');
    assert.equal(detail.aiAllowed, false);
    assert.equal(detail.aiAllowedRequested, true);

    // Outside the chat: every read in AI context leaves it out (#18), counted, never named.
    const list = await call('get', '/v1/chats?limit=200', undefined, AI);
    assert.equal(list.status, 200);
    const ids = ChatView.array().parse(list.body).map(v => v.id);
    assert.ok(!ids.includes(f.chatId), 'left out of the list in AI context');
    assert.ok(ids.includes(allowedChat));
    assert.ok(Number(list.headers.get(WITHHELD_HEADER)) >= 1);
    for (const path of [`/v1/chats/${f.chatId}`, `/v1/chats/${f.chatId}/turns/1`, `/v1/sources/${f.chatId}`, `/v1/sources/${f.chatId}/reading`]) {
      const reply = await call('get', path, undefined, AI);
      assert.deepEqual([reply.status, reply.body.error], [409, 'ai_not_allowed'], path);
    }
    // What offline copies read: the source page, its reading view and its records, all never send to AI.
    assert.equal(await flagOf(f.chatId), false);
    assert.equal((await c.get(`/v1/sources/${f.chatId}/reading`)).body.source.aiAllowed, false);
    // A withheld answer alone ends no consent.
    assert.ok((await consentRows(consents)).every(r => r.endedAt === null));

    // Inside the chat it goes on: the person's own flag decides, not the kept one.
    const second = await addTurn(f.chatId, `And the autumn ${f.word} timetable, for ${f.chatWord}?`);
    const preview = await call('post', `/v1/chats/${f.chatId}/turns/${second}/preview`, {});
    assert.deepEqual([preview.status, preview.body.error], [503, 'ai_disabled'], 'not refused for never-send: AI is just off');
    await sendWithoutAi(f.chatId, second);
    const answered = await turnOf(f.chatId, second);
    assert.ok(!answered.items.some(i => i.sourceId === f.sourceId), 'the never-send source is not found any more');
    assert.ok(answered.counts.neverSendLeftOut >= 1, 'counted, never named');
    assert.equal(answered.answerAiAllowed, true);
    assert.equal(await flagOf(f.chatId), false, 'turn 1 still holds a withheld answer');

    // Allowed again: the answer and the chat come back; the consents were never touched.
    await allowAnswer(c, f);
    const back = await turnOf(f.chatId, 1);
    assert.equal(back.answerAiAllowed, true);
    assert.equal(back.withheldNote, null);
    assert.equal((await detailOf(f.chatId)).neverSendNote, null);
    assert.equal((await call('get', `/v1/chats/${f.chatId}`, undefined, AI)).status, 200);
    assert.ok((await consentRows(consents)).every(r => r.endedAt === null));
  });

  test('a record that comes to quote a never-send source withholds the answers that used it, and lets them go when it no longer does', async () => {
    const tag = nonce();
    const w = `Moorbell${letters(tag)}`;
    const text = `Mooring ${tag}\n\nBoats under ten metres moor at the ${w} pontoon.\n`;
    const open = await paste(`Mooring ${tag}`, text);
    const made = await c.post('/v1/records', {
      kind: 'decision', title: `Small boats moor at ${w}`, body: 'Under ten metres.', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: open.id, ...span(text, `Boats under ten metres moor at the ${w} pontoon.`), role: 'primary' }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const recordId = made.body.id as string;
    assert.equal((await c.post(`/v1/records/${recordId}/confirm`, {})).status, 200);
    const chatId = await start(`Where do small boats moor, ${w}?`);
    await sendWithoutAi(chatId, 1);
    assert.ok((await turnOf(chatId, 1)).items.some(i => i.recordId === recordId), 'the answer found the record');

    const neverText = (await c.get(`/v1/sources/${fx.never}`)).body.currentRevision.contentText as string;
    const added = await c.post(`/v1/records/${recordId}/evidence`, { sourceId: fx.never, ...span(neverText, NEVER_PARA), role: 'supporting' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.equal(await recordFlag(recordId), false);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, false, 'the record it used is derived from never-send now');
    assert.equal(await flagOf(chatId), false);
    assert.equal(await flagOf(open.id), true, 'its own source is still allowed');

    const evidenceId = RecordDetail.parse(added.body).evidence.find(e => e.sourceId === fx.never)!.id;
    const removed = await c.del(`/v1/records/${recordId}/evidence/${evidenceId}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(await recordFlag(recordId), true);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, true);
    assert.equal(await flagOf(chatId), true);
  });

  test('records quoting a chat follow its kept flag, and through them the chats that used those records', async () => {
    const f = await answeredChat(c, nonce());
    const recordId = await recordQuotingChat(c, f, `Ferry question ${f.chatWord}`);
    const other = await start(`What does the ferry question about ${f.chatWord} say?`);
    await sendWithoutAi(other, 1);
    assert.ok((await turnOf(other, 1)).items.some(i => i.recordId === recordId), 'the other chat found the record quoting the first');

    await withholdAnswer(c, f);
    assert.equal(await recordFlag(recordId), false, 'a record quoting a withheld chat is never send to AI');
    assert.equal((await turnOf(other, 1)).answerAiAllowed, false, 'and so is every answer that used that record');
    assert.equal(await flagOf(other), false);

    await allowAnswer(c, f);
    assert.equal(await recordFlag(recordId), true);
    assert.equal((await turnOf(other, 1)).answerAiAllowed, true);
    assert.equal(await flagOf(other), true);
  });

  test('the person\'s flag: marked never send on the source page, the chat\'s consents end and it sends nothing with AI; Find without AI goes on', async () => {
    const f = await answeredChat(c, nonce());
    const consents = await consentsOn(f.chatId);
    const marked = await c.patch(`/v1/sources/${f.chatId}`, { aiAllowed: false });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.equal(marked.body.aiAllowed, false);

    const detail = await detailOf(f.chatId);
    assert.equal(detail.aiAllowedRequested, false);
    assert.equal(detail.aiAllowed, false);
    assert.equal(detail.neverSendNote, CHAT_NEVER_SEND_NOTE);
    assert.equal(detail.turns[0]!.answerAiAllowed, true, 'no answer is withheld: the chat itself is marked');
    assert.equal(detail.turns[0]!.withheldNote, null);

    // ADR-0019 §8 and ADR-0020 §1: its consents end, subject `chat` and subject `source`, by POII.
    const ended = await consentRows(consents);
    assert.ok(ended.every(r => r.endedAt !== null && r.endReason === 'never_send' && r.endedByActorId === null));
    const events = await api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'ai.consent_ended'), inArray(auditEvent.targetId, consents)));
    assert.deepEqual(events.map(e => (e.details as { subject: { kind: string; id: string } }).subject).sort((a, b) => a.kind.localeCompare(b.kind)), [
      { kind: 'chat', id: f.chatId }, { kind: 'source', id: f.chatId },
    ]);
    const updated = (await api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.updated'), eq(auditEvent.targetId, f.chatId))))[0]!;
    assert.deepEqual((updated.details as { changes: unknown }).changes, { aiAllowed: false });

    // Saving and Find without AI go on; a preview and a send with AI are refused before anything is built.
    const second = await addTurn(f.chatId, f.message);
    for (const reply of [
      await call('post', `/v1/chats/${f.chatId}/turns/${second}/preview`, {}),
      await call('post', `/v1/chats/${f.chatId}/turns/${second}/send`, { previewId: newId() }),
      await call('post', `/v1/chats/${f.chatId}/turns/${second}/send`, { consentId: newId() }),
    ]) {
      assert.deepEqual([reply.status, reply.body.error, reply.body.details?.chat], [409, 'ai_not_allowed', 'never_send']);
    }
    await sendWithoutAi(f.chatId, second);
    // A chat the person marked is never-send material for other chats: pasting its message elsewhere is refused.
    refusedMessage(await call('post', '/v1/chats', { message: f.message, scope: { kind: 'workspace' } }));

    // Allowed again: the chat may send again; the consents stay ended (a new approval is needed).
    assert.equal((await c.patch(`/v1/sources/${f.chatId}`, { aiAllowed: true })).status, 200);
    const again = await detailOf(f.chatId);
    assert.equal(again.aiAllowedRequested, true);
    assert.equal(again.aiAllowed, true);
    assert.equal(again.neverSendNote, null);
    assert.ok((await consentRows(consents)).every(r => r.endedAt !== null));
    const third = await addTurn(f.chatId, 'And on Sundays?');
    const preview = await call('post', `/v1/chats/${f.chatId}/turns/${third}/preview`, {});
    assert.deepEqual([preview.status, preview.body.error], [503, 'ai_disabled']);
  });

  test('a message in the history that matches a never-send source made later withholds its answer and leaves the next search', async () => {
    const tag = letters(nonce());
    const word = `Brindlecove${tag}`;
    const later = `The ${word} dock crane is inspected on the second Tuesday of each month.`;
    const chatId = await start(`Notes from the dock:\n\n${later}`);
    await sendWithoutAi(chatId, 1);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, true);

    const secret = await paste(`Dock inspections ${tag}`, `Inspections ${tag}\n\n${later}\n`, false);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, false, 'its message now pastes never-send material');
    assert.equal(await flagOf(chatId), false);
    assert.equal((await detailOf(chatId)).neverSendNote, LEFT_OUT_NOTE);
    refusedMessage(await call('post', `/v1/chats/${chatId}/turns`, { message: later }));

    // "And then?" has fewer than three words: the previous message is never-send now, so none of its words are added.
    const next = await addTurn(chatId, 'And then?');
    await sendWithoutAi(chatId, next);
    const words = (await turnOf(chatId, next)).searchWords;
    assert.ok(!words.some(w => w.toLowerCase().includes('brindlecove') || w === 'crane'), JSON.stringify(words));

    assert.equal((await c.patch(`/v1/sources/${secret.id}`, { aiAllowed: true })).status, 200);
    assert.equal((await turnOf(chatId, 1)).answerAiAllowed, true, 'allowed again: back');
    assert.equal(await flagOf(chatId), true);
  });

  test('an answer from a provider is withheld with everything its request held; what the next request leaves out; nothing gone brings it back', async () => {
    const tag = letters(nonce());
    const [a, b, c2, d] = ['Mintwhorl', 'Ashgrove', 'Bellreed', 'Copperfen'].map(w => `${w}${tag}`);
    const mint = await paste(`Mint ${tag}`, `Mint ${tag}\n\nThe ${a} mint grows by the north wall.\n`);
    await paste(`Ash ${tag}`, `Ash ${tag}\n\nThe ${b} ash was planted in spring.\n`);
    const chatId = await start(`What about ${a}?`);
    await sendWithoutAi(chatId, 1);
    await sendWithoutAi(chatId, await addTurn(chatId, `What about ${b}, ${c2} and ${d}?`));
    await sendWithoutAi(chatId, await addTurn(chatId, `What about ${c2}, ${d} and ${b}?`));
    const keys1 = (await turnOf(chatId, 1)).items.filter(i => i.sourceId === mint.id).map(i => i.key);
    assert.ok(keys1.length > 0);
    assert.ok(!(await turnOf(chatId, 2)).items.some(i => i.sourceId === mint.id));
    assert.ok(!(await turnOf(chatId, 3)).items.some(i => i.sourceId === mint.id));
    // Turns 1 and 2 sent the whole history; turn 3's request left out turn 1's items and answer, and turn 2's answer.
    await asProviderAnswer(chatId, 1, 1, []);
    await asProviderAnswer(chatId, 2, 1, []);
    await asProviderAnswer(chatId, 3, 1, [
      { turnNo: 1, itemKeys: keys1, answer: true, message: false }, { turnNo: 2, itemKeys: [], answer: true, message: false },
    ]);
    assert.deepEqual((await detailOf(chatId)).leftOut, []);

    assert.equal((await c.patch(`/v1/sources/${mint.id}`, { aiAllowed: false })).status, 200);
    const flags = async () => (await detailOf(chatId)).turns.map(t => [t.turnNo, t.answerAiAllowed]);
    assert.deepEqual(await flags(), [[3, true], [2, false], [1, false]], 'turn 2 carried turn 1 in its history; turn 3 left it out');
    let detail = await detailOf(chatId);
    assert.deepEqual(detail.leftOut, [
      { turnNo: 1, itemKeys: keys1, answer: true, message: false }, { turnNo: 2, itemKeys: [], answer: true, message: false },
    ]);
    assert.equal(detail.neverSendNote, LEFT_OUT_NOTE);
    assert.equal(detail.aiAllowed, false);

    // Deleted: its items can no longer prove they were allowed, so nothing comes back.
    assert.equal((await c.del(`/v1/sources/${mint.id}`, {})).status, 204);
    assert.deepEqual(await flags(), [[3, true], [2, false], [1, false]]);
    detail = await detailOf(chatId);
    assert.deepEqual(detail.leftOut[0], { turnNo: 1, itemKeys: keys1, answer: true, message: false });
    assert.equal(detail.aiAllowed, false);
    assert.ok(detail.turns.find(t => t.turnNo === 1)!.items.filter(i => keys1.includes(i.key)).every(i => !i.available));
  });

  test('deleting a chat ends its consents (subject_deleted), subject chat and subject source', async () => {
    const f = await answeredChat(c, nonce());
    const consents = await consentsOn(f.chatId);
    assert.equal((await c.del(`/v1/sources/${f.chatId}`, {})).status, 204);
    assert.ok((await consentRows(consents)).every(r => r.endedAt !== null && r.endReason === 'subject_deleted'));
  });

  test('never-send: the refused paragraph never reaches a chat\'s text or a reply', async () => {
    const texts = await api.db.orm.select({ t: sourceRevision.contentText }).from(sourceRevision).innerJoin(chat, eq(chat.sourceId, sourceRevision.sourceId));
    assert.ok(texts.length > 0);
    for (const body of [...texts.map(t => t.t), ...replies]) assert.ok(!body.includes(NEVER_WORD), 'the never-send text never appears');
  });
});
