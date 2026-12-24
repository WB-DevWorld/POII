// What a deletion could not reach (KI-12): GET /v1/deletions/reach, which exists only while POII_DELETION_REACH_ENABLED=true
// (ADR-0027). It lists; it removes nothing. What to do with these copies is the owner's decision.
import { z } from 'zod';
import { Id, IsoTime } from './api.js';

export const DELETION_REACH_PACKS_SHOWN = 5;

export const DeletionReachQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type DeletionReachQuery = z.infer<typeof DeletionReachQuery>;

/** Copies that this list does not look at, so that an empty answer is never read as "nothing is left". */
export const deletionReachNotLookedAt = ['backups', 'stored_replies', 'files_given_out', 'copies_on_devices', 'other_records_and_sources'] as const;

/** An export made before the deletion that is still stored and still opens. */
export const DeletionReachExport = z.object({
  exportRunId: Id,
  kind: z.enum(['context_pack', 'agent_files']),
  createdAt: IsoTime,
  /** `quotes`: it was made with passages, so it can hold words of the source. `title`: made without them, so its title at most. */
  holds: z.enum(['quotes', 'title']),
});
export type DeletionReachExport = z.infer<typeof DeletionReachExport>;

export const DeletionReachItem = z.object({
  /** The deleted source. Its title is gone, so the id, the time and the person's reason are all there is to know it by. */
  sourceId: Id,
  deletedAt: IsoTime,
  deletedByDisplayName: z.string(),
  reason: z.string().nullable(),
  /** The newest DELETION_REACH_PACKS_SHOWN, and how many there are. */
  exports: z.array(DeletionReachExport),
  exportCount: z.number().int().nonnegative(),
  /** Ask POII answers that were given a passage of it. The answer's own words may repeat it. */
  chatAnswerCount: z.number().int().nonnegative(),
});
export type DeletionReachItem = z.infer<typeof DeletionReachItem>;

export const DeletionReachResponse = z.object({
  /** Deleted sources, the latest first. */
  items: z.array(DeletionReachItem),
  total: z.number().int().nonnegative(),
  notLookedAt: z.array(z.enum(deletionReachNotLookedAt)),
});
export type DeletionReachResponse = z.infer<typeof DeletionReachResponse>;
