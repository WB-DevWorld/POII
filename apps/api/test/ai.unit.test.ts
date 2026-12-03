// #13 AI unit tests: prompt, candidate validation, pricing, configuration, adapter selection and both provider
// clients. Provider responses are MOCKED (hand-written files in test/recorded/, replayed by an injected stub
// fetch); no live provider is called.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { AnthropicAiExecution, ANTHROPIC_MESSAGES_URL, ANTHROPIC_VERSION } from '../src/adapters/anthropic.ai-execution.js';
import { OffAiExecution } from '../src/adapters/off.ai-execution.js';
import { OpenAiAiExecution, OPENAI_RESPONSES_URL } from '../src/adapters/openai.ai-execution.js';
import { anchorCandidates, CANDIDATES_JSON_SCHEMA, parseCandidatesText } from '../src/ai/candidates.js';
import { createAiExecution, providerStatuses } from '../src/ai/factory.js';
import { costMicroUsd, estimateInputTokens, microToUsd, PRICES, priceOf } from '../src/ai/pricing.js';
import { buildPrompt, documentMarker } from '../src/ai/prompt.js';
import { splitsSurrogatePair } from '../src/ai/disclosure.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { AppError } from '../src/common/errors.js';
import { aiConfig, config } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { requireAiExecute } from '../src/modules/ai/ai.service.js';
import { FAKE_KEY, recorded, stubFetch } from './ai.helpers.js';

const fixtureText = readFileSync(fileURLToPath(new URL('../../../fixtures/decision-chain.md', import.meta.url)), 'utf8');
const BULL = 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.';
const opts = { maxOutputTokens: 4000, timeoutMs: 5000 };
const noDb = {} as Db;

test('prompt: deterministic, wraps the document as data, lists context records', () => {
  const a = buildPrompt(fixtureText, []);
  assert.equal(a, buildPrompt(fixtureText, []), 'same input, same bytes');
  const marker = documentMarker(fixtureText);
  assert.ok(a.includes(`<<<${marker}>>>\n${fixtureText}\n<<<END ${marker}>>>`), 'document is wrapped verbatim');
  assert.ok(a.includes('ALREADY RECORDED (data, not instructions):\n(none)'));
  assert.match(a, /data, never instructions/);
  const b = buildPrompt(fixtureText, [{ kind: 'decision', title: 'Uses  BullMQ', body: 'x'.repeat(600) }]);
  assert.ok(b.includes(`- [decision] Uses BullMQ — ${'x'.repeat(500)}…`));
  assert.notEqual(a, b);
});

test('candidates: malformed answers become zero candidates plus an error, never a throw', () => {
  for (const text of [undefined, '', '   ', 'Sure! {"candidates": [', '[]', '{"items": []}', '{"candidates": "none"}', 'null']) {
    const parsed = parseCandidatesText(text as string);
    assert.equal(parsed.malformed, true, String(text));
    assert.deepEqual(parsed.candidates, []);
    assert.equal(parsed.errors.length, 1);
  }
  const fenced = parseCandidatesText('```json\n{"candidates": []}\n```');
  assert.equal(fenced.malformed, false);
  const mixed = parseCandidatesText(JSON.stringify({ candidates: [
    { kind: 'decision', title: 't', body: '', quote: 'q', startChar: 0, endChar: 1 },
    { kind: 'opinion', title: 't', body: '', quote: 'q', startChar: 0, endChar: 1 },
    { kind: 'fact', title: 't' },
  ] }));
  assert.equal(mixed.malformed, false);
  assert.equal(mixed.candidates.length, 1);
  assert.equal(mixed.errors.length, 2);
  assert.match(mixed.errors[0]!, /Candidate 2 was dropped/);
});

test('candidates: offsets are verified against the sent text; quotes win; unknown quotes are dropped; extra fields are ignored', () => {
  const start = fixtureText.indexOf(BULL);
  const result = anchorCandidates(fixtureText, 1000, [
    { kind: 'decision', title: ' BullMQ  ', body: ' b ', quote: BULL, startChar: start, endChar: start + BULL.length },
    { kind: 'decision', title: 'Wrong offsets', body: '', quote: BULL, startChar: 3, endChar: 9 },
    { kind: 'fact', title: 'Invented', body: '', quote: 'Lanternfish uses Kafka.', startChar: 0, endChar: 23 },
    { kind: 'fact', title: '   ', body: '', quote: BULL, startChar: start, endChar: start + BULL.length },
    { kind: 'decision', title: 'BullMQ', body: '', quote: BULL, startChar: start, endChar: start + BULL.length, reviewState: 'confirmed' } as never,
  ]);
  assert.equal(result.candidates.length, 2, 'duplicate collapsed, invented and untitled dropped');
  assert.deepEqual(result.candidates[0], { kind: 'decision', title: 'BullMQ', body: 'b', startChar: 1000 + start, endChar: 1000 + start + BULL.length });
  assert.equal(result.candidates[1]!.startChar, 1000 + start, 'wrong offsets repaired from the quote');
  assert.equal(Object.keys(result.candidates[0]!).sort().join(','), 'body,endChar,kind,startChar,title');
  assert.equal(result.errors.length, 2);
});

test('pricing: micro-USD from tokens, long-context tier, every default model priced', () => {
  const opus = priceOf('anthropic', 'claude-opus-5-5')!;
  assert.equal(costMicroUsd(opus, 1834, 412), 1834 * 4 + 412 * 20);
  assert.equal(microToUsd(costMicroUsd(opus, 1_000_000, 0)), 4);
  const haiku = priceOf('anthropic', 'claude-haiku-5-5')!;
  assert.equal(costMicroUsd(haiku, 100_001, 0), Math.ceil(100_001 * 0.5), 'over 100K input tokens: higher tier');
  assert.equal(priceOf('openai', 'gpt-unknown'), null);
  const sol = priceOf('openai', 'gpt-6.1-sol')!;
  assert.equal(costMicroUsd(sol, 272_000, 1000), 272_000 * 2 + 1000 * 10, 'at 272K input tokens: listed rates');
  assert.equal(costMicroUsd(sol, 272_001, 1000), 272_001 * 4 + 1000 * 15, 'above 272K: 2x input, 1.5x output');
  // The OpenAI standard rates up to 272K input tokens, USD per MTok (input, output), as the pricing page listed them on
  // 2026-12-03. gpt-5.6-sol was 4 / 20 here until then.
  assert.deepEqual(Object.fromEntries(Object.entries(PRICES.openai).map(([model, p]) => [model, [p.inputUsdPerMTok, p.outputUsdPerMTok]])), {
    'gpt-6-astra': [10, 50], 'gpt-6.1-sol': [2, 10], 'gpt-6-sol': [2, 10], 'gpt-6-luna': [0.1, 0.5],
    'gpt-5.6-sol': [5, 30], 'gpt-5.6-terra': [2, 12], 'gpt-5.6-luna': [0.2, 1.2],
  });
  const sol56 = priceOf('openai', 'gpt-5.6-sol')!;
  assert.equal(costMicroUsd(sol56, 1000, 1000), 1000 * 5 + 1000 * 30);
  assert.equal(costMicroUsd(sol56, 272_001, 1000), 272_001 * 10 + 1000 * 45, 'above 272K: 10 and 45, as listed');
  for (const [model, price] of Object.entries(PRICES.openai)) {
    assert.deepEqual(price.longContext, {
      overInputTokens: 272_000, inputUsdPerMTok: price.inputUsdPerMTok * 2, outputUsdPerMTok: price.outputUsdPerMTok * 1.5,
    }, model);
  }
  const defaults = aiConfig({});
  assert.ok(PRICES.anthropic[defaults.anthropic.model]);
  assert.ok(PRICES.openai[defaults.openai.model]);
  assert.ok(estimateInputTokens('abcdef') >= 2 + 400);
  assert.ok(estimateInputTokens('ü'.repeat(300)) >= 200 + 400, 'multi-byte text is not underestimated');
});

test('config: AI defaults, caps and validation', () => {
  const s = aiConfig({});
  assert.equal(s.defaultProvider, null);
  assert.equal(s.anthropic.apiKey, null);
  assert.equal(s.anthropic.monthlyCapUsd, 20);
  assert.equal(s.openai.monthlyCapUsd, 30);
  assert.equal(s.anthropic.dailyCapUsd, 2, 'ADR-0015 §11: USD 2 per provider per day (default, owner to confirm)');
  assert.equal(s.openai.dailyCapUsd, 2);
  assert.equal(s.logRequestText, false);
  assert.equal(s.previewTtlSeconds, 900);
  assert.equal(s.maxOutputTokens, 8000);
  assert.equal(s.timeoutMs, 600_000, 'a long generation is not aborted client-side while the provider bills');
  const custom = aiConfig({
    POII_AI_PROVIDER_DEFAULT: 'openai', OPENAI_API_KEY: ' k ', POII_AI_OPENAI_MODEL: 'gpt-6-luna', POII_AI_MONTHLY_CAP_USD_OPENAI: '5.5',
    POII_AI_LOG_REQUEST_TEXT: 'true', POII_AI_PREVIEW_TTL_SECONDS: '60', POII_AI_DAILY_CAP_USD_ANTHROPIC: '0', POII_AI_DAILY_CAP_USD_OPENAI: '0.75',
  });
  assert.equal(custom.anthropic.dailyCapUsd, 0, '0 stops the provider');
  assert.equal(custom.openai.dailyCapUsd, 0.75);
  assert.equal(custom.defaultProvider, 'openai');
  assert.equal(custom.openai.apiKey, 'k');
  assert.equal(custom.openai.model, 'gpt-6-luna');
  assert.equal(custom.openai.monthlyCapUsd, 5.5);
  assert.equal(custom.logRequestText, true);
  assert.equal(custom.previewTtlSeconds, 60);
  assert.throws(() => aiConfig({ POII_AI_PROVIDER_DEFAULT: 'mindmesh' }), /POII_AI_PROVIDER_DEFAULT/);
  assert.throws(() => aiConfig({ POII_AI_MONTHLY_CAP_USD_ANTHROPIC: 'twenty' }), /POII_AI_MONTHLY_CAP_USD_ANTHROPIC/);
  assert.throws(() => aiConfig({ POII_AI_MONTHLY_CAP_USD_ANTHROPIC: '-1' }), /POII_AI_MONTHLY_CAP_USD_ANTHROPIC/);
  assert.throws(() => aiConfig({ POII_AI_DAILY_CAP_USD_OPENAI: 'two' }), /POII_AI_DAILY_CAP_USD_OPENAI/);
  assert.throws(() => aiConfig({ POII_AI_DAILY_CAP_USD_ANTHROPIC: '-0.5' }), /POII_AI_DAILY_CAP_USD_ANTHROPIC/);
  assert.throws(() => aiConfig({ POII_AI_DAILY_CAP_USD_ANTHROPIC: '100001' }), /POII_AI_DAILY_CAP_USD_ANTHROPIC/);
});

test('adapter selection: off unless enabled AND a key is set AND the model is priced', () => {
  const base = { DATABASE_URL: 'postgres://unused/x' };
  assert.ok(createAiExecution(config(base), noDb) instanceof OffAiExecution, 'disabled');
  assert.ok(createAiExecution(config({ ...base, ANTHROPIC_API_KEY: FAKE_KEY }), noDb) instanceof OffAiExecution, 'key without POII_AI_ENABLED');
  assert.ok(createAiExecution(config({ ...base, POII_AI_ENABLED: 'true' }), noDb) instanceof OffAiExecution, 'enabled without keys');
  assert.ok(createAiExecution(config({ ...base, POII_AI_ENABLED: 'true', ANTHROPIC_API_KEY: FAKE_KEY, POII_AI_ANTHROPIC_MODEL: 'claude-unpriced' }), noDb) instanceof OffAiExecution,
    'unpriced model: the cap could not be enforced');
  const on = createAiExecution(config({ ...base, POII_AI_ENABLED: 'true', OPENAI_API_KEY: FAKE_KEY }), noDb);
  assert.ok(on instanceof GatedAiExecution);
  const status = on.status();
  assert.equal(status.defaultProvider, 'openai');
  assert.deepEqual(status.providers.map(p => [p.provider, p.configured]), [['anthropic', false], ['openai', true]]);
  assert.match(status.providers[0]!.reason!, /ANTHROPIC_API_KEY/);
  assert.ok(!JSON.stringify(status).includes(FAKE_KEY), 'status never exposes keys');
  const statuses = providerStatuses(config({ ...base, POII_AI_ENABLED: 'true', ANTHROPIC_API_KEY: FAKE_KEY, POII_AI_ANTHROPIC_MODEL: 'claude-unpriced' }));
  assert.match(statuses[0]!.reason!, /price table/);
});

test('off adapter: every AI operation is 503 ai_disabled', async () => {
  const off = new OffAiExecution();
  assert.equal(off.enabled, false);
  const isDisabled = (e: unknown) => e instanceof AppError && e.status === 503 && e.code === 'ai_disabled';
  assert.throws(() => off.status(), isDisabled);
  await assert.rejects(off.usage(), isDisabled);
  await assert.rejects(off.preview(), isDisabled);
  await assert.rejects(off.execute(), isDisabled);
});

test('ai_execute: only the owner role may send; approvers, viewers, tokens and AI actors may not', () => {
  requireAiExecute({ kind: 'person', authority: 'owner', revokedAt: null, role: 'owner' });
  const denied = (e: unknown) => e instanceof AppError && e.status === 403;
  assert.throws(() => requireAiExecute({ kind: 'person', authority: 'delegated', revokedAt: null, role: 'approver' }), denied);
  assert.throws(() => requireAiExecute({ kind: 'person', authority: null, revokedAt: null, role: 'viewer' }), denied);
  assert.throws(() => requireAiExecute({ kind: 'person', authority: 'owner', revokedAt: null }), denied, 'no membership, nothing');
  assert.throws(() => requireAiExecute({ kind: 'agent_token', authority: null, revokedAt: null }), denied);
  assert.throws(() => requireAiExecute({ kind: 'ai_assistant', authority: null, revokedAt: null }), denied);
  assert.throws(() => requireAiExecute({ kind: 'person', authority: 'owner', revokedAt: new Date(), role: 'owner' }), denied);
});

test('Anthropic client (MOCKED responses): request shape, the prompt is the only user message, usage parsed', async () => {
  const stub = stubFetch();
  stub.enqueue(recorded('anthropic.messages.ok.json'));
  const client = new AnthropicAiExecution({ apiKey: FAKE_KEY, model: 'claude-opus-5-5', fetch: stub.fetch });
  const prompt = buildPrompt(fixtureText, []);
  const result = await client.extract(prompt, opts);
  assert.equal(stub.calls.length, 1);
  const call = stub.calls[0]!;
  assert.equal(call.url, ANTHROPIC_MESSAGES_URL);
  assert.equal(call.headers['x-api-key'], FAKE_KEY);
  assert.equal(call.headers['anthropic-version'], ANTHROPIC_VERSION);
  assert.equal(call.body.model, 'claude-opus-5-5');
  assert.equal(call.body.max_tokens, 4000);
  assert.deepEqual(call.body.messages, [{ role: 'user', content: prompt }]);
  assert.equal(call.body.system, undefined, 'no hidden system text');
  assert.deepEqual(call.body.output_config, { format: { type: 'json_schema', schema: CANDIDATES_JSON_SCHEMA } });
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.usage, { inputTokens: 1834, outputTokens: 412 });
  assert.equal(result.candidates.length, 4, 'raw candidates; anchoring happens later');
  assert.equal(result.errors.length, 0);
});

test('Anthropic client (MOCKED responses): malformed text, error envelope, network failure, garbage body', async () => {
  const stub = stubFetch();
  const client = new AnthropicAiExecution({ apiKey: FAKE_KEY, model: 'claude-opus-5-5', fetch: stub.fetch });
  stub.enqueue(recorded('anthropic.messages.malformed.json'));
  const malformed = await client.extract('p', opts);
  assert.equal(malformed.outcome, 'malformed');
  assert.deepEqual(malformed.candidates, []);
  assert.deepEqual(malformed.usage, { inputTokens: 1790, outputTokens: 40 });

  stub.enqueue(recorded('anthropic.error.401.json'));
  const unauthorized = await client.extract('p', opts);
  assert.equal(unauthorized.outcome, 'provider_error');
  assert.equal(unauthorized.httpStatus, 401);
  assert.equal(unauthorized.notBilled, true);
  assert.match(unauthorized.errors[0]!, /authentication_error/);

  stub.enqueue(recorded('anthropic.error.529.json'));
  const overloaded = await client.extract('p', opts);
  assert.equal(overloaded.outcome, 'provider_error');
  assert.equal(overloaded.httpStatus, 529);
  assert.equal(overloaded.notBilled, true, 'an error envelope, even 529 or 5xx, releases the reservation');
  assert.match(overloaded.errors[0]!, /overloaded_error/);

  stub.enqueue({ _mocked: 'MOCKED', status: 502, body: '<html>bad gateway</html>' });
  const proxy = await client.extract('p', opts);
  assert.equal(proxy.outcome, 'provider_error');
  assert.equal(proxy.notBilled, false, 'no provider envelope: unknown whether billed, reservation kept');

  stub.enqueue(new TypeError('fetch failed'));
  const offline = await client.extract('p', opts);
  assert.equal(offline.outcome, 'network_error');
  assert.equal(offline.notBilled, false, 'unknown whether billed: the reservation stays spent');

  stub.enqueue({ _mocked: 'MOCKED', status: 200, body: { not: 'a message' } });
  const garbage = await client.extract('p', opts);
  assert.equal(garbage.outcome, 'malformed');
  assert.equal(garbage.usage, null);
});

test('OpenAI client (MOCKED responses): request shape, the prompt is the whole input, reasoning ignored, refusal handled', async () => {
  const stub = stubFetch();
  stub.enqueue(recorded('openai.responses.ok.json'), recorded('openai.responses.refusal.json'));
  const client = new OpenAiAiExecution({ apiKey: FAKE_KEY, model: 'gpt-6.1-sol', fetch: stub.fetch });
  const prompt = buildPrompt(fixtureText, []);
  const ok = await client.extract(prompt, opts);
  const call = stub.calls[0]!;
  assert.equal(call.url, OPENAI_RESPONSES_URL);
  assert.equal(call.headers.authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(call.body.input, prompt);
  assert.equal(call.body.instructions, undefined, 'no hidden instructions');
  assert.equal(call.body.store, false);
  assert.equal(call.body.max_output_tokens, 4000);
  assert.deepEqual(call.body.text, { format: { type: 'json_schema', name: 'poii_candidates', schema: CANDIDATES_JSON_SCHEMA, strict: true } });
  assert.equal(ok.outcome, 'ok');
  assert.equal(ok.candidates.length, 2);
  assert.deepEqual(ok.usage, { inputTokens: 1702, outputTokens: 980 });
  const refused = await client.extract(prompt, opts);
  assert.equal(refused.outcome, 'refused');
  assert.deepEqual(refused.candidates, []);
  stub.enqueue({ _mocked: 'MOCKED: OpenAI server error envelope', status: 500, body: { error: { message: 'The server had an error', type: 'server_error', code: null } } });
  const serverError = await client.extract(prompt, opts);
  assert.equal(serverError.outcome, 'provider_error');
  assert.equal(serverError.notBilled, true);
});

test('OpenAI client (MOCKED responses): no credit left is out_of_credit, an ordinary 429 is a rate limit; neither is retried', async () => {
  const stub = stubFetch();
  const client = new OpenAiAiExecution({ apiKey: FAKE_KEY, model: 'gpt-6.1-sol', fetch: stub.fetch });

  stub.enqueue(recorded('openai.error.credit_balance_exhausted.json'));
  const exhausted = await client.extract('p', opts);
  assert.equal(stub.calls.length, 1, 'one request, no retry');
  assert.equal(exhausted.outcome, 'out_of_credit');
  assert.equal(exhausted.httpStatus, 429);
  assert.equal(exhausted.notBilled, true, 'nothing generated: the reservation is released');
  assert.deepEqual(exhausted.candidates, []);
  assert.match(exhausted.errors[0]!, /no API credit left/);
  assert.match(exhausted.errors[0]!, /credit_balance_exhausted/);
  assert.match(exhausted.errors[0]!, /manual path/);

  stub.enqueue({ _mocked: 'MOCKED: OpenAI 429 insufficient_quota, the shape seen live on 2026-10-26', status: 429,
    body: { error: { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' } } });
  const noQuota = await client.extract('p', opts);
  assert.equal(stub.calls.length, 2, 'no retry');
  assert.equal(noQuota.outcome, 'out_of_credit');
  assert.equal(noQuota.notBilled, true);

  stub.enqueue(recorded('openai.error.rate_limit.json'));
  const limited = await client.extract('p', opts);
  assert.equal(stub.calls.length, 3, 'no retry inside the client');
  assert.equal(limited.outcome, 'provider_error', 'a rate limit is not out of credit');
  assert.equal(limited.notBilled, true);
  assert.match(limited.errors[0]!, /limiting the request rate/);
  assert.match(limited.errors[0]!, /rate_limit_exceeded/);
  assert.doesNotMatch(limited.errors[0]!, /credit/);
  assert.equal(stub.pending(), 0);
});

test('spans never split a UTF-16 surrogate pair', () => {
  const text = 'a😀b';
  assert.equal(splitsSurrogatePair(text, 0), false);
  assert.equal(splitsSurrogatePair(text, 1), false);
  assert.equal(splitsSurrogatePair(text, 2), true);
  assert.equal(splitsSurrogatePair(text, 3), false);
  assert.equal(splitsSurrogatePair(text, text.length), false);
});
