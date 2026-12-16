// poii.backup v2 through the real HTTP API on fresh, migrated databases (ADR-0015 §8 "Backups at any size"):
// a backup made by a job, listed and downloaded; restored by a job from a resumable upload into an empty install, with
// every row, every original byte for byte, approvals and histories reproduced; a second restore changes nothing; a
// cut or edited file is refused with nothing written; a v1 document still restores, from a body and from an upload.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { BackupView, JobView, RecentResponse, RestoreJobResult } from '@poii/contracts';
import { eq, sql } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import {
  aiUsage, exportRun, labelAssignment, organisePassageDone, organiseSuggestion, sourceArrival, sourcePassage, sourceRevision, source,
} from '../src/db/schema/index.js';
import { backfillPassages } from '../src/modules/sources/passages.js';
import { revisionStorageKey } from '../src/modules/sources/sources.service.js';
import { ORIGINAL_PART_BYTES } from '../src/modules/backup/stream-format.js';
import { download, lines, makeBackup, runJob, sha256, uploadFile, workspaceRows } from './backup-helpers.js';
import { client, createFreshDatabase, fixture, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

type Fresh = { url: string; drop: () => Promise<void> };

describe('poii.backup v2: backup and restore as jobs (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Fresh[] = [];
  const apis: TestApi[] = [];
  let api1: TestApi;
  let c1: Client;
  let workspaceId: string;
  let backupId: string;
  let file: Buffer<ArrayBuffer>;
  const records: Record<string, string> = {};
  /** What the owner opened last (ADR-0023 §9 item 2), newest first, and the source deleted after it was opened. */
  const opened = { chain: '', gone: '' };

  async function install(): Promise<{ api: TestApi; c: Client }> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(256 * 1024) });
    apis.push(api);
    return { api, c: client(api.base) };
  }

  before(async () => {
    ({ api: api1, c: c1 } = await install());
    const me = (await c1.get('/v1/me')).body;
    workspaceId = me.workspace.id;
    const texts = { chain: fixture('decision-chain', 'v2'), rate: fixture('intent-vs-observed', 'v2'), price: fixture('price-conflict', 'v2') };
    const paste = async (title: string, content: string, extra: Record<string, unknown> = {}) => {
      const r = await c1.post('/v1/sources', { title, kind: 'paste', content, origin: { fixture: title }, ...extra });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body as { id: string; currentRevision: { id: string } };
    };
    const chain = await paste('decision-chain', texts.chain);
    const rate = await paste('intent-vs-observed', texts.rate, { aiAllowed: false });
    const price = await paste('price-conflict', texts.price);
    const gone = await paste('to be deleted', `A note that is deleted later ${newId()}`);
    // A second revision, and an arrival of the same content.
    assert.equal((await c1.post(`/v1/sources/${price.id}/revisions`, { content: `${texts.price}\nAdded later.\n`, note: 'second take' })).status, 201);
    assert.equal((await c1.post('/v1/sources', { title: 'again', kind: 'paste', content: texts.chain })).status, 200);
    const assistant = (await c1.post('/v1/actors', { kind: 'ai_assistant', displayName: 'Chat assistant (pasted)' })).body;
    const ev = (s: { id: string }, text: string, needle: string) => ({ sourceId: s.id, ...span(text, needle), role: 'primary' });
    const create = async (body: Record<string, unknown>) => {
      const r = await c1.post('/v1/records', body);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body as { id: string };
    };
    const bull = await create({
      kind: 'decision', title: 'Lanternfish uses BullMQ', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      effectiveAt: '2026-03-04T16:02:00Z', evidence: [ev(chain, texts.chain, 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.')],
    });
    const question = await create({
      kind: 'question', title: 'Adopt RabbitMQ?', statementMode: 'paraphrased', statedRole: 'assistant', statedByActorId: assistant.id,
      evidence: [ev(chain, texts.chain, 'You should adopt RabbitMQ for Lanternfish.')],
    });
    const limit = await create({
      kind: 'requirement', title: 'Partner tokens: 100 requests per minute', statementMode: 'quoted', statedRole: 'owner',
      evidence: [ev(rate, texts.rate, 'Each partner token is limited to **100 requests per minute** on the public routing API.')],
    });
    for (const r of [bull, limit]) assert.equal((await c1.post(`/v1/records/${r.id}/confirm`, {})).status, 200);
    assert.equal((await c1.post(`/v1/records/${question.id}/reject`, { reason: 'Answered' })).status, 200);
    assert.equal((await c1.post(`/v1/records/${limit.id}/status`, { lifecycleStatus: 'implemented', note: 'shipped' })).status, 200);
    const nats = (await c1.post(`/v1/records/${bull.id}/supersede`, {
      kind: 'decision', title: 'Lanternfish moves to NATS JetStream from release two', statementMode: 'quoted', statedRole: 'owner',
      lifecycleStatus: 'decided', effectiveAt: '2026-05-19T11:40:00Z',
      evidence: [ev(chain, texts.chain, 'Decision: Lanternfish moves to NATS JetStream for order routing from release two.')],
    })).body as { id: string };
    assert.equal((await c1.post(`/v1/records/${nats.id}/confirm`, {})).status, 200);
    Object.assign(records, { bull: bull.id, question: question.id, limit: limit.id, nats: nats.id });
    // What the owner opened last, the source deleted next among them: a person_setting row like any other.
    for (const item of [{ kind: 'source', id: gone.id }, { kind: 'record', id: bull.id }, { kind: 'source', id: chain.id, position: { startChar: 0, endChar: 8 } }]) {
      const noted = await c1.post('/v1/me/visit', { opened: item });
      assert.equal(noted.status, 200, JSON.stringify(noted.body));
    }
    Object.assign(opened, { chain: chain.id, gone: gone.id });
    assert.equal((await c1.del(`/v1/sources/${gone.id}`, { reason: 'test tombstone' })).status, 204);
    // Files and folders (ADR-0015 §5): a project, nested folders (a parent link restored last), filing with a home
    // project and in two folders, and a person's own setting.
    const made = async (path: string, body: Record<string, unknown>) => {
      const r = await c1.post(path, body);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body as { id: string };
    };
    const harbour = await made('/v1/projects', { name: 'Harbour', externalRefs: [{ provider: 'chatgpt', id: 'g-p-backup' }] });
    const other = await made('/v1/projects', { name: 'Elsewhere', neverSendDefault: true });
    const notes = await made('/v1/folders', { projectId: harbour.id, name: 'Notes' });
    const deeper = await made('/v1/folders', { projectId: harbour.id, parentFolderId: notes.id, name: 'Deeper' });
    for (const body of [
      { sourceIds: [chain.id, price.id], folderId: deeper.id }, { sourceIds: [chain.id], folderId: notes.id },
      { sourceIds: [chain.id], projectId: other.id, home: true },
    ]) assert.equal((await c1.post('/v1/filing', body)).status, 200);
    assert.equal((await c1.patch('/v1/me/settings', { openingScreen: 'files' })).status, 200);
    // Labels and rules (ADR-0015 §6): a topic tree, a tag merged into another (both links restored last), a mention,
    // a rule that files and labels a source (its filing points at the rule), and labels on a source, a passage and a
    // record.
    const infra = await made('/v1/labels', { kind: 'topic', name: 'Infrastructure', synonyms: ['infra'] });
    const queues = await made('/v1/labels', { kind: 'topic', name: 'Queues', parentLabelId: infra.id });
    const pg = await made('/v1/labels', { kind: 'tag', name: 'postgres' });
    const pgsql = await made('/v1/labels', { kind: 'tag', name: 'PostgreSQL' });
    assert.equal((await c1.post(`/v1/labels/${pg.id}/merge`, { into: pgsql.id })).status, 200);
    const lanternfish = await made('/v1/labels', { kind: 'mention', name: 'Lanternfish', mentionType: 'app' });
    const rule = await c1.post('/v1/rules', {
      name: 'Rate limits go to Harbour', condition: { titleContains: 'intent' }, action: { projectId: harbour.id, labelId: queues.id },
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    assert.equal(rule.body.filed, 1, 'the rule filed a source');
    for (const target of [
      { sourceId: price.id },
      { sourceId: chain.id, revisionId: chain.currentRevision.id, ...span(texts.chain, 'You should adopt RabbitMQ for Lanternfish.') },
      { recordId: bull.id },
    ]) assert.equal((await c1.post('/v1/assignments', { labelId: pgsql.id, target })).status, 201);
    // A typed link between sources (ADR-0015 §6, level 7).
    assert.equal((await c1.post('/v1/links', { fromSourceId: price.id, toSourceId: chain.id, kind: 'supports', note: 'context' })).status, 201);
    // A v1 backup made earlier is an export run too.
    assert.equal((await c1.post('/v1/backup', {})).status, 200);

    // Written straight to the database: an AI ledger row, a source whose original is a large file (several parts), and
    // a second source holding byte for byte the same original as that one (stored once in the backup).
    const owner = me.actor.id as string;
    await api1.db.orm.insert(aiUsage).values({
      id: newId(), workspaceId, actorId: owner, provider: 'openai', model: 'gpt-test', month: '2026-12', previewId: newId(),
      promptSha256: sha256('prompt'), state: 'settled', outcome: 'ok', reservedMicroUsd: 1200, actualMicroUsd: 900, inputTokens: 300, outputTokens: 40,
    });
    // AI organising suggestions (ADR-0021): an AI label on a passage (its provenance, evidence and passage hash), a
    // waiting new tag, a rejected filing, a confirmed new label that led to an assignment, and a passage already
    // organised. The organising request is a later slice; these rows are what it stores.
    const passage = (await api1.db.orm.select().from(sourcePassage).where(eq(sourcePassage.revisionId, chain.currentRevision.id))
      .orderBy(sourcePassage.ordinal))[1]!;
    const ai = {
      aiProvider: 'openai', aiModel: 'gpt-test', aiPreviewId: newId(), confidence: 0.75, evidenceRevisionId: passage.revisionId,
      evidenceStartChar: passage.startChar, evidenceEndChar: passage.startChar + 4,
    };
    const onPassage = {
      revisionId: passage.revisionId, startChar: passage.startChar, endChar: passage.endChar, passageSha256: passage.normalisedSha256,
    };
    const decided = { decidedAt: new Date('2026-12-01T10:00:00Z'), decidedByActorId: owner };
    const aiLabel = newId();
    await api1.db.orm.insert(labelAssignment).values({
      id: aiLabel, workspaceId, labelId: lanternfish.id, target: 'passage', sourceId: chain.id, ...onPassage,
      targetKey: `passage:${passage.revisionId}:${passage.startChar}:${passage.endChar}`, madeBy: 'ai', madeByActorId: assistant.id,
      requestedByActorId: owner, state: 'confirmed', ...decided, ...ai,
    });
    const suggested = { workspaceId, createdByActorId: owner, madeByActorId: assistant.id, sourceId: chain.id, ...ai };
    await api1.db.orm.insert(organiseSuggestion).values([
      {
        id: newId(), ...suggested, kind: 'new_label', target: 'source', labelKind: 'tag', labelName: 'Order routing',
        matchKey: `new:tag:order routing@source:${chain.id}`,
      },
      {
        id: newId(), ...suggested, kind: 'filing', target: 'source', projectId: harbour.id, matchKey: `project:${harbour.id}@source:${chain.id}`,
        state: 'rejected', ...decided,
      },
      {
        id: newId(), ...suggested, kind: 'new_label', target: 'passage', ...onPassage, labelKind: 'mention', labelName: 'Lanternfish',
        mentionType: 'app', matchKey: `new:mention:lanternfish@passage:${chain.id}:${passage.normalisedSha256}`, state: 'confirmed', ...decided,
        resultLabelId: lanternfish.id, resultAssignmentId: aiLabel,
      },
    ]);
    await api1.db.orm.insert(organisePassageDone).values({
      workspaceId, sourceId: chain.id, passageSha256: passage.normalisedSha256, createdByActorId: owner, aiPreviewId: ai.aiPreviewId,
    });
    const big = `${'Ledger line for the fictional Lanternfish depot, shelf 12, bin 4.\n'.repeat(Math.ceil((ORIGINAL_PART_BYTES * 2.5) / 66))}`;
    for (const title of ['large original', 'same bytes again']) {
      const sourceId = newId();
      const revisionId = newId();
      const key = revisionStorageKey(sourceId, revisionId);
      await api1.db.orm.insert(source).values({ id: sourceId, workspaceId, title, kind: 'upload', mediaType: 'text/plain', createdByActorId: owner });
      await api1.db.orm.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: big, contentSha256: sha256(big), byteLength: Buffer.byteLength(big), lineCount: 1,
        storageKey: key, createdByActorId: owner,
      });
      await api1.db.orm.insert(sourceArrival).values({
        id: newId(), workspaceId, sourceId, revisionId, outcome: 'created', actorId: owner, kind: 'upload', title, contentSha256: sha256(big),
        byteLength: Buffer.byteLength(big), aiAllowedRequested: true,
      });
      await api1.ports.storage.put(key, Buffer.from(big, 'utf8'));
    }
  });

  after(async () => {
    for (const api of apis) await api.close();
    for (const db of dbs) await db.drop();
  });

  test('POST /v1/backups starts a job that writes a v2 file; it is listed and downloads byte for byte', async () => {
    const started = await c1.post('/v1/backups', {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const queued = JobView.parse(started.body);
    assert.equal(queued.kind, 'backup.create');
    assert.equal((await c1.post('/v1/backups', {})).body.id, queued.id, 'asking again while it waits starts no second job');
    const job = await runJob(api1, c1, queued.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal(job.progress.message, 'Backup written');
    assert.equal(job.progress.done, job.progress.total);
    backupId = String(job.result?.backupId);

    const listed = (await c1.get('/v1/backups')).body.map((b: unknown) => BackupView.parse(b)) as BackupView[];
    const mine = listed.find(b => b.id === backupId)!;
    assert.ok(mine, 'the new backup is listed');
    assert.equal(listed[0]!.id, backupId, 'newest first');
    assert.equal(mine.formatVersion, 2);
    assert.equal(mine.available, true);
    assert.equal(mine.via, 'job');
    assert.match(mine.fileName, new RegExp(`^poii-backup-${workspaceId}-\\d{4}-\\d{2}-\\d{2}T[0-9-]+Z\\.ndjson\\.gz$`));
    const v1 = listed.find(b => b.formatVersion === 1)!;
    assert.ok(v1, 'the v1 backup is listed too');
    assert.match(v1.fileName, /\.json$/);

    const { bytes, response } = await download(api1, backupId);
    file = bytes;
    assert.equal(response.headers.get('content-type'), 'application/gzip');
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="${mine.fileName}"`);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(bytes.byteLength, mine.byteLength);
    assert.equal(sha256(bytes), mine.sha256);
    assert.equal(job.result?.sha256, mine.sha256);
    assert.ok(existsSync(join(api1.storageDir, 'backups', `${backupId}.poii-backup.ndjson.gz`)), 'kept in the storage port');

    // The format: header, rows by table, originals once per SHA-256 in parts, trailer.
    const all = lines(bytes);
    const header = all[0]!;
    assert.deepEqual(
      { format: header.format, formatVersion: header.formatVersion, workspace: header.workspace.id, backupId: header.backupId, poiiVersion: header.poiiVersion },
      { format: 'poii.backup', formatVersion: 2, workspace: workspaceId, backupId, poiiVersion: 'test' },
    );
    const trailer = all[all.length - 1]!.trailer;
    assert.ok(trailer, 'the last line is the trailer');
    assert.equal(trailer.sha256, mine.contentSha256);
    const text = gunzipSync(bytes).toString('utf8');
    assert.equal(sha256(text.slice(0, text.lastIndexOf('{"trailer"'))), trailer.sha256, 'the trailer hashes every byte before it');
    const firstParts = all.filter(l => typeof l.o === 'string' && l.b !== undefined && l.part === 0).map(l => l.o as string);
    assert.equal(new Set(firstParts).size, firstParts.length, 'each original is written once');
    const revisionsWithOriginal = all.filter(l => l.t === 'source_revision' && l.o);
    assert.ok(revisionsWithOriginal.length > firstParts.length, 'two revisions share one stored original');
    const bigParts = all.filter(l => l.o && l.b !== undefined && l.of > 1);
    assert.ok(bigParts.length >= 3, 'a large original comes in parts');
    assert.ok(all.every(l => !(l.r && 'originalBase64' in l.r)), 'no original rides inside a row');
    const order = [...new Set(all.filter(l => l.t).map(l => l.t as string))];
    assert.deepEqual(order, header.tables.filter((t: string) => trailer.counts[t] > 0), 'rows grouped by table in the header order');
    assert.equal(trailer.counts.ai_usage, 1);
    assert.equal(trailer.counts.source_tombstone, 1);
    assert.equal(trailer.counts.organise_suggestion, 3, 'organising suggestions are carried');
    assert.equal(trailer.counts.organise_passage_done, 1, 'and the passages already organised');
    const aiRow = all.find(l => l.t === 'label_assignment' && (l.r as { madeBy?: string }).madeBy === 'ai')?.r as Record<string, unknown> | undefined;
    assert.ok(aiRow?.aiProvider && aiRow.passageSha256 && aiRow.requestedByActorId && aiRow.evidenceRevisionId, 'with an AI label’s provenance');
    assert.deepEqual(job.result?.counts, Object.fromEntries(Object.entries(mine.counts)));

    // Reading it back as a v1 export is refused with a pointer to the download.
    const asExport = await c1.get(`/v1/exports/${backupId}`);
    assert.equal(asExport.status, 409);
    assert.equal(asExport.body.error, 'backup_is_a_file');
  });

  test('restore from a resumable upload into an empty install reproduces every row, every original byte for byte, approvals and histories', async () => {
    const { api: api2, c: c2 } = await install();
    const before = (await c2.get('/v1/me')).body;
    const upload = await uploadFile(api2, c2, file);
    const started = await c2.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const queued = JobView.parse(started.body);
    assert.equal(queued.kind, 'backup.restore');
    assert.equal((await c2.post('/v1/restore', { uploadId: upload.id })).body.id, queued.id, 'asking again starts no second job');
    const job = await runJob(api2, c2, queued.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal(job.createdByActorId === before.actor.id, false, 'the job moved to the restored owner with the restored workspace');
    const result = RestoreJobResult.parse(job.result);
    assert.equal(result.workspaceId, workspaceId);
    assert.equal(result.formatVersion, 2);

    const me = (await c2.get('/v1/me')).body;
    assert.equal(me.workspace.id, workspaceId, 'the empty workspace was replaced by the restored one');
    const original = (await c1.get('/v1/me')).body;
    assert.equal(me.actor.id, original.actor.id, 'the restored owner is the same actor');
    // What the owner opened last is carried with their other personal settings and reads the same; the source deleted
    // before the backup stays left out, never listed with its old title.
    const recent1 = RecentResponse.parse((await c1.get('/v1/me/recent')).body);
    const recent2 = RecentResponse.parse((await c2.get('/v1/me/recent')).body);
    assert.deepEqual(recent1.items.map(i => i.id), [opened.chain, records.bull]);
    assert.deepEqual(recent1.items[0]!.position, { startChar: 0, endChar: 8 });
    assert.equal(recent1.leftOut, 1);
    assert.deepEqual(recent2, recent1, 'the restored list is the same');
    assert.ok(!JSON.stringify(recent2).includes('to be deleted') && !JSON.stringify(recent2).includes(opened.gone));

    // Every row of every backed-up table, compared with the original install (minus what the backup itself added).
    const rows1 = await workspaceRows(api1, workspaceId);
    const rows2 = await workspaceRows(api2, workspaceId);
    const trailer = lines(file).at(-1)!.trailer as { counts: Record<string, number> };
    rows1.export_run = rows1.export_run!.filter(r => r.id !== backupId);
    rows1.audit_event = rows1.audit_event!.filter(r => !(r.action === 'workspace.backup' && r.targetId === backupId));
    rows2.audit_event = rows2.audit_event!.filter(r => r.action !== 'workspace.restored');
    for (const [table, rows] of Object.entries(rows1)) {
      assert.equal(rows.length, trailer.counts[table], `${table}: the trailer counts every row`);
      assert.deepEqual(rows2[table], rows, `${table}: identical after restore`);
    }
    assert.equal(result.tables?.record, rows1.record!.length);
    assert.deepEqual(result.restored, {
      sources: rows1.source!.length, revisions: rows1.source_revision!.length, records: rows1.record!.length, approvals: rows1.approval!.length,
      evidence: rows1.record_evidence!.length, versions: rows1.record_version!.length, actors: rows1.actor!.length,
      tombstones: rows1.source_tombstone!.length, auditEvents: rows1.audit_event!.length, sourceArrivals: rows1.source_arrival!.length,
    });

    // Every original, byte for byte, at its storage key.
    for (const revision of rows1.source_revision!) {
      if (!revision.storageKey) continue;
      const key = String(revision.storageKey).split('/');
      assert.deepEqual(readFileSync(join(api2.storageDir, ...key)), readFileSync(join(api1.storageDir, ...key)), `original ${revision.storageKey}`);
    }
    // Approvals, histories and supersession as the API shows them.
    for (const id of Object.values(records)) {
      const a = (await c1.get(`/v1/records/${id}`)).body;
      const b = (await c2.get(`/v1/records/${id}`)).body;
      assert.deepEqual(b, a, `record ${id} reads the same`);
    }
    assert.equal((await c2.get(`/v1/records/${records.nats}`)).body.supersedesRecordId, records.bull);
    const current = (await c2.get('/v1/decisions/current')).body.map((d: { record: { id: string } }) => d.record.id);
    assert.ok(current.includes(records.nats) && !current.includes(records.bull));
    assert.equal((await fetch(`${api2.base}/health/ready`)).status, 200);
    // Passages, normalised hashes and identifiers are not in the file; the restore job rebuilt them all.
    const derived = async (api: TestApi) => {
      const count = async (q: string) => Number((await api.db.orm.execute<{ n: number }>(sql.raw(q))).rows[0]!.n);
      return {
        passages: await count(`SELECT count(*)::int AS n FROM source_passage`),
        identifiers: await count(`SELECT count(*)::int AS n FROM source_identifier`),
        unindexed: await count(`SELECT count(*)::int AS n FROM source_revision WHERE normalised_sha256 IS NULL`),
      };
    };
    // The first install holds revisions this test wrote straight to the database; index them as its API would at start.
    await backfillPassages(api1.db.orm);
    const [derived1, derived2] = [await derived(api1), await derived(api2)];
    assert.ok(derived1.passages > 0 && derived1.identifiers >= 0 && derived1.unindexed === 0);
    assert.deepEqual(derived2, derived1, 'every passage and identifier is back, and no revision waits to be indexed');
    assert.ok(lines(file).every(l => !(l.t === 'source_revision' && 'normalisedSha256' in (l.r as object))), 'derived columns are not in the file');
    const found = (await c2.get('/v1/search?q=RabbitMQ')).body as { hits?: unknown[] } | unknown[];
    assert.ok((Array.isArray(found) ? found : found.hits ?? []).length > 0, 'the restored workspace is searchable');

    // The same backup again: nothing changes, even compressed differently (the same lines are the same backup).
    const again = await uploadFile(api2, c2, file);
    const second = await runJob(api2, c2, (await c2.post('/v1/restore', { uploadId: again.id })).body.id);
    assert.equal(second.status, 'succeeded', JSON.stringify(second));
    assert.equal(second.result?.alreadyRestored, true);
    assert.equal((second.result?.restored as Record<string, number>).records, 0);
    const recompressed = await uploadFile(api2, c2, gzipSync(gunzipSync(file), { level: 1 }), 'recompressed.ndjson.gz');
    assert.notEqual(recompressed.sha256, again.sha256);
    const third = await runJob(api2, c2, (await c2.post('/v1/restore', { uploadId: recompressed.id })).body.id);
    assert.equal(third.result?.alreadyRestored, true, JSON.stringify(third));
    // A different backup of the same workspace is refused: the workspace holds data now.
    assert.equal((await c1.post('/v1/sources', { title: 'later', kind: 'paste', content: `Written after the first backup ${newId()}` })).status, 201);
    const { backupId: later } = await makeBackup(api1, c1);
    const newer = await uploadFile(api2, c2, (await download(api1, later)).bytes, 'later.ndjson.gz');
    const refused = await runJob(api2, c2, (await c2.post('/v1/restore', { uploadId: newer.id })).body.id);
    assert.equal(refused.status, 'failed', JSON.stringify(refused));
    assert.equal(refused.error?.code, 'workspace_not_empty');
    assert.equal(refused.attempts, 1, 'a refusal is not retried');
    assert.deepEqual((await workspaceRows(api2, workspaceId)).record!.length, rows1.record!.length);
    assert.equal((await workspaceRows(api2, workspaceId)).source!.length, rows1.source!.length, 'nothing of the newer backup was written');

    // The restored install backs itself up again with the same rows.
    const { backupId: next } = await makeBackup(api2, c2);
    const nextTrailer = lines((await download(api2, next)).bytes).at(-1)!.trailer as { counts: Record<string, number> };
    assert.equal(nextTrailer.counts.record, trailer.counts.record);
  });

  test('a cut or edited backup is refused before anything is written', async () => {
    const { api: api3, c: c3 } = await install();
    const before = (await c3.get('/v1/me')).body;
    const text = gunzipSync(file).toString('utf8');
    const rows = text.split('\n').filter(Boolean);
    const trailerAt = rows.length - 1;
    const withTrailer = (body: string[]) => {
      const content = `${body.join('\n')}\n`;
      const t = JSON.parse(rows[trailerAt]!);
      t.trailer.sha256 = sha256(content);
      return gzipSync(`${content}${JSON.stringify(t)}\n`);
    };
    const titleLine = rows.findIndex(l => l.includes('"t":"record"') && l.includes('Lanternfish uses BullMQ'));
    const partLine = rows.findIndex(l => l.startsWith('{"o":'));
    const editedPart = JSON.parse(rows[partLine]!);
    editedPart.b = Buffer.from(`${Buffer.from(editedPart.b, 'base64').toString('utf8')}x`).toString('base64');
    const cases: Array<{ name: string; bytes: Buffer<ArrayBuffer>; code: string }> = [
      { name: 'compressed file cut in half', bytes: file.subarray(0, Math.floor(file.byteLength / 2)), code: 'truncated' },
      { name: 'lines cut before the trailer', bytes: gzipSync(`${rows.slice(0, trailerAt).join('\n')}\n`), code: 'truncated' },
      { name: 'a title edited', bytes: gzipSync(`${rows.map((l, i) => (i === titleLine ? l.replace('BullMQ', 'Kafka') : l)).join('\n')}\n`), code: 'hash_mismatch' },
      { name: 'a row removed, the checksum redone', bytes: withTrailer(rows.slice(0, trailerAt).filter((_, i) => i !== titleLine)), code: 'count_mismatch' },
      { name: 'original bytes edited, the checksum redone', bytes: withTrailer(rows.slice(0, trailerAt).map((l, i) => (i === partLine ? JSON.stringify(editedPart) : l))), code: 'original_mismatch' },
      { name: 'not a backup', bytes: gzipSync('{"hello":"world"}\n'), code: 'not_a_backup' },
    ];
    for (const { name, bytes, code } of cases) {
      const upload = await uploadFile(api3, c3, bytes, `${code}.ndjson.gz`);
      const job = await runJob(api3, c3, (await c3.post('/v1/restore', { uploadId: upload.id })).body.id);
      assert.equal(job.status, 'failed', `${name}: ${JSON.stringify(job)}`);
      assert.equal(job.error?.code, code, `${name}: ${job.error?.message}`);
      assert.equal(job.attempts, 1, `${name}: not retried`);
    }
    // Nothing was written: the same empty workspace, no sources, no stored originals.
    const me = (await c3.get('/v1/me')).body;
    assert.equal(me.workspace.id, before.workspace.id);
    assert.deepEqual((await c3.get('/v1/sources')).body.items ?? (await c3.get('/v1/sources')).body, []);
    assert.equal(existsSync(join(api3.storageDir, 'sources')), false, 'no original was written');
    assert.equal((await api3.db.pool.query(`SELECT count(*)::int AS n FROM workspace`)).rows[0].n, 1);
    // Unknown upload and an upload not yet complete are refused at once.
    assert.equal((await c3.post('/v1/restore', { uploadId: newId() })).status, 404);
    const pending = await c3.post('/v1/uploads', { fileName: 'x.gz', mediaType: 'application/gzip', byteLength: 10 });
    const notReady = await c3.post('/v1/restore', { uploadId: pending.body.id });
    assert.equal(notReady.status, 409);
    assert.equal(notReady.body.error, 'upload_not_complete');
  });

  test('a v1 document still restores: from a JSON body, and from an upload', async () => {
    const v1 = (await c1.post('/v1/backup', {})).body;
    assert.equal(v1.formatVersion, 1);
    const { c: c4 } = await install();
    const fromBody = await c4.post('/v1/restore', { backup: v1 });
    assert.equal(fromBody.status, 200, JSON.stringify(fromBody.body));
    assert.equal(fromBody.body.workspaceId, workspaceId);
    assert.equal(fromBody.body.restored.records, v1.records.length);

    const { api: api5, c: c5 } = await install();
    const upload = await uploadFile(api5, c5, Buffer.from(JSON.stringify(v1), 'utf8'), 'backup.json');
    const job = await runJob(api5, c5, (await c5.post('/v1/restore', { uploadId: upload.id })).body.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    const result = RestoreJobResult.parse(job.result);
    assert.equal(result.formatVersion, 1);
    assert.deepEqual(result.restored, fromBody.body.restored);
    for (const id of Object.values(records)) {
      assert.deepEqual((await c5.get(`/v1/records/${id}`)).body, (await c4.get(`/v1/records/${id}`)).body, `record ${id}`);
    }
    // The v1 restore writes originals back too.
    const firstRevision = v1.revisions.find((r: { storageKey: string | null }) => r.storageKey)!;
    assert.ok(existsSync(join(api5.storageDir, ...String(firstRevision.storageKey).split('/'))));
  });

  test('capabilities: a read-only token can neither start, list nor download backups, nor restore', async () => {
    const made = await c1.post('/v1/tokens', { name: 'reader', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const auth = { authorization: `Bearer ${made.body.secret}` };
    assert.equal((await c1.post('/v1/backups', {}, auth)).status, 403);
    assert.equal((await c1.get('/v1/backups', auth)).status, 403);
    assert.equal((await c1.get(`/v1/backups/${backupId}/download`, auth)).status, 403);
    assert.equal((await c1.post('/v1/restore', { uploadId: newId() }, auth)).status, 403);
    assert.equal((await c1.get(`/v1/backups/${newId()}/download`)).status, 404);
    // Backups made by the job carry their own export run with format version 2.
    const run = (await api1.db.orm.select().from(exportRun).where(eq(exportRun.id, backupId)))[0]!;
    assert.equal(run.formatVersion, 2);
    assert.equal(run.kind, 'backup');
    assert.ok(readdirSync(join(api1.storageDir, 'backups')).length >= 1);
  });
});
