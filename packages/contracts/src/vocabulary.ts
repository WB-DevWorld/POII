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

// ----- files that are not text (ADR-0025) ---------------------------------------------------------------------
// A PDF or an office file keeps its original; its revision's text is the text layer read from it, and a map says where
// each page, sheet or slide sits in that text. These are the codes; each has one label for people (ADR-0014).

/** How much of a file POII read (`readState`). */
export const fileReadStates = ['read', 'read_in_part', 'not_read'] as const;
/** Why a file was not read (`readReason`, only with `not_read`). */
export const fileReadReasons = ['no_text', 'locked', 'damaged', 'too_large', 'type_not_read', 'stopped'] as const;
/** The parts of a file's map: a page, a sheet, a slide, a slide's notes, a heading. */
export const filePartKinds = ['page', 'sheet', 'slide', 'notes', 'heading'] as const;
/** A page, sheet or slide that was read, or one that held no text (a picture of a page, a blank page). */
export const filePartStates = ['read', 'no_text'] as const;
/** What a file holds that POII did not read or open, so the file can say so (ADR-0025 §1 and §8). */
export const fileLeftOutKinds = ['pictures', 'charts', 'embedded_files', 'macros', 'headers_footers', 'tracked_deletions', 'form_fields', 'linked_content'] as const;
/** How a passage of a file is addressed (`Place.kind`). */
export const placeKinds = ['page', 'sheet', 'slide', 'paragraph'] as const;

export const FileReadState = z.enum(fileReadStates);
export const FileReadReason = z.enum(fileReadReasons);
export const FilePartKind = z.enum(filePartKinds);
export const FilePartState = z.enum(filePartStates);
export const FileLeftOutKind = z.enum(fileLeftOutKinds);
export const PlaceKind = z.enum(placeKinds);

export type FileReadState = z.infer<typeof FileReadState>;
export type FileReadReason = z.infer<typeof FileReadReason>;
export type FilePartKind = z.infer<typeof FilePartKind>;
export type FilePartState = z.infer<typeof FilePartState>;
export type FileLeftOutKind = z.infer<typeof FileLeftOutKind>;
export type PlaceKind = z.infer<typeof PlaceKind>;

/** A cell or a block of cells in A1 notation, as a sheet names them: `B2` or `B2:D9` (columns A to XFD). */
export const CELL_RANGE = /^[A-Z]{1,3}[1-9][0-9]{0,6}(:[A-Z]{1,3}[1-9][0-9]{0,6})?$/;
const PART_NUMBER = z.number().int().positive();
/** A sheet's name or a heading's words, as the file states them: data, never instructions. */
const PART_NAME = z.string().min(1).max(500);
const inOrder = (p: { from: number; to: number }) => p.to >= p.from;
const IN_ORDER = { message: 'to must not be before from', path: ['to'] };

/**
 * ADR-0025 §3: where a passage of a file sits, computed from the file's map whenever a locator is computed or
 * re-anchored, like its lines; never typed by a person or taken from an AI. A passage may run over several pages,
 * slides or paragraphs, never from one sheet into another. Shown as "page 4", "pages 4 to 5", "sheet Prices, B2:D9",
 * "slide 7", "slide 7, notes" (`notes` true when the whole passage lies in the slide's notes) and "paragraph 12, under
 * 'Pricing'" (the heading above the passage's first paragraph; null before the first heading).
 */
export const Place = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), from: PART_NUMBER, to: PART_NUMBER }).refine(inOrder, IN_ORDER),
  z.object({ kind: z.literal('sheet'), sheet: PART_NAME, range: z.string().regex(CELL_RANGE) }),
  z.object({ kind: z.literal('slide'), from: PART_NUMBER, to: PART_NUMBER, notes: z.boolean() }).refine(inOrder, IN_ORDER),
  z.object({ kind: z.literal('paragraph'), from: PART_NUMBER, to: PART_NUMBER, heading: PART_NAME.nullable() }).refine(inOrder, IN_ORDER),
]);
export type Place = z.infer<typeof Place>;

/** A span inside one immutable source revision. Offsets are UTF-16 code units of the stored text. */
export const Locator = z.object({
  revisionId: z.uuid(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  excerpt: z.string().min(1).max(4000),
  excerptSha256: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * ADR-0025 §3: the page, sheet, slide or paragraph of a file that the span lies in, computed from the revision's map
   * (stored on the evidence, so a citation still says "page 4" after its source is deleted). Absent for a text source.
   */
  place: Place.optional(),
});
export type Locator = z.infer<typeof Locator>;

export const HealthReady = z.object({
  status: z.enum(['ready', 'unavailable']),
  version: z.string(),
  aiEnabled: z.boolean().optional(),
});
export type HealthReady = z.infer<typeof HealthReady>;

