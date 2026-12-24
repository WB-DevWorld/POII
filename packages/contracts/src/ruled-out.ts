// "Was this already ruled out, and why?" (approved for the plan after launch, docs/project/ADDITIONS_AFTER_LAUNCH.md):
// GET /v1/ruled-out, which exists only while POII_RULED_OUT_ENABLED=true (ADR-0027).
import { z } from 'zod';
import { Id, IsoTime, WithheldRecord } from './api.js';
import { RecordKind } from './vocabulary.js';

export const RULED_OUT_DEFAULT_LIMIT = 10;
export const RULED_OUT_MAX_LIMIT = 50;

export const RuledOutQuery = z.object({
  /** Words the option was recorded with (web-search syntax, as in GET /v1/search): a record must hold all of them. */
  q: z.string().trim().min(1).max(500),
  limit: z.coerce.number().int().min(1).max(RULED_OUT_MAX_LIMIT).default(RULED_OUT_DEFAULT_LIMIT),
});
export type RuledOutQuery = z.infer<typeof RuledOutQuery>;

/** `rejected`: a person rejected the suggested record. `replaced`: it was confirmed once and a confirmed record took over. */
export const RuledOutHow = z.enum(['rejected', 'replaced']);
export type RuledOutHow = z.infer<typeof RuledOutHow>;

/**
 * Whether `reason` says why. `given`: in the person's own words (the rejection reason, or the note of the approval that
 * replaced it). `not_recorded`: nobody wrote one down, and POII never guesses. `withheld` (AI context): the record that
 * replaced it may not go to AI, so neither do its note, who approved it or when.
 */
export const RuledOutReasonState = z.enum(['given', 'not_recorded', 'withheld']);
export type RuledOutReasonState = z.infer<typeof RuledOutReasonState>;

export const RuledOutItem = z.object({
  id: Id,
  kind: RecordKind,
  title: z.string(),
  how: RuledOutHow,
  reason: z.string().nullable(),
  reasonState: RuledOutReasonState,
  /** `rejected` only: what the person said would make it worth looking at again. Absent when nobody said. */
  reopenWhen: z.string().optional(),
  /** Null when unknown or withheld. */
  ruledOutAt: IsoTime.nullable(),
  ruledOutByDisplayName: z.string().nullable(),
  /** The confirmed record that took over (`replaced` only). In AI context one from never-send material shows title and ids. */
  replacedBy: z.union([WithheldRecord, z.object({ id: Id, kind: RecordKind, title: z.string() })]).nullable(),
});
export type RuledOutItem = z.infer<typeof RuledOutItem>;

export const RuledOutResponse = z.object({
  query: z.string(),
  /** Best match first. */
  items: z.array(RuledOutItem),
  /** True when more records match than `limit`, or more than one question looks at: add a word to narrow it. */
  more: z.boolean(),
});
export type RuledOutResponse = z.infer<typeof RuledOutResponse>;
