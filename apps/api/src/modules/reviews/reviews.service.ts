// Checking a record again (owner request 2026-12-23): a person with authority says how a record that counts now has
// held up and when to look at it again, and `GET /v1/reviews/due` lists what is due. Registered only while
// POII_REVIEWS_ENABLED=true (app.module.ts). A review never changes the record, its approval or what counts now: a
// decision that did not hold is replaced with a supersede, as before (ADR-0005).
import { Inject, Injectable } from '@nestjs/common';
import type {
  CreateReviewRequest, DueReviewItem, DueReviewsQuery, DueReviewsResponse, ListReviewsQuery, RecordReviewsResponse, RecordReviewView,
} from '@poii/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { approvalAuthority, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, record, recordReview, source, sourceRevision } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { findRecord } from '../records/records.repository.js';
import { countsNow } from '../views/views.service.js';

type CreateReview = z.output<typeof CreateReviewRequest>;
type ListReviews = z.output<typeof ListReviewsQuery>;
type DueReviews = z.output<typeof DueReviewsQuery>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** True when the record counts now (confirmed through an approval, not replaced): the only records a check is for. */
async function countsNowById(exec: Exec, workspaceId: string, recordId: string): Promise<boolean> {
  const rows = await exec.select({ id: record.id }).from(record)
    .where(and(eq(record.id, recordId), eq(record.workspaceId, workspaceId), ...countsNow()));
  return rows.length > 0;
}

/** A check against a never-send source stays away from AI, note included; a link or words alone may be sent. */
function neverSendLeftOut() {
  return sql`(${recordReview.checkedSourceId} IS NULL OR ${source.aiAllowed} = true)`;
}

/**
 * The columns for what a check was against. The source must be this workspace's; the revision, if given, one of its
 * revisions (else the latest); the passage must lie inside that revision's text. Nothing is fetched from a link.
 */
async function checkedAgainstRow(exec: Exec, workspaceId: string, input: CreateReview['checkedAgainst']) {
  const empty = { checkedSourceId: null, checkedRevisionId: null, checkedStartChar: null, checkedEndChar: null, checkedUrl: null, checkedSeen: null };
  if (!input) return empty;
  let revisionId: string | null = null;
  if (input.sourceId) {
    const found = await exec.select({ id: sourceRevision.id, length: sql<number>`char_length(${sourceRevision.contentText})` })
      .from(sourceRevision).innerJoin(source, eq(source.id, sourceRevision.sourceId))
      .where(and(eq(source.id, input.sourceId), eq(source.workspaceId, workspaceId),
        input.revisionId ? eq(sourceRevision.id, input.revisionId) : undefined))
      .orderBy(desc(sourceRevision.revisionNo)).limit(1);
    const revision = found[0];
    if (!revision) throw badRequest('checked_source_unknown', 'The source or revision it was checked against is not in this workspace');
    if (input.endChar !== null && input.endChar > Number(revision.length)) {
      throw badRequest('checked_passage_outside', 'The passage lies outside that revision of the source');
    }
    revisionId = revision.id;
  }
  return {
    checkedSourceId: input.sourceId, checkedRevisionId: revisionId, checkedStartChar: input.startChar, checkedEndChar: input.endChar,
    checkedUrl: input.url, checkedSeen: input.seen,
  };
}

@Injectable()
export class ReviewsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(ctx: RequestContext, recordId: string, input: CreateReview, now = new Date()): Promise<RecordReviewView> {
    requireCapability(ctx.actor, 'confirm');
    const authority = approvalAuthority(ctx.actor);
    if (!authority) throw new AppError(403, 'authority_required', 'Checking a record needs the authority to confirm it');
    if (input.nextReviewAt !== null && new Date(input.nextReviewAt).getTime() <= now.getTime()) {
      throw badRequest('review_date_past', 'The date to check again must be in the future');
    }
    const id = await this.db.orm.transaction(async tx => {
      await findRecord(tx, ctx.workspace.id, recordId, true); // 404 for another workspace's record
      if (!(await countsNowById(tx, ctx.workspace.id, recordId))) {
        throw conflict('record_not_current', 'Only a record that counts now can be checked; a replaced, rejected or unconfirmed one cannot');
      }
      const checked = await checkedAgainstRow(tx, ctx.workspace.id, input.checkedAgainst);
      const reviewId = newId();
      await tx.insert(recordReview).values({
        id: reviewId, workspaceId: ctx.workspace.id, recordId, reviewedByActorId: ctx.actor.id, authority, reviewedAt: now,
        outcome: input.outcome, note: input.note || null, nextReviewAt: input.nextReviewAt ? new Date(input.nextReviewAt) : null,
        ...checked,
      });
      await audit(tx, ctx, 'record.reviewed', 'record', recordId, {
        reviewId, outcome: input.outcome, nextReviewAt: input.nextReviewAt,
        checkedSourceId: checked.checkedSourceId, checkedRevisionId: checked.checkedRevisionId, checkedUrl: checked.checkedUrl !== null,
      });
      return reviewId;
    });
    const page = await this.listRows(this.db.orm, ctx.workspace.id, recordId, 1, 0, id);
    return page[0]!;
  }

  async list(ctx: RequestContext, recordId: string, query: ListReviews, ai = false): Promise<RecordReviewsResponse> {
    requireCapability(ctx.actor, 'read');
    const forAi = ai || ctx.actor.kind === 'ai_assistant';
    const found = await findRecord(this.db.orm, ctx.workspace.id, recordId);
    if (forAi && !found.aiAllowed) throw notFound('Record');
    const [items, totals] = await Promise.all([
      this.listRows(this.db.orm, ctx.workspace.id, recordId, query.limit, query.offset, undefined, forAi),
      this.db.orm.select({ n: sql<number>`count(*)::int` }).from(recordReview)
        .leftJoin(source, eq(source.id, recordReview.checkedSourceId))
        .where(and(eq(recordReview.workspaceId, ctx.workspace.id), eq(recordReview.recordId, recordId), forAi ? neverSendLeftOut() : undefined)),
    ]);
    return { items, total: totals[0]?.n ?? 0, limit: query.limit, offset: query.offset };
  }

  private async listRows(exec: Exec, workspaceId: string, recordId: string, limit: number, offset: number, onlyId?: string, forAi = false): Promise<RecordReviewView[]> {
    const rows = await exec.select({ r: recordReview, name: actor.displayName, sourceTitle: source.title, revisionNo: sourceRevision.revisionNo })
      .from(recordReview)
      .innerJoin(actor, eq(actor.id, recordReview.reviewedByActorId))
      .leftJoin(source, eq(source.id, recordReview.checkedSourceId))
      .leftJoin(sourceRevision, eq(sourceRevision.id, recordReview.checkedRevisionId))
      .where(and(
        eq(recordReview.workspaceId, workspaceId), eq(recordReview.recordId, recordId),
        onlyId ? eq(recordReview.id, onlyId) : undefined,
        forAi ? neverSendLeftOut() : undefined,
      ))
      .orderBy(desc(recordReview.reviewedAt), desc(recordReview.id))
      .limit(limit).offset(offset);
    return rows.map(({ r, name, sourceTitle, revisionNo }) => ({
      id: r.id, recordId: r.recordId, reviewedByActorId: r.reviewedByActorId, reviewedByDisplayName: name, authority: r.authority,
      reviewedAt: iso(r.reviewedAt)!, outcome: r.outcome, note: r.note, nextReviewAt: iso(r.nextReviewAt),
      checkedAgainst: r.checkedSourceId || r.checkedRevisionId || r.checkedUrl || r.checkedSeen || r.checkedStartChar !== null ? {
        sourceId: r.checkedSourceId, sourceTitle: sourceTitle ?? null, revisionId: r.checkedRevisionId, revisionNo: revisionNo ?? null,
        startChar: r.checkedStartChar, endChar: r.checkedEndChar, url: r.checkedUrl, seen: r.checkedSeen,
      } : null,
    }));
  }

  /**
   * Records that count now and are due for a check, in one query: the latest approval and the latest check of each
   * (lateral), the due date from them, the longest overdue first. An AI reading it (a connector assistant, or the
   * X-POII-AI-Context header) never sees a record that quotes a never-send source: those are left out.
   */
  async due(ctx: RequestContext, query: DueReviews, ai: boolean, now = new Date()): Promise<DueReviewsResponse> {
    requireCapability(ctx.actor, 'read');
    const forAi = ai || ctx.actor.kind === 'ai_assistant';
    const staleMs = query.staleDays * DAY_MS;
    const rows = await this.db.orm.execute(sql`
      WITH current_records AS (
        SELECT ${record.id} AS id, ${record.kind} AS kind, ${record.title} AS title, ${record.lifecycleStatus} AS lifecycle_status,
               ${record.recordedAt} AS recorded_at
        FROM ${record}
        WHERE ${and(
          eq(record.workspaceId, ctx.workspace.id),
          query.kind ? eq(record.kind, query.kind) : undefined,
          forAi ? eq(record.aiAllowed, true) : undefined,
          ...countsNow(),
        )}
      ), facts AS (
        SELECT c.*, ap.confirmed_at, lr.reviewed_at AS last_reviewed_at, lr.next_review_at, lo.outcome AS last_outcome
        FROM current_records c
        CROSS JOIN LATERAL (SELECT max(a.approved_at) AS confirmed_at FROM approval a WHERE a.record_id = c.id) ap
        LEFT JOIN LATERAL (SELECT rr.reviewed_at, rr.next_review_at FROM record_review rr
          WHERE rr.record_id = c.id AND rr.outcome IS DISTINCT FROM 'could_not_tell' ORDER BY rr.reviewed_at DESC, rr.id DESC LIMIT 1) lr ON true
        LEFT JOIN LATERAL (SELECT rr.outcome FROM record_review rr
          WHERE rr.record_id = c.id AND rr.outcome IS NOT NULL ORDER BY rr.reviewed_at DESC, rr.id DESC LIMIT 1) lo ON true
      ), dated AS (
        SELECT f.*,
          CASE WHEN f.next_review_at IS NOT NULL THEN 'review_date' ELSE 'unchecked' END AS reason,
          COALESCE(f.next_review_at,
            GREATEST(f.confirmed_at, COALESCE(f.last_reviewed_at, f.confirmed_at)) + make_interval(secs => ${staleMs / 1000}::double precision)) AS due_at
        FROM facts f
      )
      SELECT *, count(*) OVER () AS total FROM dated
      WHERE due_at <= ${now.toISOString()}::timestamptz
      ORDER BY due_at ASC, id ASC
      LIMIT ${query.limit} OFFSET ${query.offset}
    `);
    const list = rows.rows as Array<Record<string, unknown>>;
    let total = list.length ? Number(list[0]!.total) : 0;
    if (!list.length && query.offset > 0) total = await this.dueCount(ctx, query, forAi, now);
    const items: DueReviewItem[] = list.map(r => ({
      record: {
        id: String(r.id), kind: r.kind as DueReviewItem['record']['kind'], title: String(r.title),
        lifecycleStatus: r.lifecycle_status as DueReviewItem['record']['lifecycleStatus'], recordedAt: iso(new Date(r.recorded_at as string))!,
      },
      confirmedAt: iso(new Date(r.confirmed_at as string))!,
      lastReviewedAt: r.last_reviewed_at ? iso(new Date(r.last_reviewed_at as string)) : null,
      lastOutcome: (r.last_outcome as DueReviewItem['lastOutcome']) ?? null,
      dueAt: iso(new Date(r.due_at as string))!,
      reason: r.reason as DueReviewItem['reason'],
    }));
    return { items, total, limit: query.limit, offset: query.offset, staleDays: query.staleDays };
  }

  /** The total when the page asked for lies past the end (no row carries the window count then). */
  private async dueCount(ctx: RequestContext, query: DueReviews, forAi: boolean, now: Date): Promise<number> {
    const all = await this.due(ctx, { ...query, offset: 0, limit: 1 }, forAi, now);
    return all.total;
  }
}
