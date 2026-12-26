import { Inject, Injectable } from '@nestjs/common';
import type {
  AddRevisionRequest, ArrivalOutcome, CreateSourceRequest, DeleteSourceRequest, FileBroughtIn, ListSourcesQuery, Locator, ReadingElsewhere, ReadingMark,
  ReadingPageQuery, ReadingPageView, ReadingPart, ReadingQuery, ReadingView, RecordSummary, RevisionMeta, RevisionOriginal, RevisionView, SourceArrivalView, SourceDetail, SourceView, UpdateSourceRequest,
} from '@poii/contracts';
import { MAX_SPAN_CHARS, type SourceSpanQuery, type SourceSpanView, type WithheldRecord } from '@poii/contracts';
import type { FileReadAgain, ReadAgainOutcome } from '@poii/contracts'; // ADR-0025 §5
import { endSourceConsents } from '../../ai/consent.js';
import { assertSourceReadableByAi, recordsForAi, splitsSurrogatePair } from '../../ai/disclosure.js';
import { forgetResultsOfSource } from '../../ai/result-cache.js';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { audit } from '../../common/audit.js';
import { unexpectedFailure } from '../../common/background-failure.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { loadRevisionMap } from '../../common/revision-maps.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { newId, sha256Hex } from '../../common/util.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Db } from '../../db/client.js';
import {
  chat, importBatch, record, recordEvidence, source, sourceArrival, sourceRevision, sourceRevisionPart, sourceTombstone, upload,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { computeLocator, DELETED_EXCERPT, reanchor } from '../../domain/locator.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { crossesSheets, placeOf, type MapPart } from '../../domain/place.js'; // ADR-0025 §3
import { passageContext, type PassageContext } from '../../domain/passage-context.js';
import { readingLayout } from '../../domain/reading-layout.js';
import { readingPage } from '../../domain/reading-page.js';
import { countLines } from '../../domain/text.js';
import type { Extraction, ExtractorInfo } from '../../file-reading/extractor.js'; // ADR-0025
import type { StoragePort } from '../../ports/storage.js';
import { originalKey as uploadOriginalKey } from '../uploads/uploads.service.js'; // ADR-0025 §7, deletion
import { CHAT_ORIGIN_KEY_PREFIX } from '../chats/chat-text.js'; // ADR-0020 Ask POII
import { changeRecord, keepNeverSendFlags, toSummaries } from '../records/records.repository.js';
import { writePassages } from './passages.js';
import { OriginalsService } from './originals.service.js'; // ADR-0023 §8
import { findSource, revisionMetaColumns, revisionPartsOf, revisionsOf, toRevisionMeta, toSourceViews } from './sources.repository.js';

type CreateSource = z.output<typeof CreateSourceRequest>;
type AddRevision = z.output<typeof AddRevisionRequest>;
type UpdateSource = z.output<typeof UpdateSourceRequest>;
type DeleteSource = z.output<typeof DeleteSourceRequest>;
type ListSources = z.output<typeof ListSourcesQuery>;

/** `?title=`: every word of it in the source's title, case ignored, LIKE's own characters taken literally. */
function titleHolds(title: string | undefined) {
  const words = (title ?? '').toLowerCase().split(/\s+/).filter(Boolean).map(w => `%${w.replace(/[\\%_]/g, m => `\\${m}`)}%`);
  return words.length ? and(...words.map(w => sql`lower(${source.title}) like ${w}`)) : undefined;
}
type ReadingOptions = z.output<typeof ReadingQuery>;

export const revisionStorageKey = (sourceId: string, revisionId: string) => `sources/${sourceId}/${revisionId}`;

/**
 * ADR-0023 §8: a revision whose text was made again from the held original of the revision before it, by the importer
 * this POII runs now (RevisionFromOriginalService). It names the same stored object as that revision; no copy of its
 * text is stored.
 */
export interface RevisionFromHeldOriginal {
  /** The revision whose original it was made from: it must still be the current one. */
  fromRevisionId: string;
  storageKey: string;
  original: RevisionOriginal;
  originalFrom: Record<string, unknown> | null;
  textMadeBy: { name: string; version: number };
  previousTextMadeBy: { name: string; version: number };
  jobId: string;
}

/** ADR-0025: one arrival of a file's bytes, from a completed upload or, through the import library, from inside one. */
export interface FileArrival {
  /** Null: a new source. Otherwise the source the file is a new revision of. */
  sourceId: string | null;
  /**
   * The upload whose bytes are exactly this file, named on the arrival so that deleting the source removes it too
   * (ADR-0025 §7). Null for a file read from inside an archive: the archive is not a copy of the file, and the import
   * library keeps it while its batch lists it.
   */
  uploadId: string | null;
  /**
   * ADR-0025 §9: a file brought in from the import library. Its batch and item, and where its bytes sat: the upload's
   * SHA-256 and the archive member (null when the upload is the file itself).
   */
  library?: { importBatchId: string; importItemId: string; uploadSha256: string | null; member: string | null } | null;
  fileName: string;
  /** The title asked for (a new source); the file's name when null. */
  title: string | null;
  aiAllowed: boolean;
  originalSha256: string;
  originalByteLength: number;
}

/** ADR-0025 §2: a file to store, with its original already in the source's folder and what reading it gave. */
export interface StoreFile extends FileArrival {
  /** For a new source: its id, chosen before its original was copied into its folder. */
  newSourceId: string;
  note: string | null;
  original: { storageKey: string; mediaType: string };
  extractor: ExtractorInfo;
  extraction: Extraction;
  /**
   * ADR-0024 §6: a new source that is a file attached in this chat of "Work with a model" (its origin says so, as a
   * text attachment's does). Never set for a new revision.
   */
  attachedInChat?: string | null;
}

export interface StoredFile {
  sourceId: string;
  /** The source's type as recognised (for a duplicate, the existing source's). */
  mediaType: string;
  revisionId: string | null;
  outcome: ArrivalOutcome;
  deduplicated: boolean;
  neverSendTightened: boolean;
  created: boolean;
  reanchored?: { exact: number; moved: number; lost: number };
  /**
   * ADR-0025 §6 level 1: for the same bytes again (`deduplicated`), how much of the revision they already are was read.
   * Unset when the file was stored here: the job knows its reading from the extraction.
   */
  reading?: FileBroughtIn['reading'];
}

/** ADR-0020 §1: a chat's text is added only by Ask POII. */
const sourceIsChat = () => conflict('source_is_chat', 'This source is an Ask POII chat; only Ask POII adds text to it');
/**
 * ADR-0025 §5: a source that is a file takes a new version of the file (POST /v1/sources/:id/files), never text: its
 * text is only ever what was read from its original. The mirror of `source_not_a_file` on the files route.
 */
const sourceIsAFile = () =>
  conflict('source_is_a_file', 'This source is a file; bring in its new version as a file, or add the text as a source of its own');

/** A file of the workspace that the same bytes already are: its source, the revision, and how much of it was read. */
type FileMatch = { row: SourceRow; revisionId: string; reading: FileBroughtIn['reading'] };

type FileReadingOf = NonNullable<FileBroughtIn['reading']>;
/** How much of a revision of a file was read, as a bring-in result says it; null for a revision that is not a file. */
const readingOf = (r: { readState: FileReadingOf['state'] | null; readReason: FileReadingOf['reason'] }): FileBroughtIn['reading'] =>
  r.readState ? { state: r.readState, reason: r.readReason } : null;

/**
 * ADR-0020 §8: the chat whose source this is, locked, or null for any other source. Every write to a chat locks its chat
 * row before its source, as Ask POII does when it answers a turn, so the two never wait on each other in turn.
 */
async function lockChat(tx: Exec, workspaceId: string, sourceId: string) {
  return (await tx.select({ sourceId: chat.sourceId, aiAllowedRequested: chat.aiAllowedRequested }).from(chat)
    .where(and(eq(chat.sourceId, sourceId), eq(chat.workspaceId, workspaceId))).for('update'))[0] ?? null;
}

function assertStorableText(content: string) {
  if (content.includes('\u0000')) throw badRequest('invalid_content', 'Content may not contain NUL characters');
}

/** ADR-0025 §2: a file revision's held original, as its columns name it. */
interface FileOriginal {
  storageKey: string;
  sha256: string;
  byteLength: number;
  mediaType: string;
  /** Where the bytes came from (`{ uploadId, uploadSha256 }` for a file brought in). Ids and hashes only. */
  from: Record<string, unknown>;
  /** The name the file arrived under; data, never instructions. */
  fileName: string | null;
}

/** ADR-0025 §2: the columns of a file's revision: its text layer, its original and how the text was made from it. */
function fileRevisionValues(
  ctx: RequestContext, ids: { sourceId: string; revisionId: string; revisionNo: number }, note: string | null, original: FileOriginal,
  extractor: ExtractorInfo, ex: Extraction,
) {
  const text = ex.text;
  const libraries = { ...extractor.libraries };
  const leftOut = Object.fromEntries(Object.entries(ex.leftOut).filter(([, n]) => typeof n === 'number' && n > 0));
  return {
    id: ids.revisionId, sourceId: ids.sourceId, revisionNo: ids.revisionNo, contentText: text, contentSha256: sha256Hex(text),
    byteLength: Buffer.byteLength(text, 'utf8'), lineCount: countLines(text), storageKey: original.storageKey, note,
    createdByActorId: ctx.actor.id, normalisedSha256: normalisedSha256(text),
    originalSha256: original.sha256, originalByteLength: original.byteLength, originalMediaType: original.mediaType, originalFrom: original.from,
    textMadeBy: extractor.name, textMadeByVersion: extractor.version, textMadeWith: Object.keys(libraries).length ? libraries : null,
    readState: ex.state, readReason: ex.reason, readLimit: ex.reason === 'too_large' ? ex.limit : null,
    readLeftOut: Object.keys(leftOut).length ? leftOut : null, originalFileName: original.fileName ? original.fileName.slice(0, 500) || null : null,
  };
}

/** ADR-0025 §3: writes a file revision's map, once, with its revision. */
async function writeFileParts(tx: Exec, ctx: RequestContext, revisionId: string, parts: Extraction['parts']): Promise<void> {
  const rows = parts.map((p, ordinal) => ({
    id: newId(), workspaceId: ctx.workspace.id, revisionId, ordinal, kind: p.kind, number: p.number, name: p.name, level: p.level,
    hidden: p.hidden, startChar: p.start, endChar: p.end, state: p.state, lineRuns: p.lineRuns ? p.lineRuns.map(r => [...r] as [number, number, number]) : null,
    createdByActorId: ctx.actor.id,
  }));
  for (let i = 0; i < rows.length; i += 500) await tx.insert(sourceRevisionPart).values(rows.slice(i, i + 500));
}

/** ADR-0025 §3: a reading's map, as a place is worked out from it. */
function mapOfParts(parts: Extraction['parts']): MapPart[] {
  return parts.map(p => ({ kind: p.kind, number: p.number, name: p.name, startChar: p.start, endChar: p.end, state: p.state, lineRuns: p.lineRuns }));
}

/** ADR-0025 §7: what an audit event says about a file: hashes, sizes, type and state; never its name or its text. */
function fileAuditOf(original: Pick<FileOriginal, 'sha256' | 'byteLength' | 'mediaType'>, extractor: ExtractorInfo, ex: Extraction) {
  return {
    originalSha256: original.sha256, originalByteLength: original.byteLength, mediaType: original.mediaType,
    readState: ex.state, readReason: ex.reason, textMadeBy: extractor.name, textMadeByVersion: extractor.version, parts: ex.parts.length,
  };
}

/** ADR-0025 §5: one row of a map, compared field by field (the map a reading gives against the one a revision holds). */
const partKey = (p: { kind: string; number: number; name: string | null; level: number | null; hidden: boolean; start: number; end: number; state: string; lineRuns: ReadonlyArray<readonly number[]> | null }) =>
  JSON.stringify([p.kind, p.number, p.name, p.level, p.hidden, p.start, p.end, p.state, p.lineRuns]);

/** ADR-0025 §5: reading a file's original again, as the read-again job hands it over to be stored. */
export interface ReadAgain {
  sourceId: string;
  /** The revision whose original was read; only that revision, still the current one, is compared and followed. */
  readRevisionId: string;
  /** The original's type as recognised this time (the extractor's answer stands over the first bytes'). */
  mediaType: string;
  extractor: ExtractorInfo;
  extraction: Extraction;
  /** The owner's run over every file this reading belongs to; null for one file. */
  runJobId: string | null;
}

@Injectable()
export class SourcesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(OriginalsService) private readonly originals: OriginalsService,
  ) {}

  /**
   * Creates a source, or returns the existing one for the same origin key or content hash. Every call is recorded as
   * an arrival (ADR-0015 §6). The strictest never-send setting wins: content that arrives marked never-send makes an
   * existing allowed source never-send, with every record quoting it; an allowed arrival never loosens a never-send
   * source. Tightening needs only the `propose` capability, because it can only withhold more from AI.
   */
  async create(ctx: RequestContext, input: CreateSource): Promise<{ view: SourceView; created: boolean; arrivalId: string }> {
    requireCapability(ctx.actor, 'propose');
    assertStorableText(input.content);
    // ADR-0020 §1: only Ask POII creates a chat or adds text to one; its origin key is Ask POII's own.
    if (input.originKey?.startsWith(CHAT_ORIGIN_KEY_PREFIX)) throw sourceIsChat();
    const sha = sha256Hex(input.content);
    const bytes = Buffer.from(input.content, 'utf8');
    let storedKey: string | null = null;
    const arrival = (sourceId: string, revisionId: string | null, outcome: ArrivalOutcome, neverSendTightened: boolean) => ({
      id: newId(), workspaceId: ctx.workspace.id, sourceId, revisionId, outcome, actorId: ctx.actor.id, requestId: ctx.requestId ?? null,
      kind: input.kind, title: input.title, fileName: input.fileName ?? null, originKey: input.originKey ?? null, origin: input.origin,
      contentSha256: sha, byteLength: bytes.byteLength, aiAllowedRequested: input.aiAllowed, neverSendTightened,
    });
    let result: { row: SourceRow; created: boolean; tightened: boolean; arrivalId: string };
    try {
      result = await this.db.orm.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.sources:${ctx.workspace.id}`}))`);
        const existing = await this.findDuplicate(tx, ctx.workspace.id, input.originKey ?? null, sha);
        if (existing) {
          const outcome: ArrivalOutcome = input.originKey && existing.originKey === input.originKey ? 'same_origin' : 'same_content';
          const sameRevision = (await tx.select({ id: sourceRevision.id }).from(sourceRevision)
            .where(and(eq(sourceRevision.sourceId, existing.id), eq(sourceRevision.contentSha256, sha))))[0];
          const tighten = !input.aiAllowed && existing.aiAllowed;
          const row = tighten ? await this.tightenNeverSend(tx, ctx, existing.id) : existing;
          const arrivalId = (await tx.insert(sourceArrival).values(arrival(existing.id, sameRevision?.id ?? null, outcome, tighten))
            .returning({ id: sourceArrival.id }))[0]!.id;
          if (tighten) {
            await audit(tx, ctx, 'source.updated', 'source', existing.id, { changes: { aiAllowed: false }, cause: 'never_send_arrival', arrivalId });
          }
          return { row, created: false, tightened: tighten, arrivalId };
        }
        const sourceId = newId();
        const revisionId = newId();
        const key = revisionStorageKey(sourceId, revisionId);
        const origin = { ...input.origin, ...(input.fileName ? { fileName: input.fileName } : {}) };
        const row = (await tx.insert(source).values({
          id: sourceId, workspaceId: ctx.workspace.id, title: input.title, kind: input.kind, mediaType: input.mediaType,
          origin, originKey: input.originKey ?? null, aiAllowed: input.aiAllowed, createdByActorId: ctx.actor.id,
        }).returning())[0]!;
        await tx.insert(sourceRevision).values({
          id: revisionId, sourceId, revisionNo: 1, contentText: input.content, contentSha256: sha, byteLength: bytes.byteLength,
          lineCount: countLines(input.content), storageKey: key, createdByActorId: ctx.actor.id,
          normalisedSha256: normalisedSha256(input.content),
        });
        // ADR-0015 §8: searchable and recognisable from the moment it exists.
        await writePassages(tx, {
          id: revisionId, sourceId, workspaceId: ctx.workspace.id, contentText: input.content, origin, title: input.title, createdByActorId: ctx.actor.id,
        });
        // ADR-0020 §8: the passages of a never-send source are never-send passages from now on; a chat answer whose
        // request held a message pasting one of them is withheld.
        if (!input.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [sourceId] });
        const arrivalId = (await tx.insert(sourceArrival).values(arrival(sourceId, revisionId, 'created', false))
          .returning({ id: sourceArrival.id }))[0]!.id;
        await this.storage.put(key, bytes);
        storedKey = key;
        await audit(tx, ctx, 'source.created', 'source', sourceId, {
          kind: input.kind, contentSha256: sha, byteLength: bytes.byteLength, aiAllowed: input.aiAllowed, originKey: input.originKey ?? null,
        });
        return { row, created: true, tightened: false, arrivalId };
      });
    } catch (error) {
      // Nothing was committed: the stored bytes go too.
      if (storedKey) await this.storage.delete(storedKey).catch(() => undefined);
      throw error;
    }
    if (result.created) {
      const [view] = await toSourceViews(this.db.orm, [await this.afterCreated(ctx, result.row)]);
      return { view: view!, created: true, arrivalId: result.arrivalId };
    }
    const [view] = await toSourceViews(this.db.orm, [result.row]);
    return {
      view: { ...view!, deduplicated: true, ...(result.tightened ? { neverSendTightened: true } : {}) },
      created: false,
      arrivalId: result.arrivalId,
    };
  }

  private readonly createdListeners: Array<(ctx: RequestContext, sourceId: string) => Promise<void>> = [];

  /**
   * ADR-0015 §6: `listener` runs once a new source is committed (never for a duplicate or a restore). Organising rules
   * use it. A listener that fails is audited and does not undo the source.
   */
  onCreated(listener: (ctx: RequestContext, sourceId: string) => Promise<void>): void {
    this.createdListeners.push(listener);
  }

  /** Runs the listeners on a new source (ADR-0026: also a saved chat, whose source the capture service makes). */
  async afterCreated(ctx: RequestContext, row: SourceRow): Promise<SourceRow> {
    if (!this.createdListeners.length) return row;
    for (const listener of this.createdListeners) {
      try {
        await listener(ctx, row.id);
      } catch (error) {
        // A refusal keeps its words; an unexpected error says its class and code only. Its message can hold a query and
        // its parameters, here the identifiers recognition found in the text, and an audit row is read by people.
        const message = (error instanceof AppError ? error.message : unexpectedFailure(error)).slice(0, 500);
        await audit(this.db.orm, ctx, 'source.after_create_failed', 'source', row.id, { message }).catch(() => undefined);
      }
    }
    // A rule may have filed it in a never-send project.
    return (await this.db.orm.select().from(source).where(eq(source.id, row.id)))[0] ?? row;
  }

  /**
   * ADR-0015 §5 and §6: a policy that only tightens, such as a project marked "never send to AI", makes each listed
   * source never-send (with every record quoting it). Sources already never-send are left as they are. Audited with
   * its cause. Returns how many changed. Never loosens anything.
   */
  async tightenForPolicy(tx: Exec, ctx: RequestContext, sourceIds: string[], cause: Record<string, unknown>): Promise<number> {
    if (!sourceIds.length) return 0;
    // ADR-0020 §8: a chat is allowed by its person's own flag; its kept flag can be false for a withheld answer alone.
    const allowed = await tx.select({ id: source.id }).from(source).leftJoin(chat, eq(chat.sourceId, source.id))
      .where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, sourceIds),
        sql`CASE WHEN ${source.kind} = 'chat' AND ${chat.sourceId} IS NOT NULL THEN ${chat.aiAllowedRequested} ELSE ${source.aiAllowed} END`));
    for (const { id } of allowed) {
      await this.tightenNeverSend(tx, ctx, id);
      await audit(tx, ctx, 'source.updated', 'source', id, { changes: { aiAllowed: false }, ...cause });
    }
    return allowed.length;
  }

  /**
   * Makes a source never-send and recomputes every record that quotes it (records keep their own copy of the flag).
   * ADR-0019 §8: every AI consent on the source ends in the same transaction (`never_send`); a never-send arrival and
   * tightenForPolicy (a never-send project, filing into one) both come through here. ADR-0018 §6: so does every stored
   * AI result made from or used for its text, and (through keepNeverSendFlags) every one that used a record quoting it.
   * ADR-0020 §8: for an Ask POII chat the policy writes the person's own flag (`chat.ai_allowed_requested`), its kept
   * flag follows, and its consents (subject `source` or `chat`) end; so do the answers of chats that used it.
   */
  private async tightenNeverSend(tx: Exec, ctx: RequestContext, sourceId: string): Promise<SourceRow> {
    if (await lockChat(tx, ctx.workspace.id, sourceId)) {
      await tx.update(chat).set({ aiAllowedRequested: false, updatedAt: new Date() }).where(eq(chat.sourceId, sourceId));
      await keepNeverSendFlags(tx, { chatIds: [sourceId], sourceIds: [sourceId] });
    } else {
      await tx.update(source).set({ aiAllowed: false }).where(and(eq(source.id, sourceId), eq(source.workspaceId, ctx.workspace.id)));
      await keepNeverSendFlags(tx, { recordIds: await this.recordIdsCiting(tx, sourceId), sourceIds: [sourceId] });
    }
    await endSourceConsents(tx, ctx, sourceId, 'never_send');
    await forgetResultsOfSource(tx, ctx.workspace.id, sourceId);
    return (await tx.select().from(source).where(eq(source.id, sourceId)))[0]!;
  }

  /** ADR-0015 §6: every arrival of content for one source, oldest first. */
  async arrivals(ctx: RequestContext, id: string, ai = false): Promise<SourceArrivalView[]> {
    requireCapability(ctx.actor, 'read');
    const src = await findSource(this.db.orm, ctx.workspace.id, id);
    if (ai) assertSourceReadableByAi(src);
    const rows = await this.db.orm.select().from(sourceArrival)
      .where(and(eq(sourceArrival.sourceId, id), eq(sourceArrival.workspaceId, ctx.workspace.id)))
      .orderBy(asc(sourceArrival.arrivedAt), asc(sourceArrival.id));
    return rows.map(({ workspaceId: _w, requestId: _r, arrivedAt, ...rest }) => ({ ...rest, arrivedAt: arrivedAt.toISOString() }));
  }

  /**
   * ADR-0020 §1: the duplicate check never matches an Ask POII chat, so a paste that equals a chat's text becomes its own
   * source (and a never-send arrival cannot reach a chat's flag this way). A chat's origin key is refused before this.
   * ADR-0025 §6: nor a file that is not text, which is identified by its original and never by its text, so a paste of
   * the same words is a source of its own ("same text, another file" is level 2, shown and never merged).
   */
  private async findDuplicate(exec: Exec, workspaceId: string, originKey: string | null, sha: string): Promise<SourceRow | null> {
    if (originKey) {
      const byKey = (await exec.select().from(source).where(and(eq(source.workspaceId, workspaceId), eq(source.originKey, originKey))))[0];
      if (byKey?.kind === 'chat') throw sourceIsChat();
      if (byKey) return byKey;
    }
    const byHash = (await exec.select({ s: source }).from(source)
      .innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id))
      .where(and(eq(source.workspaceId, workspaceId), eq(sourceRevision.contentSha256, sha), ne(source.kind, 'chat'), isNull(sourceRevision.readState)))
      .orderBy(source.createdAt).limit(1))[0];
    return byHash?.s ?? null;
  }

  /** `ai` (#18, X-POII-AI-Context): never-send sources are left out (countNeverSend gives how many). */
  async list(ctx: RequestContext, query: ListSources, ai = false): Promise<SourceView[]> {
    requireCapability(ctx.actor, 'read');
    const archived = query.archived === 'true' ? isNotNull(source.archivedAt) : query.archived === 'false' ? isNull(source.archivedAt) : undefined;
    const titled = titleHolds(query.title);
    const rows = await this.db.orm.select().from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), archived, ai ? eq(source.aiAllowed, true) : undefined, query.ids ? inArray(source.id, query.ids) : undefined, titled))
      .orderBy(desc(source.createdAt), desc(source.id)).limit(query.ids ? query.ids.length : query.limit).offset(query.ids ? 0 : query.offset);
    return toSourceViews(this.db.orm, rows);
  }

  /** #18: never-send sources matching the list filter (ignoring paging); the X-POII-Withheld count in AI context. */
  async countNeverSend(ctx: RequestContext, query: ListSources): Promise<number> {
    requireCapability(ctx.actor, 'read');
    const archived = query.archived === 'true' ? isNotNull(source.archivedAt) : query.archived === 'false' ? isNull(source.archivedAt) : undefined;
    const row = (await this.db.orm.select({ n: count() }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), archived, eq(source.aiAllowed, false), query.ids ? inArray(source.id, query.ids) : undefined, titleHolds(query.title))))[0];
    return Number(row?.n ?? 0);
  }

  async get(ctx: RequestContext, id: string, ai = false): Promise<SourceDetail> {
    requireCapability(ctx.actor, 'read');
    const row = await findSource(this.db.orm, ctx.workspace.id, id);
    if (ai) assertSourceReadableByAi(row); // #18
    const [view] = await toSourceViews(this.db.orm, [row]);
    const revisions = await revisionsOf(this.db.orm, id);
    const current = revisions[revisions.length - 1]!;
    const text = (await this.db.orm.select({ contentText: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, current.id)))[0]!;
    return {
      ...view!,
      revisions: revisions.map(toRevisionMeta),
      currentRevision: { ...toRevisionMeta(current), contentText: text.contentText },
      // ADR-0023 §8: whether the raw export this conversation was read from is held.
      rawExport: await this.originals.describeRawExport(this.db.orm, row, current.id),
    };
  }

  /**
   * One passage where it sits: the words around it and, in a conversation, the message it is in (ChatEvidenceView). What
   * `reading` would show there, without sending the whole text. For a person only; null when the source or the place is gone.
   */
  async passageAround(ctx: RequestContext, at: { sourceId: string; revisionId: string; startChar: number; endChar: number }): Promise<(PassageContext & { sourceTitle: string }) | null> {
    requireCapability(ctx.actor, 'read');
    const row = (await this.db.orm.select({ title: source.title, origin: source.origin, text: sourceRevision.contentText, readState: sourceRevision.readState })
      .from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
      .where(and(eq(sourceRevision.id, at.revisionId), eq(source.id, at.sourceId), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (!row) return null;
    const parts = row.readState === null ? undefined : await revisionPartsOf(this.db.orm, ctx.workspace.id, at.revisionId);
    const context = passageContext(row.text, readingLayout(row.text, row.origin, parts).blocks, at.startChar, at.endChar);
    return context && { ...context, sourceTitle: row.title };
  }

  /**
   * ADR-0015 §3: one revision laid out for reading (a conversation or a document), with every record that quotes it
   * marked where it sits, and the records quoting this source elsewhere (an older revision, or not found again).
   * `ai` (#18): a never-send source is refused; records that may not go to AI are left out and counted (`withheld`).
   */
  async reading(ctx: RequestContext, id: string, query: ReadingOptions, ai = false): Promise<{ view: ReadingView; withheld: number }> {
    const { source: view, revision, text, origin, marks, elsewhere, parts, withheld } = await this.readingOf(ctx, id, query, ai);
    return {
      view: {
        source: view,
        revision: { ...revision, contentText: text },
        layout: readingLayout(text, origin, parts),
        marks,
        elsewhere,
        ...(parts ? { parts } : {}),
      },
      withheld,
    };
  }

  /** ADR-0025 §9: one page of the same reading, so a long source is never sent whole to show a page of it. */
  async readingPage(ctx: RequestContext, id: string, query: ReadingPageQuery, ai = false): Promise<{ view: ReadingPageView; withheld: number }> {
    const { source: view, revision, withheld, ...whole } = await this.readingOf(ctx, id, query, ai);
    return { view: { source: view, revision, ...readingPage({ ...whole, query }) }, withheld };
  }

  /** A revision's text, marks and map, read for `reading` and `readingPage`. */
  private async readingOf(ctx: RequestContext, id: string, query: { revisionId?: string }, ai: boolean): Promise<{
    source: SourceView; revision: RevisionMeta & { isCurrent: boolean }; text: string; origin: Record<string, unknown>;
    marks: ReadingMark[]; elsewhere: ReadingElsewhere[]; parts: ReadingPart[] | undefined; withheld: number;
  }> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const row = await findSource(exec, ctx.workspace.id, id);
    if (ai) assertSourceReadableByAi(row);
    const revisions = await revisionsOf(exec, id);
    const current = revisions[revisions.length - 1]!;
    const meta = query.revisionId ? revisions.find(r => r.id === query.revisionId) : current;
    if (!meta) throw notFound('Revision');
    const text = (await exec.select({ contentText: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, meta.id)))[0]!.contentText;
    const [view] = await toSourceViews(exec, [row]);
    const evidence = await exec.select().from(recordEvidence).where(eq(recordEvidence.sourceId, id));
    const recordIds = [...new Set(evidence.map(e => e.recordId))];
    const rows = recordIds.length
      ? await exec.select().from(record).where(and(eq(record.workspaceId, ctx.workspace.id), inArray(record.id, recordIds)))
      : [];
    const all = await toSummaries(exec, rows);
    const summaries = ai ? all.filter(s => s.aiAllowed) : all;
    const byId = new Map<string, RecordSummary>(summaries.map(s => [s.id, s]));
    const revisionNo = new Map(revisions.map(r => [r.id, r.revisionNo]));
    const marks: ReadingMark[] = [];
    const elsewhere: ReadingElsewhere[] = [];
    // ADR-0020 §1: evidence on a chat is not re-anchored when the chat grows; every later revision starts with the one it
    // was made on, byte for byte, so it shows there at the same characters.
    const shownHere = (evidenceRevisionId: string | null) => evidenceRevisionId === meta.id || (row.kind === 'chat' && evidenceRevisionId !== null
      && (revisionNo.get(evidenceRevisionId) ?? Number.POSITIVE_INFINITY) < meta.revisionNo);
    for (const e of evidence) {
      const summary = byId.get(e.recordId);
      if (!summary) continue;
      const locator = e.locator as unknown as Locator;
      if (shownHere(e.revisionId)) {
        marks.push({
          evidenceId: e.id, recordId: e.recordId, startChar: locator.startChar, endChar: locator.endChar, anchorResult: e.anchorResult,
          role: e.role, record: summary,
        });
      } else {
        elsewhere.push({
          evidenceId: e.id, recordId: e.recordId, revisionId: e.revisionId, revisionNo: e.revisionId ? revisionNo.get(e.revisionId) ?? null : null,
          anchorResult: e.anchorResult, excerpt: locator.excerpt, record: summary,
        });
      }
    }
    marks.sort((a, b) => a.startChar - b.startChar || a.endChar - b.endChar || a.evidenceId.localeCompare(b.evidenceId));
    elsewhere.sort((a, b) => (b.revisionNo ?? 0) - (a.revisionNo ?? 0) || a.evidenceId.localeCompare(b.evidenceId));
    // ADR-0025 §4: a file that is not text is read part by part; its map comes with it (a text revision has none, and
    // costs no query). Names in the map are text from the file, covered by the same never-send check as the text above.
    // Its layout is made from that map: its text is never read as Markdown or as a conversation.
    const parts: ReadingPart[] | undefined = meta.readState === null ? undefined : await revisionPartsOf(exec, ctx.workspace.id, meta.id);
    return {
      source: view!,
      revision: { ...toRevisionMeta(meta), isCurrent: meta.id === current.id },
      text,
      origin: row.origin,
      marks,
      elsewhere,
      parts,
      withheld: all.length - summaries.length,
    };
  }

  async getRevision(ctx: RequestContext, id: string, revisionId: string, ai = false): Promise<RevisionView> {
    requireCapability(ctx.actor, 'read');
    const src = await findSource(this.db.orm, ctx.workspace.id, id);
    if (ai) assertSourceReadableByAi(src); // #18
    const row = (await this.db.orm.select().from(sourceRevision)
      .where(and(eq(sourceRevision.id, revisionId), eq(sourceRevision.sourceId, id))))[0];
    if (!row) throw notFound('Revision');
    return { ...toRevisionMeta(row), contentText: row.contentText };
  }

  /** #18: [startChar, endChar) of one revision (UTF-16 offsets), with lines and hashes. */
  async getSpan(ctx: RequestContext, id: string, revisionId: string, query: SourceSpanQuery, ai = false): Promise<SourceSpanView> {
    requireCapability(ctx.actor, 'read');
    const src = await findSource(this.db.orm, ctx.workspace.id, id);
    if (ai) assertSourceReadableByAi(src);
    const row = (await this.db.orm.select().from(sourceRevision)
      .where(and(eq(sourceRevision.id, revisionId), eq(sourceRevision.sourceId, id))))[0];
    if (!row) throw notFound('Revision');
    const { startChar, endChar } = query;
    if (endChar - startChar > MAX_SPAN_CHARS) {
      throw badRequest('span_too_large', `At most ${MAX_SPAN_CHARS} characters can be read in one span`, {
        maxChars: MAX_SPAN_CHARS, spanChars: endChar - startChar,
      });
    }
    const locator = computeLocator(row.contentText, row.id, startChar, endChar);
    if (splitsSurrogatePair(row.contentText, startChar) || splitsSurrogatePair(row.contentText, endChar)) {
      throw badRequest('invalid_span', `Span ${startChar}-${endChar} splits a character (a UTF-16 surrogate pair); move the boundary by one`, {
        startChar, endChar,
      });
    }
    const newest = (await this.db.orm.select({ revisionNo: sourceRevision.revisionNo }).from(sourceRevision)
      .where(eq(sourceRevision.sourceId, id)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    // ADR-0025 §3: a span of a file names its place, as a locator of the same span would; a text source has none.
    const place = row.readState !== null ? placeOf(await loadRevisionMap(this.db.orm, row.id), row.contentText, startChar, endChar) : null;
    return {
      sourceId: src.id,
      sourceTitle: src.title,
      revisionId: row.id,
      revisionNo: row.revisionNo,
      isCurrentRevision: newest?.revisionNo === row.revisionNo,
      revisionContentSha256: row.contentSha256,
      startChar,
      endChar,
      startLine: locator.startLine,
      endLine: locator.endLine,
      text: row.contentText.slice(startChar, endChar),
      textSha256: locator.excerptSha256,
      ...(place ? { place } : {}),
    };
  }

  /**
   * Adds a revision (identical content is a no-op) and re-anchors every evidence locator on this source. Recorded as
   * an arrival (ADR-0015 §6), unless `arrivalId` names the arrival a caller already recorded for this content (the
   * conversation importer: create() matched the origin key, then the new content lands here); that arrival is updated.
   * `fromOriginal` (ADR-0023 §8): the text was made again from the current revision's held original; the new revision
   * names that original instead of storing a copy of its text, and the one audit event says so.
   */
  async addRevision(
    ctx: RequestContext, id: string, input: AddRevision, options: { arrivalId?: string; fromOriginal?: RevisionFromHeldOriginal } = {},
  ): Promise<{ meta: RevisionMeta; created: boolean }> {
    requireCapability(ctx.actor, 'propose');
    assertStorableText(input.content);
    const sha = sha256Hex(input.content);
    const bytes = Buffer.from(input.content, 'utf8');
    let storedKey: string | null = null;
    try {
      return await this.db.orm.transaction(async tx => {
        const src = await findSource(tx, ctx.workspace.id, id, true);
        // ADR-0020 §1: only Ask POII adds text to a chat, at its end and without re-anchoring (modules/chats).
        if (src.kind === 'chat') throw sourceIsChat();
        const revisions = await revisionsOf(tx, id);
        if (revisions.some(r => r.readState !== null)) throw sourceIsAFile();
        const current = revisions[revisions.length - 1]!;
        const made = options.fromOriginal;
        if (made && current.id !== made.fromRevisionId) {
          throw conflict('revision_changed', 'This source has a newer version than the one its readable copy was made from; nothing was changed', {
            revisionId: current.id, revisionNo: current.revisionNo,
          });
        }
        const recordArrival = async (revisionId: string, outcome: ArrivalOutcome) => {
          if (options.arrivalId) {
            await tx.update(sourceArrival).set({ revisionId, outcome })
              .where(and(eq(sourceArrival.id, options.arrivalId), eq(sourceArrival.sourceId, id)));
            return;
          }
          await tx.insert(sourceArrival).values({
            id: newId(), workspaceId: ctx.workspace.id, sourceId: id, revisionId, outcome, actorId: ctx.actor.id,
            requestId: ctx.requestId ?? null, kind: src.kind, title: src.title, fileName: null, originKey: src.originKey,
            origin: made ? { madeFromOriginal: made.original.sha256, textMadeBy: made.textMadeBy, fromRevisionId: made.fromRevisionId } : {},
            contentSha256: sha, byteLength: bytes.byteLength, aiAllowedRequested: src.aiAllowed,
          });
        };
        if (current.contentSha256 === sha) {
          await recordArrival(current.id, 'same_content');
          return { meta: toRevisionMeta(current), created: false };
        }
        const older = revisions.find(r => r.contentSha256 === sha);
        if (older) {
          throw conflict('revision_content_exists', `This content is already revision ${older.revisionNo} of the source`, {
            revisionId: older.id, revisionNo: older.revisionNo,
          });
        }
        const revisionId = newId();
        const key = revisionStorageKey(id, revisionId);
        const inserted = (await tx.insert(sourceRevision).values({
          id: revisionId, sourceId: id, revisionNo: current.revisionNo + 1, contentText: input.content, contentSha256: sha,
          byteLength: bytes.byteLength, lineCount: countLines(input.content), storageKey: made ? made.storageKey : key, note: input.note ?? null,
          createdByActorId: ctx.actor.id, normalisedSha256: normalisedSha256(input.content),
          // ADR-0023 §8: the same held original as the revision it was made from, and what made its text now.
          ...(made ? {
            originalSha256: made.original.sha256, originalByteLength: made.original.byteLength, originalMediaType: made.original.mediaType,
            originalFrom: made.originalFrom, textMadeBy: made.textMadeBy.name, textMadeByVersion: made.textMadeBy.version,
          } : {}),
        }).returning(revisionMetaColumns))[0]!;
        await writePassages(tx, {
          id: revisionId, sourceId: id, workspaceId: ctx.workspace.id, contentText: input.content, origin: src.origin, title: src.title,
          createdByActorId: ctx.actor.id,
        });
        // ADR-0020 §8: new passages of a never-send source are never-send passages (the message check of chats).
        if (!src.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [id] });
        await recordArrival(inserted.id, 'revision_added');
        // A revision made from a held original stores no copy of its text: its original is that object, already stored.
        if (!made) {
          await this.storage.put(key, bytes);
          storedKey = key;
        }
        const reanchored = await this.reanchorEvidence(tx, ctx, id, inserted.id, inserted.revisionNo, input.content);
        if (made) {
          await audit(tx, ctx, 'source.revision_from_original', 'source', id, {
            outcome: 'revision_added', revisionId, revisionNo: inserted.revisionNo, contentSha256: sha, reanchored,
            fromRevisionId: made.fromRevisionId, originalSha256: made.original.sha256, textMadeBy: made.textMadeBy,
            previousTextMadeBy: made.previousTextMadeBy, jobId: made.jobId,
          });
        } else {
          await audit(tx, ctx, 'source.revision_added', 'source', id, {
            revisionId, revisionNo: inserted.revisionNo, contentSha256: sha, reanchored,
          });
        }
        return { meta: { ...toRevisionMeta(inserted), reanchored }, created: true };
      });
    } catch (error) {
      if (storedKey) await this.storage.delete(storedKey).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Re-anchors every evidence locator on this source to a new revision (ADR-0005): `exact`, `moved` or `lost`, never
   * silently re-pointed; a lost span keeps its old revision and offsets. ADR-0025 §3: for a file, `map` is the new
   * revision's map and a re-anchored locator's `place` is worked out from it again, like its lines (a text revision has
   * no map, and its locators no place). A span that would run from one sheet into another is lost: no passage may.
   * ADR-0026: also a saved chat's next revision.
   */
  async reanchorEvidence(
    tx: Exec, ctx: RequestContext, sourceId: string, revisionId: string, revisionNo: number, newText: string, map: readonly MapPart[] | null = null,
  ) {
    const counts = { exact: 0, moved: 0, lost: 0 };
    const evidence = await tx.select().from(recordEvidence).where(eq(recordEvidence.sourceId, sourceId));
    const texts = new Map<string, string>();
    const changedRecords = new Map<string, string[]>();
    for (const e of evidence) {
      if (!e.revisionId || e.revisionId === revisionId) continue;
      let oldText = texts.get(e.revisionId);
      if (oldText === undefined) {
        oldText = (await tx.select({ t: sourceRevision.contentText }).from(sourceRevision).where(eq(sourceRevision.id, e.revisionId)))[0]?.t ?? '';
        texts.set(e.revisionId, oldText);
      }
      const locator = e.locator as unknown as Locator;
      const found = reanchor(oldText, locator.startChar, locator.endChar, newText);
      const outcome = found.result !== 'lost' && map && crossesSheets(map, found.startChar!, found.endChar!) ? { result: 'lost' as const } : found;
      counts[outcome.result]++;
      if (outcome.result === 'lost') {
        if (e.anchorResult === 'lost') continue;
        // Never silently re-pointed: a lost span keeps its old revision and offsets (and its place).
        await tx.update(recordEvidence).set({ anchorResult: 'lost' }).where(eq(recordEvidence.id, e.id));
      } else {
        const next = computeLocator(newText, revisionId, outcome.startChar!, outcome.endChar!);
        const place = map ? placeOf(map, newText, next.startChar, next.endChar) : null;
        if (place) next.place = place;
        await tx.update(recordEvidence).set({ revisionId, locator: next, anchorResult: outcome.result }).where(eq(recordEvidence.id, e.id));
      }
      const notes = changedRecords.get(e.recordId) ?? [];
      notes.push(`${e.id}: ${outcome.result}`);
      changedRecords.set(e.recordId, notes);
    }
    for (const [recordId, notes] of changedRecords) {
      await changeRecord(tx, recordId, {}, 'evidence', ctx.actor.id, `Re-anchored to revision ${revisionNo}: ${notes.join(', ')}`);
    }
    return counts;
  }

  async update(ctx: RequestContext, id: string, input: UpdateSource): Promise<SourceView> {
    requireCapability(ctx.actor, 'propose');
    // Changing what may reach AI, or archiving (which removes a source from exports), is a policy change.
    if (input.aiAllowed !== undefined || input.archived !== undefined) requireCapability(ctx.actor, 'delete');
    const row = await this.db.orm.transaction(async tx => {
      const chatRow = await lockChat(tx, ctx.workspace.id, id);
      const before = await findSource(tx, ctx.workspace.id, id, true);
      const patch: Partial<typeof source.$inferInsert> = {};
      if (input.title !== undefined && input.title !== before.title) patch.title = input.title;
      // ADR-0020 §8: for an Ask POII chat the source page writes the person's own flag; `source.ai_allowed` is kept from it
      // and from every answer's flag, so it is never written here.
      let requested: boolean | undefined;
      if (input.aiAllowed !== undefined && chatRow) {
        if (input.aiAllowed !== chatRow.aiAllowedRequested) requested = input.aiAllowed;
      } else if (input.aiAllowed !== undefined && input.aiAllowed !== before.aiAllowed) {
        patch.aiAllowed = input.aiAllowed;
      }
      if (input.archived !== undefined && input.archived !== (before.archivedAt !== null)) patch.archivedAt = input.archived ? new Date() : null;
      if (!Object.keys(patch).length && requested === undefined) return before;
      if (Object.keys(patch).length) await tx.update(source).set(patch).where(eq(source.id, id));
      if (requested !== undefined) {
        await tx.update(chat).set({ aiAllowedRequested: requested, updatedAt: new Date() }).where(eq(chat.sourceId, id));
        await keepNeverSendFlags(tx, { chatIds: [id], sourceIds: [id] });
      } else if (patch.aiAllowed !== undefined) {
        await keepNeverSendFlags(tx, { recordIds: await this.recordIdsCiting(tx, id), sourceIds: [id] });
      }
      // ADR-0019 §8: marked never send to AI on the source page ends its AI consents; allowing it again brings none back.
      // ADR-0018 §6: its stored AI results go too, in this transaction; allowing it again brings none back either.
      // ADR-0020 §8: for a chat, the person's flag ends them (subject `source` or `chat`); a withheld answer alone does not.
      if ((patch.aiAllowed ?? requested) === false) {
        await endSourceConsents(tx, ctx, id, 'never_send');
        await forgetResultsOfSource(tx, ctx.workspace.id, id);
      }
      const changes = { ...patch, ...(requested !== undefined ? { aiAllowed: requested } : {}) };
      await audit(tx, ctx, 'source.updated', 'source', id, {
        changes: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])),
      });
      return (await tx.select().from(source).where(eq(source.id, id)))[0]!;
    });
    return (await toSourceViews(this.db.orm, [row]))[0]!;
  }

  private async recordIdsCiting(exec: Exec, sourceId: string): Promise<string[]> {
    const rows = await exec.selectDistinct({ recordId: recordEvidence.recordId }).from(recordEvidence).where(eq(recordEvidence.sourceId, sourceId));
    return rows.map(r => r.recordId);
  }

  /**
   * Hard delete: content, revisions, originals and search entries go; a tombstone stays; evidence becomes unavailable.
   * ADR-0023 §8: a held original (the raw export of an imported conversation) is a revision's stored original like any
   * other and goes here with it; it sits in the source's own folder, so no other source shares it.
   */
  async remove(ctx: RequestContext, id: string, input: DeleteSource): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    let uploads: string[] = [];
    const keys = await this.db.orm.transaction(async tx => {
      await lockChat(tx, ctx.workspace.id, id);
      const row = await findSource(tx, ctx.workspace.id, id, true);
      const revisions = await revisionsOf(tx, id);
      // ADR-0025 §7: the uploads its content arrived from (every arrival names its upload, a file's and a text file's).
      uploads = await this.uploadsArrivedIn(tx, ctx.workspace.id, id);
      const recordIds = await this.recordIdsCiting(tx, id);
      await tx.update(recordEvidence)
        .set({
          sourceId: null,
          revisionId: null,
          locator: sql`jsonb_set(${recordEvidence.locator}, '{excerpt}', to_jsonb(${DELETED_EXCERPT}::text))`,
        })
        .where(eq(recordEvidence.sourceId, id));
      await tx.insert(sourceTombstone).values({
        id, workspaceId: ctx.workspace.id, originKey: row.originKey, lastContentSha256: revisions[revisions.length - 1]?.contentSha256 ?? null,
        deletedByActorId: ctx.actor.id, reason: input.reason ?? null,
      });
      // Evidence was detached above (it keeps original_source_id); revisions cascade. ADR-0018 §6: so does every stored AI
      // result made from or used for it (ai_result_input cascades, and its trigger deletes the result: migration 0019).
      await tx.delete(source).where(eq(source.id, id));
      // ADR-0019 §8: its AI consents end (`subject_deleted`); the rows stay as history and hold no text.
      await endSourceConsents(tx, ctx, id, 'subject_deleted');
      // ADR-0020 §8: chat answers that used it keep their flags (never brought back by what is gone).
      await keepNeverSendFlags(tx, { recordIds, sourceIds: [id] });
      for (const recordId of recordIds) {
        await changeRecord(tx, recordId, {}, 'evidence', ctx.actor.id, `Source ${id} was deleted; its evidence is unavailable`);
      }
      await audit(tx, ctx, 'source.deleted', 'source', id, {
        reason: input.reason ?? null, revisionCount: revisions.length, affectedRecordIds: recordIds,
        heldOriginalCount: revisions.filter(r => r.originalSha256 !== null).length,
      });
      // Revisions made from the same held bytes name one object: each key once.
      return [...new Set(revisions.map(r => r.storageKey).filter((k): k is string => !!k))];
    });
    for (const key of keys) await this.storage.delete(key).catch(() => undefined);
    await this.forgetUploads(ctx, id, uploads);
  }

  /** The ids of the uploads a source's content arrived from (ADR-0025 §9: a bring-in names its upload on the arrival). */
  private async uploadsArrivedIn(exec: Exec, workspaceId: string, sourceId: string): Promise<string[]> {
    const rows = await exec.selectDistinct({ uploadId: sql<string | null>`${sourceArrival.origin} ->> 'uploadId'` }).from(sourceArrival)
      .where(and(eq(sourceArrival.sourceId, sourceId), eq(sourceArrival.workspaceId, workspaceId), sql`${sourceArrival.origin} ? 'uploadId'`));
    return rows.map(r => r.uploadId).filter((u): u is string => typeof u === 'string' && /^[0-9a-f-]{36}$/i.test(u));
  }

  /**
   * ADR-0025 §7: deleting a source removes every stored copy of what it was made from, and so the upload it came from
   * too, once no other item uses those bytes. A completed upload is stored once under its SHA-256 (`originals/<sha256>`,
   * ADR-0017), shared by every upload of the same bytes in any workspace, and read by an import batch by its SHA-256.
   * So: each upload this source's content arrived from is removed (its row; an import batch that lists it keeps it), and
   * the stored file goes once no upload of any workspace and no import batch names its SHA-256. Runs after the source is
   * gone; a failure leaves the bytes for a later cleanup and is audited by its code only.
   */
  private async forgetUploads(ctx: RequestContext, sourceId: string, uploadIds: string[]): Promise<void> {
    if (!uploadIds.length) return;
    try {
      const gone = await this.db.orm.transaction(async tx => {
        const mine = await tx.select({ id: upload.id, sha256: upload.sha256 }).from(upload)
          .where(and(eq(upload.workspaceId, ctx.workspace.id), inArray(upload.id, uploadIds)));
        const keys: string[] = [];
        let removed = 0;
        for (const sha256 of [...new Set(mine.map(u => u.sha256).filter((h): h is string => !!h))]) {
          // Every upload of these bytes, in any workspace, locked: a new upload of them waits, or comes after and keeps none.
          const all = await tx.select({ id: upload.id }).from(upload).where(eq(upload.sha256, sha256)).for('update');
          const listed = new Set((await tx.select({ uploads: importBatch.uploads }).from(importBatch)
            .where(sql`${importBatch.uploads} @> ${JSON.stringify([{ sha256 }])}::jsonb`))
            .flatMap(b => b.uploads.map(u => String(u.uploadId ?? ''))));
          const ours = mine.filter(u => u.sha256 === sha256 && !listed.has(u.id)).map(u => u.id);
          if (ours.length) {
            await tx.delete(upload).where(inArray(upload.id, ours));
            removed += ours.length;
          }
          const others = all.filter(u => !ours.includes(u.id)).length;
          if (others === 0 && listed.size === 0) keys.push(uploadOriginalKey(sha256));
        }
        if (removed || keys.length) await audit(tx, ctx, 'source.uploads_removed', 'source', sourceId, { uploads: removed, storedFiles: keys.length });
        return keys;
      });
      for (const key of gone) await this.storage.delete(key).catch(() => undefined);
    } catch (error) {
      await audit(this.db.orm, ctx, 'source.uploads_remove_failed', 'source', sourceId, { message: unexpectedFailure(error).slice(0, 200) })
        .catch(() => undefined);
    }
  }

  // ----- ADR-0025: files that are not text -----------------------------------------------------------------------

  /**
   * ADR-0025 §6 level 1: the source in this workspace that holds a file revision of exactly these bytes (the same
   * `original_sha256`), the oldest first, or null. A conversation's raw export is not a file and is never matched.
   */
  async findFileByOriginal(exec: Exec, workspaceId: string, originalSha256: string): Promise<FileMatch | null> {
    const found = (await exec.select({ s: source, revisionId: sourceRevision.id, readState: sourceRevision.readState, readReason: sourceRevision.readReason }).from(source)
      .innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id))
      .where(and(
        eq(source.workspaceId, workspaceId), eq(sourceRevision.originalSha256, originalSha256), isNotNull(sourceRevision.readState),
        ne(source.kind, 'chat'),
      ))
      .orderBy(asc(source.createdAt), asc(sourceRevision.revisionNo)).limit(1))[0];
    return found ? { row: found.s, revisionId: found.revisionId, reading: readingOf(found) } : null;
  }

  /**
   * ADR-0025 §6 level 1, checked before any reading: when these bytes are already a file of this workspace (or, with
   * `sourceId`, already a revision of that source), nothing new is made. The arrival is recorded, and a never-send
   * arrival makes the existing source never-send, as for text (the strictest setting wins). Null when they are new.
   */
  async fileArrivesAgain(ctx: RequestContext, input: FileArrival): Promise<StoredFile | null> {
    requireCapability(ctx.actor, 'propose');
    return this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.sources:${ctx.workspace.id}`}))`);
      return this.arrivedAgain(tx, ctx, input);
    });
  }

  private async arrivedAgain(tx: Exec, ctx: RequestContext, input: FileArrival): Promise<StoredFile | null> {
    let match: FileMatch | null;
    if (input.sourceId) {
      const row = await findSource(tx, ctx.workspace.id, input.sourceId, true);
      if (row.kind === 'chat') throw sourceIsChat();
      const same = (await tx.select({ id: sourceRevision.id, readState: sourceRevision.readState, readReason: sourceRevision.readReason }).from(sourceRevision).where(and(
        eq(sourceRevision.sourceId, row.id), eq(sourceRevision.originalSha256, input.originalSha256), isNotNull(sourceRevision.readState),
      )).orderBy(asc(sourceRevision.revisionNo)).limit(1))[0];
      match = same ? { row, revisionId: same.id, reading: readingOf(same) } : null;
    } else {
      match = await this.findFileByOriginal(tx, ctx.workspace.id, input.originalSha256);
    }
    if (!match) return null;
    // A new source asked for as allowed never loosens; one asked for as never-send tightens. A new revision of a source
    // takes the source's own flag, so it tightens nothing.
    const tighten = !input.sourceId && !input.aiAllowed && match.row.aiAllowed;
    const row = tighten ? await this.tightenNeverSend(tx, ctx, match.row.id) : match.row;
    const arrivalId = (await tx.insert(sourceArrival).values(this.fileArrivalRow(ctx, row, match.revisionId, 'same_content', input, tighten))
      .returning({ id: sourceArrival.id }))[0]!.id;
    if (tighten) {
      await audit(tx, ctx, 'source.updated', 'source', row.id, { changes: { aiAllowed: false }, cause: 'never_send_arrival', arrivalId });
    }
    return {
      sourceId: row.id, mediaType: row.mediaType, revisionId: match.revisionId, outcome: 'same_content', deduplicated: true, neverSendTightened: tighten,
      created: false, reading: match.reading,
    };
  }

  private fileArrivalRow(
    ctx: RequestContext, src: Pick<SourceRow, 'id' | 'kind' | 'title' | 'originKey' | 'aiAllowed'>, revisionId: string | null,
    outcome: ArrivalOutcome, input: FileArrival, tightened: boolean,
  ) {
    return {
      id: newId(), workspaceId: ctx.workspace.id, sourceId: src.id, revisionId, outcome, actorId: ctx.actor.id, requestId: ctx.requestId ?? null,
      kind: src.kind, title: input.title ?? src.title, fileName: input.fileName, originKey: src.originKey,
      // The upload it came from, so that deleting the source removes it too (ADR-0025 §7); the import library's batch and
      // item it was brought in from (ADR-0025 §9). Ids only.
      origin: {
        ...(input.uploadId ? { uploadId: input.uploadId } : {}),
        ...(input.library ? { importBatchId: input.library.importBatchId, importItemId: input.library.importItemId } : {}),
      },
      // For a file, what arrived is its bytes: the arrival names the original's SHA-256 and size (ADR-0025 §6 level 1).
      contentSha256: input.originalSha256, byteLength: input.originalByteLength,
      aiAllowedRequested: input.sourceId ? src.aiAllowed : input.aiAllowed, neverSendTightened: tightened,
    };
  }

  /**
   * ADR-0025 §2: stores a file that was recognised and read (or kept without reading) as a new source, or, with
   * `sourceId`, as a new revision of that source. Its original is already in the source's folder (`original.storageKey`);
   * its text layer becomes the revision's text, its map the revision's parts, and both are written once, here, in one
   * transaction with the passages, the arrival and the audit event. The duplicate check runs again inside the
   * transaction: a file that arrived meanwhile is matched as fileArrivesAgain matches it, and nothing is stored.
   */
  async storeFile(ctx: RequestContext, input: StoreFile): Promise<StoredFile> {
    requireCapability(ctx.actor, 'propose');
    const ex = input.extraction;
    const text = ex.text;
    assertStorableText(text);
    const sha = sha256Hex(text);
    const textBytes = Buffer.byteLength(text, 'utf8');
    const original: FileOriginal = {
      storageKey: input.original.storageKey, sha256: input.originalSha256, byteLength: input.originalByteLength, mediaType: input.original.mediaType,
      from: input.library
        ? {
          ...(input.uploadId ? { uploadId: input.uploadId } : {}), uploadSha256: input.library.uploadSha256, member: input.library.member,
          importBatchId: input.library.importBatchId, importItemId: input.library.importItemId,
        }
        : { uploadId: input.uploadId, uploadSha256: input.originalSha256 },
      fileName: input.fileName,
    };
    const revisionColumns = (sourceId: string, revisionId: string, revisionNo: number) =>
      fileRevisionValues(ctx, { sourceId, revisionId, revisionNo }, input.note ?? null, original, input.extractor, ex);
    const writeParts = (tx: Exec, revisionId: string) => writeFileParts(tx, ctx, revisionId, ex.parts);
    const fileAudit = fileAuditOf(original, input.extractor, ex);
    // Its passages are cut by the same map, as the reading view lays it out (domain/reading-layout.ts).
    const mapParts = ex.parts.map(p => ({ kind: p.kind, level: p.level, startChar: p.start, endChar: p.end, state: p.state, lineRuns: p.lineRuns }));
    const result = await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.sources:${ctx.workspace.id}`}))`);
      const again = await this.arrivedAgain(tx, ctx, input);
      if (again) return again;
      if (!input.sourceId) {
        const sourceId = input.newSourceId;
        const revisionId = newId();
        const stated = Object.fromEntries(Object.entries(ex.stated).filter(([, v]) => typeof v === 'string' && v !== ''));
        // ADR-0025 §2: what the file states about itself is data under "Technical details", never the title by itself.
        const origin = {
          fileName: input.fileName,
          ...(input.library ? { importBatchId: input.library.importBatchId, importItemId: input.library.importItemId } : {}),
          ...(input.attachedInChat ? { attachedInChat: input.attachedInChat } : {}),
          ...(Object.keys(stated).length ? { fileStated: stated } : {}),
        };
        const row = (await tx.insert(source).values({
          id: sourceId, workspaceId: ctx.workspace.id, title: input.title ?? input.fileName, kind: 'upload', mediaType: input.original.mediaType,
          origin, originKey: null, aiAllowed: input.aiAllowed, createdByActorId: ctx.actor.id,
        }).returning())[0]!;
        await tx.insert(sourceRevision).values(revisionColumns(sourceId, revisionId, 1));
        await writeParts(tx, revisionId);
        await writePassages(tx, {
          id: revisionId, sourceId, workspaceId: ctx.workspace.id, contentText: text, origin, title: row.title, createdByActorId: ctx.actor.id, parts: mapParts,
        });
        if (!input.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [sourceId] });
        await tx.insert(sourceArrival).values(this.fileArrivalRow(ctx, row, revisionId, 'created', input, false));
        await audit(tx, ctx, 'source.created', 'source', sourceId, {
          kind: 'upload', contentSha256: sha, byteLength: textBytes, aiAllowed: input.aiAllowed, originKey: null, file: fileAudit,
        });
        return { sourceId, mediaType: row.mediaType, revisionId, outcome: 'created' as const, deduplicated: false, neverSendTightened: false, created: true, row };
      }
      const src = await findSource(tx, ctx.workspace.id, input.sourceId, true);
      const revisions = await revisionsOf(tx, src.id);
      const current = revisions[revisions.length - 1]!;
      // Until the contract step of migration 0025's narrowed unique rule (ADR-0003) drops source_revision_hash_unique,
      // one source cannot hold two revisions with the same text, whatever their originals.
      const sameText = revisions.find(r => r.contentSha256 === sha);
      if (sameText) {
        throw conflict('revision_content_exists', `Revision ${sameText.revisionNo} of this source already has exactly this text`, {
          revisionId: sameText.id, revisionNo: sameText.revisionNo,
        });
      }
      const revisionId = newId();
      const inserted = (await tx.insert(sourceRevision).values(revisionColumns(src.id, revisionId, current.revisionNo + 1)).returning(revisionMetaColumns))[0]!;
      await writeParts(tx, revisionId);
      await writePassages(tx, {
        id: revisionId, sourceId: src.id, workspaceId: ctx.workspace.id, contentText: text, origin: src.origin, title: src.title, createdByActorId: ctx.actor.id,
        parts: mapParts,
      });
      if (!src.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [src.id] });
      await tx.insert(sourceArrival).values(this.fileArrivalRow(ctx, src, revisionId, 'revision_added', input, false));
      // The source's type is its current original's (ADR-0025 §2).
      if (src.mediaType !== input.original.mediaType) await tx.update(source).set({ mediaType: input.original.mediaType }).where(eq(source.id, src.id));
      const reanchored = await this.reanchorEvidence(tx, ctx, src.id, inserted.id, inserted.revisionNo, text, mapOfParts(ex.parts));
      await audit(tx, ctx, 'source.revision_added', 'source', src.id, { revisionId, revisionNo: inserted.revisionNo, contentSha256: sha, reanchored, file: fileAudit });
      return {
        sourceId: src.id, mediaType: input.original.mediaType, revisionId, outcome: 'revision_added' as const, deduplicated: false, neverSendTightened: false,
        created: false, reanchored,
      };
    });
    if ('row' in result && result.row) await this.afterCreated(ctx, result.row);
    const { row: _row, ...stored } = result as StoredFile & { row?: SourceRow };
    return stored;
  }

  /**
   * ADR-0025 §5, "Read again": what reading a file's original again gave, against the revision it was read from, which
   * must still be the source's current revision (otherwise `source_changed`, nothing stored). In one transaction with
   * its audit event (`source.read_again`, every outcome; hashes, sizes, codes and versions, never the file's name or text):
   * - the same text and the same map: `unchanged`, nothing created (the event says which extractor and version checked it);
   * - a reading with no text where the current revision holds some (stopped, too large, damaged …): `not_stored`, with the
   *   reason as its code, so a reading that stopped never takes a file's text and marks away;
   * - text that another revision of the source already has: `not_stored`, `revision_content_exists` (one source holds one
   *   revision per text until source_revision_hash_unique is dropped by its contract migration, ADR-0003);
   * - otherwise a new revision of the same source, made from the same original (the same stored object, the same
   *   `original_from` and file name), with its map, passages and never-send flags, and its evidence re-anchored with
   *   `place` worked out from its map: `revision_added`. No arrival: nothing arrived; the same bytes were read again.
   */
  async storeReadAgain(ctx: RequestContext, input: ReadAgain): Promise<FileReadAgain> {
    requireCapability(ctx.actor, 'propose');
    const ex = input.extraction;
    assertStorableText(ex.text);
    const sha = sha256Hex(ex.text);
    const reading = { state: ex.state, reason: ex.reason };
    const textMadeBy = { name: input.extractor.name, version: input.extractor.version };
    const answer = (outcome: ReadAgainOutcome, extra: Partial<FileReadAgain> = {}): FileReadAgain => ({
      sourceId: input.sourceId, readRevisionId: input.readRevisionId, outcome, revisionId: null,
      textMadeBy: outcome === 'source_changed' ? null : textMadeBy, reading: outcome === 'source_changed' ? null : reading, code: null, ...extra,
    });
    return this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.sources:${ctx.workspace.id}`}))`);
      const src = (await tx.select().from(source)
        .where(and(eq(source.id, input.sourceId), eq(source.workspaceId, ctx.workspace.id))).for('update'))[0];
      const revisions = src ? await revisionsOf(tx, src.id) : [];
      const current = revisions[revisions.length - 1];
      const recorded = async (result: FileReadAgain, more: Record<string, unknown> = {}) => {
        await audit(tx, ctx, 'source.read_again', 'source', input.sourceId, {
          outcome: result.outcome, readRevisionId: input.readRevisionId, ...(result.code ? { code: result.code } : {}),
          ...(input.runJobId ? { runJobId: input.runJobId } : {}), ...more,
        });
        return result;
      };
      if (!src || src.kind === 'chat' || !current || current.id !== input.readRevisionId || current.readState === null || current.originalSha256 === null) {
        return recorded(answer('source_changed'));
      }
      const original: FileOriginal = {
        storageKey: current.storageKey!, sha256: current.originalSha256, byteLength: current.originalByteLength!, mediaType: input.mediaType,
        from: { ...((await tx.select({ from: sourceRevision.originalFrom }).from(sourceRevision).where(eq(sourceRevision.id, current.id)))[0]?.from ?? {}) },
        fileName: current.originalFileName ?? null,
      };
      // What checked it: this reading's extractor and version, and the revision's own, so the event says both.
      const checked = {
        ...fileAuditOf(original, input.extractor, ex),
        libraries: { ...input.extractor.libraries },
        revisionTextMadeBy: current.textMadeBy, revisionTextMadeByVersion: current.textMadeByVersion,
        revisionReadState: current.readState, revisionReadReason: current.readReason,
      };
      const held = await tx.select().from(sourceRevisionPart).where(eq(sourceRevisionPart.revisionId, current.id)).orderBy(asc(sourceRevisionPart.ordinal));
      const sameMap = held.length === ex.parts.length
        && held.every((p, i) => partKey({ ...p, start: p.startChar, end: p.endChar }) === partKey(ex.parts[i]!));
      if (sha === current.contentSha256 && sameMap) return recorded(answer('unchanged'), { file: checked });
      if (ex.state === 'not_read' && current.readState !== 'not_read') {
        return recorded(answer('not_stored', { code: ex.reason }), { file: checked });
      }
      const sameText = revisions.find(r => r.contentSha256 === sha);
      if (sameText) {
        return recorded(answer('not_stored', { code: 'revision_content_exists' }), { file: checked, sameTextRevisionId: sameText.id });
      }
      const revisionId = newId();
      const revisionNo = current.revisionNo + 1;
      await tx.insert(sourceRevision).values(fileRevisionValues(ctx, { sourceId: src.id, revisionId, revisionNo }, null, original, input.extractor, ex));
      await writeFileParts(tx, ctx, revisionId, ex.parts);
      // Its passages are cut by its map, as when it was brought in (domain/reading-layout.ts, ADR-0025 §4, §6).
      await writePassages(tx, {
        id: revisionId, sourceId: src.id, workspaceId: ctx.workspace.id, contentText: ex.text, origin: src.origin, title: src.title, createdByActorId: ctx.actor.id,
        parts: ex.parts.map(p => ({ kind: p.kind, level: p.level, startChar: p.start, endChar: p.end, state: p.state, lineRuns: p.lineRuns })),
      });
      if (!src.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [src.id] });
      // The source's type is its current original's (ADR-0025 §2): an extractor may recognise the same bytes better.
      if (src.mediaType !== input.mediaType) await tx.update(source).set({ mediaType: input.mediaType }).where(eq(source.id, src.id));
      const reanchored = await this.reanchorEvidence(tx, ctx, src.id, revisionId, revisionNo, ex.text, mapOfParts(ex.parts));
      return recorded(answer('revision_added', { revisionId, reanchored }), { revisionId, revisionNo, contentSha256: sha, reanchored, file: checked });
    });
  }

  /** Records citing this source, including through evidence that became unavailable when it was deleted. */
  async records(ctx: RequestContext, id: string, ai = false): Promise<Array<RecordSummary | WithheldRecord>> {
    requireCapability(ctx.actor, 'read');
    const live = (await this.db.orm.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.id, id), eq(source.workspaceId, ctx.workspace.id))))[0];
    if (ai && live) assertSourceReadableByAi(live); // #18
    const exists = live
      ?? (await this.db.orm.select({ id: sourceTombstone.id }).from(sourceTombstone)
        .where(and(eq(sourceTombstone.id, id), eq(sourceTombstone.workspaceId, ctx.workspace.id))))[0];
    if (!exists) throw notFound('Source');
    const ids = (await this.db.orm.selectDistinct({ recordId: recordEvidence.recordId }).from(recordEvidence)
      .where(or(eq(recordEvidence.sourceId, id), eq(recordEvidence.originalSourceId, id)))).map(r => r.recordId);
    if (!ids.length) return [];
    const rows = await this.db.orm.select().from(record)
      .where(and(eq(record.workspaceId, ctx.workspace.id), inArray(record.id, ids))).orderBy(desc(record.recordedAt), desc(record.id));
    const summaries = await toSummaries(this.db.orm, rows);
    return ai ? recordsForAi(this.db.orm, summaries) : summaries;
  }
}
