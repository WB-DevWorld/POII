// ADR-0018 (release one, step 6): AI models per task. The task decides the tier, the settings each tier's model; the
// preview names its task and tier and records the price table's version; an execute against a preview priced with
// another version is refused; the top tier is used only when a person chooses it, never as a fallback; and each part of
// the input is settled at its own price (uncached input, cache writes, cache reads), for both providers.
// Integration tests through the real HTTP API, the production factory and a freshly migrated PostgreSQL database.
// MOCKED: every provider answer is hand-written (test/recorded/ or inline), replayed by a stub fetch injected into the
// factory; no live provider is ever called and the keys are fake. Everything else is real.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AiExecuteResponse, AiPreviewResponse, AiStatusResponse } from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import { estimateInputTokens, PRICE_VERSION } from '../src/ai/pricing.js';
import { recorded, startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { client, createFreshDatabase, fixture, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';

const micro = (usd: number) => Math.round(usd * 1_000_000);
/** Micro-USD, rounded up, from token counts and prices given in nano-USD per token (USD per MTok × 1000), exactly. */
const priced = (...parts: Array<[tokens: number, nanoPerToken: number]>) => Math.ceil(parts.reduce((sum, [n, p]) => sum + n * p, 0) / 1000);

/** MOCKED Anthropic answer reporting cache tokens: 50 uncached, 1,000 written to the cache, 4,000 read from it. */
function anthropicWithCache(): Recorded {
  const ok = recorded('anthropic.messages.ok.json');
  const body = ok.body as { usage: Record<string, number> };
  return { ...ok, _mocked: 'MOCKED: anthropic.messages.ok.json with cache usage', body: { ...body, usage: {
    input_tokens: 50, output_tokens: 412, cache_creation_input_tokens: 1_000, cache_read_input_tokens: 4_000,
  } } };
}

/** MOCKED OpenAI answer whose usage does not say what it wrote to the cache (no `input_tokens_details`). */
function openaiUnsplit(): Recorded {
  const ok = recorded('openai.responses.ok.json');
  const body = ok.body as Record<string, unknown>;
  return { ...ok, _mocked: 'MOCKED: openai.responses.ok.json without input_tokens_details', body: { ...body, usage: {
    input_tokens: 1_702, output_tokens: 980, total_tokens: 2_682,
  } } };
}

describe('AI models per task (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  const run = nonce();

  before(async () => {
    fresh = await createFreshDatabase();
    // The default tiers, except OpenAI's mid tier, whose model is not in the price table: it is unavailable, and
    // nothing moves finding decisions to OpenAI's small or top tier instead.
    api = await startAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, stub.fetch), {
      POII_AI_PROVIDER_DEFAULT: 'anthropic', POII_AI_OPENAI_MODEL: 'gpt-unpriced',
    });
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  async function source(tag: string): Promise<string> {
    const r = await c.post('/v1/sources', { title: `Tiers ${run} ${tag}`, kind: 'paste', content: fixture('decision-chain', `${run}-${tag}`) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }

  async function preview(body: Record<string, unknown>, headers?: Record<string, string>) {
    const r = await c.post('/v1/ai/preview', body, headers);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return AiPreviewResponse.parse(r.body);
  }

  async function execute(previewId: string) {
    const r = await c.post('/v1/ai/execute', { previewId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiExecuteResponse.parse(r.body);
  }

  async function ledger(previewId: string) {
    return (await api.db.pool.query(`SELECT model, price_version, task, tier, input_tokens, output_tokens, cache_read_tokens,
      cache_write_tokens, actual_micro_usd, reserved_micro_usd FROM ai_usage WHERE preview_id = $1`, [previewId])).rows;
  }

  test('status: the price version, each task\'s tier, and every provider\'s tiers with their models and prices', async () => {
    const s = AiStatusResponse.parse((await c.get('/v1/ai/status')).body);
    assert.equal(s.priceVersion, PRICE_VERSION);
    assert.deepEqual(s.tasks, [{ task: 'find_decisions', tier: 'mid' }, { task: 'ask', tier: 'mid' }, { task: 'organise', tier: 'small' }]);
    const anthropic = s.providers.find(p => p.provider === 'anthropic')!;
    assert.equal(anthropic.model, 'claude-sonnet-5-5', 'finding decisions moves to the mid tier');
    assert.deepEqual(anthropic.pricing, { inputUsdPerMTok: 2, outputUsdPerMTok: 10 });
    assert.deepEqual(anthropic.tiers.map(t => [t.tier, t.model, t.available]), [
      ['small', 'claude-haiku-5-5', true], ['mid', 'claude-sonnet-5-5', true], ['top', 'claude-opus-5-5', true],
    ]);
    assert.deepEqual(anthropic.tiers[0]!.pricing, {
      inputUsdPerMTok: 0.1, outputUsdPerMTok: 0.5, cacheWriteUsdPerMTok: 0.125, cacheReadUsdPerMTok: 0.01,
      longContext: { overInputTokens: 100_000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5, cacheWriteUsdPerMTok: 0.625, cacheReadUsdPerMTok: 0.05 },
    });
    const openai = s.providers.find(p => p.provider === 'openai')!;
    assert.equal(openai.configured, true, 'its small and top tiers can be used');
    assert.deepEqual(openai.tiers.map(t => [t.tier, t.model, t.available]), [
      ['small', 'gpt-6-luna', true], ['mid', 'gpt-unpriced', false], ['top', 'gpt-6.2-astra', true],
    ]);
    assert.match(openai.tiers[1]!.reason!, /POII_AI_OPENAI_MODEL\) is not in the price table/);
  });

  test('the preview names its task and tier and records the price version; the mid tier settles at its own price', async () => {
    const sourceId = await source('mid');
    const pv = await preview({ sourceId });
    assert.deepEqual([pv.task, pv.tier, pv.defaultTier, pv.provider, pv.model, pv.priceVersion, pv.comparedToDefault],
      ['find_decisions', 'mid', 'mid', 'anthropic', 'claude-sonnet-5-5', PRICE_VERSION, null]);
    // The reservation: the estimated input at the input price (a one-shot request writes no cache), plus the whole output limit.
    assert.equal(pv.inputTokensEstimate, estimateInputTokens(pv.promptText));
    assert.equal(micro(pv.estimatedCostUsd), pv.inputTokensEstimate * 2 + pv.maxOutputTokens * 10);
    const stored = (await api.db.pool.query('SELECT price_version, task, tier, model FROM ai_preview WHERE id = $1', [pv.previewId])).rows;
    assert.deepEqual(stored, [{ price_version: PRICE_VERSION, task: 'find_decisions', tier: 'mid', model: 'claude-sonnet-5-5' }]);
    const reread = AiPreviewResponse.parse((await c.get(`/v1/ai/previews/${pv.previewId}`)).body);
    assert.deepEqual([reread.task, reread.tier, reread.priceVersion, reread.model], ['find_decisions', 'mid', PRICE_VERSION, 'claude-sonnet-5-5']);

    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const ex = await execute(pv.previewId);
    assert.equal(stub.calls.at(-1)!.body.model, 'claude-sonnet-5-5');
    assert.deepEqual([ex.task, ex.tier, ex.model], ['find_decisions', 'mid', 'claude-sonnet-5-5']);
    // 1,834 input and 412 output tokens at 2 and 10 USD per MTok.
    assert.deepEqual(ex.usage, {
      inputTokens: 1834, outputTokens: 412, cacheReadTokens: 0, cacheWriteTokens: 0, reservedUsd: pv.estimatedCostUsd, costUsd: 0.007788, reconciled: true,
    });
    assert.equal(ex.cost!.priceVersion, PRICE_VERSION);
    assert.equal(ex.cost!.cacheReadTokens, 0);
    assert.deepEqual(await ledger(pv.previewId), [{
      model: 'claude-sonnet-5-5', price_version: PRICE_VERSION, task: 'find_decisions', tier: 'mid', input_tokens: 1834, output_tokens: 412,
      cache_read_tokens: 0, cache_write_tokens: 0, actual_micro_usd: '7788', reserved_micro_usd: String(micro(pv.estimatedCostUsd)),
    }]);
    const audits = (await api.db.pool.query(`SELECT action, details FROM audit_event WHERE action LIKE 'ai.%' AND details->>'previewId' = $1
      ORDER BY at, id`, [pv.previewId])).rows;
    assert.deepEqual(audits.map(a => [a.action, a.details.task, a.details.tier, a.details.priceVersion]), [
      ['ai.previewed', 'find_decisions', 'mid', PRICE_VERSION], ['ai.executed', 'find_decisions', 'mid', PRICE_VERSION],
    ]);
  });

  test('the top tier only when a person chooses it: the preview names it and its price against the task\'s own tier', async () => {
    const sourceId = await source('top');
    const pv = await preview({ sourceId, tier: 'top' });
    assert.deepEqual([pv.tier, pv.defaultTier, pv.model], ['top', 'mid', 'claude-opus-5-5']);
    assert.equal(micro(pv.estimatedCostUsd), pv.inputTokensEstimate * 4 + pv.maxOutputTokens * 20);
    assert.deepEqual(pv.comparedToDefault, {
      tier: 'mid', model: 'claude-sonnet-5-5', estimatedCostUsd: (pv.inputTokensEstimate * 2 + pv.maxOutputTokens * 10) / 1_000_000,
    });
    // A malformed answer from the top model is reported as it is: one call, no second try on any other model.
    const calls = stub.calls.length;
    stub.enqueue(recorded('anthropic.messages.malformed.json'));
    const ex = await execute(pv.previewId);
    assert.equal(ex.outcome, 'malformed');
    assert.equal(stub.calls.length, calls + 1, 'exactly one provider call');
    assert.equal(stub.calls.at(-1)!.body.model, 'claude-opus-5-5');
    assert.equal(stub.pending(), 0);
    assert.equal(ex.usage.costUsd, (1790 * 4 + 40 * 20) / 1e6, 'the top model\'s price');

    // Who may choose the top tier (whoever may spend): test/ai.unit.test.ts, 'the top tier needs ai_execute'.
  });

  test('an unavailable tier is refused and nothing moves to another tier or provider', async () => {
    const sourceId = await source('unavailable');
    const before = Number((await api.db.pool.query('SELECT count(*) AS n FROM ai_preview')).rows[0].n);
    const r = await c.post('/v1/ai/preview', { sourceId, provider: 'openai' });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'tier_unavailable');
    assert.match(r.body.message, /POII_AI_OPENAI_MODEL to a model in the price table/);
    assert.deepEqual(r.body.details, { provider: 'openai', tier: 'mid', model: 'gpt-unpriced', available: ['small', 'top'] });
    assert.equal(Number((await api.db.pool.query('SELECT count(*) AS n FROM ai_preview')).rows[0].n), before, 'no preview stored');
    const badTier = await c.post('/v1/ai/preview', { sourceId, tier: 'largest' });
    assert.equal(badTier.status, 400);
    const badTask = await c.post('/v1/ai/preview', { sourceId, task: 'ask_poii' });
    assert.equal(badTask.status, 400);
  });

  test('an execute against a preview priced with another price version is refused, and nothing is sent', async () => {
    const sourceId = await source('stale');
    const pv = await preview({ sourceId });
    await api.db.pool.query(`UPDATE ai_preview SET price_version = '2026-10-10' WHERE id = $1`, [pv.previewId]);
    const calls = stub.calls.length;
    const shown = await c.get(`/v1/ai/previews/${pv.previewId}`);
    assert.equal(shown.status, 409);
    assert.equal(shown.body.error, 'preview_stale');
    const r = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'preview_stale');
    assert.match(r.body.message, new RegExp(`priced as of 2026-10-10, the prices are now as of ${PRICE_VERSION}`));
    assert.deepEqual(r.body.details, { priceVersion: '2026-10-10', currentPriceVersion: PRICE_VERSION });
    assert.equal(stub.calls.length, calls, 'nothing was sent');
    assert.deepEqual(await ledger(pv.previewId), [], 'nothing was reserved');
    // A preview made before the price versions existed (migration 0017) is refused the same way.
    const old = await preview({ sourceId });
    await api.db.pool.query('UPDATE ai_preview SET price_version = NULL, task = NULL, tier = NULL WHERE id = $1', [old.previewId]);
    const refused = await c.post('/v1/ai/execute', { previewId: old.previewId });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'preview_stale');
  });

  test('Anthropic cache tokens: each part of the input at its own price; the reply says what was read from the cache', async () => {
    const sourceId = await source('anthropic-cache');
    const pv = await preview({ sourceId });
    stub.enqueue(anthropicWithCache());
    const ex = await execute(pv.previewId);
    // Sonnet 5.5: 50 uncached at 2, 1,000 written at 2.50, 4,000 read at 0.10, 412 out at 10.
    const cost = 50 * 2 + 1_000 * 2.5 + 4_000 * 0.1 + 412 * 10;
    assert.deepEqual([ex.usage.inputTokens, ex.usage.cacheReadTokens, ex.usage.cacheWriteTokens, micro(ex.usage.costUsd)], [5_050, 4_000, 1_000, cost]);
    assert.equal(ex.cost!.cacheReadTokens, 4_000);
    assert.equal(micro(ex.cost!.callUsd), cost);
    const [row] = await ledger(pv.previewId);
    assert.deepEqual([row.input_tokens, row.cache_read_tokens, row.cache_write_tokens, Number(row.actual_micro_usd)], [5_050, 4_000, 1_000, cost]);
  });

  test('OpenAI: the one-shot request opts out of caching; usage that does not say what it wrote is settled as written', async () => {
    const sourceId = await source('openai');
    const pv = await preview({ sourceId, provider: 'openai', tier: 'small' });
    assert.deepEqual([pv.provider, pv.tier, pv.model, pv.comparedToDefault], ['openai', 'small', 'gpt-6-luna', null],
      'no comparison with a tier that cannot be used');
    assert.equal(micro(pv.estimatedCostUsd), priced([pv.inputTokensEstimate, 100], [pv.maxOutputTokens, 500]), 'reserved at the input price: no cache write');
    stub.enqueue(openaiUnsplit());
    const ex = await execute(pv.previewId);
    const sent = stub.calls.at(-1)!.body;
    assert.deepEqual(sent.prompt_cache_options, { mode: 'explicit' });
    assert.ok(!JSON.stringify(sent).includes('prompt_cache_breakpoint'));
    assert.equal(sent.model, 'gpt-6-luna');
    // GPT-6 Luna: all 1,702 input tokens at the write price 0.125, 980 out at 0.50.
    const cost = priced([1_702, 125], [980, 500]);
    assert.deepEqual([ex.usage.cacheReadTokens, ex.usage.cacheWriteTokens, micro(ex.usage.costUsd)], [0, 1_702, cost]);
    const audit = (await api.db.pool.query(`SELECT details FROM audit_event WHERE action = 'ai.executed' AND details->>'previewId' = $1`, [pv.previewId])).rows[0];
    assert.equal(audit.details.cacheWritesReported, false);

    // The recorded answer says it wrote nothing: plain input price.
    const pv2 = await preview({ sourceId, provider: 'openai', tier: 'small' });
    stub.enqueue(recorded('openai.responses.ok.json'));
    const ex2 = await execute(pv2.previewId);
    assert.deepEqual([ex2.usage.cacheReadTokens, ex2.usage.cacheWriteTokens, micro(ex2.usage.costUsd)], [0, 0, priced([1_702, 100], [980, 500])]);
  });
});
