// ADR-0022: the approver's own AI allowance, through the real HTTP API and freshly migrated PostgreSQL databases.
// Covers ADR-0022 §10 points 1 to 7: without the allowance an approver is refused; with it they preview, execute, give an
// "Ask once" approval and run under it, within their own daily cap, which stops them while the owner still sends; the
// top tier only when allowed; never a standing approval; taking it away stops the next request (also one already on its
// way, before its cost is reserved) while a call already reserved finishes and is counted, and the approver still
// withdraws their own approvals; viewers and tokens never get it; setting it needs the owner and the password; audit.
// Organising (ADR-0021, task `organise`) is sent under the same allowance and stopped the same way.
// MOCKED: every provider response is a hand-written file from test/recorded/, replayed by a stub fetch injected into the
// provider clients; no live provider is ever called and the keys are fake. Everything else is real: HTTP, NestJS,
// Better Auth's password check, Drizzle, PostgreSQL, the caps, the ledger and the audit log. Two moments inside one
// request (between storing a run's preview and reserving its cost, and between claiming an organising preview and
// reserving its cost) are reached with a trigger on this test's database.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, AiAllowanceView, AiConsentsResponse, AiConsentView, AiExecuteResponse, AiPreviewResponse,
  CreatedInvitationResponse, MeResponse, MyAiAllowanceResponse, PeopleResponse, SourceView,
} from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import type { FetchLike } from '../src/ports/ai-execution.js';
import { FAKE_KEY, recorded, startAiApi, startSigninAiApi, type Recorded } from './ai.helpers.js';
import { DAY, fromNow, OWNER_PASSWORD, session, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

const BULL = 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.';
const usd = (n: number) => Math.round(n * 1_000_000);

/** The audit details this file reads back (audit_event.details). Each action writes only some of them. */
interface AuditDetails {
  previewId?: string;
  scope?: string;
  cause?: string;
  reason?: string;
  allowed?: boolean;
  topTierAllowed?: boolean;
  dailyCapUsd?: Record<string, number>;
  consentsEnded?: number;
  /** member.ai_allowance_set and member.ai_allowance_removed: the allowance before the change. */
  previous?: { allowed: boolean; dailyCapUsd: Record<string, number> };
}

/** The MOCKED provider: records each request and answers with a recorded file; `hold` keeps a call on its way. */
function mockProvider() {
  const calls: { url: string }[] = [];
  const state: { hold: Promise<void> | null; answer: (url: string) => Recorded } = {
    hold: null,
    answer: url => recorded(url.includes('anthropic') ? 'anthropic.messages.ok.json' : 'openai.responses.ok.json'),
  };
  const fetch: FetchLike = async url => {
    calls.push({ url });
    if (state.hold) await state.hold;
    const answer = state.answer(url);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
  };
  const build = (settings: Parameters<typeof providerStatuses>[0], db: ConstructorParameters<typeof GatedAiExecution>[0]) => {
    const statuses = providerStatuses(settings);
    const registrations = buildRegistrations(settings, statuses, (provider, model) => provider === 'anthropic'
      ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch })
      : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch }));
    return new GatedAiExecution(db, settings, registrations, statuses);
  };
  return { calls, state, build };
}

describe('the approver\'s own AI allowance under local-signin (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerId: string;
  let logins = 0;
  const provider = mockProvider();
  const { calls } = provider;
  const run = nonce();

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startSigninAiApi(fresh.url, (settings, db) => provider.build(settings, db), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  const sql = (text: string, params: unknown[] = []) => api.db.pool.query(text, params);

  async function source(tag: string) {
    const content = `Notes ${tag} ${run}\n${BULL}\nNothing else is decided.\n`;
    const r = await owner.post('/v1/sources', { title: `Allowance ${tag} ${run}`, kind: 'paste', content });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  }

  async function join(role: 'approver' | 'viewer') {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const login = `allow${role}${++logins}_${Date.now() % 100000}`;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login, password: 'a long member password', displayName: `${role} ${logins}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    const id = MeResponse.parse((await browser.get('/v1/me')).body).actor.id;
    return { browser, id };
  }

  const setAllowance = (actorId: string, body: Record<string, unknown>, who: Browserish = owner, headers?: Record<string, string>) =>
    who.call('PUT', `/v1/people/${actorId}/ai-allowance`, body, headers);
  const removeAllowance = (actorId: string, who: Browserish = owner) => who.del(`/v1/people/${actorId}/ai-allowance`);

  async function allow(actorId: string, dailyCapUsd = { anthropic: 1, openai: 1 }, topTierAllowed = false) {
    const r = await setAllowance(actorId, { dailyCapUsd, topTierAllowed, currentPassword: OWNER_PASSWORD });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiAllowanceView.parse(r.body);
  }

  const mine = async (who: Browserish) => {
    const r = await who.get('/v1/ai/allowance');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return MyAiAllowanceResponse.parse(r.body).allowance;
  };
  const allowedOf = async (who: Browserish) => MeResponse.parse((await who.get('/v1/me')).body).allowed ?? [];

  async function preview(who: Browserish, body: Record<string, unknown>) {
    const r = await who.post('/v1/ai/preview', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return AiPreviewResponse.parse(r.body);
  }

  async function executed(who: Browserish, previewId: string) {
    const r = await who.post('/v1/ai/execute', { previewId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return AiExecuteResponse.parse(r.body);
  }

  const grantOnce = (who: Browserish, sourceId: string, tier: 'mid' | 'top' = 'mid', providerName = 'anthropic') =>
    who.post('/v1/ai/consents', { mode: 'once', subject: { kind: 'source', id: sourceId }, provider: providerName, tasks: [{ task: 'find_decisions', tier }] });

  const refused = (r: { status: number; body: any }, status: number, error: string, capability?: string) => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    assert.equal(r.body.error, error, JSON.stringify(r.body));
    if (capability) assert.equal(r.body.details?.capability, capability, JSON.stringify(r.body));
  };

  const auditOf = async (action: string, targetId?: string) => (await sql(
    `SELECT details, target_id, actor_id FROM audit_event WHERE action = $1 ${targetId ? 'AND target_id = $2' : ''} ORDER BY at, id`,
    targetId ? [action, targetId] : [action],
  )).rows.map(r => ({ ...(r.details as AuditDetails), targetId: r.target_id as string | null, actorId: r.actor_id as string | null }));

  test('§10.1 without the allowance an approver may preview, but execute, run and an approval are refused; nothing is sent', async () => {
    const approver = await join('approver');
    const src = await source('none');
    // Off by default: listed off, with caps of 0, for the owner and for the approver.
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    const row = people.members.find(m => m.actorId === approver.id)!;
    assert.equal(row.aiAllowance?.state, 'off');
    assert.deepEqual(row.aiAllowance?.providers.map(p => [p.provider, p.dailyCapUsd]), [['anthropic', 0], ['openai', 0]]);
    assert.deepEqual([row.aiAllowance?.allowedAt, row.aiAllowance?.changedAt], [null, null]);
    assert.equal((await mine(approver.browser))?.state, 'off');
    assert.ok(!(await allowedOf(approver.browser)).includes('ai_execute'));

    const n = calls.length;
    const pv = await preview(approver.browser, { sourceId: src.id });
    refused(await approver.browser.post('/v1/ai/execute', { previewId: pv.previewId }), 403, 'role_not_allowed', 'ai_execute');
    refused(await grantOnce(approver.browser, src.id), 403, 'role_not_allowed', 'ai_execute');
    const ownersOnce = AiConsentView.parse((await grantOnce(owner, src.id)).body);
    refused(await approver.browser.post('/v1/ai/run', { consentId: ownersOnce.id, sourceId: src.id }), 403, 'role_not_allowed', 'ai_execute');
    const listed = AiConsentsResponse.parse((await approver.browser.get('/v1/ai/consents')).body);
    assert.deepEqual([listed.canGrant, listed.canGrantStanding], [false, false]);
    assert.equal(calls.length, n, 'nothing was sent');
    assert.equal(Number((await sql('SELECT count(*) FROM ai_usage WHERE actor_id = $1', [approver.id])).rows[0].count), 0);
  });

  test('§10.2 with it the approver previews, executes and runs under their own "Ask once" approval; candidates stay candidates, stated by the AI actor', async () => {
    const approver = await join('approver');
    const src = await source('with');
    const view = await allow(approver.id, { anthropic: 1, openai: 0.5 });
    assert.deepEqual([view.state, view.topTierAllowed, view.changedByActorId], ['on', false, ownerId]);
    assert.deepEqual(view.providers.map(p => [p.provider, p.dailyCapUsd, p.spentUsd, p.remainingUsd]), [['anthropic', 1, 0, 1], ['openai', 0.5, 0, 0.5]]);
    assert.ok(view.allowedAt && view.changedAt);
    const allowed = await allowedOf(approver.browser);
    assert.ok(allowed.includes('ai_execute') && !allowed.includes('ai_top_tier') && !allowed.includes('manage_caps'));

    const n = calls.length;
    const pv = await preview(approver.browser, { sourceId: src.id });
    const every = await executed(approver.browser, pv.previewId);
    assert.equal(every.consentMode, 'every_request');
    const once = await grantOnce(approver.browser, src.id);
    assert.equal(once.status, 201, JSON.stringify(once.body));
    const consent = AiConsentView.parse(once.body);
    assert.deepEqual([consent.mode, consent.grantedByActorId], ['once', approver.id]);
    // `reuse: false`: sent again, although the execute above left a stored result for the same text (ADR-0018 §6).
    const ranReply = await approver.browser.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id, reuse: false });
    assert.equal(ranReply.status, 200, JSON.stringify(ranReply.body));
    const underConsent = AiExecuteResponse.parse(ranReply.body);
    assert.deepEqual([underConsent.consentMode, underConsent.consentId], ['once', consent.id]);
    assert.equal(calls.length, n + 2, 'two requests sent');
    // By default a run uses the stored result: offered to the approver too, it sends nothing and spends nothing.
    const reusedReply = await approver.browser.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id });
    assert.equal(reusedReply.status, 200, JSON.stringify(reusedReply.body));
    assert.ok(AiExecuteResponse.parse(reusedReply.body).reuse, 'a stored result was used');
    assert.equal(calls.length, n + 2, 'nothing more was sent');
    const listed = AiConsentsResponse.parse((await approver.browser.get('/v1/ai/consents')).body);
    assert.deepEqual([listed.canGrant, listed.canGrantStanding], [true, false]);

    // Each call is in the ledger under the approver, and their own figures for today count it.
    const ledger = (await sql('SELECT state, actor_id FROM ai_usage WHERE preview_id = ANY($1::uuid[]) ORDER BY created_at', [[every.previewId, underConsent.previewId]])).rows;
    assert.deepEqual(ledger, [{ state: 'settled', actor_id: approver.id }, { state: 'settled', actor_id: approver.id }]);
    const own = (await mine(approver.browser))!;
    const anthropic = own.providers.find(p => p.provider === 'anthropic')!;
    assert.equal(anthropic.calls, 2);
    assert.ok(anthropic.spentUsd > 0 && anthropic.remainingUsd < 1);

    // AI output is a candidate until a person confirms it: stated by the AI actor, never approved.
    const created = [...every.records, ...underConsent.records].map(r => r.id);
    assert.ok(created.length >= 2, 'the recorded answer quoting BULL made candidates');
    for (const r of [...every.records, ...underConsent.records]) assert.deepEqual([r.reviewState, r.statementMode, r.statedRole], ['candidate', 'ai_extracted', 'assistant']);
    const stated = (await sql('SELECT DISTINCT a.kind FROM record r JOIN actor a ON a.id = r.stated_by_actor_id WHERE r.id = ANY($1::uuid[])', [created])).rows;
    assert.deepEqual(stated, [{ kind: 'ai_assistant' }]);
    assert.equal(Number((await sql('SELECT count(*) FROM approval WHERE record_id = ANY($1::uuid[])', [created])).rows[0].count), 0, 'no approval row');
    // The audit names the approver as who sent.
    assert.ok((await auditOf('ai.executed')).some(e => e.previewId === every.previewId && e.actorId === approver.id));
  });

  test('§10.2 their own daily cap stops them (409 cap_reached, scope person) while the owner still sends; the workspace\'s caps stop them too', async () => {
    const approver = await join('approver');
    const src = await source('cap');
    await allow(approver.id, { anthropic: 0.5, openai: 1 });
    // Earlier today the approver spent most of their own Anthropic limit.
    await sql(`INSERT INTO ai_usage (id, workspace_id, actor_id, provider, model, month, preview_id, prompt_sha256, state, reserved_micro_usd,
      actual_micro_usd, created_at) SELECT gen_random_uuid(), workspace_id, id, 'anthropic', 'test', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'),
      gen_random_uuid(), 'x', 'settled', $2, $2, now() FROM actor WHERE id = $1`, [approver.id, usd(0.49)]);
    const n = calls.length;
    const pv = await preview(approver.browser, { sourceId: src.id });
    assert.ok(pv.estimatedCostUsd > 0.01, `the estimate ${pv.estimatedCostUsd} does not fit what is left (USD 0.01)`);
    const r = await approver.browser.post('/v1/ai/execute', { previewId: pv.previewId });
    refused(r, 409, 'cap_reached');
    assert.deepEqual([r.body.details.scope, r.body.details.period, r.body.details.capUsd, r.body.details.provider], ['person', 'daily', 0.5, 'anthropic']);
    assert.equal(r.body.details.person.spentUsd, 0.49);
    assert.ok(r.body.details.daily.remainingUsd > 1, 'the workspace still has room: it is the person\'s own limit');
    assert.match(r.body.message, /Your own daily anthropic limit/);
    assert.equal(calls.length, n, 'nothing was sent');
    const audited = (await auditOf('ai.cap_reached')).at(-1)!;
    assert.deepEqual([audited.scope, audited.previewId, audited.actorId], ['person', pv.previewId, approver.id]);
    // The preview was not used up: it can be sent once the limit allows it.
    assert.equal((await sql('SELECT executed_at FROM ai_preview WHERE id = $1', [pv.previewId])).rows[0].executed_at, null);

    // The owner has no per-person cap and still sends.
    const ownerPv = await preview(owner, { sourceId: src.id });
    await executed(owner, ownerPv.previewId);
    assert.equal(calls.length, n + 1);

    // The other provider has its own limit for the approver: OpenAI still sends.
    const openai = await preview(approver.browser, { sourceId: src.id, provider: 'openai' });
    await executed(approver.browser, openai.previewId);
    assert.equal(calls.length, n + 2);

    // The workspace's caps apply too, and the first reached stops: the owner sets OpenAI's daily cap to 0.
    const stop = await owner.call('PUT', '/v1/ai/caps', { provider: 'openai', period: 'daily', capUsd: 0, currentPassword: OWNER_PASSWORD });
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
    try {
      const stopped = await preview(approver.browser, { sourceId: src.id, provider: 'openai' });
      const w = await approver.browser.post('/v1/ai/execute', { previewId: stopped.previewId });
      refused(w, 409, 'cap_reached');
      assert.deepEqual([w.body.details.scope, w.body.details.capUsd], ['workspace', 0]);
      assert.equal(calls.length, n + 2);
    } finally {
      await sql(`DELETE FROM ai_cap WHERE provider = 'openai'`);
    }
  });

  test('§10.3 the top tier is refused (preview, approval, run, execute) unless allowed, and works once allowed', async () => {
    const approver = await join('approver');
    const src = await source('top');
    await allow(approver.id, { anthropic: 2, openai: 1 }, false);
    const n = calls.length;
    refused(await approver.browser.post('/v1/ai/preview', { sourceId: src.id, tier: 'top' }), 403, 'role_not_allowed', 'ai_top_tier');
    refused(await grantOnce(approver.browser, src.id, 'top'), 403, 'role_not_allowed', 'ai_top_tier');

    await allow(approver.id, { anthropic: 2, openai: 1 }, true);
    assert.ok((await allowedOf(approver.browser)).includes('ai_top_tier'));
    assert.equal((await mine(approver.browser))?.topTierAllowed, true);
    const pv = await preview(approver.browser, { sourceId: src.id, tier: 'top' });
    const top = await executed(approver.browser, pv.previewId);
    assert.equal(top.tier, 'top');
    const consent = AiConsentView.parse((await grantOnce(approver.browser, src.id, 'top')).body);
    assert.equal(calls.length, n + 1);

    // The top tier taken away (the allowance stays on, so the approval stays): the run is refused at its start, and a
    // top-tier preview made before is refused when it is sent, under the provider's lock.
    const pendingTop = await preview(approver.browser, { sourceId: src.id, tier: 'top' });
    await allow(approver.id, { anthropic: 2, openai: 1 }, false);
    refused(await approver.browser.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id, tier: 'top' }), 403, 'role_not_allowed', 'ai_top_tier');
    refused(await approver.browser.post('/v1/ai/execute', { previewId: pendingTop.previewId }), 403, 'role_not_allowed', 'ai_top_tier');
    assert.equal(calls.length, n + 1, 'nothing more was sent');
    // The owner holds the top tier by role.
    const ownerTop = await preview(owner, { sourceId: src.id, tier: 'top' });
    await executed(owner, ownerTop.previewId);
  });

  test('§10.4 a standing approval is refused for an approver, with or without the allowance', async () => {
    const approver = await join('approver');
    const standing = { mode: 'standing', subject: { kind: 'workspace' }, provider: 'anthropic', tasks: [{ task: 'find_decisions', tier: 'mid' }], currentPassword: 'a long member password' };
    refused(await approver.browser.post('/v1/ai/consents', standing), 403, 'role_not_allowed');
    await allow(approver.id, { anthropic: 1, openai: 1 }, true);
    refused(await approver.browser.post('/v1/ai/consents', standing), 403, 'role_not_allowed', 'manage_caps');
    refused(await approver.browser.post('/v1/ai/consents', { ...standing, currentPassword: OWNER_PASSWORD }), 403, 'role_not_allowed', 'manage_caps');
    assert.equal(Number((await sql(`SELECT count(*) FROM ai_consent WHERE granted_by_actor_id = $1`, [approver.id])).rows[0].count), 0);
  });

  test('§10.5 taking it away stops the next request, also one already on its way; a reserved call finishes and is counted; approvals stay to withdraw; turning it on again ends them', async () => {
    const approver = await join('approver');
    const src = await source('away');
    await allow(approver.id);
    const consent = AiConsentView.parse((await grantOnce(approver.browser, src.id)).body);
    const otherSrc = await source('away-2');
    const second = AiConsentView.parse((await grantOnce(approver.browser, otherSrc.id)).body);
    const n = calls.length;

    // A call already reserved: held at the provider while the owner takes the allowance away. It finishes and counts.
    let release!: () => void;
    provider.state.hold = new Promise<void>(resolve => { release = resolve; });
    const pv = await preview(approver.browser, { sourceId: src.id });
    const onItsWay = approver.browser.post('/v1/ai/execute', { previewId: pv.previewId });
    try {
      for (let i = 0; i < 200 && calls.length === n; i++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(calls.length, n + 1, 'the call reached the provider');
      assert.equal((await removeAllowance(approver.id)).status, 204, 'taking it away does not wait for a call on its way');
    } finally {
      provider.state.hold = null;
      release();
    }
    const finished = await onItsWay;
    assert.equal(finished.status, 200, JSON.stringify(finished.body));
    assert.deepEqual((await sql('SELECT state, actor_id FROM ai_usage WHERE preview_id = $1', [pv.previewId])).rows, [{ state: 'settled', actor_id: approver.id }]);

    // The next request is refused, in every mode, and nothing is sent.
    assert.equal((await mine(approver.browser))?.state, 'off');
    assert.ok(!(await allowedOf(approver.browser)).includes('ai_execute'));
    const next = await preview(approver.browser, { sourceId: src.id });
    refused(await approver.browser.post('/v1/ai/execute', { previewId: next.previewId }), 403, 'role_not_allowed', 'ai_execute');
    refused(await approver.browser.post('/v1/ai/run', { consentId: consent.id, sourceId: src.id }), 403, 'role_not_allowed', 'ai_execute');
    assert.equal(calls.length, n + 1);
    assert.equal((await removeAllowance(approver.id)).status, 204, 'taking away what is off changes nothing');
    assert.equal((await auditOf('member.ai_allowance_removed', approver.id)).length, 1, 'and is not audited twice');

    // One already past its start: the run holds the allowance from the start of its request, and the allowance is taken
    // away when it stores its preview. Sent (`reuse: false`), it is read again under the lock before the cost is
    // reserved; answered from the stored result the held call left (the default), in the reuse's own transaction.
    // Refused either way, nothing sent or used.
    await sql(`CREATE OR REPLACE FUNCTION poii_test_allowance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      UPDATE member_ai_allowance SET allowed = false WHERE actor_id = '${approver.id}'; RETURN NEW; END $$`);
    for (const reuse of [false, undefined]) {
      await sql('UPDATE member_ai_allowance SET allowed = true WHERE actor_id = $1', [approver.id]);
      await sql(`CREATE TRIGGER poii_test_allowance_trigger AFTER INSERT ON ai_preview FOR EACH ROW
        WHEN (NEW.consent_id = '${consent.id}') EXECUTE FUNCTION poii_test_allowance_trigger()`);
      try {
        const body = { consentId: consent.id, sourceId: src.id, ...(reuse === false ? { reuse } : {}) };
        refused(await approver.browser.post('/v1/ai/run', body), 403, 'role_not_allowed', 'ai_execute');
      } finally {
        await sql('DROP TRIGGER IF EXISTS poii_test_allowance_trigger ON ai_preview');
      }
    }
    assert.equal((await auditOf('ai.result_reused', src.id)).length, 0, 'no stored result was used');
    assert.equal(calls.length, n + 1, 'nothing was sent');
    assert.equal(Number((await sql(`SELECT count(*) FROM ai_usage WHERE consent_id = $1`, [consent.id])).rows[0].count), 0, 'nothing reserved');

    // The approvals stay while it is off: the approver lists them and withdraws their own.
    const listed = AiConsentsResponse.parse((await approver.browser.get('/v1/ai/consents')).body);
    assert.deepEqual(listed.consents.map(c => [c.id, c.state]).sort(), [[consent.id, 'in_force'], [second.id, 'in_force']].sort());
    assert.equal((await approver.browser.del(`/v1/ai/consents/${second.id}`)).status, 204);

    // Turning it on again starts with no approvals: those still in force end as withdrawn by the owner.
    const again = await setAllowance(approver.id, { dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: false, currentPassword: OWNER_PASSWORD });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const after = AiConsentsResponse.parse((await approver.browser.get('/v1/ai/consents')).body).consents;
    const ended = after.find(c => c.id === consent.id)!;
    assert.deepEqual([ended.state, ended.endReason, ended.endedByActorId], ['ended', 'withdrawn', ownerId]);
    assert.equal(after.find(c => c.id === second.id)!.endedByActorId, approver.id, 'the one they withdrew stays theirs');
    const endedAudit = await auditOf('ai.consent_ended', consent.id);
    assert.deepEqual([endedAudit.at(-1)!.cause, endedAudit.at(-1)!.reason, endedAudit.at(-1)!.actorId], ['ai_allowance_set', 'withdrawn', ownerId]);
    assert.equal((await auditOf('member.ai_allowance_set', approver.id)).at(-1)!.consentsEnded, 1);
    // A change while it is on keeps the approvals.
    const kept = AiConsentView.parse((await grantOnce(approver.browser, src.id)).body);
    await allow(approver.id, { anthropic: 0.75, openai: 1 });
    assert.equal(AiConsentsResponse.parse((await approver.browser.get('/v1/ai/consents')).body).consents.find(c => c.id === kept.id)!.state, 'in_force');
  });

  test('ADR-0021 organising is sent under the same allowance: refused without it, sent within it, stopped when it is taken away, also on its way', async () => {
    const approver = await join('approver');
    const src = await source('organise');
    // MOCKED: the recorded Anthropic answer with its text replaced by an organising answer that suggests nothing.
    const ok = recorded('anthropic.messages.ok.json');
    const body = structuredClone(ok.body) as { content: Array<{ type: string; text?: string }> };
    body.content = body.content.map(part => (part.type === 'text' ? { ...part, text: JSON.stringify({ suggestions: [] }) } : part));
    const organising: Recorded = { ...ok, _mocked: `${ok._mocked} Text replaced by an organising answer in the test.`, body };
    const before = provider.state.answer;
    provider.state.answer = () => organising;
    const n = calls.length;
    try {
      // Without the allowance the approver previews organising (to propose), but sending it is refused.
      const first = await preview(approver.browser, { task: 'organise', sourceId: src.id });
      assert.ok(first.organise, 'an organising preview');
      refused(await approver.browser.post('/v1/ai/execute', { previewId: first.previewId }), 403, 'role_not_allowed', 'ai_execute');
      assert.equal(calls.length, n, 'nothing was sent');

      // With it, the same preview is sent, reserved and settled in the approver's own ledger; suggestions only, no records.
      await allow(approver.id);
      const sent = await executed(approver.browser, first.previewId);
      assert.ok(sent.organise, 'an organising reply');
      assert.deepEqual(sent.records, []);
      assert.ok(sent.storedResultId, 'the complete answer was kept for reuse');
      assert.equal(calls.length, n + 1);
      assert.deepEqual((await sql('SELECT state, actor_id, task FROM ai_usage WHERE preview_id = $1', [first.previewId])).rows,
        [{ state: 'settled', actor_id: approver.id, task: 'organise' }]);
      assert.equal((await mine(approver.browser))!.providers.find(p => p.provider === 'anthropic')!.calls, 1, 'their own figures count it');

      // Taken away while a request is on its way, after the request's own start: the allowance is read again under the
      // provider's lock, in the transaction that would reserve the cost (reached with a trigger on the preview's claim).
      // Refused, nothing reserved or sent, and the preview is left unused.
      const pending = await preview(approver.browser, { task: 'organise', sourceId: src.id, scope: 'all' });
      assert.equal(pending.reuse?.resultId, sent.storedResultId, 'the stored answer is offered for the same text');
      await sql(`CREATE OR REPLACE FUNCTION poii_test_organise_allowance_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        UPDATE member_ai_allowance SET allowed = false WHERE actor_id = '${approver.id}'; RETURN NEW; END $$`);
      await sql(`CREATE TRIGGER poii_test_organise_allowance_trigger AFTER UPDATE ON ai_preview FOR EACH ROW
        WHEN (NEW.id = '${pending.previewId}' AND NEW.executed_at IS NOT NULL) EXECUTE FUNCTION poii_test_organise_allowance_trigger()`);
      try {
        refused(await approver.browser.post('/v1/ai/execute', { previewId: pending.previewId }), 403, 'role_not_allowed', 'ai_execute');
      } finally {
        await sql('DROP TRIGGER IF EXISTS poii_test_organise_allowance_trigger ON ai_preview');
      }
      assert.equal(calls.length, n + 1, 'nothing more was sent');
      assert.equal(Number((await sql('SELECT count(*) FROM ai_usage WHERE preview_id = $1', [pending.previewId])).rows[0].count), 0, 'nothing reserved');
      assert.equal((await sql('SELECT executed_at FROM ai_preview WHERE id = $1', [pending.previewId])).rows[0].executed_at, null);

      // Taken away by the owner: the next organising request is refused, sent or answered from the stored result.
      assert.equal((await removeAllowance(approver.id)).status, 204);
      refused(await approver.browser.post('/v1/ai/execute', { previewId: pending.previewId }), 403, 'role_not_allowed', 'ai_execute');
      refused(await approver.browser.post('/v1/ai/execute', { previewId: pending.previewId, reuse: true }), 403, 'role_not_allowed', 'ai_execute');
      assert.equal(calls.length, n + 1, 'nothing more was sent');
      assert.equal((await auditOf('ai.result_reused', src.id)).length, 0, 'no stored result was used');
      assert.equal(Number((await sql('SELECT count(*) FROM ai_usage WHERE actor_id = $1', [approver.id])).rows[0].count), 1);
    } finally {
      provider.state.answer = before;
    }
  });

  test('§10.6 viewers, the owner and tokens never get it; only an active approver can be allowed AI', async () => {
    const viewer = await join('viewer');
    const approver = await join('approver');
    const removed = await join('approver');
    const minted = await owner.post('/v1/tokens', { name: `allowance probe ${run}`, scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: minted.body.secret });
    const body = { dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: true, currentPassword: OWNER_PASSWORD };
    refused(await setAllowance(viewer.id, body), 409, 'ai_allowance_approvers_only');
    refused(await setAllowance(ownerId, body), 409, 'ai_allowance_approvers_only');
    refused(await setAllowance('01900000-0000-7000-8000-00000000abcd', body), 404, 'not_found');
    assert.equal((await owner.del(`/v1/people/${removed.id}`)).status, 204);
    refused(await setAllowance(removed.id, body), 409, 'ai_allowance_approvers_only');
    assert.equal(Number((await sql('SELECT count(*) FROM member_ai_allowance WHERE actor_id = ANY($1::uuid[])', [[viewer.id, ownerId, removed.id]])).rows[0].count), 0);

    // Who may set or take it away: the owner (manage_people and manage_caps), never an approver, a viewer or a token.
    await allow(approver.id);
    for (const [who, code] of [[approver.browser, 'role_not_allowed'], [viewer.browser, 'role_not_allowed'], [token, 'authority_required']] as const) {
      refused(await setAllowance(approver.id, body, who), 403, code);
      refused(await removeAllowance(approver.id, who), 403, code);
      refused(await setAllowance(viewer.id, body, who), 403, code);
    }
    assert.equal((await mine(approver.browser))?.topTierAllowed, false, 'nothing changed');

    // Only an approver has an allowance to read; the owner, a viewer and a token get null and never ai_execute from it.
    for (const who of [owner, viewer.browser, token]) assert.equal(await mine(who), null);
    assert.ok(!(await allowedOf(viewer.browser)).includes('ai_execute'));
    const people = PeopleResponse.parse((await owner.get('/v1/people')).body);
    for (const m of people.members) {
      if (m.actorId === approver.id) assert.equal(m.aiAllowance?.state, 'on');
      else if (m.role !== 'approver' || m.removedAt) assert.equal(m.aiAllowance, null, `${m.role} ${m.removedAt ? 'removed' : ''}`);
    }
    // A token of the owner's and a viewer cannot execute.
    const src = await source('never');
    const pv = await preview(owner, { sourceId: src.id });
    refused(await token.post('/v1/ai/execute', { previewId: pv.previewId }), 403, 'authority_required');
    refused(await viewer.browser.post('/v1/ai/execute', { previewId: pv.previewId }), 403, 'role_not_allowed', 'ai_execute');
  });

  test('§10.7 setting it: bounds, Idempotency-Key never replays it, and every change is audited without a password', async () => {
    const approver = await join('approver');
    for (const dailyCapUsd of [
      { anthropic: 100.01, openai: 1 }, { anthropic: 1.234, openai: 1 }, { anthropic: -1, openai: 1 }, { anthropic: 1 }, { anthropic: 1, openai: 1, other: 1 },
    ]) {
      refused(await setAllowance(approver.id, { dailyCapUsd, topTierAllowed: false, currentPassword: OWNER_PASSWORD }), 400, 'validation_failed');
    }
    refused(await setAllowance(approver.id, { dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: false }), 400, 'validation_failed');
    assert.equal(Number((await sql('SELECT count(*) FROM member_ai_allowance WHERE actor_id = $1', [approver.id])).rows[0].count), 0);

    const view = await allow(approver.id, { anthropic: 100, openai: 0 }, true);
    assert.deepEqual(view.providers.map(p => p.dailyCapUsd), [100, 0]);
    const set = (await auditOf('member.ai_allowance_set', approver.id)).at(-1)!;
    assert.deepEqual([set.allowed, set.topTierAllowed, set.dailyCapUsd, set.previous!.allowed, set.consentsEnded, set.actorId], [
      true, true, { anthropic: 100, openai: 0 }, false, 0, ownerId,
    ]);
    // Zero stops their AI with that provider at once.
    const src = await source('zero');
    const n = calls.length;
    const pv = await preview(approver.browser, { sourceId: src.id, provider: 'openai' });
    const zero = await approver.browser.post('/v1/ai/execute', { previewId: pv.previewId });
    refused(zero, 409, 'cap_reached');
    assert.equal(zero.body.details.scope, 'person');
    assert.equal(calls.length, n);

    assert.equal((await removeAllowance(approver.id)).status, 204);
    const removedAudit = (await auditOf('member.ai_allowance_removed', approver.id)).at(-1)!;
    assert.deepEqual([removedAudit.previous!.allowed, removedAudit.previous!.dailyCapUsd, removedAudit.actorId], [true, { anthropic: 100, openai: 0 }, ownerId]);
    // The limits are kept for the next time.
    const off = (await mine(approver.browser))!;
    assert.deepEqual([off.state, off.providers.map(p => p.dailyCapUsd)], ['off', [100, 0]]);
  });

  test('under local-owner there is no password to enter again: setting an allowance is refused with ai_allowance_needs_local_signin', async () => {
    const other = await createFreshDatabase();
    const local = await startAiApi(other.url, (settings, db) => provider.build(settings, db));
    try {
      const r = await fetch(`${local.base}/v1/people/01900000-0000-7000-8000-00000000abcd/ai-allowance`, {
        method: 'PUT', headers: { 'content-type': 'application/json', accept: 'application/json', 'x-poii-csrf': '1' },
        body: JSON.stringify({ dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: false, currentPassword: 'anything at all' }),
      }).then(async res => ({ status: res.status, body: await res.json() as any }));
      refused(r, 409, 'ai_allowance_needs_local_signin');
      assert.equal((await local.db.pool.query('SELECT count(*)::int AS n FROM member_ai_allowance')).rows[0].n, 0);
    } finally {
      await local.close();
      await other.drop();
    }
  });

  // Last: three wrong passwords make even the right one wait for 10 seconds, for the owner everywhere.
  test('§10.7 a wrong password is refused and audited without it; attempts are counted together with the caps page (429)', async () => {
    const approver = await join('approver');
    const attacker = session(api.base);
    assert.equal((await attacker.signIn()).status, 200);
    // With an Idempotency-Key, a success is never replayed to a later attempt: the next one is checked again.
    const key = `allowance-${run}`;
    const good = await setAllowance(approver.id, { dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: false, currentPassword: OWNER_PASSWORD }, attacker, { 'idempotency-key': key });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    const wrong = { dailyCapUsd: { anthropic: 5, openai: 5 }, topTierAllowed: true, currentPassword: 'not the password' };
    refused(await setAllowance(approver.id, wrong, attacker, { 'idempotency-key': key }), 403, 'wrong_password');
    const refusedAudit = (await auditOf('member.ai_allowance_refused', approver.id)).at(-1)!;
    assert.deepEqual([refusedAudit.reason, refusedAudit.actorId], ['wrong_password', ownerId]);
    refused(await setAllowance(approver.id, wrong, attacker), 403, 'wrong_password');
    // The third wrong attempt is on the caps page: the same limiter.
    assert.equal((await attacker.call('PUT', '/v1/ai/caps', { provider: 'openai', period: 'daily', capUsd: 3, currentPassword: 'not the password' })).status, 403);
    const blocked = await setAllowance(approver.id, { ...wrong, currentPassword: OWNER_PASSWORD }, attacker);
    refused(blocked, 429, 'rate_limited');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    const now = (await mine(approver.browser))!;
    assert.deepEqual([now.topTierAllowed, now.providers.map(p => p.dailyCapUsd)], [false, [1, 1]], 'nothing changed');
    const everyAudit = JSON.stringify((await sql('SELECT details FROM audit_event')).rows);
    assert.ok(!everyAudit.includes(OWNER_PASSWORD) && !everyAudit.includes('not the password'), 'no password in any audit event');
  });
});
