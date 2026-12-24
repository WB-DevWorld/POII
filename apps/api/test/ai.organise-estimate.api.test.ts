// ADR-0021 slice 5, what the organising page reads besides the run itself: `POST /v1/ai/organise/estimate` (what starting a
// run would fix and reserve, for its approval form, with nothing created, sent or audited) and `GET /v1/ai/organise/cost`
// (the cost per 100 conversations organised, from the ledger), through the real HTTP API on a fresh, migrated database.
// MOCKED: every provider response is test/recorded/anthropic.messages.ok.json with its text replaced by an empty organising
// answer, served by a stub fetch injected into the provider clients; no live provider is called and the keys are fake.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AiOrganiseCostResponse, OrganiseRunEstimate, OrganiseRunStarted } from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import type { FetchLike } from '../src/ports/ai-execution.js';
import { recorded, startAiApi } from './ai.helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

describe('ADR-0021 the organising page: a run’s estimate and the cost per 100 conversations (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const run = nonce().replace(/[^a-z0-9]/g, '');
  let calls = 0;

  // MOCKED provider: an empty organising answer, so a run stores nothing and only the ledger changes.
  const fetch: FetchLike = async () => {
    calls++;
    const ok = recorded('anthropic.messages.ok.json');
    const reply = structuredClone(ok.body) as { content: Array<{ type: string; text?: string }> };
    reply.content = reply.content.map(part => (part.type === 'text' ? { ...part, text: JSON.stringify({ suggestions: [] }) } : part));
    return new Response(JSON.stringify(reply), { status: ok.status, headers: { 'content-type': 'application/json' } });
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  const count = async (text: string, params: unknown[] = []) => Number((await api.db.pool.query(text, params)).rows[0].n);
  const drain = () => api.app.get(JobRunner).drain();

  async function paste(tag: string, aiAllowed = true) {
    const content = `Notes ${tag} ${run}\n\nWe agreed the deploy window moves to Tuesday (${tag} ${run}).\n`;
    const r = await c.post('/v1/sources', { title: `Estimate ${tag} ${run}`, kind: 'paste', content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }
  async function cost() {
    const r = await c.get('/v1/ai/organise/cost');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiOrganiseCostResponse.parse(r.body);
  }

  test('the estimate is what starting the run fixes: the list, what is left out, the requests, the cost and the default ceiling; nothing is created', async () => {
    const a = await paste('a');
    const b = await paste('b');
    const kept = await paste('kept', false);
    const counts = async () => Promise.all([
      count(`SELECT count(*)::int AS n FROM job`), count(`SELECT count(*)::int AS n FROM ai_consent`), count(`SELECT count(*)::int AS n FROM ai_preview`),
      count(`SELECT count(*)::int AS n FROM ai_usage`), count(`SELECT count(*)::int AS n FROM audit_event`),
    ]);
    const before = await counts();
    const r = await c.post('/v1/ai/organise/estimate', { sources: [a, b, kept] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const e = OrganiseRunEstimate.parse(r.body);
    assert.deepEqual(await counts(), before, 'no job, approval, preview, ledger row or audit event');
    assert.equal(calls, 0, 'nothing was sent');
    assert.deepEqual(e.sourceIds, [a, b]);
    assert.deepEqual([e.neverSend, e.neverSendSourceIds, e.nothingNew, e.remaining], [1, [kept], 0, 0]);
    assert.deepEqual([e.provider, e.tier, e.model, e.scope, e.requests], ['anthropic', 'small', 'claude-haiku-5-5', 'new', 2]);
    assert.ok(e.estimatedCostUsd > 0);
    assert.equal(e.ceilingUsd, Math.max(0.01, Math.ceil(e.estimatedCostUsd * 100 - 1e-9) / 100), 'the default ceiling: the estimate rounded up to the cent');
    const hours = (Date.parse(e.expiresAt) - Date.now()) / 3_600_000;
    assert.ok(hours > 23.9 && hours <= 24, `ends in 24 hours (${hours})`);
    for (const group of [e.vocabulary.sent, e.vocabulary.leftOut, e.vocabulary.withheld]) {
      assert.deepEqual(Object.keys(group).sort(), ['folders', 'labels', 'projects']);
    }

    // Starting the run fixes the same list and estimate.
    const started = await c.post('/v1/ai/organise/runs', { sources: [a, b, kept] }, { 'idempotency-key': randomUUID() });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const s = OrganiseRunStarted.parse(started.body);
    assert.deepEqual([s.sourceIds, s.neverSend, s.requests, s.estimatedCostUsd, s.ceilingUsd], [e.sourceIds, e.neverSend, e.requests, e.estimatedCostUsd, e.ceilingUsd]);
    await drain();
    assert.equal(calls, 2);
  });

  // Who may ask for one (`ai_execute`, checked before the body is read: never a token, a viewer or an approver without
  // the owner's AI allowance) is the same check as starting a run. Under local-signin, people.api.test.ts (a viewer, an
  // empty body) and acceptance.api.test.ts (an approver without the allowance) refuse it with every other write route;
  // ai.organise-runs.api.test.ts covers starting a run. This app runs under local-owner, without tokens in front.
  test('the estimate refuses as starting does: nothing new, a ceiling with a consent, and an approval not in force', async () => {
    const kept = await paste('only-kept', false);
    const none = await c.post('/v1/ai/organise/estimate', { sources: [kept] });
    assert.equal(none.status, 409, JSON.stringify(none.body));
    assert.equal(none.body.error, 'nothing_new');
    const both = await c.post('/v1/ai/organise/estimate', { sources: [kept], consentId: randomUUID(), ceilingUsd: 1 });
    assert.equal(both.status, 400, JSON.stringify(both.body));
    const a = await paste('unknown-consent');
    const unknown = await c.post('/v1/ai/organise/estimate', { sources: [a], consentId: randomUUID() });
    assert.equal(unknown.status, 409, JSON.stringify(unknown.body));
    assert.equal(unknown.body.error, 'consent_required');
  });

  test('the cost per 100 conversations, from the ledger: per source sent, over 30 days and since the start; a deleted source is counted apart', async () => {
    const first = await cost();
    // The run of the first test: two sources, one request each.
    assert.deepEqual([first.sinceStart.sources, first.sinceStart.requests], [2, 2]);
    const ledger = await count(`SELECT coalesce(sum(coalesce(actual_micro_usd, reserved_micro_usd)), 0)::bigint AS n FROM ai_usage WHERE task = 'organise'`);
    assert.equal(first.sinceStart.costUsd, ledger / 1_000_000);
    assert.ok(first.sinceStart.costUsd > 0);
    assert.equal(first.sinceStart.per100Usd, Math.round((ledger * 100) / 2) / 1_000_000);
    assert.equal(first.sinceStart.estimatedUsd, 0, 'the recorded answer reports its usage');
    assert.deepEqual(first.last30Days.sources, 2);
    assert.equal(first.last30Days.costUsd, first.sinceStart.costUsd);
    assert.ok(Date.parse(first.asOf) - Date.parse(first.last30Days.from) === 30 * 86_400_000);
    assert.deepEqual(first.sinceStart.deletedSources, { requests: 0, costUsd: 0 });

    // A call of the other task is not organising.
    const other = await c.post('/v1/sources', { title: `Not organised ${run}`, kind: 'paste', content: `Decision: keep one region (${run}).\n` });
    const preview = await c.post('/v1/ai/preview', { sourceId: other.body.id, task: 'find_decisions' });
    assert.equal(preview.status, 201, JSON.stringify(preview.body));
    await c.post('/v1/ai/execute', { previewId: preview.body.previewId });
    assert.equal((await cost()).sinceStart.requests, 2);

    // A source deleted since: its calls cannot be put to a source, so they are counted apart.
    const [one] = (await api.db.pool.query(
      `SELECT p.source_id AS id FROM ai_usage u JOIN ai_preview p ON p.id = u.preview_id WHERE u.task = 'organise' ORDER BY u.created_at LIMIT 1`,
    )).rows as Array<{ id: string }>;
    assert.equal((await c.del(`/v1/sources/${one!.id}`, { reason: 'test' })).status, 204);
    const after = await cost();
    assert.deepEqual([after.sinceStart.sources, after.sinceStart.requests, after.sinceStart.deletedSources.requests], [1, 1, 1]);
    assert.equal(Math.round((after.sinceStart.costUsd + after.sinceStart.deletedSources.costUsd) * 1e6), ledger);
    assert.equal(after.sinceStart.per100Usd, Math.round(after.sinceStart.costUsd * 100 * 1e6) / 1e6);
  });

  test('with AI off, and nothing organised yet, the figures are zero and per 100 is not known', async () => {
    const empty = await createFreshDatabase();
    const off = await startApi(empty.url);
    try {
      const r = await client(off.base).get('/v1/ai/organise/cost');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const body = AiOrganiseCostResponse.parse(r.body);
      assert.deepEqual([body.sinceStart.sources, body.sinceStart.costUsd, body.sinceStart.per100Usd], [0, 0, null]);
      assert.deepEqual([body.last30Days.sources, body.last30Days.per100Usd], [0, null]);
    } finally {
      await off.close();
      await empty.drop();
    }
  });
});
