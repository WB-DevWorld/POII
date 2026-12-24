// How records relate (owner request 2026-12-23; docs/api.md "How records relate"). Off unless
// POII_RELATED_RECORDS_ENABLED=true: then the route exists; otherwise it answers 404. Read only: it shows links that
// already exist (a replacement, a shared source, a shared confirmed label) and never makes or changes one.
import { z } from 'zod';
import { Id } from './api.js';
import { RecordKind, RelationKind, ReviewState } from './vocabulary.js';

/** `GET /v1/records/:id/related`: the closest first, paged (default 20, at most 50). */
export const RelatedRecordsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type RelatedRecordsQuery = z.input<typeof RelatedRecordsQuery>;

export const RelatedRecordSummary = z.object({
  id: Id,
  kind: RecordKind,
  title: z.string(),
  reviewState: ReviewState,
  /** Confirmed through an approval and not replaced: what POII treats as true now. */
  countsNow: z.boolean(),
});
export type RelatedRecordSummary = z.infer<typeof RelatedRecordSummary>;

export const RelatedRecordItem = z.object({
  record: RelatedRecordSummary,
  /** Every way it relates, replacements first. */
  relations: z.array(RelationKind).min(1),
  /** How many sources both records cite (0 unless `same_source`). */
  sharedSources: z.number().int().min(0),
  /** How many confirmed labels both records carry (0 unless `same_label`). */
  sharedLabels: z.number().int().min(0),
});
export type RelatedRecordItem = z.infer<typeof RelatedRecordItem>;

export const RelatedRecordsResponse = z.object({
  record: RelatedRecordSummary,
  items: z.array(RelatedRecordItem),
  total: z.number().int().min(0),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type RelatedRecordsResponse = z.infer<typeof RelatedRecordsResponse>;
