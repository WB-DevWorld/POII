import { Inject, Injectable } from '@nestjs/common';
import type { SearchQuery, SearchResponse } from '@poii/contracts';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Db } from '../../db/client.js';
import { findFirstSpan, safeHeadline } from '../../domain/search-span.js';

type Search = z.output<typeof SearchQuery>;

// Highlights are marked with control characters, then HTML-escaped and turned into <b> (see safeHeadline).
const HEADLINE_OPTIONS = sql`'StartSel=' || chr(2) || ', StopSel=' || chr(3) || ', MaxWords=35, MinWords=12, MaxFragments=2'`;

type SourceHit = {
  id: string; title: string; revision_id: string; rank: number; matching: number;
  ordinal: number; start_char: number; end_char: number; start_line: number; content_text: string; headline: string;
};
type RecordHit = { id: string; title: string; kind: string; review_state: 'candidate' | 'confirmed' | 'rejected'; rank: number; headline: string };

/** 1-based line of `offset` within a passage whose first character is on line `startLine`. */
function lineWithin(text: string, offset: number, startLine: number): number {
  let line = startLine;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * The source half of a search: passages of current revisions matching the whole query, best passage per source,
 * ranked and limited before headlines are built. `ai`: never-send sources are not searched. Exported so that the
 * speed measurement (ops/search-speed.ts) can EXPLAIN exactly what the API runs.
 */
export function sourceHitsQuery(ws: string, q: string, limit: number, ai: boolean): SQL {
  const sourceFilter = ai ? sql`AND s.ai_allowed` : sql``;
  return sql`
    WITH q AS (SELECT websearch_to_tsquery('english', ${q}) AS query),
    matched AS (
      SELECT p.id, p.source_id, p.revision_id, p.ordinal, ts_rank(p.search_vector, q.query)::float8 AS rank
      FROM q, source_passage p
      JOIN source s ON s.id = p.source_id
      JOIN source_revision r ON r.id = p.revision_id
      WHERE p.workspace_id = ${ws} AND s.workspace_id = ${ws} AND p.search_vector @@ q.query ${sourceFilter}
        AND NOT EXISTS (SELECT 1 FROM source_revision newer WHERE newer.source_id = p.source_id AND newer.revision_no > r.revision_no)
    ),
    best AS (
      SELECT DISTINCT ON (source_id) id, source_id, revision_id, rank, count(*) OVER (PARTITION BY source_id) AS matching
      FROM matched ORDER BY source_id, rank DESC, ordinal
    ),
    top AS (SELECT * FROM best ORDER BY rank DESC, source_id LIMIT ${limit})
    SELECT top.source_id AS id, s.title, top.revision_id, top.rank, top.matching::int AS matching,
           p.ordinal, p.start_char, p.end_char, p.start_line, p.content_text,
           ts_headline('english', p.content_text, q.query, ${HEADLINE_OPTIONS}) AS headline
    FROM q, top
    JOIN source_passage p ON p.id = top.id
    JOIN source s ON s.id = top.source_id
    ORDER BY top.rank DESC, top.source_id`;
}

/** The record half of a search; `ai` leaves out never-send records and records citing a never-send source. */
export function recordHitsQuery(ws: string, q: string, limit: number, ai: boolean): SQL {
  const recordFilter = ai
    ? sql`AND r.ai_allowed AND NOT EXISTS (SELECT 1 FROM record_evidence e JOIN source es ON es.id = e.source_id
            WHERE e.record_id = r.id AND es.ai_allowed = false)`
    : sql``;
  return sql`
    WITH q AS (SELECT websearch_to_tsquery('english', ${q}) AS query),
    top AS (
      SELECT r.id, ts_rank(r.search_vector, q.query)::float8 AS rank
      FROM q, record r
      WHERE r.workspace_id = ${ws} AND r.search_vector @@ q.query ${recordFilter}
      ORDER BY rank DESC, r.id LIMIT ${limit}
    )
    SELECT r.id, r.title, r.kind::text AS kind, r.review_state::text AS review_state, top.rank,
           ts_headline('english', r.title || ' ' || r.body, q.query, ${HEADLINE_OPTIONS}) AS headline
    FROM q, top JOIN record r ON r.id = top.id
    ORDER BY top.rank DESC, r.id`;
}

@Injectable()
export class SearchService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * websearch_to_tsquery over the passages of current source revisions (ADR-0015 §8), and over records. Deleted
   * sources have no rows to match. A source matches when one of its passages (a message or a paragraph) matches the
   * whole query; its hit is its best passage. Matches are ranked and limited first; headlines are built afterwards,
   * for the hits returned only.
   * `ai` (#18, X-POII-AI-Context): never-send sources and the records derived from them are not searched at all,
   * and no count of them is given (a count would tell whether the query matches never-send content).
   */
  async search(ctx: RequestContext, query: Search, ai = false): Promise<SearchResponse> {
    requireCapability(ctx.actor, 'read');
    const ws = ctx.workspace.id;
    const sources = await this.db.orm.execute<SourceHit>(sourceHitsQuery(ws, query.q, query.limit, ai));
    // Records keep their own whole-record index (title and body are short); headlines also only for the hits returned.
    const records = await this.db.orm.execute<RecordHit>(recordHitsQuery(ws, query.q, query.limit, ai));
    const hits: SearchResponse['hits'] = [
      ...sources.rows.map(row => {
        const start = Number(row.start_char);
        const startLine = Number(row.start_line);
        // The first query word inside the best passage, as offsets into the whole revision text.
        const found = findFirstSpan(row.content_text, query.q);
        const span = found
          ? {
            revisionId: row.revision_id, startChar: start + found.startChar, endChar: start + found.endChar,
            startLine: lineWithin(row.content_text, found.startChar, startLine),
          }
          : null;
        return {
          type: 'source' as const,
          id: row.id,
          title: row.title,
          headline: safeHeadline(row.headline),
          rank: Number(row.rank),
          span,
          reviewState: null,
          kind: null,
          passage: { revisionId: row.revision_id, ordinal: Number(row.ordinal), startChar: start, endChar: Number(row.end_char), startLine },
          matchingPassages: Number(row.matching),
        };
      }),
      ...records.rows.map(row => ({
        type: 'record' as const,
        id: row.id,
        title: row.title,
        headline: safeHeadline(row.headline),
        rank: Number(row.rank),
        span: null,
        reviewState: row.review_state,
        kind: row.kind,
        passage: null,
        matchingPassages: null,
      })),
    ];
    hits.sort((a, b) => b.rank - a.rank);
    return { query: query.q, hits: hits.slice(0, query.limit) };
  }
}
