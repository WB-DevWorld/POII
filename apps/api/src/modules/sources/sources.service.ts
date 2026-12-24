import { Inject, Injectable } from '@nestjs/common';
import type {
  AddRevisionRequest, ArrivalOutcome, CreateSourceRequest, DeleteSourceRequest, ListSourcesQuery, Locator, ReadingElsewhere, ReadingMark,
  ReadingQuery, ReadingView, RecordSummary, RevisionMeta, RevisionOriginal, RevisionView, SourceArrivalView, SourceDetail, SourceView, UpdateSourceRequest,
} from '@poii/contracts';
import { MAX_SPAN_CHARS, type SourceSpanQuery, type SourceSpanView, type WithheldRecord } from '@poii/contracts';
import { endSourceConsents } from '../../ai/consent.js';
import { assertSourceReadableByAi, recordsForAi, splitsSurrogatePair } from '../../ai/disclosure.js';
import { forgetResultsOfSource } from '../../ai/result-cache.js';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { audit } from '../../common/audit.js';
import { unexpectedFailure } from '../../common/background-failure.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { newId, sha256Hex } from '../../common/util.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Db } from '../../db/client.js';
import { chat, record, recordEvidence, source, sourceArrival, sourceRevision, sourceTombstone } from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { computeLocator, DELETED_EXCERPT, reanchor } from '../../domain/locator.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { readingLayout } from '../../domain/reading-layout.js';
import { countLines } from '../../domain/text.js';
import type { StoragePort } from '../../ports/storage.js';
import { CHAT_ORIGIN_KEY_PREFIX } from '../chats/chat-text.js'; // ADR-0020 Ask POII
import { changeRecord, keepNeverSendFlags, toSummaries } from '../records/records.repository.js';
import { writePassages } from './passages.js';
import { OriginalsService } from './originals.service.js'; // ADR-0023 §8
import { findSource, revisionMetaColumns, revisionsOf, toRevisionMeta, toSourceViews } from './sources.repository.js';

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

/** ADR-0020 §1: a chat's text is added only by Ask POII. */
const sourceIsChat = () => conflict('source_is_chat', 'This source is an Ask POII chat; only Ask POII adds text to it');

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
   */
  private async findDuplicate(exec: Exec, workspaceId: string, originKey: string | null, sha: string): Promise<SourceRow | null> {
    if (originKey) {
      const byKey = (await exec.select().from(source).where(and(eq(source.workspaceId, workspaceId), eq(source.originKey, originKey))))[0];
      if (byKey?.kind === 'chat') throw sourceIsChat();
      if (byKey) return byKey;
    }
    const byHash = (await exec.select({ s: source }).from(source)
      .innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id))
      .where(and(eq(source.workspaceId, workspaceId), eq(sourceRevision.contentSha256, sha), ne(source.kind, 'chat')))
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
   * ADR-0015 §3: one revision laid out for reading (a conversation or a document), with every record that quotes it
   * marked where it sits, and the records quoting this source elsewhere (an older revision, or not found again).
   * `ai` (#18): a never-send source is refused; records that may not go to AI are left out and counted (`withheld`).
   */
  async reading(ctx: RequestContext, id: string, query: ReadingOptions, ai = false): Promise<{ view: ReadingView; withheld: number }> {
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
    return {
      view: {
        source: view!,
        revision: { ...toRevisionMeta(meta), contentText: text, isCurrent: meta.id === current.id },
        layout: readingLayout(text, row.origin),
        marks,
        elsewhere,
      },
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

  /** Re-anchors every evidence locator on this source to a new revision (ADR-0005). ADR-0026: also a saved chat's next revision. */
  async reanchorEvidence(tx: Exec, ctx: RequestContext, sourceId: string, revisionId: string, revisionNo: number, newText: string) {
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
      const outcome = reanchor(oldText, locator.startChar, locator.endChar, newText);
      counts[outcome.result]++;
      if (outcome.result === 'lost') {
        if (e.anchorResult === 'lost') continue;
        // Never silently re-pointed: a lost span keeps its old revision and offsets.
        await tx.update(recordEvidence).set({ anchorResult: 'lost' }).where(eq(recordEvidence.id, e.id));
      } else {
        const next = computeLocator(newText, revisionId, outcome.startChar!, outcome.endChar!);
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
    const keys = await this.db.orm.transaction(async tx => {
      await lockChat(tx, ctx.workspace.id, id);
      const row = await findSource(tx, ctx.workspace.id, id, true);
      const revisions = await revisionsOf(tx, id);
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
