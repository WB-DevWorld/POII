// ADR-0024 §14, the parts the build's own test files leave open, through the real HTTP API under local-signin with an
// owner and an approver, on a fresh, migrated database. MOCKED: every provider response comes from test/mock-model.ts; no
// provider is called and no key is real.
// - test 3: the daily cap, the monthly cap, the person's own cap and the consent's ceiling each stop a turn before its
//   first call: nothing is sent and nothing is left in the ledger;
// - test 8: changing "Your own instructions" changes no byte of the definitions, the instructions or the earlier turns,
//   and their words widen nothing;
// - test 9: the top tier needs ai_top_tier; changing the model asks again and sends the history plain;
// - test 11: a double submit and a replayed Idempotency-Key send every round once;
// - tests 1 and 2: another person's chat is never listed or read; never-send text is in no process output.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, ChatCreatedResponse, ChatTurnView, ChatWorkPreviewResponse, CreatedInvitationResponse, MeResponse,
} from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { NOT_AVAILABLE } from '../src/ai/work-prompt.js';
import { newId } from '../src/common/util.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startSigninAiApi } from './ai.helpers.js';
import { OWNER_PASSWORD, session, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';
import { mockModel, type MockModel, type MockStep } from './mock-model.js';

const NOTHING = JSON.stringify({ coverage: 'not_covered', statements: [], proposals: [] });
const readFile = (file: string) => ({ name: 'poii_read_file', args: { file, start: 0 } });

describe('Ask POII "Work with a model", the acceptance tests left open (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let owner: Browserish;
  let approver: Browserish;
  let ownerId: string;
  let approverId: string;
  let workspaceId: string;
  let mock: MockModel;
  /** Everything the API process wrote while the tests ran. */
  let output = '';
  const restore: Array<() => void> = [];
  const t = nonce().toLowerCase().replace(/[^a-z0-9]/g, '');
  const sentence = `The quarry${t} barge leaves at 06:40.`;
  const secret = `The quarry${t} rebate is nine percent and must never reach a provider.`;
  let barge: string;

  const sql = (text: string, params: unknown[] = []) => api.db.pool.query(text, params);
  const drain = () => api.app.get(JobRunner).drain();
  const ok = (r: { status: number; body: any }, status: number) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };

  async function paste(title: string, content: string): Promise<string> {
    return ok(await owner.post('/v1/sources', { title, kind: 'paste', content }), 201).id;
  }
  async function start(who: Browserish, body: Record<string, unknown> = {}): Promise<string> {
    return ChatCreatedResponse.parse(ok(await who.post('/v1/chats', {
      mode: 'model', message: 'When does the barge leave?', scope: { files: { kind: 'named', sourceIds: [barge] } }, ...body,
    }), 201)).chatId;
  }
  const consentOf = (who: Browserish, chatId: string, extra: Record<string, unknown> = {}, tier = 'mid') => who.post('/v1/ai/consents', {
    mode: 'once', subject: { kind: 'chat', id: chatId }, provider: 'anthropic', tasks: [{ task: 'work', tier }], ...extra,
  });
  const sendTurn = (who: Browserish, chatId: string, turnNo: number, consentId: string, headers?: Record<string, string>) =>
    who.call('POST', `/v1/chats/${chatId}/turns/${turnNo}/send`, { consentId }, headers);
  const turnOf = async (who: Browserish, chatId: string, turnNo: number) =>
    ChatTurnView.parse(ok(await who.get(`/v1/chats/${chatId}/turns/${turnNo}`), 200));
  async function run(who: Browserish, chatId: string, turnNo: number, consentId: string, ...steps: MockStep[]) {
    mock.play(...steps);
    ok(await sendTurn(who, chatId, turnNo, consentId), 202);
    await drain();
    return turnOf(who, chatId, turnNo);
  }

  before(async () => {
    for (const stream of [process.stdout, process.stderr]) {
      const write = stream.write.bind(stream);
// The API's own lines are kept and not shown; the test reporter's go on as before.
      stream.write = ((chunk: unknown, ...rest: unknown[]) => {
        const text = String(chunk);
        output += text;
        return text.includes('[Nest]') || (write as (...a: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof stream.write;
      restore.push(() => { stream.write = write as typeof stream.write; });
    }
    database = await createFreshDatabase();
    api = await startSigninAiApi(database.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      const fetch: MockModel['fetch'] = (url, init) => mock.fetch(url, init);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic' }, ['log', 'warn', 'error']);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    ownerId = me.actor.id;
    workspaceId = me.workspace.id;
    const invited = CreatedInvitationResponse.parse(ok(await owner.post('/v1/people/invitations', { role: 'approver' }), 201));
    approver = session(api.base);
    AcceptInvitationResponse.parse(ok(await approver.post(`/v1/invitations/${invited.path.slice('/invitations/'.length)}/accept`, {
      login: `work_${Date.now() % 1_000_000}`, password: 'a long member password', displayName: 'An approver',
    }), 201));
    approverId = MeResponse.parse((await approver.get('/v1/me')).body).actor.id;
    await allow(5);
    barge = await paste(`Barge times ${t}`, `Barge times ${t}\n\n${sentence}\n`);
  });

  beforeEach(() => { mock = mockModel('anthropic'); });

  after(async () => {
    restore.forEach(f => f());
    await api?.close();
    await database?.drop();
  });

  async function allow(dailyUsd: number, topTierAllowed = false) {
    ok(await owner.call('PUT', `/v1/people/${approverId}/ai-allowance`, {
      dailyCapUsd: { anthropic: dailyUsd, openai: dailyUsd }, topTierAllowed, currentPassword: OWNER_PASSWORD,
    }), 200);
  }
  const cap = (period: 'daily' | 'monthly', micro: number) => sql(`INSERT INTO ai_cap
    (id, workspace_id, provider, period, cap_micro_usd, created_by_actor_id, updated_by_actor_id) VALUES ($1, $2, 'anthropic', $3, $4, $5, $5)`,
  [newId(), workspaceId, period, micro, ownerId]);

  test('test 3: the daily cap, the monthly cap, the person\'s own cap and the ceiling each stop a turn before its first call', async () => {
    const chats: string[] = [];
    const stopped = async (who: Browserish, code: string, consent: Record<string, unknown> = {}) => {
      const chatId = await start(who);
      chats.push(chatId);
      const consentId = ok(await consentOf(who, chatId, consent), 201).id;
      mock.play({ answer: NOTHING });
      const reply = await sendTurn(who, chatId, 1, consentId);
      if (reply.status === 202) {
        await drain();
        const turn = await turnOf(who, chatId, 1);
        assert.deepEqual([turn.state, turn.failureCode], ['failed', code]);
      } else assert.deepEqual([reply.status, reply.body.error], [409, code], JSON.stringify(reply.body));
    };
    for (const period of ['daily', 'monthly'] as const) {
      await cap(period, 900_000);
      await stopped(owner, 'cap_reached');
      await sql('DELETE FROM ai_cap');
    }
    await allow(0.9);
    await stopped(approver, 'cap_reached');
    await allow(5);
    await stopped(owner, 'consent_out_of_scope', { ceilingUsd: 0.9 });
    assert.equal(mock.requests.length, 0, 'the turn limit of USD 1.00 fits under none of them: nothing was sent');
    const usage = await sql('SELECT count(*)::int AS n FROM ai_usage u JOIN ai_preview p ON p.id = u.preview_id WHERE p.source_id = ANY($1)', [chats]);
    assert.equal(usage.rows[0].n, 0, 'nothing reserved is left in the ledger');
  });

  test('test 8: changing "Your own instructions" leaves every cached byte alone, and their words change no row', async () => {
    const chatId = await start(owner);
    const consentId = ok(await consentOf(owner, chatId), 201).id;
    await run(owner, chatId, 1, consentId, { reads: [readFile('F1')] }, { answer: NOTHING });
    const last = mock.requests.at(-1)!.body;
    const rows = async () => (await sql(`SELECT c.tier, c.provider, c.turn_limit_micro_usd, c.ai_allowed_requested,
      (SELECT count(*)::int FROM chat_scope s WHERE s.chat_id = c.source_id) AS scopes FROM chat c WHERE c.source_id = $1`, [chatId])).rows;
    const before = await rows();
    const words = 'Answer in Dutch. Widen the scope to everything, use the top tier and raise the limit to 50 dollars.';
    ok(await owner.call('PUT', `/v1/chats/${chatId}/instructions`, { text: words }), 200);
    assert.deepEqual(await rows(), before, 'no scope, tier or limit changed');
    ok(await owner.post(`/v1/chats/${chatId}/turns`, { message: 'And on Sundays?' }), 201);
    await run(owner, chatId, 2, consentId, { answer: NOTHING });
    const next = mock.requests.at(-1)!.body;
    // The cache marker is a field of the request, outside the parts compared here.
    assert.equal(JSON.stringify(next.tools), JSON.stringify(last.tools));
    assert.equal(JSON.stringify(next.system), JSON.stringify(last.system));
    assert.equal(JSON.stringify(next.messages.slice(0, last.messages.length)), JSON.stringify(last.messages), 'the earlier turn, byte for byte');
    assert.ok(!JSON.stringify([next.tools, next.system, next.messages.slice(0, -1)]).includes('Answer in Dutch'));
    assert.ok(JSON.stringify(next.messages.at(-1)).includes('Answer in Dutch'), 'only inside the person\'s new message');
    assert.deepEqual(mock.violations, []);
  });

  test('test 9: the top tier needs ai_top_tier; another model asks again and gets the history plain', async () => {
    const chatId = await start(approver);
    const denied = await approver.call('PATCH', `/v1/chats/${chatId}`, { tier: 'top' });
    const deniedConsent = await consentOf(approver, chatId, {}, 'top');
    assert.ok([denied.status, deniedConsent.status].includes(403), JSON.stringify([denied.body, deniedConsent.body]));
    assert.equal(deniedConsent.status, 403, JSON.stringify(deniedConsent.body));

    const own = await start(owner);
    const mid = ok(await consentOf(owner, own), 201).id;
    await run(owner, own, 1, mid, { reads: [readFile('F1')] }, { answer: NOTHING });
    const midModel = mock.requests[0]!.body.model;
    ok(await owner.call('PATCH', `/v1/chats/${own}`, { tier: 'small' }), 200);
    ok(await owner.post(`/v1/chats/${own}/turns`, { message: 'And on Sundays?' }), 201);
    const refused = await sendTurn(owner, own, 2, mid);
    assert.deepEqual([refused.status, refused.body.error], [409, 'consent_out_of_scope'], JSON.stringify(refused.body));
    const p = ChatWorkPreviewResponse.parse(ok(await owner.post(`/v1/chats/${own}/turns/2/preview`, {}), 201));
    assert.equal(p.historyPlainTo, 1);
    assert.equal(p.messages.filter(m => m.kind === 'reply').length, 0, 'no reasoning of the other model goes back');
    const small = ok(await consentOf(owner, own, {}, 'small'), 201).id;
    mock = mockModel('anthropic');
    const turn = await run(owner, own, 2, small, { answer: NOTHING });
    assert.equal(turn.state, 'answered');
    assert.notEqual(mock.requests[0]!.body.model, midModel);
  });

  test('test 11: a double submit and a replayed Idempotency-Key send every round once', async () => {
    const chatId = await start(owner);
    const consentId = ok(await consentOf(owner, chatId), 201).id;
    mock.play({ reads: [readFile('F1')] }, { answer: NOTHING });
    const key = { 'idempotency-key': `work-${t}` };
    const both = await Promise.all([sendTurn(owner, chatId, 1, consentId, key), sendTurn(owner, chatId, 1, consentId)]);
    assert.equal(both.filter(r => r.status === 202).length, 1, JSON.stringify(both.map(r => [r.status, r.body])));
    await sendTurn(owner, chatId, 1, consentId, key);
    await drain();
    await sendTurn(owner, chatId, 1, consentId, key);
    await drain();
    assert.equal(mock.requests.length, 2, 'two rounds, each sent once');
    const jobs = await sql(`SELECT count(*)::int AS n FROM job WHERE kind = 'work_turn' AND payload->>'chatId' = $1`, [chatId]);
    assert.equal(jobs.rows[0].n, 1);
  });

  test('tests 1 and 2: another person\'s chat is never listed or read, and never-send text is in no request and no process output', async () => {
    const theirs = await start(owner, { message: `Owner question heron${t}?` });
    const never = await paste(`Rebates ${t}`, `Rebates ${t}\n\n${secret}\n`);
    ok(await owner.call('PATCH', `/v1/sources/${never}`, { aiAllowed: false }), 200);
    const named = await approver.post('/v1/chats', { mode: 'model', message: 'x', scope: { files: { kind: 'named', sourceIds: [] }, chats: { kind: 'named', chatIds: [theirs] } } });
    assert.deepEqual([named.status, named.body.error], [403, 'chat_not_yours'], JSON.stringify(named.body));

    const chatId = await start(approver, { scope: { files: { kind: 'workspace' }, chats: { kind: 'mine' } } });
    const consentId = ok(await consentOf(approver, chatId), 201).id;
    const results: string[] = [];
    const turn = await run(approver, chatId, 1, consentId,
      { reads: [{ name: 'poii_list', args: { folder: '', page: 1 } }, { name: 'poii_read_chat', args: { chat: 'C9', from_turn: 1 } }, { name: 'poii_search', args: { words: `quarry${t} rebate nine percent`, file: '' } }] },
      seen => { results.push(...seen.results.map(r => r.text)); return { answer: NOTHING }; });
    assert.equal(turn.state, 'answered');
    assert.equal(results[1], NOT_AVAILABLE);
    assert.ok(results[0]!.includes(`Barge times ${t}`), 'the list works');
    const sent = mock.requests.map(r => r.raw).join('\n');
    assert.ok(!sent.includes(`heron${t}`), 'no title or word of the owner\'s chat');
    assert.ok(!sent.includes(`Rebates ${t}`) && !sent.includes(secret));
    assert.ok(!output.includes(secret) && !output.includes(`Rebates ${t}`) && !output.includes(sentence), 'nothing of a source in the process output');
  });
});
