// ADR-0027 work apps over the real API and PostgreSQL, with a simulated app behind the port (no network): off without the
// key, who may, what is stored and shown, reading as a job, background reading, and what a person's changes do to it.
// The adapters themselves: connector-apps.unit.test.ts.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { WorkAppsResponse, WorkAppView } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import type { ConnectorApps } from '../src/adapters/connector-apps.js';
import { configureHttpApp, createApp, createPorts } from '../src/app.module.js';
import { config } from '../src/config.js';
import { createDb, type Db } from '../src/db/client.js';
import { actor, auditEvent, connectorApp, idempotencyKey, job, record, workspaceMember } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { ConnectorAppsService, READ_WORK_APP } from '../src/modules/connector-apps/connector-apps.service.js';
import { ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppPage } from '../src/ports/connector-app.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const KEY = Buffer.alloc(32, 9).toString('base64');
const SECRET = 'github_pat_very-sekret';
const issue = (n: number, text: string): ConnectorAppItem => ({
  key: `github:acme/shop#${n}`, kind: 'issue', title: `acme/shop #${n}: Prices`, url: `https://github.com/acme/shop/issues/${n}`, facts: [],
  content: { messages: [{ speaker: 'ann', at: new Date('2026-12-02T00:00:00Z'), text }] },
});

describe('work apps', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let db: Db;
  let http: Client;
  let service: ConnectorAppsService;
  let runner: JobRunner;
  /** What the simulated app holds, and what it was asked. */
  let pages: Record<string, ConnectorAppPage[]>;
  let refuse: ConnectorAppProblem | Error | null = null;
  let asked: Array<{ place: string; cursor: ConnectorAppCursor | null; byPerson: boolean; secret: string }> = [];
  let onRead: (() => Promise<void>) | null = null;
  let closed = 0;
  let opened = 0;

  before(async () => {
    fresh = await createFreshDatabase();
    const settings = config({ DATABASE_URL: fresh.url, GIT_SHA: 'test', PORT: '0', POII_STORAGE_LOCAL_DIR: `/tmp/poii-work-apps-${process.pid}`, POII_WORK_APPS_ENABLED: 'true', POII_WORK_APPS_ENCRYPTION_KEY: KEY });
    db = createDb(fresh.url, 4);
    const github: ConnectorApps['github'] = {
      app: 'github',
      open: async (where, secret) => {
        if (refuse) throw refuse;
        opened++;
        return {
          account: 'poii-reader', places: where.app === 'github' ? where.repositories : [],
          read: async (place, cursor, options) => {
            asked.push({ place, cursor, byPerson: options.byPerson, secret });
            await onRead?.();
            const at = typeof cursor?.n === 'number' ? cursor.n : 0;
            return pages[place]?.[at] ?? { items: [], cursor: { n: at }, more: false, leftOut: 0 };
          },
          close: async () => { closed++; },
        };
      },
    };
    const ports = { ...createPorts(settings, db), connectorApps: { github } as ConnectorApps };
    const { module } = createApp(settings, db, ports);
    const app = await NestFactory.create(module, { logger: false, bodyParser: false });
    configureHttpApp(app, ports);
    await app.listen(0, '127.0.0.1');
    api = { base: (await app.getUrl()).replace('[::1]', '127.0.0.1'), app, db, settings, ports, storageDir: settings.storageLocalDir, close: async () => { await app.close(); await db.close(); } };
    http = client(api.base);
    service = app.get(ConnectorAppsService);
    runner = app.get(JobRunner);
    await http.get('/v1/me');
  });
  after(async () => {
    await api?.close();
    await fresh?.drop();
  });
  beforeEach(async () => {
    refuse = null;
    onRead = null;
    asked = [];
    pages = {};
    await db.orm.delete(connectorApp);
    await db.orm.delete(job);
  });

  const connect = async (over: Record<string, unknown> = {}) => {
    const reply = await http.post('/v1/connector-apps', { name: 'Shop', settings: { app: 'github', repositories: ['acme/shop'] }, secret: SECRET, ...over });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return WorkAppView.parse(reply.body);
  };
  const view = async (id: string) => WorkAppsResponse.parse((await http.get('/v1/connector-apps')).body).items.find(i => i.id === id)!;
  const read = async (id: string) => {
    const reply = await http.post(`/v1/connector-apps/${id}/read`);
    assert.equal(reply.status, 202, JSON.stringify(reply.body));
    await runner.drain();
    return view(id);
  };
  const sourceFor = async (n: number) => ((await http.get('/v1/sources?archived=all&limit=200')).body as Array<{ id: string; originKey: string; aiAllowed: boolean; kind: string; origin: Record<string, unknown> }>)
    .find(s => s.originKey === `github:acme/shop#${n}`);

  test('off unless switched on: every route answers 404, and /v1/me does not offer it', async () => {
    const off = await startApi(fresh.url);
    try {
      const c = client(off.base);
      for (const reply of [await c.get('/v1/connector-apps'), await c.post('/v1/connector-apps', {}), await c.post(`/v1/connector-apps/${crypto.randomUUID()}/read`)]) assert.equal(reply.status, 404);
      assert.ok(!(await c.get('/v1/me')).body.allowed.includes('manage_work_apps'));
      assert.equal((await c.get('/health/version')).body.workApps, 'off');
    } finally {
      await off.close();
    }
    assert.ok((await http.get('/v1/me')).body.allowed.includes('manage_work_apps'));
    assert.equal((await http.get('/health/version')).body.workApps, 'on');
  });

  test('connecting checks the key first, keeps it encrypted, and never shows, logs or hashes it', async () => {
    refuse = new ConnectorAppProblem('refused', 'GitHub did not accept the token.');
    const body = { name: 'Shop', settings: { app: 'github', repositories: ['acme/shop'] }, secret: SECRET };
    const refused = await http.post('/v1/connector-apps', body);
    assert.deepEqual([refused.status, refused.body.error, refused.body.message], [400, 'work_app_refused', 'GitHub did not accept the token.']);
    assert.equal((await db.orm.select().from(connectorApp)).length, 0);
    refuse = null;
    const reply = await http.post('/v1/connector-apps', body, { 'idempotency-key': 'work-app-1' });
    assert.equal(reply.status, 201);
    const made = WorkAppView.parse(reply.body);
    assert.deepEqual([made.account, made.aiAllowed, made.background, made.nextReadAt, made.state], ['poii-reader', false, false, null, 'ready']);
    const patched = await http.patch(`/v1/connector-apps/${made.id}`, { secret: SECRET }, { 'idempotency-key': 'work-app-2' });
    assert.equal(patched.status, 200);
    const everywhere = JSON.stringify([reply.body, patched.body, await db.orm.select().from(connectorApp), await db.orm.select().from(auditEvent)]);
    assert.ok(!everywhere.includes('sekret'));
    assert.equal((await db.orm.select().from(idempotencyKey)).length, 0, 'no hash of a request that carries the key');
    assert.equal(opened, closed, 'every session is closed');
  });

  test('reading makes sources that are never sent to AI, no records, and nothing twice; a change is a revision', async () => {
    const { id } = await connect({ settings: { app: 'github', repositories: ['acme/shop', 'acme/web'] } });
    pages = { 'acme/shop': [{ items: [issue(1, 'EUR'), issue(2, 'USD')], cursor: { n: 1 }, more: true, leftOut: 1 }, { items: [issue(3, 'GBP')], cursor: { n: 0 }, more: false, leftOut: 0 }] };
    const first = await read(id);
    assert.deepEqual(first.totals, { added: 3, revised: 0, unchanged: 0, leftOut: 1 });
    assert.deepEqual([first.state, first.jobId, first.problem], ['ready', null, null]);
    assert.ok(first.lastReadAt);
    assert.deepEqual(asked.map(a => [a.place, a.cursor, a.byPerson, a.secret]), [['acme/shop', null, true, SECRET], ['acme/shop', { n: 1 }, true, SECRET], ['acme/web', null, true, SECRET]]);
    const source = (await sourceFor(1))!;
    assert.deepEqual([source.kind, source.aiAllowed, source.origin.importedFrom, source.origin.connectionId], ['import', false, 'work-app', id]);
    const reading = (await http.get(`/v1/sources/${source.id}/reading`)).body;
    assert.deepEqual([reading.layout.kind, reading.layout.blocks.at(-1).speaker], ['conversation', 'ann']);
    assert.equal((await db.orm.select().from(record)).length, 0);

    pages['acme/shop']![0] = { items: [issue(1, 'EUR only'), issue(2, 'USD')], cursor: { n: 1 }, more: true, leftOut: 0 };
    assert.deepEqual((await read(id)).totals, { added: 3, revised: 1, unchanged: 2, leftOut: 1 });
    assert.equal((await http.get(`/v1/sources/${source.id}`)).body.revisions.length, 2);
    assert.equal((await http.get(`/v1/sources/${(await sourceFor(2))!.id}/arrivals`)).body.length, 1, 'an unchanged item leaves no trace');
  });

  test('a source the owner deleted stays deleted; one made never-send stays so, and a stricter connection tightens', async () => {
    const { id } = await connect({ aiAllowed: true });
    pages = { 'acme/shop': [{ items: [issue(11, 'one'), issue(12, 'two')], cursor: { n: 0 }, more: false, leftOut: 0 }] };
    await read(id);
    assert.equal((await sourceFor(11))!.aiAllowed, true);
    assert.ok((await http.del(`/v1/sources/${(await sourceFor(12))!.id}`)).status < 300);
    pages['acme/shop']![0]!.items = [issue(11, 'one, changed'), issue(12, 'two, changed')];
    await http.patch(`/v1/connector-apps/${id}`, { aiAllowed: false });
    const after = await read(id);
    assert.deepEqual([after.totals.revised, after.totals.leftOut], [1, 1]);
    assert.equal(await sourceFor(12), undefined);
    assert.equal((await sourceFor(11))!.aiAllowed, false);
  });

  test('background reading: only when switched on, one job at a time, at its interval, as the person who connected it', async () => {
    const off = await connect();
    const on = await connect({ name: 'On', background: true, everyMinutes: 60 });
    const now = new Date(Date.now() + 1000);
    assert.equal(await service.tick(now), 1);
    assert.equal((await view(on.id)).state, 'reading');
    assert.equal(await service.tick(new Date(now.getTime() + 61 * 60_000)), 0, 'its job has not run yet');
    assert.equal((await http.post(`/v1/connector-apps/${on.id}/read`)).body.jobId, (await view(on.id)).jobId, 'asking joins the job on its way');
    assert.equal((await db.orm.select().from(job)).length, 1);
    await runner.drain();
    assert.deepEqual(asked.map(a => a.byPerson), [false]);
    const next = Date.parse((await view(on.id)).nextReadAt!);
    assert.equal(next, now.getTime() + 121 * 60_000);
    assert.equal(await service.tick(new Date(next)), 1);
    assert.equal((await view(off.id)).lastReadAt, null);
    await http.patch(`/v1/connector-apps/${on.id}`, { background: false });
    assert.equal((await view(on.id)).nextReadAt, null);
  });

  test('a refused key stops background reading and says so until a new key is given; a busy app is asked again when it said', async () => {
    const { id } = await connect({ background: true });
    const later = new Date(Date.now() + 3 * 3_600_000);
    refuse = new ConnectorAppProblem('busy', 'GitHub asked POII to wait before reading more.', later);
    const busy = await read(id);
    assert.deepEqual([busy.state, busy.problem?.code, busy.nextReadAt], ['ready', 'work_app_busy', later.toISOString()]);
    refuse = new ConnectorAppProblem('refused', 'GitHub did not accept the token.');
    const refused = await read(id);
    assert.deepEqual([refused.state, refused.problem, refused.nextReadAt], ['needs_attention', { code: 'work_app_refused', message: 'GitHub did not accept the token.' }, null]);
    assert.equal(await service.tick(new Date(Date.now() + 9e9)), 0);
    await http.patch(`/v1/connector-apps/${id}`, { background: true });
    assert.equal((await view(id)).nextReadAt, null, 'switching it on again does not help a refused key');
    refuse = null;
    const mended = WorkAppView.parse((await http.patch(`/v1/connector-apps/${id}`, { secret: 'new-key' })).body);
    assert.deepEqual([mended.state, mended.problem], ['ready', null]);
    assert.ok(mended.nextReadAt);
    await read(id);
    assert.equal(asked.at(-1)!.secret, 'new-key');
  });

  test('an unexpected error never shows its message', async () => {
    const { id } = await connect();
    onRead = async () => { throw new Error('boom sekret'); };
    const failed = await read(id);
    assert.equal(failed.problem?.message, 'Reading stopped on an unexpected error.');
    assert.ok(!JSON.stringify(await db.orm.select().from(job)).includes('sekret'));
    assert.equal(opened, closed);
  });

  test('a page that never moves on ends the reading', async () => {
    const { id } = await connect();
    pages = { 'acme/shop': [{ items: [], cursor: { n: 0 }, more: true, leftOut: 0 }] };
    assert.match((await read(id)).problem!.message, /kept sending the same page/);
  });

  test('disconnecting while it reads stops it; the sources stay, the key is gone', async () => {
    const { id } = await connect();
    pages = { 'acme/shop': [{ items: [issue(21, 'kept')], cursor: { n: 1 }, more: true, leftOut: 0 }, { items: [issue(22, 'never read')], cursor: { n: 0 }, more: false, leftOut: 0 }] };
    let reads = 0;
    onRead = async () => { if (++reads === 2) assert.equal((await http.del(`/v1/connector-apps/${id}`)).status, 204); };
    await http.post(`/v1/connector-apps/${id}/read`);
    await runner.drain();
    assert.equal((await db.orm.select().from(job).where(eq(job.kind, READ_WORK_APP)))[0]!.status, 'cancelled');
    assert.ok(await sourceFor(21));
    assert.equal((await db.orm.select().from(connectorApp)).length, 0);
  });

  test('changing where it reads needs the key again, and the app stays the same', async () => {
    const { id } = await connect();
    const repositories = ['acme/web'];
    assert.equal((await http.patch(`/v1/connector-apps/${id}`, { settings: { app: 'github', repositories } })).status, 400);
    assert.equal((await http.patch(`/v1/connector-apps/${id}`, { settings: { app: 'google_drive' }, secret: SECRET })).body.error, 'work_app_differs');
    assert.deepEqual(WorkAppView.parse((await http.patch(`/v1/connector-apps/${id}`, { settings: { app: 'github', repositories }, secret: SECRET })).body).settings, { app: 'github', repositories });
  });

  test('only someone who may manage work apps: an approver is refused, and their background reading stops', async () => {
    const { id } = await connect({ background: true });
    const person = (await db.orm.select().from(actor).where(eq(actor.kind, 'person')))[0]!;
    await db.orm.update(workspaceMember).set({ role: 'approver' }).where(eq(workspaceMember.actorId, person.id));
    try {
      const body = { name: 'x', settings: { app: 'github', repositories: ['a/b'] }, secret: 's' };
      for (const reply of [
        await http.get('/v1/connector-apps'), await http.post('/v1/connector-apps', body), await http.patch(`/v1/connector-apps/${id}`, { name: 'y' }),
        await http.post(`/v1/connector-apps/${id}/read`), await http.del(`/v1/connector-apps/${id}`),
      ]) assert.deepEqual([reply.status, reply.body.error], [403, 'role_not_allowed']);
      assert.equal(await service.tick(new Date(Date.now() + 1000)), 1);
      await runner.drain();
      assert.deepEqual(asked, [], 'the app is never asked');
    } finally {
      await db.orm.update(workspaceMember).set({ role: 'owner' }).where(eq(workspaceMember.actorId, person.id));
    }
  });

  test('the list is one small reply whatever the number of connections, and at most 20', async () => {
    for (let i = 0; i < 20; i++) await connect({ name: `C${i}` });
    assert.equal((await http.post('/v1/connector-apps', { name: 'x', settings: { app: 'github', repositories: ['a/b'] }, secret: 's' })).body.error, 'work_apps_full');
    const reply = await http.get('/v1/connector-apps');
    assert.equal(reply.body.items.length, 20);
    assert.ok(JSON.stringify(reply.body).length < 20_000, `${JSON.stringify(reply.body).length} bytes`);
  });
});
