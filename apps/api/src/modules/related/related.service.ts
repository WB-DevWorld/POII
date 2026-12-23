// How records relate (owner request 2026-12-23). Registered only while POII_RELATED_RECORDS_ENABLED=true
// (app.module.ts). Read only: it shows links POII already holds and never makes, confirms or changes one.
//  - replaces / replaced_by: `record.supersedes_record_id`, or an approval naming the record as its antecedent
//  - same_source: both records cite a passage of the same source (record_evidence)
//  - same_label: both records carry the same confirmed label (a suggested label is not a fact yet)
import { Inject, Injectable } from '@nestjs/common';
import { relationKinds, type RelatedRecordItem, type RelatedRecordSummary, type RelatedRecordsResponse, RelatedRecordsQuery } from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { requireCapability } from '../../authorization/authorization.js';
import { notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { record } from '../../db/schema/index.js';
import { countsNow } from '../views/views.service.js';

type Query = z.output<typeof RelatedRecordsQuery>;

const KIND_ORDER = sql.raw(`ARRAY[${relationKinds.map(k => `'${k}'`).join(', ')}]`);

@Injectable()
export class RelatedService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * The records around one record, closest first: replacements, then the most shared sources and labels, then the
   * newest. Two queries whatever the page, run together. A caller working for an AI (an AI assistant, or a request
   * with the X-POII-AI-Context header) never sees a record that quotes a never-send source.
   */
  async related(ctx: RequestContext, recordId: string, query: Query, ai: boolean): Promise<RelatedRecordsResponse> {
    requireCapability(ctx.actor, 'read');
    const forAi = ai || ctx.actor.kind === 'ai_assistant';
    const ws = ctx.workspace.id;
    const [targetRows, listRows] = await Promise.all([
      this.db.orm.select({
        id: record.id, kind: record.kind, title: record.title, reviewState: record.reviewState, aiAllowed: record.aiAllowed,
        countsNow: sql<boolean>`(${and(...countsNow())})`,
      }).from(record).where(and(eq(record.id, recordId), eq(record.workspaceId, ws))),
      this.db.orm.execute(sql`
        WITH rel AS (
          SELECT r.supersedes_record_id AS id, 'replaces' AS kind, 0 AS n FROM record r
            WHERE r.id = ${recordId} AND r.workspace_id = ${ws} AND r.supersedes_record_id IS NOT NULL
          UNION ALL
          SELECT a.antecedent_record_id, 'replaces', 0 FROM approval a
            WHERE a.record_id = ${recordId} AND a.antecedent_record_id IS NOT NULL
          UNION ALL
          SELECT r.id, 'replaced_by', 0 FROM record r WHERE r.supersedes_record_id = ${recordId} AND r.workspace_id = ${ws}
          UNION ALL
          SELECT a.record_id, 'replaced_by', 0 FROM approval a WHERE a.antecedent_record_id = ${recordId}
          UNION ALL
          SELECT e2.record_id, 'same_source', count(DISTINCT e2.source_id)::int FROM record_evidence e1
            JOIN record_evidence e2 ON e2.source_id = e1.source_id AND e2.record_id <> e1.record_id
            WHERE e1.record_id = ${recordId} AND e1.source_id IS NOT NULL
            GROUP BY e2.record_id
          UNION ALL
          SELECT l2.record_id, 'same_label', count(DISTINCT l2.label_id)::int FROM label_assignment l1
            JOIN label_assignment l2 ON l2.label_id = l1.label_id AND l2.record_id IS NOT NULL
              AND l2.record_id <> l1.record_id AND l2.state = 'confirmed'
            WHERE l1.record_id = ${recordId} AND l1.state = 'confirmed' AND l1.workspace_id = ${ws}
            GROUP BY l2.record_id
        ), grouped AS (
          SELECT id,
            array_agg(DISTINCT kind) AS kinds,
            COALESCE(max(n) FILTER (WHERE kind = 'same_source'), 0) AS shared_sources,
            COALESCE(max(n) FILTER (WHERE kind = 'same_label'), 0) AS shared_labels,
            bool_or(kind IN ('replaces', 'replaced_by')) AS replacement
          FROM rel WHERE id <> ${recordId} GROUP BY id
        )
        SELECT g.id, g.kinds, g.shared_sources, g.shared_labels,
          ${record.kind} AS kind, ${record.title} AS title, ${record.reviewState} AS review_state,
          (${and(...countsNow())}) AS counts_now,
          count(*) OVER () AS total
        FROM grouped g JOIN ${record} ON ${record.id} = g.id
        WHERE ${and(eq(record.workspaceId, ws), forAi ? eq(record.aiAllowed, true) : undefined)}
        ORDER BY g.replacement DESC, g.shared_sources + g.shared_labels DESC, ${record.recordedAt} DESC, ${record.id} ASC
        LIMIT ${query.limit} OFFSET ${query.offset}
      `),
    ]);
    const target = targetRows[0];
    if (!target || (forAi && !target.aiAllowed)) throw notFound('Record');
    const list = listRows.rows as Array<Record<string, unknown>>;
    let total = list.length ? Number(list[0]!.total) : 0;
    if (!list.length && query.offset > 0) total = (await this.related(ctx, recordId, { limit: 1, offset: 0 }, ai)).total;
    const order = (k: string) => relationKinds.indexOf(k as typeof relationKinds[number]);
    const items: RelatedRecordItem[] = list.map(r => ({
      record: {
        id: String(r.id), kind: r.kind as RelatedRecordSummary['kind'], title: String(r.title),
        reviewState: r.review_state as RelatedRecordSummary['reviewState'], countsNow: r.counts_now === true,
      },
      relations: (pgArray(r.kinds) as RelatedRecordItem['relations']).sort((a, b) => order(a) - order(b)),
      sharedSources: Number(r.shared_sources),
      sharedLabels: Number(r.shared_labels),
    }));
    return {
      record: { id: target.id, kind: target.kind, title: target.title, reviewState: target.reviewState, countsNow: target.countsNow === true },
      items, total, limit: query.limit, offset: query.offset,
    };
  }
}

/** node-postgres returns a text[] from array_agg as an array, or as `{a,b}` text for an unknown type. */
function pgArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  const text = String(value ?? '');
  return text.replace(/^\{|\}$/g, '').split(',').filter(Boolean);
}
