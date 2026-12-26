// A project's Timeline (ADR-0023 §4; the owner's decision of 25 December 2026: part of the launch): every chat, file
// and decision of the project, newest first, one page at a time. Derived on every read; nothing stores a timeline.
import type { ProjectTimeline } from '@poii/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { iso } from '../../common/util.js';
import { record, source } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { toSourceViews } from '../sources/sources.repository.js';
import { confirmedAndNotReplaced } from '../views/views.service.js';

/**
 * One page of it. A chat or file is there from when it was added to POII (`createdAt`, the date its row shows
 * everywhere). A decision is there from when it was confirmed (its latest approval, the date "Decided now" shows) when it
 * quotes a source filed in the project; one replaced since stays, marked `current: false`. What only waits for review
 * is not decided and is left out. The order is by date, then by id, so pages never repeat or skip an entry. A fixed
 * number of queries, whatever the size of the project or the page.
 */
export async function projectTimeline(
  exec: Exec, workspaceId: string, projectId: string, page: { limit: number; offset: number },
): Promise<ProjectTimeline> {
  const entries = sql`(
    SELECT 'source' AS kind, s.id, s.created_at AS at FROM source s
      JOIN source_project sp ON sp.source_id = s.id AND sp.project_id = ${projectId}
      WHERE s.workspace_id = ${workspaceId}
    UNION ALL
    SELECT 'decision', r.id, a.at FROM record r
      JOIN (SELECT record_id, max(approved_at) AS at FROM approval GROUP BY record_id) a ON a.record_id = r.id
      WHERE r.workspace_id = ${workspaceId} AND r.kind = 'decision' AND r.review_state = 'confirmed'
        AND r.id IN (SELECT e.record_id FROM record_evidence e
          JOIN source_project sp ON sp.source_id = e.source_id AND sp.project_id = ${projectId})
  ) entry`;
  const [rows, counted] = await Promise.all([
    exec.execute<{ kind: 'source' | 'decision'; id: string; at: string | Date }>(
      sql`SELECT entry.kind, entry.id, entry.at FROM ${entries} ORDER BY entry.at DESC, entry.id DESC LIMIT ${page.limit} OFFSET ${page.offset}`),
    exec.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ${entries}`),
  ]);
  const idsOf = (kind: 'source' | 'decision') => rows.rows.filter(r => r.kind === kind).map(r => r.id);
  const sourceIds = idsOf('source');
  const decisionIds = idsOf('decision');
  const [sources, decisions, current] = await Promise.all([
    sourceIds.length ? exec.select().from(source).where(inArray(source.id, sourceIds)).then(found => toSourceViews(exec, found)) : [],
    decisionIds.length ? exec.select({ id: record.id, title: record.title }).from(record).where(inArray(record.id, decisionIds)) : [],
    decisionIds.length
      ? exec.select({ id: record.id }).from(record).where(and(inArray(record.id, decisionIds), eq(record.workspaceId, workspaceId), ...confirmedAndNotReplaced()))
      : [],
  ]);
  const sourceById = new Map(sources.map(s => [s.id, s]));
  const decisionById = new Map(decisions.map(d => [d.id, d]));
  const inForce = new Set(current.map(d => d.id));
  return {
    // An entry removed between the two reads is left out rather than shown empty.
    items: rows.rows.flatMap((row): ProjectTimeline['items'] => {
      const at = iso(new Date(row.at));
      if (row.kind === 'source') {
        const found = sourceById.get(row.id);
        return found ? [{ kind: 'source', at, source: found }] : [];
      }
      const found = decisionById.get(row.id);
      return found ? [{ kind: 'decision', at, decision: { ...found, current: inForce.has(found.id) } }] : [];
    }),
    total: Number(counted.rows[0]?.n ?? 0),
  };
}
