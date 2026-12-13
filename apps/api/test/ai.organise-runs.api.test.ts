// ADR-0021 slice 4, organising runs (`POST /v1/ai/organise/runs`, the `ai.organise_run` job), through the real HTTP API on
// a fresh, migrated database under local-signin: ADR-0021 §12 test 4 (caps, the ceiling, a withdrawal and a cancel stop a
// run) and test 9 (who may; ADR-0022: an approver with the owner's AI allowance may, and taking it away stops a run), the
// run's own approval, never-send since the start, the derived preview ids after a takeover, and that a run never confirms
// anything.
// MOCKED: every provider response is test/recorded/anthropic.messages.ok.json with its text replaced by an organising
// answer built here from the passages of the request (and, for the ceiling, its usage raised), served by a stub fetch
// injected into the provider clients; no live provider is called and the keys are fake. Everything else is real: HTTP,
// NestJS, Drizzle, PostgreSQL, the job runner (drained by the test), disclosure, consents, caps, the ledger, the result
// cache, the suggestions store and the audit log.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, AiConsentsResponse, AiConsentView, AiStatusResponse, CreatedInvitationResponse, JobView, MeResponse, OrganiseRunResult,
  OrganiseRunStarted, SuggestionsResponse,
} from '@poii/contracts';
import { organiseRunPreviewId } from '../src/ai/execution.js';
import { createAiExecution } from '../src/ai/factory.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import type { FetchLike } from '../src/ports/ai-execution.js';
import { recorded, startSigninAiApi } from './ai.helpers.js';
import { DAY, fromNow, OWNER_PASSWORD, session, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

/** The phrase each organised source holds; the mock answers with a new tag quoting it. */
const NEEDLE = 'deploy window';

/** The reference (P…) of the passage whose text holds `needle`, or null. */
function passageRef(promptText: string, needle: string): string | null {
  let ref: string | null = null;
  for (const line of promptText.split('\n')) {
    const opened = /^<<<POII-DOCUMENT-[0-9a-f]{16} (P[0-9]+)[ >]/.exec(line);
    if (opened) ref = opened[1]!;
    else if (ref && line.includes(needle)) return ref;
  }
  return null;
}

describe('ADR-0021 organising runs (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerId: string;
  let logins = 0;
  const run = nonce().replace(/[^a-z0-9]/g, '');
  const newTag = `Deploys ${run}`;

  // MOCKED provider: answers every organising request with a new tag quoting NEEDLE (when the request holds it).
  const bodies: string[] = [];
  let outputTokens: number | null = null;
  let afterCall: ((n: number) => Promise<void>) | null = null;
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { messages: Array<{ content: string }> };
    bodies.push(String(init.body));
    const promptText = body.messages[0]!.content;
    const ok = recorded('anthropic.messages.ok.json');
    const reply = structuredClone(ok.body) as { content: Array<{ type: string; text?: string }>; usage: Record<string, number> };
    const p = passageRef(promptText, NEEDLE);
    const text = JSON.stringify({
      suggestions: p ? [{ ref: '', newKind: 'tag', newName: newTag, mentionType: '', on: 'source', passage: p, quote: NEEDLE, confidence: 0.8 }] : [],
    });
    reply.content = reply.content.map(part => (part.type === 'text' ? { ...part, text } : part));
    if (outputTokens !== null) reply.usage = { ...reply.usage, output_tokens: outputTokens };
    const n = bodies.length;
    if (afterCall) await afterCall(n);
    return new Response(JSON.stringify(reply), { status: ok.status, headers: { 'content-type': 'application/json' } });
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startSigninAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  const sql = (text: string, params: unknown[] = []) => api.db.pool.query(text, params);
  const count = async (text: string, params: unknown[] = []) => Number((await sql(text, params)).rows[0].n);
  const drain = () => api.app.get(JobRunner).drain();
  /** Runs `body` with the hook called after each provider call (the call answers after the hook), then clears it. */
  async function withHook<T>(hook: (n: number) => Promise<void>, body: () => Promise<T>): Promise<T> {
    afterCall = hook;
    try {
      return await body();
    } finally {
      afterCall = null;
    }
  }

  async function paste(tag: string, aiAllowed = true) {
    const marker = `zqrun${tag}${run}`;
    const content = `Notes ${tag} ${marker}\n\nWe agreed the ${NEEDLE} moves to Tuesday for ${marker}.\n`;
    const r = await owner.post('/v1/sources', { title: `Run ${tag} ${run}`, kind: 'paste', content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { id: r.body.id as string, marker };
  }
  async function start(body: Record<string, unknown>, key: string = randomUUID(), who: Browserish = owner) {
    return who.post('/v1/ai/organise/runs', body, { 'idempotency-key': key });
  }
  async function started(body: Record<string, unknown>, key?: string) {
    const r = await start(body, key);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    return OrganiseRunStarted.parse(r.body);
  }
  async function jobOf(id: string) {
    const r = await owner.get(`/v1/jobs/${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return JobView.parse(r.body);
  }
  const resultOf = async (id: string) => OrganiseRunResult.parse((await jobOf(id)).result);
  async function consentOf(id: string): Promise<AiConsentView> {
    const all = AiConsentsResponse.parse((await owner.get('/v1/ai/consents')).body);
    const found = all.consents.find(c => c.id === id);
    assert.ok(found, `consent ${id} is listed`);
    return found;
  }
  async function setCap(period: 'daily' | 'monthly', micro: number) {
    await sql(`INSERT INTO ai_cap (id, workspace_id, provider, period, cap_micro_usd, created_by_actor_id, updated_by_actor_id)
      SELECT gen_random_uuid(), workspace_id, 'anthropic', $1, $2, id, id FROM actor WHERE id = $3
      ON CONFLICT (workspace_id, provider, period) DO UPDATE SET cap_micro_usd = EXCLUDED.cap_micro_usd`, [period, micro, ownerId]);
  }
  const reservedRows = () => count(`SELECT count(*)::int AS n FROM ai_usage WHERE state = 'reserved'`);
  const outcomes = (result: OrganiseRunResult) => result.sources.map(s => s.outcome);

  async function join(role: 'approver' | 'viewer') {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const login = `orgrun${role}${++logins}_${Date.now() % 100000}`;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login, password: 'a long member password', displayName: `${role} ${logins}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    return browser;
  }

  test('a run: the list fixed at the start, never-send left out and listed, its own approval; each source organised, nothing confirmed', async () => {
    const a = await paste('a');
    const b = await paste('b');
    const kept = await paste('kept', false);
    const callsBefore = bodies.length;
    const key = randomUUID();
    const s = await started({ sources: [a.id, b.id, kept.id] }, key);
    assert.deepEqual(s.sourceIds, [a.id, b.id]);
    assert.deepEqual([s.neverSend, s.neverSendSourceIds, s.nothingNew, s.remaining], [1, [kept.id], 0, 0]);
    assert.deepEqual([s.runApproval, s.provider, s.tier, s.model, s.scope, s.requests], [true, 'anthropic', 'small', 'claude-haiku-5-5', 'new', 2]);
    assert.ok(s.estimatedCostUsd > 0);
    // The ceiling's default: the run's upper estimate, rounded up to the cent.
    assert.equal(s.ceilingUsd, Math.max(0.01, Math.ceil(s.estimatedCostUsd * 100 - 1e-9) / 100));
    const hours = (Date.parse(s.expiresAt) - Date.now()) / 3_600_000;
    assert.ok(hours > 23.9 && hours <= 24, `expires in 24 hours (${hours})`);

    // A retry with the same Idempotency-Key never starts a second run.
    const again = await start({ sources: [a.id, b.id, kept.id] }, key);
    assert.equal(again.status, 202);
    assert.equal(again.body.jobId, s.jobId);
    assert.equal(await count(`SELECT count(*)::int AS n FROM job WHERE kind = 'ai.organise_run' AND payload->'sourceIds' ? $1`, [a.id]), 1);

    const approval = await consentOf(s.consentId);
    assert.deepEqual([approval.mode, approval.state, approval.subject], ['once', 'in_force', { kind: 'run', id: s.jobId, title: null }]);
    assert.deepEqual(approval.tasks, [{ task: 'organise', tier: 'small', model: 'claude-haiku-5-5' }]);
    assert.equal(approval.ceilingUsd, s.ceilingUsd);
    // The status gives the most one organising request can cost at each tier: at least what each of these reserves.
    const status = AiStatusResponse.parse((await owner.get('/v1/ai/status')).body);
    const small = status.providers.find(p => p.provider === 'anthropic')!.tiers.find(t => t.tier === 'small')!;
    assert.ok(small.perRequestMaxUsdByTask.organise !== null && small.perRequestMaxUsdByTask.organise >= s.estimatedCostUsd / s.requests);
    assert.equal(small.perRequestMaxUsd, small.perRequestMaxUsdByTask.find_decisions);
    assert.equal(approval.perRequestMaxUsd, small.perRequestMaxUsdByTask.organise, 'an organising approval shows the organising maximum');

    // `POST /v1/ai/run` still refuses organising: under a consent it is always a run.
    const viaRun = await owner.post('/v1/ai/run', { task: 'organise', sourceId: a.id, consentId: s.consentId });
    assert.equal(viaRun.status, 400, JSON.stringify(viaRun.body));
    assert.equal(viaRun.body.error, 'not_for_task');
    // The run's approval covers only its own job: another run naming it is out of scope (subject).
    const other = await start({ sources: [a.id], consentId: s.consentId });
    assert.equal(other.status, 409, JSON.stringify(other.body));
    assert.deepEqual([other.body.error, other.body.details.reason], ['consent_out_of_scope', 'subject']);

    assert.equal((await jobOf(s.jobId)).status, 'queued');
    assert.equal(bodies.length, callsBefore, 'nothing is sent before the job runs');
    await drain();
    const job = await jobOf(s.jobId);
    assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
    const result = OrganiseRunResult.parse(job.result);
    assert.equal(result.stop, 'finished');
    assert.deepEqual(outcomes(result), ['sent', 'sent']);
    assert.deepEqual(result.counts, { sent: 2, reused: 0, nothing_new: 0, never_send: 0, failed: 0, not_sent: 0 });
    assert.equal(result.requests, 2);
    assert.equal(result.neverSendAtStart, 1);
    assert.ok(result.costUsd > 0);
    for (const src of result.sources) {
      assert.equal(src.parts, 1);
      assert.deepEqual(src.requests.map(r => [r.part, r.status, r.outcome, r.suggestions, r.covered]), [[1, 'sent', 'ok', 1, 2]]);
      assert.equal(src.requests[0]!.previewId, organiseRunPreviewId(s.jobId, src.sourceId, 1));
    }
    assert.equal(bodies.length, callsBefore + 2);
    assert.ok(!bodies.some(text => text.includes(kept.marker)), 'the never-send source is never sent');

    // The approval ended with the run (by POII); nothing was confirmed: two suggestions wait for a person.
    const ended = await consentOf(s.consentId);
    assert.deepEqual([ended.state, ended.endReason, ended.endedByActorId], ['ended', 'run_finished', null]);
    const waiting = SuggestionsResponse.parse((await owner.get(`/v1/suggestions?jobId=${s.jobId}`)).body);
    assert.deepEqual(waiting.items.map(i => [i.kind, i.state, i.source?.id]).sort(), [['new_label', 'suggested', a.id], ['new_label', 'suggested', b.id]].sort());
    assert.equal(await count(`SELECT count(*)::int AS n FROM label WHERE name = $1`, [newTag]), 0, 'no label is created by a run');
    assert.equal(await count(`SELECT count(*)::int AS n FROM organise_suggestion WHERE state <> 'suggested'`), 0);
    assert.equal(await count(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.previewed' AND details->>'runJobId' = $1`, [s.jobId]), 2);
    assert.equal(await count(`SELECT count(*)::int AS n FROM audit_event WHERE action IN ('ai.organise_run_started', 'ai.organise_run_finished') AND target_id = $1`, [s.jobId]), 2);
    assert.equal(await reservedRows(), 0);
  });

  test('§9 a source marked never send to AI during the run is skipped and counted, never sent', async () => {
    const a = await paste('mid-a');
    const b = await paste('mid-b');
    const c = await paste('mid-c');
    const s = await started({ sources: [a.id, b.id, c.id] });
    const callsBefore = bodies.length;
    await withHook(async n => {
      if (n === callsBefore + 1) assert.equal((await owner.patch(`/v1/sources/${b.id}`, { aiAllowed: false })).status, 200);
    }, drain);
    const result = await resultOf(s.jobId);
    assert.deepEqual([result.stop, ...outcomes(result)], ['finished', 'sent', 'never_send', 'sent']);
    assert.equal(bodies.length, callsBefore + 2);
    assert.ok(!bodies.some(text => text.includes(b.marker)), 'the source marked never-send is never sent');
    assert.equal(await count(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.organise_run_skipped' AND target_id = $1`, [b.id]), 1);
  });

  test('4. the monthly cap stops a run in the middle (a ceiling above the cap still stops at the cap): the rest not sent, nothing reserved', async () => {
    const list = [await paste('m1'), await paste('m2'), await paste('m3')];
    const s = await started({ sources: list.map(x => x.id), ceilingUsd: 5 });
    const callsBefore = bodies.length;
    try {
      await withHook(async n => {
        if (n === callsBefore + 1) await setCap('monthly', 0);
      }, drain);
      const result = await resultOf(s.jobId);
      assert.deepEqual([result.stop, ...outcomes(result)], ['cap_reached', 'sent', 'not_sent', 'not_sent']);
      assert.equal(result.stopDetails?.period, 'monthly');
      assert.equal(bodies.length, callsBefore + 1);
      assert.equal(await reservedRows(), 0, 'nothing stays reserved');
      assert.equal((await jobOf(s.jobId)).status, 'succeeded');
      assert.deepEqual([(await consentOf(s.consentId)).endReason], ['run_finished']);
    } finally {
      await sql('DELETE FROM ai_cap');
    }
  });

  test('4. the daily cap stops a run in the middle: the rest not sent, nothing reserved', async () => {
    const list = [await paste('d1'), await paste('d2'), await paste('d3')];
    const s = await started({ sources: list.map(x => x.id), ceilingUsd: 5 });
    const callsBefore = bodies.length;
    try {
      await withHook(async n => {
        if (n === callsBefore + 2) await setCap('daily', 0);
      }, drain);
      const result = await resultOf(s.jobId);
      assert.deepEqual([result.stop, ...outcomes(result)], ['cap_reached', 'sent', 'sent', 'not_sent']);
      assert.equal(result.stopDetails?.period, 'daily');
      assert.equal(bodies.length, callsBefore + 2);
      assert.equal(await reservedRows(), 0);
    } finally {
      await sql('DELETE FROM ai_cap');
    }
  });

  test('4. a run\'s ceiling stops it with caps left', async () => {
    const list = [await paste('c1'), await paste('c2'), await paste('c3'), await paste('c4')];
    const s = await started({ sources: list.map(x => x.id), ceilingUsd: 0.01 });
    const callsBefore = bodies.length;
    outputTokens = 7_900;
    try {
      await drain();
    } finally {
      outputTokens = null;
    }
    const result = await resultOf(s.jobId);
    assert.equal(result.stop, 'ceiling', JSON.stringify(result));
    assert.ok(result.counts.sent >= 1 && result.counts.not_sent >= 1, JSON.stringify(result.counts));
    assert.equal(bodies.length, callsBefore + result.counts.sent);
    assert.ok(Number(result.stopDetails?.ceilingUsd) === 0.01);
    const approval = await consentOf(s.consentId);
    assert.ok(approval.spentUsd <= 0.01, `spent ${approval.spentUsd} within the ceiling`);
    assert.equal(await reservedRows(), 0);
  });

  test('4. withdrawing the approval stops the next request', async () => {
    const list = [await paste('w1'), await paste('w2'), await paste('w3')];
    const s = await started({ sources: list.map(x => x.id) });
    const callsBefore = bodies.length;
    await withHook(async n => {
      if (n === callsBefore + 1) assert.equal((await owner.del(`/v1/ai/consents/${s.consentId}`)).status, 204);
    }, drain);
    const result = await resultOf(s.jobId);
    // The request on its way when it was withdrawn finishes and is counted; nothing more is sent.
    assert.deepEqual([result.stop, ...outcomes(result)], ['withdrawn', 'sent', 'not_sent', 'not_sent']);
    assert.equal(bodies.length, callsBefore + 1);
    const approval = await consentOf(s.consentId);
    assert.deepEqual([approval.endReason, approval.endedByActorId], ['withdrawn', ownerId]);
  });

  test('4. cancelling stops the next request and withdraws the run\'s approval; a queued run cancelled never sends', async () => {
    const list = [await paste('x1'), await paste('x2'), await paste('x3')];
    const s = await started({ sources: list.map(x => x.id) });
    const callsBefore = bodies.length;
    await withHook(async n => {
      if (n === callsBefore + 1) assert.equal((await owner.post(`/v1/jobs/${s.jobId}/cancel`)).status, 200);
    }, drain);
    const job = await jobOf(s.jobId);
    assert.equal(job.status, 'cancelled');
    const result = OrganiseRunResult.parse(job.result);
    assert.deepEqual([result.stop, ...outcomes(result)], ['cancelled', 'sent', 'not_sent', 'not_sent']);
    assert.equal(bodies.length, callsBefore + 1);
    const approval = await consentOf(s.consentId);
    assert.deepEqual([approval.endReason, approval.endedByActorId], ['withdrawn', ownerId]);

    const queued = await started({ sources: [(await paste('q1')).id] });
    const cancelled = await owner.post(`/v1/jobs/${queued.jobId}/cancel`);
    assert.equal(JobView.parse(cancelled.body).status, 'cancelled');
    assert.equal((await consentOf(queued.consentId)).endReason, 'withdrawn');
    const before = bodies.length;
    await drain();
    assert.equal(bodies.length, before, 'a cancelled run sends nothing');
  });

  test('§9 derived preview ids: a run taken over after a crash never sends a request twice', async () => {
    const one = await paste('once-only');
    const s = await started({ sources: [one.id] });
    await drain();
    const first = await resultOf(s.jobId);
    assert.deepEqual(outcomes(first), ['sent']);
    const sent = bodies.length;
    // As if the runner had died after the request was sent: the job queued again without its result, its approval open.
    await sql(`UPDATE job SET status = 'queued', result = NULL, finished_at = NULL, lease_owner = NULL, lease_until = NULL, attempts = 0,
      run_after = now() WHERE id = $1`, [s.jobId]);
    await sql('UPDATE ai_consent SET ended_at = NULL, end_reason = NULL, ended_by_actor_id = NULL WHERE id = $1', [s.consentId]);
    await drain();
    assert.equal(bodies.length, sent, 'no request was sent again');
    const again = await resultOf(s.jobId);
    assert.equal(again.stop, 'finished');
    const request = again.sources[0]!.requests[0]!;
    assert.deepEqual([request.part, request.status, request.outcome, request.previewId], [1, 'sent_before', 'ok', organiseRunPreviewId(s.jobId, one.id, 1)]);
    assert.ok(request.costUsd > 0, 'its cost read from the ledger');
    assert.equal(await count('SELECT count(*)::int AS n FROM ai_usage WHERE preview_id = $1', [request.previewId]), 1);
  });

  test('§8 a run under a once approval of its one source; the approval stays in force and covers no other source', async () => {
    const solo = await paste('solo');
    const extra = await paste('extra');
    const granted = await owner.post('/v1/ai/consents', {
      mode: 'once', subject: { kind: 'source', id: solo.id }, provider: 'anthropic', tasks: [{ task: 'organise', tier: 'small' }],
    });
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    const consentId = granted.body.id as string;
    const wider = await start({ sources: [solo.id, extra.id], consentId });
    assert.equal(wider.status, 409, JSON.stringify(wider.body));
    assert.deepEqual([wider.body.error, wider.body.details.reason], ['consent_out_of_scope', 'subject']);
    const s = await started({ sources: [solo.id], consentId });
    assert.deepEqual([s.runApproval, s.consentId], [false, consentId]);
    await drain();
    assert.deepEqual(outcomes(await resultOf(s.jobId)), ['sent']);
    assert.equal((await consentOf(consentId)).state, 'in_force', 'a run never ends an approval it did not make');
  });

  test('§9 a list from a folder takes its subfolders; nothing new is refused; an Idempotency-Key is required', async () => {
    const project = await owner.post('/v1/projects', { name: `Runs ${run}` });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const top = await owner.post('/v1/folders', { projectId: project.body.id, name: `Top ${run}`, parentFolderId: null });
    const below = await owner.post('/v1/folders', { projectId: project.body.id, name: `Below ${run}`, parentFolderId: top.body.id });
    const inTop = await paste('in-top');
    const inBelow = await paste('in-below');
    for (const [src, folderId] of [[inTop.id, top.body.id], [inBelow.id, below.body.id]]) {
      const filed = await owner.post('/v1/filing', { sourceIds: [src], folderId });
      assert.ok(filed.status === 200 || filed.status === 201, JSON.stringify(filed.body));
    }
    const s = await started({ from: { kind: 'folder', id: top.body.id } });
    assert.deepEqual([...s.sourceIds].sort(), [inTop.id, inBelow.id].sort());
    await drain();
    assert.deepEqual(outcomes(await resultOf(s.jobId)), ['sent', 'sent']);

    const nothing = await start({ from: { kind: 'folder', id: top.body.id } });
    assert.equal(nothing.status, 409, JSON.stringify(nothing.body));
    assert.deepEqual([nothing.body.error, nothing.body.details.nothingNew], ['nothing_new', 2]);

    const noKey = await owner.post('/v1/ai/organise/runs', { sources: [inTop.id], scope: 'all' });
    assert.equal(noKey.status, 400, JSON.stringify(noKey.body));
    assert.equal(noKey.body.error, 'invalid_idempotency_key');
    assert.ok(await count(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.organise_run_refused' AND details->>'code' IN ('nothing_new', 'invalid_idempotency_key')`) >= 2);
  });

  test('9. who may: a token, a viewer and an approver cannot start a run; an approver confirms and rejects its suggestions; all audited', async () => {
    const a = await paste('who-a');
    const b = await paste('who-b');
    const approver = await join('approver');
    const viewer = await join('viewer');
    const minted = await owner.post('/v1/tokens', { name: `run probe ${run}`, scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: minted.body.secret });
    const refusedBefore = await count(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.organise_run_refused' AND details->>'status' = '403'`);
    for (const who of [token, viewer, approver]) {
      const r = await start({ sources: [a.id, b.id] }, randomUUID(), who);
      assert.equal(r.status, 403, JSON.stringify(r.body));
    }
    assert.equal(await count(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.organise_run_refused' AND details->>'status' = '403'`), refusedBefore + 3);
    assert.equal(await count(`SELECT count(*)::int AS n FROM job WHERE kind = 'ai.organise_run' AND payload->'sourceIds' ? $1`, [a.id]), 0);

    const s = await started({ sources: [a.id, b.id] });
    await drain();
    const waiting = SuggestionsResponse.parse((await approver.get(`/v1/suggestions?jobId=${s.jobId}`)).body).items;
    assert.equal(waiting.length, 2);
    const [yes, no] = waiting;
    const confirmed = await approver.patch(`/v1/suggestions/${yes!.id}`, { state: 'confirmed' });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const rejected = await approver.post('/v1/suggestions/decide', { decisions: [{ kind: 'suggestion', id: no!.id, state: 'rejected' }] });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.equal(rejected.body.results[0].outcome, 'rejected');
    const audited = (await sql(`SELECT action FROM audit_event WHERE target_id = $1 OR target_id = $2 OR target_id = $3 ORDER BY at`, [s.jobId, yes!.id, no!.id])).rows
      .map(r => r.action as string);
    for (const action of ['ai.organise_run_started', 'ai.organise_run_finished', 'suggestion.confirmed', 'suggestion.rejected']) {
      assert.ok(audited.includes(action), `${action} is in the audit log (${audited.join(', ')})`);
    }
  });

  test('9. ADR-0022: an approver with the AI allowance starts a run (the top tier only when allowed); taking the allowance away stops it', async () => {
    const list = [await paste('allow-1'), await paste('allow-2'), await paste('allow-3')];
    const approver = await join('approver');
    const approverId = MeResponse.parse((await approver.get('/v1/me')).body).actor.id;
    // Without the allowance: 403 whatever the body says, before it is read.
    const refused = await start({}, randomUUID(), approver);
    assert.deepEqual([refused.status, refused.body.error], [403, 'role_not_allowed'], JSON.stringify(refused.body));
    const allowed = await owner.call('PUT', `/v1/people/${approverId}/ai-allowance`, {
      dailyCapUsd: { anthropic: 5, openai: 5 }, topTierAllowed: false, currentPassword: OWNER_PASSWORD,
    });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    // With it, but not the top tier: a run at `top` is refused as a consent naming it is.
    const top = await start({ sources: [list[0]!.id], tier: 'top' }, randomUUID(), approver);
    assert.deepEqual([top.status, top.body.error, top.body.details?.capability], [403, 'role_not_allowed', 'ai_top_tier'], JSON.stringify(top.body));
    const r = await start({ sources: list.map(x => x.id) }, randomUUID(), approver);
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const s = OrganiseRunStarted.parse(r.body);
    assert.equal(s.runApproval, true);
    const callsBefore = bodies.length;
    await withHook(async n => {
      if (n === callsBefore + 1) assert.equal((await owner.del(`/v1/people/${approverId}/ai-allowance`)).status, 204);
    }, drain);
    const job = await jobOf(s.jobId);
    assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
    const result = OrganiseRunResult.parse(job.result);
    // The request on its way when the allowance was taken away finishes and is counted; the next is refused and the run stops.
    assert.deepEqual([result.stop, ...outcomes(result)], ['unavailable', 'sent', 'not_sent', 'not_sent']);
    assert.deepEqual([result.stopDetails?.code, result.stopDetails?.capability], ['role_not_allowed', 'ai_execute']);
    assert.equal(bodies.length, callsBefore + 1);
    assert.equal(await reservedRows(), 0);
    assert.equal((await consentOf(s.consentId)).endReason, 'run_finished');
  });
});
