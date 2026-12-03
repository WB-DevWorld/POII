// The backup runner (#16): writes a poii.backup v2 file through BackupService (the same code as the
// `backup.create` job, streamed straight to the configured target), then a latest.json pointer; keeps the newest N
// backups and records every run in ops_backup_run. With age public keys (ADR-0015 §8, POII_BACKUP_AGE_RECIPIENTS) the
// file is encrypted as a stage after compression and named `….ndjson.gz.age`; the server never holds the key that opens it.
import type { RestoreResponse } from '@poii/contracts';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { withMembership } from '../common/membership.js';
import { newId } from '../common/util.js';
import type { RequestContext } from '../common/request-context.js';
import type { Db } from '../db/client.js';
import { actor, opsBackupRun, workspace, workspaceMember } from '../db/schema/index.js';
import type { BackupService } from '../modules/backup/backup.service.js';
import { AGE_FORMAT, AGE_MEDIA_TYPE, AGE_SUFFIX, ageEncryptStage, type AgeEncryption } from '../modules/backup/age-stage.js';
import { fileTime, streamFileName } from '../modules/backup/stream-backup.js';
import { BACKUP_FORMAT, STREAM_MEDIA_TYPE, STREAM_VERSION } from '../modules/backup/stream-format.js';
import type { BackupObject, BackupTarget } from './backup-target.js';

export const LATEST_POINTER = 'latest.json';
export const POINTER_FORMAT = 'poii.backup-pointer';
export { fileTime };

/**
 * v2 files (`.ndjson.gz`, or `.ndjson.gz.age` when encrypted) and the v1 documents (`.json`) written before them:
 * retention prunes all three.
 */
const BACKUP_NAME = /^poii-backup-([0-9a-f-]{36})-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.(?:json|ndjson\.gz|ndjson\.gz\.age)$/;

/**
 * `poii-backup-<workspace>-<time>.ndjson.gz`: the same name a download from the Backup page has; with `.age` after it
 * when the file is encrypted.
 */
export function backupObjectName(workspaceId: string, date: Date, encrypted = false): string {
  return `${streamFileName(workspaceId, date)}${encrypted ? AGE_SUFFIX : ''}`;
}

/** The time encoded in a backup object name, or null when the name is not a backup file. */
export function parseBackupName(name: string): { workspaceId: string; time: string } | null {
  const match = BACKUP_NAME.exec(name);
  return match ? { workspaceId: match[1]!, time: match[2]! } : null;
}

/**
 * Backup documents beyond the newest `keep`, oldest first. Never touches latest.json, unrelated objects or `protect`
 * (the document this run just wrote, even if a clock skew made older-looking names sort after it).
 */
export function selectForDeletion(objects: BackupObject[], keep: number, protect?: string): string[] {
  const backups = objects
    .map(o => ({ key: o.key, parsed: parseBackupName(o.key) }))
    .filter((o): o is { key: string; parsed: { workspaceId: string; time: string } } => o.parsed !== null)
    .sort((a, b) => (a.parsed.time < b.parsed.time ? 1 : a.parsed.time > b.parsed.time ? -1 : a.key < b.key ? 1 : -1));
  return backups.slice(keep).map(o => o.key).filter(key => key !== protect).reverse();
}

/**
 * latest.json. Pointer version 2 names a poii.backup v2 file (version 1 named a v1 JSON document). `encryption` came
 * with age encryption (ADR-0015 §8) and is null for a plain file. A reader that does not know it meets an object key
 * ending in `.age` and a file that does not start with gzip's bytes, and fails loudly rather than reading it wrongly.
 */
export interface BackupPointer {
  format: typeof POINTER_FORMAT;
  formatVersion: 2;
  objectKey: string;
  workspaceId: string;
  generatedAt: string;
  /** Bytes of the file as stored (encrypted, when it is). */
  byteLength: number;
  /** SHA-256 of the file's bytes as stored (what to check a download against). */
  sha256: string;
  /**
   * How the file is encrypted: with age (https://age-encryption.org/v1) to these public keys, as a stage after gzip
   * around the unchanged format. Only a matching private key opens it, and the server never holds one. Null: plain.
   */
  encryption: AgeEncryption | null;
  /** The trailer's SHA-256 of the uncompressed lines: export_run.content_sha256 and the workspace.backup audit event. */
  contentSha256: string;
  backupFormat: typeof BACKUP_FORMAT;
  backupFormatVersion: typeof STREAM_VERSION;
  /** Row counts in RestoreResponse terms: what a restore reports and is checked against. */
  counts: RestoreResponse['restored'];
  /** Rows per table, as in the file's trailer. */
  tables: Record<string, number>;
  /** Distinct originals in the file and their bytes. */
  originals: { count: number; byteLength: number };
}

export interface BackupRunResult {
  runId: string;
  status: 'succeeded' | 'failed';
  objectKey: string | null;
  byteLength: number | null;
  sha256: string | null;
  pointer: BackupPointer | null;
  deleted: string[];
  /** Set when the run failed, or when the backup landed but retention could not prune. */
  error: string | null;
}

export interface RunBackupDeps {
  db: Db;
  backupService: BackupService;
  target: BackupTarget;
  keep: number;
  /** ADR-0015 §8: encrypt with age to these public keys, between compression and the target. Absent or null: plain. */
  encryption?: { recipients: readonly string[] } | null;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 2000);

/**
 * The workspace a scheduled backup covers and the person it acts as: the install's only workspace (release one has
 * exactly one; anything else fails the run rather than silently picking one) and its owner, the person of its active
 * owner membership (ADR-0016). Read from the database, not the identity port, so it works without a request or session.
 */
export async function backupContext(db: Db, runId: string): Promise<RequestContext> {
  const all = await db.orm.select().from(workspace).orderBy(asc(workspace.createdAt), asc(workspace.id)).limit(2);
  if (all.length === 0) throw new Error('Nothing to back up: this install has no workspace yet');
  if (all.length > 1) throw new Error('This install holds more than one workspace; the backup runner backs up exactly one and refuses to guess');
  const ws = all[0]!;
  const owner = (await db.orm.select({ actor }).from(workspaceMember)
    .innerJoin(actor, eq(actor.id, workspaceMember.actorId))
    .where(and(
      eq(workspaceMember.workspaceId, ws.id), eq(workspaceMember.role, 'owner'), isNull(workspaceMember.removedAt),
      eq(actor.kind, 'person'), isNull(actor.revokedAt),
    )).limit(1))[0]?.actor;
  if (!owner) throw new Error(`Workspace ${ws.id} has no active owner to perform the backup`);
  return { actor: await withMembership(db.orm, owner, ws.id), workspace: { id: ws.id, name: ws.name }, requestId: `backup-run-${runId}` };
}

export async function runBackup(deps: RunBackupDeps): Promise<BackupRunResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => undefined);
  const runId = newId();
  const startedAt = now();
  const encryption: AgeEncryption | null = deps.encryption?.recipients.length
    ? { scheme: 'age', format: AGE_FORMAT, recipients: [...deps.encryption.recipients] }
    : null;
  await deps.db.orm.insert(opsBackupRun).values({ id: runId, startedAt, target: deps.target.name, status: 'running' });
  log({
    event: 'backup.started', runId, target: deps.target.name, location: deps.target.location,
    encryption: encryption ? { scheme: 'age', recipients: encryption.recipients.length } : null,
  });

  let objectKey: string | null = null;
  let workspaceId: string | null = null;
  let exportRunId: string | null = null;
  try {
    const ctx = await backupContext(deps.db, runId);
    workspaceId = ctx.workspace.id;
    const key = backupObjectName(ctx.workspace.id, startedAt, encryption !== null);
    // Made before anything is written, so a key that cannot be used fails the run before a byte leaves.
    const stages = encryption ? [ageEncryptStage(encryption.recipients)] : [];
    // The file streams to the target inside createStream(), before its export run and audit event are committed: if
    // the upload fails nothing claims a backup happened; if the commit fails the uploaded object is removed again.
    let landed = false;
    let backup;
    try {
      backup = await deps.backupService.createStream(ctx, {
        via: 'backup-cli', stages,
        destination: { target: deps.target.name, objectKey: key, backupRunId: runId, ...(encryption ? { encryption } : {}) },
        sink: async stream => {
          await deps.target.putStream(key, stream, encryption ? AGE_MEDIA_TYPE : STREAM_MEDIA_TYPE);
          landed = true;
        },
      });
    } catch (error) {
      if (landed) await deps.target.delete(key).catch(() => undefined);
      throw error;
    }
    exportRunId = backup.backupId;
    objectKey = key;
    const pointer: BackupPointer = {
      format: POINTER_FORMAT, formatVersion: 2, objectKey: key, workspaceId: ctx.workspace.id, generatedAt: backup.generatedAt,
      byteLength: backup.byteLength, sha256: backup.sha256, encryption, contentSha256: backup.contentSha256, backupFormat: BACKUP_FORMAT,
      backupFormatVersion: STREAM_VERSION, counts: backup.counts as RestoreResponse['restored'], tables: backup.tables, originals: backup.originals,
    };
    await deps.target.put(LATEST_POINTER, Buffer.from(`${JSON.stringify(pointer, null, 2)}\n`, 'utf8'), 'application/json');
    log({
      event: 'backup.written', runId, objectKey: key, byteLength: backup.byteLength, sha256: backup.sha256, encrypted: encryption !== null,
      counts: pointer.counts,
    });

    let deleted: string[] = [];
    let retentionError: string | null = null;
    try {
      deleted = selectForDeletion(await deps.target.list(), deps.keep, key);
      for (const name of deleted) await deps.target.delete(name);
      if (deleted.length) log({ event: 'backup.pruned', runId, keep: deps.keep, deleted });
    } catch (error) {
      retentionError = `retention failed: ${message(error)}`;
      log({ event: 'backup.retention_failed', runId, error: retentionError });
    }
    await deps.db.orm.update(opsBackupRun).set({
      finishedAt: now(), objectKey: key, byteLength: backup.byteLength, sha256: backup.sha256, status: 'succeeded', error: retentionError, workspaceId, exportRunId,
    }).where(eq(opsBackupRun.id, runId));
    log({ event: 'backup.finished', runId, status: 'succeeded' });
    return { runId, status: 'succeeded', objectKey: key, byteLength: backup.byteLength, sha256: backup.sha256, pointer, deleted, error: retentionError };
  } catch (error) {
    const text = message(error);
    await deps.db.orm.update(opsBackupRun).set({ finishedAt: now(), status: 'failed', error: text, objectKey, workspaceId, exportRunId })
      .where(eq(opsBackupRun.id, runId))
      .catch(updateError => log({ event: 'backup.record_failed', runId, error: message(updateError) }));
    log({ event: 'backup.finished', runId, status: 'failed', error: text });
    return { runId, status: 'failed', objectKey, byteLength: null, sha256: null, pointer: null, deleted: [], error: text };
  }
}
