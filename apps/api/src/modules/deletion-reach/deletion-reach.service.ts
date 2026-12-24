// What a deletion could not reach (KI-12): for each deleted source, the exports made before that still open, and the chat
// answers that were given a passage of it. Read only, ids and counts only: no title and no text of what was deleted.
import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_INSTRUCTIONS_FORMAT, DELETION_REACH_PACKS_SHOWN, deletionReachNotLookedAt, type DeletionReachExport, type DeletionReachQuery,
  type DeletionReachResponse,
} from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';

type Row = {
  id: string; deleted_at: string | Date; deleted_by: string; reason: string | null; total: number; answers: number; export_count: number;
  exports: Array<{ id: string; format: string | null; at: string; quotes: boolean }>;
};

@Injectable()
export class DeletionReachService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * One query for the whole page. A context pack names the sources it quotes in its manifest (`included`); the files for
   * coding agents name records, so there the records that quoted the source count. Backups are not looked at here.
   */
  async list(ctx: RequestContext, query: DeletionReachQuery): Promise<DeletionReachResponse> {
    requireCapability(ctx.actor, 'delete');
    const ws = ctx.workspace.id;
    const { rows } = await this.db.orm.execute<Row>(sql`
      WITH gone AS MATERIALIZED (
        SELECT t.id, t.deleted_at, t.reason, a.display_name AS deleted_by
        FROM source_tombstone t JOIN actor a ON a.id = t.deleted_by_actor_id
        WHERE t.workspace_id = ${ws} ORDER BY t.deleted_at DESC, t.id DESC LIMIT ${query.limit} OFFSET ${query.offset}
      ),
      citing AS MATERIALIZED (
        SELECT DISTINCT e.original_source_id AS source_id, e.record_id::text AS record_id
        FROM record_evidence e JOIN gone ON gone.id = e.original_source_id
      ),
      named AS MATERIALIZED (
        SELECT x.id, x.created_at, x.manifest->>'format' AS format,
               COALESCE(x.selection->>'includeExcerpts', 'true') <> 'false' AS quotes,
               i->>'sourceId' AS source_id, i->>'recordId' AS record_id
        FROM export_run x
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(x.manifest->'included') = 'array' THEN x.manifest->'included' ELSE '[]'::jsonb END) i
        WHERE x.workspace_id = ${ws} AND x.kind = 'context_pack' AND x.storage_key IS NOT NULL
          AND x.created_at < (SELECT max(deleted_at) FROM gone)
          -- Only entries about this page's sources go on: a workspace can hold thousands of exports of many entries.
          AND ((i->>'sourceId') IN (SELECT id::text FROM gone) OR (i->>'recordId') IN (SELECT record_id FROM citing))
      ),
      held AS (
        SELECT g.id AS source_id, n.id, n.created_at, n.format, n.quotes FROM gone g
          JOIN named n ON n.source_id = g.id::text AND n.created_at < g.deleted_at
        UNION
        SELECT g.id, n.id, n.created_at, n.format, n.quotes FROM gone g
          JOIN citing c ON c.source_id = g.id
          JOIN named n ON n.record_id = c.record_id AND n.format = ${AGENT_INSTRUCTIONS_FORMAT} AND n.created_at < g.deleted_at
      ),
      ranked AS (
        SELECT held.*, row_number() OVER (PARTITION BY source_id ORDER BY created_at DESC, id DESC) AS place,
               count(*) OVER (PARTITION BY source_id) AS export_count
        FROM held
      ),
      packs AS (
        SELECT source_id, max(export_count)::int AS export_count,
               jsonb_agg(jsonb_build_object('id', id, 'format', format, 'at', created_at, 'quotes', quotes) ORDER BY place) AS exports
        FROM ranked WHERE place <= ${DELETION_REACH_PACKS_SHOWN} GROUP BY source_id
      ),
      answers AS (
        SELECT m.source_id, count(DISTINCT m.chat_turn_id)::int AS answers
        FROM chat_material m JOIN gone ON gone.id = m.source_id
        JOIN chat_turn t ON t.id = m.chat_turn_id AND t.answer_revision_id IS NOT NULL
        GROUP BY m.source_id
      )
      SELECT gone.id, gone.deleted_at, gone.deleted_by, gone.reason,
             (SELECT count(*) FROM source_tombstone WHERE workspace_id = ${ws})::int AS total,
             COALESCE(answers.answers, 0) AS answers, COALESCE(packs.export_count, 0) AS export_count, COALESCE(packs.exports, '[]'::jsonb) AS exports
      FROM gone LEFT JOIN packs ON packs.source_id = gone.id LEFT JOIN answers ON answers.source_id = gone.id
      ORDER BY gone.deleted_at DESC, gone.id DESC`);
    return {
      items: rows.map(r => ({
        sourceId: r.id,
        deletedAt: new Date(r.deleted_at).toISOString(),
        deletedByDisplayName: r.deleted_by,
        reason: r.reason,
        exports: r.exports.map((x): DeletionReachExport => ({
          exportRunId: x.id, kind: x.format === AGENT_INSTRUCTIONS_FORMAT ? 'agent_files' : 'context_pack',
          createdAt: new Date(x.at).toISOString(), holds: x.quotes ? 'quotes' : 'title',
        })),
        exportCount: Number(r.export_count),
        chatAnswerCount: Number(r.answers),
      })),
      total: rows.length || !query.offset ? Number(rows[0]?.total ?? 0) : await this.total(ws),
      notLookedAt: [...deletionReachNotLookedAt],
    };
  }

  /** Past the last page there is no row to carry the count. */
  private async total(ws: string): Promise<number> {
    const { rows } = await this.db.orm.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM source_tombstone WHERE workspace_id = ${ws}`);
    return Number(rows[0]?.n ?? 0);
  }
}
