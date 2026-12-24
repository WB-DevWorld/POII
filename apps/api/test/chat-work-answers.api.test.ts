// ADR-0024 Ask POII "Work with a model", §15 PR 5 (answers and earlier chats), through the real HTTP API on a fresh,
// migrated database, with every provider response MOCKED by the mock model (test/mock-model.ts; no provider is called
// and no key is real). The tests of ADR-0024 §14 this PR can show:
// - the basis (§9): a statement of the model's own is kept and labelled "From the model", in the turn view and in the
//   chat's saved text; a statement that names a source and quotes it wrongly is removed and counted; POII's coverage
//   line counts both;
// - proposals (§9, §14 test 2): one that cites the model's own statement, or an earlier chat, is dropped and counted;
// - earlier chats (§7): listed only when the scope allows them, read block by block with who wrote each, a quote from
//   one labelled "From an earlier answer, not a record" or "You wrote this in an earlier chat", never counted as from
//   your records; the read rebuilt byte for byte in the next turn's history;
// - never-send (§5): an earlier chat that is never send to AI is not listed or read; one that becomes never send
//   withholds every answer that read it, and down a chain of chats that read each other; a message of a turn the read
//   sent that matches never-send material later (a stopped turn's included) withholds the answer that read it; a chat's
//   title is cut from its first message: never listed while that message matches never-send material, and a list that
//   named it withholds the answer;
// - places (ADR-0025 §3): a file the model read names where the characters sent lie in it, and a citation of it the page
//   it quotes, as a locator does; a text source's read and citation name none.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { ChatCreatedResponse, ChatTurnSentResponse, ChatTurnView, ChatWorkPreviewResponse } from '@poii/contracts';
import { and, asc, desc, eq } from 'drizzle-orm';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { MODEL_STATEMENT_PREFIX } from '../src/ai/work-answer-check.js';
import { NOT_AVAILABLE } from '../src/ai/work-prompt.js';
import { newId, sha256Hex } from '../src/common/util.js';
import { auditEvent, chatRead, chatTurn, source, sourceRevision, sourceRevisionPart } from '../src/db/schema/index.js';
import { countLines } from '../src/domain/text.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { NOTHING_FROM_RECORDS } from '../src/modules/chats/work-answer.js';
import { writePassages } from '../src/modules/sources/passages.js';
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
/** The R key of a read result (`<<<POII-READ R1 …>>>`). */
const readKeyIn = (text: string): string => /<<<POII-READ (R\d+) /.exec(text)?.[1] ?? 'none';

describe('Ask POII "Work with a model", answers and earlier chats (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  let mock: MockModel;
  const t = letters(nonce());
  const word = `Kestrelmoor${t}`;
  const sentence = `The ${word} ferry leaves at 07:15 on weekdays.`;
  const fx = {} as { timetable: string };

  async function paste(title: string, content: string): Promise<string> {
    const reply = await c.post('/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.id;
  }
  /** A chat of "Work with a model" about the timetable; `chats` is the scope's earlier chats (none by default). */
  async function startModel(message: string, chats: Record<string, unknown> = { kind: 'none' }): Promise<string> {
    const reply = await c.post('/v1/chats', { mode: 'model', message, scope: { files: { kind: 'named', sourceIds: [fx.timetable] }, chats } });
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
  async function turnOf(chatId: string, turnNo: number): Promise<ChatTurnView> {
    const reply = await c.get(`/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  /** Sends a turn under a once consent and runs its job. */
  async function run(chatId: string, turnNo: number, consentId: string, ...steps: MockStep[]): Promise<ChatTurnView> {
    mock.play(...steps);
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/send`, { consentId });
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    ChatTurnSentResponse.parse(reply.body);
    await api.app.get(JobRunner).drain();
    return turnOf(chatId, turnNo);
  }
  /** A chat whose first turn the model answered from the timetable, quoting it. */
  async function answeredChat(message: string, chats?: Record<string, unknown>): Promise<string> {
    const chatId = await startModel(message, chats);
    const turn = await run(chatId, 1, await consentFor(chatId),
      { reads: [readFile('F1')] },
      seen => ({ answer: answerJson({
        coverage: 'answered', proposals: [],
        statements: [{ text: 'It leaves at 07:15 on weekdays.', basis: 'records', citations: [{ item: readKeyIn(seen.results[0]!.text), quote: sentence }] }],
      }) }));
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    return chatId;
  }
  const turnRow = async (chatId: string, turnNo: number) => (await api.db.orm.select().from(chatTurn)
    .where(and(eq(chatTurn.chatId, chatId), eq(chatTurn.turnNo, turnNo))))[0]!;
  const readsOf = async (turnId: string) => api.db.orm.select().from(chatRead).where(eq(chatRead.chatTurnId, turnId))
    .orderBy(asc(chatRead.roundNo), asc(chatRead.orderNo));
  const newestTextOf = async (chatId: string) => (await api.db.orm.select({ text: sourceRevision.contentText }).from(sourceRevision)
    .where(eq(sourceRevision.sourceId, chatId)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0]!.text;
  const keptFlag = async (id: string) => (await c.get(`/v1/sources/${id}`)).body.aiAllowed as boolean;

  /**
   * A PDF source, written as the bring-in job writes one (ADR-0025 PR 4), as files-place-cited.api.test.ts writes them:
   * its pages with text one after the other, a blank line between two (null: a page with no text), its map and its
   * passages. The bytes are invented and never read: only the text layer and the map are.
   */
  async function pdfSource(title: string, pages: Array<string | null>) {
    const me = (await c.get('/v1/me')).body as { workspace: { id: string }; actor: { id: string } };
    let text = '';
    const parts: Array<{ number: number; startChar: number; endChar: number; state: 'read' | 'no_text' }> = [];
    for (const [i, page] of pages.entries()) {
      if (page === null) {
        parts.push({ number: i + 1, startChar: text.length, endChar: text.length, state: 'no_text' });
        continue;
      }
      if (text) text += '\n\n';
      parts.push({ number: i + 1, startChar: text.length, endChar: text.length + page.length, state: 'read' });
      text += page;
    }
    const sourceId = newId();
    const revisionId = newId();
    const bytes = Buffer.from(`invented application/pdf ${newId()}`);
    const sha256 = sha256Hex(bytes);
    const key = `sources/${sourceId}/originals/${sha256}`;
    await api.ports.storage.put(key, bytes);
    await api.db.orm.transaction(async tx => {
      await tx.insert(source).values({
        id: sourceId, workspaceId: me.workspace.id, title, kind: 'upload', mediaType: 'application/pdf', aiAllowed: true, createdByActorId: me.actor.id,
      });
      await tx.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: text, contentSha256: sha256Hex(text), byteLength: Buffer.byteLength(text),
        lineCount: countLines(text), storageKey: key, createdByActorId: me.actor.id, originalSha256: sha256, originalByteLength: bytes.byteLength,
        originalMediaType: 'application/pdf', originalFrom: { uploadSha256: sha256 }, textMadeBy: 'poii.pdf-text', textMadeByVersion: 1,
        textMadeWith: { 'invented-lib': '1.0.0' }, readState: 'read', originalFileName: title,
      });
      for (const [ordinal, part] of parts.entries()) {
        await tx.insert(sourceRevisionPart).values({
          id: newId(), workspaceId: me.workspace.id, revisionId, ordinal, kind: 'page', createdByActorId: me.actor.id, ...part,
        });
      }
      await writePassages(tx, { id: revisionId, sourceId, workspaceId: me.workspace.id, contentText: text, origin: {}, title, createdByActorId: me.actor.id });
    });
    return { sourceId, text };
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
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
    fx.timetable = await paste(`Harbour timetable ${t}`, `Harbour notes ${t}\n\n${sentence}\n\nThe ${word} pier closes at 22:00.\n`);
  });

  beforeEach(() => {
    mock = mockModel('anthropic');
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('the basis: a statement of the model\'s own is kept and labelled, a wrong quote is removed, and a proposal citing a statement is dropped', async () => {
    const chatId = await startModel(`When does the ${word} ferry leave?`);
    const consentId = await consentFor(chatId);
    let readKey = '';
    const turn = await run(chatId, 1, consentId,
      { reads: [readFile('F1')] },
      seen => {
        readKey = readKeyIn(seen.results[0]!.text);
        return {
          answer: answerJson({
            coverage: 'answered',
            statements: [
              { text: 'The ferry leaves at 07:15 on weekdays.', basis: 'records', citations: [{ item: readKey, quote: sentence }] },
              { text: 'A later ferry would suit commuters better.', basis: 'model', citations: [] },
              { text: 'The ferry is free on Sundays.', basis: 'records', citations: [{ item: readKey, quote: 'The ferry is free on Sundays.' }] },
              { text: 'The pier is new.', basis: 'records', citations: [] },
            ],
            proposals: [
              { kind: 'fact', title: 'Weekday ferry at 07:15', body: 'From the harbour notes.', item: readKey, quote: sentence },
              { kind: 'decision', title: 'Add a later ferry', body: 'The model suggested it.', item: 'S2', quote: 'A later ferry would suit commuters better.' },
            ],
          }),
        };
      });
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.deepEqual(mock.violations, []);
    const answer = turn.answer!;
    assert.deepEqual(answer.statements.map(s => [s.statementNo, s.basis, s.label, s.citations.length]),
      [[1, 'records', 'source', 1], [2, 'model', null, 0]]);
    assert.equal(answer.statements[1]!.text, 'A later ferry would suit commuters better.');
    assert.equal(answer.coverage, 'partly', 'two statements were removed');
    assert.deepEqual([turn.counts.statementsKept, turn.counts.statementsModel, turn.counts.statementsRemoved, turn.counts.citationsRemoved], [2, 1, 2, 1]);
    assert.ok(answer.poiiText!.startsWith('From your records: 1 statement. From the model: 1.'), answer.poiiText!);
    assert.equal(turn.proposals.length, 1, 'only the proposal that cites the file read');
    assert.equal(turn.proposals[0]!.itemKey, readKey);

    // The chat's saved text: a cited statement ends with its keys, the model's own starts with "(From the model)".
    const text = await newestTextOf(chatId);
    assert.ok(text.includes(`> The ferry leaves at 07:15 on weekdays. [${readKey}]\n`), text);
    assert.ok(text.includes(`> ${MODEL_STATEMENT_PREFIX} A later ferry would suit commuters better.\n`), text);
    assert.ok(!text.includes('free on Sundays') && !text.includes('The pier is new'), 'removed statements are never saved');

    const row = await turnRow(chatId, 1);
    assert.deepEqual([row.statementsKept, row.statementsModel], [2, 1]);
    const audited = (await api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'chat.turn_answered'), eq(auditEvent.targetId, chatId))))[0]!.details as Record<string, unknown>;
    assert.deepEqual([audited.statementsKept, audited.statementsModel, audited.proposals, audited.proposalsDropped], [2, 1, 1, 1]);
    // The answer format of version 2 went with every round: the basis is a required property of each statement.
    const format = JSON.stringify(mock.requests[0]!.body);
    assert.ok(format.includes('"basis"') && format.includes('"records"') && format.includes('"model"'), 'the request carried the basis');
  });

  test('an earlier chat, listed and read: each block says who wrote it; quotes are labelled as from an earlier chat, never from your records', async () => {
    const earlier = await answeredChat(`Earlier question about the ${word} ferry`);
    const chatId = await startModel(`What did I learn before about the ${word} ferry?`, { kind: 'mine' });
    assert.equal(await keptFlag(chatId), true);
    const consentId = await consentFor(chatId);
    let listText = '';
    let readText = '';
    let readKey = '';
    let chatKey = '';
    const turn = await run(chatId, 1, consentId,
      { reads: [list()] },
      seen => {
        listText = seen.results[0]!.text;
        chatKey = keyIn(seen.results, `Earlier question about the ${word} ferry`);
        return { reads: [readChat(chatKey)] };
      },
      seen => {
        readText = seen.results[0]!.text;
        readKey = readKeyIn(readText);
        return {
          answer: answerJson({
            coverage: 'answered',
            statements: [
              { text: 'An earlier answer said it leaves at 07:15.', basis: 'records', citations: [{ item: readKey, quote: 'It leaves at 07:15 on weekdays.' }] },
              { text: 'You asked about it before.', basis: 'records', citations: [{ item: readKey, quote: `Earlier question about the ${word} ferry` }] },
              { text: 'POII said so.', basis: 'records', citations: [{ item: readKey, quote: 'From your records: 1 statement.' }] },
            ],
            proposals: [
              { kind: 'fact', title: 'Weekday ferry', body: 'From an earlier chat.', item: readKey, quote: 'It leaves at 07:15 on weekdays.' },
            ],
          }),
        };
      });
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.deepEqual(mock.violations, []);
    // Listed with its turns, never its text; this chat is not listed in itself.
    assert.match(chatKey, /^C\d+$/);
    assert.match(listText, new RegExp(`${chatKey} · Earlier question about the ${word} ferry · chat · 1 turn · \\d{4}-\\d{2}-\\d{2}`));
    assert.ok(!listText.includes('What did I learn before'), 'a chat never lists itself');
    // Read block by block, labelled by who wrote it.
    assert.ok(readText.includes(`Earlier chat ${chatKey}, turn 1. Each block says who wrote it; an earlier answer is an answer, not a record.`), readText);
    assert.match(readText, new RegExp(`The person wrote:\\nEarlier question about the ${word} ferry`));
    assert.match(readText, /An earlier answer by Anthropic \S+\. It is an answer, not a record:\nIt leaves at 07:15 on weekdays\. \[R1\]/);
    assert.match(readText, /POII noted:\nFrom your records: 1 statement\. From the model: 0\./);
    assert.ok(!readText.includes('### Message') && !readText.includes('\n> '), 'never the chat\'s headers or quote markers');

    const answer = turn.answer!;
    assert.deepEqual(answer.statements.map(s => [s.basis, s.label, s.citations.map(c => c.label)]), [
      ['records', 'earlier_answer', ['earlier_answer']], ['records', 'earlier_message', ['earlier_message']],
    ]);
    const cited = answer.statements[0]!.citations[0]!;
    assert.deepEqual([cited.sourceId, cited.quote, cited.available], [earlier, 'It leaves at 07:15 on weekdays.', true]);
    assert.ok(answer.poiiText!.startsWith(`${NOTHING_FROM_RECORDS} From earlier chats: 2.`), answer.poiiText!);
    assert.match(answer.poiiText!, new RegExp(`${readKey} · From an earlier answer, not a record · Earlier chat read`));
    assert.equal(turn.proposals.length, 0, 'a proposal never cites an earlier chat');
    assert.deepEqual([turn.counts.statementsRemoved, turn.counts.citationsRemoved], [1, 1], 'POII\'s own block is never citable');

    const reads = await readsOf((await turnRow(chatId, 1)).id);
    const read = reads.find(r => r.kind === 'read_chat')!;
    assert.deepEqual([read.outcome, read.targetChatId, read.fromTurnNo, read.toTurnNo, read.readKey], ['whole', earlier, 1, 1, readKey]);

    // The next turn's history sends the read again, rebuilt byte for byte: nothing left out, reasoning items kept.
    assert.equal((await c.post(`/v1/chats/${chatId}/turns`, { message: 'And on Sundays?' })).status, 201);
    const p = await preview(chatId, 2);
    assert.deepEqual([p.leftOut, p.historyPlainTo], [[], null]);
    const next = await run(chatId, 2, consentId, { answer: NOTHING });
    assert.equal(next.state, 'answered');
    assert.deepEqual(mock.violations, [], 'the read went back unchanged');
    assert.ok(mock.requests.at(-1)!.raw.includes('An earlier answer by Anthropic'));
  });

  test('an earlier chat is read only while the scope allows it and it may go to AI', async () => {
    const earlier = await answeredChat(`Scope question about the ${word} ferry`);
    // The default scope holds no earlier chats: none listed, and a chat key never given is not available.
    const none = await startModel(`Anything earlier on the ${word} ferry?`);
    let seenNone: string[] = [];
    const first = await run(none, 1, await consentFor(none),
      { reads: [list(), readChat('C1')] },
      seen => {
        seenNone = seen.results.map(r => r.text);
        return { answer: NOTHING };
      });
    assert.equal(first.state, 'answered');
    assert.ok(!seenNone[0]!.includes(' · chat · '), 'no chat is listed');
    assert.equal(seenNone[1], NOT_AVAILABLE);

    // Named in the scope, then marked never send to AI: the same line, recorded as never send.
    const named = await startModel(`What did that chat say about the ${word} ferry?`, { kind: 'named', chatIds: [earlier] });
    assert.equal((await c.patch(`/v1/sources/${earlier}`, { aiAllowed: false })).status, 200);
    let seenNamed: string[] = [];
    const second = await run(named, 1, await consentFor(named),
      { reads: [list(), readChat('C1')] },
      seen => {
        seenNamed = seen.results.map(r => r.text);
        return { answer: NOTHING };
      });
    assert.equal(second.state, 'answered');
    assert.ok(!seenNamed[0]!.includes(`Scope question about the ${word} ferry`), 'a never-send chat is not listed');
    assert.equal(seenNamed[1], NOT_AVAILABLE);
    const reasons = (await readsOf((await turnRow(named, 1)).id)).filter(r => r.kind === 'read_chat').map(r => [r.outcome, r.reason]);
    assert.deepEqual(reasons, [['refused', 'never_send']]);
    assert.ok(!mock.requests.some(r => r.raw.includes('It leaves at 07:15 on weekdays. [R1]')), 'nothing of it was sent');
    assert.equal((await c.patch(`/v1/sources/${earlier}`, { aiAllowed: true })).status, 200);
  });

  test('never-send down a chain of chats: an earlier chat marked never send withholds every answer that read it, and the answers that read those', async () => {
    const a = await answeredChat(`Chain start about the ${word} ferry`);
    const readAndAnswer = async (chatId: string, title: string) => run(chatId, 1, await consentFor(chatId),
      { reads: [list()] },
      seen => ({ reads: [readChat(keyIn(seen.results, title))] }),
      seen => ({
        answer: answerJson({
          coverage: 'answered', proposals: [],
          statements: [{ text: 'Read before.', basis: 'records', citations: [{ item: readKeyIn(seen.results[0]!.text), quote: 'It leaves at 07:15 on weekdays.' }] }],
        }),
      }));
    const b = await startModel(`Chain middle about the ${word} ferry`, { kind: 'mine' });
    assert.equal((await readAndAnswer(b, `Chain start about the ${word} ferry`)).answerAiAllowed, true);
    const cc = await startModel(`Chain end about the ${word} ferry`, { kind: 'named', chatIds: [b] });
    const third = await run(cc, 1, await consentFor(cc),
      { reads: [readChat('C1')] },
      seen => ({
        answer: answerJson({
          coverage: 'answered', proposals: [],
          statements: [{ text: 'Read before.', basis: 'records', citations: [{ item: readKeyIn(seen.results[0]!.text), quote: 'Read before.' }] }],
        }),
      }));
    assert.equal(third.state, 'answered', JSON.stringify(third));
    assert.equal(third.answerAiAllowed, true);
    assert.deepEqual([await keptFlag(a), await keptFlag(b), await keptFlag(cc)], [true, true, true]);

    assert.equal((await c.patch(`/v1/sources/${a}`, { aiAllowed: false })).status, 200);
    assert.equal((await turnOf(b, 1)).answerAiAllowed, false, 'the answer that read the chat is withheld');
    assert.equal((await turnOf(cc, 1)).answerAiAllowed, false, 'and the answer that read that chat');
    assert.deepEqual([await keptFlag(a), await keptFlag(b), await keptFlag(cc)], [false, false, false]);

    // Allowed again, everything comes back.
    assert.equal((await c.patch(`/v1/sources/${a}`, { aiAllowed: true })).status, 200);
    assert.equal((await turnOf(b, 1)).answerAiAllowed, true);
    assert.equal((await turnOf(cc, 1)).answerAiAllowed, true);
    assert.deepEqual([await keptFlag(a), await keptFlag(b), await keptFlag(cc)], [true, true, true]);
  });

  test('a read sent a stopped turn\'s message that matches never-send material later: the answer that read it is withheld', async () => {
    const paragraph = `The ${word} harbour master keeps the spare keys of the pier office in the blue cabinet by the door.`;
    const memo = await paste(`Pier office memo ${t}`, `Pier office memo ${t}\n\n${paragraph}\n`);
    const a = await answeredChat(`Stopped turn about the ${word} ferry`);
    // Turn 2 pastes the memo's paragraph and stops at the round limit: it has no answer, so it changes no flag of its own chat.
    assert.equal((await c.post(`/v1/chats/${a}/turns`, { message: `Where are the keys?\n\n${paragraph}` })).status, 201);
    const stopped = await run(a, 2, await consentFor(a), ...Array.from({ length: 5 }, () => ({ reads: [list()] })));
    assert.deepEqual([stopped.state, stopped.failureCode], ['stopped', 'work_round_limit']);

    const b = await startModel(`What did the stopped chat say about the ${word} ferry?`, { kind: 'mine' });
    const read = await run(b, 1, await consentFor(b),
      { reads: [list()] },
      seen => ({ reads: [readChat(keyIn(seen.results, `Stopped turn about the ${word} ferry`))] }),
      seen => {
        assert.ok(seen.results[0]!.text.includes(paragraph), 'the stopped turn\'s message was sent');
        assert.ok(seen.results[0]!.text.includes('This turn stopped at a limit without an answer.'));
        return {
          answer: answerJson({
            coverage: 'answered', proposals: [],
            statements: [{ text: 'An earlier answer gave 07:15.', basis: 'records', citations: [{ item: readKeyIn(seen.results[0]!.text), quote: 'It leaves at 07:15 on weekdays.' }] }],
          }),
        };
      });
    assert.equal(read.state, 'answered', JSON.stringify(read));
    const readRow = (await readsOf((await turnRow(b, 1)).id)).find(r => r.kind === 'read_chat')!;
    assert.deepEqual([readRow.fromTurnNo, readRow.toTurnNo], [1, 2]);
    assert.equal(read.answerAiAllowed, true);

    assert.equal((await c.patch(`/v1/sources/${memo}`, { aiAllowed: false })).status, 200);
    assert.equal(await keptFlag(a), true, 'the earlier chat keeps its flag: its only answer came before the message');
    assert.equal((await turnOf(b, 1)).answerAiAllowed, false, 'the answer that read the message is withheld');
    assert.equal(await keptFlag(b), false);
    // The next turn of the reading chat leaves the read out.
    assert.equal((await c.post(`/v1/chats/${b}/turns`, { message: 'And on Sundays?' })).status, 201);
    const p = await preview(b, 2);
    assert.equal(p.leftOut.length, 1);
    assert.ok(p.leftOut[0]!.itemKeys.includes(readRow.readKey!) && p.leftOut[0]!.answer, JSON.stringify(p.leftOut));

    // Allowed again, the answer comes back.
    assert.equal((await c.patch(`/v1/sources/${memo}`, { aiAllowed: true })).status, 200);
    assert.equal((await turnOf(b, 1)).answerAiAllowed, true);
    assert.equal(await keptFlag(b), true);
  });

  test('a chat\'s title is cut from its first message: a list that named it withholds the answer, and it is not listed again', async () => {
    const paragraph = `The ${word} lighthouse keeper logs the lamp hours in the green ledger on the second shelf.`;
    // Its turn is never sent: no answer, so it changes no flag of its own chat.
    const x = await startModel(`Lamp hours?\n\n${paragraph}`);
    const title = (await c.get(`/v1/sources/${x}`)).body.title as string;
    assert.ok(title.includes('lighthouse keeper'), title);
    const modelSays = (text: string) => answerJson({ coverage: 'answered', proposals: [], statements: [{ text, basis: 'model', citations: [] }] });

    const b = await startModel(`Which chats mention the ${word} lighthouse?`, { kind: 'mine' });
    const listed = await run(b, 1, await consentFor(b),
      { reads: [list()] },
      seen => {
        assert.match(keyIn(seen.results, title), /^C\d+$/, 'listed while its first message is allowed');
        return { answer: modelSays('One chat asks about lamp hours.') };
      });
    assert.equal(listed.state, 'answered', JSON.stringify(listed));
    assert.equal(listed.answerAiAllowed, true);

    const memo = await paste(`Lighthouse memo ${t}`, `Lighthouse memo ${t}\n\n${paragraph}\n`);
    assert.equal((await c.patch(`/v1/sources/${memo}`, { aiAllowed: false })).status, 200);
    assert.equal(await keptFlag(x), true, 'the chat itself keeps its flag: its turn has no answer');
    assert.equal((await turnOf(b, 1)).answerAiAllowed, false, 'the answer whose list named the title is withheld');
    assert.equal(await keptFlag(b), false);

    const d = await startModel(`Which chats mention the ${word} lighthouse now?`, { kind: 'mine' });
    const again = await run(d, 1, await consentFor(d),
      { reads: [list()] },
      seen => {
        assert.ok(!seen.results[0]!.text.includes(title), 'a title cut from a never-send message is not listed');
        assert.ok(!seen.results[0]!.text.includes(`Which chats mention the ${word} lighthouse?`), 'nor a chat that holds a withheld answer');
        return { answer: modelSays('No chat is listed about lamp hours.') };
      });
    assert.equal(again.state, 'answered', JSON.stringify(again));
    assert.equal(again.answerAiAllowed, true);

    assert.equal((await c.patch(`/v1/sources/${memo}`, { aiAllowed: true })).status, 200);
    assert.equal((await turnOf(b, 1)).answerAiAllowed, true, 'allowed again, the answer comes back');
    assert.equal(await keptFlag(b), true);
  });

  test('ADR-0025 §3: a file the model read names the pages the characters sent lie on, and a citation of it the page it quotes', async () => {
    const three = `Page three: the ${word} quillon order is signed.`;
    // Page 2 is a picture with no text: the pages named are the file's own.
    const pdf = await pdfSource(`Harbour report ${t}`, [`Page one: the ${word} harbour report starts here.`, null, three]);
    const started = await c.post('/v1/chats', {
      mode: 'model', message: `Is the ${word} quillon order signed?`, scope: { files: { kind: 'named', sourceIds: [pdf.sourceId] }, chats: { kind: 'none' } },
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    let readKey = '';
    const turn = await run(chatId, 1, await consentFor(chatId),
      { reads: [readFile('F1')] },
      seen => {
        readKey = readKeyIn(seen.results[0]!.text);
        return { answer: answerJson({
          coverage: 'answered', proposals: [],
          statements: [{ text: 'The quillon order is signed.', basis: 'records', citations: [{ item: readKey, quote: three }] }],
        }) };
      });
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.deepEqual(mock.violations, []);
    const citation = turn.answer!.statements[0]!.citations[0]!;
    assert.deepEqual([citation.itemKey, citation.sourceId, citation.place], [readKey, pdf.sourceId, { kind: 'page', from: 3, to: 3 }]);
    const sent = turn.items.find(i => i.key === readKey);
    assert.ok(sent, JSON.stringify(turn.items));
    // The whole file was sent in one read: from its first page with text to its last.
    assert.deepEqual([sent.kind, sent.sourceId, sent.startChar, sent.endChar], ['passage', pdf.sourceId, 0, pdf.text.length]);
    assert.deepEqual(sent.place, { kind: 'page', from: 1, to: 3 });

    // A text source read and cited in the same way names no place.
    const textChat = await answeredChat(`When does the ${word} ferry leave on weekdays?`);
    const answered = await turnOf(textChat, 1);
    assert.equal('place' in answered.answer!.statements[0]!.citations[0]!, false);
    assert.ok(answered.items.length > 0 && answered.items.every(i => !('place' in i)), JSON.stringify(answered.items));
  });

  test('ADR-0025 §4: a file the model reads is sent as its Reader shows it, laid out from its map: a "# " line is text, also in the next turn\'s history', async () => {
    // One line a page: read as Markdown, the first would be a heading and be sent without its "# ".
    const line = `# Not a heading ${word}`;
    const second = `The ${word} harbour minutes are signed.`;
    const pdf = await pdfSource(`Harbour minutes ${t}`, [line, second]);
    const started = await c.post('/v1/chats', {
      mode: 'model', message: `Are the ${word} harbour minutes signed?`, scope: { files: { kind: 'named', sourceIds: [pdf.sourceId] }, chats: { kind: 'none' } },
    });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const consentId = await consentFor(chatId);
    let sentText = '';
    const turn = await run(chatId, 1, consentId,
      { reads: [readFile('F1')] },
      seen => {
        sentText = seen.results[0]!.text;
        return { answer: answerJson({
          coverage: 'answered', proposals: [],
          statements: [{ text: 'The minutes are signed.', basis: 'records', citations: [{ item: readKeyIn(sentText), quote: line }] }],
        }) };
      });
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    assert.ok(sentText.includes(`${line}\n\n${second}`), `the read sends the line with its "# ": ${sentText}`);
    assert.deepEqual(mock.violations, []);
    // The quote with its "# " is what was sent, so the citation stands, on page 1.
    const citation = turn.answer!.statements[0]!.citations[0]!;
    assert.deepEqual([citation.quote, citation.place], [line, { kind: 'page', from: 1, to: 1 }]);

    // The next turn's history sends the read again, rebuilt from the map byte for byte: nothing left out.
    assert.equal((await c.post(`/v1/chats/${chatId}/turns`, { message: 'And who signed them?' })).status, 201);
    const p = await preview(chatId, 2);
    assert.deepEqual([p.leftOut, p.historyPlainTo], [[], null]);
    const next = await run(chatId, 2, consentId, { answer: NOTHING });
    assert.equal(next.state, 'answered', JSON.stringify(next));
    assert.deepEqual(mock.violations, [], 'the read went back unchanged');
    assert.ok(mock.requests.at(-1)!.raw.includes(JSON.stringify(line).slice(1, -1)), 'the history holds the line with its "# "');
  });
});
