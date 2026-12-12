// ADR-0018 §6 (release one, step 7): reused results, through the real HTTP API and a freshly migrated PostgreSQL database.
// A second request for exactly the same text, model, output limit and instructions is offered the stored answer; using it
// sends nothing, reserves nothing, adds no ledger row and uses no cap, in "Ask every time" (execute with `reuse: true`)
// and under a consent (run, which prefers it). "Run again" calls the provider and replaces it. Never-send, deletion,
// rejected suggestions, what is stored, workspaces and expiry are each covered.
// MOCKED: every provider response is a hand-written file from test/recorded/ (some with their candidates or stop reason
// changed here), replayed by a stub fetch injected into the provider clients; no live provider is called and the keys
// are fake. Everything else is real: HTTP, NestJS, Drizzle, PostgreSQL, disclosure, the caps, the ledger and the audit log.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AiConsentDetail, AiConsentView, AiExecuteResponse, AiPreviewRequest, AiPreviewResponse, AiUsageResponse, CreateSourceRequest, RecordDetail,
  SourceView,
} from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { ANSWER_FORMAT_SHA256, resultKey, RESULT_SCHEME_TAG } from '../src/ai/result-cache.js';
import { AI_RESULT_KEEP_DAYS } from '../src/ai/settings.js';
import type { RequestContext } from '../src/common/request-context.js';
import { newId, sha256Hex } from '../src/common/util.js';
import type { Settings } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import { actor, workspace, workspaceMember } from '../src/db/schema/index.js';
import { AiResultExpiry } from '../src/modules/ai/ai-result-expiry.service.js';
import { AiService } from '../src/modules/ai/ai.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { FAKE_KEY, recorded, startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { client, createFreshDatabase, fixture, nonce, skipIntegration, span, type Client, type TestApi } from './helpers.js';

const BULL = 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.';
const MODEL = 'claude-opus-5-5';
const ENV = { POII_AI_PROVIDER_DEFAULT: 'anthropic', POII_AI_ANTHROPIC_MODEL: MODEL, POII_AI_OPENAI_MODEL: 'gpt-6.1-sol' };
const DAY_MS = 24 * 60 * 60 * 1000;

/** The recorded Anthropic answer with its candidates replaced (MOCKED). */
function answerWith(candidates: Array<Record<string, unknown>>): Recorded {
  const ok = recorded('anthropic.messages.ok.json');
  const body = structuredClone(ok.body) as { content: Array<{ type: string; text?: string }> };
  body.content = body.content.map(part => (part.type === 'text' ? { ...part, text: JSON.stringify({ candidates }) } : part));
  return { ...ok, _mocked: `${ok._mocked} Candidates replaced by the test.`, body };
}
/** The recorded Anthropic answer with another stop reason (MOCKED). */
function stoppedWith(stop: string, from = recorded('anthropic.messages.ok.json')): Recorded {
  return { ...from, _mocked: `${from._mocked} Stop reason ${stop} set by the test.`, body: { ...(from.body as Record<string, unknown>), stop_reason: stop } };
}

describe('ADR-0018 §6 the result key', () => {
  const base = { task: 'find_decisions', provider: 'anthropic', model: MODEL, maxOutputTokens: 8000, instructionsVersion: 1, promptSha256: sha256Hex('x') } as const;

  test('is exact: the same parts give the same key; another task, provider, model, output limit, instructions version or text never match', () => {
    assert.equal(resultKey(base), resultKey({ ...base }));
    assert.match(resultKey(base), /^[0-9a-f]{64}$/);
    const others = [
      resultKey({ ...base, provider: 'openai' }),
      resultKey({ ...base, model: 'claude-sonnet-5-5' }),
      resultKey({ ...base, maxOutputTokens: 4000 }),
      resultKey({ ...base, instructionsVersion: 2 }),
      resultKey({ ...base, promptSha256: sha256Hex('x ') }),
      resultKey({ ...base, promptSha256: sha256Hex('X') }),
    ];
    assert.equal(new Set([resultKey(base), ...others]).size, others.length + 1, 'every part changes the key; no normalisation');
    assert.equal(RESULT_SCHEME_TAG, 'poii.ai.result.v1');
    assert.match(ANSWER_FORMAT_SHA256, /^[0-9a-f]{64}$/);
  });
});

describe('ADR-0018 §6 reused results (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  const run = nonce();
  const build = (settings: Settings, db: Db) => {
    const statuses = providerStatuses(settings);
    const registrations = buildRegistrations(settings, statuses, (provider, model) => provider === 'anthropic'
      ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch })
      : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch }));
    return new GatedAiExecution(db, settings, registrations, statuses);
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startAiApi(fresh.url, build, ENV);
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  const sql = (text: string, params: unknown[] = []) => api.db.pool.query(text, params);
  const count = async (text: string, params: unknown[] = []) => Number((await sql(text, params)).rows[0].n);
  const usageRows = () => count('SELECT count(*)::int AS n FROM ai_usage');
  const resultsOfSource = async (sourceId: string): Promise<string[]> =>
    (await sql('SELECT DISTINCT result_id FROM ai_result_input WHERE source_id = $1', [sourceId])).rows.map(r => r.result_id as string);
  const exists = async (resultId: string) => (await count('SELECT count(*)::int AS n FROM ai_result WHERE id = $1', [resultId])) === 1;

  async function paste(title: string, content: string, aiAllowed = true) {
    const r = await c.post('/v1/sources', { title, kind: 'paste', content, aiAllowed });
    assert.ok(r.status === 201 || r.status === 200, JSON.stringify(r.body));
    return { ...SourceView.parse(r.body), content };
  }
  async function preview(body: Record<string, unknown>) {
    const r = await c.post('/v1/ai/preview', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return AiPreviewResponse.parse(r.body);
  }
  async function execute(body: Record<string, unknown>) {
    const r = await c.post('/v1/ai/execute', body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiExecuteResponse.parse(r.body);
  }
  /** Previews and sends to the provider (MOCKED answer), so a stored result exists for this request. */
  async function made(body: Record<string, unknown>, answer: Recorded = recorded('anthropic.messages.ok.json')) {
    const pv = await preview(body);
    stub.enqueue(answer);
    const ex = await execute({ previewId: pv.previewId });
    assert.equal(stub.pending(), 0);
    assert.ok(ex.storedResultId, 'a complete answer is stored');
    return { pv, ex, resultId: ex.storedResultId! };
  }

  test('a second preview on the same text, model and instructions is a hit; using it calls no provider, adds no ledger row and uses no cap', async () => {
    const src = await paste(`Reuse chain ${run}`, fixture('decision-chain', `${run}-hit`));
    const first = await preview({ sourceId: src.id });
    assert.equal(first.reuse, null, 'nothing stored yet');
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const ex = await execute({ previewId: first.previewId });
    assert.equal(ex.outcome, 'ok');
    assert.equal(ex.records.length, 3);
    assert.equal(ex.reuse, null);
    assert.ok(ex.storedResultId);
    const inputs = (await sql('SELECT kind, source_id, revision_id, start_char, end_char FROM ai_result_input WHERE result_id = $1', [ex.storedResultId])).rows;
    assert.deepEqual(inputs, [{ kind: 'revision', source_id: src.id, revision_id: first.revisionId, start_char: 0, end_char: src.content.length }]);
    const stored = (await sql('SELECT key, prompt_sha256, model, max_output_tokens, instructions_version FROM ai_result WHERE id = $1', [ex.storedResultId])).rows[0];
    assert.equal(stored.key, resultKey({
      task: 'find_decisions', provider: 'anthropic', model: MODEL, maxOutputTokens: first.maxOutputTokens, instructionsVersion: 1, promptSha256: first.promptSha256,
    }));

    const calls = stub.calls.length;
    const ledger = await usageRows();
    const usageBefore = AiUsageResponse.parse((await c.get('/v1/ai/usage')).body).providers.find(p => p.provider === 'anthropic')!;
    const second = await preview({ sourceId: src.id });
    assert.equal(second.promptSha256, first.promptSha256);
    assert.ok(second.reuse, 'the stored result is offered');
    const offer = second.reuse!;
    assert.equal(offer.resultId, ex.storedResultId);
    assert.deepEqual([offer.provider, offer.model, offer.tier, offer.task], ['anthropic', MODEL, 'mid', 'find_decisions']);
    assert.equal(offer.costThenUsd, ex.usage.costUsd, 'what it cost then');
    assert.equal(offer.costBasis, 'reported');
    assert.equal(offer.reuseCostUsd, 0, 'using it costs nothing');
    assert.equal(offer.candidateCount, 4, 'the answer as the provider returned it, before anchoring');
    assert.equal(offer.madeWithPreviewId, first.previewId);
    assert.equal(Date.parse(offer.expiresAt) - Date.parse(offer.madeAt), AI_RESULT_KEEP_DAYS * DAY_MS);
    assert.equal(AiPreviewResponse.parse((await c.get(`/v1/ai/previews/${second.previewId}`)).body).reuse?.resultId, offer.resultId);

    const reused = await execute({ previewId: second.previewId, reuse: true });
    assert.equal(stub.calls.length, calls, 'no provider call');
    assert.equal(await usageRows(), ledger, 'no ai_usage row');
    const usageAfter = AiUsageResponse.parse((await c.get('/v1/ai/usage')).body).providers.find(p => p.provider === 'anthropic')!;
    assert.deepEqual(usageAfter, usageBefore, 'no cap used: the month and the day are unchanged');
    assert.equal(reused.outcome, 'ok');
    assert.equal(reused.cost, null);
    assert.deepEqual(reused.usage, { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reservedUsd: 0, costUsd: 0, reconciled: false });
    assert.equal(reused.reuse?.resultId, ex.storedResultId);
    assert.equal(reused.reuse?.leftOutRejected, 0);
    assert.equal(reused.storedResultId, ex.storedResultId);
    assert.deepEqual([reused.consentMode, reused.consentId], ['every_request', null]);
    assert.equal(reused.records.length, 3, 'made again as candidates, as for a call');
    for (const rec of reused.records) {
      assert.deepEqual([rec.reviewState, rec.statementMode, rec.statedRole, rec.statedByDisplayName], ['candidate', 'ai_extracted', 'assistant', `Anthropic ${MODEL}`]);
      const detail = RecordDetail.parse((await c.get(`/v1/records/${rec.id}`)).body);
      assert.equal(detail.approvals.length, 0, 'never confirmed');
      assert.equal(detail.evidence[0]!.sourceId, src.id);
    }
    const note = (await sql('SELECT note FROM record_version WHERE record_id = $1', [reused.records[0]!.id])).rows[0].note as string;
    assert.ok(note.includes(`stored result ${ex.storedResultId}`) && note.includes(`answered ${offer.madeAt}`), note);
    const audits = (await sql(`SELECT details FROM audit_event WHERE action = 'ai.result_reused' AND details->>'previewId' = $1`, [second.previewId])).rows;
    assert.equal(audits.length, 1);
    assert.deepEqual([audits[0].details.resultId, audits[0].details.costUsd, audits[0].details.madeWithPreviewId], [ex.storedResultId, 0, first.previewId]);
    assert.ok(!JSON.stringify(audits).includes('Lanternfish'), 'the audit keeps ids and hashes, never text');
    assert.equal((await c.get(`/v1/ai/sent/${second.previewId}`)).status, 404, 'nothing was sent with the reused preview');
    assert.equal((await c.get(`/v1/ai/sent/${offer.madeWithPreviewId}`)).status, 200, 'what was sent when it was made');
    assert.equal((await c.post('/v1/ai/execute', { previewId: second.previewId, reuse: true })).body.error, 'preview_used', 'single use');

    // The preview binding stays: a reuse proves the sha256 like a send.
    const third = await preview({ sourceId: src.id });
    await sql('UPDATE ai_preview SET prompt_sha256 = $1 WHERE id = $2', [sha256Hex('tampered'), third.previewId]);
    assert.equal((await c.post('/v1/ai/execute', { previewId: third.previewId, reuse: true })).body.error, 'preview_stale');
    assert.equal(stub.calls.length, calls);
  });

  test('another model, output limit or instructions version never matches', async () => {
    const src = await paste(`Reuse other ${run}`, fixture('decision-chain', `${run}-other`));
    const { pv } = await made({ sourceId: src.id });
    assert.ok((await preview({ sourceId: src.id })).reuse, 'the same request is a hit');
    const small = await preview({ sourceId: src.id, tier: 'small' });
    assert.notEqual(small.model, pv.model);
    assert.equal(small.reuse, null, 'another model never matches');
    const openai = await preview({ sourceId: src.id, provider: 'openai' });
    assert.equal(openai.reuse, null, 'another provider never matches');
    // The same database, another output limit.
    const limited = await startAiApi(fresh.url, build, { ...ENV, POII_AI_MAX_OUTPUT_TOKENS: '4000' });
    try {
      const r = await client(limited.base).post('/v1/ai/preview', { sourceId: src.id });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const other = AiPreviewResponse.parse(r.body);
      assert.equal(other.promptSha256, pv.promptSha256, 'the same text');
      assert.equal(other.maxOutputTokens, 4000);
      assert.equal(other.reuse, null, 'another output limit never matches');
    } finally {
      await limited.close();
    }
    // Another instructions version: the stored key names version 1; the same request at version 2 is another key.
    const key = (await sql('SELECT key FROM ai_result WHERE preview_id = $1', [pv.previewId])).rows[0].key;
    const parts = { task: 'find_decisions', provider: 'anthropic', model: MODEL, maxOutputTokens: pv.maxOutputTokens, promptSha256: pv.promptSha256 } as const;
    assert.equal(key, resultKey({ ...parts, instructionsVersion: 1 }));
    assert.notEqual(key, resultKey({ ...parts, instructionsVersion: 2 }));
  });

  test('"Run again" calls the provider at the usual price and replaces the entry; a failed run again keeps it', async () => {
    const src = await paste(`Reuse again ${run}`, fixture('decision-chain', `${run}-again`));
    const { resultId } = await made({ sourceId: src.id });
    const pv = await preview({ sourceId: src.id });
    assert.equal(pv.reuse?.resultId, resultId);
    const ledger = await usageRows();
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const again = await execute({ previewId: pv.previewId, reuse: false });
    assert.equal(stub.pending(), 0, 'the provider was called');
    assert.equal(await usageRows(), ledger + 1, 'and counted');
    assert.ok(again.cost && again.cost.callUsd > 0);
    assert.equal(again.reuse, null);
    assert.ok(again.storedResultId && again.storedResultId !== resultId);
    assert.equal(await exists(resultId), false, 'the old entry is replaced');
    assert.deepEqual(await resultsOfSource(src.id), [again.storedResultId]);
    const executed = (await sql(`SELECT details FROM audit_event WHERE action = 'ai.executed' AND details->>'previewId' = $1`, [pv.previewId])).rows[0];
    assert.equal(executed.details.storedResultId, again.storedResultId);

    // Left out, `reuse` sends as before.
    const pv2 = await preview({ sourceId: src.id });
    assert.equal(pv2.reuse?.resultId, again.storedResultId);
    stub.enqueue(recorded('anthropic.messages.malformed.json'));
    const failed = await execute({ previewId: pv2.previewId });
    assert.equal(failed.outcome, 'malformed');
    assert.equal(failed.storedResultId, null);
    assert.equal(await exists(again.storedResultId!), true, 'a failed run again keeps the stored result');
  });

  test('only complete answers are stored: never malformed, refused, stopped early, truncated or a provider error', async () => {
    const src = await paste(`Reuse failures ${run}`, fixture('decision-chain', `${run}-fail`));
    const failures: Array<[Recorded | Error, string]> = [
      [recorded('anthropic.messages.malformed.json'), 'malformed'],
      [stoppedWith('refusal'), 'refused'],
      [stoppedWith('max_tokens'), 'ok'],
      [stoppedWith('max_tokens', recorded('anthropic.messages.malformed.json')), 'truncated'],
      [recorded('anthropic.error.529.json'), 'provider_error'],
      [new Error('MOCKED: connection reset'), 'network_error'],
    ];
    for (const [answer, outcome] of failures) {
      const pv = await preview({ sourceId: src.id });
      assert.equal(pv.reuse, null);
      stub.enqueue(answer);
      const ex = await execute({ previewId: pv.previewId });
      assert.equal(ex.outcome, outcome);
      assert.equal(ex.storedResultId, null, `${outcome} is not stored`);
      assert.deepEqual(await resultsOfSource(src.id), []);
    }
    const { resultId } = await made({ sourceId: src.id });
    assert.deepEqual(await resultsOfSource(src.id), [resultId], 'a complete answer is');
    const stored = (await sql('SELECT result FROM ai_result WHERE id = $1', [resultId])).rows[0].result;
    assert.equal(stored.candidates.length, 4, 'as the provider returned it, the dropped quote included, so anchoring again works');
    assert.ok(stored.candidates.every((k: Record<string, unknown>) => typeof k.quote === 'string'));
  });

  test('a candidate with a control character is dropped, the others are made, and the answer is still kept for reuse', async () => {
    const src = await paste(`Reuse control ${run}`, fixture('decision-chain', `${run}-control`));
    const ok = { kind: 'decision', title: `Uses BullMQ ${run}`, body: 'First line.\n\tSecond line.', quote: BULL, ...span(src.content, BULL) };
    // Before this check, U+0000 in a title made execute fail with 500 after the call was paid, and nothing was kept.
    const { ex, resultId } = await made({ sourceId: src.id }, answerWith([
      ok,
      { ...ok, title: 'Nul\u0000title' },
      { ...ok, title: 'Nul body', body: 'a\u0000b' },
      { ...ok, title: 'Nul quote', quote: `${BULL}\u0000` },
      { ...ok, title: 'Bell\u0007title' },
      { ...ok, title: 'Escape body', body: 'red \u001b[31m' },
    ]));
    assert.equal(ex.outcome, 'ok');
    assert.deepEqual(ex.records.map(r => r.title), [`Uses BullMQ ${run}`]);
    assert.equal(ex.errors.filter(e => e.endsWith('holds U+0000.')).length, 3, JSON.stringify(ex.errors));
    assert.equal(ex.errors.filter(e => e.endsWith('holds a control character.')).length, 2, JSON.stringify(ex.errors));
    assert.equal((await sql('SELECT body FROM record WHERE id = $1', [ex.records[0]!.id])).rows[0].body, 'First line.\n\tSecond line.');
    const stored = (await sql('SELECT result FROM ai_result WHERE id = $1', [resultId])).rows[0].result;
    assert.equal(stored.candidates.length, 3, 'kept as read: the candidates holding U+0000 were dropped when the answer was read');

    // Asked again: the kept answer is used, with no provider call, and checked again.
    const again = await preview({ sourceId: src.id });
    assert.equal(again.reuse?.resultId, resultId);
    const calls = stub.calls.length;
    const reused = await execute({ previewId: again.previewId, reuse: true });
    assert.equal(stub.calls.length, calls, 'no provider call');
    assert.deepEqual(reused.records.map(r => r.title), [`Uses BullMQ ${run}`]);
    assert.equal(reused.errors.filter(e => e.endsWith('holds a control character.')).length, 2, JSON.stringify(reused.errors));
  });

  test('a hit works under a consent (run): used by default, and `reuse: false` runs again', async () => {
    const src = await paste(`Reuse consent ${run}`, fixture('decision-chain', `${run}-consent`));
    const granted = await c.post('/v1/ai/consents', {
      mode: 'once', subject: { kind: 'source', id: src.id }, provider: 'anthropic', tasks: [{ task: 'find_decisions', tier: 'mid' }],
    });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    const consent = AiConsentView.parse(granted.body);
    const runOnce = async (extra: Record<string, unknown> = {}) => {
      const r = await c.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id, ...extra });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return AiExecuteResponse.parse(r.body);
    };
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const first = await runOnce();
    assert.equal(stub.pending(), 0);
    assert.equal(first.reuse, null);
    assert.ok(first.storedResultId);
    const calls = stub.calls.length;
    const ledger = await usageRows();
    const spent = AiConsentDetail.parse((await c.get(`/v1/ai/consents/${consent.id}`)).body);

    const second = await runOnce();
    assert.equal(stub.calls.length, calls, 'no provider call');
    assert.equal(await usageRows(), ledger, 'no ledger row');
    assert.equal(second.reuse?.resultId, first.storedResultId);
    assert.deepEqual([second.consentMode, second.consentId, second.cost], ['once', consent.id, null]);
    assert.equal(second.records.length, 3);
    const after = AiConsentDetail.parse((await c.get(`/v1/ai/consents/${consent.id}`)).body);
    assert.deepEqual([after.spentUsd, after.calls, after.uses.length], [spent.spentUsd, spent.calls, spent.uses.length], 'the consent spent nothing more');
    const audit = (await sql(`SELECT details FROM audit_event WHERE action = 'ai.result_reused' AND details->>'previewId' = $1`, [second.previewId])).rows[0];
    assert.deepEqual([audit.details.consentId, audit.details.consentMode], [consent.id, 'once']);

    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const third = await runOnce({ reuse: false });
    assert.equal(stub.pending(), 0, 'run again calls the provider');
    assert.equal(third.reuse, null);
    assert.ok(third.storedResultId && third.storedResultId !== first.storedResultId);
    assert.equal(await exists(first.storedResultId!), false);

    // A withdrawn consent stops a reuse too.
    assert.equal((await c.del(`/v1/ai/consents/${consent.id}`)).status, 204);
    const refused = await c.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id });
    assert.equal(refused.body.error, 'consent_required');
    assert.equal(stub.calls.length, calls + 1);
  });

  test('409 reuse_unavailable when the stored result went after the preview: nothing sent, and the preview can still be sent', async () => {
    const src = await paste(`Reuse gone ${run}`, fixture('decision-chain', `${run}-gone`));
    const { resultId } = await made({ sourceId: src.id });
    const pv = await preview({ sourceId: src.id });
    assert.equal(pv.reuse?.resultId, resultId);
    await sql('DELETE FROM ai_result WHERE id = $1', [resultId]);
    const calls = stub.calls.length;
    const refused = await c.post('/v1/ai/execute', { previewId: pv.previewId, reuse: true });
    assert.deepEqual([refused.status, refused.body.error], [409, 'reuse_unavailable']);
    assert.equal(stub.calls.length, calls);
    assert.equal(AiPreviewResponse.parse((await c.get(`/v1/ai/previews/${pv.previewId}`)).body).reuse, null);
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    assert.ok((await execute({ previewId: pv.previewId })).storedResultId, 'the preview was not used up');
  });

  test('never-send: marking a source never send to AI deletes its stored results; the next preview is refused and the text is gone', async () => {
    const marker = `zqreuse${run.replace(/[^a-z0-9]/g, '')}sealed`;
    const line = `The ${marker} terms stay private.`;
    const src = await paste(`Reuse guarded ${run}`, `Guarded notes ${run}\n${BULL}\n${line}\n`);
    const { resultId } = await made({ sourceId: src.id }, answerWith([
      { kind: 'decision', title: 'BullMQ for release one', body: '', quote: BULL, startChar: 0, endChar: 0 },
      { kind: 'fact', title: `Terms ${marker}`, body: `About ${marker}`, quote: line, startChar: 0, endChar: 0 },
    ]));
    assert.equal(await count(`SELECT count(*)::int AS n FROM ai_result WHERE result::text LIKE $1`, [`%${marker}%`]), 1, 'the answer quotes the text');
    const offered = await preview({ sourceId: src.id });
    assert.equal(offered.reuse?.resultId, resultId);
    const calls = stub.calls.length;

    assert.equal((await c.patch(`/v1/sources/${src.id}`, { aiAllowed: false })).status, 200);
    assert.equal(await exists(resultId), false, 'deleted in the same transaction');
    assert.deepEqual(await resultsOfSource(src.id), []);
    assert.equal(await count(`SELECT count(*)::int AS n FROM ai_result WHERE result::text LIKE $1`, [`%${marker}%`]), 0, 'no stored entry holds the text');
    const refused = await c.post('/v1/ai/preview', { sourceId: src.id });
    assert.deepEqual([refused.status, refused.body.error], [409, 'ai_not_allowed']);
    const reuseRefused = await c.post('/v1/ai/execute', { previewId: offered.previewId, reuse: true });
    assert.equal(reuseRefused.body.error, 'ai_not_allowed', 'a never-send source never receives a stored result');
    assert.equal(stub.calls.length, calls, 'nothing was sent after the change');
    assert.ok(!JSON.stringify(stub.calls.slice(calls)).includes(marker));
    assert.equal(await count('SELECT count(*)::int AS n FROM record WHERE title LIKE $1', [`%${marker}%`]), 1, 'only the candidate from the call itself');

    // Allowing it again brings none back.
    assert.equal((await c.patch(`/v1/sources/${src.id}`, { aiAllowed: true })).status, 200);
    assert.equal((await preview({ sourceId: src.id })).reuse, null);
  });

  test('never-send through an arrival (tightenNeverSend) deletes the stored results too', async () => {
    const content = fixture('decision-chain', `${run}-arrival`);
    const src = await paste(`Reuse arrival ${run}`, content);
    const { resultId } = await made({ sourceId: src.id });
    const again = await paste(`Reuse arrival again ${run}`, content, false);
    assert.equal(again.id, src.id, 'the same content arrived again, never send to AI');
    assert.equal(again.aiAllowed, false);
    assert.equal(await exists(resultId), false);
  });

  test('the strictest setting wins: a stored result used for another source goes when that source becomes never-send', async () => {
    const shared = `Shared paragraph ${run}\n${BULL}\nNothing else is decided.\n`;
    const one = await paste(`Reuse first ${run}`, `First notes ${run}\n${shared}`);
    const two = await paste(`Reuse second ${run}`, `Second notes, longer ${run}\n${shared}`);
    const spanOne = span(one.content, shared);
    const spanTwo = span(two.content, shared);
    const { resultId } = await made({ sourceId: one.id, ...spanOne });
    const pv = await preview({ sourceId: two.id, ...spanTwo });
    assert.equal(pv.reuse?.resultId, resultId, 'the same text sent, from another source');
    const reused = await execute({ previewId: pv.previewId, reuse: true });
    assert.equal(reused.records.length, 1);
    const detail = RecordDetail.parse((await c.get(`/v1/records/${reused.records[0]!.id}`)).body);
    assert.equal(detail.evidence[0]!.sourceId, two.id);
    assert.equal(detail.evidence[0]!.locator.excerpt, BULL, 'anchored again against the current text of that source');
    assert.deepEqual((await resultsOfSource(two.id)), [resultId], 'the use is linked to the stored result');
    assert.equal((await c.patch(`/v1/sources/${two.id}`, { aiAllowed: false })).status, 200);
    assert.equal(await exists(resultId), false);
    assert.equal((await preview({ sourceId: one.id, ...spanOne })).reuse, null, 'the first source is offered none either');
  });

  test('a record that becomes never send to AI deletes the stored results that used it as context', async () => {
    const quoted = await paste(`Reuse quoted ${run}`, fixture('decision-chain', `${run}-quoted`));
    const fromQuoted = await made({ sourceId: quoted.id });
    const context = fromQuoted.ex.records.find(r => r.kind === 'decision')!;
    const other = await paste(`Reuse context ${run}`, `Context notes ${run}\n${BULL}\nThe team agreed.\n`);
    const { resultId } = await made({ sourceId: other.id, recordIds: [context.id] });
    const inputs = (await sql(`SELECT record_id, record_version_no FROM ai_result_input WHERE result_id = $1 AND kind = 'record'`, [resultId])).rows;
    assert.deepEqual(inputs, [{ record_id: context.id, record_version_no: 1 }]);
    assert.ok((await preview({ sourceId: other.id, recordIds: [context.id] })).reuse);

    assert.equal((await c.patch(`/v1/sources/${quoted.id}`, { aiAllowed: false })).status, 200);
    assert.equal(RecordDetail.parse((await c.get(`/v1/records/${context.id}`)).body).aiAllowed, false);
    assert.equal(await exists(resultId), false, 'the entry that used the record is gone');
    assert.equal(await exists(fromQuoted.resultId), false, 'and the source\'s own');
    const refused = await c.post('/v1/ai/preview', { sourceId: other.id, recordIds: [context.id] });
    assert.equal(refused.body.error, 'ai_not_allowed');
  });

  test('deleting a source, or a record used as context, deletes the stored results made from it', async () => {
    const src = await paste(`Reuse deleted ${run}`, fixture('decision-chain', `${run}-deleted`));
    const fromSrc = await made({ sourceId: src.id });
    const contextRecord = fromSrc.ex.records[0]!;
    const other = await paste(`Reuse kept ${run}`, `Kept notes ${run}\n${BULL}\nStill decided.\n`);
    const withRecord = await made({ sourceId: other.id, recordIds: [contextRecord.id] });
    const plain = await made({ sourceId: other.id });

    assert.equal((await c.del(`/v1/records/${contextRecord.id}`)).status, 204);
    assert.equal(await exists(withRecord.resultId), false, 'a deleted context record takes its stored results');
    assert.equal(await exists(plain.resultId), true, 'others stay');
    assert.equal((await c.del(`/v1/sources/${src.id}`, { reason: 'test' })).status, 204);
    assert.equal(await exists(fromSrc.resultId), false, 'a deleted source takes its stored results');
    assert.equal(await count('SELECT count(*)::int AS n FROM ai_result_input WHERE source_id = $1', [src.id]), 0);
  });

  test('rejected suggestions do not come back from a reuse', async () => {
    const src = await paste(`Reuse rejected ${run}`, fixture('decision-chain', `${run}-rejected`));
    const { ex, resultId } = await made({ sourceId: src.id });
    const details = await Promise.all(ex.records.map(async r => RecordDetail.parse((await c.get(`/v1/records/${r.id}`)).body)));
    const bull = details.find(d => d.evidence[0]!.locator.excerpt === BULL)!;
    const rejected = await c.post(`/v1/records/${bull.id}/reject`, { reason: 'Not a decision' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    const pv = await preview({ sourceId: src.id });
    assert.equal(pv.reuse?.resultId, resultId);
    const reused = await execute({ previewId: pv.previewId, reuse: true });
    assert.equal(reused.reuse?.leftOutRejected, 1);
    assert.equal(reused.records.length, 2);
    const again = await Promise.all(reused.records.map(async r => RecordDetail.parse((await c.get(`/v1/records/${r.id}`)).body)));
    assert.ok(again.every(d => d.evidence[0]!.locator.excerpt !== BULL), 'the rejected suggestion was not made again');
    const audit = (await sql(`SELECT details FROM audit_event WHERE action = 'ai.result_reused' AND details->>'previewId' = $1`, [pv.previewId])).rows[0];
    assert.equal(audit.details.leftOutRejected, 1);
  });

  test('stored results stay in their workspace', async () => {
    const content = fixture('decision-chain', `${run}-workspaces`);
    const mine = await paste(`Reuse mine ${run}`, content);
    const { resultId } = await made({ sourceId: mine.id });
    const other = (await api.db.orm.insert(workspace).values({ id: newId(), name: 'Second workspace' }).returning())[0]!;
    const person = (await api.db.orm.insert(actor).values({
      id: newId(), workspaceId: other.id, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    // Every send reads the sender's membership again under the provider's lock (ADR-0022), as an install has it.
    await api.db.orm.insert(workspaceMember).values({ id: newId(), workspaceId: other.id, actorId: person.id, role: 'owner', createdByActorId: person.id });
    const ctx2: RequestContext = { actor: { ...person, role: 'owner' }, workspace: { id: other.id, name: other.name }, requestId: `ws2-${run}` };
    const theirs = await api.app.get(SourcesService).create(ctx2, CreateSourceRequest.parse({ title: 'Second workspace copy', kind: 'paste', content }));
    const ai = api.app.get(AiService);
    const theirPreview = await ai.preview(ctx2, AiPreviewRequest.parse({ sourceId: theirs.view.id }));
    assert.equal(theirPreview.reuse, null, 'the same text in another workspace is not a hit');
    stub.enqueue(recorded('anthropic.messages.ok.json'));
    const theirRun = await ai.execute(ctx2, { previewId: theirPreview.previewId, reuse: true }).catch((e: { code?: string }) => e);
    assert.equal((theirRun as { code?: string }).code, 'reuse_unavailable', 'and cannot be used from there');
    const sent = await ai.execute(ctx2, { previewId: theirPreview.previewId });
    assert.equal(stub.pending(), 0);
    assert.ok(sent.storedResultId && sent.storedResultId !== resultId, 'each workspace keeps its own');
    assert.equal(await exists(resultId), true);
    assert.equal((await preview({ sourceId: mine.id })).reuse?.resultId, resultId);
  });

  test('the expiry job removes stored results 90 days after they were made; lookups ignore them from that moment', async () => {
    const oldSrc = await paste(`Reuse old ${run}`, fixture('decision-chain', `${run}-old`));
    const youngSrc = await paste(`Reuse young ${run}`, fixture('decision-chain', `${run}-young`));
    const old = await made({ sourceId: oldSrc.id });
    const young = await made({ sourceId: youngSrc.id });
    const offered = await preview({ sourceId: oldSrc.id });
    assert.equal(offered.reuse?.resultId, old.resultId);
    await sql(`UPDATE ai_result SET created_at = now() - interval '${AI_RESULT_KEEP_DAYS} days' - interval '1 minute' WHERE id = $1`, [old.resultId]);
    await sql(`UPDATE ai_result SET created_at = now() - interval '${AI_RESULT_KEEP_DAYS - 1} days' WHERE id = $1`, [young.resultId]);
    assert.equal((await preview({ sourceId: oldSrc.id })).reuse, null, 'expired: not offered, before the sweep');
    assert.equal(AiPreviewResponse.parse((await c.get(`/v1/ai/previews/${offered.previewId}`)).body).reuse, null);
    assert.equal((await c.post('/v1/ai/execute', { previewId: offered.previewId, reuse: true })).body.error, 'reuse_unavailable');
    assert.equal((await preview({ sourceId: youngSrc.id })).reuse?.resultId, young.resultId, 'not yet expired');

    const removed = await api.app.get(AiResultExpiry).sweep(new Date(), () => undefined);
    assert.ok(removed !== null && removed >= 1);
    assert.equal(await exists(old.resultId), false, 'the sweep removed it');
    assert.equal(await count('SELECT count(*)::int AS n FROM ai_result_input WHERE result_id = $1', [old.resultId]), 0);
    assert.equal(await exists(young.resultId), true);
    assert.equal(await api.app.get(AiResultExpiry).sweep(new Date(), () => undefined), 0, 'nothing left to remove');
  });
});
