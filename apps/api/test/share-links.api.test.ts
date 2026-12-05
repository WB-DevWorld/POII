// Integration tests of read-only share links (ADR-0016 slice 2, ADR-0015 §9) through real HTTP: the owner's management
// routes, the public read of each kind, never-send left out or refused, expiry, revocation, the view log, the rate
// limit, and that the secret never reaches the database, the audit log, the Idempotency-Key store, a log line or error
// tracking. Each suite uses its own freshly created and migrated database, dropped afterwards. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, CreatedInvitationResponse, CreatedShareLinkResponse, MeResponse, RecordDetail, SharedItem, ShareLinkView,
  ShareViewEntry,
} from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { PUBLIC_SHARED_PREFIX } from '../src/common/context.interceptor.js';
import { loggedPath } from '../src/common/exception.filter.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, exportRun, idempotencyKey, shareLink, shareLinkView, workspace } from '../src/db/schema/index.js';
import { FixedWindowLimiter, SHARE_READS_PER_ADDRESS, SHARE_READS_PER_LINK } from '../src/modules/sharing/share-rate-limit.js';
import { viewerClient } from '../src/modules/sharing/share-viewer-client.js';
import { session, startSigninApi, testAddress, type Browserish } from './auth-helpers.js';
import { allowAnswer, answeredChat, recordQuotingChat, withholdAnswer } from './chat-fixtures.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type TestApi } from './helpers.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const secretOf = (path: string) => path.slice('/s/'.length);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MEMBER_PASSWORD = 'a long member password';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const DAY_MS = 86_400_000;

interface Guest { status: number; headers: Headers; body: any }

/** A visitor without a session, from its own client address (the API trusts X-Forwarded-For in these tests). */
async function guestRead(base: string, secret: string, options: { address?: string; agent?: string; userAgent?: string } = {}): Promise<Guest> {
  const response = await fetch(`${base}/v1/shared/${secret}`, {
    headers: {
      accept: 'application/json',
      'x-forwarded-for': options.address ?? testAddress(),
      ...(options.agent ? { 'x-poii-viewer-agent': options.agent } : {}),
      ...(options.userAgent ? { 'user-agent': options.userAgent } : {}),
    },
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

function assertPublicHeaders(reply: Guest, what: string) {
  assert.equal(reply.headers.get('cache-control'), 'no-store', `${what}: no-store`);
  assert.equal(reply.headers.get('x-robots-tag'), 'noindex, nofollow', `${what}: noindex`);
}

describe('share links: pieces without a database', () => {
  test('the client class keeps only a coarse description', () => {
    assert.equal(viewerClient(DESKTOP), 'browser_desktop');
    assert.equal(viewerClient(IPHONE), 'browser_mobile');
    assert.equal(viewerClient('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36'), 'browser_mobile');
    assert.equal(viewerClient('Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'), 'bot');
    assert.equal(viewerClient('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'), 'bot');
    assert.equal(viewerClient('facebookexternalhit/1.1'), 'bot');
    assert.equal(viewerClient('curl/8.11.0'), 'other');
    assert.equal(viewerClient(''), 'other');
    assert.equal(viewerClient(undefined), 'other');
  });

  test('the fixed window allows the limit, then says how long to wait, then starts again', () => {
    const limiter = new FixedWindowLimiter(3, 60_000);
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) assert.equal(limiter.hit('a', t + i), null);
    assert.equal(limiter.hit('a', t + 10_000), 50);
    assert.equal(limiter.hit('b', t + 10_000), null, 'another key has its own window');
    assert.equal(limiter.hit('a', t + 60_000), null, 'a new window');
  });

  test('a share link\'s secret never reaches a log line', () => {
    assert.equal(loggedPath({ url: '/v1/shared/poii_shr_secretpart' }), '/v1/shared/:secret');
    assert.equal(loggedPath({ url: '/V1/Shared/poii_shr_secretpart?x=1' }), '/V1/Shared/:secret');
    assert.equal(loggedPath({ url: '/v1/share-links' }), '/v1/share-links');
    assert.equal(PUBLIC_SHARED_PREFIX, '/v1/shared/');
  });
});

describe('share links under local-signin (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let me: MeResponse;
  let joined = 0;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    me = MeResponse.parse((await owner.get('/v1/me')).body);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function join(role: 'approver' | 'viewer') {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const n = ++joined;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login: `${role}${n}_${Date.now() % 100000}`, password: MEMBER_PASSWORD, displayName: `${role} ${n}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return { browser, actorId: AcceptInvitationResponse.parse(reply.body).actorId };
  }

  async function source(tag: string, lines: string[], aiAllowed = true) {
    const content = `Share fixture ${tag} ${randomUUID().replace(/-/g, '')}\n${lines.join('\n')}\n`;
    const reply = await owner.post('/v1/sources', { title: `Share ${tag}`, kind: 'paste', content, aiAllowed });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return { id: reply.body.id as string, content };
  }

  type Src = Awaited<ReturnType<typeof source>>;

  /** A record quoting `needle` in each source; confirmed unless `candidate`. */
  async function recordOf(kind: 'decision' | 'question' | 'fact', title: string, quotes: Array<[Src, string]>, options: { candidate?: boolean; supersedes?: string } = {}) {
    const body = {
      kind, title, body: `Body of ${title}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: quotes.map(([s, needle]) => ({ sourceId: s.id, ...span(s.content, needle) })),
    };
    const reply = options.supersedes ? await owner.post(`/v1/records/${options.supersedes}/supersede`, body) : await owner.post('/v1/records', body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const id = RecordDetail.parse(reply.body).id;
    if (!options.candidate) {
      const confirmed = await owner.post(`/v1/records/${id}/confirm`, { note: 'checked' });
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    }
    return id;
  }

  async function share(body: Record<string, unknown>, by: Browserish = owner, headers: Record<string, string> = {}) {
    const reply = await by.post('/v1/share-links', body, headers);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const created = CreatedShareLinkResponse.parse(reply.body);
    return { ...created, secret: secretOf(created.path) };
  }

  async function read(secret: string, options: Parameters<typeof guestRead>[2] = {}) {
    const reply = await guestRead(api.base, secret, options);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assertPublicHeaders(reply, 'success');
    return SharedItem.parse(reply.body);
  }

  async function refused(secret: string, status: number, error: string) {
    const reply = await guestRead(api.base, secret);
    assert.deepEqual([reply.status, reply.body?.error], [status, error], JSON.stringify(reply.body));
    assertPublicHeaders(reply, error);
    return reply;
  }

  /** Nothing in the item points into the workspace: no ids at all, no workspace name, no actor ids. */
  function assertNoNavigation(item: SharedItem) {
    const text = JSON.stringify(item);
    assert.doesNotMatch(text, UUID, `no ids in a ${item.kind} item`);
    assert.ok(!text.includes(me.workspace.name), 'no workspace name');
  }

  test('each kind is created by the owner and read publicly, without a session, and shows only that item', async () => {
    const a = await source('kinds', ['We decided to keep one region.', 'Which provider do we pick?', 'A note in passing.']);
    const decision = await recordOf('decision', 'Keep one region', [[a, 'We decided to keep one region.']]);
    await recordOf('question', 'Which provider?', [[a, 'Which provider do we pick?']]);
    await recordOf('fact', 'Only a suggestion', [[a, 'A note in passing.']], { candidate: true });

    const conversation = await share({ kind: 'conversation', targetId: a.id });
    assert.match(conversation.path, /^\/s\/poii_shr_[A-Za-z0-9_-]{43}$/);
    assert.equal(conversation.link.state, 'active');
    assert.equal(conversation.link.includeNeverSend, false);
    const c = await read(conversation.secret);
    assert.equal(c.kind, 'conversation');
    if (c.kind !== 'conversation') return;
    assert.equal(c.source.title, 'Share kinds');
    assert.equal(c.revision.contentText, a.content);
    assert.ok(c.layout.blocks.length > 0);
    assert.deepEqual(c.marks.map(m => m.record.title).sort(), ['Keep one region', 'Which provider?'], 'confirmed records only; the candidate is left out');
    const mark = c.marks.find(m => m.record.title === 'Keep one region')!;
    assert.deepEqual(mark.spans.map(s => a.content.slice(s.startChar, s.endChar)), ['We decided to keep one region.']);
    assert.equal(mark.approval?.approvedByDisplayName, me.actor.displayName);
    assert.equal(mark.approval?.authority, 'owner');
    assert.equal(c.withheld, 0, 'a candidate is not withheld, just not shown');
    assertNoNavigation(c);

    const story = await share({ kind: 'story', targetId: decision });
    const s = await read(story.secret);
    assert.equal(s.kind, 'story');
    if (s.kind !== 'story') return;
    assert.equal(s.record.title, 'Keep one region');
    assert.equal(s.record.statedRole, 'owner');
    assert.equal(s.record.statedByDisplayName, me.actor.displayName, 'attribution by name');
    assert.equal(s.evidence[0]?.excerpt, 'We decided to keep one region.');
    assert.equal(s.approvals[0]?.approvedByDisplayName, me.actor.displayName, 'approval by name, apart from attribution');
    assert.deepEqual(s.versions.map(v => v.changeKind), ['create', 'confirm']);
    assertNoNavigation(s);

    const picture = await share({ kind: 'picture' });
    assert.equal(picture.link.targetId, null);
    const p = await read(picture.secret);
    assert.equal(p.kind, 'picture');
    if (p.kind !== 'picture') return;
    assert.equal(p.project, null);
    assert.ok(p.decisions.some(d => d.record.title === 'Keep one region'));
    assert.ok(p.openQuestions.some(q => q.title === 'Which provider?'));
    assertNoNavigation(p);

    const pack = await owner.post('/v1/exports/context-pack', { destination: 'person', recordIds: [decision], title: 'Shared pack' });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));
    const packLink = await share({ kind: 'context_pack', targetId: pack.body.exportRunId });
    const k = await read(packLink.secret);
    assert.equal(k.kind, 'context_pack');
    if (k.kind !== 'context_pack') return;
    assert.equal(k.pack.exportRunId, pack.body.exportRunId);
    assert.match(k.pack.markdown, /# Shared pack/);
    assert.ok(k.pack.markdown.includes('We decided to keep one region.'));
    const packText = JSON.stringify(k);
    assert.ok(!packText.includes(me.actor.id), 'no actor ids in a shared pack');
    assert.ok(!packText.includes('statedByActorId') && !packText.includes('approvedByActorId'));
    assert.ok(!packText.includes(me.workspace.id));

    for (const item of [c, s, p, k]) {
      const text = JSON.stringify(item);
      assert.ok(!text.includes(me.actor.id) && !text.includes(me.workspace.id), `${item.kind}: no actor or workspace id`);
      assert.ok(!text.includes('poii_shr_'), 'no secret in the item');
    }
  });

  test('the secret appears once and only its hash is stored; lists never show it; audit and Idempotency-Key never hold it', async () => {
    const a = await source('secret', ['Something to share.']);
    const before = Date.now();
    const created = await share({ kind: 'conversation', targetId: a.id }, owner, { 'idempotency-key': `share-${randomUUID()}` });
    const stored = (await api.db.orm.select().from(shareLink).where(eq(shareLink.id, created.link.id)))[0]!;
    assert.equal(stored.secretSha256, sha(created.secret));
    assert.ok(!JSON.stringify(stored).includes(created.secret), 'the row never holds the secret');
    assert.equal(stored.createdByActorId, me.actor.id);
    assert.equal(stored.workspaceId, me.workspace.id);
    const days = (stored.expiresAt.getTime() - before) / DAY_MS;
    assert.ok(days > 29.99 && days < 30.01, `30 days by default, was ${days}`);

    const listed = await owner.get('/v1/share-links');
    assert.equal(listed.status, 200);
    assert.ok(!JSON.stringify(listed.body).includes(created.secret), 'the list never shows it');
    const views = ShareLinkView.array().parse(listed.body);
    assert.ok(views.some(v => v.id === created.link.id));
    for (let i = 1; i < views.length; i++) assert.ok(views[i - 1]!.createdAt >= views[i]!.createdAt, 'newest first');
    const filtered = ShareLinkView.array().parse((await owner.get(`/v1/share-links?kind=conversation&targetId=${a.id}`)).body);
    assert.deepEqual(filtered.map(v => v.id), [created.link.id]);

    const replays = await api.db.orm.select().from(idempotencyKey);
    assert.ok(!JSON.stringify(replays).includes(created.secret), 'no stored replay holds a share secret');
    const events = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.targetId, created.link.id));
    const made = events.find(e => e.action === 'share_link.created');
    assert.ok(made, 'share_link.created is audited');
    assert.deepEqual(made.details, {
      kind: 'conversation', targetId: a.id, projectId: null, expiresAt: stored.expiresAt.toISOString(), includeNeverSend: false,
    });
    assert.ok(!JSON.stringify(events).includes(created.secret), 'no audit event holds the secret');
    assert.ok(!JSON.stringify(events).includes(stored.secretSha256), 'nor its hash');
  });

  test('approvers and viewers get 403 on every management route', async () => {
    const a = await source('roles', ['Not theirs to share.']);
    const link = await share({ kind: 'conversation', targetId: a.id });
    for (const role of ['approver', 'viewer'] as const) {
      const { browser } = await join(role);
      const replies = [
        await browser.post('/v1/share-links', { kind: 'conversation', targetId: a.id }),
        await browser.post('/v1/share-links', { kind: 'conversation', targetId: a.id, includeNeverSend: true }),
        await browser.get('/v1/share-links'),
        await browser.get(`/v1/share-links/${link.link.id}/views`),
        await browser.del(`/v1/share-links/${link.link.id}`),
      ];
      for (const reply of replies) {
        assert.deepEqual([reply.status, reply.body.error, reply.body.details], [403, 'role_not_allowed', { role, capability: 'share' }], role);
      }
      // A shared link is public for them too, as for anyone.
      assert.equal((await guestRead(api.base, link.secret)).status, 200);
    }
    const r = await guestRead(api.base, link.secret);
    assert.equal(r.status, 200, 'the link still works after the refused revoke');
  });

  test('the request is checked: targets, kinds, expiry, and the target must be in the workspace', async () => {
    const a = await source('checks', ['Checked.']);
    const bad = async (body: Record<string, unknown>, status: number, error: string) => {
      const reply = await owner.post('/v1/share-links', body);
      assert.deepEqual([reply.status, reply.body.error], [status, error], JSON.stringify(body));
      return reply;
    };
    await bad({ kind: 'conversation' }, 400, 'validation_failed');
    await bad({ kind: 'picture', targetId: a.id }, 400, 'validation_failed');
    await bad({ kind: 'story', targetId: a.id, projectId: a.id }, 400, 'validation_failed');
    await bad({ kind: 'conversation', targetId: a.id, extra: true }, 400, 'validation_failed');
    await bad({ kind: 'conversation', targetId: a.id, expiresAt: new Date(Date.now() - 1000).toISOString() }, 400, 'invalid_expiry');
    await bad({ kind: 'conversation', targetId: a.id, expiresAt: new Date(Date.now() + 366 * DAY_MS).toISOString() }, 400, 'invalid_expiry');
    const longest = await share({ kind: 'conversation', targetId: a.id, expiresAt: new Date(Date.now() + 365 * DAY_MS - 60_000).toISOString() });
    assert.equal(longest.link.state, 'active');
    await bad({ kind: 'conversation', targetId: newId() }, 404, 'not_found');
    await bad({ kind: 'story', targetId: a.id }, 404, 'not_found');
    await bad({ kind: 'picture', projectId: newId() }, 404, 'not_found');
    await bad({ kind: 'context_pack', targetId: newId() }, 404, 'not_found');

    // A candidate's story stays inside: only a confirmed record's story can be shared.
    const suggestion = await recordOf('fact', 'Only a suggestion here', [[a, 'Checked.']], { candidate: true });
    const notConfirmed = await bad({ kind: 'story', targetId: suggestion }, 409, 'not_confirmed');
    assert.deepEqual(notConfirmed.body.details, { recordId: suggestion, reviewState: 'candidate' });

    // The agent-instructions export is an export run too, but not a context pack.
    const agentFiles = await owner.post('/v1/exports/agent-instructions', {});
    assert.equal(agentFiles.status, 201, JSON.stringify(agentFiles.body));
    const notPack = await bad({ kind: 'context_pack', targetId: agentFiles.body.exportRunId }, 409, 'not_a_context_pack');
    assert.equal(notPack.body.details.exportRunId, agentFiles.body.exportRunId);

    // Another workspace's export run, written straight into the database: not found from this workspace.
    const other = (await api.db.orm.insert(workspace).values({ id: newId(), name: 'Another workspace' }).returning())[0]!;
    const otherActor = (await api.db.orm.insert(actor).values({ id: newId(), workspaceId: other.id, kind: 'system', displayName: 'System', authority: null, details: {} }).returning())[0]!;
    const otherRun = (await api.db.orm.insert(exportRun).values({
      id: newId(), workspaceId: other.id, kind: 'context_pack', formatVersion: 1, manifest: { format: 'poii.context-pack' }, contentSha256: 'x',
      createdByActorId: otherActor.id,
    }).returning())[0]!;
    await bad({ kind: 'context_pack', targetId: otherRun.id }, 404, 'not_found');

    // A link of the other workspace that names this workspace's source reads inside its own workspace only: gone.
    const secret = `poii_shr_${'B'.repeat(43)}`;
    await api.db.orm.insert(shareLink).values({
      id: newId(), workspaceId: other.id, createdByActorId: otherActor.id, kind: 'conversation', targetId: a.id, secretSha256: sha(secret),
      expiresAt: new Date(Date.now() + DAY_MS),
    });
    await refused(secret, 410, 'share_link_target_gone');
    assert.ok(!ShareLinkView.array().parse((await owner.get('/v1/share-links')).body).some(l => l.targetId === a.id && l.createdByActorId === otherActor.id),
      'another workspace\'s links are never listed');
  });

  test('never-send material is refused at creation unless the owner includes it explicitly', async () => {
    const open = await source('ns-open', ['An open line.'], true);
    const closed = await source('ns-closed', ['A never-send line.'], false);
    const derived = await recordOf('decision', 'Derived from never-send', [[open, 'An open line.'], [closed, 'A never-send line.']]);
    const plain = await recordOf('decision', 'Only open', [[open, 'An open line.']]);

    const s1 = await owner.post('/v1/share-links', { kind: 'conversation', targetId: closed.id });
    assert.deepEqual([s1.status, s1.body.error], [409, 'share_never_send']);
    assert.deepEqual(s1.body.details, { kind: 'conversation', reason: 'never_send_source', sourceId: closed.id });
    const s2 = await owner.post('/v1/share-links', { kind: 'story', targetId: derived });
    assert.deepEqual([s2.status, s2.body.error], [409, 'share_never_send']);
    assert.deepEqual(s2.body.details, { kind: 'story', reason: 'derived_record', recordId: derived });
    const pack = await owner.post('/v1/exports/context-pack', { destination: 'person', recordIds: [derived, plain] });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));
    const s3 = await owner.post('/v1/share-links', { kind: 'context_pack', targetId: pack.body.exportRunId });
    assert.deepEqual([s3.status, s3.body.error], [409, 'share_never_send']);
    assert.equal(s3.body.details.reason, 'pack_touches_never_send');
    assert.deepEqual(s3.body.details.sourceIds, [closed.id]);
    assert.deepEqual(s3.body.details.recordIds, [derived]);
    // An AI pack leaves never-send material out by itself, so it can be shared.
    const aiPack = await owner.post('/v1/exports/context-pack', { destination: 'ai', recordIds: [derived, plain] });
    assert.equal(aiPack.status, 201, JSON.stringify(aiPack.body));
    const aiLink = await share({ kind: 'context_pack', targetId: aiPack.body.exportRunId });
    const aiItem = await read(aiLink.secret);
    assert.ok(aiItem.kind === 'context_pack' && !aiItem.pack.markdown.includes('A never-send line.'));

    // Included explicitly by the owner: everything shows.
    const included = await share({ kind: 'conversation', targetId: closed.id, includeNeverSend: true });
    assert.equal(included.link.includeNeverSend, true);
    const item = await read(included.secret);
    assert.ok(item.kind === 'conversation');
    if (item.kind !== 'conversation') return;
    assert.equal(item.revision.contentText, closed.content);
    assert.deepEqual(item.marks.map(m => m.record.title), ['Derived from never-send']);
    assert.equal(item.withheld, 0);
    const audited = (await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.targetId, included.link.id), eq(auditEvent.action, 'share_link.created'))))[0]!;
    assert.equal((audited.details as { includeNeverSend?: boolean }).includeNeverSend, true);
  });

  test('derived records are left out of a conversation, a story and the picture, and counted; including never-send shows them', async () => {
    const tag = randomUUID().slice(0, 8);
    const projectReply = await owner.post('/v1/projects', { name: `Shared area ${tag}` });
    assert.equal(projectReply.status, 201, JSON.stringify(projectReply.body));
    const projectId = projectReply.body.id as string;
    const a = await source(`area-a-${tag}`, ['First we chose Postgres.', 'Then we chose Postgres 17.', 'Finally Postgres 18.', 'Who runs backups?', 'A draft thought.']);
    const b = await source(`area-b-${tag}`, ['Secret: the vendor contract.', 'Secret: who pays?', 'Secret: decision on price.'], false);
    assert.equal((await owner.post('/v1/filing', { sourceIds: [a.id, b.id], projectId })).status, 200);

    const d1 = await recordOf('decision', `D1 ${tag}`, [[a, 'First we chose Postgres.']]);
    const d2 = await recordOf('decision', `D2 ${tag}`, [[a, 'Then we chose Postgres 17.'], [b, 'Secret: the vendor contract.']], { supersedes: d1 });
    const d3 = await recordOf('decision', `D3 ${tag}`, [[a, 'Finally Postgres 18.']], { supersedes: d2 });
    const d4 = await recordOf('decision', `D4 ${tag}`, [[b, 'Secret: decision on price.']]);
    const q1 = await recordOf('question', `Q1 ${tag}`, [[a, 'Who runs backups?']]);
    const q2 = await recordOf('question', `Q2 ${tag}`, [[b, 'Secret: who pays?']]);
    await recordOf('question', `Q3 ${tag}`, [[a, 'A draft thought.']], { candidate: true });
    void d4; void q1; void q2;

    // A conversation: D2 quotes it but is derived from B; it is left out and counted.
    const conversation = await read((await share({ kind: 'conversation', targetId: a.id })).secret);
    assert.ok(conversation.kind === 'conversation');
    if (conversation.kind !== 'conversation') return;
    assert.deepEqual(conversation.marks.map(m => m.record.title), [`D1 ${tag}`, `D3 ${tag}`, `Q1 ${tag}`]);
    assert.equal(conversation.withheld, 1);
    assert.ok(!JSON.stringify(conversation).includes('Secret:'), 'no never-send text');
    assert.ok(!JSON.stringify(conversation).includes(`D2 ${tag}`), 'not even the title of a derived record');

    // A story: D3 replaced D2 (derived, left out) which replaced D1.
    const story = await read((await share({ kind: 'story', targetId: d3 })).secret);
    assert.ok(story.kind === 'story');
    if (story.kind !== 'story') return;
    assert.deepEqual(story.replaced.map(r => r.title), [`D1 ${tag}`]);
    assert.equal(story.withheld, 1);
    const older = await read((await share({ kind: 'story', targetId: d1 })).secret);
    assert.ok(older.kind === 'story');
    if (older.kind !== 'story') return;
    assert.deepEqual(older.replacedBy.map(r => r.title), [`D3 ${tag}`], 'the derived successor is left out of the chain');
    assert.equal(older.withheld, 1);

    // The picture of the project: D3 is current; D4 and Q2 are derived; D2 is in D3's replaced chain; Q3 is a suggestion.
    const pictureLink = await share({ kind: 'picture', projectId });
    assert.equal(pictureLink.link.projectId, projectId);
    const picture = await read(pictureLink.secret);
    assert.ok(picture.kind === 'picture');
    if (picture.kind !== 'picture') return;
    assert.deepEqual(picture.project, { name: `Shared area ${tag}` });
    assert.deepEqual(picture.decisions.map(d => d.record.title), [`D3 ${tag}`]);
    assert.deepEqual(picture.decisions[0]!.replaced.map(r => r.title), [`D1 ${tag}`]);
    assert.equal(picture.decisions[0]!.primaryEvidence?.excerpt, 'Finally Postgres 18.');
    assert.deepEqual(picture.openQuestions.map(q => q.title), [`Q1 ${tag}`], 'confirmed questions only, the derived one left out');
    assert.equal(picture.withheld, 3);
    assert.ok(!JSON.stringify(picture).includes('Secret:'));
    assertNoNavigation(picture);

    // The owner includes never-send material: everything shows, nothing is withheld.
    const all = await read((await share({ kind: 'picture', projectId, includeNeverSend: true })).secret);
    assert.ok(all.kind === 'picture');
    if (all.kind !== 'picture') return;
    assert.deepEqual(all.decisions.map(d => d.record.title).sort(), [`D3 ${tag}`, `D4 ${tag}`]);
    assert.deepEqual(all.openQuestions.map(q => q.title).sort(), [`Q1 ${tag}`, `Q2 ${tag}`]);
    assert.equal(all.withheld, 0);
    const fullStory = await read((await share({ kind: 'story', targetId: d3, includeNeverSend: true })).secret);
    assert.ok(fullStory.kind === 'story' && fullStory.replaced.length === 2 && fullStory.withheld === 0);
    const fullConversation = await read((await share({ kind: 'conversation', targetId: a.id, includeNeverSend: true })).secret);
    assert.ok(fullConversation.kind === 'conversation' && fullConversation.marks.length === 4 && fullConversation.withheld === 0);
  });

  test('marking the target never-send after the link was made answers 410 share_link_withheld at once; allowing it again reopens it', async () => {
    const a = await source('later', ['Shared, then closed.']);
    const story = await recordOf('decision', 'Closed later', [[a, 'Shared, then closed.']]);
    const conversation = await share({ kind: 'conversation', targetId: a.id });
    const storyLink = await share({ kind: 'story', targetId: story });
    const pack = await owner.post('/v1/exports/context-pack', { destination: 'person', recordIds: [story] });
    const packLink = await share({ kind: 'context_pack', targetId: pack.body.exportRunId });
    const included = await share({ kind: 'conversation', targetId: a.id, includeNeverSend: true });
    for (const l of [conversation, storyLink, packLink]) await read(l.secret);

    assert.equal((await owner.patch(`/v1/sources/${a.id}`, { aiAllowed: false })).status, 200);
    for (const l of [conversation, storyLink, packLink]) await refused(l.secret, 410, 'share_link_withheld');
    await read(included.secret);

    assert.equal((await owner.patch(`/v1/sources/${a.id}`, { aiAllowed: true })).status, 200);
    await read(conversation.secret);
  });

  test('an Ask POII chat holding a withheld answer is never-send to share links: links made before answer 410, new ones are refused', async () => {
    // ADR-0020 §8: share links read source.ai_allowed, and a chat's is its kept flag; no change of their own.
    const f = await answeredChat(owner, randomUUID().slice(0, 8));
    const quoting = await recordQuotingChat(owner, f, `Ferry question ${f.chatWord}`);
    const conversation = await share({ kind: 'conversation', targetId: f.chatId });
    const story = await share({ kind: 'story', targetId: quoting });
    for (const l of [conversation, story]) await read(l.secret);

    await withholdAnswer(owner, f);
    for (const l of [conversation, story]) await refused(l.secret, 410, 'share_link_withheld');
    const chatLink = await owner.post('/v1/share-links', { kind: 'conversation', targetId: f.chatId });
    assert.deepEqual([chatLink.status, chatLink.body.error], [409, 'share_never_send']);
    assert.deepEqual(chatLink.body.details, { kind: 'conversation', reason: 'never_send_source', sourceId: f.chatId });
    const storyLink = await owner.post('/v1/share-links', { kind: 'story', targetId: quoting });
    assert.deepEqual([storyLink.status, storyLink.body.error], [409, 'share_never_send']);
    assert.deepEqual(storyLink.body.details, { kind: 'story', reason: 'derived_record', recordId: quoting });

    await allowAnswer(owner, f);
    for (const l of [conversation, story]) await read(l.secret);
  });

  test('expiry, revocation and a deleted target take effect on the next request', async () => {
    const a = await source('ends', ['This ends.', 'This one goes.']);
    const doomed = await recordOf('fact', 'Going away', [[a, 'This one goes.']]);
    const expiring = await share({ kind: 'conversation', targetId: a.id });
    const revoking = await share({ kind: 'conversation', targetId: a.id });
    const storyLink = await share({ kind: 'story', targetId: doomed });
    for (const l of [expiring, revoking, storyLink]) await read(l.secret);

    await api.db.orm.update(shareLink).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLink.id, expiring.link.id));
    await refused(expiring.secret, 410, 'share_link_expired');

    assert.equal((await owner.del(`/v1/share-links/${revoking.link.id}`)).status, 204);
    await refused(revoking.secret, 410, 'share_link_revoked');
    assert.equal((await owner.del(`/v1/share-links/${revoking.link.id}`)).status, 204, 'revoking twice is a no-op');
    assert.equal((await owner.del(`/v1/share-links/${newId()}`)).status, 404);
    const revokedEvents = await api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'share_link.revoked'), eq(auditEvent.targetId, revoking.link.id)));
    assert.equal(revokedEvents.length, 1, 'audited once');
    assert.equal(revokedEvents[0]!.actorId, me.actor.id);

    const states = new Map(ShareLinkView.array().parse((await owner.get('/v1/share-links')).body).map(l => [l.id, l]));
    assert.equal(states.get(expiring.link.id)?.state, 'expired');
    assert.equal(states.get(revoking.link.id)?.state, 'revoked');
    assert.equal(states.get(revoking.link.id)?.revokedByActorId, me.actor.id);

    assert.equal((await owner.del(`/v1/records/${doomed}`)).status, 204);
    await refused(storyLink.secret, 410, 'share_link_target_gone');
    assert.equal((await owner.del(`/v1/sources/${a.id}`, {})).status, 204);
    const gone = await share({ kind: 'picture' });
    await read(gone.secret);
    await api.db.orm.update(shareLink).set({ kind: 'conversation', targetId: a.id }).where(eq(shareLink.id, gone.link.id));
    await refused(gone.secret, 410, 'share_link_target_gone');

    for (const secret of [`poii_shr_${'A'.repeat(43)}`, 'not-a-secret', expiring.secret.slice(0, -1)]) {
      await refused(secret, 404, 'share_link_not_found');
    }
  });

  test('each link names its item as it is now: a title, a project’s name, when a pack was made, or gone', async () => {
    const a = await source('names', ['We name things.', 'This one goes too.']);
    const kept = await recordOf('decision', 'Names are kept', [[a, 'We name things.']]);
    const doomed = await recordOf('fact', 'Name going away', [[a, 'This one goes too.']]);
    const projectReply = await owner.post('/v1/projects', { name: 'Named area' });
    assert.equal(projectReply.status, 201, JSON.stringify(projectReply.body));
    const projectId = projectReply.body.id as string;
    const pack = await owner.post('/v1/exports/context-pack', { destination: 'person', recordIds: [kept], title: 'Named pack' });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));

    const conversation = await share({ kind: 'conversation', targetId: a.id });
    const story = await share({ kind: 'story', targetId: kept });
    const goneStory = await share({ kind: 'story', targetId: doomed });
    const area = await share({ kind: 'picture', projectId });
    const whole = await share({ kind: 'picture' });
    const packLink = await share({ kind: 'context_pack', targetId: pack.body.exportRunId });
    // The link just made names its item too.
    assert.deepEqual(
      [conversation, story, area, whole].map(l => [l.link.targetTitle, l.link.targetMadeAt, l.link.targetGone]),
      [['Share names', null, false], ['Names are kept', null, false], ['Named area', null, false], [null, null, false]],
    );
    assert.equal(packLink.link.targetTitle, null);
    assert.ok(packLink.link.targetMadeAt && !Number.isNaN(Date.parse(packLink.link.targetMadeAt)), 'a pack is named by when it was made');
    assert.equal(packLink.link.targetGone, false);

    // The list reads the names now: a renamed source shows its new title, a deleted record shows as gone.
    assert.equal((await owner.patch(`/v1/sources/${a.id}`, { title: 'Share names, renamed' })).status, 200);
    assert.equal((await owner.del(`/v1/records/${doomed}`)).status, 204);
    const listed = new Map(ShareLinkView.array().parse((await owner.get('/v1/share-links')).body).map(l => [l.id, l]));
    const names = (id: string) => {
      const l = listed.get(id)!;
      return [l.targetTitle, l.targetMadeAt, l.targetGone];
    };
    assert.deepEqual(names(conversation.link.id), ['Share names, renamed', null, false]);
    assert.deepEqual(names(story.link.id), ['Names are kept', null, false]);
    assert.deepEqual(names(goneStory.link.id), [null, null, true]);
    assert.deepEqual(names(area.link.id), ['Named area', null, false]);
    assert.deepEqual(names(whole.link.id), [null, null, false]);
    assert.deepEqual(names(packLink.link.id), [null, packLink.link.targetMadeAt, false]);
    await refused(goneStory.secret, 410, 'share_link_target_gone');

    // A deleted source: its conversation link is gone as well.
    assert.equal((await owner.del(`/v1/sources/${a.id}`, {})).status, 204);
    const after = ShareLinkView.array().parse((await owner.get(`/v1/share-links?kind=conversation&targetId=${a.id}`)).body);
    assert.deepEqual(after.map(l => [l.targetTitle, l.targetGone]), [[null, true]]);
  });

  test('each successful read writes one view row holding the time and the client class only', async () => {
    const a = await source('views', ['Looked at.']);
    const link = await share({ kind: 'conversation', targetId: a.id });
    const address = testAddress();
    await read(link.secret, { address, agent: IPHONE, userAgent: 'node' });
    await read(link.secret, { userAgent: DESKTOP });
    await read(link.secret, { agent: 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' });
    await read(link.secret, {});
    await api.db.orm.update(shareLink).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLink.id, link.link.id));
    await refused(link.secret, 410, 'share_link_expired');

    const views = await owner.get(`/v1/share-links/${link.link.id}/views`);
    assert.equal(views.status, 200, JSON.stringify(views.body));
    const entries = ShareViewEntry.array().parse(views.body);
    assert.deepEqual(entries.map(v => v.client), ['other', 'bot', 'browser_desktop', 'browser_mobile'], 'newest first; a refusal writes none');
    for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['client', 'viewedAt']);
    assert.equal(ShareViewEntry.array().parse((await owner.get(`/v1/share-links/${link.link.id}/views?limit=1`)).body).length, 1);
    assert.equal((await owner.get(`/v1/share-links/${newId()}/views`)).status, 404);
    const listed = ShareLinkView.array().parse((await owner.get(`/v1/share-links?targetId=${a.id}`)).body)[0]!;
    assert.equal(listed.viewCount, 4);
    assert.equal(listed.lastViewedAt, entries[0]!.viewedAt);

    const columns = await api.db.pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'share_link_view' ORDER BY column_name`);
    assert.deepEqual(columns.rows.map((r: { column_name: string }) => r.column_name), ['client', 'id', 'share_link_id', 'viewed_at', 'workspace_id']);
    const rows = await api.db.pool.query(`SELECT row_to_json(v)::text AS row FROM share_link_view v WHERE share_link_id = $1`, [link.link.id]);
    assert.equal(rows.rows.length, 4);
    const stored = rows.rows.map((r: { row: string }) => r.row).join('\n');
    for (const forbidden of [address, 'iPhone', 'Mozilla', 'Slackbot', 'Chrome', '127.0.0.1', 'node']) {
      assert.ok(!stored.includes(forbidden), `no user agent or address stored (${forbidden})`);
    }
    const linkRow = await api.db.pool.query(`SELECT row_to_json(l)::text AS row FROM share_link l WHERE id = $1`, [link.link.id]);
    assert.ok(!linkRow.rows[0].row.includes(address));
  });

  test('reads are rate-limited per client address and per link: 429 rate_limited with Retry-After', async () => {
    const a = await source('busy', ['Popular.']);
    const one = await share({ kind: 'conversation', targetId: a.id });
    const address = testAddress();
    for (let i = 0; i < SHARE_READS_PER_ADDRESS; i++) assert.equal((await guestRead(api.base, one.secret, { address })).status, 200, `read ${i + 1}`);
    const limited = await guestRead(api.base, one.secret, { address });
    assert.deepEqual([limited.status, limited.body.error], [429, 'rate_limited']);
    assert.ok(Number(limited.headers.get('retry-after')) >= 1 && Number(limited.headers.get('retry-after')) <= 60);
    assertPublicHeaders(limited, 'rate_limited');
    const unknown = await guestRead(api.base, `poii_shr_${'C'.repeat(43)}`, { address });
    assert.equal(unknown.status, 429, 'the address limit counts unknown secrets too');
    assert.equal((await guestRead(api.base, one.secret)).status, 200, 'another address still reads');

    const busy = await share({ kind: 'conversation', targetId: a.id });
    for (let start = 0; start < SHARE_READS_PER_LINK; start += 20) {
      const batch = await Promise.all(Array.from({ length: Math.min(20, SHARE_READS_PER_LINK - start) }, () => guestRead(api.base, busy.secret)));
      assert.deepEqual([...new Set(batch.map(r => r.status))], [200]);
    }
    const perLink = await guestRead(api.base, busy.secret);
    assert.deepEqual([perLink.status, perLink.body.error], [429, 'rate_limited'], 'a fresh address is refused once the link is busy');
    assert.ok(Number(perLink.headers.get('retry-after')) >= 1);
  });

  test('removing a person revokes the share links they made', async () => {
    const { actorId } = await join('approver');
    const a = await source('removal', ['Made by someone who leaves.']);
    // Only the owner can make links today; a link made under a wider `share` later is written here directly.
    const secret = `poii_shr_${randomUUID().replace(/-/g, '').padEnd(43, 'x')}`;
    const id = newId();
    await api.db.orm.insert(shareLink).values({
      id, workspaceId: me.workspace.id, createdByActorId: actorId, kind: 'conversation', targetId: a.id, secretSha256: sha(secret),
      expiresAt: new Date(Date.now() + DAY_MS),
    });
    await read(secret);
    assert.equal((await owner.del(`/v1/people/${actorId}`)).status, 204);
    await refused(secret, 410, 'share_link_revoked');
    const row = (await api.db.orm.select().from(shareLink).where(eq(shareLink.id, id)))[0]!;
    assert.equal(row.revokedByActorId, me.actor.id);
    const events = await api.db.orm.select().from(auditEvent).where(sql`${auditEvent.action} in ('share_link.revoked', 'member.removed')`);
    assert.ok(events.some(e => e.action === 'share_link.revoked' && e.targetId === id && (e.details as { cause?: string }).cause === 'member_removed'));
    assert.equal((events.find(e => e.action === 'member.removed' && e.targetId === actorId)?.details as { shareLinksRevoked?: number }).shareLinksRevoked, 1);
  });

  test('the public read needs no session and ignores one; nothing about the reader is resolved', async () => {
    const a = await source('anon', ['Anyone with the link.']);
    const link = await share({ kind: 'conversation', targetId: a.id });
    const anonymous = await fetch(`${api.base}/v1/shared/${link.secret}`, { headers: { 'x-forwarded-for': testAddress() } });
    assert.equal(anonymous.status, 200);
    const withBearer = await fetch(`${api.base}/v1/shared/${link.secret}`, { headers: { authorization: 'Bearer nonsense', 'x-forwarded-for': testAddress() } });
    assert.equal(withBearer.status, 200, 'a bad credential is not even looked at');
    assert.equal((await api.db.orm.select().from(shareLinkView).where(eq(shareLinkView.shareLinkId, link.link.id))).length, 2);
  });
});

describe('share links: the secret never reaches a log line or error tracking (integration)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let ingest: Server | undefined;
  let api: TestApi | undefined;
  const arrivals: Array<{ url: string; headers: string; body: string }> = [];

  before(async () => {
    database = await createFreshDatabase();
    ingest = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        arrivals.push({ url: req.url ?? '', headers: JSON.stringify(req.headers), body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"0"}');
      });
    });
    await new Promise<void>(resolve => ingest!.listen(0, '127.0.0.1', resolve));
    const port = (ingest.address() as AddressInfo).port;
    api = await startApi(database.url, { POII_ERROR_TRACKING_DSN: `http://publickey@127.0.0.1:${port}/42`, POII_ERROR_TRACKING_ENVIRONMENT: 'test' });
  });

  after(async () => {
    await api?.close();
    await new Promise<void>(resolve => (ingest ? ingest.close(() => resolve()) : resolve()));
    await database?.drop();
  });

  test('a 500 on the shared route logs and reports the route template, never the secret', async () => {
    const c = client(api!.base);
    const content = `Error tracking fixture ${randomUUID()}\nA line.\n`;
    const created = await c.post('/v1/sources', { title: 'Errors', kind: 'paste', content });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const link = await c.post('/v1/share-links', { kind: 'conversation', targetId: created.body.id });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const secret = secretOf(link.body.path);
    // This database now refuses every view row, so the read fails after the item is built: a 500.
    await api!.db.pool.query('ALTER TABLE share_link_view ADD CONSTRAINT test_fault_injection CHECK (false) NOT VALID');
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
    let reply;
    try {
      reply = await fetch(`${api!.base}/v1/shared/${secret}?again=${secret}`);
    } finally {
      console.error = original;
    }
    assert.equal(reply.status, 500);
    assert.equal(reply.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    const until = Date.now() + 5_000;
    while (arrivals.length === 0 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(arrivals.length, 1, 'one error report');
    const sent = JSON.stringify(arrivals);
    assert.ok(!sent.includes(secret) && !sent.includes(secret.slice('poii_shr_'.length)), 'the report never holds the secret');
    assert.ok(arrivals[0]!.body.includes('"route":"/v1/shared/:secret"'), 'the route template only');
    const line = logged.join('\n');
    assert.ok(line.includes('/v1/shared/:secret'), line);
    assert.ok(!line.includes(secret.slice('poii_shr_'.length)), 'the log line never holds the secret');
    await api!.db.pool.query('ALTER TABLE share_link_view DROP CONSTRAINT test_fault_injection');
  });
});
