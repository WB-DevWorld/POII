import { Inject, Injectable } from '@nestjs/common';
import type { SearchHit, SearchMeaning } from '@poii/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { itemQualifies } from '../../ai/disclosure-meaning.js';
import { failureFacts } from '../../common/background-failure.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, EMBEDDING_PORT } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { safeHeadline } from '../../domain/search-span.js';
import { signBits, similarity } from '../../meaning/vectors.js';
import { EmbeddingUnavailable, type EmbeddingPort } from '../../ports/embedding.js';
import { readable, somethingWaits } from './meaning-indexer.service.js';

/** The most results found by meaning alone that one search adds. */
export const MEANING_HITS = 10;
/** How many of the nearest vectors by sign the API puts in exact order. */
export const NEAREST = 400;
/** Below this a passage is not about what was asked. Measured in docs/adr/0028-search-by-meaning.md. */
export const MIN_SIMILARITY = 0.35;
/** A person waits for a search: without an answer from the model by then, the words' results go out alone. */
const QUERY_TIMEOUT_MS = 1_500;
const SNIPPET_CHARS = 240;

/** Quotation marks, a minus sign or OR ask for exact words: meaning has nothing to add to that. */
export function asksForWords(q: string): boolean {
  return /["“”„]/.test(q) || /(?:^|\s)-\S/.test(q) || /\sor\s/i.test(q);
}

/** The first words of a text on one line, cut at a space. */
export function snippet(text: string, max = SNIPPET_CHARS): string {
  const line = readable(text).replace(/\s+/g, ' ');
  if (line.length <= max) return line;
  const cut = line.slice(0, max).replace(/[\ud800-\udbff]$/, '');
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

/**
 * The nearest vectors by how many signs differ. The items are chosen first, by what still qualifies now, so a source
 * marked never-send since it was read is not even looked at. Exported so that a measurement can EXPLAIN it.
 */
export function nearestQuery(ws: string, model: string, signs: string, limit = NEAREST): SQL {
  return sql`
    WITH items AS MATERIALIZED (SELECT i.id, i.source_id, i.record_id FROM meaning_item i WHERE i.workspace_id = ${ws} AND ${itemQualifies(model)}),
    nearest AS (
      SELECT v.id, items.source_id, items.record_id, bit_count(v.signs # ${signs}::bit(384)) AS far
      FROM items JOIN meaning_vector v ON v.item_id = items.id ORDER BY far, v.id LIMIT ${limit}
    )
    SELECT nearest.source_id, nearest.record_id, v.passage_id, v.numbers FROM nearest JOIN meaning_vector v ON v.id = nearest.id`;
}

type Near = { source_id: string | null; record_id: string | null; passage_id: string | null; numbers: Buffer };
type SourceRow = {
  passage_id: string; id: string; title: string; revision_id: string; ordinal: number; start_char: number; end_char: number; start_line: number; content_text: string;
};
type RecordRow = { id: string; title: string; body: string; kind: string; review_state: 'candidate' | 'confirmed' | 'rejected' };

/**
 * ADR-0028: the part of a search that goes by meaning, beside the search by words and never changing it. The query is
 * read by the same model on POII's own server; nothing is sent to a provider.
 */
@Injectable()
export class MeaningService {
  constructor(@Inject(DB) private readonly db: Db, @Inject(EMBEDDING_PORT) private readonly embedding: EmbeddingPort | null) {}

  /** Best first, before what the words already found is left out. Null: off, or the query asks for exact words. Never rejects. */
  async nearest(ctx: RequestContext, q: string): Promise<{ state: SearchMeaning['state']; found: Found[] } | null> {
    if (!this.embedding || asksForWords(q)) return null;
    const ws = ctx.workspace.id;
    try {
      const { model } = this.embedding;
      const query = await this.embedding.embedQuery(q, QUERY_TIMEOUT_MS);
      const [near, waits] = await Promise.all([
        this.db.orm.execute<Near>(nearestQuery(ws, model, signBits(query))), somethingWaits(this.db.orm, ws, model),
      ]);
      const best = new Map<string, Found>();
      for (const row of near.rows) {
        const id = (row.source_id ?? row.record_id)!;
        const rank = similarity(query, row.numbers);
        if (rank >= MIN_SIMILARITY && rank > (best.get(id)?.rank ?? 0)) best.set(id, { id, passageId: row.passage_id, rank });
      }
      return { state: waits ? 'reading' : 'ready', found: [...best.values()].sort((a, b) => b.rank - a.rank || (a.id < b.id ? -1 : 1)) };
    } catch (error) {
      // Never the message: a query error's holds its parameters. The words' results stand.
      if (!(error instanceof EmbeddingUnavailable)) console.warn(JSON.stringify({ event: 'meaning.search.failed', ...failureFacts(error) }));
      return { state: 'unavailable', found: [] };
    }
  }

  /** The best of `found` that the words did not find, as hits. */
  async hits(ctx: RequestContext, found: readonly Found[], known: ReadonlySet<string>): Promise<SearchHit[]> {
    const chosen = found.filter(f => !known.has(f.id)).slice(0, MEANING_HITS);
    const passageIds = chosen.flatMap(f => (f.passageId ? [f.passageId] : []));
    const recordIds = chosen.flatMap(f => (f.passageId ? [] : [f.id]));
    const list = (ids: string[]) => sql.join(ids.map(id => sql`${id}`), sql`, `);
    const [sources, records] = await Promise.all([
      passageIds.length ? this.db.orm.execute<SourceRow>(sql`
        SELECT p.id AS passage_id, s.id, s.title, p.revision_id, p.ordinal, p.start_char, p.end_char, p.start_line, p.content_text
        FROM source_passage p JOIN source s ON s.id = p.source_id
        WHERE s.workspace_id = ${ctx.workspace.id} AND s.ai_allowed AND p.id IN (${list(passageIds)})`) : { rows: [] },
      recordIds.length ? this.db.orm.execute<RecordRow>(sql`
        SELECT id, title, body, kind::text AS kind, review_state::text AS review_state FROM record
        WHERE workspace_id = ${ctx.workspace.id} AND ai_allowed AND id IN (${list(recordIds)})`) : { rows: [] },
    ]);
    const passageOf = new Map(sources.rows.map(r => [r.passage_id, r]));
    const recordOf = new Map(records.rows.map(r => [r.id, r]));
    return chosen.flatMap((f): SearchHit[] => {
      const p = f.passageId ? passageOf.get(f.passageId) : undefined;
      if (p) {
        return [{
          type: 'source', id: p.id, title: p.title, headline: safeHeadline(snippet(p.content_text)), rank: f.rank, span: null, reviewState: null, kind: null,
          passage: { revisionId: p.revision_id, ordinal: p.ordinal, startChar: p.start_char, endChar: p.end_char, startLine: p.start_line },
          matchingPassages: null,
        }];
      }
      const r = f.passageId ? undefined : recordOf.get(f.id);
      return r ? [{
        type: 'record', id: r.id, title: r.title, headline: safeHeadline(snippet(r.body || r.title)), rank: f.rank, span: null, reviewState: r.review_state, kind: r.kind,
        passage: null, matchingPassages: null,
      }] : [];
    });
  }
}

/** A source (by its nearest passage) or a record, with how near it is. */
export interface Found {
  id: string;
  passageId: string | null;
  rank: number;
}
