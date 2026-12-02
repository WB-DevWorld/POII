// ADR-0015 §8, Cloudflare proxy: the web app stops waiting for an AI execution after 80 s (apps/web/src/lib/timeouts.ts),
// below the proxy's 100 s, while a provider may take longer. This proves what the page then tells the person: the API
// does not stop when its caller goes away. It keeps waiting for the provider, saves the candidates and settles the cost.
// MOCKED: the provider is a stub fetch that answers late with a recorded response (test/recorded/); no live provider
// is called and the keys are fake. Everything else is real: HTTP, NestJS, Drizzle, PostgreSQL, disclosure, caps.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AiPreviewResponse } from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import type { FetchLike } from '../src/ports/ai-execution.js';
import { recorded, startAiApi } from './ai.helpers.js';
import { client, createFreshDatabase, fixture, nonce, skipIntegration, type TestApi } from './helpers.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe('AI execution whose caller stops waiting (integration, MOCKED slow provider)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let answered = false;
  const run = nonce();

  // MOCKED: a provider that answers 1.5 s after the call, with the recorded success response.
  const slowFetch: FetchLike = async (_url, init) => {
    await sleep(1_500);
    if (init.signal?.aborted) throw init.signal.reason;
    answered = true;
    const ok = recorded('anthropic.messages.ok.json');
    return new Response(JSON.stringify(ok.body), { status: ok.status, headers: { 'content-type': 'application/json' } });
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, slowFetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  test('the caller gives up after 0.3 s; the API still saves the candidates and settles the cost from the reported usage', async () => {
    const c = client(api!.base);
    const content = fixture('decision-chain', run);
    const src = await c.post('/v1/sources', { title: `Caller gone ${run}`, kind: 'paste', content });
    assert.equal(src.status, 201, JSON.stringify(src.body));
    const pv = AiPreviewResponse.parse((await c.post('/v1/ai/preview', { sourceId: src.body.id })).body);

    const gaveUp = await fetch(`${api!.base}/v1/ai/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ previewId: pv.previewId }),
      signal: AbortSignal.timeout(300),
    }).then(() => null, (error: unknown) => error);
    assert.ok(gaveUp instanceof Error && gaveUp.name === 'TimeoutError', 'the caller stopped waiting before the provider answered');
    assert.equal(answered, false);

    // The candidates are the last thing the API writes; wait for them (at most 10 s).
    const candidateCount = async () => (await api!.db.pool.query(
      `SELECT count(*)::int AS n FROM record WHERE review_state = 'candidate' AND id IN (SELECT record_id FROM record_evidence WHERE source_id = $1)`,
      [src.body.id],
    )).rows[0].n as number;
    for (let i = 0; i < 50 && (await candidateCount()) < 3; i++) await sleep(200);
    assert.equal(answered, true);
    assert.equal(await candidateCount(), 3, 'the candidates were saved as records awaiting review, as the page says');
    const usage = (await api!.db.pool.query('SELECT state, outcome, input_tokens FROM ai_usage WHERE preview_id = $1', [pv.previewId])).rows[0];
    assert.deepEqual([usage?.state, usage?.outcome], ['settled', 'ok'], 'settled from the provider\'s answer, not left reserved');
    assert.ok(Number(usage?.input_tokens) > 0, 'the reported usage was recorded');
    const executed = (await api!.db.pool.query("SELECT details FROM audit_event WHERE action = 'ai.executed' AND target_id = $1", [src.body.id])).rows;
    assert.equal(executed.length, 1);
    assert.equal(executed[0].details.candidateCount, 3);

    const again = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'preview_used', 'the same text is never sent twice');
  });
});
