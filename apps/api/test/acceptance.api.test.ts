// Release-one acceptance (ADR-0015, the paragraph after the Targets table; step 9 of its order), through the real HTTP
// API on fresh, migrated databases. One test per claim that had no direct test before; each is named after its claim,
// and docs/release-one-status.md maps every claim to its evidence, these tests included. Nothing is mocked: real
// PostgreSQL, a real storage directory and real jobs. AI stays off; no test here calls a provider.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AcceptInvitationResponse, BrowseResponse, ConversationImportResponse, CreatedConnectorClientResponse, CreatedInvitationResponse,
  CreatedShareLinkResponse, CreatedTokenResponse, FolderView, ImportBatchView, ImportItemList, ImportItemPreview, JobView, LabelView,
  LinkView, MeResponse, ProjectView, ReadingView, RecognitionView, RecordDetail, SourceArrivalView, SourceDetail, SourceView, UploadView,
} from '@poii/contracts';
import { eq, inArray } from 'drizzle-orm';
import { JSON_BODY_LIMIT } from '../src/app.module.js';
import { PUBLIC_INVITATION_PREFIX } from '../src/common/context.interceptor.js';
import { newId } from '../src/common/util.js';
import { approval, auditEvent, sourceRevision } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { DAY, fromNow, session, startSigninApi, testAddress, type Browserish } from './auth-helpers.js';

/** Every ADR-0027 switch that needs no outside account (search by meaning fetches a model; team sign-in needs AccessLobby). */
const FEATURES_BEYOND_RELEASE_ONE = {
  POII_REVIEWS_ENABLED: 'true', POII_VOTES_ENABLED: 'true', POII_RELATED_RECORDS_ENABLED: 'true', POII_AUDIT_LOG_ENABLED: 'true',
  POII_TEAM_ADMIN_ENABLED: 'true', POII_MEETINGS_ENABLED: 'true', POII_PAST_CHATS_ENABLED: 'true',
  POII_WORK_APPS_ENABLED: 'true', POII_WORK_APPS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};
import { declaredRoutes } from './declared-routes.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const MEMBER_PASSWORD = 'a long member password';

type Turn = { role: 'user' | 'assistant'; text: string };

/** Conversations in the shape of a ChatGPT export's conversations.json: one branch, root to current_node. */
function chatgptConversations(conversations: Array<{ id: string; title: string; turns: Turn[] }>): unknown[] {
  return conversations.map(conversation => {
    const mapping: Record<string, { id: string; message: unknown; parent: string | null; children: string[] }> = {
      root: { id: 'root', message: null, parent: null, children: [] },
    };
    let parent = 'root';
    conversation.turns.forEach((turn, i) => {
      const id = `${conversation.id}-m${i + 1}`;
      mapping[id] = {
        id, parent, children: [],
        message: {
          id, author: { role: turn.role, name: null }, create_time: 1772442840 + i * 60,
          content: { content_type: 'text', parts: [turn.text] }, recipient: 'all', metadata: {},
        },
      };
      mapping[parent]!.children.push(id);
      parent = id;
    });
    return {
      title: conversation.title, create_time: 1772442840, update_time: 1772442840 + conversation.turns.length * 60,
      mapping, current_node: parent, conversation_id: conversation.id, id: conversation.id,
    };
  });
}

// ----- sharing -----------------------------------------------------------------------------------------------------

describe('release-one acceptance: sharing (integration, local-signin, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi;
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    // The connector is on so that its management routes are there to be refused.
    // The connector and the ADR-0027 features are on, so that their write routes are placed below too.
    api = await startSigninApi(database.url, {
      POII_CONNECTOR_ENABLED: 'true', POII_API_BASE_URL: 'http://127.0.0.1:9', ...FEATURES_BEYOND_RELEASE_ONE,
    });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('sharing: an approver can confirm but cannot delete or manage settings, on every write route of the API', async () => {
    const tag = nonce();
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    const invited = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role: 'approver' })).body);
    const approver = session(api.base);
    const joined = await approver.post(`/v1/invitations/${invited.path.slice('/invitations/'.length)}/accept`, {
      login: `approver_${tag}`, password: MEMBER_PASSWORD, displayName: `Approver ${tag}`,
    });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    const approverId = AcceptInvitationResponse.parse(joined.body).actorId;

    // What the owner made, for the approver to try.
    const made = async (path: string, body: unknown, status = 201) => {
      const r = await owner.post(path, body);
      assert.equal(r.status, status, `${path}: ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const content = `Approver probe ${tag}\nWe decided to keep the queue.\nThe vendor list is reviewed yearly.\n`;
    const open = SourceView.parse(await made('/v1/sources', { title: `Open ${tag}`, kind: 'paste', content }));
    const closed = SourceView.parse(await made('/v1/sources', { title: `Closed ${tag}`, kind: 'paste', content: `Closed ${tag}\nPrivate.\n`, aiAllowed: false }));
    const recordOf = async (needle: string) => RecordDetail.parse(await made('/v1/records', {
      kind: 'decision', title: `${needle} ${tag}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: open.id, ...span(content, needle) }],
    }));
    const candidate = await recordOf('We decided to keep the queue.');
    const confirmed = await recordOf('The vendor list is reviewed yearly.');
    assert.equal((await owner.post(`/v1/records/${confirmed.id}/confirm`, {})).status, 200);
    const project = ProjectView.parse(await made('/v1/projects', { name: `Private ${tag}`, neverSendDefault: true }));
    const label = LabelView.parse(await made('/v1/labels', { kind: 'tag', name: `queue ${tag}` }));
    const otherLabel = LabelView.parse(await made('/v1/labels', { kind: 'tag', name: `other ${tag}` }));
    const ruleBody = { name: `Rule ${tag}`, condition: { titleContains: `matches nothing ${tag}` }, action: { projectId: project.id } };
    const rule = (await made('/v1/rules', ruleBody)).rule as { id: string; name: string };
    const token = CreatedTokenResponse.parse(await made('/v1/tokens', { name: `Reader ${tag}`, scopes: ['read'], expiresAt: fromNow(DAY) }));
    const pending = CreatedInvitationResponse.parse(await made('/v1/people/invitations', { role: 'viewer' }));
    const link = CreatedShareLinkResponse.parse(await made('/v1/share-links', { kind: 'conversation', targetId: open.id }));
    const redirectUris = ['http://127.0.0.1:9/callback'];
    const connectorClient = CreatedConnectorClientResponse.parse(await made('/v1/connector/clients', { name: `Client ${tag}`, redirectUris }));

    // It can confirm: the approval names the approver, with delegated authority.
    const confirm = await approver.post(`/v1/records/${candidate.id}/confirm`, { note: 'checked by the approver' });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    assert.equal(RecordDetail.parse(confirm.body).reviewState, 'confirmed');
    const row = (await api.db.orm.select().from(approval).where(eq(approval.recordId, candidate.id)))[0]!;
    assert.deepEqual([row.approvedByActorId, row.authority], [approverId, 'delegated']);

    // Every route that deletes material or changes a setting, with real ids and the body the owner would send: 403.
    const refused: Array<[method: string, template: string, path: string, body?: unknown]> = [
      ['DELETE', '/v1/sources/:id', `/v1/sources/${open.id}`, {}],
      ['DELETE', '/v1/records/:id', `/v1/records/${confirmed.id}`],
      ['PATCH', '/v1/sources/:id', `/v1/sources/${closed.id}`, { aiAllowed: true }],
      ['PATCH', '/v1/sources/:id', `/v1/sources/${open.id}`, { archived: true }],
      ['PATCH', '/v1/projects/:id', `/v1/projects/${project.id}`, { neverSendDefault: false }],
      ['PATCH', '/v1/labels/:id', `/v1/labels/${label.id}`, { archived: true }],
      ['POST', '/v1/labels/:id/merge', `/v1/labels/${label.id}/merge`, { into: otherLabel.id }],
      ['POST', '/v1/rules', '/v1/rules', ruleBody],
      ['PATCH', '/v1/rules/:id', `/v1/rules/${rule.id}`, { name: 'renamed by the approver' }],
      ['POST', '/v1/rules/:id/run', `/v1/rules/${rule.id}/run`, {}],
      ['POST', '/v1/rules/:id/undo', `/v1/rules/${rule.id}/undo`, {}],
      ['DELETE', '/v1/rules/:id', `/v1/rules/${rule.id}`],
      ['POST', '/v1/sources/read-again', '/v1/sources/read-again', {}],
      ['POST', '/v1/backup', '/v1/backup', {}],
      ['POST', '/v1/backups', '/v1/backups', {}],
      ['DELETE', '/v1/backups/:id/file', `/v1/backups/${newId()}/file`],
      ['POST', '/v1/restore', '/v1/restore', {}],
      ['PUT', '/v1/ai/caps', '/v1/ai/caps', { provider: 'anthropic', period: 'daily', capUsd: 50, currentPassword: MEMBER_PASSWORD }],
      ['POST', '/v1/ai/consents', '/v1/ai/consents', { mode: 'standing', subject: { kind: 'workspace' }, provider: 'anthropic', currentPassword: MEMBER_PASSWORD }],
      ['DELETE', '/v1/ai/consents/:id', `/v1/ai/consents/${newId()}`],
      ['POST', '/v1/ai/execute', '/v1/ai/execute', {}],
      ['POST', '/v1/ai/run', '/v1/ai/run', {}],
      ['POST', '/v1/ai/organise/runs', '/v1/ai/organise/runs', { sources: [open.id] }],
      // Sends nothing, but answers only those who may start the run it estimates (`ai_execute`).
      ['POST', '/v1/ai/organise/estimate', '/v1/ai/organise/estimate', { sources: [open.id] }],
      ['POST', '/v1/tokens', '/v1/tokens', { name: 'approver token', scopes: ['read'], expiresAt: fromNow(DAY) }],
      ['DELETE', '/v1/tokens/:id', `/v1/tokens/${token.token.id}`],
      ['POST', '/v1/people/invitations', '/v1/people/invitations', { role: 'viewer' }],
      ['DELETE', '/v1/people/invitations/:id', `/v1/people/invitations/${pending.invitation.id}`],
      ['DELETE', '/v1/people/:actorId', `/v1/people/${me.actor.id}`],
      ['POST', '/v1/share-links', '/v1/share-links', { kind: 'conversation', targetId: open.id }],
      ['DELETE', '/v1/share-links/:id', `/v1/share-links/${link.link.id}`],
      ['POST', '/v1/connector/clients', '/v1/connector/clients', { name: 'approver client', redirectUris }],
      ['DELETE', '/v1/connector/clients/:clientId', `/v1/connector/clients/${connectorClient.client.clientId}`],
      ['DELETE', '/v1/connector/grants/:id', `/v1/connector/grants/${newId()}`],
      ['POST', '/v1/chats/:id/turns/:n/preview', `/v1/chats/${newId()}/turns/1/preview`, {}],
      // "Ask every time" of Work with a model (ADR-0024 §3): the person's choice on a round serves reads to the model.
      ['POST', '/v1/chats/:id/turns/:n/rounds/:r', `/v1/chats/${newId()}/turns/1/rounds/1`, { choice: 'send', requestSha256: '0'.repeat(64) }],
      ['PUT', '/v1/people/:actorId/ai-allowance', `/v1/people/${approverId}/ai-allowance`, { dailyCapUsd: { anthropic: 1, openai: 1 }, topTierAllowed: false, currentPassword: MEMBER_PASSWORD }],
      ['DELETE', '/v1/people/:actorId/ai-allowance', `/v1/people/${approverId}/ai-allowance`],
      // ADR-0027 features: changing roles and ending sign-ins (team admin), work apps, and a recording sent to AI.
      ['PUT', '/v1/people/:actorId/role', `/v1/people/${approverId}/role`, { role: 'viewer' }],
      ['POST', '/v1/people/:actorId/sign-out', `/v1/people/${approverId}/sign-out`, {}],
      ['POST', '/v1/connector-apps', '/v1/connector-apps', {}],
      ['PATCH', '/v1/connector-apps/:id', `/v1/connector-apps/${newId()}`, {}],
      ['POST', '/v1/connector-apps/:id/read', `/v1/connector-apps/${newId()}/read`, {}],
      ['DELETE', '/v1/connector-apps/:id', `/v1/connector-apps/${newId()}`],
      ['POST', '/v1/meetings/recordings/parts', '/v1/meetings/recordings/parts', {}],
    ];
    const notRefused: string[] = [];
    for (const [method, template, path, body] of refused) {
      const reply = await approver.call(method, path, body);
      if (reply.status !== 403) notRefused.push(`${method} ${template} ${JSON.stringify(body ?? null)}: ${reply.status} ${reply.body?.error}`);
    }
    assert.deepEqual(notRefused, [], 'every delete and every setting is refused to an approver with 403');

    // Every other write route reads, proposes, confirms or is the person's own; each one is named here, so a route
    // added later must be placed on one side or the other before this test passes again.
    const openToApprover: Record<string, string> = {
      'POST /v1/actors': 'propose: name a person or app a source mentions',
      'POST /v1/sources': 'propose', 'POST /v1/sources/:id/revisions': 'propose',
      'POST /v1/sources/:id/revisions/from-original': 'propose: a new readable copy from the raw export a person asks for; a new revision, nothing confirmed (ADR-0023 §8)',
      'POST /v1/sources/files': 'propose: brings in their own upload as a file (ADR-0025)',
      'POST /v1/sources/:id/files': 'propose: a new version of a file, as the next revision (ADR-0025)',
      'POST /v1/sources/:id/read-again': 'propose: a file\'s own original read again, as the next revision when it reads otherwise (ADR-0025 §5)',
      'PATCH /v1/sources/:id': 'propose: a new title (its never-send and archived settings are refused above)',
      'POST /v1/records': 'propose', 'PATCH /v1/records/:id': 'propose: a candidate gets a new version',
      'POST /v1/records/:id/evidence': 'propose', 'DELETE /v1/records/:id/evidence/:evidenceId': 'propose: a candidate\'s quote, never the source',
      'POST /v1/records/:id/confirm': 'confirm', 'POST /v1/records/:id/reject': 'confirm', 'POST /v1/records/:id/status': 'propose',
      'POST /v1/records/:id/supersede': 'propose: the replacement needs its own confirmation',
      'POST /v1/exports/context-pack': 'read', 'POST /v1/exports/agent-instructions': 'read',
      'POST /v1/ai/preview': 'read: a preview sends nothing (execute and run are refused above)',
      'POST /v1/imports/conversations/preview': 'read', 'POST /v1/imports/conversations': 'propose',
      'POST /v1/jobs/:id/cancel': 'their own jobs only', 'POST /v1/uploads': 'propose', 'PUT /v1/uploads/:id/parts/:index': 'propose',
      'POST /v1/uploads/:id/complete': 'propose', 'DELETE /v1/uploads/:id': 'cancels their own upload',
      'POST /v1/import-batches': 'propose', 'DELETE /v1/import-batches/:id': 'their own batch; what it imported stays',
      'POST /v1/import-batches/:id/decisions': 'propose', 'POST /v1/import-batches/:id/projects': 'propose',
      'POST /v1/import-batches/:id/import': 'propose', 'POST /v1/import-batches/:id/items/:itemId/reviewed': 'propose',
      'POST /v1/raw-exports/backfill': 'propose: keeps raw exports of their own uploads only; adds no source, revision or record (ADR-0023 §8)',
      'POST /v1/projects': 'propose', 'PATCH /v1/projects/:id': 'propose: a name; loosening never-send is refused above',
      'POST /v1/folders': 'propose', 'PATCH /v1/folders/:id': 'propose', 'DELETE /v1/folders/:id': 'navigation only: its sources stay',
      'POST /v1/filing': 'propose', 'POST /v1/filing/remove': 'navigation only: the sources stay',
      'PATCH /v1/me/settings': 'their own opening screen', 'POST /v1/me/visit': 'their own visit', 'POST /v1/frame': 'their own visit, with the frame it answers',
      'DELETE /v1/me/recent': 'their own list of what they opened, nobody else\'s',
      'POST /v1/labels': 'propose', 'PATCH /v1/labels/:id': 'propose: a name or description; archiving is refused above',
      'POST /v1/assignments': 'propose', 'PATCH /v1/assignments/:id': 'confirm a suggestion', 'DELETE /v1/assignments/:id': 'confirm: takes a label off',
      'POST /v1/links': 'propose', 'PATCH /v1/links/:id': 'confirm a suggestion', 'DELETE /v1/links/:id': 'confirm: takes a link away, never a source',
      'POST /v1/page-timing': 'their own browser\'s timing',
      'POST /v1/web-errors': 'their own web app\'s error counts: a side, a kind and a page template, nothing stored',
      'POST /v1/chats/:id/turns/:n/proposals/:i': 'propose: a candidate from their own chat, waiting for review; never confirmed',
      'POST /v1/suggestions/decide': 'confirm: decides organising suggestions, each on its own; never a source',
      'PATCH /v1/suggestions/:id': 'confirm: decides one new label or filing',
      'POST /v1/chats': 'their own chat: the first message saved, nothing sent',
      'PATCH /v1/chats/:id': 'their own chat: its title, or the provider, tier or turn limit it would use; nothing sent',
      'PUT /v1/chats/:id/scope': 'their own chat of Work with a model: what the model may read, never-send refused; nothing sent',
      'PUT /v1/chats/:id/instructions': 'their own chat of Work with a model: their own instructions saved; nothing sent',
      'POST /v1/chats/:id/attachments': 'propose: their own complete upload becomes a source and is attached to their own chat; nothing sent',
      'POST /v1/chats/:id/turns': 'their own chat: a message saved, nothing sent',
      'POST /v1/chats/:id/turns/:n/send': 'their own chat: POII answers without AI at no cost; an AI answer needs a preview or a consent, both refused above',
      'POST /v1/connector/authorization': 'anyone signed in may deny; allowing is refused (connector.api.test.ts)',
      // ADR-0027 features. A check, a vote and its opening and closing never confirm or change the record.
      'POST /v1/records/:id/reviews': 'confirm: how a record that counts now held up; the record is unchanged',
      'POST /v1/records/:id/polls': 'confirm: puts a record waiting for review to a vote; never confirms it',
      'POST /v1/polls/:id/vote': 'confirm: their own vote', 'POST /v1/polls/:id/close': 'confirm: ends a vote; the record still waits',
      'POST /v1/meetings/transcripts': 'propose: a transcript becomes a source', 'POST /v1/meetings/:sourceId/proposals': 'propose: candidates waiting for review',
      'POST /v1/past-chats': 'propose: a past chat becomes a source',
    };
    const refusedTemplates = new Set(refused.map(([method, template]) => `${method} ${template}`));
    const writes = declaredRoutes(api).filter(r => r.method !== 'GET' && !r.template.startsWith(PUBLIC_INVITATION_PREFIX));
    assert.ok(writes.length > 60, `found ${writes.length} write routes`);
    const unplaced = writes.map(r => `${r.method} ${r.template}`).filter(k => !refusedTemplates.has(k) && !(k in openToApprover));
    assert.deepEqual(unplaced, [], 'every write route is either refused to an approver or named as open to one');
    const stale = Object.keys(openToApprover).filter(k => !writes.some(r => `${r.method} ${r.template}` === k));
    assert.deepEqual(stale, [], 'every route named as open exists');
    // And those are really open to an approver: none is refused for the role (fresh ids and empty bodies give 400 or 404).
    const closedForRole: string[] = [];
    for (const route of writes.filter(r => `${r.method} ${r.template}` in openToApprover)) {
      const reply = await approver.call(route.method, route.path, {});
      if (reply.status === 403 && reply.body?.error === 'role_not_allowed') closedForRole.push(`${route.method} ${route.template}`);
    }
    assert.deepEqual(closedForRole, []);

    // Nothing the approver tried changed anything.
    assert.equal((await owner.get(`/v1/sources/${open.id}`)).status, 200);
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${open.id}`)).body).archivedAt, null);
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${closed.id}`)).body).aiAllowed, false);
    assert.equal(RecordDetail.parse((await owner.get(`/v1/records/${confirmed.id}`)).body).reviewState, 'confirmed');
    const projects = ProjectView.array().parse((await owner.get('/v1/projects')).body);
    assert.equal(projects.find(p => p.id === project.id)?.neverSendDefault, true);
    assert.equal(LabelView.parse((await owner.get(`/v1/labels/${label.id}`)).body).archivedAt, null);
    const rules = (await owner.get('/v1/rules')).body as Array<{ id: string; name: string }>;
    assert.equal(rules.find(r => r.id === rule.id)?.name, rule.name);
    const tokens = (await owner.get('/v1/tokens')).body as Array<{ id: string; revokedAt: string | null }>;
    assert.equal(tokens.find(t => t.id === token.token.id)?.revokedAt, null);
    const shared = await fetch(`${api.base}/v1/shared/${link.path.slice('/s/'.length)}`, { headers: { accept: 'application/json', 'x-forwarded-for': testAddress() } });
    assert.equal(shared.status, 200, 'the share link still works');
    const clients = (await owner.get('/v1/connector/clients')).body as Array<{ clientId: string; disabled: boolean }>;
    assert.equal(clients.find(c => c.clientId === connectorClient.client.clientId)?.disabled, false);
    assert.equal((await owner.get('/v1/me')).status, 200, 'the owner is still a member');
  });
});

// ----- the reading view, organising and recognition, files and folders -------------------------------------------

describe('release-one acceptance: the reading view, recognition, files and folders (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = [200, 201, 204]): Promise<T> {
    const r = await reply;
    assert.ok(status.includes(r.status), `${r.status}: ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body;
  }
  const newSource = async (title: string, content: string, extra: Record<string, unknown> = {}) =>
    SourceView.parse(await ok(c.post('/v1/sources', { title, kind: 'paste', content, ...extra })));
  const quote = async (sourceId: string, content: string, needle: string, kind = 'decision', supersedes?: string) =>
    RecordDetail.parse(await ok(c.post(supersedes ? `/v1/records/${supersedes}/supersede` : '/v1/records', {
      kind, title: `${needle.slice(0, 60)}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(content, needle) }],
    })));
  const revisionRows = async (sourceId: string) =>
    api!.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, sourceId)).orderBy(sourceRevision.revisionNo);
  const detailOf = async (sourceId: string) => SourceDetail.parse(await ok(c.get(`/v1/sources/${sourceId}`)));
  const recordOf = async (id: string) => RecordDetail.parse(await ok(c.get(`/v1/records/${id}`)));

  test('the reading view: the original text never changes, whatever is done to its marks, records, labels, links and filing', async () => {
    const tag = nonce();
    const content = [
      `# Storage plan ${tag}`, '',
      'We keep one region for now. Backups run nightly at 02:30.', '',
      'Costs are reviewed every month. Old exports are deleted after a year.', '',
      'From next year we run two regions.', '',
    ].join('\n');
    const source = await newSource(`Original ${tag}`, content);
    const other = await newSource(`Other ${tag}`, `Other ${tag}\nA note that replaces nothing.\n`);
    const before = { detail: await detailOf(source.id), rows: await revisionRows(source.id) };
    assert.equal(before.detail.currentRevision.contentText, content);
    assert.equal(before.detail.currentRevision.contentSha256, sha256(content));

    // Marks and what is done to them, as the reading view does it: a suggestion, edited (a new version of the record),
    // given a second quote and that quote taken away, confirmed, its stage set; another rejected; a replacement written
    // and confirmed; a suggestion marked from selected text.
    const region = await quote(source.id, content, 'We keep one region for now.');
    await ok(c.patch(`/v1/records/${region.id}`, { title: `One region for now ${tag}`, body: 'Edited before confirming.', note: 'clearer title' }));
    const added = RecordDetail.parse(await ok(c.post(`/v1/records/${region.id}/evidence`, { sourceId: source.id, ...span(content, 'Backups run nightly at 02:30.'), role: 'supporting' })));
    const second = added.evidence.find(e => e.locator.startChar === content.indexOf('Backups run nightly at 02:30.'))!;
    await ok(c.del(`/v1/records/${region.id}/evidence/${second.id}`));
    await ok(c.post(`/v1/records/${region.id}/confirm`, { note: 'agreed' }));
    await ok(c.post(`/v1/records/${region.id}/status`, { lifecycleStatus: 'implemented' }));
    const costs = await quote(source.id, content, 'Costs are reviewed every month.', 'fact');
    await ok(c.post(`/v1/records/${costs.id}/reject`, { reason: 'not what we said' }));
    const two = await quote(source.id, content, 'From next year we run two regions.', 'decision', region.id);
    await ok(c.post(`/v1/records/${two.id}/confirm`, {}));
    await quote(source.id, content, 'Old exports are deleted after a year.', 'requirement');

    // Labels on the source and a passage, a typed link, filing in a project and a folder and out again, a pack.
    const labelId = LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name: `storage ${tag}` }))).id;
    await ok(c.post('/v1/assignments', { labelId, target: { sourceId: source.id } }));
    await ok(c.post('/v1/assignments', { labelId, target: { sourceId: source.id, revisionId: before.detail.currentRevision.id, ...span(content, 'Backups run nightly at 02:30.') } }));
    await ok(c.post('/v1/links', { fromSourceId: other.id, toSourceId: source.id, kind: 'mentions' }));
    const project = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Reading ${tag}` })));
    const folder = FolderView.parse(await ok(c.post('/v1/folders', { projectId: project.id, name: 'Plans' })));
    await ok(c.post('/v1/filing', { sourceIds: [source.id], folderId: folder.id }));
    await ok(c.post('/v1/filing/remove', { sourceIds: [source.id], folderId: folder.id }));
    await ok(c.post('/v1/exports/context-pack', { destination: 'person', recordIds: [two.id] }));
    // The same text sent again is the same source, and adds no revision.
    const again = await c.post('/v1/sources', { title: `Original again ${tag}`, kind: 'paste', content });
    assert.deepEqual([again.status, again.body.id, again.body.deduplicated], [200, source.id, true]);

    const after = { detail: await detailOf(source.id), rows: await revisionRows(source.id) };
    assert.deepEqual(after.rows, before.rows, 'every revision row is exactly as it was');
    assert.equal(after.detail.revisionCount, 1);
    assert.deepEqual(after.detail.currentRevision, before.detail.currentRevision);
    assert.equal(after.detail.currentRevision.contentText, content, 'the text, character for character');
    assert.equal(sha256(after.detail.currentRevision.contentText), before.detail.currentRevision.contentSha256);
    const reading = ReadingView.parse(await ok(c.get(`/v1/sources/${source.id}/reading`)));
    assert.equal(reading.revision.contentText, content, 'the reading view shows the stored text unchanged');
    assert.ok(reading.marks.length >= 4);
    for (const mark of reading.marks) assert.equal(mark.anchorResult, 'exact', 'every mark still sits on the same text');
  });

  test('organising and recognition: the same file, the same text and an overlapping export are recognised, and nothing is merged or deleted', async () => {
    const tag = nonce();
    const text = `Harbour notes ${tag}\n\nThe harbour opens in spring once the second quay is finished and inspected.\n\n`
      + 'Ferries keep the winter timetable until the inspection report is signed by the port authority.\n';
    // The same file twice: the second arrival is the same source, recorded as an arrival, with no new revision.
    const file = await newSource(`Harbour file ${tag}`, text, { kind: 'upload', fileName: 'harbour.txt' });
    const sameFile = await c.post('/v1/sources', { title: `Harbour file again ${tag}`, kind: 'upload', fileName: 'harbour-copy.txt', content: text });
    assert.deepEqual([sameFile.status, sameFile.body.id, sameFile.body.deduplicated], [200, file.id, true]);
    const arrivals = ((await ok(c.get(`/v1/sources/${file.id}/arrivals`))) as unknown[]).map(a => SourceArrivalView.parse(a));
    assert.deepEqual(arrivals.map(a => a.outcome), ['created', 'same_content']);
    // The same text with other line endings, tabs and trailing spaces: its own source, recognised as the same text.
    const variant = `${text.replace(/\n/g, '\r\n').replace('The harbour', 'The\tharbour').replace('inspected.', 'inspected.   ')}\r\n`;
    const sameText = await newSource(`Harbour from an email ${tag}`, variant);
    assert.notEqual(sameText.id, file.id);
    // An overlapping export: an early and a later export of a conversation, imported one after the other.
    const said = (i: number) => `Message ${i} of the harbour talk ${tag}: we compare the two quay designs line by line.`;
    const shared: Turn[] = [1, 2, 3, 4].map(i => ({ role: (i % 2 ? 'user' : 'assistant') as Turn['role'], text: said(i) }));
    const later: Turn[] = [...shared, ...[5, 6, 7, 8].map(i => ({ role: (i % 2 ? 'user' : 'assistant') as Turn['role'], text: said(i) }))];
    const importOne = async (turns: Turn[], id: string) => ConversationImportResponse.parse(await ok(c.post('/v1/imports/conversations', {
      file: chatgptConversations([{ id, title: `Quay designs ${tag}`, turns }]), fileName: 'conversations.json', conversationIds: [id],
    }))).results[0]!;
    const early = await importOne(shared, `quay-early-${tag}`);
    const late = await importOne(later, `quay-later-${tag}`);
    assert.equal(late.outcome, 'created');

    // Records on each, so "nothing deleted" covers what quotes them too.
    const onFile = await quote(file.id, text, 'The harbour opens in spring once the second quay is finished and inspected.');
    const onVariant = await quote(sameText.id, variant, 'Ferries keep the winter timetable until the inspection report is signed by the port authority.', 'fact');
    const ids = [file.id, sameText.id, early.sourceId!, late.sourceId!];
    const before = new Map(await Promise.all(ids.map(async id => [id, { detail: await detailOf(id), rows: await revisionRows(id) }] as const)));
    const recordsBefore = await Promise.all([onFile.id, onVariant.id].map(recordOf));

    // Recognised: the same text (level 2) is suggested as "same as" on arrival; the later export shares passages.
    const ofVariant = RecognitionView.parse(await ok(c.get(`/v1/sources/${sameText.id}/recognition`)));
    assert.deepEqual(ofVariant.sameText.map(m => m.sourceId), [file.id]);
    const suggested = ((await ok(c.get(`/v1/sources/${sameText.id}/links`))) as unknown[]).map(l => LinkView.parse(l));
    assert.deepEqual(suggested.map(l => [l.kind, l.madeBy, l.state, (l.basis as { level?: number }).level]), [['same_as', 'recognition', 'suggested', 2]]);
    const ofLate = RecognitionView.parse(await ok(c.get(`/v1/sources/${late.sourceId}/recognition`)));
    assert.deepEqual(ofLate.overlap.sources.map(s => s.sourceId), [early.sourceId]);
    assert.ok(ofLate.overlap.share > 0 && ofLate.overlap.share < 1, `a share of the later export is already in POII (${ofLate.overlap.share})`);

    // A person confirms "same as": the two stay two sources, each with its own text, revisions and records.
    const confirmed = LinkView.parse(await ok(c.patch(`/v1/links/${suggested[0]!.id}`, { state: 'confirmed' })));
    assert.equal(confirmed.state, 'confirmed');
    for (const id of ids) {
      const now = { detail: await detailOf(id), rows: await revisionRows(id) };
      assert.deepEqual(now.rows, before.get(id)!.rows, `${id}: revisions unchanged`);
      assert.deepEqual(now.detail.currentRevision, before.get(id)!.detail.currentRevision, `${id}: text unchanged`);
      assert.equal(now.detail.archivedAt, null);
    }
    assert.deepEqual(await Promise.all([onFile.id, onVariant.id].map(recordOf)), recordsBefore, 'the records quoting them are unchanged');
    const all = ((await ok(c.get('/v1/sources?archived=all&limit=200'))) as unknown[]).map(s => SourceView.parse(s).id);
    for (const id of ids) assert.ok(all.includes(id), `${id} is still a source of its own`);
    const merged = await api!.db.orm.select().from(auditEvent).where(inArray(auditEvent.action, ['source.deleted', 'source.merged']));
    assert.deepEqual(merged, [], 'nothing was deleted or merged');
  });

  test('organising and recognition: a rejected "same as" from recognition does not return, after a later copy, a new revision, the same text again or an agent', async () => {
    const tag = nonce();
    const text = `Tide table ${tag}\nHigh water at 06:10 and 18:40.\nThe slipway closes an hour either side.\n`;
    const first = await newSource(`Tide table ${tag}`, text);
    const second = await newSource(`Tide table, pasted ${tag}`, `${text.replace(/\n/g, '\r\n')}\r\n`);
    const linksOf = async (id: string) => ((await ok(c.get(`/v1/sources/${id}/links`))) as unknown[]).map(l => LinkView.parse(l));
    const pair = (l: LinkView) => [l.fromSource.id, l.toSource.id].sort().join(' ');
    const thePair = [first.id, second.id].sort().join(' ');
    const suggestion = (await linksOf(second.id)).find(l => pair(l) === thePair)!;
    assert.deepEqual([suggestion.kind, suggestion.madeBy, suggestion.state], ['same_as', 'recognition', 'suggested']);
    assert.equal(LinkView.parse(await ok(c.patch(`/v1/links/${suggestion.id}`, { state: 'rejected' }))).state, 'rejected');

    // A later copy is recognised against both, as new pairs; the rejected pair is not suggested again.
    const third = await newSource(`Tide table, third copy ${tag}`, `${text}\n\n`);
    assert.equal((await linksOf(third.id)).filter(l => l.kind === 'same_as' && l.state === 'suggested').length, 2);
    // A new revision of one of them, and the same text sent again, suggest nothing either.
    assert.equal((await c.post(`/v1/sources/${second.id}/revisions`, { content: `${text}Updated: the slipway reopens on Monday.\n` })).status, 201);
    const again = await c.post('/v1/sources', { title: `Tide table again ${tag}`, kind: 'paste', content: text });
    assert.deepEqual([again.status, again.body.id], [200, first.id]);
    // An agent may not bring it back.
    const minted = CreatedTokenResponse.parse(await ok(c.post('/v1/tokens', { name: `recogniser ${tag}`, scopes: ['propose'], expiresAt: fromNow(DAY) })));
    const agent = session(api!.base, { bearer: minted.secret });
    for (const [from, to] of [[first.id, second.id], [second.id, first.id]]) {
      const back = await agent.post('/v1/links', { fromSourceId: from, toSourceId: to, kind: 'same_as' });
      assert.deepEqual([back.status, back.body.error], [409, 'suggestion_rejected']);
    }

    const between = [...await linksOf(first.id), ...await linksOf(second.id)].filter(l => pair(l) === thePair);
    assert.deepEqual([...new Set(between.map(l => l.id))], [suggestion.id], 'one link for the pair, never a second');
    assert.ok(between.every(l => l.state === 'rejected'), 'and it stays rejected');
  });

  test('files and folders: filing, moving and taking out of folders never changes a source or its records', async () => {
    const tag = nonce();
    const content = `Filing ${tag}\nWe decided to keep the queue.\nThe queue is drained every night.\n`;
    const source = await newSource(`Filed ${tag}`, content);
    const decision = await quote(source.id, content, 'We decided to keep the queue.');
    await ok(c.post(`/v1/records/${decision.id}/confirm`, { note: 'agreed' }));
    const fact = await quote(source.id, content, 'The queue is drained every night.', 'fact');
    await ok(c.post(`/v1/records/${fact.id}/evidence`, { sourceId: source.id, ...span(content, 'We decided to keep the queue.'), role: 'supporting' }));
    const before = { detail: await detailOf(source.id), rows: await revisionRows(source.id), records: await Promise.all([decision.id, fact.id].map(recordOf)) };

    const p1 = ProjectView.parse(await ok(c.post('/v1/projects', { name: `First ${tag}` })));
    const p2 = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Second ${tag}` })));
    const f1 = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p1.id, name: 'Notes' })));
    const f2 = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p1.id, name: 'Drafts' })));
    const auditBefore = (await api!.db.orm.select().from(auditEvent).where(inArray(auditEvent.action, ['source.filed', 'source.unfiled', 'folder.updated', 'folder.removed']))).length;
    await ok(c.post('/v1/filing', { sourceIds: [source.id], folderId: f1.id }));
    await ok(c.post('/v1/filing', { sourceIds: [source.id], folderId: f2.id }));
    await ok(c.post('/v1/filing', { sourceIds: [source.id], projectId: p2.id, home: true }));
    await ok(c.patch(`/v1/folders/${f2.id}`, { parentFolderId: f1.id }));
    await ok(c.patch(`/v1/folders/${f1.id}`, { name: 'Notes, renamed' }));
    await ok(c.post('/v1/filing/remove', { sourceIds: [source.id], folderId: f2.id }));
    await ok(c.del(`/v1/folders/${f1.id}`));
    await ok(c.post('/v1/filing/remove', { sourceIds: [source.id], projectId: p2.id }));

    const after = { detail: await detailOf(source.id), rows: await revisionRows(source.id), records: await Promise.all([decision.id, fact.id].map(recordOf)) };
    assert.deepEqual(after.rows, before.rows, 'its revisions');
    assert.deepEqual(after.detail, before.detail, 'the source as the API shows it');
    assert.deepEqual(after.records, before.records, 'its records: versions, quotes and approvals');
    const audited = (await api!.db.orm.select().from(auditEvent).where(inArray(auditEvent.action, ['source.filed', 'source.unfiled', 'folder.updated', 'folder.removed']))).length;
    assert.ok(audited - auditBefore >= 7, `each filing step is audited (${audited - auditBefore})`);
  });

  test('files and folders: every source can be reached by browsing the projects and folders Files and folders lists, and "Not in a folder yet"', async () => {
    const tag = nonce();
    const doc = (title: string) => `${title}\nA line of ${title}.\n`;
    const loose = await newSource(`Loose ${tag}`, doc(`Loose ${tag}`));
    const top = await newSource(`Top ${tag}`, doc(`Top ${tag}`));
    const inFolder = await newSource(`In a folder ${tag}`, doc(`In a folder ${tag}`));
    const deeper = await newSource(`Deeper ${tag}`, doc(`Deeper ${tag}`));
    const twice = await newSource(`Twice ${tag}`, doc(`Twice ${tag}`));
    const secret = await newSource(`Never send ${tag}`, doc(`Never send ${tag}`), { aiAllowed: false });
    const archived = await newSource(`Archived ${tag}`, doc(`Archived ${tag}`));
    await ok(c.patch(`/v1/sources/${archived.id}`, { archived: true }));
    const file = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8'));
    const imported = ConversationImportResponse.parse(await ok(c.post('/v1/imports/conversations', {
      file, fileName: 'conversations.json', conversationIds: ['c0ffee00-0000-4000-8000-00000000c001'],
    }))).results[0]!.sourceId!;
    const p = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Browse ${tag}` })));
    const f = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p.id, name: 'Inside' })));
    const sub = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p.id, name: 'Deeper', parentFolderId: f.id })));
    const other = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Other ${tag}` })));
    await ok(c.post('/v1/filing', { sourceIds: [top.id], projectId: p.id }));
    await ok(c.post('/v1/filing', { sourceIds: [inFolder.id, secret.id], folderId: f.id }));
    await ok(c.post('/v1/filing', { sourceIds: [deeper.id, archived.id], folderId: sub.id }));
    await ok(c.post('/v1/filing', { sourceIds: [twice.id], folderId: sub.id }));
    await ok(c.post('/v1/filing', { sourceIds: [twice.id], projectId: other.id }));

    const reached = await reachableByBrowsing();
    const every = await allSources();
    assert.ok(every.length >= 9);
    for (const id of [loose.id, top.id, inFolder.id, deeper.id, twice.id, secret.id, archived.id, imported]) assert.ok(every.includes(id));
    assert.deepEqual(every.filter(id => !reached.has(id)), [], 'no source is out of reach of browsing');
  });

  // A source filed only in a project that is then archived (PATCH /v1/projects/:id {archived: true}, open to the API and
  // to propose tokens) is in no listed project and not in "Not in a folder yet": Files and folders lists archived
  // projects in a fold at the end (#247, the owner's fix 1), so browsing still reaches it.
  test('files and folders: every source can be reached by browsing, also one filed only in a project that was archived since', async () => {
    const tag = nonce();
    const kept = await newSource(`Kept in an archived project ${tag}`, `Kept ${tag}\nStill here.\n`);
    const p = ProjectView.parse(await ok(c.post('/v1/projects', { name: `To archive ${tag}` })));
    await ok(c.post('/v1/filing', { sourceIds: [kept.id], projectId: p.id }));
    await ok(c.patch(`/v1/projects/${p.id}`, { archived: true }));
    assert.ok((await allSources()).includes(kept.id), 'the source is kept');
    assert.ok((await reachableByBrowsing()).has(kept.id), 'and browsing reaches it');
  });

  /** Every source id, archived ones included. */
  async function allSources(): Promise<string[]> {
    const ids: string[] = [];
    for (let offset = 0; ; offset += 200) {
      const page = ((await ok(c.get(`/v1/sources?archived=all&limit=200&offset=${offset}`))) as unknown[]).map(s => SourceView.parse(s).id);
      ids.push(...page);
      if (page.length < 200) return ids;
    }
  }

  /** The sources browsing reaches as Files and folders offers it: each project it lists, archived ones included (their fold at the end), each of their folders, and the unfiled view. */
  async function reachableByBrowsing(): Promise<Set<string>> {
    const reached = new Set<string>();
    const browseAll = async (query: string) => {
      for (let offset = 0; ; offset += 200) {
        const page = BrowseResponse.parse(await ok(c.get(`/v1/browse?${query}&limit=200&offset=${offset}`)));
        for (const item of page.items) reached.add(item.source.id);
        if (offset + page.items.length >= page.total) return;
      }
    };
    await browseAll('view=unfiled');
    for (const project of ProjectView.array().parse(await ok(c.get('/v1/projects?archived=true')))) {
      await browseAll(`projectId=${project.id}`);
      for (const folder of FolderView.array().parse(await ok(c.get(`/v1/projects/${project.id}/folders`)))) await browseAll(`folderId=${folder.id}`);
    }
    return reached;
  }
});

// ----- imports: an export larger than today's limits ---------------------------------------------------------------

describe('release-one acceptance: an export larger than today\'s limits (integration, fresh database)', { skip: skipIntegration }, () => {
  /** Today's limit for one request to the API (app.module.ts), in bytes as the body parser counts them (1 mb = 2^20). */
  const requestLimit = (() => {
    const match = /^(\d+)mb$/.exec(JSON_BODY_LIMIT);
    assert.ok(match, `JSON_BODY_LIMIT is in mb (${JSON_BODY_LIMIT})`);
    return Number(match[1]) * 1024 * 1024;
  })();
  const CONVERSATIONS = 115;
  const MESSAGES = 20;
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let runner: JobRunner;
  let bytes: Buffer<ArrayBuffer>;
  let upload: UploadView;
  let batch: ImportBatchView;
  const markerOf = (n: number, i: number) => `Conversation ${n}, message ${i + 1} (acceptance export).`;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url); // the default part size, 8 MiB
    c = client(api.base);
    runner = api.app.get(JobRunner);

    // About 115 MB: a ZIP that stores conversations.json without compressing it, as a full-account export can be.
    const words = 'the harbour quay ferry timetable inspection spring winter design budget review region backup queue'.split(' ');
    const bodies = Array.from({ length: 23 }, (_, b) => {
      let text = '';
      for (let i = b; text.length < 49_000; i += 3) text += `${words[i % words.length]}${i % 17 === 0 ? '. ' : ' '}`;
      return text.trim();
    });
    const conversations = chatgptConversations(Array.from({ length: CONVERSATIONS }, (_, n) => ({
      id: `acceptance-large-${n}`, title: `Large export conversation ${n}`,
      turns: Array.from({ length: MESSAGES }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as Turn['role'], text: `${markerOf(n, i)} ${bodies[(n + i) % bodies.length]}` })),
    })));
    bytes = makeZip([{ name: 'conversations.json', data: JSON.stringify(conversations) }, { name: 'user.json', data: '{}' }]);
    assert.ok(bytes.length > requestLimit, `the export (${bytes.length} bytes) is larger than one API request may be (${requestLimit})`);

    const made = await c.post('/v1/uploads', { fileName: 'chatgpt-full-export.zip', mediaType: 'application/zip', byteLength: bytes.length, sha256: sha256(bytes) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    upload = UploadView.parse(made.body);
    assert.ok(upload.chunkCount > 1);
    for (let i = 0; i < upload.chunkCount; i++) {
      const part = bytes.subarray(i * upload.chunkSize, (i + 1) * upload.chunkSize);
      assert.ok(part.length < requestLimit);
      const r: Response = await fetch(`${api.base}/v1/uploads/${upload.id}/parts/${i}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: part });
      assert.equal(r.status, 200, await r.text());
    }
    assert.equal((await c.post(`/v1/uploads/${upload.id}/complete`, {})).status, 202);
    await runner.drain();
    upload = UploadView.parse((await c.get(`/v1/uploads/${upload.id}`)).body);
    assert.equal(upload.status, 'complete', upload.error ?? '');

    const read = await c.post('/v1/import-batches', { uploadIds: [upload.id] });
    assert.equal(read.status, 202, JSON.stringify(read.body));
    await runner.drain();
    const job = JobView.parse((await c.get(`/v1/jobs/${ImportBatchView.parse(read.body).readJobId}`)).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    batch = ImportBatchView.parse((await c.get(`/v1/import-batches/${read.body.id}`)).body);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  const items = async (query = '') => ImportItemList.parse((await c.get(`/v1/import-batches/${batch.id}/items${query}`)).body);
  async function everyItem() {
    const out: ImportItemList['items'] = [];
    for (let offset = 0; ; offset += 200) {
      const page = await items(`?limit=200&offset=${offset}`);
      out.push(...page.items);
      if (out.length >= page.total) return out;
    }
  }
  const storedOriginal = () => readFileSync(join(api!.storageDir, 'originals', upload.sha256!));

  test('imports: an export larger than today\'s limits is kept unchanged with its hash', async () => {
    assert.equal(upload.sha256, sha256(bytes));
    assert.equal(upload.byteLength, bytes.length);
    assert.deepEqual(batch.uploads.map(u => [u.uploadId, u.sha256, u.byteLength]), [[upload.id, sha256(bytes), bytes.length]]);
    const kept = storedOriginal();
    assert.equal(kept.length, bytes.length);
    assert.ok(kept.equals(bytes), 'the stored original is the export, byte for byte');
    assert.equal(sha256(kept), upload.sha256);
  });

  test('imports: every conversation in it is listed and readable before anything is imported', async () => {
    assert.equal(batch.status, 'ready');
    assert.deepEqual(batch.counts, { conversations: CONVERSATIONS, documents: 0, unreadable: 0 });
    const listed = await everyItem();
    assert.equal(listed.length, CONVERSATIONS);
    assert.deepEqual(listed.map(i => i.title).sort(), Array.from({ length: CONVERSATIONS }, (_, n) => `Large export conversation ${n}`).sort());
    for (const item of listed) {
      const n = Number(item.title.split(' ').at(-1));
      assert.equal(item.messageCount, MESSAGES, item.title);
      const preview = ImportItemPreview.parse((await c.get(`/v1/import-batches/${batch.id}/items/${item.id}`)).body);
      assert.equal(preview.layout.kind, 'conversation', item.title);
      assert.equal(preview.layout.blocks.filter(b => b.type === 'message').length, MESSAGES, item.title);
      for (const i of [0, MESSAGES - 1]) assert.ok(preview.text.includes(markerOf(n, i)), `${item.title}: message ${i + 1} reads in full`);
    }
    assert.equal(((await c.get('/v1/sources?archived=all')).body as unknown[]).length, 0, 'reading and opening imported nothing');
  });

  test('imports: only what is chosen is imported', async () => {
    const listed = await everyItem();
    const chosen = listed.filter(i => ['Large export conversation 3', 'Large export conversation 77'].includes(i.title));
    const skipped = listed.find(i => i.title === 'Large export conversation 40')!;
    assert.equal(chosen.length, 2);
    await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', itemIds: chosen.map(i => i.id) });
    await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'skip', itemIds: [skipped.id] });
    await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'later', filter: { decision: 'undecided' } });
    const started = await c.post(`/v1/import-batches/${batch.id}/import`, {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    await runner.drain();
    assert.equal(JobView.parse((await c.get(`/v1/jobs/${started.body.jobId}`)).body).status, 'succeeded');

    const sources = ((await c.get('/v1/sources?archived=all&limit=200')).body as unknown[]).map(s => SourceView.parse(s));
    assert.equal(sources.length, chosen.length, 'exactly the chosen conversations became sources');
    const imported = (await items('?importStatus=imported&limit=200')).items;
    assert.deepEqual(imported.map(i => i.id).sort(), chosen.map(i => i.id).sort());
    for (const item of imported) {
      const preview = ImportItemPreview.parse((await c.get(`/v1/import-batches/${batch.id}/items/${item.id}`)).body);
      const source = SourceDetail.parse((await c.get(`/v1/sources/${item.sourceId}`)).body);
      assert.equal(source.currentRevision.contentText, preview.text, 'what was read before importing is what was imported');
    }
    assert.ok(storedOriginal().equals(bytes), 'importing leaves the stored export unchanged');
    assert.ok(existsSync(join(api!.storageDir, 'originals', upload.sha256!)));
  });
});
