// poii.backup v2 against the database and the storage port: writing a workspace as a stream, and restoring one into an
// empty install. Rows are read in pages by id inside one read-only snapshot and written one line each; originals are
// read from storage in parts. A restore checks the whole file first (every line, every original's hash, the counts and
// the SHA-256 in the trailer) and only then restores it in one transaction, checking it again as it goes. Memory stays
// flat: at most one page of rows, one original part and one insert batch at a time.
import { createHash } from 'node:crypto';
import { and, asc, count, eq, gt, inArray, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { audit } from '../../common/audit.js';
import { conflict } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, auditEvent, exportRun, idempotencyKey, record, source, sourceTombstone, workspace, workspaceMember } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { assertStorageKey, type StoragePort } from '../../ports/storage.js';
import { moveRestoreJob } from '../jobs/jobs.service.js';
import { applyStages, gzipStream, tap, type BackupSink, type BackupSource, type ByteStage } from './backup-io.js';
import { refuseNewerDatabase } from './newer-database.js';
import { BACKUP_TABLES, backupTable, storedColumns, timeColumns, type BackupTable } from './registry.js';
import {
  BACKUP_FORMAT, BackupFormatError, coalesce, ENCRYPTED_BACKUP_MESSAGE, gunzip, ORIGINAL_PART_BYTES, sniffBackup, splitLines, STREAM_SUFFIX,
  STREAM_VERSION,
  StreamEncoder, StreamReader, type StreamHeader, type StreamTrailer,
} from './stream-format.js';

/** Rows read per page; a page of large rows (source texts) is split further by size. */
const PAGE_ROWS = 1000;
const PAGE_BYTES = 4 * 1024 * 1024;
/** Rows per insert, or fewer when their lines add up to INSERT_BYTES. */
const INSERT_ROWS = 500;
const INSERT_BYTES = 4 * 1024 * 1024;
const PROGRESS_EVERY_MS = 1000;

type Row = Record<string, unknown>;
export type Progress = (done: number, total: number | null, message: string) => Promise<void>;

/** The counts RestoreResponse has always reported (v1 keys), from per-table counts. */
export function v1Counts(tables: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of BACKUP_TABLES) {
    if (entry.v1Key && entry.v1Key !== 'exportRuns') out[entry.v1Key] = tables[entry.name] ?? 0;
  }
  return out;
}

/** ISO time with ':' and '.' replaced, valid in every file system and sorting by time. */
export const fileTime = (date: Date) => date.toISOString().replace(/[:.]/g, '-');
export const streamFileName = (workspaceId: string, at: Date) => `poii-backup-${workspaceId}-${fileTime(at)}.ndjson.gz`;
/** Where the API keeps a backup it made in the storage port. */
export const streamStorageKey = (backupId: string) => `backups/${backupId}${STREAM_SUFFIX}`;

export interface StreamBackupOptions {
  /** Recorded in the audit event: `job`, `backup-cli`, … */
  via?: string;
  /** Where the bytes go. Default: the storage port at `backups/<id>.poii-backup.ndjson.gz`, recorded as the export's storage key. */
  sink?: BackupSink;
  /** Stages after compression (ADR-0015 §8: age encryption, from the backup runner). */
  stages?: readonly ByteStage[];
  /** Extra manifest fields saying where the file went. */
  destination?: Record<string, unknown>;
  jobId?: string;
  progress?: Progress;
  /** Checked between pages; true stops the backup (the caller throws). */
  cancelled?: () => Promise<boolean>;
}

export interface StreamBackupResult {
  backupId: string;
  workspaceId: string;
  generatedAt: string;
  fileName: string;
  /** Storage-port key, when the default sink was used. */
  storageKey: string | null;
  /** Bytes written to the sink and their SHA-256 (what a download is checked against). */
  byteLength: number;
  sha256: string;
  /** The trailer's SHA-256 of the uncompressed lines: export_run.content_sha256, and what a restore is recognised by. */
  contentSha256: string;
  tables: Record<string, number>;
  counts: Record<string, number>;
  originals: { count: number; byteLength: number };
}

export interface StreamRestoreOptions {
  stages?: readonly ByteStage[];
  /** Size of the file, for progress while it is checked. */
  byteLength?: number | null;
  /** The restore job: named in the audit event, and moved to the restored workspace in the restore's transaction. */
  jobId?: string;
  progress?: Progress;
  cancelled?: () => Promise<boolean>;
  /** Thrown between steps when `cancelled` says so. */
  onCancel?: () => Error;
}

export interface StreamRestoreResult {
  workspaceId: string;
  formatVersion: 2;
  backupSha256: string;
  restored: Record<string, number>;
  tables: Record<string, number>;
  originals: { count: number; byteLength: number };
  alreadyRestored?: boolean;
  /** The restored owner, who now owns the job. */
  ownerActorId: string | null;
}

function toJson(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) out[key] = value instanceof Date ? value.toISOString() : value;
  return out;
}

/** Splits a byte stream into pieces of exactly `size` bytes (the last one shorter). */
async function* parts(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, size: number): AsyncGenerator<Buffer> {
  let pending: Buffer[] = [];
  let bytes = 0;
  for await (const raw of source) {
    let chunk = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    while (bytes + chunk.byteLength >= size) {
      const take = size - bytes;
      pending.push(chunk.subarray(0, take));
      yield Buffer.concat(pending, size);
      pending = [];
      bytes = 0;
      chunk = chunk.subarray(take);
    }
    if (chunk.byteLength) {
      pending.push(Buffer.from(chunk));
      bytes += chunk.byteLength;
    }
  }
  if (bytes) yield Buffer.concat(pending, bytes);
}

/** Runs `source`; `state.stopped` settles once it has finished or been stopped (immediately if it never started). */
async function* untilStopped<T>(source: AsyncGenerator<T>, state: { stopped: Promise<void> }): AsyncGenerator<T> {
  let release = () => undefined as void;
  state.stopped = new Promise<void>(resolve => (release = resolve));
  try {
    yield* source;
  } finally {
    release();
  }
}

/** Calls `progress` at most once a second (and always for the last call with `force`). */
function throttle(progress: Progress | undefined): (done: number, total: number | null, message: string, force?: boolean) => Promise<void> {
  let last = 0;
  return async (done, total, message, force = false) => {
    if (!progress) return;
    const now = Date.now();
    if (!force && now - last < PROGRESS_EVERY_MS) return;
    last = now;
    await progress(done, total, message);
  };
}

export class StreamBackup {
  constructor(
    private readonly db: Db,
    private readonly storage: StoragePort,
    private readonly poiiVersion: string,
  ) {}

  // ----- writing ------------------------------------------------------------------------------------------------

  async create(ctx: RequestContext, options: StreamBackupOptions = {}): Promise<StreamBackupResult> {
    const { via = 'job', sink, destination, jobId } = options;
    const ws = ctx.workspace.id;
    const backupId = newId();
    const generatedAt = new Date();
    const fileName = streamFileName(ws, generatedAt);
    const storageKey = sink ? null : streamStorageKey(backupId);
    const fileHash = createHash('sha256');
    let byteLength = 0;
    const finished: { trailer?: StreamTrailer } = {};

    try {
      await this.db.orm.transaction(async tx => {
        const wsRow = (await tx.select().from(workspace).where(eq(workspace.id, ws)))[0];
        if (!wsRow) throw new Error(`Workspace ${ws} does not exist`);
        // After a rollback a backup would leave the newer tables and columns out: refused before a byte is written.
        await refuseNewerDatabase(tx);
        const header: StreamHeader = {
          format: BACKUP_FORMAT, formatVersion: STREAM_VERSION,
          workspace: { id: wsRow.id, name: wsRow.name, createdAt: wsRow.createdAt.toISOString() },
          generatedAt: generatedAt.toISOString(), poiiVersion: this.poiiVersion, backupId,
          tables: BACKUP_TABLES.map(t => t.name), originalPartBytes: ORIGINAL_PART_BYTES,
        };
        // The line generator reads through `tx`: whatever happens to the sink, it must have stopped before the
        // transaction ends. Destroying the compressor stops it at its next step; `stopped` settles once it has.
        const running = { stopped: Promise.resolve() };
        const lines = untilStopped(this.lines(tx, header, options, finished), running);
        const gzip = gzipStream(coalesce(lines));
        const measured = tap(applyStages(gzip, options.stages), chunk => {
          fileHash.update(chunk);
          byteLength += chunk.byteLength;
        });
        try {
          if (sink) await sink(measured, { backupId, fileName });
          else await this.storage.putStream(storageKey!, measured);
        } finally {
          (gzip as unknown as { destroy(): void }).destroy();
          await running.stopped;
        }
        if (!finished.trailer) throw new Error('The backup stream ended before its trailer was written');
      }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    } catch (error) {
      if (storageKey) await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }

    const trailer = finished.trailer!;
    const sha256 = fileHash.digest('hex');
    const counts = v1Counts(trailer.counts);
    const result: StreamBackupResult = {
      backupId, workspaceId: ws, generatedAt: generatedAt.toISOString(), fileName, storageKey, byteLength, sha256,
      contentSha256: trailer.sha256, tables: trailer.counts, counts, originals: trailer.originals,
    };
    try {
      await this.db.orm.transaction(async tx => {
        await tx.insert(exportRun).values({
          id: backupId, workspaceId: ws, kind: 'backup', formatVersion: STREAM_VERSION, selection: {},
          manifest: {
            format: BACKUP_FORMAT, formatVersion: STREAM_VERSION, workspaceId: ws, fileName, byteLength, sha256, counts,
            tables: trailer.counts, originals: trailer.originals, poiiVersion: this.poiiVersion, via,
            ...(jobId ? { jobId } : {}), ...(destination ? { destination } : {}),
          },
          contentSha256: trailer.sha256, storageKey, createdByActorId: ctx.actor.id,
        });
        await audit(tx, ctx, 'workspace.backup', 'export_run', backupId, {
          formatVersion: STREAM_VERSION, counts, contentSha256: trailer.sha256, byteLength, sha256, via, ...(destination ? { destination } : {}),
        });
      });
    } catch (error) {
      if (storageKey) await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return result;
  }

  private async *lines(tx: Exec, header: StreamHeader, options: StreamBackupOptions, finished: { trailer?: StreamTrailer }): AsyncGenerator<Buffer> {
    const ws = header.workspace.id;
    const encoder = new StreamEncoder(header.tables);
    const report = throttle(options.progress);
    const totals = new Map<string, number>();
    for (const entry of BACKUP_TABLES) {
      totals.set(entry.name, Number((await tx.select({ n: count() }).from(entry.table).where(entry.scope(tx, ws)))[0]?.n ?? 0));
    }
    const total = [...totals.values()].reduce((a, b) => a + b, 0);
    let done = 0;
    const written = new Set<string>();

    yield encoder.header(header);
    for (const entry of BACKUP_TABLES) {
      const message = `Saving ${entry.label}`;
      await report(done, total, message, true);
      for await (const page of this.pages(tx, entry, ws)) {
        if (options.cancelled && (await options.cancelled())) throw new BackupCancelled();
        for (const row of page) {
          const key = entry.originalKey ? (row[entry.originalKey] as string | null) : null;
          const original = key ? await this.readOriginal(key, row, entry) : null;
          if (key && original) {
            yield encoder.row(entry.name, toJson(row), original.sha256);
            if (!written.has(original.sha256)) {
              written.add(original.sha256);
              yield* this.originalLines(encoder, key, row, original);
            }
          } else {
            yield encoder.row(entry.name, toJson(row));
          }
          done++;
          await report(done, total, message);
        }
      }
    }
    const { bytes, trailer } = encoder.trailer();
    yield bytes;
    finished.trailer = trailer;
    await report(total, total, 'Backup written', true);
  }

  /**
   * One table's rows of the workspace, page by page in key order: the id, or the table's own key columns (a source in a
   * project has none of its own). Large rows (rowBytes) are fetched in groups kept under PAGE_BYTES.
   */
  private async *pages(tx: Exec, entry: BackupTable, ws: string): AsyncGenerator<Row[]> {
    const columns = storedColumns(entry.table);
    const table = entry.table as PgTable;
    if (!entry.rowBytes) {
      const keys = (entry.keyColumns ?? ['id']).map(name => {
        const column = columns[name];
        if (!column) throw new Error(`Backed-up table ${entry.name} has no key column ${name}`);
        return { name, column };
      });
      let after: unknown[] | null = null;
      for (;;) {
        const later = after
          ? sql`(${sql.join(keys.map(k => sql`${k.column}`), sql`, `)}) > (${sql.join(after.map(v => sql`${v}`), sql`, `)})`
          : undefined;
        const rows = (await tx.select(columns as Record<string, PgColumn>).from(table).where(and(entry.scope(tx, ws), later))
          .orderBy(...keys.map(k => asc(k.column))).limit(PAGE_ROWS)) as Row[];
        if (!rows.length) return;
        yield rows;
        const tail = rows[rows.length - 1]!;
        after = keys.map(k => tail[k.name]);
      }
    }
    const id = columns.id;
    if (!id) throw new Error(`Backed-up table ${entry.name} has large rows but no id column`);
    let last: string | null = null;
    for (;;) {
      const where = and(entry.scope(tx, ws), last ? gt(id, last) : undefined);
      const sizes = (await tx.select({ id, bytes: entry.rowBytes }).from(table).where(where).orderBy(asc(id)).limit(PAGE_ROWS)) as Array<{ id: string; bytes: number | string | null }>;
      if (!sizes.length) return;
      let group: string[] = [];
      let groupBytes = 0;
      const fetch = async (ids: string[]) => (await tx.select(columns as Record<string, PgColumn>).from(table).where(inArray(id, ids)).orderBy(asc(id))) as Row[];
      for (const { id: rowId, bytes } of sizes) {
        const n = Number(bytes ?? 0);
        if (group.length && groupBytes + n > PAGE_BYTES) {
          yield await fetch(group);
          group = [];
          groupBytes = 0;
        }
        group.push(rowId);
        groupBytes += n;
      }
      if (group.length) yield await fetch(group);
      last = sizes[sizes.length - 1]!.id;
    }
  }

  /**
   * The SHA-256 and size of a row's original. A small original is kept for writing (one read); a large one is read
   * again when written. A missing object falls back to the row's text, as v1 did. A held original the text was made
   * from (the row fills `originalSha256`: a conversation's raw export, ADR-0023 §8) is not the text and has nothing to
   * fall back to: when its bytes are missing, or no longer hash to the name the row gives them, null is returned and
   * the row is carried without an original, saying what the install holds.
   */
  private async readOriginal(key: string, row: Row, entry: BackupTable): Promise<{ sha256: string; byteLength: number; bytes: Buffer | null } | null> {
    const named = entry.originalSha256 ? row[entry.originalSha256] : null;
    const expected = typeof named === 'string' && named ? named : null;
    const stream = await this.storage.openRead(key);
    if (!stream) {
      if (expected !== null) return null;
      const bytes = Buffer.from(String(row.contentText ?? ''), 'utf8');
      return { sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.byteLength, bytes };
    }
    const hash = createHash('sha256');
    const kept: Buffer[] = [];
    let byteLength = 0;
    for await (const chunk of stream) {
      hash.update(chunk);
      byteLength += chunk.byteLength;
      if (byteLength <= ORIGINAL_PART_BYTES) kept.push(Buffer.from(chunk));
      else kept.length = 0;
    }
    const sha256 = hash.digest('hex');
    if (expected !== null && sha256 !== expected) return null;
    return { sha256, byteLength, bytes: byteLength <= ORIGINAL_PART_BYTES ? Buffer.concat(kept, byteLength) : null };
  }

  private async *originalLines(encoder: StreamEncoder, key: string, row: Row, original: { sha256: string; byteLength: number; bytes: Buffer | null }): AsyncGenerator<Buffer> {
    const of = Math.max(1, Math.ceil(original.byteLength / ORIGINAL_PART_BYTES));
    if (original.bytes) {
      yield encoder.originalPart(original.sha256, 0, of, original.bytes);
      return;
    }
    const stream = (await this.storage.openRead(key)) ?? [Buffer.from(String(row.contentText ?? ''), 'utf8')];
    const hash = createHash('sha256');
    let part = 0;
    for await (const piece of parts(stream, ORIGINAL_PART_BYTES)) {
      hash.update(piece);
      if (part >= of) throw new Error(`Original ${key} grew while it was backed up`);
      yield encoder.originalPart(original.sha256, part++, of, piece);
    }
    if (part !== of || hash.digest('hex') !== original.sha256) throw new Error(`Original ${key} changed while it was backed up`);
  }

  // ----- restoring ----------------------------------------------------------------------------------------------

  /** Reads and checks a v2 file from start to end, writing nothing. Returns its header and trailer. */
  async check(open: BackupSource, options: StreamRestoreOptions = {}): Promise<{ header: StreamHeader; trailer: StreamTrailer }> {
    const report = throttle(options.progress);
    let read = 0;
    const reader = await this.reader(open, options.stages, n => (read += n));
    let header: StreamHeader | null = null;
    let rows = 0;
    try {
      for (let entry = await reader.next(); entry; entry = await reader.next()) {
        if (entry.kind === 'header') {
          header = entry.header;
          assertKnownTables(header);
        } else if (entry.kind === 'row') {
          fromJson(backupTable(entry.table)!, entry.row, header!);
          rows++;
          await report(read, options.byteLength ?? null, 'Checking the backup');
          if (rows % 500 === 0 && options.cancelled && (await options.cancelled())) throw options.onCancel?.() ?? new BackupCancelled();
        } else {
          return { header: header!, trailer: entry.trailer };
        }
      }
      throw new BackupFormatError('truncated', 'The backup ends before its trailer: the file was cut short');
    } finally {
      await reader.close();
    }
  }

  private async reader(open: BackupSource, stages: readonly ByteStage[] | undefined, onBytes: (n: number) => void): Promise<StreamReader> {
    const raw = tap(applyStages(await open(), stages), chunk => onBytes(chunk.byteLength));
    const { kind, stream, close } = await sniffBackup(raw);
    if (kind === 'age') {
      // Still encrypted after the stages: the key that opens it is never on the server (ADR-0015 §8).
      await close();
      throw new BackupFormatError('encrypted', ENCRYPTED_BACKUP_MESSAGE);
    }
    if (kind === 'v1-json') {
      await close();
      throw new BackupFormatError('not_a_backup', 'This file is not a POII v2 backup');
    }
    return new StreamReader(splitLines(kind === 'v2-gzip' ? gunzip(stream) : stream));
  }

  /**
   * Restores a v2 file into the empty workspace of `ctx`, which it replaces (the same rules as v1: only into an
   * empty workspace, ids kept, idempotent for the same backup). The file is checked whole before anything is written.
   */
  async restore(ctx: RequestContext, open: BackupSource, options: StreamRestoreOptions = {}): Promise<StreamRestoreResult> {
    const checked = await this.check(open, options);
    const { header, trailer } = checked;
    const target = header.workspace.id;
    const backupSha256 = trailer.sha256;
    const report = throttle(options.progress);
    const totalRows = Object.values(trailer.counts).reduce((a, b) => a + b, 0);
    const written: string[] = [];

    try {
      return await this.db.orm.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('poii.restore'))`);
        const previous = ctx.workspace.id;
        if (previous === target) {
          const done = (await tx.select({ id: auditEvent.id }).from(auditEvent).where(and(
            eq(auditEvent.workspaceId, target), eq(auditEvent.action, 'workspace.restored'),
            sql`${auditEvent.details} ->> 'backupSha256' = ${backupSha256}`,
          )).limit(1))[0];
          if (done) {
            const zero = Object.fromEntries(Object.keys(trailer.counts).map(k => [k, 0]));
            return { workspaceId: target, formatVersion: 2 as const, backupSha256, restored: v1Counts(zero), tables: zero, originals: { count: 0, byteLength: 0 }, alreadyRestored: true, ownerActorId: null };
          }
          throw conflict('workspace_not_empty', 'This workspace already holds data; restore only goes into an empty workspace');
        }
        await assertEmpty(tx, ctx);
        if ((await tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, target)))[0]) {
          throw conflict('workspace_exists', 'The backed-up workspace already exists in this install');
        }
        await tx.insert(workspace).values({ id: target, name: header.workspace.name, createdAt: new Date(header.workspace.createdAt) });

        const reader = await this.reader(open, options.stages, () => undefined);
        let entry: BackupTable | null = null;
        let batch: Row[] = [];
        let batchBytes = 0;
        const flush = async () => {
          if (entry && batch.length) await tx.insert(entry.table as PgTable).values(batch);
          batch = [];
          batchBytes = 0;
        };
        const links = new Map<string, { entry: BackupTable; column: string; pairs: Array<[string, string]> }>();
        const firstKey = new Map<string, string>();
        let owner: string | null = null;
        let done = 0;

        try {
          for (let next = await reader.next(); next; next = await reader.next()) {
            if (next.kind === 'header') {
              if (next.header.backupId !== header.backupId || next.header.workspace.id !== target) throw new BackupFormatError('changed', 'The backup changed while it was being restored');
              continue;
            }
            if (next.kind === 'trailer') {
              if (next.trailer.sha256 !== backupSha256) throw new BackupFormatError('changed', 'The backup changed while it was being restored');
              break;
            }
            const table = backupTable(next.table)!;
            if (table !== entry) {
              await flush();
              entry = table;
            }
            const values = fromJson(table, next.row, header);
            for (const column of table.selfReferences ?? []) {
              if (!values[column]) continue;
              const key = `${table.name}.${column}`;
              const group = links.get(key) ?? links.set(key, { entry: table, column, pairs: [] }).get(key)!;
              group.pairs.push([values.id as string, values[column] as string]);
              values[column] = null;
            }
            if (table.name === 'actor' && !owner && values.kind === 'person' && values.authority === 'owner' && !values.revokedAt) owner = values.id as string;
            batch.push(values);
            batchBytes += next.bytes;
            if (batch.length >= INSERT_ROWS || batchBytes >= INSERT_BYTES) await flush();

            if (next.original) {
              const key = table.originalKey ? (values[table.originalKey] as string | null) : null;
              if (!key) throw new BackupFormatError('damaged', `A row of ${table.name} names an original but has no storage key`);
              const held = table.originalSha256 ? values[table.originalSha256] : null;
              assertRestorableKey(key, next.original, typeof held === 'string' && held ? (table.heldOriginalKey?.(values) ?? null) : null, !!table.heldOriginalKey);
              if (next.originalFollows) {
                await this.storage.putStream(key, reader.originalBytes());
                firstKey.set(next.original, key);
              } else {
                const from = firstKey.get(next.original);
                // Revisions made from the same held bytes (ADR-0023 §8) name one object: it is already written.
                if (from !== key) {
                  const stream = from ? await this.storage.openRead(from) : null;
                  if (!stream) throw new BackupFormatError('damaged', `Original ${next.original.slice(0, 12)}… is named before its bytes`);
                  await this.storage.putStream(key, stream);
                }
              }
              written.push(key);
            }
            done++;
            await report(done, totalRows, `Restoring ${table.label}`);
            if (done % 500 === 0 && options.cancelled && (await options.cancelled())) throw options.onCancel?.() ?? new BackupCancelled();
          }
        } finally {
          await reader.close();
        }
        await flush();

        // Self-references are linked once every row exists.
        for (const { entry: linked, column: property, pairs } of links.values()) {
          const table = sql.identifier(linked.name);
          const column = sql.identifier(storedColumns(linked.table)[property]!.name);
          for (let i = 0; i < pairs.length; i += 500) {
            const values = sql.join(pairs.slice(i, i + 500).map(([id, to]) => sql`(${id}::uuid, ${to}::uuid)`), sql`, `);
            await tx.execute(sql`UPDATE ${table} SET ${column} = v.target FROM (VALUES ${values}) AS v(id, target) WHERE ${table}.id = v.id`);
          }
        }
        await report(totalRows, totalRows, 'Finishing the restore', true);
        // The restore job moves with the workspace, committed together with it: after the last progress report (which
        // writes the job row from another connection), and before the bootstrap workspace's rows are locked for deleting,
        // so a cancel asked for at this moment either goes first or waits for the commit, and never deadlocks with it.
        if (options.jobId) await moveRestoreJob(tx, options.jobId, previous, target, owner);

        // The empty bootstrap workspace is replaced by the restored one.
        await tx.delete(idempotencyKey).where(eq(idempotencyKey.workspaceId, previous));
        await tx.delete(auditEvent).where(eq(auditEvent.workspaceId, previous));
        await tx.delete(exportRun).where(eq(exportRun.workspaceId, previous));
        await tx.delete(actor).where(eq(actor.workspaceId, previous));
        await tx.delete(workspace).where(eq(workspace.id, previous));
        // ADR-0016: a backup carries no memberships; the restored owner is the restored workspace's owner.
        if (owner) await tx.insert(workspaceMember).values({ id: newId(), workspaceId: target, actorId: owner, role: 'owner', createdByActorId: owner });

        const restored = v1Counts(trailer.counts);
        await tx.insert(auditEvent).values({
          id: newId(), workspaceId: target, actorId: owner, action: 'workspace.restored', targetType: 'workspace', targetId: target,
          requestId: ctx.requestId, details: {
            backupSha256, formatVersion: STREAM_VERSION, backupId: header.backupId, previousWorkspaceId: previous, performedByActorId: ctx.actor.id,
            counts: restored, tables: trailer.counts, originals: trailer.originals, ...(options.jobId ? { jobId: options.jobId } : {}),
          },
        });
        return { workspaceId: target, formatVersion: 2 as const, backupSha256, restored, tables: trailer.counts, originals: trailer.originals, ownerActorId: owner };
      });
    } catch (error) {
      // Nothing was committed; the originals written so far go too.
      for (const key of written) await this.storage.delete(key).catch(() => undefined);
      throw error;
    }
  }
}

/** Thrown when a backup or restore stops because its job was cancelled. */
export class BackupCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

function assertKnownTables(header: StreamHeader): void {
  for (const name of header.tables) {
    if (!backupTable(name)) {
      throw new BackupFormatError('unknown_table', `This backup holds ${name}, which this POII does not know: it was made by a newer POII. Update POII before restoring it.`);
    }
  }
}

/**
 * Original keys stay out of the operational areas, and a content address must hold that content. `heldKey`: the key a
 * held original of this row must have (ADR-0023 §8), null when the row has none; `holdsOriginals`: whether the table
 * can hold them at all, so a row of it without one never writes into a folder of held originals.
 */
function assertRestorableKey(key: string, sha256: string, heldKey: string | null, holdsOriginals: boolean): void {
  try {
    assertStorageKey(key);
  } catch {
    throw new BackupFormatError('damaged', `The backup names an invalid storage key for an original`);
  }
  const top = key.split('/')[0];
  if (top === 'backups' || top === 'uploads') throw new BackupFormatError('damaged', `The backup would write an original into ${top}/, which holds no originals`);
  if (top === 'originals' && key !== `originals/${sha256}`) throw new BackupFormatError('damaged', 'The backup names a stored original under another SHA-256');
  // ADR-0023 §8: a held original is exactly these bytes, kept under their SHA-256 in its own source's folder.
  if (heldKey !== null && (key !== heldKey || !heldKey.endsWith(`/${sha256}`))) {
    throw new BackupFormatError('damaged', 'The backup names a held original under another key or another SHA-256 than its bytes have');
  }
  if (heldKey === null && holdsOriginals && key.split('/')[2] === 'originals') {
    throw new BackupFormatError('damaged', 'The backup would write a revision\'s text into the folder of held originals');
  }
}

/**
 * A row as the database takes it: only known columns, times as Dates, the workspace id equal to the backed-up one.
 * A column this POII does not know means the backup came from a newer POII; it is refused rather than dropped.
 */
export function fromJson(entry: BackupTable, row: Row, header: StreamHeader): Row {
  const columns = storedColumns(entry.table);
  const times = timeColumns(entry.table);
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (!(key in columns)) {
      throw new BackupFormatError('unknown_column', `A row of ${entry.name} has a column ${key} this POII does not know: the backup was made by a newer POII. Update POII before restoring it.`);
    }
    if (times.has(key) && value !== null) {
      const at = typeof value === 'string' ? new Date(value) : null;
      if (!at || Number.isNaN(at.getTime())) throw new BackupFormatError('damaged', `A row of ${entry.name} has an invalid time in ${key}`);
      out[key] = at;
    } else {
      out[key] = value;
    }
  }
  // Tables keyed by their columns together (a source in a project, a person's setting) have no id column.
  if ('id' in columns && typeof out.id !== 'string') throw new BackupFormatError('damaged', `A row of ${entry.name} has no id`);
  if (entry.hasWorkspaceId && out.workspaceId !== header.workspace.id) {
    throw new BackupFormatError('damaged', `A row of ${entry.name} belongs to another workspace than the backed-up one`);
  }
  return out;
}

/** Empty = no sources, records, tombstones or exports, and no actors besides the bootstrap owner and system actor. */
export async function assertEmpty(tx: Exec, ctx: RequestContext): Promise<void> {
  const ws = ctx.workspace.id;
  const n = async (query: Promise<Array<{ n: number }>>) => Number((await query)[0]?.n ?? 0);
  const busy = await n(tx.select({ n: count() }).from(source).where(eq(source.workspaceId, ws)))
    + await n(tx.select({ n: count() }).from(record).where(eq(record.workspaceId, ws)))
    + await n(tx.select({ n: count() }).from(sourceTombstone).where(eq(sourceTombstone.workspaceId, ws)))
    + await n(tx.select({ n: count() }).from(exportRun).where(eq(exportRun.workspaceId, ws)))
    + await n(tx.select({ n: count() }).from(actor).where(and(
      eq(actor.workspaceId, ws), sql`${actor.id} <> ${ctx.actor.id}`, sql`${actor.kind} <> 'system'`,
      // #14 auth and tokens: an owner token's own actor is access configuration, not data; it cascades with the workspace.
      sql`NOT (${actor.kind} = 'agent_token' AND EXISTS (SELECT 1 FROM owner_token WHERE owner_token.actor_id = ${actor.id}))`,
    )));
  if (busy > 0) throw conflict('workspace_not_empty', 'Restore only goes into an empty workspace');
}

