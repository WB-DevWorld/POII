// The audit log (ADR-0016 §4) through real HTTP against a fresh database: off by default, who may read it, pages,
// filters, the export and its own audit event. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AuditListResponse, CreatedInvitationResponse, MeResponse } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import { auditLogSetting } from '../src/auth/settings.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, workspace } from '../src/db/schema/index.js';
import { csvLine } from '../src/modules/identity/audit-csv.js';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

test('csv: every field quoted, quotes doubled, and nothing a spreadsheet would run as a formula', () => {
  assert.equal(csvLine(['a"b', null, 'x,y\nz', 3]), '"a""b","","x,y\nz","3"\r\n');
  for (const start of ['=', '+', '-', '@', '\t', '\r']) assert.ok(csvLine([`${start}1`]).startsWith(`"'${start}`), JSON.stringify(start));
});

test('the switch: unset, empty and false are off, true is on, anything else stops the start', () => {
  assert.equal(auditLogSetting({}), false);
  assert.equal(auditLogSetting({ POII_AUDIT_LOG_ENABLED: '' }), false);
  assert.equal(auditLogSetting({ POII_AUDIT_LOG_ENABLED: 'false' }), false);
  assert.equal(auditLogSetting({ POII_AUDIT_LOG_ENABLED: 'true' }), true);
  assert.throws(() => auditLogSetting({ POII_AUDIT_LOG_ENABLED: 'yes' }), /POII_AUDIT_LOG_ENABLED must be true or false/);
});

describe('audit log (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let me: MeResponse;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url, { POII_AUDIT_LOG_ENABLED: 'true' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    me = MeResponse.parse((await owner.get('/v1/me')).body);
  });
  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const list = async (query = '') => {
    const reply = await owner.get(`/v1/audit${query}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return AuditListResponse.parse(reply.body);
  };
  const download = async (query = '') => {
    const reply = await fetch(`${api.base}/v1/audit/export${query}`, { headers: { cookie: owner.cookie! } });
    return { status: reply.status, headers: reply.headers, text: await reply.text() };
  };
  const seed = (rows: Array<{ action: string; at: string; details?: Record<string, unknown>; workspaceId?: string }>) =>
    api.db.orm.insert(auditEvent).values(rows.map(r => ({
      id: newId(), workspaceId: r.workspaceId ?? me.workspace.id, actorId: r.workspaceId ? null : me.actor.id, action: r.action, targetType: 'test',
      at: new Date(r.at), details: r.details ?? {},
    })));

  test('off by default: no route, and me does not offer it', async () => {
    const off = await startSigninApi(database.url);
    try {
      const browser = session(off.base);
      await browser.signIn();
      assert.equal((await browser.get('/v1/audit')).status, 404);
      assert.equal((await browser.get('/v1/audit/export')).status, 404);
      assert.ok(!MeResponse.parse((await browser.get('/v1/me')).body).allowed?.includes('view_audit'));
    } finally {
      await off.close();
    }
    assert.ok(me.allowed?.includes('view_audit'));
  });

  test('only view_audit reads it: not an approver, a viewer, a token or a stranger', async () => {
    for (const role of ['approver', 'viewer'] as const) {
      const { path } = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
      const browser = session(api.base);
      const joined = await browser.post(`/v1/invitations/${path.split('/').pop()}/accept`, { login: `${role}_audit`, password: 'a long member password', displayName: role });
      assert.equal(joined.status, 201);
      for (const route of ['/v1/audit', '/v1/audit/export']) {
        const refused = await browser.get(route);
        assert.equal(refused.status, 403);
        assert.equal(refused.body.error, 'role_not_allowed');
      }
      assert.ok(!MeResponse.parse((await browser.get('/v1/me')).body).allowed?.includes('view_audit'));
    }
    const token = await owner.post('/v1/tokens', { name: 'reader', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(token.status, 201, JSON.stringify(token.body));
    const bearer = session(api.base, { bearer: (token.body as { secret: string }).secret });
    assert.equal((await bearer.get('/v1/me')).status, 200, 'the token works');
    assert.equal((await bearer.get('/v1/audit')).status, 403);
    assert.equal((await session(api.base).get('/v1/audit')).status, 401);
  });

  test('pages go through every event once, newest first, also when many share one moment', async () => {
    await seed(Array.from({ length: 7 }, (_, i) => ({ action: 'test.same_moment', at: '2020-01-01T00:00:00Z', details: { i } })));
    const range = 'from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z&limit=3';
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: AuditListResponse = await list(`?${range}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      seen.push(...page.events.map(e => e.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    assert.equal(pages, 3);
    assert.equal(new Set(seen).size, 7);
    assert.deepEqual(seen, [...seen].sort().reverse());
    const all = await list('?limit=100');
    assert.deepEqual(all.events.map(e => e.at), all.events.map(e => e.at).sort().reverse());
    assert.equal(all.events[0]!.actorDisplayName !== undefined, true);
  });

  test('a page follows on across microseconds a JavaScript date cannot hold', async () => {
    for (const us of ['000001', '000002', '000003']) {
      await api.db.pool.query('INSERT INTO audit_event (id, workspace_id, action, target_type, at) VALUES ($1, $2, $3, $4, $5)',
        [newId(), me.workspace.id, 'test.close', 'test', `2020-02-01T00:00:00.${us}Z`]);
    }
    const first = await list('?from=2020-02-01T00:00:00Z&to=2020-02-02T00:00:00Z&limit=2');
    const second = await list(`?from=2020-02-01T00:00:00Z&to=2020-02-02T00:00:00Z&limit=2&cursor=${first.nextCursor}`);
    assert.equal(new Set([...first.events, ...second.events].map(e => e.id)).size, 3);
    assert.equal(second.nextCursor, null);
  });

  test('filters: area, person and time; details are cut in the list', async () => {
    await seed([
      { action: 'member.removed', at: '2021-01-01T00:00:00Z' }, { action: 'ai.executed', at: '2021-01-01T00:00:01Z' },
      { action: 'share_link.created', at: '2021-01-01T00:00:02Z' }, { action: 'source.created', at: '2021-01-01T00:00:03Z', details: { long: 'x'.repeat(5000) } },
    ]);
    const day = 'from=2021-01-01T00:00:00Z&to=2021-01-02T00:00:00Z';
    for (const [area, action] of [['access', 'member.removed'], ['ai', 'ai.executed'], ['out', 'share_link.created'], ['content', 'source.created']]) {
      assert.deepEqual((await list(`?${day}&area=${area}`)).events.map(e => e.action), [action]);
    }
    const cut = (await list(`?${day}&area=content`)).events[0]!;
    assert.equal(cut.details.length, 300);
    assert.equal(cut.detailsCut, true);
    assert.equal((await list(`?${day}&actorId=${me.actor.id}`)).events.length, 4);
    assert.equal((await list(`?${day}&actorId=${newId()}`)).events.length, 0);
    assert.equal((await list('?to=2021-01-01T00:00:00Z&from=2021-01-01T00:00:00Z')).events.length, 0, 'to is not included');
    for (const bad of ['?limit=101', '?limit=0', '?area=other', '?from=yesterday', '?who=me', '?actorId=1']) assert.equal((await owner.get(`/v1/audit${bad}`)).status, 400, bad);
    for (const cursor of ['x', Buffer.from('2020-99-99T00:00:00.000000Z|0b7a6c1e-2f3d-7a5b-8c9d-0e1f2a3b4c5d').toString('base64url')]) {
      const reply = await owner.get(`/v1/audit?cursor=${cursor}`);
      assert.equal(reply.status, 400);
      assert.equal(reply.body.error, 'invalid_cursor');
    }
  });

  test('another workspace is never listed or exported', async () => {
    const other = newId();
    await api.db.orm.insert(workspace).values({ id: other, name: 'Other' });
    await seed([{ action: 'secret.other_workspace', at: '2022-01-01T00:00:00Z', workspaceId: other }]);
    assert.equal((await list('?from=2022-01-01T00:00:00Z&to=2022-01-02T00:00:00Z')).events.length, 0);
    assert.ok(!(await download('?format=jsonl')).text.includes('secret.other_workspace'));
  });

  test('the export holds every event over many batches, whole, and is itself audited', async () => {
    await seed(Array.from({ length: 2345 }, (_, i) => ({ action: 'test.bulk', at: '2023-01-01T00:00:00Z', details: { i, text: '=1+1' } })));
    await api.db.orm.update(actor).set({ displayName: '=cmd()' }).where(eq(actor.id, me.actor.id));
    const range = 'from=2023-01-01T00:00:00Z&to=2023-01-02T00:00:00Z';
    const jsonl = await download(`?${range}&format=jsonl`);
    assert.equal(jsonl.status, 200);
    assert.match(jsonl.headers.get('content-disposition')!, /^attachment; filename="poii-audit-log-2023-01-02\.jsonl"$/);
    assert.equal(jsonl.headers.get('cache-control'), 'private, no-store');
    const events = jsonl.text.trimEnd().split('\n').map(line => JSON.parse(line) as { id: string; details: { i: number } });
    assert.equal(new Set(events.map(e => e.id)).size, 2345);
    assert.equal(new Set(events.map(e => e.details.i)).size, 2345);
    const csv = await download(`?${range}`);
    const lines = csv.text.trimEnd().split('\r\n');
    assert.equal(lines.length, 2346);
    assert.ok(lines[0]!.startsWith('"at","actorId","actorDisplayName","action"'));
    assert.ok(lines[1]!.includes('"\'=cmd()"'), 'a name that is a formula is plain text');
    const noted = (await list('?area=out&limit=100')).events.filter(e => e.action === 'audit.exported');
    assert.ok(noted.length >= 2);
    assert.equal(JSON.parse(noted[0]!.details).format, 'csv');
    const whole = await download('?format=jsonl');
    const exports = whole.text.split('\n').filter(l => l.includes('"audit.exported"')).length;
    assert.equal((await list('?area=out&limit=100')).events.filter(e => e.action === 'audit.exported').length, exports + 1, 'a file does not list its own export');
  });
});
