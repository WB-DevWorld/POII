// ADR-0024 Ask POII "Work with a model", §15 PR 6 (the binding and "What was sent"), through the real HTTP API on a
// fresh, migrated database, with every provider response MOCKED by the mock model (test/mock-model.ts; no provider is
// called and no key is real). The tests of ADR-0024 §14 this PR can show:
// - test 4, the binding: the mock receives exactly the bytes of the request whose sha256 POII stored for each round; the
//   first is the preview's; each round's request starts with the one before it byte for byte; the definitions and the
//   instructions are identical in every round; under "Ask every time" no round is sent before the person's choice, and
//   "Answer without them" sends the fixed line;
// - test 5, "What was sent": every read in the list in order with its size and hash; every round rebuilds; once a file
//   read is deleted the list stays and no text is shown (`not_held`); after a rename the list text is still the one sent;
// - test 1: a never-send file's text and title are in no "What was sent" view and in no round check.
// Tokens cannot check a round (§14 test 7): chats.api.test.ts, where tokens are honoured.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  AiSentView, ChatCreatedResponse, ChatRoundCheckView, ChatTurnReadsView, ChatTurnSentResponse, ChatTurnView, ChatWorkPreviewResponse,
  MeResponse,
} from '@poii/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { ASK_MAY_WRITE_CACHE, GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { workAnswerSchema } from '../src/ai/work-answer-check.js';
import { PERSON_REFUSED, WORK_INSTRUCTIONS_VERSION, workInstructions } from '../src/ai/work-prompt.js';
import { rebuildWorkTurn } from '../src/ai/work-rounds.js';
import { workTools } from '../src/ai/work-tools.js';
import { workRequestSha256, workTaskInput } from '../src/ai/work-turn.js';
import { sha256Hex } from '../src/common/util.js';
import { aiPreview, aiUsage, auditEvent, chatKey, chatRead, chatRound, chatTurn } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startAiApi } from './ai.helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';
import { mockModel, type MockModel, type MockSeen, type MockStep } from './mock-model.js';

/** Letters only, so that the words a search looks for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);
const answerJson = (value: unknown) => JSON.stringify(value);
const NOTHING = answerJson({ coverage: 'not_covered', statements: [], proposals: [] });
const list = (folder = '', page = 1) => ({ name: 'poii_list', args: { folder, page } });
const readFile = (file: string, start = 0) => ({ name: 'poii_read_file', args: { file, start } });
const readChat = (chat: string, fromTurn = 1) => ({ name: 'poii_read_chat', args: { chat, from_turn: fromTurn } });
/** The key a list result gives a title: its row starts with the key. */
const keyIn = (results: MockSeen['results'], title: string): string => {
  for (const r of results) {
    const row = r.text.split('\n').find(line => line.includes(` · ${title} · `));
    if (row) return row.split(' · ')[0]!;
  }
  throw new Error(`no list row for ${title}`);
};
/** The R key of a file read result (`<<<POII-READ R1 …>>>`). */
const readKeyIn = (text: string): string => /<<<POII-READ (R\d+) /.exec(text)?.[1] ?? 'none';

describe('Ask POII "Work with a model", the binding and "What was sent" (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  let me: MeResponse;
  let mock: MockModel;
  const t = letters(nonce());
  const word = `Saltmarsh${t}`;
  const sentence = `The ${word} ferry leaves at 07:15 on weekdays.`;
  const neverParagraph = `The ${word} supplier discount is eleven percent and must never reach a provider.`;

  async function paste(title: string, content: string): Promise<string> {
    const reply = await c.post('/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.id;
  }
  async function startModel(sourceIds: string[]): Promise<string> {
    const reply = await c.post('/v1/chats', {
      mode: 'model', message: `When does the ${word} ferry leave?`, scope: { files: { kind: 'named', sourceIds } },
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatCreatedResponse.parse(reply.body).chatId;
  }
  /** A chat of this mode with its own first message; `chats` is the scope's earlier chats (none by default). */
  async function startWith(message: string, sourceIds: string[], chats: Record<string, unknown> = { kind: 'none' }): Promise<string> {
    const reply = await c.post('/v1/chats', { mode: 'model', message, scope: { files: { kind: 'named', sourceIds }, chats } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatCreatedResponse.parse(reply.body).chatId;
  }
  async function preview(chatId: string, turnNo: number): Promise<ChatWorkPreviewResponse> {
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/preview`, {});
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatWorkPreviewResponse.parse(reply.body);
  }
  async function consentFor(chatId: string): Promise<string> {
    const granted = await c.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'chat', id: chatId }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }] });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    return granted.body.id;
  }
  async function send(chatId: string, turnNo: number, body: Record<string, unknown>) {
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/send`, body);
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    return ChatTurnSentResponse.parse(reply.body);
  }
  async function turnOf(chatId: string, turnNo: number): Promise<ChatTurnView> {
    const reply = await c.get(`/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  async function check(chatId: string, turnNo: number, roundNo: number): Promise<ChatRoundCheckView> {
    const reply = await c.get(`/v1/chats/${chatId}/turns/${turnNo}/rounds/${roundNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatRoundCheckView.parse(reply.body);
  }
  async function choose(chatId: string, turnNo: number, roundNo: number, choice: 'send' | 'without', requestSha256: string) {
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/rounds/${roundNo}`, { choice, requestSha256 });
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    return ChatTurnSentResponse.parse(reply.body);
  }
  async function sentOf(previewId: string): Promise<AiSentView> {
    const reply = await c.get(`/v1/ai/sent/${previewId}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return AiSentView.parse(reply.body);
  }
  /** Sends a turn under a once consent and runs its job. */
  async function run(chatId: string, turnNo: number, consentId: string, ...steps: MockStep[]): Promise<ChatTurnView> {
    mock.play(...steps);
    await send(chatId, turnNo, { consentId });
    await drain();
    return turnOf(chatId, turnNo);
  }
  const drain = () => api.app.get(JobRunner).drain();
  const turnRow = async (chatId: string, turnNo: number) => (await api.db.orm.select().from(chatTurn)
    .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.turnNo, turnNo))))[0]!;
  const readsOf = async (turnId: string) => api.db.orm.select().from(chatRead).where(eq(chatRead.chatTurnId, turnId))
    .orderBy(asc(chatRead.roundNo), asc(chatRead.orderNo));
  const roundsOf = async (turnId: string) => api.db.orm.select().from(chatRound).where(eq(chatRound.chatTurnId, turnId)).orderBy(asc(chatRound.roundNo));
  const usageOf = (previewId: string) => api.db.orm.select().from(aiUsage).where(eq(aiUsage.previewId, previewId)).orderBy(asc(aiUsage.createdAt));
  const previewRow = async (previewId: string) => (await api.db.orm.select().from(aiPreview).where(eq(aiPreview.id, previewId)))[0]!;
  const auditsOf = async (chatId: string) => api.db.orm.select().from(auditEvent).where(eq(auditEvent.targetId, chatId));

  /**
   * ADR-0024 §14 test 4: every round's request, rebuilt from POII's rows, is exactly what the mock received, byte for byte,
   * and hashes as stored before it was sent; each starts with the one before it; the definitions never change.
   */
  async function assertBound(previewId: string, firstRequest: number): Promise<void> {
    const stored = await previewRow(previewId);
    const rebuilt = await rebuildWorkTurn(api.db.orm, me.workspace.id, stored);
    const { limits, instructionsVersion } = workTaskInput(stored.taskInput)!;
    const adapter = new AnthropicAiExecution({ apiKey: FAKE_KEY, model: stored.model, fetch: async () => new Response('{}') });
    const rows = await roundsOf(stored.chatTurnId!);
    assert.equal(rebuilt.rounds.length, rows.length);
    assert.equal(rows[0]!.requestSha256, stored.promptSha256, 'the first round sends the previewed request');
    for (const [i, round] of rebuilt.rounds.entries()) {
      const sent = mock.requests[firstRequest + i]!;
      assert.equal(JSON.stringify(adapter.workBody(round.request, limits.maxOutputTokens, workAnswerSchema(instructionsVersion), ASK_MAY_WRITE_CACHE)), sent.raw,
        `round ${round.row.roundNo}: the bytes sent are the request rebuilt`);
      assert.equal(workRequestSha256(round.request), rows[i]!.requestSha256, `round ${round.row.roundNo}: its hash was stored before it was sent`);
      assert.deepEqual(sent.body.tools, mock.requests[firstRequest]!.body.tools, 'the definitions are identical in every round');
      assert.equal(sent.body.system, mock.requests[firstRequest]!.body.system, 'the instructions are identical in every round');
      if (i > 0) {
        const before = mock.requests[firstRequest + i - 1]!.body.messages;
        assert.deepEqual(sent.body.messages.slice(0, before.length), before, `round ${round.row.roundNo} starts with the request before it`);
        assert.deepEqual(round.request.messages.slice(0, rebuilt.rounds[i - 1]!.request.messages.length), rebuilt.rounds[i - 1]!.request.messages);
      }
    }
  }

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      const fetch: MockModel['fetch'] = (url, init) => mock.fetch(url, init);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic', POII_AI_WORK_MAX_READ_CHARS: '1000' });
    c = client(api.base);
    me = MeResponse.parse((await c.get('/v1/me')).body);
  });

  beforeEach(() => {
    mock = mockModel('anthropic');
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('"Ask every time": each round waits for the person; the check sends nothing; "Send these" goes on with exactly the request shown', async () => {
    const title = `Harbour timetable ${t}`;
    const timetable = await paste(title, `Harbour notes ${t}\n\n${sentence}\n`);
    const chatId = await startModel([timetable]);
    // Before it is sent with AI the turn has no rounds, no reads and no round limit yet.
    const unsent = ChatTurnReadsView.parse((await c.get(`/v1/chats/${chatId}/turns/1/reads`)).body);
    assert.deepEqual([unsent.previewId, unsent.rounds, unsent.reads, unsent.maxRounds], [null, [], [], null]);
    assert.equal((await turnOf(chatId, 1)).work, null);
    const p = await preview(chatId, 1);
    let fileKey = '';
    let readKey = '';
    mock.play(
      { reads: [list()] },
      seen => {
        fileKey = keyIn(seen.results, title);
        return { reads: [readFile(fileKey)] };
      },
      seen => {
        readKey = readKeyIn(seen.results[0]!.text);
        return { answer: answerJson({ coverage: 'answered', proposals: [], statements: [{ text: 'At 07:15 on weekdays.', citations: [{ item: readKey, quote: sentence }] }] }) };
      },
    );
    await send(chatId, 1, { previewId: p.previewId });
    await drain();
    assert.equal(mock.requests.length, 1);
    assert.equal((await turnOf(chatId, 1)).state, 'to_check');
    const turnId = (await turnRow(chatId, 1)).id;

    // The check: what the model asks, as "Send these" would serve it, and the next request of each choice. Nothing kept.
    const first = await check(chatId, 1, 1);
    assert.equal(mock.requests.length, 1, 'the check sends nothing');
    assert.deepEqual([first.roundNo, first.previewId, first.requestSha256, first.roundsLeft], [1, p.previewId, p.promptSha256, 4]);
    assert.deepEqual(first.asked.map(r => [r.kind, r.outcome, r.target, r.sentInRound]), [['list', 'whole', null, null]]);
    assert.ok(first.asked[0]!.chars! > 0 && /^[0-9a-f]{12}$/.test(first.asked[0]!.textSha256Prefix!));
    assert.ok(first.send.results[0]!.text.includes(` · ${title} · `), 'the list as it would be sent');
    assert.deepEqual(first.without.results.map(r => r.text), [PERSON_REFUSED]);
    assert.notEqual(first.send.requestSha256, first.without.requestSha256);
    assert.ok(first.spentUsd > 0 && first.spentUsd < first.turnLimitUsd);
    assert.deepEqual((await readsOf(turnId)).map(r => [r.kind, r.outcome, r.listText]), [['list', null, null]], 'nothing was read for the model');
    assert.equal((await api.db.orm.select().from(chatKey).where(eq(chatKey.chatId, chatId))).length, 1, 'no key issued by the check');
    assert.ok(!(await auditsOf(chatId)).some(a => a.action === 'ai.read_served'), 'nothing served is on record');
    assert.deepEqual((await check(chatId, 1, 1)).send.requestSha256, first.send.requestSha256, 'the same check twice shows the same request');

    // A choice naming another request does nothing: the person checks again.
    const stale = await c.post(`/v1/chats/${chatId}/turns/1/rounds/1`, { choice: 'send', requestSha256: first.without.requestSha256 });
    assert.deepEqual([stale.status, stale.body.error], [409, 'preview_stale']);
    assert.equal((await turnOf(chatId, 1)).state, 'to_check');
    assert.deepEqual((await readsOf(turnId)).map(r => r.outcome), [null]);
    const notWaiting = await c.post(`/v1/chats/${chatId}/turns/1/rounds/2`, { choice: 'send', requestSha256: first.send.requestSha256 });
    assert.deepEqual([notWaiting.status, notWaiting.body.error], [409, 'chat_round_not_waiting']);

    // "Send these": the list is served and the next round sent; its reply asks to read the file: the person checks again.
    const sent = await choose(chatId, 1, 1, 'send', first.send.requestSha256);
    assert.equal(sent.state, 'waiting');
    assert.equal((await c.get(`/v1/chats/${chatId}/turns/1/rounds/1`)).body.error, 'chat_round_not_waiting');
    await drain();
    assert.equal(mock.requests.length, 2);
    assert.equal((await turnOf(chatId, 1)).state, 'to_check');
    const second = await check(chatId, 1, 2);
    assert.equal(second.requestSha256, first.send.requestSha256, 'round 2 sent the request the person chose');
    assert.deepEqual(second.asked.map(r => [r.kind, r.outcome, r.target?.key, r.target?.title, r.readKey]), [['read_file', 'whole', fileKey, title, 'R1']]);
    assert.equal(mock.requests.length, 2);
    await choose(chatId, 1, 2, 'send', second.send.requestSha256);
    await drain();

    assert.deepEqual(mock.violations, []);
    assert.equal(mock.requests.length, 3);
    const turn = await turnOf(chatId, 1);
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.equal(turn.answer!.statements.length, 1, 'the answer cites a read the person allowed');
    const rows = await roundsOf(turnId);
    assert.deepEqual(rows.map(r => [r.roundNo, r.endedAs]), [[1, 'reads'], [2, 'reads'], [3, 'answer']]);
    assert.deepEqual(rows.map(r => r.requestSha256), [p.promptSha256, first.send.requestSha256, second.send.requestSha256]);
    await assertBound(p.previewId, 0);

    // One ledger row per stretch of rounds the person allowed, together the turn's cost, never above its limit.
    const usage = await usageOf(p.previewId);
    assert.deepEqual(usage.map(u => [u.state, u.consentMode, u.promptSha256]), [
      ['settled', 'every_request', p.promptSha256], ['settled', 'every_request', first.send.requestSha256], ['settled', 'every_request', second.send.requestSha256],
    ]);
    const total = usage.reduce((n, u) => n + u.actualMicroUsd!, 0);
    assert.equal(total, rows.reduce((n, r) => n + r.costMicroUsd!, 0));
    assert.ok(total <= 1_000_000);
    assert.equal(turn.cost!.callUsd, total / 1_000_000, 'the turn\'s cost is the sum of its rows');

    // The turn view and the reads route: the rounds, the reads in order, and the items its requests sent.
    assert.deepEqual(turn.work!.rounds.map(r => [r.roundNo, r.requestSha256, r.endedAs]), rows.map(r => [r.roundNo, r.requestSha256, r.endedAs]));
    assert.deepEqual(turn.work!.reads.map(r => [r.roundNo, r.kind, r.outcome, r.sentInRound]), [[1, 'list', 'whole', 2], [2, 'read_file', 'whole', 3]]);
    assert.deepEqual(turn.items.map(i => [i.key, i.kind, i.sourceId, i.title]), [[readKey, 'passage', timetable, title]]);
    const reads = ChatTurnReadsView.parse((await c.get(`/v1/chats/${chatId}/turns/1/reads`)).body);
    // The round limit the sending runs under, as its preview recorded it, so a running question says "Step 2 of at most 5".
    assert.equal(turn.work!.maxRounds, p.limits.maxRounds);
    assert.deepEqual([reads.previewId, reads.rounds, reads.reads, reads.maxRounds], [p.previewId, turn.work!.rounds, turn.work!.reads, p.limits.maxRounds]);

    // "What was sent": every round, each request's text from its rebuild, all of it.
    const view = await sentOf(p.previewId);
    assert.equal(view.unavailableReason, null);
    assert.equal(view.task, 'work');
    assert.deepEqual(view.work!.tools, workTools(1));
    assert.equal(view.work!.instructions, workInstructions(WORK_INSTRUCTIONS_VERSION), 'the instructions of the version the turn was previewed with');
    assert.deepEqual(view.work!.messages, p.messages);
    assert.deepEqual(view.work!.rounds.map(r => [r.roundNo, r.requestSha256, r.added?.map(m => m.kind)]),
      [[1, p.promptSha256, undefined], [2, first.send.requestSha256, ['reply', 'results']], [3, second.send.requestSha256, ['reply', 'results']]]);
    assert.deepEqual(view.work!.reads, turn.work!.reads);
    assert.equal(view.costUsd, total / 1_000_000);
    const audits = await auditsOf(chatId);
    for (const action of ['ai.round_checked', 'chat.turn_checked', 'ai.read_served']) assert.ok(audits.some(a => a.action === action), action);
    assert.ok(!JSON.stringify(audits.map(a => a.details)).includes(title), 'the audit names no title');
  });

  test('"Answer without them": each request gets the fixed line, nothing is read, and the model answers', async () => {
    const title = `Crew notes ${t}`;
    const notes = await paste(title, `Crew notes ${t}\n\nThe crew meets at the slipway.\n`);
    const chatId = await startModel([notes]);
    const p = await preview(chatId, 1);
    let results: string[] = [];
    mock.play({ reads: [list(), { name: 'poii_nonsense', args: {} }] }, seen => {
      results = seen.results.map(r => r.text);
      return { answer: NOTHING };
    });
    await send(chatId, 1, { previewId: p.previewId });
    await drain();
    const checked = await check(chatId, 1, 1);
    assert.deepEqual(checked.asked.map(r => [r.kind, r.outcome, r.reason]), [['list', 'whole', null], [null, 'refused', 'not_understood']]);
    assert.deepEqual(checked.without.results.map(r => r.text), [PERSON_REFUSED, checked.send.results[1]!.text], 'a request not understood keeps its line');
    await choose(chatId, 1, 1, 'without', checked.without.requestSha256);
    await drain();
    assert.deepEqual(mock.violations, []);
    assert.equal(results[0], PERSON_REFUSED);
    const turn = await turnOf(chatId, 1);
    assert.equal(turn.state, 'answered');
    const reads = await readsOf((await turnRow(chatId, 1)).id);
    assert.deepEqual(reads.map(r => [r.kind, r.outcome, r.reason, r.listText]), [['list', 'refused', 'person_refused', null], [null, 'refused', 'not_understood', null]]);
    assert.ok(!mock.requests[1]!.raw.includes(title), 'nothing of the scope was sent');
    await assertBound(p.previewId, 0);
    assert.equal((await sentOf(p.previewId)).unavailableReason, null);
  });

  test('"What was sent": the list of reads with sizes and hashes; a rename keeps the text sent; once a read file is deleted no text is shown', async () => {
    const title = `Ferry rota ${t}`;
    const rota = await paste(title, `Ferry rota ${t}\n\n${sentence}\n`);
    const chatId = await startModel([rota]);
    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId,
      { reads: [list()] },
      seen => ({ reads: [readFile(keyIn(seen.results, title))] }),
      { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    const row = await turnRow(chatId, 1);
    await assertBound(row.previewId!, 0);
    const reads = await readsOf(row.id);
    const view = await sentOf(row.previewId!);
    assert.equal(view.unavailableReason, null);
    assert.deepEqual(view.work!.reads.map(r => [r.roundNo, r.orderNo, r.kind, r.outcome, r.chars, r.textSha256Prefix, r.sentInRound]),
      reads.map(r => [r.roundNo, r.orderNo, r.kind, r.outcome, r.charsSent, r.textSha256!.slice(0, 12), r.roundNo + 1]));
    assert.equal(view.work!.reads[1]!.target!.title, title);
    assert.equal(view.work!.rounds.length, 3);
    assert.equal((await usageOf(row.previewId!)).length, 1, 'a turn under a once consent has one ledger row');

    // A rename: the list text is the one sent, the old title; the target is named as it is now.
    const renamed = `Ferry rota renamed ${t}`;
    assert.equal((await c.patch(`/v1/sources/${rota}`, { title: renamed })).status, 200);
    const after = await sentOf(row.previewId!);
    assert.equal(after.unavailableReason, null);
    const listed = JSON.stringify(after.work!.rounds[1]!.added);
    assert.ok(listed.includes(` · ${title} · `) && !listed.includes(renamed), 'the list as it was sent');
    assert.equal(after.work!.reads[1]!.target!.title, renamed);

    // Deleted: the list of reads and the rounds stay; no text of any request.
    assert.equal((await c.del(`/v1/sources/${rota}`, {})).status, 204);
    const gone = await sentOf(row.previewId!);
    assert.equal(gone.unavailableReason, 'not_held');
    assert.deepEqual([gone.work!.tools, gone.work!.instructions, gone.work!.messages], [null, null, null]);
    assert.ok(gone.work!.rounds.every(r => r.added === null));
    assert.deepEqual(gone.work!.rounds.map(r => r.requestSha256), view.work!.rounds.map(r => r.requestSha256));
    assert.deepEqual(gone.work!.reads.map(r => [r.kind, r.outcome, r.chars]), view.work!.reads.map(r => [r.kind, r.outcome, r.chars]));
    assert.deepEqual([gone.work!.reads[1]!.target!.available, gone.work!.reads[1]!.target!.title], [false, null]);
    assert.ok(!JSON.stringify(gone).includes(sentence));
  });

  test('never send to AI: a file read and marked never send since is in no "What was sent" view and in no check, by text or by title', async () => {
    const title = `Supplier terms ${t}`;
    const terms = await paste(title, `Supplier terms ${t}\n\n${neverParagraph}\n`);
    const harbour = await paste(`Harbour office ${t}`, `Harbour office ${t}\n\n${sentence}\n`);
    const chatId = await startModel([terms, harbour]);
    const other = await startModel([terms, harbour]);
    const consentId = await consentFor(chatId);
    const turn = await run(chatId, 1, consentId,
      { reads: [list()] },
      seen => ({ reads: [readFile(keyIn(seen.results, title))] }),
      { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    const row = await turnRow(chatId, 1);
    assert.equal((await sentOf(row.previewId!)).unavailableReason, null);
    assert.equal((await c.patch(`/v1/sources/${terms}`, { aiAllowed: false })).status, 200);
    const view = await sentOf(row.previewId!);
    assert.equal(view.unavailableReason, 'never_send');
    assert.deepEqual([view.work!.messages, view.work!.rounds.map(r => r.added)], [null, [null, null, null]]);
    assert.equal(view.work!.reads.length, 2, 'the list of reads stays');
    assert.equal(view.work!.reads[1]!.target!.title, null, 'never its title');
    // "What was sent" and the list of reads, wherever it is shown (the turn's items name the person's own files, as in
    // the first mode: what they are, not what was sent).
    for (const shown of [JSON.stringify(view), JSON.stringify((await turnOf(chatId, 1)).work), JSON.stringify((await c.get(`/v1/chats/${chatId}/turns/1/reads`)).body)]) {
      assert.ok(!shown.includes(title) && !shown.includes(neverParagraph), 'no never-send title or text');
    }

    // Under "Ask every time", a never-send file the model asks for is refused in the check, by key only.
    const keyOfTerms = (await api.db.orm.select().from(chatKey).where(and(eq(chatKey.chatId, other), eq(chatKey.targetId, terms))))[0]!.key;
    const p = await preview(other, 1);
    mock.play({ reads: [readFile(keyOfTerms)] }, { answer: NOTHING });
    await send(other, 1, { previewId: p.previewId });
    await drain();
    const checked = await check(other, 1, 1);
    assert.deepEqual(checked.asked.map(r => [r.kind, r.outcome, r.reason, r.target]),
      [['read_file', 'refused', 'never_send', { kind: 'file', key: keyOfTerms, title: null, available: true }]]);
    assert.ok(!JSON.stringify(checked).includes(title) && !JSON.stringify(checked).includes(neverParagraph));
  });

  test('a turn that can no longer go on ends failed when the person chooses', async () => {
    const harbour = await paste(`Pier notes ${t}`, `Pier notes ${t}\n\n${sentence}\n`);
    const chatId = await startModel([harbour]);
    const p = await preview(chatId, 1);
    mock.play({ reads: [list()] }, { answer: NOTHING });
    await send(chatId, 1, { previewId: p.previewId });
    await drain();
    const checked = await check(chatId, 1, 1);

    // The person's own message becomes impossible to rebuild: the first request no longer hashes as previewed.
    await api.db.orm.update(aiPreview).set({ promptSha256: '0'.repeat(64) }).where(eq(aiPreview.id, p.previewId));
    const refused = await c.post(`/v1/chats/${chatId}/turns/1/rounds/1`, { choice: 'send', requestSha256: checked.send.requestSha256 });
    assert.deepEqual([refused.status, refused.body.error], [409, 'preview_stale']);
    const turn = await turnOf(chatId, 1);
    assert.deepEqual([turn.state, turn.failureCode], ['failed', 'preview_stale'], 'the turn ends; "Send again" makes a new preview');
    assert.equal(mock.requests.length, 1, 'nothing more was sent');
    assert.deepEqual((await readsOf((await turnRow(chatId, 1)).id)).map(r => r.outcome), [null], 'nothing was read');
  });

  test('an earlier chat read: the round check and the list of reads name the chat and its turns, and never a never-send title', async () => {
    const harbour = await paste(`Ferry desk ${t}`, `Ferry desk ${t}\n\n${sentence}\n`);
    const earlier = await startWith(`Pier opening hours of the ${word} quay?`, [harbour]);
    assert.equal((await run(earlier, 1, await consentFor(earlier), { answer: NOTHING })).state, 'answered');
    const title = (await c.get(`/v1/sources/${earlier}`)).body.title as string;

    const chatId = await startWith(`What did I ask about the ${word} quay?`, [harbour], { kind: 'mine' });
    const p = await preview(chatId, 1);
    let key = '';
    mock.play(
      { reads: [list()] },
      seen => {
        key = keyIn(seen.results, title);
        return { reads: [readChat(key)] };
      },
      seen => {
        assert.ok(seen.results[0]!.text.includes(`Pier opening hours of the ${word} quay?`), 'the earlier chat as sent');
        return { answer: NOTHING };
      },
    );
    await send(chatId, 1, { previewId: p.previewId });
    await drain();
    const first = await check(chatId, 1, 1);
    await choose(chatId, 1, 1, 'send', first.send.requestSha256);
    await drain();
    // The check names the chat by its key and title, and the turns "Send these" would send.
    const second = await check(chatId, 1, 2);
    assert.deepEqual(second.asked.map(r => [r.kind, r.outcome, r.target, r.readKey, r.fromTurnNo, r.toTurnNo, r.startChar]),
      [['read_chat', 'whole', { kind: 'chat', key, title, available: true }, 'R1', 1, 1, null]]);
    assert.ok(second.asked[0]!.chars! > 0 && /^[0-9a-f]{12}$/.test(second.asked[0]!.textSha256Prefix!));
    await choose(chatId, 1, 2, 'send', second.send.requestSha256);
    await drain();
    const turn = await turnOf(chatId, 1);
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.deepEqual(turn.work!.reads.map(r => [r.roundNo, r.kind, r.outcome, r.target?.title ?? null, r.fromTurnNo, r.toTurnNo, r.sentInRound]),
      [[1, 'list', 'whole', null, null, null, 2], [2, 'read_chat', 'whole', title, 1, 1, 3]]);

    // Marked never send to AI: the list of reads keeps the read and its turns, by key only.
    assert.equal((await c.patch(`/v1/sources/${earlier}`, { aiAllowed: false })).status, 200);
    const after = await turnOf(chatId, 1);
    assert.deepEqual(after.work!.reads[1]!.target, { kind: 'chat', key, title: null, available: true });
    assert.deepEqual([after.work!.reads[1]!.fromTurnNo, after.work!.reads[1]!.toTurnNo], [1, 1]);
    const view = await sentOf(turn.previewId!);
    assert.equal(view.unavailableReason, 'never_send');
    for (const shown of [JSON.stringify(view), JSON.stringify(after.work), JSON.stringify((await c.get(`/v1/chats/${chatId}/turns/1/reads`)).body)]) {
      assert.ok(!shown.includes(title), 'no never-send title');
    }
  });

  test('an earlier chat whose first message matches never-send material: the list of reads gives its key, not its title', async () => {
    const paragraph = `The ${word} quay crane is serviced every second Tuesday by the contractor from the north yard.`;
    const harbour = await paste(`Crane desk ${t}`, `Crane desk ${t}\n\n${sentence}\n`);
    // Never sent: its turn has no answer, so nothing it holds changes a flag of its own chat.
    const x = await startWith(`Crane service?\n\n${paragraph}`, [harbour]);
    const title = (await c.get(`/v1/sources/${x}`)).body.title as string;
    assert.ok(title.includes('quay crane'), title);
    const chatId = await startWith(`Which chats mention the ${word} crane?`, [harbour], { kind: 'mine' });
    let key = '';
    const turn = await run(chatId, 1, await consentFor(chatId),
      { reads: [list()] },
      seen => {
        key = keyIn(seen.results, title);
        return { reads: [readChat(key)] };
      },
      { answer: NOTHING });
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.deepEqual(turn.work!.reads.map(r => [r.kind, r.outcome, r.reason, r.target, r.fromTurnNo]),
      [['list', 'whole', null, null, null], ['read_chat', 'refused', 'not_understood', { kind: 'chat', key, title, available: true }, null]]);

    const memo = await paste(`Crane memo ${t}`, `Crane memo ${t}\n\n${paragraph}\n`);
    assert.equal((await c.patch(`/v1/sources/${memo}`, { aiAllowed: false })).status, 200);
    const after = await turnOf(chatId, 1);
    assert.equal(after.answerAiAllowed, false, 'its list named the title');
    assert.deepEqual(after.work!.reads[1]!.target, { kind: 'chat', key, title: null, available: true });
    assert.ok(!JSON.stringify(after.work).includes(title));
  });
});
