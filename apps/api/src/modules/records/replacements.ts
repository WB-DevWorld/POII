// Which confirmed record replaced which. A confirmed record replaces another when it supersedes it
// (`record.supersedes_record_id`) or when its approval names it (`approval.antecedent_record_id`): the rule of
// `confirmedAndNotReplaced` (modules/views). The rule kept when a record is confirmed (ADR-0005): a record is replaced
// by at most one confirmed record, and replacements never form a loop. One record may replace two (the one it was
// written to replace and the one its approval names). A replacement still waiting for review counts for nothing here.
import { sql, type SQL } from 'drizzle-orm';
import { conflict } from '../../common/errors.js';
import type { Exec, RecordRow } from '../../db/types.js';

/** Every replacement that counts, as rows (workspace_id, replaced, by_id); `scope` narrows the replacing records `s`. */
export const replacementLinks = (scope: SQL = sql`true`): SQL => sql`
  SELECT s.workspace_id, s.supersedes_record_id AS replaced, s.id AS by_id
    FROM record s WHERE s.review_state = 'confirmed' AND s.supersedes_record_id IS NOT NULL AND ${scope}
  UNION
  SELECT s.workspace_id, a.antecedent_record_id, s.id
    FROM approval a JOIN record s ON s.id = a.record_id
    WHERE s.review_state = 'confirmed' AND a.antecedent_record_id IS NOT NULL AND ${scope}`;

/**
 * Held until the transaction ends by everything that adds a replacement or deletes a record, one at a time per
 * workspace. Locking only the two records of one replacement is not enough: confirmations that share no record can
 * close a loop together (A replaces B and C replaces D, then B replaces C and D replaces A at once).
 */
export async function lockReplacements(tx: Exec, workspaceId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.replacements:${workspaceId}`}))`);
}

type Replacing = { id: string; title: string; kind: RecordRow['kind'] };

/** What replaced the records `from`, what replaced those, and so on: each replaced id with its replacers, newest first. */
async function replacersFrom(tx: Exec, workspaceId: string, from: string[]): Promise<Map<string, Replacing[]>> {
  const rows = (await tx.execute<{ replaced: string } & Replacing>(sql`
    WITH RECURSIVE link AS MATERIALIZED (${replacementLinks(sql`s.workspace_id = ${workspaceId}`)}),
    up(id) AS (
      SELECT unnest(ARRAY[${sql.join(from.map(id => sql`${id}::uuid`), sql`, `)}])
      UNION SELECT link.by_id FROM up JOIN link ON link.replaced = up.id
    )
    SELECT link.replaced, r.id, r.title, r.kind FROM up JOIN link ON link.replaced = up.id JOIN record r ON r.id = link.by_id
    ORDER BY r.recorded_at DESC, r.id DESC`)).rows;
  const out = new Map<string, Replacing[]>();
  for (const { replaced, ...by } of rows) out.set(replaced, [...(out.get(replaced) ?? []), by]);
  return out;
}

/** The end of the chain of replacements that starts at `id`; null when nothing confirmed replaced it. */
function replacedNowBy(replacers: Map<string, Replacing[]>, id: string): Replacing | null {
  const seen = new Set([id]);
  let end: Replacing | null = null;
  for (let current = id; ;) {
    const next = replacers.get(current)?.find(r => !seen.has(r.id));
    if (!next) return end;
    end = next;
    seen.add(next.id);
    current = next.id;
  }
}

/** Whether `target` replaced `id`, directly or through others. */
function wasReplacedBy(replacers: Map<string, Replacing[]>, id: string, target: string): boolean {
  const seen = new Set([id]);
  const todo = [id];
  for (let current = todo.pop(); current; current = todo.pop()) {
    for (const next of replacers.get(current) ?? []) {
      if (next.id === target) return true;
      if (!seen.has(next.id)) { seen.add(next.id); todo.push(next.id); }
    }
  }
  return false;
}

/**
 * Checks the replacement a confirmation of `row` makes: `antecedentId`, the record its approval will name, and the
 * record it was written to replace, when that is another one. Call after `lockReplacements`. Refuses with
 * `409 replacement_loop`, or `409 already_replaced` whose `details.replacedBy` is the record to replace instead.
 * Returns what `row.supersedesRecordId` must be once confirmed: as it is, or `antecedentId` when the record it was
 * written to replace was itself replaced by `antecedentId` meanwhile, or was rejected.
 */
export async function checkReplacement(
  tx: Exec, row: RecordRow, antecedentId: string, writtenFor: Pick<RecordRow, 'id' | 'reviewState'> | null,
): Promise<string | null> {
  const other = writtenFor && writtenFor.id !== antecedentId && writtenFor.reviewState !== 'rejected' ? writtenFor.id : null;
  const targets = other ? [antecedentId, other] : [antecedentId];
  const replacers = await replacersFrom(tx, row.workspaceId, [row.id, ...targets]);
  for (const target of targets) {
    if (wasReplacedBy(replacers, row.id, target)) {
      throw conflict('replacement_loop', 'This record was itself replaced by the record it would replace, directly or through others. Nothing was changed.', {
        antecedentRecordId: target,
      });
    }
  }
  let supersedes = writtenFor && !other ? antecedentId : row.supersedesRecordId;
  for (const target of targets) {
    const now = replacedNowBy(replacers, target);
    if (!now) continue;
    if (target === other && now.id === antecedentId) {
      supersedes = antecedentId;
      continue;
    }
    throw conflict('already_replaced',
      `The record this one would replace was already replaced by "${now.title}". Nothing was changed. Replace that newer record instead.`,
      { antecedentRecordId: target, replacedBy: now });
  }
  return supersedes;
}
