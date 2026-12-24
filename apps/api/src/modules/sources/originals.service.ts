// A revision whose text was made from held bytes (migration 0025): the original is kept byte for byte in the storage
// port and named on the revision (its SHA-256, size and media type), with how the text was made from it.
//
// ADR-0023 §8 is the first of these: the raw export of an imported conversation. Its bytes are written here by the
// importers and the backfill, read back only by a person through GET /v1/sources/:id/original, carried in backups as
// the revision's original, and removed with their source. Nothing else reads them: not AI context, not Ask POII, not
// search, not exports, share links, the connector or offline copies. Never-send is the source's own flag; an
// original has none. Files that are not text (ADR-0025) hold their originals the same way: written by the bring-in job
// (files.service.ts), downloaded here by people only, every download audited (ADR-0025 §7).
import { Inject, Injectable } from '@nestjs/common';
import {
  RAW_STRUCTURE_MAX_BYTES, type ConversationProvider, type RawExportHeld, type RawStructureQuery, type RawStructureView, type RevisionOriginal, type SourceRawExport,
} from '@poii/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import { requireCapability, roleOf } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, STORAGE_PORT } from '../../common/tokens.js';
import { sha256Hex } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { source, sourceRevision } from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { IMPORTED_FROM } from '../../domain/conversation-import/index.js';
import { readableFromRawExport } from '../../domain/export-library.js';
import { JsonShapeError, structureOf } from '../../domain/raw-structure.js';
import type { ByteRange, StoragePort } from '../../ports/storage.js';
import { findSource, toOriginal } from './sources.repository.js';
import { CONVERSATION_TEXT_MADE_BY } from './text-makers.js';

/**
 * Where a held original is kept: under its SHA-256, inside its source's own folder. Revisions of one source made
 * from the same bytes name the same object; nothing is shared between sources, so deleting a source removes exactly
 * its own originals.
 */
export const originalStorageKey = (sourceId: string, sha256: string) => `sources/${sourceId}/originals/${sha256}`;

/** The importer that makes a conversation's readable text from its raw export (source.origin.format and formatVersion). */
export { CONVERSATION_TEXT_MADE_BY };
export const RAW_EXPORT_MEDIA_TYPE = 'application/json';

/** Where a raw export's bytes sat in a kept upload (ADR-0017): the archive member, and the byte range in it, uncompressed. */
export interface RawExportUpload {
  sha256: string;
  member: string | null;
  byteStart: number;
  byteEnd: number;
}

export interface HoldRawExport {
  sourceId: string;
  revisionId: string;
  provider: ConversationProvider;
  conversationId: string;
  /** The conversation's JSON value exactly as it sat in the export. */
  bytes: Buffer;
  upload?: RawExportUpload | null;
  /** The importer version that made the revision (source.origin.formatVersion). */
  importerFormatVersion: number;
  /** For the audit event: `import`, `import_library` or `backfill`. */
  via: string;
}

/** `not_matching`: these bytes do not render to that revision's text, so they are not its raw export. */
export type HoldOutcome = 'held' | 'already_held' | 'not_matching';

const IMPORTED_FROM_VALUES: readonly string[] = Object.values(IMPORTED_FROM);

/** Whether a source is a conversation the importer made from a ChatGPT or Claude export. */
export const isImportedConversation = (row: Pick<SourceRow, 'kind' | 'origin'>): boolean =>
  row.kind === 'import' && typeof row.origin.importedFrom === 'string' && IMPORTED_FROM_VALUES.includes(row.origin.importedFrom);

function uploadOf(from: Record<string, unknown> | null): RawExportHeld['upload'] {
  if (!from || typeof from.uploadSha256 !== 'string' || typeof from.byteStart !== 'number' || typeof from.byteEnd !== 'number') return null;
  return { sha256: from.uploadSha256, member: typeof from.member === 'string' ? from.member : null, byteStart: from.byteStart, byteEnd: from.byteEnd };
}

type HeldOriginal = { sourceId: string; revisionId: string; original: RevisionOriginal; storageKey: string };

const missing = (held: HeldOriginal) =>
  new AppError(404, 'original_missing', 'The original of this revision is recorded, but its bytes are missing from storage', {
    sourceId: held.sourceId, revisionId: held.revisionId, sha256: held.original.sha256,
  });

/** Bytes as text: UTF-8, a byte-order mark kept. Bytes that are not UTF-8 become U+FFFD, and `replaced` says so. */
function decodeText(bytes: Uint8Array): { text: string; replaced: boolean } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), replaced: false };
  } catch {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), replaced: true };
  }
}

/**
 * One range of bytes from a `Range` header (RFC 9110 §14): `bytes=0-99`, `bytes=100-` or `bytes=-50`, cut at the end of
 * the original. Null when there is none, or it is anything else (several ranges, another unit): the whole is sent, as
 * the RFC allows. A range that starts past the end is 416 `range_not_satisfiable`.
 */
export function byteRangeOf(header: string | undefined, byteLength: number): ByteRange | null {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const last = m[2] ? Number(m[2]) : byteLength - 1;
  if (m[1] && m[2] && last < Number(m[1])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, byteLength - last);
  const end = m[1] ? Math.min(byteLength, last + 1) : byteLength;
  if (start >= end) throw new AppError(416, 'range_not_satisfiable', `This original has ${byteLength} bytes; the range asked for is not in it`, { byteLength });
  return { start, end };
}

@Injectable()
export class OriginalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
  ) {}

  /**
   * ADR-0023 §8: keeps `bytes` as the raw export of one revision of an imported conversation. A revision keeps the
   * first raw export it was read from: when it already has one, nothing is written (`already_held`). The bytes are
   * checked first: read again by the importer they must give exactly the revision's text, otherwise they are not
   * kept (`not_matching`). From then on the revision's original is the raw export; the separate stored copy of its
   * readable text goes (the text itself is the revision's `content_text`, unchanged).
   */
  async holdRawExport(ctx: RequestContext, input: HoldRawExport): Promise<HoldOutcome> {
    requireCapability(ctx.actor, 'propose');
    const ws = ctx.workspace.id;
    const revision = (await this.db.orm.select({
      id: sourceRevision.id, contentSha256: sourceRevision.contentSha256, originalSha256: sourceRevision.originalSha256,
    }).from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
      .where(and(eq(sourceRevision.id, input.revisionId), eq(sourceRevision.sourceId, input.sourceId), eq(source.workspaceId, ws))))[0];
    if (!revision) throw notFound('Revision');
    if (revision.originalSha256 !== null) return 'already_held';
    if (!input.bytes.byteLength) return 'not_matching';
    const again = readableFromRawExport(input.bytes);
    if (!again.ok || again.contentSha256 !== revision.contentSha256 || again.provider !== input.provider || again.parsed.id !== input.conversationId) {
      return 'not_matching';
    }
    const sha256 = sha256Hex(input.bytes);
    const key = originalStorageKey(input.sourceId, sha256);
    const wrote = !(await this.storage.exists(key));
    if (wrote) await this.storage.put(key, input.bytes);
    let replaced: { held: boolean; textKey: string | null } = { held: false, textKey: null };
    try {
      replaced = await this.db.orm.transaction(async tx => {
        // The source row is locked, as a delete locks it: a source being deleted at this moment is gone when we look.
        const src = (await tx.select({ id: source.id }).from(source).where(and(eq(source.id, input.sourceId), eq(source.workspaceId, ws))).for('update'))[0];
        const before = src
          ? (await tx.select({ storageKey: sourceRevision.storageKey }).from(sourceRevision)
            .where(and(eq(sourceRevision.id, input.revisionId), isNull(sourceRevision.originalSha256))).for('update'))[0]
          : undefined;
        if (!before) return { held: false, textKey: null };
        await tx.update(sourceRevision).set({
          originalSha256: sha256, originalByteLength: input.bytes.byteLength, originalMediaType: RAW_EXPORT_MEDIA_TYPE, storageKey: key,
          textMadeBy: CONVERSATION_TEXT_MADE_BY, textMadeByVersion: input.importerFormatVersion,
          originalFrom: input.upload
            ? { uploadSha256: input.upload.sha256, member: input.upload.member, byteStart: input.upload.byteStart, byteEnd: input.upload.byteEnd }
            : null,
        }).where(eq(sourceRevision.id, input.revisionId));
        await audit(tx, ctx, 'source.raw_export_held', 'source', input.sourceId, {
          revisionId: input.revisionId, sha256, byteLength: input.bytes.byteLength, via: input.via,
        });
        return { held: true, textKey: before.storageKey };
      });
    } finally {
      // Nothing names the bytes this call wrote (the update failed, the source is gone, or another import was first): they go.
      if (!replaced.held && wrote && !(await this.named(input.sourceId, key))) await this.storage.delete(key).catch(() => undefined);
    }
    if (!replaced.held) return 'already_held';
    // The readable text's own stored copy is no longer the revision's original; the text stays in the database.
    if (replaced.textKey && replaced.textKey !== key) await this.storage.delete(replaced.textKey).catch(() => undefined);
    return 'held';
  }

  private async named(sourceId: string, key: string): Promise<boolean> {
    return !!(await this.db.orm.select({ id: sourceRevision.id }).from(sourceRevision)
      .where(and(eq(sourceRevision.sourceId, sourceId), eq(sourceRevision.storageKey, key))).limit(1))[0];
  }

  /** ADR-0023 §8: what a source's detail says about the raw export of its current revision. */
  async describeRawExport(exec: Exec, row: SourceRow, currentRevisionId: string): Promise<SourceRawExport> {
    if (!isImportedConversation(row)) return { state: 'not_applicable' };
    const current = (await exec.select({
      originalSha256: sourceRevision.originalSha256, originalByteLength: sourceRevision.originalByteLength, originalMediaType: sourceRevision.originalMediaType,
      textMadeBy: sourceRevision.textMadeBy, textMadeByVersion: sourceRevision.textMadeByVersion, originalFrom: sourceRevision.originalFrom,
    }).from(sourceRevision).where(eq(sourceRevision.id, currentRevisionId)))[0];
    const { original, textMadeBy } = current ? toOriginal(current) : { original: null, textMadeBy: null };
    if (!current || !original || !textMadeBy) return { state: 'not_held' };
    return {
      state: 'held', revisionId: currentRevisionId, ...original,
      exportFormat: row.origin.importedFrom as RawExportHeld['exportFormat'],
      conversationId: typeof row.origin.conversationId === 'string' ? row.origin.conversationId : '',
      textMadeBy, upload: uploadOf(current.originalFrom),
    };
  }

  /**
   * The held original of one revision (the current one by default), as a stream of exactly the bytes that were kept,
   * or, with `range`, of the part of them it asks for: only that part is read from storage. For people only: a token
   * and a connector hold `read` too, but an original can hold more than the readable text (every branch of a
   * conversation; a file's pictures, hidden parts and its own bytes), which nothing but a person reading the original
   * is meant to see (ADR-0023 §8, ADR-0025 §7 and open question 8). In AI context it is refused for every source,
   * never-send or not. Every download is audited (`source.original_downloaded`, ADR-0025 §7), a range of it too, with
   * the revision and the bytes' SHA-256 and size, never a file's name.
   */
  async open(
    ctx: RequestContext, sourceId: string, revisionId: string | undefined, ai: boolean, range?: (byteLength: number) => ByteRange | null,
  ): Promise<{ revisionId: string; original: RevisionOriginal; range: ByteRange | null; stream: AsyncIterable<Uint8Array> }> {
    const held = await this.find(ctx, sourceId, revisionId, ai);
    const part = range?.(held.original.byteLength) ?? null;
    const stream = await this.storage.openRead(held.storageKey, part ?? undefined);
    if (!stream) throw missing(held);
    await audit(this.db.orm, ctx, 'source.original_downloaded', 'source', held.sourceId, {
      revisionId: held.revisionId, sha256: held.original.sha256, byteLength: held.original.byteLength, mediaType: held.original.mediaType,
      ...(part ? { range: [part.start, part.end] } : {}),
    });
    return { revisionId: held.revisionId, original: held.original, range: part, stream };
  }

  /**
   * ADR-0023 §8, Structure: one part of an imported conversation's raw export, read as JSON (domain/raw-structure.ts).
   * The same rules as the original itself. The whole of it is read for each answer, up to RAW_STRUCTURE_MAX_BYTES; the
   * answer is a page of rows, a few KB (at most about 24 KB, whatever the export holds).
   */
  async structure(ctx: RequestContext, sourceId: string, query: RawStructureQuery, ai: boolean): Promise<RawStructureView> {
    const held = await this.find(ctx, sourceId, query.revisionId, ai);
    if (held.original.mediaType !== RAW_EXPORT_MEDIA_TYPE) {
      throw new AppError(409, 'original_not_json', 'Structure reads a raw export, which is JSON; this original is another kind of file', {
        sourceId: held.sourceId, revisionId: held.revisionId, mediaType: held.original.mediaType,
      });
    }
    const view: RawStructureView = { revisionId: held.revisionId, sha256: held.original.sha256, state: 'too_large', notJson: null, replaced: false, part: null };
    if (held.original.byteLength > RAW_STRUCTURE_MAX_BYTES) return view;
    const bytes = await this.storage.get(held.storageKey);
    if (!bytes) throw missing(held);
    const { text, replaced } = decodeText(bytes);
    try {
      const part = structureOf(text, query.at, query.from);
      return { ...view, state: part ? 'drawn' : 'no_such_part', replaced, part };
    } catch (error) {
      if (error instanceof JsonShapeError) return { ...view, state: 'not_json', notJson: error.message, replaced };
      throw error;
    }
  }

  /** The revision's held original and where it is kept, for a person who may read it; refused otherwise (see `open`). */
  private async find(ctx: RequestContext, sourceId: string, revisionId: string | undefined, ai: boolean): Promise<HeldOriginal> {
    requireCapability(ctx.actor, 'read');
    const src = await findSource(this.db.orm, ctx.workspace.id, sourceId);
    if (ai) {
      throw new AppError(409, 'original_not_for_ai', 'An original is never given to an AI client: it can hold more than the text POII shows', { sourceId: src.id });
    }
    if (roleOf(ctx.actor) === null) {
      throw new AppError(403, 'forbidden', 'An original is read by a person; tokens and the connector read the readable text');
    }
    const revisions = await this.db.orm.select({
      id: sourceRevision.id, storageKey: sourceRevision.storageKey, originalSha256: sourceRevision.originalSha256,
      originalByteLength: sourceRevision.originalByteLength, originalMediaType: sourceRevision.originalMediaType,
      textMadeBy: sourceRevision.textMadeBy, textMadeByVersion: sourceRevision.textMadeByVersion,
      originalFileName: sourceRevision.originalFileName,
    }).from(sourceRevision).where(eq(sourceRevision.sourceId, src.id)).orderBy(sourceRevision.revisionNo);
    const row = revisionId ? revisions.find(r => r.id === revisionId) : revisions.at(-1);
    if (!row) throw notFound('Revision');
    const { original } = toOriginal(row);
    if (!original || !row.storageKey) {
      throw new AppError(404, 'original_not_held', isImportedConversation(src)
        ? 'The raw export of this revision is not held'
        : 'This revision is its own original: its text is all POII holds of it', { sourceId: src.id, revisionId: row.id });
    }
    return { sourceId: src.id, revisionId: row.id, original, storageKey: row.storageKey };
  }
}
