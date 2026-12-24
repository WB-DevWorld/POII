// Shared vocabulary between the API, the web app and external clients.
// Enumerations here mirror BUILD-BASELINE.md §5 and ADR-0005. Changing meaning is a gated change.
import { z } from 'zod';

export const CONTRACT_VERSION = 'poii.v0';

export const recordKinds = ['fact', 'requirement', 'decision', 'question'] as const;
export const reviewStates = ['candidate', 'confirmed', 'rejected'] as const;
/** How another record relates to a record (the view of how records relate, off unless POII_RELATED_RECORDS_ENABLED=true). */
export const relationKinds = ['replaces', 'replaced_by', 'same_source', 'same_label'] as const;
export const lifecycleStatuses = ['proposed', 'decided', 'implemented', 'observed', 'unknown'] as const;
export const statedRoles = ['owner', 'assistant', 'third_party', 'unknown'] as const;
export const statementModes = ['quoted', 'pasted', 'paraphrased', 'ai_extracted'] as const;
export const timeStatuses = ['known', 'unknown', 'not_applicable', 'conflicting'] as const;
export const actorKinds = ['person', 'ai_assistant', 'agent_token', 'system'] as const;
export const authorities = ['owner', 'delegated'] as const;
export const evidenceRoles = ['primary', 'supporting'] as const;
export const anchorResults = ['exact', 'moved', 'lost'] as const;
/** How a record held up when a person checked it again (record reviews, migration 0024). */
export const reviewOutcomes = ['still_holds', 'partly_holds', 'did_not_hold', 'could_not_tell'] as const;
/** Why a record is due for a check: the date someone set, or no check for the stale period. */
export const reviewDueReasons = ['review_date', 'unchecked'] as const;
/** A person's vote on a record put to a vote (group proposals, migration 0025). */
export const voteChoices = ['agree', 'disagree', 'abstain'] as const;

export const RecordKind = z.enum(recordKinds);
export const ReviewState = z.enum(reviewStates);
export const LifecycleStatus = z.enum(lifecycleStatuses);
export const StatedRole = z.enum(statedRoles);
export const StatementMode = z.enum(statementModes);
export const TimeStatus = z.enum(timeStatuses);
export const ActorKind = z.enum(actorKinds);
export const Authority = z.enum(authorities);
export const EvidenceRole = z.enum(evidenceRoles);
export const AnchorResult = z.enum(anchorResults);
export const ReviewOutcome = z.enum(reviewOutcomes);
export const ReviewDueReason = z.enum(reviewDueReasons);
export const VoteChoice = z.enum(voteChoices);
export const RelationKind = z.enum(relationKinds);
export type RelationKind = z.infer<typeof RelationKind>;

export type RecordKind = z.infer<typeof RecordKind>;
export type ReviewState = z.infer<typeof ReviewState>;
export type LifecycleStatus = z.infer<typeof LifecycleStatus>;
export type StatedRole = z.infer<typeof StatedRole>;
export type StatementMode = z.infer<typeof StatementMode>;
export type TimeStatus = z.infer<typeof TimeStatus>;
export type ActorKind = z.infer<typeof ActorKind>;
export type Authority = z.infer<typeof Authority>;
export type EvidenceRole = z.infer<typeof EvidenceRole>;
export type AnchorResult = z.infer<typeof AnchorResult>;
export type ReviewOutcome = z.infer<typeof ReviewOutcome>;
export type ReviewDueReason = z.infer<typeof ReviewDueReason>;
export type VoteChoice = z.infer<typeof VoteChoice>;

/** A span inside one immutable source revision. Offsets are UTF-16 code units of the stored text. */
export const Locator = z.object({
  revisionId: z.uuid(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  excerpt: z.string().min(1).max(4000),
  excerptSha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type Locator = z.infer<typeof Locator>;

export const HealthReady = z.object({
  status: z.enum(['ready', 'unavailable']),
  version: z.string(),
  aiEnabled: z.boolean().optional(),
});
export type HealthReady = z.infer<typeof HealthReady>;

