// ADR-0015 §6 through the real HTTP API on fresh, migrated databases: the strictest never-send setting wins when
// content arrives again, and every arrival of content is recorded. Nothing is mocked: real PostgreSQL, real storage
// directory, the fictional conversation fixtures in fixtures/exports/.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AI_CONTEXT_HEADER, ConversationImportResponse, CreateSourceRequest, RecordDetail, RestoreResponse, SourceArrivalView, SourceDetail,
  SourceView,
} from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, sourceArrival, sourceRevision } from '../src/db/schema/index.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const migration0006 = fileURLToPath(new URL('../drizzle/0006_source_arrivals.sql', import.meta.url));
const loadChatgpt = (): any[] => JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8'));
const BACKUP = 'c0ffee00-0000-4000-8000-00000000c001';

describe('never-send on duplicates and arrivals (integration, fresh database)', { skip: skipIntegration }, () => {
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

  async function post(body: Record<string, unknown>) {
    const r = await c.post('/v1/sources', { kind: 'paste', ...body });
    assert.ok(r.status === 201 || r.status === 200, JSON.stringify(r.body));
    return { status: r.status, view: SourceView.parse(r.body) };
  }
  const arrivals = async (sourceId: string) => {
    const r = await c.get(`/v1/sources/${sourceId}/arrivals`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as unknown[]).map(a => SourceArrivalView.parse(a));
  };
  async function candidate(sourceId: string, content: string, needle: string) {
    const r = await c.post('/v1/records', {
      kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(content, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }

  test('content that arrives marked never-send makes an allowed duplicate never-send, with every record quoting it', async () => {
    const content = 'Tightening probe\nWe keep the ledger in one region.\n';
    const first = await post({ title: 'Allowed first', content });
    assert.equal(first.status, 201);
    assert.equal(first.view.aiAllowed, true);
    const quoted = await candidate(first.view.id, content, 'We keep the ledger in one region.');
    assert.equal(quoted.aiAllowed, true);

    const again = await post({ title: 'Same text, never send', kind: 'upload', fileName: 'notes.md', content, aiAllowed: false });
    assert.equal(again.status, 200);
    assert.equal(again.view.id, first.view.id, 'the existing source is returned');
    assert.equal(again.view.deduplicated, true);
    assert.equal(again.view.neverSendTightened, true);
    assert.equal(again.view.aiAllowed, false);
    assert.equal(again.view.title, 'Allowed first', 'the source keeps its own title');
    assert.equal(again.view.revisionCount, 1, 'nothing new is stored');

    const detail = SourceDetail.parse((await c.get(`/v1/sources/${first.view.id}`)).body);
    assert.equal(detail.aiAllowed, false);
    const record = RecordDetail.parse((await c.get(`/v1/records/${quoted.id}`)).body);
    assert.equal(record.aiAllowed, false, 'the record quoting it inherits never-send');

    const forAi = await c.get(`/v1/sources/${first.view.id}`, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(forAi.status, 409);
    assert.equal(forAi.body.error, 'ai_not_allowed');

    const events = await api!.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.targetId, first.view.id), eq(auditEvent.action, 'source.updated')));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.details.changes, { aiAllowed: false });
    assert.equal(events[0]!.details.cause, 'never_send_arrival');

    const list = await arrivals(first.view.id);
    assert.deepEqual(list.map(a => a.outcome), ['created', 'same_content']);
    const [created, repeat] = list as [SourceArrivalView, SourceArrivalView];
    assert.equal(created.aiAllowedRequested, true);
    assert.equal(created.neverSendTightened, false);
    assert.equal(created.revisionId, first.view.currentRevision.id);
    assert.equal(repeat.kind, 'upload');
    assert.equal(repeat.title, 'Same text, never send', 'the arrival keeps the title it came with');
    assert.equal(repeat.fileName, 'notes.md');
    assert.equal(repeat.aiAllowedRequested, false);
    assert.equal(repeat.neverSendTightened, true);
    assert.equal(repeat.revisionId, first.view.currentRevision.id, 'the arrival points at the revision holding exactly this text');
    assert.equal(repeat.contentSha256, first.view.currentRevision.contentSha256);
    assert.equal(repeat.backfilled, false);
    assert.equal(repeat.actorId, created.actorId);
  });

  test('an allowed arrival never loosens a never-send source', async () => {
    const content = 'Loosening probe\nThe salary bands stay private.\n';
    const first = await post({ title: 'Never send first', content, aiAllowed: false });
    assert.equal(first.view.aiAllowed, false);
    const again = await post({ title: 'Allowed again', content, aiAllowed: true });
    assert.equal(again.status, 200);
    assert.equal(again.view.aiAllowed, false);
    assert.equal(again.view.neverSendTightened, undefined);
    const list = await arrivals(first.view.id);
    assert.deepEqual(list.map(a => [a.outcome, a.aiAllowedRequested, a.neverSendTightened]), [['created', false, false], ['same_content', true, false]]);
    const events = await api!.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.targetId, first.view.id), eq(auditEvent.action, 'source.updated')));
    assert.equal(events.length, 0, 'no policy change was made');
  });

  test('an origin key match is same_origin; new content through the API is revision_added; the same content again is same_content', async () => {
    const originKey = 'test:arrivals:keyed';
    const v1 = await post({ title: 'Keyed', content: 'keyed v1\n', originKey });
    const v2 = await post({ title: 'Keyed', content: 'keyed v2\n', originKey });
    assert.equal(v2.view.id, v1.view.id);
    assert.equal(v2.view.revisionCount, 1, 'create never adds a revision');
    const added = await c.post(`/v1/sources/${v1.view.id}/revisions`, { content: 'keyed v2\n', note: 'second' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const same = await c.post(`/v1/sources/${v1.view.id}/revisions`, { content: 'keyed v2\n' });
    assert.equal(same.status, 200);
    const list = await arrivals(v1.view.id);
    assert.deepEqual(list.map(a => a.outcome), ['created', 'same_origin', 'revision_added', 'same_content']);
    assert.equal(list[1]!.revisionId, null, 'the new text of an origin match was not stored by create');
    assert.equal(list[2]!.revisionId, added.body.id);
    assert.equal(list[3]!.revisionId, added.body.id);
  });

  test('the conversation importer: never-send tightens an earlier import, and a re-import with new text is one revision_added arrival', async () => {
    const importOne = async (file: unknown, aiAllowed: boolean) => {
      const r = await c.post('/v1/imports/conversations', { file, fileName: 'conversations.json', conversationIds: [BACKUP], aiAllowed });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return ConversationImportResponse.parse(r.body).results[0]!;
    };
    const first = await importOne(loadChatgpt(), true);
    assert.equal(first.outcome, 'created');
    const again = await importOne(loadChatgpt(), false);
    assert.equal(again.outcome, 'unchanged');
    assert.equal(SourceDetail.parse((await c.get(`/v1/sources/${first.sourceId}`)).body).aiAllowed, false);

    const edited = loadChatgpt();
    const conversation = edited.find((x: any) => (x.conversation_id ?? x.id) === BACKUP);
    const node = Object.values(conversation.mapping as Record<string, any>).find(n => Array.isArray(n?.message?.content?.parts) && typeof n.message.content.parts[0] === 'string' && n.message.content.parts[0].length > 0)!;
    node.message.content.parts[0] = `${node.message.content.parts[0]} (edited later)`;
    const revised = await importOne(edited, true);
    assert.equal(revised.outcome, 'revised');
    assert.equal(SourceDetail.parse((await c.get(`/v1/sources/${first.sourceId}`)).body).aiAllowed, false, 'an allowed re-import does not loosen it');

    const list = await arrivals(first.sourceId!);
    assert.deepEqual(list.map(a => [a.outcome, a.aiAllowedRequested, a.neverSendTightened]), [
      ['created', true, false], ['same_origin', false, true], ['revision_added', true, false],
    ]);
    assert.equal(list[2]!.revisionId, revised.revisionId);
    assert.equal(list[2]!.fileName, 'conversations.json');
  });

  test('a propose-only agent token tightens too, and the arrival names the token', async () => {
    const identity = await api!.ports.identity.resolve({ headers: {} });
    const agent = (await api!.db.orm.insert(actor).values({
      id: newId(), workspaceId: identity.workspace.id, kind: 'agent_token', displayName: 'Arrival test token', authority: null,
      details: { scopes: ['read', 'propose'] },
    }).returning())[0]!;
    const content = 'Token probe\nThe vendor list is internal.\n';
    const owner = await post({ title: 'Owner paste', content });
    const sources = api!.app.get(SourcesService);
    const ctx = { actor: agent, workspace: identity.workspace, requestId: 'arrival-token' };
    const { view, created, arrivalId } = await sources.create(ctx, CreateSourceRequest.parse({ title: 'Token paste', kind: 'paste', content, aiAllowed: false }));
    assert.equal(created, false);
    assert.equal(view.id, owner.view.id);
    assert.equal(view.aiAllowed, false);
    const row = (await api!.db.orm.select().from(sourceArrival).where(eq(sourceArrival.id, arrivalId)))[0]!;
    assert.equal(row.actorId, agent.id);
    assert.equal(row.requestId, 'arrival-token');
    assert.equal(row.neverSendTightened, true);
  });

  test('deleting a source removes its arrivals; the tombstone stays', async () => {
    const content = 'Deletion probe\nNothing to keep here.\n';
    const made = await post({ title: 'To delete', content, fileName: 'secret-name.md' });
    await post({ title: 'Again', content });
    assert.equal((await arrivals(made.view.id)).length, 2);
    assert.equal((await c.del(`/v1/sources/${made.view.id}`, { reason: 'test' })).status, 204);
    const left = await api!.db.orm.select().from(sourceArrival).where(eq(sourceArrival.sourceId, made.view.id));
    assert.equal(left.length, 0);
    assert.equal((await c.get(`/v1/sources/${made.view.id}/arrivals`)).status, 404);
  });

  test('a backup carries the arrivals and a restore into an empty install brings them back', async () => {
    const backup = await c.post('/v1/backup', {});
    assert.equal(backup.status, 200, JSON.stringify(backup.body).slice(0, 300));
    const doc = backup.body as Record<string, unknown> & { sourceArrivals?: unknown[] };
    const expected = await api!.db.orm.select({ n: sql<number>`count(*)::int` }).from(sourceArrival);
    assert.equal(doc.sourceArrivals?.length, expected[0]!.n);
    assert.ok(expected[0]!.n > 0);

    const empty = await createFreshDatabase();
    const other = await startApi(empty.url);
    try {
      const restored = await client(other.base).post('/v1/restore', { backup: doc });
      assert.equal(restored.status, 200, JSON.stringify(restored.body).slice(0, 300));
      const response = RestoreResponse.parse(restored.body);
      assert.equal(response.restored.sourceArrivals, expected[0]!.n);
      const count = await other.db.orm.select({ n: sql<number>`count(*)::int` }).from(sourceArrival);
      assert.equal(count[0]!.n, expected[0]!.n);

      const { sourceArrivals: _a, ...older } = doc;
      const third = await createFreshDatabase();
      const oldInstall = await startApi(third.url);
      try {
        const fromOlder = await client(oldInstall.base).post('/v1/restore', { backup: older });
        assert.equal(fromOlder.status, 200, 'a backup made before arrivals existed still restores');
        assert.equal(RestoreResponse.parse(fromOlder.body).restored.sourceArrivals, undefined);
      } finally {
        await oldInstall.close();
        await third.drop();
      }
    } finally {
      await other.close();
      await empty.drop();
    }
  });

  test('migration 0006 backfills one arrival per existing revision, with what the database knew', async () => {
    const content = 'Backfill probe\nrevision one\n';
    const made = await post({ title: 'Backfill', content, aiAllowed: false, fileName: 'backfill.md', kind: 'upload' });
    const second = await c.post(`/v1/sources/${made.view.id}/revisions`, { content: 'Backfill probe\nrevision two\n' });
    assert.equal(second.status, 201);
    // Start from a database as it was before 0006 ran: no arrivals at all. Then run the migration's backfill statement.
    await api!.db.orm.delete(sourceArrival);
    const statements = readFileSync(migration0006, 'utf8').split('--> statement-breakpoint');
    const backfill = statements[statements.length - 1]!;
    assert.match(backfill, /INSERT INTO "source_arrival"/);
    await api!.db.orm.execute(sql.raw(backfill));

    const revisions = await api!.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, made.view.id));
    const rows = await api!.db.orm.select().from(sourceArrival).where(eq(sourceArrival.sourceId, made.view.id));
    assert.equal(rows.length, 2);
    for (const row of rows) {
      const revision = revisions.find(r => r.id === row.id)!;
      assert.ok(revision, 'a backfilled arrival takes the id of its revision');
      assert.equal(row.revisionId, revision.id);
      assert.equal(row.backfilled, true);
      assert.equal(row.contentSha256, revision.contentSha256);
      assert.equal(row.actorId, revision.createdByActorId);
      assert.equal(row.aiAllowedRequested, false);
      if (revision.revisionNo === 1) {
        assert.equal(row.outcome, 'created');
        assert.equal(row.fileName, 'backfill.md');
        assert.equal(row.kind, 'upload');
      } else {
        assert.equal(row.outcome, 'revision_added');
        assert.equal(row.fileName, null);
      }
    }
    const total = await api!.db.orm.select({ n: sql<number>`count(*)::int` }).from(sourceArrival);
    const allRevisions = await api!.db.orm.select({ n: sql<number>`count(*)::int` }).from(sourceRevision);
    assert.equal(total[0]!.n, allRevisions[0]!.n, 'one arrival per revision');
  });
});
