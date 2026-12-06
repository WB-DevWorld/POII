// Ask POII (ADR-0020 §6; gated: AI spend): sending a turn with an Idempotency-Key claims the key before anything runs,
// so two requests of one press that arrive together (a double press without JavaScript, a resend after a network error
// while the first is still on its way) never both run. Through the real HTTP API on a fresh, migrated database, with
// every provider response MOCKED (hand-written here and replayed by a stub fetch injected into the provider clients; no
// provider is called and no key is real):
// - two sends with the same key and body at the same time, under a preview and under a consent: one job, one preview,
//   one provider call, and the same reply twice, one of them a replay;
// - a first send still on its way after the wait: the second is 409 send_in_progress and does nothing; another body with
//   the same key is 409 idempotency_mismatch at once; once the first has answered, the key answers its reply;
// - a claim left by a send that never finished is taken over; a send that fails lets its key go.
// A slow first request is made by holding the chat's row lock from the test, which every send takes before it saves.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ChatCreatedResponse, ChatTurnPreviewResponse, ChatTurnView } from '@poii/contracts';
import pg from 'pg';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { IN_FLIGHT_STATUS, IN_FLIGHT_WAIT_MS } from '../src/common/context.interceptor.js';
import { canonicalJson, sha256Hex } from '../src/common/util.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type Reply, type TestApi } from './helpers.js';

/** Letters only, so that the words a chat searches for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);

/** MOCKED: a hand-written Anthropic Messages response saying nothing sent covers the question. */
function notCovered(): Recorded {
  return {
    _mocked: 'MOCKED: hand-written Anthropic Messages response for test/chats-send-inflight.api.test.ts',
    status: 200,
    body: {
      id: 'msg_mocked', type: 'message', role: 'assistant', model: 'mocked',
      content: [{ type: 'text', text: JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] }) }],
      stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 20, cache_creation_input_tokens: 1800, cache_read_input_tokens: 0 },
    },
  };
}

describe('Ask POII, one send per Idempotency-Key (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  const t = letters(nonce());
  const word = `Tidewhistle${t}`;

  async function start(message: string): Promise<string> {
    const reply = await c.post('/v1/chats', { message, scope: { kind: 'workspace' } });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return ChatCreatedResponse.parse(reply.body).chatId;
  }
  async function preview(chatId: string, turnNo: number): Promise<ChatTurnPreviewResponse> {
    const reply = await c.post(`/v1/chats/${chatId}/turns/${turnNo}/preview`, {});
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const p = ChatTurnPreviewResponse.parse(reply.body);
    assert.ok(p.items.length > 0, 'something is found, so the turn goes to the provider');
    return p;
  }
  const sendWith = (chatId: string, turnNo: number, body: Record<string, unknown>, key: string) =>
    c.post(`/v1/chats/${chatId}/turns/${turnNo}/send`, body, { 'idempotency-key': key });
  async function turnOf(chatId: string, turnNo: number): Promise<ChatTurnView> {
    const reply = await c.get(`/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  const drain = () => api.app.get(JobRunner).drain();
  const sql = (text: string, values: unknown[] = []) => api.db.pool.query(text, values);
  const count = async (text: string, values: unknown[]) => Number((await sql(text, values)).rows[0].n);
  const jobsOf = (chatId: string) => count(`SELECT count(*) AS n FROM job WHERE kind = 'ask_turn' AND payload->>'chatId' = $1`, [chatId]);
  const previewsOf = (chatId: string) =>
    count('SELECT count(*) AS n FROM ai_preview p JOIN chat_turn t ON t.id = p.chat_turn_id WHERE t.chat_id = $1', [chatId]);
  const usageOf = (previewId: string) => count('SELECT count(*) AS n FROM ai_usage WHERE preview_id = $1', [previewId]);
  /** The key's row: a claim (status IN_FLIGHT_STATUS) or the stored reply. */
  const keyRows = async (key: string) => (await sql('SELECT status FROM idempotency_key WHERE key LIKE $1', [`%:${key}`])).rows as Array<{ status: number }>;
  const replayed = (reply: { headers: Headers }) => reply.headers.get('idempotent-replay') === 'true';

  /** Holds the chat's row lock, as a slow first request would; every send of the chat waits for it until `release`. */
  async function holdChat(chatId: string): Promise<() => Promise<void>> {
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM chat WHERE source_id = $1 FOR UPDATE', [chatId]);
    return async () => {
      await holder.query('COMMIT');
      await holder.end();
    };
  }
  async function until(check: () => Promise<boolean>, what: string): Promise<void> {
    const end = Date.now() + 5_000;
    while (!(await check())) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
      await sleep(20);
    }
  }
  /**
   * Two sends with the same key and body at once, while the chat is held: both are on their way together. Lets the chat
   * go once a send waits for it (and a moment more, so the other has arrived too), or when anything fails.
   */
  async function sendTogether(chatId: string, body: Record<string, unknown>, key: string) {
    const release = await holdChat(chatId);
    let both: Promise<[Reply, Reply]>;
    try {
      both = Promise.all([sendWith(chatId, 1, body, key), sendWith(chatId, 1, body, key)]);
      const waiting = `SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      await until(async () => (await count(waiting, [])) > 0, 'a send to wait for the chat');
      await sleep(300);
    } finally {
      await release();
    }
    return both;
  }

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
    const pasted = await c.post('/v1/sources', {
      title: `Harbour timetable ${t}`, kind: 'paste', aiAllowed: true,
      content: `Harbour notes ${t}\n\nThe ${word} ferry leaves at 07:15 on weekdays and sails every day but Sunday.\n`,
    });
    assert.equal(pasted.status, 201, JSON.stringify(pasted.body));
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('two sends with the same key and body at the same time, under a preview: one job, one provider call, the same reply twice', async () => {
    const chatId = await start(`When does the ${word} ferry leave?`);
    const p = await preview(chatId, 1);
    const body = { previewId: p.previewId };
    const key = `send-${chatId}`;
    const callsBefore = stub.calls.length;
    stub.enqueue(notCovered());

    // Both are on their way together: the one holding the key waits for the chat, the other for the first one's reply.
    const [a, b] = await sendTogether(chatId, body, key);

    assert.deepEqual([a.status, b.status], [202, 202], JSON.stringify([a.body, b.body]));
    assert.deepEqual(b.body, a.body, 'the same reply');
    assert.equal(a.body.state, 'waiting');
    assert.equal([a, b].filter(replayed).length, 1, 'one ran; the other answered its reply');
    assert.equal(await jobsOf(chatId), 1, 'one job');
    assert.deepEqual(await keyRows(key), [{ status: 202 }], 'the stored reply, no claim left');
    await drain();
    assert.equal(stub.calls.length, callsBefore + 1, 'one provider call');
    assert.equal(await usageOf(p.previewId), 1);
    assert.equal((await turnOf(chatId, 1)).state, 'answered');

    // A resend with the key later answers the same reply and sends nothing.
    const later = await sendWith(chatId, 1, body, key);
    assert.deepEqual([later.status, later.body, replayed(later)], [202, a.body, true]);
    assert.equal(stub.calls.length, callsBefore + 1);
    assert.equal(stub.pending(), 0);
  });

  test('two sends with the same key and body at the same time, under a consent: one preview, one job, one provider call', async () => {
    const chatId = await start(`Which days does the ${word} ferry sail?`);
    const granted = await c.post('/v1/ai/consents', {
      mode: 'once', subject: { kind: 'chat', id: chatId }, provider: 'anthropic', tasks: [{ task: 'ask', tier: 'mid' }],
    });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    const body = { consentId: granted.body.id };
    const key = `consent-${chatId}`;
    const callsBefore = stub.calls.length;
    stub.enqueue(notCovered());

    const [a, b] = await sendTogether(chatId, body, key);

    assert.deepEqual([a.status, b.status], [202, 202], JSON.stringify([a.body, b.body]));
    assert.deepEqual(b.body, a.body, 'the same reply');
    assert.equal([a, b].filter(replayed).length, 1);
    assert.equal(await previewsOf(chatId), 1, 'one preview made under the consent');
    assert.equal(await jobsOf(chatId), 1, 'one job');
    await drain();
    assert.equal(stub.calls.length, callsBefore + 1, 'one provider call');
    const turn = await turnOf(chatId, 1);
    assert.equal(turn.state, 'answered');
    assert.equal(await usageOf(turn.previewId!), 1);
    assert.equal(stub.pending(), 0);
  });

  test('a first send still on its way after the wait: the second is 409 send_in_progress and does nothing; another body is idempotency_mismatch', async () => {
    const chatId = await start(`Does the ${word} ferry sail on Sundays?`);
    const p = await preview(chatId, 1);
    const body = { previewId: p.previewId };
    const key = `slow-${chatId}`;
    const callsBefore = stub.calls.length;
    stub.enqueue(notCovered());

    const release = await holdChat(chatId);
    let first: Promise<Awaited<ReturnType<typeof sendWith>>> | undefined;
    try {
      first = sendWith(chatId, 1, body, key);
      await until(async () => (await keyRows(key)).length === 1, 'the first send to claim its key');
      assert.deepEqual(await keyRows(key), [{ status: IN_FLIGHT_STATUS }]);

      // Another body with the same key is refused at once, while the first is on its way.
      const other = await sendWith(chatId, 1, { withoutAi: true }, key);
      assert.deepEqual([other.status, other.body.error], [409, 'idempotency_mismatch'], JSON.stringify(other.body));

      // The same body waits for the first one's reply, which does not come in time: 409, and nothing is done for it.
      const started = Date.now();
      const second = await sendWith(chatId, 1, body, key);
      assert.deepEqual([second.status, second.body.error], [409, 'send_in_progress'], JSON.stringify(second.body));
      assert.ok(Date.now() - started >= IN_FLIGHT_WAIT_MS - 100, 'it waited for the first one');
      assert.equal(await jobsOf(chatId), 0);
    } finally {
      await release();
    }
    const done = await first!;
    assert.equal(done.status, 202, JSON.stringify(done.body));
    assert.equal(await jobsOf(chatId), 1, 'one job: the first one\'s');
    assert.equal(await previewsOf(chatId), 1);

    // Once the first has answered, the key answers its reply.
    const again = await sendWith(chatId, 1, body, key);
    assert.deepEqual([again.status, again.body, replayed(again)], [202, done.body, true]);
    await drain();
    assert.equal(stub.calls.length, callsBefore + 1, 'one provider call');
    assert.equal((await turnOf(chatId, 1)).state, 'answered');
  });

  test('a claim left by a send that never finished is taken over; a send that fails lets its key go', async () => {
    const chatId = await start(`How early does the ${word} ferry leave?`);
    const p = await preview(chatId, 1);
    const body = { previewId: p.previewId };
    const key = `stale-${chatId}`;
    const workspaceId = (await sql('SELECT workspace_id FROM chat WHERE source_id = $1', [chatId])).rows[0].workspace_id as string;
    // As the API leaves it when it stops while a send runs: the key's claim, older than a send can take.
    const requestSha256 = sha256Hex(canonicalJson({ method: 'POST', path: `/v1/chats/${chatId}/turns/1/send`, body }));
    await sql(`INSERT INTO idempotency_key (key, workspace_id, request_sha256, status, response, created_at)
      VALUES ($1, $2, $3, $4, '{"claim":"left-behind"}', now() - interval '3 minutes')`,
    [`${workspaceId}:${key}`, workspaceId, requestSha256, IN_FLIGHT_STATUS]);
    const callsBefore = stub.calls.length;
    stub.enqueue(notCovered());

    const sent = await sendWith(chatId, 1, body, key);
    assert.deepEqual([sent.status, sent.body.state, replayed(sent)], [202, 'waiting', false], JSON.stringify(sent.body));
    assert.deepEqual(await keyRows(key), [{ status: 202 }]);
    await drain();
    assert.equal(stub.calls.length, callsBefore + 1);

    // A send that fails lets its key go: the next one with the key runs, and is refused for what it is.
    const failKey = `failed-${chatId}`;
    const refused = await sendWith(chatId, 1, body, failKey);
    assert.deepEqual([refused.status, refused.body.error], [409, 'chat_turn_answered'], JSON.stringify(refused.body));
    assert.deepEqual(await keyRows(failKey), [], 'no claim is left behind');
    const again = await sendWith(chatId, 1, body, failKey);
    assert.deepEqual([again.status, again.body.error, replayed(again)], [409, 'chat_turn_answered', false]);
    assert.equal(stub.calls.length, callsBefore + 1);
  });
});
