// The hand-over outline of a context pack (ADR-0008 allows new optional fields; ADR-0027, POII_HAND_OVER_ENABLED).
// `outline: "hand_over"` in a ContextPackRequest adds `handOver` to the pack's JSON and five headings to its Markdown.
// It only sorts the records that the pack already holds: no words are added about them, and no AI takes part.
import { z } from 'zod';
import { Id, IsoTime } from './api.js';

/** Why a record stands under "What is missing". */
export const handOverMissing = ['open_question', 'awaiting_review', 'not_built', 'stage_unknown', 'not_seen_working', 'evidence_missing'] as const;

export const HandOver = z.object({
  /** What was meant: the requirements that hold. */
  meant: z.array(Id),
  /** What was decided: the decisions that hold, those replaced (with what replaced them, when known), and those turned down. */
  decided: z.array(Id),
  replaced: z.array(z.object({ recordId: Id, byRecordId: Id.nullable() })),
  turnedDown: z.array(Id),
  /** What exists: facts that hold, and anything recorded as implemented or seen in practice. */
  exists: z.array(Id),
  /** What was checked: seen in practice, with the time somebody recorded. */
  checked: z.array(z.object({ recordId: Id, observedAt: IsoTime })),
  /** What is missing, as far as the records in the pack say. */
  missing: z.array(z.object({ recordId: Id, reasons: z.array(z.enum(handOverMissing)).min(1) })),
  /** What the pack left out: records withheld from an AI, and sources excluded or unavailable. */
  leftOut: z.object({ records: z.number().int(), sourcesExcluded: z.number().int(), sourcesUnavailable: z.number().int() }),
});
export type HandOver = z.infer<typeof HandOver>;
