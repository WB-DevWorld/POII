import { Inject, Injectable } from '@nestjs/common';
import type { EvidenceView, SearchPageRecord, SearchPageResponse, SearchPageSource, SearchQuery, SourceFiling } from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { requireCapability } from '../../authorization/authorization.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { record, source, sourceRevision } from '../../db/schema/index.js';
import { OrganiseService } from '../organise/organise.service.js';
import { loadEvidence, toSummaries } from '../records/records.repository.js';
import { SearchService } from './search.service.js';

type Search = z.output<typeof SearchQuery>;

/** The passage a record row quotes: the first evidence marked primary, else the first (as the current decisions pick it). */
export function primaryEvidence(evidence: readonly EvidenceView[] | undefined): EvidenceView | null {
  return evidence?.find(e => e.role === 'primary') ?? evidence?.[0] ?? null;
}

/**
 * The search page in one answer (project API rules, 14 Dec 2026): the search, then what its rows show beyond each hit,
 * read with a fixed number of batched queries (sources and their newest revisions, records with who said them and
 * their evidence, and the filing of every source named), never one query per hit. The web page used to ask for each
 * record, each source and each source's filing separately: up to about 150 calls in three rounds for one search.
 */
@Injectable()
export class SearchPageService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SearchService) private readonly searchService: SearchService,
    @Inject(OrganiseService) private readonly organise: OrganiseService,
  ) {}

  /**
   * `ai` (#18, X-POII-AI-Context): the search leaves never-send material out as `GET /v1/search` does, so every row is
   * of material an AI may read; `filings` is left empty, because a project or folder name can be withheld from an AI
   * (ADR-0021 §5) and this answer does not work that out.
   */
  async page(ctx: RequestContext, query: Search, ai = false): Promise<SearchPageResponse> {
    requireCapability(ctx.actor, 'read');
    const ws = ctx.workspace.id;
    const search = await this.searchService.search(ctx, query, ai);
    const shown = [...search.hits, ...(search.byMeaning?.hits ?? [])];
    const sourceHits = shown.filter(h => h.type === 'source');
    const recordIds = shown.filter(h => h.type === 'record').map(h => h.id);

    const [sources, records] = await Promise.all([
      this.sources(ws, sourceHits.map(h => ({ id: h.id, revisionId: h.passage?.revisionId ?? null }))),
      this.records(ws, recordIds),
    ]);
    const quoted = records.flatMap(r => (r.primaryEvidence?.sourceId ? [r.primaryEvidence.sourceId] : []));
    const named = [...new Set([...sourceHits.map(h => h.id), ...quoted])];
    const filings: SourceFiling[] = ai ? [] : [...(await this.organise.filingOf(this.db.orm, ws, named)).values()];
    return { search, sources, records, filings };
  }

  private async sources(ws: string, hits: Array<{ id: string; revisionId: string | null }>): Promise<SearchPageSource[]> {
    if (!hits.length) return [];
    const rows = await this.db.orm.select({ id: source.id, aiAllowed: source.aiAllowed, createdAt: source.createdAt })
      .from(source).where(and(eq(source.workspaceId, ws), inArray(source.id, hits.map(h => h.id))));
    const revisionIds = hits.flatMap(h => (h.revisionId ? [h.revisionId] : []));
    const revisions = revisionIds.length
      ? new Map((await this.db.orm.select({ id: sourceRevision.id, createdAt: sourceRevision.createdAt }).from(sourceRevision)
        .innerJoin(source, eq(source.id, sourceRevision.sourceId))
        .where(and(eq(source.workspaceId, ws), inArray(sourceRevision.id, revisionIds)))).map(r => [r.id, r.createdAt]))
      : new Map<string, Date>();
    const byId = new Map(rows.map(r => [r.id, r]));
    return hits.flatMap(h => {
      const row = byId.get(h.id);
      if (!row) return [];
      const at = h.revisionId ? revisions.get(h.revisionId) : undefined;
      return [{ id: row.id, aiAllowed: row.aiAllowed, createdAt: iso(row.createdAt)!, revisionCreatedAt: at ? iso(at) : null }];
    });
  }

  private async records(ws: string, ids: string[]): Promise<SearchPageRecord[]> {
    if (!ids.length) return [];
    const rows = await this.db.orm.select().from(record).where(and(eq(record.workspaceId, ws), inArray(record.id, ids)));
    const [summaries, evidence] = await Promise.all([toSummaries(this.db.orm, rows), loadEvidence(this.db.orm, rows.map(r => r.id))]);
    const byId = new Map(summaries.map(s => [s.id, s]));
    return ids.flatMap(id => {
      const s = byId.get(id);
      if (!s) return [];
      return [{
        id: s.id, statedByDisplayName: s.statedByDisplayName, recordedAt: s.recordedAt, aiAllowed: s.aiAllowed,
        supersededByReviewState: s.supersededByReviewState, primaryEvidence: primaryEvidence(evidence.get(id)),
      }];
    });
  }
}
