// ADR-0015 §11 (release one, step 6, first slice): daily AI caps, and caps only the owner changes, with the password
// entered again, audited. Integration tests through the real HTTP API and freshly migrated PostgreSQL databases.
// MOCKED: every provider response is a hand-written file from test/recorded/, replayed by a stub fetch injected into the
// provider clients (no live provider is ever called; the keys are fake). The clock of the AI execution is frozen and
// moved by the tests, so a UTC day can end inside a test. Everything else is real: HTTP, NestJS, Drizzle, PostgreSQL,
// Better Auth's password check, disclosure, the ledger and its reservations.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, AiCapsResponse, AiPreviewResponse, AiStatusResponse, AiUsageResponse, CreatedInvitationResponse,
  MeResponse,
} from '@poii/contracts';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { PasswordAttempts } from '../src/modules/ai/ai-caps.service.js';
import type { AiProviderName, FetchLike } from '../src/ports/ai-execution.js';
import { FAKE_KEY, recorded, startAiApi } from './ai.helpers.js';
import { DAY, fromNow, OWNER_PASSWORD, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, type Client, type TestApi } from './helpers.js';

const usd = (n: number) => Math.round(n * 1_000_000);

describe('daily AI caps (integration, MOCKED provider responses, frozen clock)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  let clock = new Date('2026-12-03T10:00:00.000Z');
  const calls: string[] = [];
  /** While set, the provider answers only once it resolves (a call in flight). */
  let hold: Promise<void> | null = null;
  const run = nonce();

  // MOCKED provider: every call answers with the recorded success response of its provider.
  const fetchStub: FetchLike = async url => {
    calls.push(url);
    if (hold) await hold;
    const answer = recorded(url.includes('anthropic') ? 'anthropic.messages.ok.json' : 'openai.responses.ok.json');
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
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

  /** A settled ledger row: `amount` USD spent with this provider at `at`. */
  async function spent(provider: AiProviderName, amount: number, at: Date, state: 'settled' | 'reserved' = 'settled') {
    await api.db.pool.query(`INSERT INTO ai_usage (id, workspace_id, provider, model, month, preview_id, prompt_sha256, state, reserved_micro_usd,
      actual_micro_usd, created_at) VALUES (gen_random_uuid(), $1, $2, 'test', $3, gen_random_uuid(), 'x', $4, $5, $6, $7)`,
    [await workspaceId(), provider, at.toISOString().slice(0, 7), state, usd(amount), state === 'settled' ? usd(amount) : null, at]);
  }

  async function previewFor(provider: AiProviderName, tag: string) {
    const content = `Cap probe ${run} ${tag}: Decision: keep the manual path at the cap.`;
    const src = await c.post('/v1/sources', { title: `Daily cap ${run} ${tag}`, kind: 'paste', content });
    assert.equal(src.status, 201, JSON.stringify(src.body));
    const p = await c.post('/v1/ai/preview', { sourceId: src.body.id, provider });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    return AiPreviewResponse.parse(p.body);
  }

  const usage = async () => AiUsageResponse.parse((await c.get('/v1/ai/usage')).body);
  const auditOf = async (action: string) => (await api.db.pool.query('SELECT details FROM audit_event WHERE action = $1 ORDER BY at, id', [action])).rows
    .map(r => r.details as Record<string, any>);

  test('usage shows the day next to the month: cap, spent, reserved and remaining for today, and when the day resets', async () => {
    clock = new Date('2026-12-03T10:00:00.000Z');
    const u = await usage();
    assert.equal(u.month, '2026-12');
    assert.equal(u.day, '2026-12-03');
    assert.equal(u.dayResetsAt, '2026-12-04T00:00:00.000Z');
    assert.equal(u.monthResetsAt, '2027-01-01T00:00:00.000Z');
    assert.deepEqual(u.providers.map(p => [p.provider, p.capUsd, p.daily]), [
      ['anthropic', 20, { capUsd: 2, spentUsd: 0, reservedUsd: 0, remainingUsd: 2, calls: 0 }],
      ['openai', 30, { capUsd: 2, spentUsd: 0, reservedUsd: 0, remainingUsd: 2, calls: 0 }],
    ]);
    const status = AiStatusResponse.parse((await c.get('/v1/ai/status')).body);
    assert.deepEqual(status.providers.map(p => [p.provider, p.monthlyCapUsd, p.dailyCapUsd]), [['anthropic', 20, 2], ['openai', 30, 2]]);
  });

  test('the daily cap stops a call at the limit while the month still has room; the refusal says daily; nothing is sent', async () => {
    clock = new Date('2026-12-03T10:00:00.000Z');
    await spent('anthropic', 1.99, new Date('2026-12-03T08:00:00.000Z'));
    const pv = await previewFor('anthropic', 'daily');
    assert.equal(pv.dailyCapUsd, 2);
    assert.equal(pv.remainingDailyCapUsd, 0.01);
    assert.equal(pv.remainingCapUsd, 18.01, 'the month still has room');
    assert.ok(pv.estimatedCostUsd > 0.01);
    const before = calls.length;
    const r = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'cap_reached');
    assert.match(r.body.message, /daily cap for 2026-12-03/);
    const d = r.body.details;
    assert.equal(d.period, 'daily');
    assert.deepEqual([d.provider, d.capUsd, d.spentUsd, d.remainingUsd, d.day, d.month], ['anthropic', 2, 1.99, 0.01, '2026-12-03', '2026-12']);
    assert.equal(d.resetsAt, '2026-12-04T00:00:00.000Z');
    assert.equal(d.monthly.remainingUsd, 18.01);
    assert.equal(d.daily.remainingUsd, 0.01);
    assert.equal(calls.length, before, 'nothing was sent');
    const audited = (await auditOf('ai.cap_reached')).at(-1)!;
    assert.equal(audited.period, 'daily');
    assert.equal(audited.previewId, pv.previewId);
  });

  test('the reverse: the monthly cap stops a call while today still has room, and the refusal says monthly', async () => {
    clock = new Date('2026-12-03T10:00:00.000Z');
    await spent('openai', 30, new Date('2026-12-02T12:00:00.000Z'));
    const pv = await previewFor('openai', 'monthly');
    assert.equal(pv.remainingCapUsd, 0);
    assert.equal(pv.remainingDailyCapUsd, 2, 'yesterday does not count against today');
    const before = calls.length;
    const r = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'cap_reached');
    assert.equal(r.body.details.period, 'monthly');
    assert.deepEqual([r.body.details.capUsd, r.body.details.remainingUsd, r.body.details.resetsAt], [30, 0, '2027-01-01T00:00:00.000Z']);
    assert.equal(r.body.details.daily.remainingUsd, 2);
    assert.equal(calls.length, before, 'nothing was sent');
  });

  test('the UTC day rolls over at midnight: refused at 23:59:59.999, the same preview goes through at 00:00:00.000', async () => {
    // Today's anthropic ledger holds 1.99 USD from the daily test.
    clock = new Date('2026-12-03T23:59:59.000Z');
    const pv = await previewFor('anthropic', 'rollover');
    clock = new Date('2026-12-03T23:59:59.999Z');
    const refused = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.details.period, 'daily');
    const before = calls.length;
    clock = new Date('2026-12-04T00:00:00.000Z');
    const sent = await c.post('/v1/ai/execute', { previewId: pv.previewId });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(calls.length, before + 1, 'sent once, on the new day');
    const u = await usage();
    assert.equal(u.day, '2026-12-04');
    assert.equal(u.dayResetsAt, '2026-12-05T00:00:00.000Z');
    const anthropic = u.providers.find(p => p.provider === 'anthropic')!;
    // The recorded usage: 1834 input and 412 output tokens at 4 and 20 USD per MTok.
    assert.deepEqual(anthropic.daily, { capUsd: 2, spentUsd: 0.015576, reservedUsd: 0, remainingUsd: 1.984424, calls: 1 });
    assert.equal(anthropic.spentUsd, 2.005576, 'the month counts both days');
    const row = (await api.db.pool.query('SELECT created_at FROM ai_usage WHERE preview_id = $1', [pv.previewId])).rows[0];
    assert.equal((row.created_at as Date).toISOString(), '2026-12-04T00:00:00.000Z', 'the reservation is dated by the clock that chose the day');
  });

  test('reservations count: a call in flight holds its estimate against the day, and a second call that would not fit is refused', async () => {
    clock = new Date('2026-12-05T09:00:00.000Z');
    await spent('anthropic', 1.75, new Date('2026-12-05T08:00:00.000Z'));
    const first = await previewFor('anthropic', 'in-flight-1');
    const second = await previewFor('anthropic', 'in-flight-2');
    assert.ok(first.estimatedCostUsd < 0.25 && first.estimatedCostUsd * 2 > 0.25, `each fits alone, not both: ${first.estimatedCostUsd}`);
    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    const inFlight = c.post('/v1/ai/execute', { previewId: first.previewId });
    try {
      // Wait until the first call's reservation is committed and its provider call is waiting.
      for (let i = 0; i < 100; i++) {
        const rows = (await api.db.pool.query('SELECT state FROM ai_usage WHERE preview_id = $1', [first.previewId])).rows;
        if (rows[0]?.state === 'reserved') break;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      const during = (await usage()).providers.find(p => p.provider === 'anthropic')!.daily;
      assert.equal(during.reservedUsd, first.estimatedCostUsd, 'the call in flight is reserved');
      assert.equal(during.spentUsd, 1.75);
      const refused = await c.post('/v1/ai/execute', { previewId: second.previewId });
      assert.equal(refused.status, 409, JSON.stringify(refused.body));
      assert.equal(refused.body.details.period, 'daily');
      assert.equal(refused.body.details.reservedUsd, first.estimatedCostUsd);
    } finally {
      release();
      hold = null;
    }
    assert.equal((await inFlight).status, 200);
    // Settled at the reported cost, the reservation no longer holds the estimate: the second call fits now.
    const after = (await usage()).providers.find(p => p.provider === 'anthropic')!.daily;
    assert.deepEqual([after.reservedUsd, after.spentUsd], [0, 1.765576]);
    assert.equal((await c.post('/v1/ai/execute', { previewId: second.previewId })).status, 200);
  });

  test('a stored cap beats the setting, higher or lower; 0 stops the provider; status, usage and GET /v1/ai/caps show it', async () => {
    clock = new Date('2026-12-06T09:00:00.000Z');
    await spent('anthropic', 1.99, new Date('2026-12-06T08:00:00.000Z'));
    const pv = await previewFor('anthropic', 'stored');
    assert.equal((await c.post('/v1/ai/execute', { previewId: pv.previewId })).status, 409, 'the setting (USD 2 a day) refuses');
    const ws = await workspaceId();
    const ownerId = (await c.get('/v1/me')).body.actor.id as string;
    await api.db.pool.query(`INSERT INTO ai_cap (id, workspace_id, provider, period, cap_micro_usd, created_by_actor_id, updated_by_actor_id)
      VALUES (gen_random_uuid(), $1, 'anthropic', 'daily', $2, $3, $3)`, [ws, usd(5), ownerId]);
    const caps = AiCapsResponse.parse((await c.get('/v1/ai/caps')).body);
    const daily = caps.caps.find(x => x.provider === 'anthropic' && x.period === 'daily')!;
    assert.deepEqual([daily.capUsd, daily.source, daily.settingCapUsd, daily.changedByActorId], [5, 'stored', 2, ownerId]);
    assert.deepEqual(caps.caps.filter(x => x.source === 'setting').map(x => [x.provider, x.period, x.capUsd]), [
      ['anthropic', 'monthly', 20], ['openai', 'daily', 2], ['openai', 'monthly', 30],
    ]);
    assert.equal(caps.canChange, false, 'local-owner has no password to enter again');
    assert.equal(AiStatusResponse.parse((await c.get('/v1/ai/status')).body).providers[0]!.dailyCapUsd, 5);
    const day = (await usage()).providers.find(p => p.provider === 'anthropic')!.daily;
    assert.deepEqual([day.capUsd, day.remainingUsd], [5, 3.01]);
    assert.equal((await c.post('/v1/ai/execute', { previewId: pv.previewId })).status, 200, 'the stored cap (USD 5) lets it through');

    // 0 stops the provider for the period.
    await api.db.pool.query(`INSERT INTO ai_cap (id, workspace_id, provider, period, cap_micro_usd, created_by_actor_id, updated_by_actor_id)
      VALUES (gen_random_uuid(), $1, 'anthropic', 'monthly', 0, $2, $2)`, [ws, ownerId]);
    const stopped = await previewFor('anthropic', 'stopped');
    assert.deepEqual([stopped.monthlyCapUsd, stopped.remainingCapUsd], [0, 0]);
    const refused = await c.post('/v1/ai/execute', { previewId: stopped.previewId });
    assert.equal(refused.status, 409);
    assert.deepEqual([refused.body.error, refused.body.details.period, refused.body.details.capUsd], ['cap_reached', 'monthly', 0]);
    await api.db.pool.query('DELETE FROM ai_cap');
  });

  test('under local-owner there is no password to enter again: a change is refused with caps_need_local_signin', async () => {
    const r = await fetch(`${api.base}/v1/ai/caps`, {
      method: 'PUT', headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ provider: 'anthropic', period: 'daily', capUsd: 50, currentPassword: 'anything at all' }),
    }).then(async res => ({ status: res.status, body: await res.json() as any }));
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'caps_need_local_signin');
    assert.equal((await api.db.pool.query('SELECT count(*)::int AS n FROM ai_cap')).rows[0].n, 0);
  });
});

describe('changing AI caps under local-signin (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerActorId: string;
  let logins = 0;

  before(async () => {
    database = await createFreshDatabase();
    // AI on with fake keys, so status and usage answer; nothing here executes, so no provider is ever called.
    api = await startSigninApi(database.url, { POII_AI_ENABLED: 'true', ANTHROPIC_API_KEY: FAKE_KEY, OPENAI_API_KEY: FAKE_KEY });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerActorId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const put = (who: Browserish, body: Record<string, unknown>, headers?: Record<string, string>) => who.call('PUT', '/v1/ai/caps', body, headers);
  const caps = async (who: Browserish = owner) => AiCapsResponse.parse((await who.get('/v1/ai/caps')).body);
  const capOf = (all: AiCapsResponse, provider: string, period: string) => all.caps.find(x => x.provider === provider && x.period === period)!;
  const storedRows = async () => (await api.db.pool.query('SELECT provider, period, cap_micro_usd FROM ai_cap ORDER BY provider, period')).rows;

  async function join(role: 'approver' | 'viewer') {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const login = `${role}${++logins}_${Date.now() % 100000}`;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login, password: 'a long member password', displayName: `${role} ${logins}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    return browser;
  }

  test('only the owner can change caps: an approver, a viewer and a token are refused with 403; everyone may read them', async () => {
    const approver = await join('approver');
    const viewer = await join('viewer');
    const minted = await owner.post('/v1/tokens', { name: 'caps probe', scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: minted.body.secret });
    const change = { provider: 'anthropic', period: 'daily', capUsd: 50, currentPassword: OWNER_PASSWORD };
    for (const [who, code] of [[approver, 'role_not_allowed'], [viewer, 'role_not_allowed'], [token, 'authority_required']] as const) {
      const r = await put(who, change);
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.error, code);
    }
    assert.deepEqual((await put(approver, change)).body.details, { role: 'approver', capability: 'manage_caps' });
    assert.deepEqual(await storedRows(), [], 'nothing was stored');
    for (const who of [approver, viewer, token]) {
      const seen = await caps(who);
      assert.equal(seen.canChange, false);
      assert.equal(capOf(seen, 'anthropic', 'daily').capUsd, 2);
    }
    assert.ok(MeResponse.parse((await owner.get('/v1/me')).body).allowed!.includes('manage_caps'));
    assert.ok(!MeResponse.parse((await approver.get('/v1/me')).body).allowed!.includes('manage_caps'));
    assert.equal((await caps()).canChange, true);
  });

  test('the owner changes caps with the password: stored, in force at once, audited with the old and new values, never the password', async () => {
    const idempotencyKey = `caps-${nonce()}`;
    const r = await put(owner, { provider: 'anthropic', period: 'daily', capUsd: 5, currentPassword: OWNER_PASSWORD }, { 'idempotency-key': idempotencyKey });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const after = AiCapsResponse.parse(r.body);
    const daily = capOf(after, 'anthropic', 'daily');
    assert.deepEqual([daily.capUsd, daily.source, daily.settingCapUsd, daily.changedByActorId], [5, 'stored', 2, ownerActorId]);
    assert.ok(daily.changedAt);
    assert.ok(!JSON.stringify(r.body).includes(OWNER_PASSWORD));
    // A stored cap beats the setting everywhere the caps are shown.
    const status = AiStatusResponse.parse((await owner.get('/v1/ai/status')).body);
    assert.deepEqual(status.providers.map(p => [p.provider, p.dailyCapUsd, p.monthlyCapUsd]), [['anthropic', 5, 20], ['openai', 2, 30]]);
    const usage = AiUsageResponse.parse((await owner.get('/v1/ai/usage')).body);
    assert.equal(usage.providers[0]!.daily.capUsd, 5);
    // The other three in a row, then the first one again down to 0 (stopped): right passwords are not rate limited.
    for (const [provider, period, capUsd] of [['anthropic', 'monthly', 25.5], ['openai', 'daily', 1], ['openai', 'monthly', 1000], ['anthropic', 'daily', 0]] as const) {
      const again = await put(owner, { provider, period, capUsd, currentPassword: OWNER_PASSWORD });
      assert.equal(again.status, 200, `${provider} ${period}: ${JSON.stringify(again.body)}`);
    }
    assert.deepEqual(await storedRows(), [
      { provider: 'anthropic', period: 'daily', cap_micro_usd: '0' }, { provider: 'anthropic', period: 'monthly', cap_micro_usd: '25500000' },
      { provider: 'openai', period: 'daily', cap_micro_usd: '1000000' }, { provider: 'openai', period: 'monthly', cap_micro_usd: '1000000000' },
    ]);
    const changes = (await api.db.pool.query(`SELECT actor_id, target_type, details FROM audit_event WHERE action = 'ai.cap_changed' ORDER BY at, id`)).rows;
    assert.equal(changes.length, 5);
    assert.deepEqual(changes[0].details, { provider: 'anthropic', period: 'daily', previousCapUsd: 2, previousSource: 'setting', capUsd: 5, settingCapUsd: 2 });
    assert.deepEqual(changes[4].details, { provider: 'anthropic', period: 'daily', previousCapUsd: 5, previousSource: 'stored', capUsd: 0, settingCapUsd: 2 });
    assert.ok(changes.every(row => row.actor_id === ownerActorId && row.target_type === 'ai_cap'));
    // The password is nowhere: not in the audit log, not in a stored reply or request hash (the route is never replayed).
    const everyAudit = JSON.stringify((await api.db.pool.query('SELECT details FROM audit_event')).rows);
    assert.ok(!everyAudit.includes(OWNER_PASSWORD));
    assert.equal((await api.db.pool.query('SELECT count(*)::int AS n FROM idempotency_key WHERE key LIKE $1', [`%${idempotencyKey}`])).rows[0].n, 0);
  });

  test('bounds: whole cents from 0 to USD 100 a day and USD 1,000 a month; anything else is 400 and changes nothing', async () => {
    const before = await storedRows();
    for (const [period, capUsd] of [['daily', 100.01], ['monthly', 1000.01], ['daily', -1], ['daily', 1.005], ['monthly', 'ten']] as const) {
      const r = await put(owner, { provider: 'openai', period, capUsd, currentPassword: OWNER_PASSWORD });
      assert.equal(r.status, 400, `${period} ${capUsd}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, 'validation_failed');
      assert.ok(!JSON.stringify(r.body).includes(OWNER_PASSWORD), 'a refusal never echoes the password');
    }
    assert.equal((await put(owner, { provider: 'mindmesh', period: 'daily', capUsd: 1, currentPassword: OWNER_PASSWORD })).status, 400);
    assert.equal((await put(owner, { provider: 'openai', period: 'weekly', capUsd: 1, currentPassword: OWNER_PASSWORD })).status, 400);
    assert.equal((await put(owner, { provider: 'openai', period: 'daily', capUsd: 1 })).status, 400, 'the password is required');
    assert.deepEqual(await storedRows(), before);
    assert.equal((await put(owner, { provider: 'openai', period: 'daily', capUsd: 100, currentPassword: OWNER_PASSWORD })).status, 200);
    assert.equal((await put(owner, { provider: 'openai', period: 'daily', capUsd: 2.5, currentPassword: OWNER_PASSWORD })).status, 200);
    assert.equal(capOf(await caps(), 'openai', 'daily').capUsd, 2.5);
  });

  // Last: the wrong passwords below use up the owner's allowance for 10 s (right passwords before it gave theirs back).
  test('a wrong password is refused (403 wrong_password), audited without it; after 3 in 10 s even the right one waits (429)', async () => {
    const before = await storedRows();
    const wrong = 'not the owner password at all';
    const r = await put(owner, { provider: 'openai', period: 'monthly', capUsd: 500, currentPassword: wrong });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error, 'wrong_password');
    assert.deepEqual(await storedRows(), before, 'nothing changed');
    const refused = (await api.db.pool.query(`SELECT actor_id, details FROM audit_event WHERE action = 'ai.cap_change_refused'`)).rows;
    assert.equal(refused.length, 1);
    assert.equal(refused[0].actor_id, ownerActorId);
    assert.deepEqual(refused[0].details, { provider: 'openai', period: 'monthly', capUsd: 500, reason: 'wrong_password' });
    assert.ok(!JSON.stringify((await api.db.pool.query('SELECT details FROM audit_event')).rows).includes(wrong));
    assert.equal((await owner.get('/v1/me')).status, 200, 'the session is untouched');

    // Someone else holding a session of the owner, from another address, guesses twice more.
    const attacker = session(api.base);
    assert.equal((await attacker.signIn()).status, 200);
    for (const guess of ['second guess at it', 'third guess at it']) {
      assert.equal((await put(attacker, { provider: 'openai', period: 'daily', capUsd: 99, currentPassword: guess })).status, 403);
    }
    const blocked = await put(attacker, { provider: 'openai', period: 'daily', capUsd: 99, currentPassword: OWNER_PASSWORD });
    assert.equal(blocked.status, 429, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, 'rate_limited');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
    // The limit is per person as well as per address: the owner's own session waits too.
    assert.equal((await put(owner, { provider: 'openai', period: 'daily', capUsd: 99, currentPassword: OWNER_PASSWORD })).status, 429);
    assert.deepEqual(await storedRows(), before, 'nothing changed');
    assert.equal((await api.db.pool.query(`SELECT count(*)::int AS n FROM audit_event WHERE action = 'ai.cap_change_refused'`)).rows[0].n, 3,
      'each wrong password is audited; a request stopped by the limit checks nothing');
  });
});

test('password attempts (unit): 3 per window per key, all keys counted together, right passwords given back, windows end', () => {
  const limiter = new PasswordAttempts(3, 10_000);
  const keys = ['actor:a', 'address:x'];
  for (let i = 0; i < 3; i++) assert.equal(limiter.take(keys, 1_000), null);
  assert.equal(limiter.take(keys, 1_000), 10, 'the fourth waits until the window ends');
  assert.equal(limiter.take(['actor:a', 'address:y'], 5_000), 6, 'the same person from another address waits too');
  assert.equal(limiter.take(['actor:b', 'address:x'], 5_000), 6, 'another person from the same address waits too');
  assert.equal(limiter.take(['actor:b', 'address:z'], 5_000), null);
  assert.equal(limiter.take(keys, 11_000), null, 'a new window');
  const fresh = new PasswordAttempts(3, 10_000);
  for (let i = 0; i < 10; i++) {
    assert.equal(fresh.take(keys, 1_000), null, 'a right password does not use up the allowance');
    fresh.giveBack(keys);
  }
});
