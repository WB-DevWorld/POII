// "Was this already ruled out, and why?": rejected records, and confirmed ones that a confirmed record replaced, with the
// reason a person gave. Read only. Registered only while POII_RULED_OUT_ENABLED=true (app.module.ts).
import { Inject, Injectable } from '@nestjs/common';
import type { RuledOutItem, RuledOutQuery, RuledOutResponse } from '@poii/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { neverSendRecordIds, withheldRecord } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import type { Settings } from '../../config.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import { iso } from '../../common/util.js';
import type { Db } from '../../db/client.js';

type Kind = RuledOutItem['kind'];
type Row = {
  id: string; kind: Kind; title: string; review_state: 'rejected' | 'confirmed';
  rejection_reason: string | null; reopen_when: string | null; rejected_at: string | Date | null; rejected_by: string | null;
  next_id: string | null; next_kind: Kind | null; next_title: string | null; next_supersedes: string | null;
  note: string | null; approved_at: string | Date | null; approved_by: string | null;
  matching: number;
};

const time = (value: string | Date | null) => iso(value === null ? null : new Date(value));

/**
 * One query, whatever the number of answers. A record is replaced by the same rule as the current decisions
 * (`confirmedAndNotReplaced` in views.service.ts): a confirmed record supersedes it, or a confirmed record's approval
 * names it as antecedent. `ai` leaves out never-send records and records citing a never-send source before anything is
 * counted, as search does, so nothing in the answer tells that such a record matched. At most `rankLimit` are ranked.
 */
export function ruledOutQuery(ws: string, q: string, limit: number, ai: boolean, rankLimit: number): SQL {
  const aiFilter = ai
    ? sql`AND r.ai_allowed AND NOT EXISTS (SELECT 1 FROM record_evidence e JOIN source es ON es.id = e.source_id
            WHERE e.record_id = r.id AND es.ai_allowed = false)`
    : sql``;
  return sql`
    WITH q AS (SELECT websearch_to_tsquery('english', ${q}) AS query),
    found AS MATERIALIZED (
      SELECT r.id, ts_rank(r.search_vector, q.query)::float8 AS rank
      FROM q, record r
      WHERE r.workspace_id = ${ws} AND r.search_vector @@ q.query ${aiFilter}
        AND (r.review_state = 'rejected' OR (r.review_state = 'confirmed' AND (
          EXISTS (SELECT 1 FROM record s WHERE s.supersedes_record_id = r.id AND s.review_state = 'confirmed')
          OR EXISTS (SELECT 1 FROM approval a JOIN record s ON s.id = a.record_id
            WHERE a.antecedent_record_id = r.id AND s.review_state = 'confirmed' AND s.id <> r.id))))
      LIMIT ${rankLimit + 1}
    ),
    top AS (SELECT id, rank FROM found ORDER BY rank DESC, id LIMIT ${limit})
    SELECT r.id, r.kind::text AS kind, r.title, r.review_state::text AS review_state,
           r.rejection_reason, r.reopen_when, r.rejected_at, rejecter.display_name AS rejected_by,
           next.id AS next_id, next.kind::text AS next_kind, next.title AS next_title, next.supersedes_record_id AS next_supersedes,
           ok.note, ok.approved_at, ok.display_name AS approved_by,
           (SELECT count(*) FROM found)::int AS matching
    FROM top
    JOIN record r ON r.id = top.id
    LEFT JOIN LATERAL (
      SELECT a.display_name FROM record_version v JOIN actor a ON a.id = v.changed_by_actor_id
      WHERE r.review_state = 'rejected' AND v.record_id = r.id AND v.change_kind = 'reject' ORDER BY v.version_no DESC LIMIT 1
    ) rejecter ON true
    LEFT JOIN LATERAL (
      SELECT s.* FROM record s
      WHERE r.review_state = 'confirmed' AND s.workspace_id = ${ws} AND s.review_state = 'confirmed' AND s.id <> r.id
        AND (s.supersedes_record_id = r.id OR EXISTS (SELECT 1 FROM approval a WHERE a.record_id = s.id AND a.antecedent_record_id = r.id))
      ORDER BY (s.supersedes_record_id IS NOT DISTINCT FROM r.id) DESC, s.recorded_at DESC, s.id DESC LIMIT 1
    ) next ON true
    LEFT JOIN LATERAL (
      SELECT a.note, a.approved_at, by.display_name FROM approval a JOIN actor by ON by.id = a.approved_by_actor_id
      WHERE a.record_id = next.id ORDER BY a.approved_at DESC, a.id DESC LIMIT 1
    ) ok ON true
    ORDER BY top.rank DESC, r.id`;
}

@Injectable()
export class RuledOutService {
  private readonly rankLimit: number;

  constructor(@Inject(DB) private readonly db: Db, @Inject(SETTINGS) settings: Pick<Settings, 'search'>) {
    this.rankLimit = settings.search.rankLimit;
  }

  async ruledOut(ctx: RequestContext, query: RuledOutQuery, ai = false): Promise<RuledOutResponse> {
    requireCapability(ctx.actor, 'read');
    const exec = this.db.orm;
    const { rows } = await exec.execute<Row>(ruledOutQuery(ctx.workspace.id, query.q, query.limit, ai, this.rankLimit));
    const withheld = ai ? await neverSendRecordIds(exec, rows.flatMap(r => (r.next_id ? [r.next_id] : []))) : new Set<string>();
    return {
      query: query.q,
      items: rows.map(row => itemOf(row, row.next_id !== null && withheld.has(row.next_id))),
      more: Number(rows[0]?.matching ?? 0) > rows.length,
    };
  }
}

function itemOf(row: Row, nextWithheld: boolean): RuledOutItem {
  const base = { id: row.id, kind: row.kind, title: row.title };
  if (row.review_state === 'rejected') {
    const reason = row.rejection_reason?.trim() ? row.rejection_reason : null;
    return {
      ...base, how: 'rejected', reason, reasonState: reason ? 'given' : 'not_recorded',
      ...(row.reopen_when ? { reopenWhen: row.reopen_when } : {}),
      ruledOutAt: time(row.rejected_at), ruledOutByDisplayName: row.rejected_by, replacedBy: null,
    };
  }
  const next = row.next_id === null ? null : { id: row.next_id, kind: row.next_kind!, title: row.next_title! };
  if (next && nextWithheld) {
    return {
      ...base, how: 'replaced', reason: null, reasonState: 'withheld', ruledOutAt: null, ruledOutByDisplayName: null,
      replacedBy: withheldRecord({ ...next, supersedesRecordId: row.next_supersedes, supersededByRecordId: null }),
    };
  }
  const reason = row.note?.trim() ? row.note : null;
  return {
    ...base, how: 'replaced', reason, reasonState: reason ? 'given' : 'not_recorded',
    ruledOutAt: time(row.approved_at), ruledOutByDisplayName: row.approved_by, replacedBy: next,
  };
}
