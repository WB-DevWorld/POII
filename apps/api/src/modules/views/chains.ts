// What replaced what, for many records in one statement each: the records a decision replaced (`replacedChains`) and the
// decision in force that took a record's place (`decisionsThatReplaced`). A link is a record's own predecessor
// (`supersedes_record_id`), else the record its newest approval names as the one it replaces. Both walks stay in the
// workspace and stop when they meet a record they already passed, so links that form a circle end.
import type { CurrentDecision, ReplacedByEntry } from '@poii/contracts';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { iso } from '../../common/util.js';
import { record } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';

/** Most replaced records an entry of a list names, nearest first; `replacedMore` says when there are more. */
export const CHAIN_SHOWN = 20;
/** Where a walk that must be complete (a share link, an export) stops all the same. */
export const CHAIN_WHOLE = 1000;

export interface ReplacedChain {
  replaced: CurrentDecision['replaced'];
  /** True when the record replaced more than `replaced` names. */
  more: boolean;
}

/** The newest approval of the record `r` of the statement around it. */
const NEWEST_APPROVAL = sql`LEFT JOIN LATERAL (
  SELECT approved_at, antecedent_record_id FROM approval WHERE record_id = r.id ORDER BY approved_at DESC, id DESC LIMIT 1
) a ON true`;

/**
 * The records each of `starts` replaced, nearest first (oldest last), at most `cap` each: one statement for all of
 * them. `next` is the first link, which the caller knows (as it is now, or as it was on a day).
 */
export async function replacedChains(
  exec: Exec, workspaceId: string, starts: Array<{ id: string; next: string | null }>, cap = CHAIN_SHOWN,
): Promise<Map<string, ReplacedChain>> {
  const out = new Map<string, ReplacedChain>(starts.map(s => [s.id, { replaced: [], more: false }]));
  const linked = starts.filter(s => s.next && s.next !== s.id);
  if (!linked.length) return out;
  const { rows } = await exec.execute<{ root: string; depth: number; id: string; title: string; approved_at: string | Date | null }>(sql`
    WITH RECURSIVE start (root, next_id) AS (
      VALUES ${sql.join(linked.map(s => sql`(${s.id}::uuid, ${s.next}::uuid)`), sql`, `)}
    ), chain AS (
      SELECT s.root, 1 AS depth, r.id, r.title, a.approved_at,
        COALESCE(r.supersedes_record_id, a.antecedent_record_id) AS next_id, ARRAY[s.root, r.id] AS seen
      FROM start s JOIN record r ON r.id = s.next_id AND r.workspace_id = ${workspaceId} ${NEWEST_APPROVAL}
      UNION ALL
      SELECT c.root, c.depth + 1, r.id, r.title, a.approved_at,
        COALESCE(r.supersedes_record_id, a.antecedent_record_id), c.seen || r.id
      FROM chain c JOIN record r ON r.id = c.next_id AND r.workspace_id = ${workspaceId} ${NEWEST_APPROVAL}
      WHERE c.depth <= ${cap} AND r.id <> ALL(c.seen)
    )
    SELECT root, depth, id, title, approved_at FROM chain ORDER BY root, depth`);
  for (const row of rows) {
    const chain = out.get(row.root)!;
    if (Number(row.depth) > cap) chain.more = true;
    else chain.replaced.push({ id: row.id, title: row.title, approvedAt: iso(row.approved_at ? new Date(row.approved_at) : null) });
  }
  return out;
}

/**
 * For each record of `targets` (a query giving ids, or a list of them) that a decision in force replaced, that decision:
 * the newest when several did. `inForce`: the rule of a decision in force, over `record`. `named`: also the record a
 * decision's approval names while its own chain follows another. Two statements, however many records or decisions: which
 * records come later, then which of those are in force (apart, so the planner's guess about the first does not slow both).
 */
export async function decisionsThatReplaced(
  exec: Exec, workspaceId: string, targets: SQL | string[], inForce: SQL, named = true,
): Promise<ReplacedByEntry[]> {
  if (Array.isArray(targets) && !targets.length) return [];
  const wanted = Array.isArray(targets)
    ? sql`SELECT t.id FROM (VALUES ${sql.join(targets.map(id => sql`(${id}::uuid)`), sql`, `)}) AS t (id)`
    : targets;
  const { rows: later } = await exec.execute<{ target: string; id: string }>(sql`
    WITH RECURSIVE target (id) AS (${wanted}), newest AS (
      SELECT DISTINCT ON (a.record_id) a.record_id, a.antecedent_record_id
      FROM approval a JOIN record r ON r.id = a.record_id
      WHERE r.workspace_id = ${workspaceId} ORDER BY a.record_id, a.approved_at DESC, a.id DESC
    ), link AS MATERIALIZED (
      SELECT r.id, COALESCE(r.supersedes_record_id, a.antecedent_record_id) AS prev, a.antecedent_record_id AS named
      FROM record r LEFT JOIN newest a ON a.record_id = r.id
      WHERE r.workspace_id = ${workspaceId} AND COALESCE(r.supersedes_record_id, a.antecedent_record_id) IS NOT NULL
    ), later (target, id) AS (
      SELECT id, id FROM target
      UNION
      SELECT l.target, k.id FROM later l JOIN link k ON k.prev = l.id
    )
    SELECT target, id FROM later WHERE id <> target
    ${named ? sql`UNION ALL SELECT t.id, k.id FROM target t JOIN link k ON k.named = t.id AND k.id <> t.id` : sql``}`);
  const rows = await exec.select({ id: record.id, title: record.title }).from(record)
    .where(and(eq(record.workspaceId, workspaceId), inArray(record.id, [...new Set(later.map(l => l.id))]), inForce))
    .orderBy(desc(record.recordedAt), desc(record.id));
  const place = new Map(rows.map((r, i) => [r.id, i]));
  const out = new Map<string, number>();
  for (const { target, id } of later) {
    const at = place.get(id);
    if (at !== undefined && at < (out.get(target) ?? Infinity)) out.set(target, at);
  }
  return [...out].map(([recordId, at]) => ({ recordId, by: rows[at]! }));
}
