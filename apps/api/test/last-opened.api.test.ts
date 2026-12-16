// What a person opened last (ADR-0023 §9 item 2: Home's "Where you stopped" and the menu's Recent), through the real
// HTTP API under local-signin, on a fresh, migrated database: the visit call names the item a page shows, the person
// reads their own list back (GET /v1/me/recent) and clears it (DELETE /v1/me/recent). Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, ChatCreatedResponse, CreatedInvitationResponse, CreatedTokenResponse, MeResponse, PersonSettings, RECENT_ITEMS_KEPT,
  RecentResponse, RecordDetail, SourceView, VisitResponse, type OpenedItem,
} from '@poii/contracts';
import { and, count, eq, like, or } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, personSetting } from '../src/db/schema/index.js';
import { connectorReads } from '../src/modules/connector/connector-reads.js';
import { OrganiseService } from '../src/modules/organise/organise.service.js';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

const MEMBER_PASSWORD = 'a long member password';
const AI = { [AI_CONTEXT_HEADER]: '1' };

describe('what a person opened last: noted by the visit call, read and cleared by that person only (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerActorId: string;
  let workspace: { id: string; name: string };
  let joined = 0;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    ownerActorId = me.actor.id;
    workspace = { id: me.workspace.id, name: me.workspace.name };
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  /** Invites and accepts: a signed-in browser for a new person with `role`. */
  async function join(role: 'approver' | 'viewer') {
    const invited = await owner.post('/v1/people/invitations', { role });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const { path } = CreatedInvitationResponse.parse(invited.body);
    const browser = session(api.base);
    const login = `${role}${++joined}_${Date.now() % 100000}`;
    const accepted = await browser.post(`/v1/invitations/${path.slice('/invitations/'.length)}/accept`, { login, password: MEMBER_PASSWORD, displayName: `${role} ${joined}` });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
    return { browser, actorId: accepted.body.actorId as string };
  }
  async function paste(title: string, content = `Text of ${title}\nWe keep one queue.\n`, aiAllowed = true) {
    const r = await owner.post('/v1/sources', { title, kind: 'paste', content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { ...SourceView.parse(r.body), content };
  }
  async function propose(src: { id: string; content: string }, title: string) {
    const r = await owner.post('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: src.id, ...span(src.content, 'We keep one queue.') }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }
  async function open(who: Browserish, opened: OpenedItem) {
    const r = await who.post('/v1/me/visit', { opened });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return VisitResponse.parse(r.body);
  }
  async function recent(who: Browserish, query = '') {
    const r = await who.get(`/v1/me/recent${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RecentResponse.parse(r.body);
  }
  const ids = (list: RecentResponse) => list.items.map(i => i.id);

  test('the visit call notes the item; the list is newest first, each item once, at most ten, with its title as it is now', async () => {
    const tag = nonce();
    const a = await paste(`Hosting ${tag}`);
    const secret = await paste(`Supplier notes ${tag}`, undefined, false);
    const decision = await propose(a, `One queue ${tag}`);
    const started = await owner.post('/v1/chats', { message: `What did we decide about the queue ${tag}?`, scope: { kind: 'workspace' } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;

    // The visit itself answers as before.
    const visit = await open(owner, { kind: 'source', id: a.id, position: { startChar: 5, endChar: 9 } });
    assert.deepEqual(Object.keys(visit).sort(), ['previousVisitAt', 'visitStartedAt']);
    await open(owner, { kind: 'record', id: decision.id });
    await open(owner, { kind: 'chat', id: chatId });
    await open(owner, { kind: 'source', id: secret.id });

    let list = await recent(owner);
    assert.deepEqual(ids(list), [secret.id, chatId, decision.id, a.id], 'newest first');
    assert.equal(list.leftOut, 0);
    const [s, c, r, first] = list.items;
    assert.deepEqual([s!.kind, s!.title, s!.aiAllowed, s!.position, s!.archivedAt], ['source', `Supplier notes ${tag}`, false, null, null], 'never-send is said, not hidden, to the person themselves');
    assert.equal(c!.kind, 'chat');
    assert.ok(c!.title.length > 0);
    assert.deepEqual([r!.kind, r!.title, r!.position, r!.archivedAt], ['record', `One queue ${tag}`, null, null]);
    assert.deepEqual([first!.kind, first!.title, first!.position, first!.aiAllowed], ['source', `Hosting ${tag}`, { startChar: 5, endChar: 9 }, true]);
    assert.ok(Date.parse(s!.openedAt) >= Date.parse(first!.openedAt));

    // Opened again (its id spelt in capitals this time): first again, once, with where the person is now. Renamed:
    // listed with its new title.
    await open(owner, { kind: 'source', id: a.id.toUpperCase(), position: { page: 2 } });
    assert.equal((await owner.patch(`/v1/sources/${a.id}`, { title: `Hosting, renamed ${tag}` })).status, 200);
    list = await recent(owner);
    assert.deepEqual(ids(list), [a.id, secret.id, chatId, decision.id]);
    assert.deepEqual([list.items[0]!.title, list.items[0]!.position], [`Hosting, renamed ${tag}`, { page: 2 }]);
    assert.ok(!JSON.stringify(list).includes(`"Hosting ${tag}"`), 'the old title is never shown');
    // An archived source stays listed and says so.
    assert.equal((await owner.patch(`/v1/sources/${secret.id}`, { archived: true })).status, 200);
    assert.ok((await recent(owner)).items.find(i => i.id === secret.id)!.archivedAt);

    // Twelve more: the list keeps the newest ten.
    const more = [];
    for (let i = 0; i < 12; i++) more.push(await paste(`More ${tag} ${i}`));
    for (const m of more) await open(owner, { kind: 'source', id: m.id });
    list = await recent(owner);
    assert.equal(list.items.length, RECENT_ITEMS_KEPT);
    assert.deepEqual(ids(list), more.slice(-RECENT_ITEMS_KEPT).reverse().map(m => m.id));
    assert.deepEqual(ids(await recent(owner, '?limit=3')), more.slice(-3).reverse().map(m => m.id));
    const row = (await api.db.orm.select().from(personSetting).where(and(eq(personSetting.actorId, ownerActorId), eq(personSetting.key, 'recent'))))[0]!;
    assert.equal((row.value as { items: unknown[] }).items.length, RECENT_ITEMS_KEPT, 'no more than ten are kept, not only shown');

    // An item that is not in the workspace is not noted; the visit still is. A malformed item is refused.
    assert.ok(await open(owner, { kind: 'source', id: newId() }));
    assert.ok(await open(owner, { kind: 'record', id: a.id }), 'a source id named as a record is no record');
    assert.deepEqual(ids(await recent(owner)), ids(list));
    for (const opened of [{ kind: 'label', id: a.id }, { kind: 'source', id: a.id, title: 'old' }, { kind: 'source', id: a.id, position: { endChar: 3 } }]) {
      const bad = await owner.post('/v1/me/visit', { opened });
      assert.deepEqual([bad.status, bad.body.error], [400, 'validation_failed'], JSON.stringify(opened));
    }
    // The visit's body takes nothing else, and the list is not a setting.
    assert.equal((await owner.post('/v1/me/visit', { recent: [] })).status, 400);
    assert.deepEqual(PersonSettings.parse((await owner.get('/v1/me/settings')).body), { openingScreen: 'start' });
    await owner.patch('/v1/me/settings', { recent: { items: [] } });
    assert.deepEqual(ids(await recent(owner)), ids(list), 'settings cannot change the list');
  });

  test('deleted items are left out and counted, never shown with their old title, on every person\'s list', async () => {
    const tag = nonce();
    const { browser: viewer } = await join('viewer');
    const kept = await paste(`Kept ${tag}`);
    const gone = await paste(`Deleted later ${tag}`);
    const doomed = await propose(kept, `Withdrawn ${tag}`);
    for (const who of [owner, viewer]) {
      await open(who, { kind: 'source', id: gone.id, position: { startChar: 0, endChar: 4 } });
      await open(who, { kind: 'record', id: doomed.id });
      await open(who, { kind: 'source', id: kept.id });
    }
    assert.equal((await owner.del(`/v1/sources/${gone.id}`, { reason: 'test' })).status, 204);
    assert.equal((await owner.del(`/v1/records/${doomed.id}`)).status, 204);
    assert.deepEqual(ids(await recent(viewer)), [kept.id], 'the deleted source and record are left out');
    for (const who of [owner, viewer]) {
      const list = await recent(who);
      assert.equal(list.items[0]!.id, kept.id);
      assert.ok(!ids(list).includes(gone.id) && !ids(list).includes(doomed.id), 'the deleted source and record are left out');
      assert.equal(list.leftOut, 2);
      const text = JSON.stringify(list);
      assert.ok(!text.includes(`Deleted later ${tag}`) && !text.includes(`Withdrawn ${tag}`), 'no old title');
    }
    // A later page pushes them out as usual; they never come back.
    await open(viewer, { kind: 'source', id: kept.id });
    assert.deepEqual(ids(await recent(viewer)), [kept.id]);
  });

  test('only the person themselves reads their list: not another person, not the owner who oversees the work, not a token, the connector or an AI context', async () => {
    const tag = nonce();
    const { browser: viewer, actorId: viewerId } = await join('viewer');
    const { browser: approver } = await join('approver');
    const mine = await paste(`Owner reads ${tag}`);
    const theirs = await paste(`Viewer reads ${tag}`);
    const approved = await paste(`Approver reads ${tag}`);
    await open(owner, { kind: 'source', id: mine.id });
    await open(viewer, { kind: 'source', id: theirs.id, position: { page: 4 } });
    await open(approver, { kind: 'source', id: approved.id });

    // Each person reads their own list, whatever their role.
    assert.equal((await recent(viewer)).items.map(i => i.id).join(), theirs.id);
    assert.equal((await recent(approver)).items.map(i => i.id).join(), approved.id);
    const ownerList = await recent(owner);
    assert.equal(ownerList.items[0]!.id, mine.id);
    assert.ok(!ids(ownerList).includes(theirs.id) && !ids(ownerList).includes(approved.id), 'the owner holds oversee_work and still sees only their own');
    // There is no way to name another person.
    for (const query of [`?actorId=${viewerId}`, `?person=${viewerId}`, `?for=${viewerId}`]) {
      const r = await owner.get(`/v1/me/recent${query}`);
      assert.deepEqual([r.status, r.body.error], [400, 'validation_failed'], query);
    }

    // A token, even the owner's own with both scopes: refused, and it cannot note an item either.
    const minted = await owner.post('/v1/tokens', { name: `recent probe ${tag}`, scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret, csrf: false, origin: null });
    const attempts: Array<[string, string, unknown, Record<string, string>?]> = [
      ['GET', '/v1/me/recent', undefined], ['GET', '/v1/me/recent', undefined, AI], ['DELETE', '/v1/me/recent', undefined],
      ['POST', '/v1/me/visit', { opened: { kind: 'source', id: mine.id } }],
    ];
    for (const [method, path, body, headers] of attempts) {
      const r = await token.call(method, path, body, headers);
      assert.deepEqual([r.status, r.body.error], [403, 'person_required'], `${method} ${path} ${JSON.stringify(headers ?? {})}`);
    }
    assert.equal((await token.post('/v1/me/visit', {})).status, 200, 'a token notes a visit as before, without an item');
    assert.equal((await recent(owner)).items[0]!.id, mine.id, 'nothing the token tried reached the owner\'s list');

    // An AI context gets nothing, even with the person's own session.
    const asAi = await owner.get('/v1/me/recent', AI);
    assert.deepEqual([asAi.status, asAi.body.error], [409, 'ai_not_allowed']);
    assert.ok(!JSON.stringify(asAi.body).includes(mine.id));

    // The connector: its tokens reach no REST route, its reads do not include the list, and its actor is refused.
    const assistant = await owner.post('/v1/actors', { kind: 'ai_assistant', displayName: `Connector assistant ${tag}` });
    assert.equal(assistant.status, 201, JSON.stringify(assistant.body));
    const row = (await api.db.orm.select().from(actor).where(eq(actor.id, assistant.body.id)))[0]!;
    const ctx = { actor: { ...row, connector: { scopes: ['read', 'propose'] as const } }, workspace, requestId: newId() };
    const viaConnector = await connectorReads({} as never, ctx)('/v1/me/recent');
    assert.deepEqual([viaConnector.ok, viaConnector.ok === false && viaConnector.error], [false, 'not_found']);
    const organise = api.app.get(OrganiseService);
    await assert.rejects(organise.recent(ctx, { limit: 10 }), (e: { status?: number; code?: string }) => e.status === 403 && e.code === 'person_required');
    await assert.rejects(organise.clearRecent(ctx), (e: { status?: number; code?: string }) => e.status === 403 && e.code === 'person_required');
    await assert.rejects(organise.visit(ctx, { opened: { kind: 'source', id: mine.id } }), (e: { status?: number; code?: string }) => e.status === 403);

    // A person removed from the workspace reads nothing any more, their own list included.
    assert.equal((await owner.del(`/v1/people/${viewerId}`)).status, 204);
    assert.equal((await viewer.get('/v1/me/recent')).status, 401);
  });

  test('a person clears their own list; everyone else\'s stays; the next page starts a new one', async () => {
    const tag = nonce();
    const { browser: viewer } = await join('viewer');
    const one = await paste(`Clear one ${tag}`);
    const two = await paste(`Clear two ${tag}`);
    await open(owner, { kind: 'source', id: one.id });
    await open(viewer, { kind: 'source', id: one.id });
    await open(viewer, { kind: 'source', id: two.id });
    const cleared = await viewer.del('/v1/me/recent');
    assert.equal(cleared.status, 204, JSON.stringify(cleared.body));
    assert.deepEqual(await recent(viewer), { items: [], leftOut: 0 });
    assert.equal((await recent(owner)).items[0]!.id, one.id, 'the owner\'s list is untouched');
    assert.equal((await viewer.del('/v1/me/recent')).status, 204, 'clearing an empty list is fine');
    await open(viewer, { kind: 'source', id: two.id });
    assert.deepEqual(ids(await recent(viewer)), [two.id]);
    // Pages opened at the same moment all land: each changes the list in one statement.
    const many = await Promise.all([0, 1, 2, 3, 4].map(i => paste(`At once ${tag} ${i}`)));
    await Promise.all(many.map(m => open(viewer, { kind: 'source', id: m.id })));
    assert.deepEqual(new Set(ids(await recent(viewer))), new Set([...many.map(m => m.id), two.id]));
    // Neither opening nor clearing writes to the audit log: nobody else learns what the person read or cleared.
    const audits = await api.db.orm.select({ n: count() }).from(auditEvent)
      .where(or(like(auditEvent.action, '%recent%'), like(auditEvent.action, '%visit%'), like(auditEvent.action, '%opened%')));
    assert.equal(Number(audits[0]?.n ?? 0), 0);
  });
});
