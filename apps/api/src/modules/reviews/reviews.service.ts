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
import { AppError, badRequest, conflict } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, record, recordReview } from '../../db/schema/index.js';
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
      const reviewId = newId();
      await tx.insert(recordReview).values({
        id: reviewId, workspaceId: ctx.workspace.id, recordId, reviewedByActorId: ctx.actor.id, authority, reviewedAt: now,
        outcome: input.outcome, note: input.note || null, nextReviewAt: input.nextReviewAt ? new Date(input.nextReviewAt) : null,
      });
      await audit(tx, ctx, 'record.reviewed', 'record', recordId, {
        reviewId, outcome: input.outcome, nextReviewAt: input.nextReviewAt,
      });
      return reviewId;
    });
    const page = await this.listRows(this.db.orm, ctx.workspace.id, recordId, 1, 0, id);
    return page[0]!;
  }

  async list(ctx: RequestContext, recordId: string, query: ListReviews): Promise<RecordReviewsResponse> {
    requireCapability(ctx.actor, 'read');
    await findRecord(this.db.orm, ctx.workspace.id, recordId);
    const [items, totals] = await Promise.all([
      this.listRows(this.db.orm, ctx.workspace.id, recordId, query.limit, query.offset),
      this.db.orm.select({ n: sql<number>`count(*)::int` }).from(recordReview)
        .where(and(eq(recordReview.workspaceId, ctx.workspace.id), eq(recordReview.recordId, recordId))),
    ]);
    return { items, total: totals[0]?.n ?? 0, limit: query.limit, offset: query.offset };
  }

  private async listRows(exec: Exec, workspaceId: string, recordId: string, limit: number, offset: number, onlyId?: string): Promise<RecordReviewView[]> {
    const rows = await exec.select({ r: recordReview, name: actor.displayName }).from(recordReview)
      .innerJoin(actor, eq(actor.id, recordReview.reviewedByActorId))
      .where(and(
        eq(recordReview.workspaceId, workspaceId), eq(recordReview.recordId, recordId),
        onlyId ? eq(recordReview.id, onlyId) : undefined,
      ))
      .orderBy(desc(recordReview.reviewedAt), desc(recordReview.id))
      .limit(limit).offset(offset);
    return rows.map(({ r, name }) => ({
      id: r.id, recordId: r.recordId, reviewedByActorId: r.reviewedByActorId, reviewedByDisplayName: name, authority: r.authority,
      reviewedAt: iso(r.reviewedAt)!, outcome: r.outcome, note: r.note, nextReviewAt: iso(r.nextReviewAt),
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
          WHERE rr.record_id = c.id ORDER BY rr.reviewed_at DESC, rr.id DESC LIMIT 1) lr ON true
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
