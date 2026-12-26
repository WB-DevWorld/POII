// A project's page (ADR-0023 §4): the counts on its tabs and the days of its Overview's chart, each in one query whatever
// the project holds. A chat is what the page calls one: a conversation brought in, or an Ask POII chat.
import { PROJECT_ACTIVITY_DAYS, type ProjectActivityDay, type ProjectPageResponse } from '@poii/contracts';
import { and, eq, or, sql, type SQL } from 'drizzle-orm';
import { approval, record, source } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { countsNow, stillOpen } from '../views/views.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const isChat = sql`${source.kind} IN ('import', 'chat')`;

const filedHere = (projectId: string): SQL => sql`${source.id} IN (SELECT source_id FROM source_project WHERE project_id = ${projectId})`;
/** Quotes a source filed in the project. */
const quotesHere = (projectId: string): SQL => sql`EXISTS (SELECT 1 FROM record_evidence e JOIN source_project sp ON sp.source_id = e.source_id
  WHERE e.record_id = ${record.id} AND sp.project_id = ${projectId})`;

/** `archived`: the lists of an archived project's records are empty (views/as-of.ts placesOf), so their count is 0. */
export async function projectCounts(exec: Exec, workspaceId: string, projectId: string, archived: boolean): Promise<ProjectPageResponse['counts']> {
  const [[chats], [records]] = await Promise.all([
    exec.select({ n: sql<number>`count(*)::int` }).from(source).where(and(eq(source.workspaceId, workspaceId), isChat, filedHere(projectId))),
    archived ? [{ n: 0 }] : exec.select({ n: sql<number>`count(*)::int` }).from(record).where(and(
      eq(record.workspaceId, workspaceId),
      or(and(eq(record.kind, 'decision'), ...countsNow()), and(...stillOpen())),
      quotesHere(projectId),
    )),
  ]);
  return { chats: chats?.n ?? 0, records: records?.n ?? 0 };
}

/** The last PROJECT_ACTIVITY_DAYS days up to `now` (UTC), oldest first, a day with nothing included. */
export async function projectActivity(exec: Exec, workspaceId: string, projectId: string, now = new Date()): Promise<ProjectActivityDay[]> {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = new Date(today - (PROJECT_ACTIVITY_DAYS - 1) * DAY_MS).toISOString();
  const createdDay = sql<string>`to_char(${source.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const approvedDay = sql<string>`to_char(${approval.approvedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const [sources, decisions] = await Promise.all([
    exec.select({
      day: createdDay,
      chats: sql<number>`(count(*) FILTER (WHERE ${isChat}))::int`,
      files: sql<number>`(count(*) FILTER (WHERE NOT ${isChat}))::int`,
    }).from(source)
      .where(and(eq(source.workspaceId, workspaceId), filedHere(projectId), sql`${source.createdAt} >= ${from}::timestamptz`))
      .groupBy(sql`1`),
    exec.select({ day: approvedDay, n: sql<number>`count(DISTINCT ${record.id})::int` }).from(approval)
      .innerJoin(record, eq(record.id, approval.recordId))
      .where(and(
        eq(record.workspaceId, workspaceId), eq(record.kind, 'decision'), eq(record.reviewState, 'confirmed'),
        quotesHere(projectId), sql`${approval.approvedAt} >= ${from}::timestamptz`,
      ))
      .groupBy(sql`1`),
  ]);
  const sourcesOn = new Map(sources.map(r => [r.day, r]));
  const decisionsOn = new Map(decisions.map(r => [r.day, r.n]));
  return Array.from({ length: PROJECT_ACTIVITY_DAYS }, (_, i) => {
    const day = new Date(today - (PROJECT_ACTIVITY_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10);
    const s = sourcesOn.get(day);
    return { day, chats: s?.chats ?? 0, files: s?.files ?? 0, decisions: decisionsOn.get(day) ?? 0 };
  });
}
