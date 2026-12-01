import { Inject, Injectable } from '@nestjs/common';
import {
  RECOGNITION_MAX_SOURCES, type IdentifierKind, type RecognitionMatch, type RecognitionQuery, type RecognitionSameSource, type RecognitionView,
} from '@poii/contracts';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { assertSourceReadableByAi } from '../../ai/disclosure.js';
import { notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Db } from '../../db/client.js';
import { sourceIdentifier, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { COMPARED_PASSAGE_KINDS, MIN_COMPARED_PASSAGE_CHARS } from '../../domain/passages.js';
import { findSource, revisionsOf } from './sources.repository.js';

type Recognition = z.output<typeof RecognitionQuery>;
type MatchRow = { source_id: string; title: string; revision_id: string; revision_no: number; is_current: boolean };

const toMatch = (row: MatchRow): RecognitionMatch => ({
  sourceId: row.source_id, title: row.title, revisionId: row.revision_id, revisionNo: Number(row.revision_no), isCurrentRevision: row.is_current,
});

/**
 * ADR-0015 §6: what POII already holds of one revision. Level 1 (same bytes), level 2 (same text after
 * normalisation), level 4 (shared passages) and level 5 (the same source: link, DOI, ISBN, title and author). Read only: recognition links, it never merges, deletes or changes
 * anything. Every query is scoped to the request's workspace (ADR-0016 §1).
 * `ai` (#18, X-POII-AI-Context): a never-send source is refused (409 ai_not_allowed), and never-send sources are left
 * out of every match and of the share, uncounted: the revision's text can be chosen by the caller (a pasted source),
 * so a count would tell an AI whether never-send material holds that text, as a search count would.
 */
@Injectable()
export class RecognitionService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async recognise(ctx: RequestContext, id: string, query: Recognition, ai = false): Promise<RecognitionView> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const ws = ctx.workspace.id;
    const src = await findSource(exec, ws, id);
    if (ai) assertSourceReadableByAi(src);
    const revisions = await revisionsOf(exec, id);
    const current = revisions[revisions.length - 1]!;
    const meta = query.revisionId ? revisions.find(r => r.id === query.revisionId) : current;
    if (!meta) throw notFound('Revision');
    const normalised = (await exec.select({ h: sourceRevision.normalisedSha256 }).from(sourceRevision)
      .where(and(eq(sourceRevision.id, meta.id), eq(sourceRevision.sourceId, id))))[0]?.h ?? null;
    const allowed = ai ? sql`AND s.ai_allowed` : sql``;

    // Other sources with a revision of the same bytes, or of the same normalised text: each source once, with its
    // newest matching revision.
    const sameBy = async (column: 'content_sha256' | 'normalised_sha256', hash: string) => (await exec.execute<MatchRow>(sql`
      SELECT DISTINCT ON (s.id) s.id AS source_id, s.title, r.id AS revision_id, r.revision_no,
             NOT EXISTS (SELECT 1 FROM source_revision n WHERE n.source_id = s.id AND n.revision_no > r.revision_no) AS is_current
      FROM source_revision r JOIN source s ON s.id = r.source_id
      WHERE s.workspace_id = ${ws} AND s.id <> ${id} AND r.${sql.identifier(column)} = ${hash} ${allowed}
      ORDER BY s.id, r.revision_no DESC`)).rows.map(toMatch);
    const sameBytes = await sameBy('content_sha256', meta.contentSha256);
    const sameText = normalised
      ? (await sameBy('normalised_sha256', normalised)).filter(m => !sameBytes.some(b => b.sourceId === m.sourceId))
      : [];

    // Level 4: the compared passages of this revision (messages and paragraphs long enough to say something) whose
    // normalised hash a passage of another source shares.
    const comparable = sql`kind::text IN (${sql.join(COMPARED_PASSAGE_KINDS.map(k => sql`${k}`), sql`, `)})
      AND end_char - start_char >= ${MIN_COMPARED_PASSAGE_CHARS}`;
    const counts = (await exec.execute<{ total: number; compared: number }>(sql`
      SELECT count(*)::int AS total, count(*) FILTER (WHERE ${comparable})::int AS compared
      FROM source_passage WHERE revision_id = ${meta.id} AND workspace_id = ${ws}`)).rows[0]!;
    const shared = (await exec.execute<{ source_id: string | null; title: string | null; shared: number }>(sql`
      WITH mine AS (
        SELECT ordinal, normalised_sha256 FROM source_passage
        WHERE revision_id = ${meta.id} AND workspace_id = ${ws} AND ${comparable}
      ),
      pairs AS (
        SELECT DISTINCT m.ordinal, o.source_id
        FROM mine m
        JOIN source_passage o ON o.workspace_id = ${ws} AND o.normalised_sha256 = m.normalised_sha256 AND o.source_id <> ${id}
        JOIN source s ON s.id = o.source_id AND s.workspace_id = ${ws} ${allowed}
      )
      SELECT p.source_id, s.title, count(*)::int AS shared FROM pairs p JOIN source s ON s.id = p.source_id GROUP BY p.source_id, s.title
      UNION ALL
      SELECT NULL, NULL, count(DISTINCT ordinal)::int FROM pairs`)).rows;
    const total = shared.find(r => r.source_id === null)!;
    const bySource = shared.filter(r => r.source_id !== null)
      .map(r => ({ sourceId: r.source_id!, title: r.title!, sharedPassageCount: Number(r.shared) }))
      .sort((a, b) => b.sharedPassageCount - a.sharedPassageCount || a.sourceId.localeCompare(b.sourceId));
    const compared = Number(counts.compared);
    const sharedCount = Number(total.shared);
    const identifiers = await this.identifiersOf(exec, meta.id);
    const sameSource = await this.sameSource(exec, ws, id, meta.id, ai);

    return {
      sourceId: id,
      revisionId: meta.id,
      revisionNo: meta.revisionNo,
      isCurrentRevision: meta.id === current.id,
      contentSha256: meta.contentSha256,
      normalisedSha256: normalised,
      indexed: normalised !== null,
      sameBytes,
      sameText,
      overlap: {
        passageCount: Number(counts.total),
        comparedPassageCount: compared,
        sharedPassageCount: sharedCount,
        share: compared ? sharedCount / compared : 0,
        minPassageChars: MIN_COMPARED_PASSAGE_CHARS,
        sourceCount: bySource.length,
        sources: bySource.slice(0, RECOGNITION_MAX_SOURCES),
      },
      identifiers,
      sameSource: sameSource.slice(0, RECOGNITION_MAX_SOURCES),
    };
  }

  private async identifiersOf(exec: Exec, revisionId: string) {
    return exec.select({ kind: sourceIdentifier.kind, value: sourceIdentifier.value }).from(sourceIdentifier)
      .where(eq(sourceIdentifier.revisionId, revisionId)).orderBy(asc(sourceIdentifier.kind), asc(sourceIdentifier.value));
  }

  /** Level 5: other sources with an identifier of this revision (in any of their revisions), most shared first. */
  private async sameSource(exec: Exec, ws: string, sourceId: string, revisionId: string, ai: boolean): Promise<RecognitionSameSource[]> {
    const rows = (await exec.execute<{ source_id: string; title: string; kind: IdentifierKind; value: string }>(sql`
      SELECT DISTINCT i.source_id, s.title, i.kind::text AS kind, i.value
      FROM source_identifier i JOIN source s ON s.id = i.source_id
      WHERE i.workspace_id = ${ws} AND i.source_id <> ${sourceId} ${ai ? sql`AND s.ai_allowed` : sql``}
        AND (i.kind, i.value) IN (SELECT kind, value FROM source_identifier WHERE revision_id = ${revisionId})
      ORDER BY i.source_id, kind, value`)).rows;
    const by = new Map<string, RecognitionSameSource>();
    for (const r of rows) {
      const entry = by.get(r.source_id) ?? { sourceId: r.source_id, title: r.title, identifiers: [] };
      entry.identifiers.push({ kind: r.kind, value: r.value });
      by.set(r.source_id, entry);
    }
    return [...by.values()].sort((a, b) => b.identifiers.length - a.identifiers.length || a.sourceId.localeCompare(b.sourceId));
  }

  /**
   * For recognition's suggestions on arrival: other sources with the same normalised text (level 2) or identified the
   * same way (level 5) as the source's current revision.
   */
  async sameAs(exec: Exec, ws: string, sourceId: string): Promise<Array<{ sourceId: string; level: 2 | 5; identifiers?: Array<{ kind: IdentifierKind; value: string }> }>> {
    const current = (await exec.select({ id: sourceRevision.id, normalised: sourceRevision.normalisedSha256 }).from(sourceRevision)
      .where(eq(sourceRevision.sourceId, sourceId)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0];
    if (!current) return [];
    const out: Array<{ sourceId: string; level: 2 | 5; identifiers?: Array<{ kind: IdentifierKind; value: string }> }> = [];
    if (current.normalised) {
      const same = (await exec.execute<{ source_id: string }>(sql`
        SELECT DISTINCT r.source_id FROM source_revision r JOIN source s ON s.id = r.source_id
        WHERE s.workspace_id = ${ws} AND r.source_id <> ${sourceId} AND r.normalised_sha256 = ${current.normalised}
        ORDER BY r.source_id LIMIT ${RECOGNITION_MAX_SOURCES}`)).rows;
      for (const r of same) out.push({ sourceId: r.source_id, level: 2 });
    }
    for (const m of (await this.sameSource(exec, ws, sourceId, current.id, false)).slice(0, RECOGNITION_MAX_SOURCES)) {
      if (!out.some(o => o.sourceId === m.sourceId)) out.push({ sourceId: m.sourceId, level: 5, identifiers: m.identifiers });
    }
    return out;
  }
}
