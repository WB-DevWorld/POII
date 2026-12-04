// ADR-0015 §11, cost on every AI reply: an execution answers with this call's cost, the running total of what the reply
// belongs to (today: the source the AI worked on) and what is left of the provider's daily and monthly caps.
// Integration tests through the real HTTP API and a freshly migrated PostgreSQL database.
// MOCKED: every provider response is a hand-written file from test/recorded/ (or a thrown transport error), replayed by
// a stub fetch injected into the provider clients; no live provider is ever called and the keys are fake. The clock of
// the AI execution is frozen and moved by the tests. Everything else is real: HTTP, NestJS, Drizzle, PostgreSQL,
// disclosure, the ledger and its reservations.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AiExecuteResponse, AiPreviewResponse, AiUsageResponse } from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { PRICE_VERSION } from '../src/ai/pricing.js';
import type { AiProviderName, FetchLike } from '../src/ports/ai-execution.js';
import { FAKE_KEY, recorded, startAiApi, stubFetch } from './ai.helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';

const usd = (n: number) => Math.round(n * 1_000_000);
/** The recorded Anthropic success answer reports 1834 input and 412 output tokens: at 4 and 20 USD per MTok. */
const ANTHROPIC_OK_USD = 0.015576;

describe('cost on every AI reply (integration, MOCKED provider responses, frozen clock)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  let clock = new Date('2026-12-10T10:00:00.000Z');
  const stub = stubFetch();
  /** While set, the provider answers only once it resolves (a call in progress). */
  let hold: Promise<void> | null = null;
  const run = nonce();

  // MOCKED provider: answers with whatever the test queued (a recorded response or a transport error).
  const fetchStub: FetchLike = async (url, init) => {
    if (hold) await hold;
    return stub.fetch(url, init);
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startAiApi(fresh.url, (settings, db) => {
      // Finding decisions on the models these figures were worked out with (ADR-0018 §2: an install that sets
      // POII_AI_<PROVIDER>_MODEL keeps that model for finding decisions). test/ai.tiers.api.test.ts covers the defaults.
      const statuses = providerStatuses(settings, clock);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch: fetchStub })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch: fetchStub }), clock);
      return new GatedAiExecution(db, settings, registrations, statuses, () => clock);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic', POII_AI_ANTHROPIC_MODEL: 'claude-opus-5-5', POII_AI_OPENAI_MODEL: 'gpt-6.1-sol' });
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  async function workspaceId(): Promise<string> {
    return (await api.db.pool.query('SELECT id FROM workspace LIMIT 1')).rows[0].id as string;
  }

  /** A settled ledger row of `amount` USD spent with this provider at `at`, for no source. */
  async function spent(provider: AiProviderName, amount: number, at: Date) {
    await api.db.pool.query(`INSERT INTO ai_usage (id, workspace_id, provider, model, month, preview_id, prompt_sha256, state, reserved_micro_usd,
      actual_micro_usd, input_tokens, output_tokens, created_at) VALUES (gen_random_uuid(), $1, $2, 'test', $3, gen_random_uuid(), 'x', 'settled',
      $4, $4, 1, 1, $5)`, [await workspaceId(), provider, at.toISOString().slice(0, 7), usd(amount), at]);
  }

  async function newSource(tag: string): Promise<string> {
    const content = `Reply cost ${run} ${tag}: Decision: show what each AI reply cost.`;
    const src = await c.post('/v1/sources', { title: `Reply cost ${run} ${tag}`, kind: 'paste', content });
    assert.equal(src.status, 201, JSON.stringify(src.body));
    return src.body.id as string;
  }

  async function previewFor(sourceId: string, provider: AiProviderName = 'anthropic') {
    const p = await c.post('/v1/ai/preview', { sourceId, provider });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    return AiPreviewResponse.parse(p.body);
  }

  async function execute(previewId: string) {
    const r = await c.post('/v1/ai/execute', { previewId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiExecuteResponse.parse(r.body);
  }

  /** Queues the provider's answer and executes a fresh preview of the source. */
  async function reply(sourceId: string, answer: string | Error, provider: AiProviderName = 'anthropic') {
    const pv = await previewFor(sourceId, provider);
    stub.enqueue(answer instanceof Error ? answer : recorded(answer));
    return { pv, ex: await execute(pv.previewId) };
  }

  const usage = async () => AiUsageResponse.parse((await c.get('/v1/ai/usage')).body);

  test('the first reply on a source: this call from the reported usage, the source total, and what is left today and this month', async () => {
    clock = new Date('2026-12-10T10:00:00.000Z');
    const sourceId = await newSource('first');
    const { ex } = await reply(sourceId, 'anthropic.messages.ok.json');
    assert.equal(ex.outcome, 'ok');
    assert.ok(ex.cost, 'the reply carries its cost');
    assert.deepEqual(ex.cost, {
      callUsd: ANTHROPIC_OK_USD,
      basis: 'reported',
      priceVersion: PRICE_VERSION,
      cacheReadTokens: 0,
      total: { kind: 'source', id: sourceId, totalUsd: ANTHROPIC_OK_USD, estimatedUsd: 0, calls: 1 },
      daily: { capUsd: 2, spentUsd: ANTHROPIC_OK_USD, reservedUsd: 0, remainingUsd: 1.984424, calls: 1, resetsAt: '2026-12-11T00:00:00.000Z' },
      monthly: { capUsd: 20, spentUsd: ANTHROPIC_OK_USD, reservedUsd: 0, remainingUsd: 19.984424, calls: 1, resetsAt: '2027-01-01T00:00:00.000Z' },
      consent: null, // ADR-0019: a preview and execute without a consent is "ask every time"
    });
    assert.equal(ex.cost.callUsd, ex.usage.costUsd, 'the same figure as usage.costUsd');
    // The remaining figures are the ledger's, as GET /v1/ai/usage shows it at the same moment.
    const anthropic = (await usage()).providers.find(p => p.provider === 'anthropic')!;
    assert.equal(ex.cost.daily.remainingUsd, anthropic.daily.remainingUsd);
    assert.equal(ex.cost.monthly.remainingUsd, anthropic.remainingUsd);
  });

  test('a source total adds up across providers and days; another source has its own; the caps count every call', async () => {
    clock = new Date('2026-12-10T11:00:00.000Z');
    const a = await newSource('total-a');
    const first = (await reply(a, 'anthropic.messages.ok.json')).ex;
    const second = (await reply(a, 'openai.responses.ok.json', 'openai')).ex;
    assert.equal(second.provider, 'openai');
    assert.ok(second.cost!.callUsd > 0);
    assert.deepEqual(second.cost!.total, {
      kind: 'source', id: a, totalUsd: Math.round((first.cost!.callUsd + second.cost!.callUsd) * 1e6) / 1e6, estimatedUsd: 0, calls: 2,
    });
    // The caps shown are those of the provider that answered.
    assert.deepEqual([second.cost!.daily.capUsd, second.cost!.monthly.capUsd, second.cost!.daily.calls], [2, 30, 1]);

    clock = new Date('2026-12-11T09:00:00.000Z');
    const third = (await reply(a, 'anthropic.messages.ok.json')).ex;
    assert.equal(third.cost!.total.calls, 3, 'the total is not reset by a new day');
    assert.equal(third.cost!.total.totalUsd, Math.round((first.cost!.callUsd + second.cost!.callUsd + third.cost!.callUsd) * 1e6) / 1e6);
    assert.deepEqual([third.cost!.daily.spentUsd, third.cost!.daily.calls, third.cost!.daily.resetsAt], [ANTHROPIC_OK_USD, 1, '2026-12-12T00:00:00.000Z'],
      'today counts only today');
    assert.equal(third.cost!.monthly.calls, 3, 'the month counts every Anthropic call of December, from every source');

    const b = await newSource('total-b');
    const other = (await reply(b, 'anthropic.messages.ok.json')).ex;
    assert.deepEqual(other.cost!.total, { kind: 'source', id: b, totalUsd: ANTHROPIC_OK_USD, estimatedUsd: 0, calls: 1 });
    assert.equal(other.cost!.daily.calls, 2, 'but its call counts against the same daily cap');
  });

  test('without reported usage the upper estimate is counted and the reply says so; a refusal with the provider envelope counts nothing', async () => {
    clock = new Date('2026-12-11T10:00:00.000Z');
    const sourceId = await newSource('estimates');
    // MOCKED transport failure: unknown whether the provider processed the request, so the reservation stays spent.
    const { pv, ex: lost } = await reply(sourceId, new Error('MOCKED transport failure'));
    assert.equal(lost.outcome, 'network_error');
    assert.equal(lost.cost!.basis, 'estimate');
    assert.equal(lost.cost!.callUsd, pv.estimatedCostUsd);
    assert.deepEqual(lost.cost!.total, { kind: 'source', id: sourceId, totalUsd: pv.estimatedCostUsd, estimatedUsd: pv.estimatedCostUsd, calls: 1 });

    // MOCKED 529 with Anthropic's error envelope: nothing billed, nothing counted, but it was a call.
    const refused = (await reply(sourceId, 'anthropic.error.529.json')).ex;
    assert.equal(refused.outcome, 'provider_error');
    assert.deepEqual([refused.cost!.basis, refused.cost!.callUsd], ['not_billed', 0]);
    assert.deepEqual(refused.cost!.total, { kind: 'source', id: sourceId, totalUsd: pv.estimatedCostUsd, estimatedUsd: pv.estimatedCostUsd, calls: 2 });

    const ok = (await reply(sourceId, 'anthropic.messages.ok.json')).ex;
    assert.equal(ok.cost!.basis, 'reported');
    assert.equal(ok.cost!.total.totalUsd, Math.round((pv.estimatedCostUsd + ANTHROPIC_OK_USD) * 1e6) / 1e6);
    assert.equal(ok.cost!.total.estimatedUsd, pv.estimatedCostUsd, 'the estimate stays marked as one');
    assert.equal(ok.cost!.total.calls, 3);
  });

  test('at the cap: a reply that uses the rest of the day shows nothing left today and the rest of the month; the next call is refused', async () => {
    clock = new Date('2026-12-12T09:00:00.000Z');
    const sourceId = await newSource('at-cap');
    const pv = await previewFor(sourceId);
    // Today's ledger leaves exactly this preview's estimate, and a call without reported usage counts exactly that.
    await spent('anthropic', 2 - pv.estimatedCostUsd, new Date('2026-12-12T08:00:00.000Z'));
    stub.enqueue(new Error('MOCKED transport failure'));
    const ex = await execute(pv.previewId);
    assert.equal(ex.cost!.basis, 'estimate');
    assert.deepEqual([ex.cost!.daily.capUsd, ex.cost!.daily.spentUsd, ex.cost!.daily.remainingUsd], [2, 2, 0]);
    const month = (await usage()).providers.find(p => p.provider === 'anthropic')!;
    assert.ok(ex.cost!.monthly.remainingUsd > 0, 'the month still has room');
    assert.deepEqual(
      [ex.cost!.monthly.spentUsd, ex.cost!.monthly.remainingUsd, ex.cost!.monthly.calls],
      [month.spentUsd, month.remainingUsd, month.calls],
    );

    const next = await previewFor(sourceId);
    assert.equal(next.remainingDailyCapUsd, 0);
    const sentBefore = stub.calls.length;
    const refused = await c.post('/v1/ai/execute', { previewId: next.previewId });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.deepEqual([refused.body.error, refused.body.details.period, refused.body.details.remainingUsd], ['cap_reached', 'daily', 0]);
    assert.equal(stub.calls.length, sentBefore, 'nothing was sent');
  });

  test('over the cap: the day cap lowered while a call is in progress; the reply shows the cap passed and nothing left, never less', async () => {
    clock = new Date('2026-12-13T09:00:00.000Z');
    const sourceId = await newSource('over-cap');
    const pv = await previewFor(sourceId);
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    const inFlight = c.post('/v1/ai/execute', { previewId: pv.previewId });
    try {
      for (let i = 0; i < 100; i++) {
        const rows = (await api.db.pool.query('SELECT state FROM ai_usage WHERE preview_id = $1', [pv.previewId])).rows;
        if (rows[0]?.state === 'reserved') break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const ownerId = (await c.get('/v1/me')).body.actor.id as string;
      await api.db.pool.query(`INSERT INTO ai_cap (id, workspace_id, provider, period, cap_micro_usd, created_by_actor_id, updated_by_actor_id)
        VALUES (gen_random_uuid(), $1, 'anthropic', 'daily', $2, $3, $3)`, [await workspaceId(), usd(0.01), ownerId]);
    } finally {
      release();
      hold = null;
    }
    const r = await inFlight;
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ex = AiExecuteResponse.parse(r.body);
    assert.deepEqual([ex.cost!.daily.capUsd, ex.cost!.daily.spentUsd, ex.cost!.daily.remainingUsd], [0.01, ANTHROPIC_OK_USD, 0]);
    assert.ok(ex.cost!.monthly.remainingUsd > 0);
    await api.db.pool.query('DELETE FROM ai_cap');
  });
});
