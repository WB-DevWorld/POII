import { Inject, Injectable } from '@nestjs/common';
import type { SearchHit, SearchPassage, SearchQuery, SearchResponse } from '@poii/contracts';
import { sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { RequestContext } from '../../common/request-context.js';
import { loadRevisionMaps, placesIn } from '../../common/revision-maps.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { findFirstSpan, safeHeadline } from '../../domain/search-span.js';
import { MeaningService } from './meaning.service.js';

type Search = z.output<typeof SearchQuery>;

// Highlights are marked with control characters, then HTML-escaped and turned into <b> (see safeHeadline).
const HEADLINE_OPTIONS = sql`'StartSel=' || chr(2) || ', StopSel=' || chr(3) || ', MaxWords=35, MinWords=12, MaxFragments=2'`;

type SourceHit = {
  id: string; title: string; revision_id: string; rank: number; matching: number;
  ordinal: number; start_char: number; end_char: number; start_line: number; content_text: string; headline: string; truncated: boolean;
};
type RecordHit = {
  id: string; title: string; kind: string; review_state: 'candidate' | 'confirmed' | 'rejected'; rank: number; headline: string; truncated: boolean;
};
/** The one row a hit query returns when it ranked nothing: it carries `truncated` only. */
type NoHit = { id: null; truncated: boolean };

/** 1-based line of `offset` within a passage whose first character is on line `startLine`. */
function lineWithin(text: string, offset: number, startLine: number): number {
  let line = startLine;
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * The query (`query`) and the same query with every phrase read as "all these words" (`loose`). The index keeps no
 * word positions, so a phrase is checked against each passage that holds all its words; the rank limit counts those
 * passages, so that a phrase of common words does not read tens of thousands of them. A query with a negation keeps
 * its phrases: reading a negated phrase as "all these words" would leave real matches out.
 */
function queryCte(q: string): SQL {
  return sql`
    w AS (SELECT websearch_to_tsquery('english', ${q}) AS query),
    q AS (
      SELECT query,
             CASE WHEN query::text ~ '<(-|[0-9]+)>' AND strpos(query::text, '!') = 0
                  THEN regexp_replace(query::text, '<(-|[0-9]+)>', '&', 'g')::tsquery ELSE query END AS loose
      FROM w
    )`;
}

/**
 * The source half of a search: passages of current revisions matching the whole query, best passage per source,
 * ranked and limited before headlines are built. `ai`: never-send sources are not searched. Exported so that the
 * speed measurement (ops/search-speed.ts) can EXPLAIN exactly what the API runs.
 *
 * At most `rankLimit` passages are looked at (see SearchService.search): `found` stops after rankLimit + 1 eligible
 * passages holding all the words (`loose`), in the order the index scan meets them, which is the order the table
 * stores them. Of the first rankLimit by that order, those that match the whole query (phrases included) are ranked;
 * `truncated` says whether there was one more. Filters (workspace, current revision, never-send in AI context) apply
 * before the limit, so it counts only passages this caller may get. When nothing is ranked (no match, or no kept
 * passage has the phrase) the query still returns one row, all nulls but `truncated`, so that an empty answer says
 * whether matches may lie past the limit.
 */
export function sourceHitsQuery(ws: string, q: string, limit: number, ai: boolean, rankLimit: number): SQL {
  const sourceFilter = ai ? sql`AND s.ai_allowed` : sql``;
  return sql`
    WITH ${queryCte(q)},
    found AS MATERIALIZED (
      SELECT p.ctid AS at, p.id, p.source_id, p.revision_id, p.ordinal,
             CASE WHEN q.loose = q.query OR p.search_vector @@ q.query THEN ts_rank(p.search_vector, q.query)::float8 END AS rank
      FROM q, source_passage p
      JOIN source s ON s.id = p.source_id
      JOIN source_revision r ON r.id = p.revision_id
      WHERE p.workspace_id = ${ws} AND s.workspace_id = ${ws} AND p.search_vector @@ q.loose ${sourceFilter}
        AND NOT EXISTS (SELECT 1 FROM source_revision newer WHERE newer.source_id = p.source_id AND newer.revision_no > r.revision_no)
      LIMIT ${rankLimit + 1}
    ),
    matched AS (SELECT * FROM (SELECT * FROM found ORDER BY at LIMIT ${rankLimit}) kept WHERE rank IS NOT NULL),
    best AS (
      SELECT DISTINCT ON (source_id) id, source_id, revision_id, rank, count(*) OVER (PARTITION BY source_id) AS matching
      FROM matched ORDER BY source_id, rank DESC, ordinal
    ),
    top AS (SELECT * FROM best ORDER BY rank DESC, source_id LIMIT ${limit}),
    hit AS (
      SELECT top.source_id AS id, s.title, top.revision_id, top.rank, top.matching::int AS matching,
             p.ordinal, p.start_char, p.end_char, p.start_line, p.content_text,
             ts_headline('english', p.content_text, q.query, ${HEADLINE_OPTIONS}) AS headline
      FROM q, top
      JOIN source_passage p ON p.id = top.id
      JOIN source s ON s.id = top.source_id
    )
    SELECT hit.*, (SELECT count(*) FROM found) > ${rankLimit} AS truncated
    FROM (SELECT 1) one LEFT JOIN hit ON true
    ORDER BY hit.rank DESC, hit.id`;
}

/**
 * The record half of a search; `ai` leaves out never-send records and records citing a never-send source. At most
 * `rankLimit` records holding all the words are looked at, chosen as in sourceHitsQuery.
 */
export function recordHitsQuery(ws: string, q: string, limit: number, ai: boolean, rankLimit: number): SQL {
  const recordFilter = ai
    ? sql`AND r.ai_allowed AND NOT EXISTS (SELECT 1 FROM record_evidence e JOIN source es ON es.id = e.source_id
            WHERE e.record_id = r.id AND es.ai_allowed = false)`
    : sql``;
  return sql`
    WITH ${queryCte(q)},
    found AS MATERIALIZED (
      SELECT r.ctid AS at, r.id,
             CASE WHEN q.loose = q.query OR r.search_vector @@ q.query THEN ts_rank(r.search_vector, q.query)::float8 END AS rank
      FROM q, record r
      WHERE r.workspace_id = ${ws} AND r.search_vector @@ q.loose ${recordFilter}
      LIMIT ${rankLimit + 1}
    ),
    matched AS (SELECT * FROM (SELECT * FROM found ORDER BY at LIMIT ${rankLimit}) kept WHERE rank IS NOT NULL),
    top AS (SELECT id, rank FROM matched ORDER BY rank DESC, id LIMIT ${limit}),
    hit AS (
      SELECT r.id, r.title, r.kind::text AS kind, r.review_state::text AS review_state, top.rank,
             ts_headline('english', r.title || ' ' || r.body, q.query, ${HEADLINE_OPTIONS}) AS headline
      FROM q, top JOIN record r ON r.id = top.id
    )
    SELECT hit.*, (SELECT count(*) FROM found) > ${rankLimit} AS truncated
    FROM (SELECT 1) one LEFT JOIN hit ON true
    ORDER BY hit.rank DESC, hit.id`;
}

/**
 * Run inside the transaction of one search, before its two queries (see SearchService.search). Exported so that the
 * speed measurement EXPLAINs under the same settings.
 */
export const SEARCH_PLANNER_SETTINGS: readonly SQL[] = [sql`SET LOCAL max_parallel_workers_per_gather = 0`];

@Injectable()
export class SearchService {
  private readonly rankLimit: number;

  constructor(
    @Inject(DB) private readonly db: Db, @Inject(SETTINGS) settings: Pick<Settings, 'search'>,
    @Inject(MeaningService) private readonly meaning: MeaningService,
  ) {
    this.rankLimit = settings.search.rankLimit;
  }

  /**
   * websearch_to_tsquery over the passages of current source revisions (ADR-0015 §8), and over records. Deleted
   * sources have no rows to match. A source matches when one of its passages (a message or a paragraph) matches the
   * whole query; its hit is its best passage. Matches are ranked and limited first; headlines are built afterwards,
   * for the hits returned only.
   *
   * Search at size (ADR-0015 §8 target, docs/runbooks/search-speed.md): reading and ranking every match made a very
   * common word take seconds, so at most `rankLimit` passages holding all the words, and as many records, are looked
   * at and ranked when they match (for a phrase, when its words stand together). When more hold them, the first ones
   * in storage order (mostly the order they were added) are looked at and the answer says `truncated: true`. Parallel
   * plans are switched off for these queries: with them, which rows come first would change from one run to the next.
   *
   * `ai` (#18, X-POII-AI-Context): never-send sources and the records derived from them are not searched at all,
   * and no count of them is given (a count would tell whether the query matches never-send content). The limit is
   * applied after that filter, so `truncated` never counts never-send material either.
   *
   * ADR-0025 §3: a hit in a file that is not text names the place of its passage and of its first matching word
   * (`place`: page, sheet and cells, slide or notes, paragraph under its heading), worked out from the revision's map
   * after the hits are chosen, so ranking is unchanged. A text source's hit has no `place` and reads exactly as before.
   * `meaning=1` (ADR-0028) adds `byMeaning`, worked out beside the search by words; everything else stays the same.
   */
  async search(ctx: RequestContext, query: Search, ai = false): Promise<SearchResponse> {
    requireCapability(ctx.actor, 'read');
    const [answer, near] = await Promise.all([this.byWords(ctx, query, ai), query.meaning === '1' ? this.meaning.nearest(ctx, query.q) : null]);
    if (!near) return answer;
    return { ...answer, byMeaning: { state: near.state, hits: await this.meaning.hits(ctx, near.found, new Set(answer.hits.map(h => h.id))) } };
  }

  private async byWords(ctx: RequestContext, query: Search, ai = false): Promise<SearchResponse> {
    const ws = ctx.workspace.id;
    const { rankLimit } = this;
    const { sources, records, maps } = await this.db.orm.transaction(async tx => {
      for (const setting of SEARCH_PLANNER_SETTINGS) await tx.execute(setting);
      const sourceRows = await tx.execute<SourceHit | NoHit>(sourceHitsQuery(ws, query.q, query.limit, ai, rankLimit));
      // Records keep their own whole-record index (title and body are short); headlines also only for the hits returned.
      const recordRows = await tx.execute<RecordHit | NoHit>(recordHitsQuery(ws, query.q, query.limit, ai, rankLimit));
      // The maps of the files among the source hits (none for text sources).
      const hitRevisions = sourceRows.rows.flatMap(row => (row.id !== null ? [row.revision_id] : []));
      return { sources: sourceRows, records: recordRows, maps: await loadRevisionMaps(tx, hitRevisions) };
    }, { accessMode: 'read only' });
    const truncated = Boolean(sources.rows[0]?.truncated) || Boolean(records.rows[0]?.truncated);
    const sourceHits = sources.rows.filter((row): row is SourceHit => row.id !== null);
    const recordHits = records.rows.filter((row): row is RecordHit => row.id !== null);
    const hits: SearchResponse['hits'] = [];
    for (const row of sourceHits) {
      const start = Number(row.start_char);
      const startLine = Number(row.start_line);
      // The first query word inside the best passage, as offsets into the whole revision text.
      const found = findFirstSpan(row.content_text, query.q);
      const span: SearchHit['span'] = found
        ? {
          revisionId: row.revision_id, startChar: start + found.startChar, endChar: start + found.endChar,
          startLine: lineWithin(row.content_text, found.startChar, startLine),
        }
        : null;
      const passage: SearchPassage = { revisionId: row.revision_id, ordinal: Number(row.ordinal), startChar: start, endChar: Number(row.end_char), startLine };
      const map = maps.get(row.revision_id);
      if (map) {
        // Revisions never change, so the text a sheet or a paragraph needs is read after the search's transaction.
        const [passagePlace, spanPlace] = await placesIn(this.db.orm, row.revision_id, map, span ? [passage, span] : [passage]);
        if (passagePlace) passage.place = passagePlace;
        if (span && spanPlace) span.place = spanPlace;
      }
      hits.push({
        type: 'source' as const,
        id: row.id,
        title: row.title,
        headline: safeHeadline(row.headline),
        rank: Number(row.rank),
        span,
        reviewState: null,
        kind: null,
        passage,
        matchingPassages: Number(row.matching),
      });
    }
    hits.push(
      ...recordHits.map(row => ({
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
    );
    hits.sort((a, b) => b.rank - a.rank);
    return { query: query.q, hits: hits.slice(0, query.limit), truncated, rankLimit };
  }
}
