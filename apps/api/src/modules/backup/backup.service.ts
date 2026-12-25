// poii.backup (ADR-0008, docs/backup-format.md): the complete workspace with identical ids and original bytes, and
// restore into an empty install. Restore replaces the empty bootstrap workspace with the backed-up one, keeping every id.
// v1 is one JSON document built in memory (POST /v1/backup, and restore from a JSON body under 100 MB); v2 is a
// compressed stream of lines written and read without holding the workspace in memory (stream-backup.ts), made and
// restored by background jobs (backup-jobs.ts). Both restore the same way, and v1 documents keep restoring.
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActorKind, AnchorResult, Authority, BACKUP_FORMAT, BACKUP_VERSION, BackupDocument, EvidenceRole, Id, IsoTime, LifecycleStatus,
  RecordKind, ReviewState, StatedRole, StatementMode, TimeStatus,
  type BackupView, type RestoreResponse,
} from '@poii/contracts';
import { and, asc, desc, eq, getTableColumns, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import { canonicalJson, chunk, iso, newId, sha256Hex } from '../../common/util.js';
import type { Settings } from '../../config.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Db } from '../../db/client.js';
import {
  actor, approval, auditEvent, exportRun, idempotencyKey, record, recordEvidence, recordVersion, source, sourceArrival,
  sourceRevision, sourceTombstone, workspace, workspaceMember,
} from '../../db/schema/index.js';
import type { IdentityPort } from '../../ports/identity.js';
import type { StoragePort } from '../../ports/storage.js';
import { moveRestoreJob } from '../jobs/jobs.service.js';
import type { BackupSource } from './backup-io.js';
import { refuseNewerDatabase } from './newer-database.js';
import { BackupFormatError, sniffBackup, STREAM_MEDIA_TYPE, STREAM_VERSION } from './stream-format.js';
import {
  assertEmpty, fileTime, StreamBackup, type StreamBackupOptions, type StreamBackupResult, type StreamRestoreOptions, type StreamRestoreResult,
} from './stream-backup.js';

/** The largest v1 (single JSON document) file restored from an upload: it is parsed whole, in memory. */
export const V1_UPLOAD_MAX_BYTES = 512 * 1024 * 1024;

/** What a restore from a file reports, whichever format the file had. */
export type FileRestoreResult = RestoreResponse & {
  formatVersion: 1 | 2;
  backupSha256: string;
  tables?: Record<string, number>;
  ownerActorId: string | null;
};
import { indexStoredRevision } from '../sources/passages.js';
import { revisionStorageKey } from '../sources/sources.service.js'; // ADR-0023 §8

// Derived columns stay out of a backup (poii.backup v1 is unchanged); a restore computes them again. So do the columns
// of a file that is not text (ADR-0025 §9): v1 has no place for them or for the file's map, so only v2 carries them
// (the v1 writer refuses a workspace that holds files: `backup()`, ADR-0025 §9, default, owner to confirm).
const {
  searchVector: _rsv, normalisedSha256: _rns,
  readState: _frs, readReason: _frr, textMadeWith: _ftw, readLeftOut: _flo, originalFileName: _ffn, readLimit: _frl,
  ...revisionColumns
} = getTableColumns(sourceRevision);
const { searchVector: _rv, ...recordColumns } = getTableColumns(record);

const json = z.record(z.string(), z.unknown());
const ts = IsoTime;
const tsN = IsoTime.nullable();

const ActorB = z.object({ id: Id, workspaceId: Id, kind: ActorKind, displayName: z.string(), authority: Authority.nullable(), details: json, createdAt: ts, revokedAt: tsN });
// ADR-0020: a v1 document made from a workspace with Ask POII chats holds their sources (kind `chat`) and revisions, but
// not the chat tables, which only v2 carries; such a source restores as it was, without its turns.
const SourceB = z.object({
  id: Id, workspaceId: Id, title: z.string(), kind: z.enum(['paste', 'upload', 'import', 'chat']), mediaType: z.string(), origin: json,
  originKey: z.string().nullable(), aiAllowed: z.boolean(), archivedAt: tsN, createdAt: ts, createdByActorId: Id,
});
const RevisionB = z.object({
  id: Id, sourceId: Id, revisionNo: z.number().int().positive(), contentText: z.string(), contentSha256: z.string(),
  byteLength: z.number().int().nonnegative(), lineCount: z.number().int().nonnegative(), storageKey: z.string().nullable(),
  note: z.string().nullable(), createdAt: ts, createdByActorId: Id, originalBase64: z.string(),
});
const TombstoneB = z.object({
  id: Id, workspaceId: Id, originKey: z.string().nullable(), lastContentSha256: z.string().nullable(), deletedAt: ts,
  deletedByActorId: Id, reason: z.string().nullable(),
});
const ArrivalB = z.object({
  id: Id, workspaceId: Id, sourceId: Id, revisionId: Id.nullable(), outcome: z.enum(['created', 'same_origin', 'same_content', 'revision_added']),
  arrivedAt: ts, actorId: Id, requestId: z.string().nullable(), kind: z.enum(['paste', 'upload', 'import', 'chat']), title: z.string(),
  fileName: z.string().nullable(), originKey: z.string().nullable(), origin: json, contentSha256: z.string(),
  byteLength: z.number().int().nonnegative(), aiAllowedRequested: z.boolean(), neverSendTightened: z.boolean(), backfilled: z.boolean(),
});
const RecordB = z.object({
  id: Id, workspaceId: Id, kind: RecordKind, title: z.string(), body: z.string(), reviewState: ReviewState, lifecycleStatus: LifecycleStatus,
  // Optional: a document made before the written name existed (migration 0030) has none.
  statedName: z.string().nullable().default(null),
  statedByActorId: Id.nullable(), statedRole: StatedRole, statementMode: StatementMode, recordedAt: ts, effectiveAt: tsN,
  effectiveAtStatus: TimeStatus, observedAt: tsN, observedAtStatus: TimeStatus, timeConflicts: z.array(json).nullable(),
  supersedesRecordId: Id.nullable(), rejectedAt: tsN, rejectionReason: z.string().nullable(), aiAllowed: z.boolean(),
  origin: json.nullable(), versionNo: z.number().int().positive(), createdByActorId: Id, updatedAt: ts,
});
const VersionB = z.object({
  id: Id, recordId: Id, versionNo: z.number().int().positive(),
  changeKind: z.enum(['create', 'edit', 'confirm', 'reject', 'supersede', 'status', 'evidence']), snapshot: json,
  changedByActorId: Id, changedAt: ts, note: z.string().nullable(),
});
const EvidenceB = z.object({
  id: Id, recordId: Id, sourceId: Id.nullable(), originalSourceId: Id, revisionId: Id.nullable(), locator: json, role: EvidenceRole,
  anchorResult: AnchorResult, createdAt: ts,
});
const ApprovalB = z.object({
  id: Id, recordId: Id, approvedByActorId: Id, authority: Authority, approvedAt: ts, antecedentRecordId: Id.nullable(), note: z.string().nullable(),
});
const AuditB = z.object({
  id: Id, workspaceId: Id, actorId: Id.nullable(), action: z.string(), targetType: z.string(), targetId: Id.nullable(),
  requestId: z.string().nullable(), details: json, at: ts,
});
const ExportRunB = z.object({
  id: Id, workspaceId: Id, kind: z.enum(['context_pack', 'backup']), formatVersion: z.number().int(), selection: json, manifest: json,
  contentSha256: z.string(), storageKey: z.string().nullable(), createdAt: ts, createdByActorId: Id,
});

/** Converts the named ISO-string fields back to Dates. */
function withDates<T extends Record<string, unknown>, K extends keyof T>(row: T, keys: K[]): Omit<T, K> & { [P in K]: Date | Extract<T[P], null> } {
  const out: Record<string, unknown> = { ...row };
  for (const key of keys) out[key as string] = row[key] === null ? null : new Date(row[key] as string);
  return out as Omit<T, K> & { [P in K]: Date | Extract<T[P], null> };
}

function serialize(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) out[key] = value instanceof Date ? value.toISOString() : value;
  return out;
}

type Counts = RestoreResponse['restored'];

/** How a backup was triggered and where its document goes (#16 backup runner). Defaults: HTTP, copy kept in storage. */
export interface BackupOptions {
  /** Recorded in the audit event, e.g. `http` or `backup-cli`. */
  via?: string;
  /**
   * Where the document's bytes go instead of the storage port's `backups/<exportRunId>.json` copy (the HTTP default).
   * Called before the export run and audit event are committed: if it throws, nothing is recorded. The scheduled
   * runner passes its target's put, so the storage volume does not grow and history never claims a backup that did
   * not land. `info.contentSha256` is the SHA-256 of canonicalJson(doc), the value stored in export_run.
   */
  sink?: (bytes: Buffer, info: { exportRunId: string; contentSha256: string }) => Promise<void>;
  /** Extra manifest fields describing where the document went (target and object key). */
  destination?: Record<string, unknown>;
}

@Injectable()
export class BackupService {
  private readonly stream: StreamBackup;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
    @Inject(SETTINGS) settings: Pick<Settings, 'version'>,
  ) {
    this.stream = new StreamBackup(db, storage, settings.version);
  }

  /** poii.backup v2: the workspace as a compressed stream, into the storage port (default) or the given sink. */
  async createStream(ctx: RequestContext, options: StreamBackupOptions = {}): Promise<StreamBackupResult> {
    // A backup carries everything, including never-send-to-AI material: the `backup` capability (the owner's role).
    requireCapability(ctx.actor, 'backup');
    return this.stream.create(ctx, options);
  }

  /** Restores a v2 stream into this empty workspace (checked whole first; one transaction). */
  async restoreStream(ctx: RequestContext, open: BackupSource, options: StreamRestoreOptions = {}): Promise<StreamRestoreResult> {
    requireCapability(ctx.actor, 'restore');
    try {
      return await this.stream.restore(ctx, open, options);
    } finally {
      this.identity.invalidate();
    }
  }

  /** Restores a backup file of either format: v2 as a stream, v1 (one JSON document) parsed whole. */
  async restoreFile(ctx: RequestContext, open: BackupSource, options: StreamRestoreOptions = {}): Promise<FileRestoreResult> {
    requireCapability(ctx.actor, 'restore');
    const { kind, stream, close } = await sniffBackup(await open());
    if (kind !== 'v1-json') {
      await close();
      const r = await this.restoreStream(ctx, open, options);
      return {
        restored: r.restored as RestoreResponse['restored'], workspaceId: r.workspaceId, ...(r.alreadyRestored ? { alreadyRestored: true } : {}),
        formatVersion: 2, backupSha256: r.backupSha256, tables: r.tables, ownerActorId: r.ownerActorId,
      };
    }
    const pieces: Buffer[] = [];
    let size = 0;
    for await (const piece of stream) {
      size += piece.byteLength;
      if (size > V1_UPLOAD_MAX_BYTES) {
        throw new BackupFormatError('too_large', `A v1 backup larger than ${V1_UPLOAD_MAX_BYTES / 1024 / 1024} MB cannot be restored; make a new backup in the current format`);
      }
      pieces.push(Buffer.from(piece));
    }
    let doc: unknown;
    try {
      doc = JSON.parse(Buffer.concat(pieces, size).toString('utf8'));
    } catch {
      throw new BackupFormatError('not_a_backup', 'This file is not a POII backup (neither the current format nor valid JSON)');
    }
    const parsed = BackupDocument.safeParse(doc);
    if (!parsed.success) throw new BackupFormatError('not_a_backup', 'This file is not a POII backup this version can read');
    const r = await this.restore(ctx, doc as Record<string, unknown>, { jobId: options.jobId });
    const owner = parsed.data.actors.find(a => a.kind === 'person' && a.authority === 'owner' && !a.revokedAt);
    return { ...r, formatVersion: 1, backupSha256: sha256Hex(canonicalJson(parsed.data)), ownerActorId: (owner?.id as string | undefined) ?? null };
  }

  /** Backups of this workspace, newest first, with whether the file is still in storage to download. */
  async list(ctx: RequestContext): Promise<BackupView[]> {
    requireCapability(ctx.actor, 'backup');
    const rows = await this.db.orm.select().from(exportRun).where(and(eq(exportRun.workspaceId, ctx.workspace.id), eq(exportRun.kind, 'backup')))
      .orderBy(desc(exportRun.createdAt), desc(exportRun.id)).limit(100);
    const out: BackupView[] = [];
    for (const row of rows) {
      const manifest = row.manifest as Record<string, unknown>;
      const destination = manifest.destination as Record<string, unknown> | undefined;
      out.push({
        id: row.id, formatVersion: row.formatVersion, createdAt: iso(row.createdAt), createdByActorId: row.createdByActorId,
        fileName: downloadName(row), byteLength: typeof manifest.byteLength === 'number' ? manifest.byteLength : null,
        sha256: typeof manifest.sha256 === 'string' ? manifest.sha256 : null, contentSha256: row.contentSha256,
        counts: (manifest.counts ?? {}) as Record<string, number>,
        available: row.storageKey ? await this.storage.exists(row.storageKey) : false,
        fileRemovedAt: typeof manifest.fileRemovedAt === 'string' ? manifest.fileRemovedAt : null,
        via: typeof manifest.via === 'string' ? manifest.via : null,
        destination: destination && typeof destination.target === 'string'
          ? { target: destination.target, objectKey: typeof destination.objectKey === 'string' ? destination.objectKey : null }
          : null,
      });
    }
    return out;
  }

  /**
   * Removes a backup's file from this install's storage, for backups made from the Backup page that would otherwise pile
   * up. The record that the backup was made stays (with when and by whom the file was removed), and so does the audit
   * log. Only files POII keeps under `backups/` are removed; a scheduled backup written elsewhere is not touched. A person
   * with authority decides: the file may be the only copy.
   */
  async removeFile(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    const row = (await this.db.orm.select().from(exportRun)
      .where(and(eq(exportRun.id, id), eq(exportRun.workspaceId, ctx.workspace.id), eq(exportRun.kind, 'backup'))))[0];
    if (!row) throw notFound('Backup');
    const manifest = row.manifest as Record<string, unknown>;
    if (!row.storageKey) {
      if (typeof manifest.fileRemovedAt === 'string') throw conflict('backup_file_removed', 'This backup file was removed already');
      throw notFound('Backup file');
    }
    if (!row.storageKey.startsWith('backups/')) throw conflict('backup_file_not_kept_here', 'This backup file is not kept by POII here');
    // The file goes first: should the record not be updated after it, the list shows the file as not available.
    await this.storage.delete(row.storageKey);
    const removedAt = new Date().toISOString();
    await this.db.orm.transaction(async tx => {
      await tx.update(exportRun).set({
        storageKey: null, manifest: { ...manifest, fileRemovedAt: removedAt, fileRemovedByActorId: ctx.actor.id },
      }).where(eq(exportRun.id, row.id));
      await audit(tx, ctx, 'backup.file_removed', 'export_run', row.id, {
        fileName: downloadName(row), byteLength: typeof manifest.byteLength === 'number' ? manifest.byteLength : null,
      });
    });
  }

  /** A backup file kept in storage, as a stream to send. */
  async download(ctx: RequestContext, id: string): Promise<{ stream: Readable; fileName: string; contentType: string; byteLength: number | null }> {
    requireCapability(ctx.actor, 'backup');
    const row = (await this.db.orm.select().from(exportRun)
      .where(and(eq(exportRun.id, id), eq(exportRun.workspaceId, ctx.workspace.id), eq(exportRun.kind, 'backup'))))[0];
    if (!row) throw notFound('Backup');
    const bytes = row.storageKey ? await this.storage.openRead(row.storageKey) : null;
    if (!bytes) throw notFound('Backup file');
    const manifest = row.manifest as Record<string, unknown>;
    return {
      stream: Readable.from(bytes), fileName: downloadName(row),
      contentType: row.formatVersion >= STREAM_VERSION ? STREAM_MEDIA_TYPE : 'application/json; charset=utf-8',
      byteLength: typeof manifest.byteLength === 'number' ? manifest.byteLength : null,
    };
  }

  async backup(ctx: RequestContext, options: BackupOptions = {}): Promise<BackupDocument> {
    const { via = 'http', sink, destination } = options;
    // A backup carries everything, including never-send-to-AI material: the `backup` capability (the owner's role).
    requireCapability(ctx.actor, 'backup');
    const ws = ctx.workspace.id;
    const data = await this.db.orm.transaction(async tx => {
      await refuseNewerDatabase(tx);
      // ADR-0025 §9 (default, owner to confirm): v1 has no place for a file's own columns or its map, so a workspace that
      // holds a file that is not text is refused here, inside the transaction that would read it, and pointed at v2.
      const file = (await tx.select({ id: sourceRevision.id }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
        .where(and(eq(source.workspaceId, ws), isNotNull(sourceRevision.readState))).limit(1))[0];
      if (file) {
        throw new AppError(409, 'backup_v1_holds_files', 'This workspace holds files that are not text (PDFs, office files), which a v1 backup cannot carry; make a backup with POST /v1/backups instead');
      }
      const wsRow = (await tx.select().from(workspace).where(eq(workspace.id, ws)))[0]!;
      const actors = await tx.select().from(actor).where(eq(actor.workspaceId, ws)).orderBy(asc(actor.createdAt), asc(actor.id));
      const sources = await tx.select().from(source).where(eq(source.workspaceId, ws)).orderBy(asc(source.createdAt), asc(source.id));
      const sourceIds = sources.map(s => s.id);
      const revisions = sourceIds.length
        ? await tx.select(revisionColumns).from(sourceRevision).where(inArray(sourceRevision.sourceId, sourceIds))
          .orderBy(asc(sourceRevision.sourceId), asc(sourceRevision.revisionNo))
        : [];
      const tombstones = await tx.select().from(sourceTombstone).where(eq(sourceTombstone.workspaceId, ws)).orderBy(asc(sourceTombstone.deletedAt), asc(sourceTombstone.id));
      const records = await tx.select(recordColumns).from(record).where(eq(record.workspaceId, ws)).orderBy(asc(record.recordedAt), asc(record.id));
      const recordIds = records.map(r => r.id);
      const byRecords = recordIds.length > 0;
      const versions = byRecords
        ? await tx.select().from(recordVersion).where(inArray(recordVersion.recordId, recordIds)).orderBy(asc(recordVersion.recordId), asc(recordVersion.versionNo))
        : [];
      const evidence = byRecords
        ? await tx.select().from(recordEvidence).where(inArray(recordEvidence.recordId, recordIds)).orderBy(asc(recordEvidence.createdAt), asc(recordEvidence.id))
        : [];
      const approvals = byRecords
        ? await tx.select().from(approval).where(inArray(approval.recordId, recordIds)).orderBy(asc(approval.approvedAt), asc(approval.id))
        : [];
      const auditEvents = await tx.select().from(auditEvent).where(eq(auditEvent.workspaceId, ws)).orderBy(asc(auditEvent.at), asc(auditEvent.id));
      const exportRuns = await tx.select().from(exportRun).where(eq(exportRun.workspaceId, ws)).orderBy(asc(exportRun.createdAt), asc(exportRun.id));
      const arrivals = await tx.select().from(sourceArrival).where(eq(sourceArrival.workspaceId, ws))
        .orderBy(asc(sourceArrival.arrivedAt), asc(sourceArrival.id));
      return { wsRow, actors, sources, revisions, tombstones, records, versions, evidence, approvals, auditEvents, exportRuns, arrivals };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });

    const revisions = [];
    for (const row of data.revisions) {
      // ADR-0023 §8: a v1 document has no place for a held original (a conversation's raw export) or for how the text
      // was made. Such a revision is written as v1 always wrote one: its text is its original, under the key a revision
      // of text has. Restored from it, its raw export is not held. Only v2 backups carry held originals.
      const { originalSha256, originalByteLength: _l, originalMediaType: _m, textMadeBy: _b, textMadeByVersion: _v, originalFrom: _f, ...r } = row;
      if (originalSha256 !== null) r.storageKey = revisionStorageKey(r.sourceId, r.id);
      const stored = r.storageKey && originalSha256 === null ? await this.storage.get(r.storageKey) : null;
      const bytes = stored ?? Buffer.from(r.contentText, 'utf8');
      revisions.push({ ...serialize(r), originalBase64: Buffer.from(bytes).toString('base64') });
    }
    const exportRunId = newId();
    const doc: BackupDocument = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_VERSION,
      generatedAt: new Date().toISOString(),
      exportRunId,
      workspace: { id: data.wsRow.id, name: data.wsRow.name, createdAt: data.wsRow.createdAt.toISOString() },
      actors: data.actors.map(serialize),
      sources: data.sources.map(serialize),
      revisions,
      tombstones: data.tombstones.map(serialize),
      records: data.records.map(serialize),
      versions: data.versions.map(serialize),
      evidence: data.evidence.map(serialize),
      approvals: data.approvals.map(serialize),
      auditEvents: data.auditEvents.map(serialize),
      exportRuns: data.exportRuns.map(serialize),
      sourceArrivals: data.arrivals.map(serialize),
    };
    const counts = countsOf(doc);
    const contentSha256 = sha256Hex(canonicalJson(doc));
    const bytes = Buffer.from(JSON.stringify(doc), 'utf8');
    const storageKey = sink ? null : `backups/${exportRunId}.json`;
    if (sink) await sink(bytes, { exportRunId, contentSha256 });
    else await this.storage.put(storageKey!, bytes);
    try {
      await this.db.orm.transaction(async tx => {
        await tx.insert(exportRun).values({
          id: exportRunId, workspaceId: ws, kind: 'backup', formatVersion: BACKUP_VERSION, selection: {},
          manifest: { format: BACKUP_FORMAT, formatVersion: BACKUP_VERSION, workspaceId: ws, counts, ...(destination ? { destination } : {}) },
          contentSha256, storageKey, createdByActorId: ctx.actor.id,
        });
        await audit(tx, ctx, 'workspace.backup', 'export_run', exportRunId, { counts, contentSha256, via, ...(destination ? { destination } : {}) });
      });
    } catch (error) {
      if (storageKey) await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return doc;
  }

  /** Restores a v1 document into this empty workspace; `jobId` names the restore job when it runs as one. */
  async restore(ctx: RequestContext, raw: Record<string, unknown>, options: { jobId?: string } = {}): Promise<RestoreResponse> {
    requireCapability(ctx.actor, 'restore');
    const doc = BackupDocument.parse(raw);
    const backupSha256 = sha256Hex(canonicalJson(doc));
    const target = doc.workspace.id;
    const rows = {
      actors: doc.actors.map(r => ActorB.parse(r)),
      sources: doc.sources.map(r => SourceB.parse(r)),
      revisions: doc.revisions.map(r => RevisionB.parse(r)),
      tombstones: doc.tombstones.map(r => TombstoneB.parse(r)),
      records: doc.records.map(r => RecordB.parse(r)),
      versions: doc.versions.map(r => VersionB.parse(r)),
      evidence: doc.evidence.map(r => EvidenceB.parse(r)),
      approvals: doc.approvals.map(r => ApprovalB.parse(r)),
      auditEvents: doc.auditEvents.map(r => AuditB.parse(r)),
      exportRuns: doc.exportRuns.map(r => ExportRunB.parse(r)),
      arrivals: (doc.sourceArrivals ?? []).map(r => ArrivalB.parse(r)),
    };
    for (const list of [rows.actors, rows.sources, rows.tombstones, rows.records, rows.auditEvents, rows.exportRuns, rows.arrivals]) {
      if (list.some(r => r.workspaceId !== target)) throw badRequest('invalid_backup', 'Every row must belong to the backed-up workspace');
    }
    const zero: Counts = { sources: 0, revisions: 0, records: 0, approvals: 0, evidence: 0, versions: 0, actors: 0, tombstones: 0, auditEvents: 0 };

    const result = await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('poii.restore'))`);
      const previous = ctx.workspace.id;
      if (previous === target) {
        const done = (await tx.select({ id: auditEvent.id }).from(auditEvent).where(and(
          eq(auditEvent.workspaceId, target), eq(auditEvent.action, 'workspace.restored'),
          sql`${auditEvent.details} ->> 'backupSha256' = ${backupSha256}`,
        )).limit(1))[0];
        if (done) return { restored: zero, workspaceId: target, alreadyRestored: true };
        throw conflict('workspace_not_empty', 'This workspace already holds data; restore only goes into an empty workspace');
      }
      await assertEmpty(tx, ctx);
      if ((await tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, target)))[0]) {
        throw conflict('workspace_exists', 'The backed-up workspace already exists in this install');
      }

      await tx.insert(workspace).values({ id: target, name: doc.workspace.name, createdAt: new Date(doc.workspace.createdAt) });
      for (const part of chunk(rows.actors, 500)) await tx.insert(actor).values(part.map(r => withDates(r, ['createdAt', 'revokedAt'])));
      for (const part of chunk(rows.sources, 500)) await tx.insert(source).values(part.map(r => withDates(r, ['archivedAt', 'createdAt'])));
      for (const part of chunk(rows.revisions, 50)) {
        await tx.insert(sourceRevision).values(part.map(({ originalBase64: _o, ...r }) => withDates(r, ['createdAt'])));
      }
      // ADR-0015 §8: passages and normalised hashes are not in a backup; the restored workspace is searchable at once.
      const sourceById = new Map(rows.sources.map(s => [s.id, s]));
      for (const r of rows.revisions) {
        const parent = sourceById.get(r.sourceId);
        if (!parent) throw badRequest('invalid_backup', `Revision ${r.id} belongs to no source in the backup`);
        await indexStoredRevision(tx, {
          id: r.id, sourceId: r.sourceId, workspaceId: parent.workspaceId, contentText: r.contentText, origin: parent.origin,
          title: parent.title, createdByActorId: r.createdByActorId,
        });
      }
      for (const part of chunk(rows.tombstones, 500)) await tx.insert(sourceTombstone).values(part.map(r => withDates(r, ['deletedAt'])));
      // Self-references are linked after every record exists.
      for (const part of chunk(rows.records, 200)) {
        await tx.insert(record).values(part.map(r => ({
          ...withDates(r, ['recordedAt', 'effectiveAt', 'observedAt', 'rejectedAt', 'updatedAt']), supersedesRecordId: null,
        })));
      }
      for (const r of rows.records) {
        if (r.supersedesRecordId) await tx.update(record).set({ supersedesRecordId: r.supersedesRecordId }).where(eq(record.id, r.id));
      }
      for (const part of chunk(rows.versions, 200)) await tx.insert(recordVersion).values(part.map(r => withDates(r, ['changedAt'])));
      for (const part of chunk(rows.evidence, 500)) await tx.insert(recordEvidence).values(part.map(r => withDates(r, ['createdAt'])));
      for (const part of chunk(rows.approvals, 500)) await tx.insert(approval).values(part.map(r => withDates(r, ['approvedAt'])));
      for (const part of chunk(rows.auditEvents, 500)) await tx.insert(auditEvent).values(part.map(r => withDates(r, ['at'])));
      for (const part of chunk(rows.exportRuns, 500)) await tx.insert(exportRun).values(part.map(r => withDates(r, ['createdAt'])));
      for (const part of chunk(rows.arrivals, 500)) await tx.insert(sourceArrival).values(part.map(r => withDates(r, ['arrivedAt'])));

      const owner = rows.actors.find(a => a.kind === 'person' && a.authority === 'owner' && !a.revokedAt);
      // The restore job (a v1 file restored from an upload) moves with the workspace, committed together with it; before
      // the bootstrap workspace's rows are locked for deleting, as in StreamBackup.restore.
      if (options.jobId) await moveRestoreJob(tx, options.jobId, previous, target, owner?.id ?? null);

      // The empty bootstrap workspace is replaced by the restored one.
      await tx.delete(idempotencyKey).where(eq(idempotencyKey.workspaceId, previous));
      await tx.delete(auditEvent).where(eq(auditEvent.workspaceId, previous));
      await tx.delete(exportRun).where(eq(exportRun.workspaceId, previous));
      await tx.delete(actor).where(eq(actor.workspaceId, previous));
      await tx.delete(workspace).where(eq(workspace.id, previous));

      // ADR-0016: a backup carries no memberships; the restored owner is the restored workspace's owner.
      if (owner) await tx.insert(workspaceMember).values({ id: newId(), workspaceId: target, actorId: owner.id, role: 'owner', createdByActorId: owner.id });
      const counts = countsOf(doc);
      await tx.insert(auditEvent).values({
        id: newId(), workspaceId: target, actorId: owner?.id ?? null, action: 'workspace.restored', targetType: 'workspace', targetId: target,
        requestId: ctx.requestId, details: { backupSha256, previousWorkspaceId: previous, performedByActorId: ctx.actor.id, counts },
      });

      for (const r of rows.revisions) {
        if (r.storageKey) await this.storage.put(r.storageKey, Buffer.from(r.originalBase64, 'base64'));
      }
      return { restored: counts, workspaceId: target };
    });
    this.identity.invalidate();
    return result;
  }
}

export function countsOf(doc: BackupDocument): Counts {
  return {
    sources: doc.sources.length, revisions: doc.revisions.length, records: doc.records.length, approvals: doc.approvals.length,
    evidence: doc.evidence.length, versions: doc.versions.length, actors: doc.actors.length, tombstones: doc.tombstones.length,
    auditEvents: doc.auditEvents.length,
    ...(doc.sourceArrivals ? { sourceArrivals: doc.sourceArrivals.length } : {}),
  };
}

/** The file name a backup downloads under: `poii-backup-<workspace>-<time>.ndjson.gz` (v2) or `.json` (v1). */
function downloadName(row: { workspaceId: string; createdAt: Date; formatVersion: number; manifest: unknown }): string {
  const named = (row.manifest as Record<string, unknown>).fileName;
  if (typeof named === 'string' && /^[A-Za-z0-9._-]+$/.test(named)) return named;
  return `poii-backup-${row.workspaceId}-${fileTime(row.createdAt)}${row.formatVersion >= STREAM_VERSION ? '.ndjson.gz' : '.json'}`;
}
