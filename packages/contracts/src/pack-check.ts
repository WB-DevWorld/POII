// Is this pack still current? GET /v1/exports/:id/still-current, which exists only while POII_PACK_CHECK_ENABLED=true
// (ADR-0027). It compares a stored context pack with the records as they are now. The pack itself never changes.
import { z } from 'zod';
import { Id, IsoTime } from './api.js';

export const PackCheckQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type PackCheckQuery = z.infer<typeof PackCheckQuery>;

/** What happened to a record since the pack was made. */
export const packChanges = [
  'gone', 'replaced', 'counts_again', 'review_changed', 'stage_changed', 'words_changed', 'details_changed', 'evidence_changed',
  'source_deleted', 'passage_lost', 'never_send_now',
] as const;
export const PackChange = z.enum(packChanges);
export type PackChange = z.infer<typeof PackChange>;

/** What the answer does not look at, so that "still current" is never read as more than it says. */
export const packCheckNotLookedAt = ['file_edited_after_download', 'time_passed'] as const;

export const PackCheckRecord = z.object({
  recordId: Id,
  /** Its title now; null when the record is gone. */
  title: z.string().nullable(),
  changes: z.array(PackChange).min(1),
  /** The confirmed record that replaced it, when `changes` has `replaced`. */
  replacedByRecordId: Id.nullable(),
});
export type PackCheckRecord = z.infer<typeof PackCheckRecord>;

export const PackCheckResponse = z.object({
  exportRunId: Id,
  madeAt: IsoTime,
  checkedAt: IsoTime,
  /** The pack's own fingerprint, as in GET /v1/exports. */
  contentSha256: z.string(),
  /** True when no record in the pack changed and the same choices would add none. */
  stillCurrent: z.boolean(),
  recordCount: z.number().int().nonnegative(),
  changedCount: z.number().int().nonnegative(),
  /** Records that the same choices would take in now and that the pack does not hold. */
  addedCount: z.number().int().nonnegative(),
  /** One page of the changed records, in the pack's order. */
  changed: z.array(PackCheckRecord),
  notLookedAt: z.array(z.enum(packCheckNotLookedAt)),
});
export type PackCheckResponse = z.infer<typeof PackCheckResponse>;
