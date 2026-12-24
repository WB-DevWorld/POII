// ADR-0015 §4, the import library. A batch reads completed uploads (ADR-0017) in a background job: a ChatGPT or
// Claude export (a ZIP with conversations.json, or with the conversations-000.json, conversations-001.json … a
// current ChatGPT export splits it into; or one such file itself) becomes one item per conversation, read one at a
// time from the file and kept byte for byte; Markdown and text files become document items; anything else is
// listed as not read. Nothing is imported until someone marks items "bring in" and starts the import job,
// which uses the same importer as before (#20), so re-importing an unchanged conversation changes nothing.
// ADR-0023 §8: an item holds the conversation's exact bytes and where they sat in the upload; the import keeps them
// as the raw original of the source it makes.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  AcceptExportProjectsRequest, AcceptExportProjectsResponse, ConversationImportState, ConversationProvider, CreateImportBatchRequest, DecideImportItemsRequest, ImportBatchItemsRequest, ImportBatchView,
  ImportItemFilter, ImportItemList, ImportItemPreview, ImportItemView, ImportReviewView, ListImportItemsQuery,
} from '@poii/contracts';
import { and, asc, count, eq, gte, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { importBatch, importItem, source, sourceRevision, upload } from '../../db/schema/index.js';
import { IMPORTED_FROM } from '../../domain/conversation-import/index.js';
import { renderConversation } from '../../domain/conversation-import/render.js';
import type { ParsedConversation } from '../../domain/conversation-import/types.js';
import { isDocumentName, readConversation, summariseConversation, unreadKind } from '../../domain/export-library.js';
import { jsonArrayElements, NotAJsonArray } from '../../domain/json-array-stream.js';
import { readingLayout } from '../../domain/reading-layout.js';
import { enqueueJob, JobCancelled, JobFailed, jobFailure, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import type { StoragePort } from '../../ports/storage.js';
import { ImportsService } from '../imports/imports.service.js';
import { RulesService } from '../labels/rules.service.js';
import { OrganiseService } from '../organise/organise.service.js';
import { SourcesService } from '../sources/sources.service.js';
import { originalKey } from '../uploads/uploads.service.js';
import { displayName, isConversationsEntry, openZip } from './zip.js';

export const READ_BATCH = 'import.read';
export const IMPORT_ITEMS = 'import.items';
/** The most a document item may hold: the source limit (CreateSourceRequest). */
const MAX_DOCUMENT_CHARS = 20_000_000;
const FLUSH_EVERY = 200;

type BatchRow = typeof importBatch.$inferSelect;
type ItemRow = typeof importItem.$inferSelect;
type ItemInsert = typeof importItem.$inferInsert;
type Filter = z.output<typeof ImportItemFilter>;

const itemKey = (batchId: string, itemId: string, ext: 'json' | 'txt') => `imports/${batchId}/${itemId}.${ext}`;
/** U+FFFD in UTF-8: what a decoder puts where bytes were not valid text. */
const REPLACEMENT_CHARACTER = Buffer.from([0xef, 0xbf, 0xbd]);

function toItemView(row: ItemRow): ImportItemView {
  return {
    id: row.id, batchId: row.batchId, position: row.position, kind: row.kind,
    provider: row.provider === 'chatgpt' || row.provider === 'claude' ? row.provider : null,
    externalId: row.externalId, originKey: row.originKey, title: row.title, fileName: row.fileName,
    createdAt: iso(row.sourceCreatedAt), updatedAt: iso(row.sourceUpdatedAt), projectId: row.projectId,
    messageCount: row.messageCount, charLength: row.charLength, preview: row.preview,
    existingState: row.existingState as ConversationImportState, existingSourceId: row.existingSourceId,
    decision: row.decision, importStatus: row.importStatus, sourceId: row.sourceId, importOutcome: row.importOutcome,
    importError: row.importError, reviewedAt: iso(row.reviewedAt),
  };
}

/** Reading state carried through one read job. */
interface ReadState {
  batch: BatchRow;
  position: number;
  conversations: number;
  documents: number;
  unreadable: number;
  notRead: Map<string, { count: number; examples: string[] }>;
  problems: Array<{ position: number; reason: string }>;
  projects: Record<string, string>;
  seen: Set<string>;
  pending: Array<{ row: ItemInsert; parsed?: ParsedConversation; contentSha?: string }>;
}

@Injectable()
export class ImportLibraryService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(ImportsService) private readonly imports: ImportsService,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
    @Inject(RulesService) private readonly rules: RulesService,
  ) {}

  onModuleInit() {
    this.runner.register(READ_BATCH, 'propose', run => this.read(run));
    this.runner.register(IMPORT_ITEMS, 'propose', run => this.importItems(run));
  }

  // ----- batches -------------------------------------------------------------------------------------

  /** The asker's own batches; `oversee_work` (the owner) sees every batch of the workspace (ADR-0016). */
  private mine(ctx: RequestContext) {
    return can(ctx.actor, 'oversee_work') ? undefined : eq(importBatch.createdByActorId, ctx.actor.id);
  }

  private async findBatch(ctx: RequestContext, id: string): Promise<BatchRow> {
    const row = (await this.db.orm.select().from(importBatch).where(and(eq(importBatch.id, id), eq(importBatch.workspaceId, ctx.workspace.id), this.mine(ctx))))[0];
    if (!row) throw notFound('Import batch');
    return row;
  }

  private async batchView(row: BatchRow): Promise<ImportBatchView> {
    const { lastDecidedAt, ...tally } = (await this.db.orm.select({
      // The newest time an item that still holds a decision was marked (undecided clears decided_at).
      lastDecidedAt: sql<Date | null>`max(${importItem.decidedAt})`.mapWith(importItem.decidedAt),
      total: count(),
      undecided: sql<number>`count(*) filter (where ${importItem.decision} = 'undecided')`,
      bringIn: sql<number>`count(*) filter (where ${importItem.decision} = 'bring_in')`,
      skip: sql<number>`count(*) filter (where ${importItem.decision} = 'skip')`,
      later: sql<number>`count(*) filter (where ${importItem.decision} = 'later')`,
      imported: sql<number>`count(*) filter (where ${importItem.importStatus} = 'imported')`,
      failed: sql<number>`count(*) filter (where ${importItem.importStatus} = 'failed')`,
      reviewed: sql<number>`count(*) filter (where ${importItem.reviewedAt} is not null)`,
    }).from(importItem).where(eq(importItem.batchId, row.id)))[0]!;
    const projects = await this.db.orm.select({ id: importItem.projectId, provider: importItem.provider, n: count() }).from(importItem)
      .where(and(eq(importItem.batchId, row.id), isNotNull(importItem.projectId), isNotNull(importItem.provider)))
      .groupBy(importItem.provider, importItem.projectId).orderBy(asc(importItem.projectId), asc(importItem.provider));
    const standing = projects.length ? await this.organise.projectsForExternal(this.db.orm, row.workspaceId) : [];
    const standsFor = (provider: string, id: string) => standing.find(p => (p.externalRefs as Array<{ provider: string; id: string }>)
      .some(r => r.provider === provider && r.id === id));
    const counts = row.counts as Record<string, number>;
    // Without projects, the first conversation tells which assistant the export came from (the upload's name).
    const first = !projects.length && (counts.conversations ?? 0) > 0
      ? (await this.db.orm.select({ provider: importItem.provider }).from(importItem)
        .where(and(eq(importItem.batchId, row.id), eq(importItem.kind, 'conversation'))).orderBy(asc(importItem.position)).limit(1))[0]?.provider
      : null;
    return {
      id: row.id,
      status: row.status,
      uploads: row.uploads as ImportBatchView['uploads'],
      readJobId: row.readJobId,
      counts: { conversations: counts.conversations ?? 0, documents: counts.documents ?? 0, unreadable: counts.unreadable ?? 0 },
      notRead: row.notRead as ImportBatchView['notRead'],
      problems: row.problems as ImportBatchView['problems'],
      projects: projects.map(p => {
        const poii = standsFor(p.provider!, p.id!);
        return {
          id: p.id!, provider: p.provider as ConversationProvider, name: row.projects[p.id!] ?? null, itemCount: Number(p.n),
          poiiProject: poii ? { id: poii.id, name: poii.name } : null,
        };
      }),
      firstProvider: first === 'chatgpt' || first === 'claude' ? first : null,
      progress: Object.fromEntries(Object.entries(tally).map(([k, v]) => [k, Number(v)])) as ImportBatchView['progress'],
      error: row.error,
      createdAt: iso(row.createdAt),
      readAt: iso(row.readAt),
      lastDecidedAt: iso(lastDecidedAt),
    };
  }

  /** Starts reading completed uploads into a new batch. Nothing is imported. */
  async createBatch(ctx: RequestContext, input: CreateImportBatchRequest): Promise<ImportBatchView> {
    requireCapability(ctx.actor, 'propose');
    const rows = await this.db.orm.select().from(upload).where(and(
      eq(upload.workspaceId, ctx.workspace.id), inArray(upload.id, input.uploadIds),
      can(ctx.actor, 'oversee_work') ? undefined : eq(upload.createdByActorId, ctx.actor.id),
    ));
    const byId = new Map(rows.map(r => [r.id, r]));
    const missing = input.uploadIds.filter(id => !byId.has(id));
    if (missing.length) throw notFound('Upload');
    const unfinished = rows.filter(r => r.status !== 'complete' || !r.sha256);
    if (unfinished.length) {
      throw conflict('upload_not_complete', 'Every upload must be complete before it is read', { uploadIds: unfinished.map(r => r.id) });
    }
    const uploads = input.uploadIds.map(id => byId.get(id)!).map(r => ({ uploadId: r.id, fileName: r.fileName, sha256: r.sha256!, byteLength: r.byteLength }));
    const row = await this.db.orm.transaction(async tx => {
      const id = newId();
      const queued = await enqueueJob(tx, ctx, READ_BATCH, { batchId: id }, { maxAttempts: 2 });
      const created = (await tx.insert(importBatch).values({
        id, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, uploads, readJobId: queued.id,
      }).returning())[0]!;
      await audit(tx, ctx, 'import_batch.created', 'import_batch', id, { uploads: uploads.map(u => ({ sha256: u.sha256, byteLength: u.byteLength })) });
      return created;
    });
    return this.batchView(row);
  }

  async listBatches(ctx: RequestContext): Promise<ImportBatchView[]> {
    requireCapability(ctx.actor, 'propose');
    const rows = await this.db.orm.select().from(importBatch).where(and(eq(importBatch.workspaceId, ctx.workspace.id), this.mine(ctx)))
      .orderBy(sql`${importBatch.createdAt} desc`).limit(100);
    return Promise.all(rows.map(r => this.batchView(r)));
  }

  async getBatch(ctx: RequestContext, id: string): Promise<ImportBatchView> {
    requireCapability(ctx.actor, 'propose');
    return this.batchView(await this.findBatch(ctx, id));
  }

  /** Removes a batch and its stored items. Imported sources stay: they are ordinary sources now. */
  async removeBatch(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, id);
    if (batch.status === 'reading') throw conflict('batch_reading', 'The batch is still being read; cancel its job first');
    await this.removeStoredItems(batch.id);
    await this.db.orm.transaction(async tx => {
      await tx.delete(importBatch).where(eq(importBatch.id, batch.id));
      await audit(tx, ctx, 'import_batch.removed', 'import_batch', batch.id, {});
    });
  }

  private async removeStoredItems(batchId: string) {
    const keys = await this.db.orm.select({ key: importItem.storageKey }).from(importItem).where(eq(importItem.batchId, batchId));
    for (const { key } of keys) await this.storage.delete(key).catch(() => undefined);
  }

  // ----- reading a batch (job) -----------------------------------------------------------------------

  private async read(run: JobRun): Promise<Record<string, unknown>> {
    const batchId = String(run.job.payload.batchId ?? '');
    const batch = (await this.db.orm.select().from(importBatch).where(and(eq(importBatch.id, batchId), eq(importBatch.workspaceId, run.ctx.workspace.id))))[0];
    if (!batch) throw new JobFailed('batch_missing', 'The import batch no longer exists');
    // A read that is tried again starts from the beginning: what an earlier attempt listed goes.
    await this.removeStoredItems(batch.id);
    await this.db.orm.delete(importItem).where(eq(importItem.batchId, batch.id));
    const state: ReadState = {
      batch, position: 0, conversations: 0, documents: 0, unreadable: 0, notRead: new Map(), problems: [], projects: {}, seen: new Set(), pending: [],
    };
    try {
      for (const u of batch.uploads as Array<{ fileName: string; sha256: string }>) {
        await this.readUpload(run, state, u.fileName, u.sha256);
      }
      await this.flush(run, state);
      const notRead = [...state.notRead.entries()].map(([kind, v]) => ({ kind, count: v.count, examples: v.examples }));
      await this.db.orm.update(importBatch).set({
        status: 'ready', counts: { conversations: state.conversations, documents: state.documents, unreadable: state.unreadable },
        notRead, problems: state.problems.slice(0, 50), projects: state.projects, readAt: new Date(), updatedAt: new Date(), error: null,
      }).where(eq(importBatch.id, batch.id));
      return { batchId: batch.id, conversations: state.conversations, documents: state.documents, unreadable: state.unreadable };
    } catch (error) {
      if (error instanceof JobCancelled || error instanceof JobFailed || run.job.attempts >= run.job.maxAttempts) {
        // An unexpected error by its class and code only: its message can hold a query with a title or a preview.
        const message = error instanceof JobCancelled ? 'Reading was cancelled' : jobFailure(error).message;
        await this.db.orm.update(importBatch).set({ status: 'failed', error: message, updatedAt: new Date() }).where(eq(importBatch.id, batch.id));
      }
      throw error;
    }
  }

  private noteNotRead(state: ReadState, name: string) {
    const kind = unreadKind(name);
    const entry = state.notRead.get(kind) ?? { count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 3) entry.examples.push(displayName(name));
    state.notRead.set(kind, entry);
  }

  private async readUpload(run: JobRun, state: ReadState, fileName: string, sha256: string) {
    const key = originalKey(sha256);
    const head = await this.firstBytes(key, 4);
    if (!head) throw new JobFailed('upload_missing', `The uploaded file ${displayName(fileName)} is no longer stored`);
    if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      await this.readZip(run, state, key, sha256);
      return;
    }
    if (fileName.toLowerCase().endsWith('.json')) {
      await this.readConversationsJson(run, state, (await this.storage.openRead(key))!, fileName, { uploadSha256: sha256, member: null });
      return;
    }
    if (isDocumentName(fileName)) {
      await this.readDocument(state, fileName, await this.collect((await this.storage.openRead(key))!, MAX_DOCUMENT_CHARS * 4));
      return;
    }
    this.noteNotRead(state, fileName);
  }

  private async firstBytes(key: string, n: number): Promise<Uint8Array | null> {
    const stream = await this.storage.openRead(key);
    if (!stream) return null;
    for await (const chunk of stream) {
      if (chunk.byteLength >= n) {
        (stream as { destroy?: () => void }).destroy?.();
        return chunk.subarray(0, n);
      }
    }
    return new Uint8Array();
  }

  private async collect(stream: AsyncIterable<Uint8Array>, maxBytes: number): Promise<Buffer | null> {
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of stream) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        (stream as { destroy?: () => void }).destroy?.();
        return null;
      }
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  private async readZip(run: JobRun, state: ReadState, key: string, uploadSha256: string) {
    const temp = join(tmpdir(), `poii-import-${randomUUID()}.zip`);
    try {
      await pipeline(Readable.from((await this.storage.openRead(key))!), createWriteStream(temp));
      const zip = await openZip(temp);
      try {
        let entry;
        while ((entry = await zip.next())) {
          const name = entry.fileName;
          if (name.endsWith('/')) continue;
          const base = name.split('/').pop()!.toLowerCase();
          if (isConversationsEntry(name)) {
            // conversations.json, or each numbered part of a split ChatGPT export in archive order: all feed one list,
            // and a conversation already listed from an earlier file is a repeat, as across uploads.
            await this.readConversationsJson(run, state, await zip.open(entry), name, { uploadSha256, member: displayName(name) });
          } else if (base === 'projects.json' && entry.uncompressedSize <= 64 * 1024 * 1024) {
            this.readProjects(state, await this.collect(await zip.open(entry), 64 * 1024 * 1024));
          } else if (isDocumentName(name) && entry.uncompressedSize <= MAX_DOCUMENT_CHARS * 4) {
            await this.readDocument(state, name, await this.collect(await zip.open(entry), MAX_DOCUMENT_CHARS * 4));
          } else {
            this.noteNotRead(state, name);
          }
          if (await run.cancelled()) throw new JobCancelled();
        }
      } finally {
        zip.close();
      }
    } finally {
      await rm(temp, { force: true });
    }
  }

  /** Claude's projects.json: names for the project uuids its conversations carry. */
  private readProjects(state: ReadState, bytes: Buffer | null) {
    if (!bytes) return;
    try {
      const list = JSON.parse(bytes.toString('utf8')) as unknown;
      if (!Array.isArray(list)) return;
      for (const p of list) {
        const id = (p as { uuid?: unknown }).uuid;
        const name = (p as { name?: unknown }).name;
        if (typeof id === 'string' && typeof name === 'string') state.projects[id.slice(0, 200)] = name.slice(0, 500);
      }
    } catch {
      // Not readable: the projects are shown by id.
    }
  }

  /**
   * `where`: the upload these bytes come from and, for a ZIP, the member being read. Each conversation's bytes are
   * kept exactly as they stand in that (uncompressed) stream, with where they start and end in it (ADR-0023 §8).
   */
  private async readConversationsJson(
    run: JobRun, state: ReadState, stream: AsyncIterable<Uint8Array>, fileName: string, where: { uploadSha256: string; member: string | null },
  ) {
    try {
      for await (const element of jsonArrayElements(stream)) {
        const position = state.position;
        if ('error' in element) {
          state.unreadable++;
          state.problems.push({ position, reason: `not valid JSON: ${element.error}` });
          state.position++;
          continue;
        }
        const read = readConversation(element.value, element.index);
        if (!read.ok) {
          state.unreadable++;
          state.problems.push({ position, reason: read.reason });
          state.position++;
          continue;
        }
        if (state.seen.has(read.parsed.originKey)) {
          state.unreadable++;
          state.problems.push({ position, reason: `conversation ${read.parsed.id} appears more than once; this later copy is not listed` });
          state.position++;
          continue;
        }
        state.seen.add(read.parsed.originKey);
        const id = newId();
        const key = itemKey(state.batch.id, id, 'json');
        await this.storage.put(key, element.bytes);
        const summary = summariseConversation(read.parsed);
        state.pending.push({
          parsed: read.parsed,
          row: {
            id, batchId: state.batch.id, workspaceId: state.batch.workspaceId, position, kind: 'conversation', provider: read.provider,
            externalId: read.parsed.id, originKey: read.parsed.originKey, title: summary.title, fileName: displayName(fileName),
            sourceCreatedAt: summary.createdAt ? new Date(summary.createdAt) : null, sourceUpdatedAt: summary.updatedAt ? new Date(summary.updatedAt) : null,
            projectId: read.projectId, messageCount: summary.messageCount, charLength: summary.charLength, preview: summary.preview,
            storageKey: key, existingState: 'new',
            uploadSha256: where.uploadSha256, uploadMember: where.member, rawByteStart: element.byteStart, rawByteEnd: element.byteEnd,
          },
        });
        state.conversations++;
        state.position++;
        if (state.pending.length >= FLUSH_EVERY) await this.flush(run, state);
      }
    } catch (error) {
      if (error instanceof NotAJsonArray) {
        state.unreadable++;
        state.problems.push({ position: state.position, reason: `${displayName(fileName)}: ${error.message}` });
        return;
      }
      throw error;
    }
  }

  private async readDocument(state: ReadState, fileName: string, bytes: Buffer | null) {
    if (!bytes) {
      this.noteNotRead(state, fileName);
      return;
    }
    const text = bytes.toString('utf8');
    if (!text.trim() || text.includes('\u0000') || text.length > MAX_DOCUMENT_CHARS) {
      this.noteNotRead(state, fileName);
      return;
    }
    const id = newId();
    const key = itemKey(state.batch.id, id, 'txt');
    await this.storage.put(key, Buffer.from(text, 'utf8'));
    const flat = text.replace(/\s+/g, ' ').trim();
    const name = displayName(fileName);
    state.pending.push({
      contentSha: sha256Hex(text),
      row: {
        id, batchId: state.batch.id, workspaceId: state.batch.workspaceId, position: state.position, kind: 'document', title: name.split('/').pop()!,
        fileName: name, charLength: text.length, preview: flat.length > 280 ? `${flat.slice(0, 279).trimEnd()}…` : flat, storageKey: key, existingState: 'new',
      },
    });
    state.documents++;
    state.position++;
  }

  /** Writes pending items, each with how it relates to what the workspace already holds. */
  private async flush(run: JobRun, state: ReadState) {
    if (!state.pending.length) return;
    const pending = state.pending;
    state.pending = [];
    const conversations = pending.filter(p => p.parsed).map(p => p.parsed!);
    const states = conversations.length ? await this.imports.statesOf(state.batch.workspaceId, conversations) : new Map();
    const shas = pending.filter(p => p.contentSha).map(p => p.contentSha!);
    const sameText = new Map<string, string>();
    if (shas.length) {
      const rows = await this.db.orm.select({ sha: sourceRevision.contentSha256, sourceId: source.id }).from(sourceRevision)
        .innerJoin(source, eq(source.id, sourceRevision.sourceId))
        .where(and(eq(source.workspaceId, state.batch.workspaceId), inArray(sourceRevision.contentSha256, shas)));
      for (const r of rows) sameText.set(r.sha, r.sourceId);
    }
    const rows = pending.map(p => {
      if (p.parsed) {
        const found = states.get(p.parsed.originKey);
        return { ...p.row, existingState: found?.state ?? 'new', existingSourceId: found?.sourceId ?? null };
      }
      const sourceId = sameText.get(p.contentSha!);
      return { ...p.row, existingState: sourceId ? 'unchanged' : 'new', existingSourceId: sourceId ?? null };
    });
    await this.db.orm.insert(importItem).values(rows);
    await run.progress(state.conversations + state.documents, null, `Read ${state.conversations} conversations and ${state.documents} documents`);
    if (await run.cancelled()) throw new JobCancelled();
  }

  // ----- items ---------------------------------------------------------------------------------------

  private where(batchId: string, filter: Filter): SQL | undefined {
    const conditions: Array<SQL | undefined> = [eq(importItem.batchId, batchId)];
    if (filter.q) {
      const like = `%${filter.q.replace(/[\\%_]/g, c => `\\${c}`)}%`;
      conditions.push(or(ilike(importItem.title, like), ilike(importItem.preview, like)));
    }
    if (filter.project) conditions.push(filter.project === 'none' ? isNull(importItem.projectId) : eq(importItem.projectId, filter.project));
    if (filter.from) conditions.push(gte(importItem.sourceCreatedAt, new Date(`${filter.from}T00:00:00.000Z`)));
    if (filter.to) conditions.push(lt(importItem.sourceCreatedAt, new Date(new Date(`${filter.to}T00:00:00.000Z`).getTime() + 86_400_000)));
    if (filter.decision) conditions.push(eq(importItem.decision, filter.decision));
    if (filter.state) conditions.push(eq(importItem.existingState, filter.state));
    if (filter.kind) conditions.push(eq(importItem.kind, filter.kind));
    if (filter.importStatus) conditions.push(eq(importItem.importStatus, filter.importStatus));
    return and(...conditions);
  }

  async listItems(ctx: RequestContext, batchId: string, query: z.output<typeof ListImportItemsQuery>): Promise<ImportItemList> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    const where = this.where(batch.id, query);
    const [rows, total] = await Promise.all([
      this.db.orm.select().from(importItem).where(where).orderBy(asc(importItem.position)).limit(query.limit).offset(query.offset),
      this.db.orm.select({ n: count() }).from(importItem).where(where),
    ]);
    return { items: rows.map(toItemView), total: Number(total[0]?.n ?? 0) };
  }

  private async findItem(batchId: string, itemId: string): Promise<ItemRow> {
    const row = (await this.db.orm.select().from(importItem).where(and(eq(importItem.id, itemId), eq(importItem.batchId, batchId))))[0];
    if (!row) throw notFound('Import item');
    return row;
  }

  /** An item read before it is imported: its exact text, laid out as the reading view lays out a source. */
  async preview(ctx: RequestContext, batchId: string, itemId: string): Promise<ImportItemPreview> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    const item = await this.findItem(batch.id, itemId);
    const bytes = await this.storage.get(item.storageKey);
    if (!bytes) throw notFound('Stored item');
    const raw = Buffer.from(bytes).toString('utf8');
    if (item.kind === 'document') return { item: toItemView(item), text: raw, layout: readingLayout(raw) };
    const read = readConversation(JSON.parse(raw), item.position);
    if (!read.ok) throw badRequest('item_unreadable', read.reason);
    const text = renderConversation(read.parsed).content;
    return { item: toItemView(item), text, layout: readingLayout(text, { importedFrom: IMPORTED_FROM[read.provider] }) };
  }

  /** Marks items "bring in", "skip", "later" or undecided: the listed ones, or every one matching a filter. */
  async decide(ctx: RequestContext, batchId: string, input: DecideImportItemsRequest): Promise<{ changed: number }> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    if (batch.status !== 'ready') throw conflict('batch_not_ready', 'The batch is still being read');
    const where = input.itemIds ? and(eq(importItem.batchId, batch.id), inArray(importItem.id, input.itemIds)) : this.where(batch.id, input.filter!);
    const changed = await this.db.orm.update(importItem).set({
      decision: input.decision, decidedAt: input.decision === 'undecided' ? null : new Date(), decidedByActorId: input.decision === 'undecided' ? null : ctx.actor.id,
    }).where(where).returning({ id: importItem.id });
    return { changed: changed.length };
  }

  // ----- importing (job) ------------------------------------------------------------------------------

  /**
   * ADR-0015 §5: export projects become POII projects when the owner accepts them. Each accepted one gets a rule
   * (ADR-0015 §6): the batch's items from it that are in POII, and every source from it, are filed there by that rule,
   * and so is whatever arrives from it later. Undoing the rule takes them out again.
   */
  async acceptProjects(ctx: RequestContext, batchId: string, input: AcceptExportProjectsRequest): Promise<AcceptExportProjectsResponse> {
    requireCapability(ctx.actor, 'confirm');
    const batch = await this.findBatch(ctx, batchId);
    if (batch.status !== 'ready') throw conflict('batch_not_ready', 'The batch is still being read');
    const found = await this.db.orm.selectDistinct({ id: importItem.projectId, provider: importItem.provider }).from(importItem)
      .where(and(eq(importItem.batchId, batch.id), inArray(importItem.projectId, input.accept.map(a => a.exportProjectId)), isNotNull(importItem.provider)));
    const providerOf = new Map(found.map(f => [f.id!, f.provider as ConversationProvider]));
    const unknown = input.accept.filter(a => !providerOf.has(a.exportProjectId)).map(a => a.exportProjectId);
    if (unknown.length) throw badRequest('unknown_export_project', 'This batch has no such export project', { exportProjectIds: unknown });
    const out: AcceptExportProjectsResponse = { projects: [], filed: 0 };
    for (const a of input.accept) {
      const provider = providerOf.get(a.exportProjectId)!;
      const name = (batch.projects[a.exportProjectId] ?? `${provider === 'chatgpt' ? 'ChatGPT' : 'Claude'} project ${a.exportProjectId}`).trim().slice(0, 200)
        || `${provider} project`;
      const { project: proj, created } = await this.organise.adoptExternal(ctx, { provider, id: a.exportProjectId }, name, a.projectId);
      out.projects.push({ exportProjectId: a.exportProjectId, projectId: proj.id, name: proj.name, created });
      const rule = await this.rules.forExportProject(ctx, { provider, id: a.exportProjectId }, proj, name);
      // The batch's items from it that are in POII: imported now, or already there when the batch was read.
      const inPoii = await this.db.orm.select({ imported: importItem.sourceId, existing: importItem.existingSourceId }).from(importItem).where(and(
        eq(importItem.batchId, batch.id), eq(importItem.projectId, a.exportProjectId), eq(importItem.provider, provider),
      ));
      const ids = inPoii.flatMap(i => [i.imported, i.existing]).filter((id): id is string => !!id);
      out.filed += (await this.rules.runWith(ctx, rule, ids)).filed;
    }
    await this.db.orm.transaction(tx => audit(tx, ctx, 'import_batch.projects_accepted', 'import_batch', batch.id, { projects: out.projects, filed: out.filed }));
    return out;
  }

  /** Starts importing the chosen items: by default every "bring in" item not imported yet. */
  async importBatch(ctx: RequestContext, batchId: string, input: ImportBatchItemsRequest): Promise<{ jobId: string; queued: number }> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    if (batch.status !== 'ready') throw conflict('batch_not_ready', 'The batch is still being read');
    return this.db.orm.transaction(async tx => {
      const candidates = await tx.select({ id: importItem.id }).from(importItem).where(and(
        eq(importItem.batchId, batch.id),
        input.itemIds ? inArray(importItem.id, input.itemIds) : eq(importItem.decision, 'bring_in'),
        inArray(importItem.importStatus, ['not_imported', 'failed']),
      )).for('update');
      if (!candidates.length) throw badRequest('nothing_to_import', 'No chosen item waits to be imported: mark items "bring in" first');
      const queued = await enqueueJob(tx, ctx, IMPORT_ITEMS, { batchId: batch.id, aiAllowed: input.aiAllowed }, { maxAttempts: 3 });
      await tx.update(importItem).set({ importStatus: 'queued', importJobId: queued.id, importError: null })
        .where(inArray(importItem.id, candidates.map(c => c.id)));
      await audit(tx, ctx, 'import_batch.import_started', 'import_batch', batch.id, { items: candidates.length, aiAllowed: input.aiAllowed, jobId: queued.id });
      return { jobId: queued.id, queued: candidates.length };
    });
  }

  private async importItems(run: JobRun): Promise<Record<string, unknown>> {
    const batchId = String(run.job.payload.batchId ?? '');
    const aiAllowed = run.job.payload.aiAllowed !== false;
    const batch = (await this.db.orm.select().from(importBatch).where(and(eq(importBatch.id, batchId), eq(importBatch.workspaceId, run.ctx.workspace.id))))[0];
    if (!batch) throw new JobFailed('batch_missing', 'The import batch no longer exists');
    const items = await this.db.orm.select().from(importItem)
      .where(and(eq(importItem.batchId, batch.id), eq(importItem.importJobId, run.job.id), eq(importItem.importStatus, 'queued'))).orderBy(asc(importItem.position));
    const tally = { imported: 0, failed: 0, unchanged: 0 };
    let done = 0;
    try {
      for (const item of items) {
        if (await run.cancelled()) throw new JobCancelled();
        try {
          const outcome = await this.importOne(run, item, aiAllowed);
          if (outcome.sourceId && item.projectId && item.provider) {
            await this.rules.applyForExportProject(run.ctx, { provider: item.provider as ConversationProvider, id: item.projectId }, outcome.sourceId);
          }
          await this.db.orm.update(importItem).set({
            importStatus: 'imported', sourceId: outcome.sourceId, importOutcome: outcome.outcome, importedAt: new Date(), importError: null,
          }).where(eq(importItem.id, item.id));
          tally.imported++;
          if (outcome.outcome === 'unchanged' || outcome.outcome === 'duplicate_content') tally.unchanged++;
        } catch (error) {
          if (error instanceof JobCancelled) throw error;
          // A refusal keeps its wording; an unexpected error says its class and code only: a failed source insert's
          // message holds the query with the item's whole text as a parameter.
          const message = jobFailure(error).message;
          await this.db.orm.update(importItem).set({ importStatus: 'failed', importError: message.slice(0, 2000) }).where(eq(importItem.id, item.id));
          tally.failed++;
        }
        done++;
        await run.progress(done, items.length, `Imported ${done} of ${items.length}`);
      }
    } catch (error) {
      if (error instanceof JobCancelled) {
        // What was not imported yet goes back to waiting.
        await this.db.orm.update(importItem).set({ importStatus: 'not_imported', importJobId: null })
          .where(and(eq(importItem.importJobId, run.job.id), eq(importItem.importStatus, 'queued')));
      }
      throw error;
    }
    return { batchId: batch.id, ...tally };
  }

  private async importOne(run: JobRun, item: ItemRow, aiAllowed: boolean): Promise<{ sourceId: string | null; outcome: string }> {
    const bytes = await this.storage.get(item.storageKey);
    if (!bytes) throw new JobFailed('item_missing', 'The stored item is missing');
    const raw = Buffer.from(bytes).toString('utf8');
    if (item.kind === 'document') {
      const { view, created } = await this.sources.create(run.ctx, {
        title: item.title.slice(0, 500), kind: 'upload', content: raw, mediaType: /\.(md|markdown)$/i.test(item.fileName ?? '') ? 'text/markdown' : 'text/plain',
        ...(item.fileName ? { fileName: item.fileName.slice(0, 500) } : {}), origin: { importBatchId: item.batchId, importItemId: item.id }, aiAllowed,
      });
      return { sourceId: view.id, outcome: created ? 'created' : 'duplicate_content' };
    }
    const read = readConversation(JSON.parse(raw), item.position);
    if (!read.ok) throw new JobFailed('not_a_conversation', read.reason);
    // ADR-0023 §8: the item's bytes are the conversation's bytes in the upload, kept as the source's raw original. An
    // item read before byte ranges were recorded was stored as decoded text: its bytes equal the upload's unless the
    // decoder replaced something, so one holding U+FFFD is not kept from here (the backfill reads the upload itself).
    const stored = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ranged = item.uploadSha256 !== null && item.rawByteStart !== null && item.rawByteEnd !== null;
    const exact = ranged || !stored.includes(REPLACEMENT_CHARACTER);
    const [result] = await this.imports.importParsed(run.ctx, read.provider, [read.parsed], {
      aiAllowed, ...(item.fileName ? { fileName: item.fileName } : {}),
      ...(exact ? {
        raw: new Map([[read.parsed.originKey, {
          bytes: stored,
          upload: ranged ? { sha256: item.uploadSha256!, member: item.uploadMember, byteStart: item.rawByteStart!, byteEnd: item.rawByteEnd! } : null,
        }]]),
      } : {}),
    });
    return { sourceId: result!.sourceId, outcome: result!.outcome };
  }

  // ----- review queue --------------------------------------------------------------------------------

  async review(ctx: RequestContext, batchId: string): Promise<ImportReviewView> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    const imported = and(eq(importItem.batchId, batch.id), eq(importItem.importStatus, 'imported'), isNotNull(importItem.sourceId));
    const totals = (await this.db.orm.select({
      total: count(), reviewed: sql<number>`count(*) filter (where ${importItem.reviewedAt} is not null)`,
    }).from(importItem).where(imported))[0]!;
    const next = (await this.db.orm.select().from(importItem).where(and(imported, isNull(importItem.reviewedAt))).orderBy(asc(importItem.position)).limit(1))[0];
    return { total: Number(totals.total), reviewed: Number(totals.reviewed), next: next ? toItemView(next) : null };
  }

  async markReviewed(ctx: RequestContext, batchId: string, itemId: string): Promise<ImportReviewView> {
    requireCapability(ctx.actor, 'propose');
    const batch = await this.findBatch(ctx, batchId);
    const item = await this.findItem(batch.id, itemId);
    if (item.importStatus !== 'imported') throw conflict('item_not_imported', 'Only an imported item can be marked reviewed');
    await this.db.orm.update(importItem).set({ reviewedAt: new Date() }).where(eq(importItem.id, item.id));
    return this.review(ctx, batchId);
  }
}
