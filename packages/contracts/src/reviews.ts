// Checking a record again (owner request 2026-12-23; docs/api.md "Reviews"). Off unless POII_REVIEWS_ENABLED=true:
// then the routes exist; otherwise they answer 404. A review never changes the record, its approval or what counts now.
import { z } from 'zod';
import { Id, IsoTime } from './api.js';
import { Authority, LifecycleStatus, RecordKind, ReviewDueReason, ReviewOutcome } from './vocabulary.js';

/** The longest note a check keeps. */
export const REVIEW_NOTE_MAX = 2000;
/** A record with no date set falls due this many days after it was confirmed or last checked, unless asked otherwise. */
export const DEFAULT_STALE_DAYS = 180;

/**
 * `POST /v1/records/:id/reviews`: how it held up (`outcome`), a note, and when to check again (`nextReviewAt`, in
 * the future). Either an outcome or a date: a date alone only plans the next check.
 */
export const CreateReviewRequest = z.object({
  outcome: ReviewOutcome.nullable().default(null),
  note: z.string().trim().max(REVIEW_NOTE_MAX).nullable().default(null),
  nextReviewAt: IsoTime.nullable().default(null),
}).refine(v => v.outcome !== null || v.nextReviewAt !== null, { message: 'Give an outcome, a date to check again, or both' });
export type CreateReviewRequest = z.input<typeof CreateReviewRequest>;

export const RecordReviewView = z.object({
  id: Id,
  recordId: Id,
  reviewedByActorId: Id,
  reviewedByDisplayName: z.string(),
  authority: Authority,
  reviewedAt: IsoTime,
  outcome: ReviewOutcome.nullable(),
  note: z.string().nullable(),
  nextReviewAt: IsoTime.nullable(),
});
export type RecordReviewView = z.infer<typeof RecordReviewView>;

/** `GET /v1/records/:id/reviews`: newest first, paged (default 20, at most 100). */
export const ListReviewsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const RecordReviewsResponse = z.object({
  items: z.array(RecordReviewView),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type RecordReviewsResponse = z.infer<typeof RecordReviewsResponse>;

/**
 * `GET /v1/reviews/due`: records that count now and are due for a check, the longest overdue first. Due means the
 * latest check's date has come, or, with no date, nobody has confirmed or checked it for `staleDays` (30 to 730,
 * default 180). Paged: default 50, at most 100.
 */
export const DueReviewsQuery = z.object({
  staleDays: z.coerce.number().int().min(30).max(730).default(DEFAULT_STALE_DAYS),
  kind: RecordKind.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const DueReviewItem = z.object({
  record: z.object({ id: Id, kind: RecordKind, title: z.string(), lifecycleStatus: LifecycleStatus, recordedAt: IsoTime }),
  /** The latest approval of the record. */
  confirmedAt: IsoTime,
  lastReviewedAt: IsoTime.nullable(),
  /** The latest check that said how it held up. */
  lastOutcome: ReviewOutcome.nullable(),
  dueAt: IsoTime,
  reason: ReviewDueReason,
});
export type DueReviewItem = z.infer<typeof DueReviewItem>;

export const DueReviewsResponse = z.object({
  items: z.array(DueReviewItem),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  staleDays: z.number().int().positive(),
});
export type DueReviewsResponse = z.infer<typeof DueReviewsResponse>;
