// HTTP API contract for POII (release one, manual journey). Mirrors docs/api.md.
// Request and response shapes are zod schemas so the API validates input and the web app types output.
import { z } from 'zod';
import {
  ActorKind, AnchorResult, Authority, EvidenceRole, FileLeftOutKind, FilePartKind, FilePartState, FileReadReason, FileReadState,
  LifecycleStatus, Locator, Place, RecordKind, ReviewState, StatedRole, StatementMode, TimeStatus,
} from './vocabulary.js';

export const Id = z.uuid();
export const IsoTime = z.iso.datetime({ offset: true });
/**
 * Ids in a query string, comma separated: at most 200, each once (project API rules: one call for a page's rows, never
 * one call per row). `?ids=a,b,c`; an empty value is no list.
 */
export const IdList = z.preprocess(
  v => (typeof v === 'string' ? [...new Set(v.split(',').map(x => x.trim()).filter(Boolean))] : v),
  z.array(Id).min(1).max(200),
);

export const ApiError = z.object({
  error: z.string(),
  message: z.string(),
  requestId: z.string(),
  details: z.unknown().optional(),
});
export type ApiError = z.infer<typeof ApiError>;

// ----- identity -------------------------------------------------------------------------------

export const ActorView = z.object({
  id: Id,
  kind: ActorKind,
  displayName: z.string(),
  authority: Authority.nullable(),
  details: z.record(z.string(), z.unknown()),
  revokedAt: IsoTime.nullable(),
});
export type ActorView = z.infer<typeof ActorView>;

/** ADR-0016: a person's role in the workspace. `admin` only while POII_TEAM_ADMIN_ENABLED=true. Contributor comes later. */
export const MemberRole = z.enum(['owner', 'admin', 'approver', 'viewer']);
export type MemberRole = z.infer<typeof MemberRole>;
/** The capabilities of apps/api/src/authorization/authorization.ts, the single authorisation path. */
export const Capability = z.enum([
  'read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work',
  'manage_organising', 'share', 'manage_caps', 'manage_connectors',
  // ADR-0027: connect work apps (GitHub, Slack, Jira, Google Drive, email) that POII reads from.
  'manage_work_apps',
  // ADR-0022: choose the top tier of AI model (ADR-0018 §3): the owner, or an approver the owner allowed it.
  'ai_top_tier',
  // ADR-0016 §4: read and export the audit log; offered only while POII_AUDIT_LOG_ENABLED=true.
  'view_audit',
  // ADR-0016 Amendment 1, part B: change a person's role and end their sign-ins; `manage_admins`: also an admin's.
  // Offered only while POII_TEAM_ADMIN_ENABLED=true.
  'manage_roles', 'manage_admins',
]);
export type Capability = z.infer<typeof Capability>;

export const MeResponse = z.object({
  actor: ActorView,
  workspace: z.object({ id: Id, name: z.string() }),
  capabilities: z.object({ canConfirm: z.boolean(), canDelete: z.boolean(), canPropose: z.boolean() }),
  aiEnabled: z.boolean(),
  /** ADR-0016: the person's role in this workspace; null for a token. */
  role: MemberRole.nullable().optional(),
  /** ADR-0016: every capability this actor holds (for example `manage_people` shows the People page). */
  allowed: z.array(Capability).optional(),
});
export type MeResponse = z.infer<typeof MeResponse>;

export const CreateActorRequest = z.object({
  kind: z.enum(['person', 'ai_assistant']),
  displayName: z.string().min(1).max(200),
  details: z.record(z.string(), z.unknown()).default({}),
});
export type CreateActorRequest = z.infer<typeof CreateActorRequest>;

// ----- sources --------------------------------------------------------------------------------

export const SourceOrigin = z.record(z.string(), z.unknown());

export const CreateSourceRequest = z.object({
  title: z.string().min(1).max(500),
  kind: z.enum(['paste', 'upload']),
  content: z.string().min(1).max(20_000_000),
  mediaType: z.string().max(100).default('text/plain'),
  fileName: z.string().max(500).optional(),
  origin: SourceOrigin.default({}),
  originKey: z.string().max(500).optional(),
  aiAllowed: z.boolean().default(true),
});
export type CreateSourceRequest = z.infer<typeof CreateSourceRequest>;

/** The held original of a revision: the SHA-256 (hex) of its bytes, their size and their media type. */
export const RevisionOriginal = z.object({
  sha256: z.string(),
  byteLength: z.number().int().positive(),
  mediaType: z.string(),
  /**
   * ADR-0025 §4, a file that is not text: the name the file arrived under when this revision was made, for "Download the
   * original". A name from the person's device: data, never instructions. Absent for a conversation's raw export.
   */
  fileName: z.string().nullable().optional(),
});
export type RevisionOriginal = z.infer<typeof RevisionOriginal>;
/**
 * What made a revision's text from its original, for example `poii.conversation-import` version 1. `currentVersion`
 * (ADR-0023 §8) is the version of that importer this POII runs now; when it is above `version`, a person can ask for a
 * new readable copy of the current revision (`POST /v1/sources/:id/revisions/from-original`). Absent for an importer
 * this POII does not run.
 */
export const TextMadeBy = z.object({
  name: z.string(),
  version: z.number().int().positive(),
  currentVersion: z.number().int().positive().optional(),
});
export type TextMadeBy = z.infer<typeof TextMadeBy>;

/**
 * ADR-0025 §1 and §9, a revision of a file that is not text (a PDF; Word, PowerPoint and Excel when their extractors
 * land): how much of it POII read, and why not. The codes have one label each (ADR-0014; the words come with the screens).
 */
export const FileReading = z.object({
  state: FileReadState,
  /** Set exactly when `state` is `not_read`. */
  reason: FileReadReason.nullable(),
  /**
   * With `too_large`: the limit the file passed (`maxPdfPages`, `maxPdfBytes`, `maxInputBytes`, ...), what it allows, and
   * the file's own figure when it is known.
   */
  limit: z.object({ name: z.string(), allowed: z.number().int().nonnegative(), found: z.number().int().nonnegative().nullable() }).nullable(),
  /** The exact versions of the libraries the extractor used, for example `{ "pdfjs-dist": "6.5.438" }`; empty when none. */
  libraries: z.record(z.string(), z.string()),
  /** What the file holds that POII did not read or open (pictures, embedded files, macros, ...), as a count per code. */
  leftOut: z.partialRecord(FileLeftOutKind, z.number().int().positive()),
});
export type FileReading = z.infer<typeof FileReading>;

export const RevisionMeta = z.object({
  id: Id,
  revisionNo: z.number().int().positive(),
  contentSha256: z.string(),
  byteLength: z.number().int().nonnegative(),
  lineCount: z.number().int().nonnegative(),
  note: z.string().nullable(),
  createdAt: IsoTime,
  createdByActorId: Id,
  /**
   * A revision whose text was made from held bytes (ADR-0023 §8; later, files that are not text): the held original,
   * which `GET /v1/sources/:id/original?revisionId=` returns byte for byte. Null for a revision that is its own
   * original (a paste, a text upload, a chat). `contentSha256`, `byteLength` and `lineCount` describe the text.
   */
  original: RevisionOriginal.nullable(),
  /** How the text was made from the original: the importer or extractor and its version. Null without an original. */
  textMadeBy: TextMadeBy.nullable(),
  /**
   * ADR-0025: a file that is not text; its text is the text layer read from `original` by `textMadeBy` (empty when it
   * was not read). Null for every other revision, a conversation's raw export included.
   */
  reading: FileReading.nullable().optional(),
  /** Only on the response to POST /v1/sources/:id/revisions when a new revision was added: how evidence re-anchored. */
  reanchored: z.object({ exact: z.number().int().nonnegative(), moved: z.number().int().nonnegative(), lost: z.number().int().nonnegative() }).optional(),
});
export type RevisionMeta = z.infer<typeof RevisionMeta>;

export const RevisionView = RevisionMeta.extend({ contentText: z.string() });
export type RevisionView = z.infer<typeof RevisionView>;

export const SourceView = z.object({
  id: Id,
  title: z.string(),
  /** ADR-0020: `chat` is an Ask POII chat, a source only Ask POII creates and adds text to. */
  kind: z.enum(['paste', 'upload', 'import', 'chat']),
  mediaType: z.string(),
  origin: SourceOrigin,
  originKey: z.string().nullable(),
  aiAllowed: z.boolean(),
  archivedAt: IsoTime.nullable(),
  createdAt: IsoTime,
  createdByActorId: Id,
  currentRevision: RevisionMeta,
  revisionCount: z.number().int().positive(),
  recordCount: z.number().int().nonnegative(),
  /** ADR-0015 §3: records citing this source that wait for review (candidates), for "how many suggestions wait". */
  candidateCount: z.number().int().nonnegative(),
  /**
   * Decision 30 of the owner (2026-12-15), "N decided" on a file's row: the current decisions resting on this source,
   * that is decisions that count now by the rule of `GET /v1/decisions/current` (confirmed, with an approval, replaced
   * by no confirmed record) with evidence quoting it. Each decision counts once, however many of its passages are here.
   */
  decidedCount: z.number().int().nonnegative(),
  /** True when this call found an identical source and returned it instead of creating one. */
  deduplicated: z.boolean().optional(),
  /**
   * ADR-0015 §6, only with deduplicated: true. The content arrived marked never-send while the existing source was
   * allowed, so the existing source (and every record quoting it) is now never-send. The strictest setting wins.
   */
  neverSendTightened: z.boolean().optional(),
});
export type SourceView = z.infer<typeof SourceView>;

/**
 * ADR-0015 §6: one arrival of content (GET /v1/sources/:id/arrivals). `created` made the source; `same_origin` and
 * `same_content` matched it by origin key or by identical text; `revision_added` stored new content of the same origin
 * as a new revision. `backfilled` arrivals were reconstructed from existing sources when arrivals started (migration 0006).
 */
export const ArrivalOutcome = z.enum(['created', 'same_origin', 'same_content', 'revision_added']);
export type ArrivalOutcome = z.infer<typeof ArrivalOutcome>;
export const SourceArrivalView = z.object({
  id: Id,
  sourceId: Id,
  revisionId: Id.nullable(),
  outcome: ArrivalOutcome,
  arrivedAt: IsoTime,
  actorId: Id,
  kind: z.enum(['paste', 'upload', 'import', 'chat']),
  title: z.string(),
  fileName: z.string().nullable(),
  originKey: z.string().nullable(),
  origin: SourceOrigin,
  contentSha256: z.string(),
  byteLength: z.number().int().nonnegative(),
  aiAllowedRequested: z.boolean(),
  neverSendTightened: z.boolean(),
  backfilled: z.boolean(),
});
export type SourceArrivalView = z.infer<typeof SourceArrivalView>;

/**
 * ADR-0023 §8: the raw export of an imported conversation, kept byte for byte as the original of its revision
 * (docs/conversation-import.md, "The raw export"). `held`: POII holds the exact bytes the revision was read from;
 * `GET /v1/sources/:id/original` returns them. `not_held`: an imported conversation whose raw export POII does not
 * hold (it was imported before raw exports were kept and its upload is gone, or it was sent as parsed JSON).
 * `not_applicable`: not an imported conversation (a paste, a document, a hook capture, an Ask POII chat).
 */
export const RawExportHeld = z.object({
  state: z.literal('held'),
  /** The revision whose text was made from these bytes. */
  revisionId: Id,
  sha256: z.string(),
  byteLength: z.number().int().positive(),
  mediaType: z.string(),
  /** Which export it is one conversation of, and the conversation's own id in it (from the source's origin). */
  exportFormat: z.enum(['chatgpt-export', 'claude-export']),
  conversationId: z.string(),
  /** The importer whose rendering of these bytes is the revision's text, and its version. */
  textMadeBy: TextMadeBy,
  /** Where the bytes sat in a kept upload, when they came from one; null for a file sent in a request. */
  upload: z.object({
    sha256: z.string(),
    /** The archive member when the upload is a ZIP; null when the upload is the JSON file itself. */
    member: z.string().nullable(),
    /** In the member or file, uncompressed: start inclusive, end exclusive. */
    byteStart: z.number().int().nonnegative(),
    byteEnd: z.number().int().positive(),
  }).nullable(),
});
export type RawExportHeld = z.infer<typeof RawExportHeld>;
export const SourceRawExport = z.discriminatedUnion('state', [
  RawExportHeld,
  z.object({ state: z.literal('not_held') }),
  z.object({ state: z.literal('not_applicable') }),
]);
export type SourceRawExport = z.infer<typeof SourceRawExport>;
/** `?revisionId=` of `GET /v1/sources/:id/original`: the current revision by default. */
export const OriginalQuery = z.object({ revisionId: Id.optional() });
export type OriginalQuery = z.infer<typeof OriginalQuery>;
/**
 * `GET /v1/sources/:id/original/structure` (ADR-0023 §8): one part of an imported conversation's raw export, read as JSON.
 * Up to this size the API reads the whole raw export for each answer; past it the answer says `too_large` and Raw, which
 * reads by pages and has no limit, is the way in. A single long conversation is usually well under 1 MiB.
 */
export const RAW_STRUCTURE_MAX_BYTES = 4 * 1024 * 1024;
/** The values of the part opened are listed this many at a time (`from`). */
export const RAW_STRUCTURE_PAGE = 40;
/** The longest path to a part, percent-encoded as an address carries it. A part further down is read in Raw. */
export const RAW_STRUCTURE_AT_WEIGHT = 200;
/** `at`: a JSON Pointer (RFC 6901) to the part, the whole raw export by default. `from`: the first value listed. */
export const RawStructureQuery = z.object({
  revisionId: Id.optional(),
  at: z.string().regex(/^(?:\/[^]*)?$/, 'a JSON Pointer: empty, or starting with /')
    .refine(at => !/\p{Surrogate}/u.test(at) && encodeURIComponent(at).length <= RAW_STRUCTURE_AT_WEIGHT, `at most ${RAW_STRUCTURE_AT_WEIGHT} characters, percent-encoded`)
    .default(''),
  from: z.coerce.number().int().min(0).max(9_999_999).default(0).transform(n => n - (n % RAW_STRUCTURE_PAGE)),
});
export type RawStructureQuery = z.infer<typeof RawStructureQuery>;
export const RawJsonKind = z.enum(['object', 'array', 'string', 'number', 'boolean', 'null']);
export type RawJsonKind = z.infer<typeof RawJsonKind>;
/** One value of the raw export, as Structure lists it. */
export interface RawStructureRow {
  /** Its name in the object above it (cut when long), or its position (from 0) in the list above it. */
  name: string | number;
  /** A name that was cut: its whole length in characters. */
  nameLength?: number;
  /** The path that opens it; null when it would pass RAW_STRUCTURE_AT_WEIGHT, and the value is read in Raw. */
  at: string | null;
  kind: RawJsonKind;
  /** An object or a list: how many values it holds. */
  count?: number;
  /** Any other value: the text it holds, or as written (a number, true, false, null), cut when long. */
  value?: string;
  /** A value that was cut: its whole length in characters. */
  length?: number;
  /** An object or a list drawn here: its first values. Absent: opening it lists them. */
  children?: RawStructureRow[];
}
export const RawStructureRow: z.ZodType<RawStructureRow> = z.lazy(() => z.object({
  name: z.union([z.string(), z.number().int().nonnegative()]),
  nameLength: z.number().int().positive().optional(),
  at: z.string().nullable(),
  kind: RawJsonKind,
  count: z.number().int().nonnegative().optional(),
  value: z.string().optional(),
  length: z.number().int().positive().optional(),
  children: z.array(RawStructureRow).optional(),
}));
export const RawStructurePart = z.object({
  /** The way to it from the top, each step with the path that opens it. */
  path: z.array(z.object({ name: z.union([z.string(), z.number().int().nonnegative()]), at: z.string() })),
  at: z.string(),
  kind: RawJsonKind,
  /** Where it starts in the raw export (bytes), for the way to the same place in Raw. */
  startByte: z.number().int().nonnegative(),
  /** An object or a list: how many values it holds; `rows` lists them from `from` on. */
  count: z.number().int().nonnegative(),
  from: z.number().int().nonnegative(),
  rows: z.array(RawStructureRow),
  value: z.string().optional(),
  length: z.number().int().positive().optional(),
});
export type RawStructurePart = z.infer<typeof RawStructurePart>;
export const RawStructureView = z.object({
  revisionId: Id,
  sha256: z.string(),
  /** `drawn`: `part` is there. `no_such_part`: nothing is at `at`. `not_json`: `notJson` says where it goes wrong. */
  state: z.enum(['drawn', 'too_large', 'not_json', 'no_such_part']),
  notJson: z.string().nullable(),
  /** Some bytes are not UTF-8 text and show as U+FFFD; the bytes held are unchanged. */
  replaced: z.boolean(),
  part: RawStructurePart.nullable(),
});
export type RawStructureView = z.infer<typeof RawStructureView>;
/** The response header of `GET /v1/sources/:id/original` naming the SHA-256 (hex) of the bytes in the body. */
export const ORIGINAL_SHA256_HEADER = 'x-poii-sha256';

/**
 * ADR-0025 §9: bring in a file from a completed upload (ADR-0017), `POST /v1/sources/files`. 202 with the job that
 * recognises the file by its content, keeps its original and reads it in a child process (`source.bring_in_file`;
 * watch it at `GET /v1/jobs/:id`, whose `result` is a FileBroughtIn). The same bytes again make no new source
 * (`deduplicated`); a never-send arrival of them makes the existing source never-send.
 */
export const BringInFileRequest = z.object({
  uploadId: Id,
  /** The source's title; the upload's file name when left out. */
  title: z.string().min(1).max(500).optional(),
  aiAllowed: z.boolean().default(true),
  /**
   * Added from a project's page: once the job has brought the file in, it is filed in this project as `POST /v1/filing`
   * files it, as its home unless the same bytes were already a source (FileBroughtIn `filing`). The project is checked
   * when the request is made, as filing checks it: `404` when it is not in this workspace, `409 project_archived`.
   */
  projectId: Id.optional(),
});
export type BringInFileRequest = z.infer<typeof BringInFileRequest>;
/**
 * ADR-0025 §5, `POST /v1/sources/:id/files`: a new version of a file (other bytes) as a new revision of the same source,
 * by the same job; evidence is re-anchored as for any new revision. The same bytes as the current revision add nothing.
 */
export const AddFileRevisionRequest = z.object({
  uploadId: Id,
  note: z.string().max(2000).optional(),
});
export type AddFileRevisionRequest = z.infer<typeof AddFileRevisionRequest>;
/** 202 to either: the job to watch. */
export const FileJobAccepted = z.object({ jobId: Id });
export type FileJobAccepted = z.infer<typeof FileJobAccepted>;
/**
 * The `result` of a finished `source.bring_in_file` job. `outcome` is the arrival's (`created`, `same_content`,
 * `revision_added`). `reading` is null for a text file, which becomes a source of text as a paste does; for the same
 * bytes again, it is how much of the file they already are was read. A kind POII
 * refuses (sound, video, archives, programs, anything unknown) fails the job with `file_kind_refused`, and nothing is kept.
 * `nameDisagrees`: the file's name says another kind than its content; the content decided (ADR-0025 §1, "the screen
 * says so"). `reanchored`, only when a new version of a file was added: how evidence re-anchored, as for text.
 */
export const FileBroughtIn = z.object({
  sourceId: Id,
  revisionId: Id.nullable(),
  outcome: ArrivalOutcome,
  deduplicated: z.boolean(),
  neverSendTightened: z.boolean(),
  /** The file's type as recognised from its content, never from its name alone. */
  mediaType: z.string(),
  reading: z.object({ state: FileReadState, reason: FileReadReason.nullable() }).nullable(),
  nameDisagrees: z.boolean(),
  reanchored: z.object({ exact: z.number().int().nonnegative(), moved: z.number().int().nonnegative(), lost: z.number().int().nonnegative() }).optional(),
  /**
   * Only when the request named a project (`projectId`). `filed`: the source is in it now. `neverSendTightened`: the
   * project is never-send, so filing made the source never-send too. Not filed (`filed: false`) when the project was
   * archived or removed while the file was read: the source is kept, unfiled.
   */
  filing: z.object({ projectId: Id, filed: z.boolean(), neverSendTightened: z.boolean() }).optional(),
});
export type FileBroughtIn = z.infer<typeof FileBroughtIn>;
/** The job kind that brings in a file. */
export const BRING_IN_FILE_JOB = 'source.bring_in_file';

/**
 * ADR-0025 §5, "Read again": the original of a file's current revision is read again, unchanged, by the extractor that
 * reads its kind now (or, for a kind no extractor reads, recognised again). `POST /v1/sources/:id/read-again` does it for
 * one file (capability `propose`, as adding a revision; the `source.read_again` job); `POST /v1/sources/read-again` for
 * every file of the workspace (capability `oversee_work`, the owner; the `source.read_all_again` job). Both answer 202
 * with the job (FileJobAccepted). Nothing is ever read again by itself: not on a deploy, not when an extractor changes.
 */
export const ReadAgainRequest = z.object({});
export type ReadAgainRequest = z.infer<typeof ReadAgainRequest>;
/**
 * What reading one file again did.
 * - `unchanged`: the same text and the same map; nothing is created, and an audit event records that it was checked and
 *   by which extractor and version.
 * - `revision_added`: another text or map; a new revision of the same source, made from the same original, its evidence
 *   re-anchored (`exact`, `moved` or `lost`, never silently re-pointed; a citation's `place` worked out again).
 * - `not_stored`: another result that is not stored (`code` says why): the new reading holds no text where the current
 *   revision holds some (`code` is its reason: `stopped`, `too_large`, `damaged` …), so marks are never lost to a reading
 *   that stopped; or another revision of the source already has exactly that text (`revision_content_exists`, until the
 *   old uniqueness rule is dropped by its contract migration).
 * - `source_changed`: the source got another revision, stopped being a file or was deleted before the reading was
 *   stored; nothing is stored.
 */
export const ReadAgainOutcome = z.enum(['unchanged', 'revision_added', 'not_stored', 'source_changed']);
export type ReadAgainOutcome = z.infer<typeof ReadAgainOutcome>;
/** The `result` of a finished `source.read_again` job, and one file of the owner's run. */
export const FileReadAgain = z.object({
  sourceId: Id,
  /** The revision whose original was read again. */
  readRevisionId: Id,
  outcome: ReadAgainOutcome,
  /** The new revision, with `revision_added`; null otherwise. */
  revisionId: Id.nullable(),
  /** What read the original this time; null with `source_changed`. */
  textMadeBy: TextMadeBy.nullable(),
  /** How much of the file was read this time; null with `source_changed`. */
  reading: z.object({ state: FileReadState, reason: FileReadReason.nullable() }).nullable(),
  /** With `revision_added`: how evidence re-anchored. */
  reanchored: z.object({ exact: z.number().int().nonnegative(), moved: z.number().int().nonnegative(), lost: z.number().int().nonnegative() }).optional(),
  /** With `not_stored`: why. Null otherwise. */
  code: z.string().nullable(),
});
export type FileReadAgain = z.infer<typeof FileReadAgain>;
/** The job kind that reads one file again. */
export const READ_AGAIN_JOB = 'source.read_again';
/** The most files a run's `changed` lists. */
export const MAX_READ_AGAIN_LISTED = 100;
/**
 * The `result` of a finished `source.read_all_again` job: every file of the workspace (a source whose current revision
 * is a file, archived ones included; never a text source, a conversation or an Ask POII chat), read again one after
 * another, each stored in its own transaction. A source deleted, or no longer a file, by the time the run reaches it is
 * left out. The run stops at a file whose stored original is not the one its revision recorded (`original_changed`) or
 * is gone (`original_missing`); the files before it stay done. Asking again while a run waits or runs returns that
 * run's job.
 */
export const FilesReadAgain = z.object({
  /** Files read again. */
  files: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  revisionsAdded: z.number().int().nonnegative(),
  notStored: z.number().int().nonnegative(),
  sourceChanged: z.number().int().nonnegative(),
  /** Every file whose outcome is not `unchanged`, at most MAX_READ_AGAIN_LISTED. */
  changed: z.array(FileReadAgain).max(MAX_READ_AGAIN_LISTED),
  /** True when more files changed than `changed` lists. */
  more: z.boolean(),
});
export type FilesReadAgain = z.infer<typeof FilesReadAgain>;
/** The job kind of the owner's run over every file. */
export const READ_ALL_AGAIN_JOB = 'source.read_all_again';

export const SourceDetail = SourceView.extend({
  revisions: z.array(RevisionMeta),
  currentRevision: RevisionView,
  /** ADR-0023 §8: the raw export of the current revision. Each revision says its own in `revisions[].original`. */
  rawExport: SourceRawExport,
});
export type SourceDetail = z.infer<typeof SourceDetail>;

export const AddRevisionRequest = z.object({ content: z.string().min(1).max(20_000_000), note: z.string().max(2000).optional() });
export const UpdateSourceRequest = z.object({
  title: z.string().min(1).max(500).optional(),
  aiAllowed: z.boolean().optional(),
  archived: z.boolean().optional(),
});
export const DeleteSourceRequest = z.object({ reason: z.string().max(2000).optional() });
export const ListSourcesQuery = z.object({
  /** Only these sources (at most 200), in the list's order; `archived` still applies (use `all` to get them whatever their state). */
  ids: IdList.optional(),
  archived: z.enum(['true', 'false', 'all']).default('false'),
  /** Only sources whose title holds every word of it, case ignored (a link's "find a source"; owner's page budget). */
  title: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// ----- records --------------------------------------------------------------------------------

export const EvidenceInput = z.object({
  sourceId: Id,
  /** Defaults to the source's current revision. */
  revisionId: Id.optional(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().positive(),
  role: EvidenceRole.default('primary'),
});
export type EvidenceInput = z.infer<typeof EvidenceInput>;

export const TimeConflict = z.object({ value: IsoTime.nullable(), sourceId: Id.optional(), note: z.string().max(500).optional() });

export const RecordTimes = z.object({
  effectiveAt: IsoTime.nullable().optional(),
  effectiveAtStatus: TimeStatus.optional(),
  observedAt: IsoTime.nullable().optional(),
  observedAtStatus: TimeStatus.optional(),
  timeConflicts: z.array(TimeConflict).nullable().optional(),
});

export const CreateRecordRequest = RecordTimes.extend({
  kind: RecordKind,
  title: z.string().min(1).max(500),
  body: z.string().max(100_000).default(''),
  lifecycleStatus: LifecycleStatus.default('unknown'),
  statedByActorId: Id.nullable().optional(),
  statedRole: StatedRole.default('unknown'),
  statementMode: StatementMode,
  supersedesRecordId: Id.optional(),
  evidence: z.array(EvidenceInput).min(1),
  /**
   * ADR-0020 §5: a person's own proposal from this Ask POII chat. Stated by the caller (`statedRole` `owner` for the owner,
   * `third_party` for anyone else; `unknown` counts as not given) in their own words (`statementMode` `paraphrased`), and
   * every evidence span lies within a passage a checked citation of the chat opened, or within the caller's own message in
   * it (default, owner to confirm). A person only. Never confirmed: a candidate like any other.
   */
  fromChatId: Id.optional(),
});
export type CreateRecordRequest = z.infer<typeof CreateRecordRequest>;

export const UpdateRecordRequest = RecordTimes.extend({
  title: z.string().min(1).max(500).optional(),
  body: z.string().max(100_000).optional(),
  kind: RecordKind.optional(),
  lifecycleStatus: LifecycleStatus.optional(),
  statedByActorId: Id.nullable().optional(),
  statedRole: StatedRole.optional(),
  statementMode: StatementMode.optional(),
  note: z.string().max(2000).optional(),
});
export type UpdateRecordRequest = z.infer<typeof UpdateRecordRequest>;

export const ConfirmRecordRequest = z.object({
  note: z.string().max(2000).optional(),
  /** Defaults to supersedesRecordId when the record supersedes another. */
  antecedentRecordId: Id.optional(),
});
export const RejectRecordRequest = z.object({ reason: z.string().min(1).max(2000) });
export const SetStatusRequest = z.object({
  lifecycleStatus: LifecycleStatus,
  observedAt: IsoTime.nullable().optional(),
  observedAtStatus: TimeStatus.optional(),
  note: z.string().max(2000).optional(),
});
export const SupersedeRecordRequest = CreateRecordRequest.omit({ supersedesRecordId: true });

export const EvidenceView = z.object({
  id: Id,
  sourceId: Id.nullable(),
  originalSourceId: Id,
  sourceTitle: z.string().nullable(),
  revisionId: Id.nullable(),
  revisionNo: z.number().int().nullable(),
  locator: Locator,
  role: EvidenceRole,
  anchorResult: AnchorResult,
  /** False when the source was deleted; exports list it as unavailable. */
  available: z.boolean(),
  sourceAiAllowed: z.boolean().nullable(),
  /** Only on a passage of a chat an assistant retold (ADR-0026, open question 8): POII cannot check its words. */
  retold: z.literal(true).optional(),
});
export type EvidenceView = z.infer<typeof EvidenceView>;

export const ApprovalView = z.object({
  id: Id,
  approvedByActorId: Id,
  approvedByDisplayName: z.string(),
  authority: Authority,
  approvedAt: IsoTime,
  antecedentRecordId: Id.nullable(),
  note: z.string().nullable(),
});
export type ApprovalView = z.infer<typeof ApprovalView>;

export const RecordSummary = z.object({
  id: Id,
  kind: RecordKind,
  title: z.string(),
  reviewState: ReviewState,
  lifecycleStatus: LifecycleStatus,
  statedRole: StatedRole,
  statementMode: StatementMode,
  statedByDisplayName: z.string().nullable(),
  recordedAt: IsoTime,
  effectiveAt: IsoTime.nullable(),
  effectiveAtStatus: TimeStatus,
  observedAt: IsoTime.nullable(),
  observedAtStatus: TimeStatus,
  supersedesRecordId: Id.nullable(),
  supersededByRecordId: Id.nullable(),
  /** Review state of `supersededByRecordId`: only `confirmed` means this record is replaced; `candidate` means a
   * replacement is waiting for confirmation and this record still counts. Null when there is no successor. */
  supersededByReviewState: z.enum(['candidate', 'confirmed']).nullable(),
  aiAllowed: z.boolean(),
  versionNo: z.number().int().positive(),
  updatedAt: IsoTime,
});
export type RecordSummary = z.infer<typeof RecordSummary>;

export const RecordVersionView = z.object({
  versionNo: z.number().int().positive(),
  changeKind: z.enum(['create', 'edit', 'confirm', 'reject', 'supersede', 'status', 'evidence']),
  changedByActorId: Id,
  changedByDisplayName: z.string(),
  changedAt: IsoTime,
  note: z.string().nullable(),
  snapshot: z.record(z.string(), z.unknown()),
});

export const RecordDetail = RecordSummary.extend({
  body: z.string(),
  statedByActorId: Id.nullable(),
  timeConflicts: z.array(TimeConflict).nullable(),
  rejectedAt: IsoTime.nullable(),
  rejectionReason: z.string().nullable(),
  origin: z.record(z.string(), z.unknown()).nullable(),
  evidence: z.array(EvidenceView),
  approvals: z.array(ApprovalView),
  versions: z.array(RecordVersionView),
  /** The chain of confirmed successors, nearest first. Empty when the record is current or unconfirmed. */
  supersededBy: z.array(z.object({ id: Id, title: z.string(), reviewState: ReviewState })),
  supersedes: z.object({ id: Id, title: z.string(), reviewState: ReviewState }).nullable(),
});
export type RecordDetail = z.infer<typeof RecordDetail>;

/** The filters of the records list, shared by the list and its count (`GET /v1/records/count`). */
const RecordFilters = {
  kind: RecordKind.optional(),
  reviewState: ReviewState.optional(),
  lifecycleStatus: LifecycleStatus.optional(),
  sourceId: Id.optional(),
  /**
   * ADR-0023 §5, "Decided now" as a filter of Records. `true`: only records that count now, by the rule of
   * `GET /v1/decisions/current` (confirmed, with an approval, and replaced by no confirmed record), of every kind
   * unless `kind` names one; each row then carries `current` (`RecordListItem`). `false` or left out: no such filter,
   * and the rows are plain `RecordSummary`. It combines with the other filters like they combine with each other.
   */
  current: z.enum(['true', 'false']).optional(),
};
export const ListRecordsQuery = z.object({
  ...RecordFilters,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
/** `GET /v1/records/count`: the filters of `GET /v1/records`, without paging. */
export const CountRecordsQuery = z.object(RecordFilters);
/** How many records match, exactly: never capped, never rounded. */
export const RecordCountResponse = z.object({ total: z.number().int().nonnegative() });
export type RecordCountResponse = z.infer<typeof RecordCountResponse>;

// ----- views ----------------------------------------------------------------------------------

/**
 * A project, and a folder in it, where a source that a record quotes is filed (ADR-0015 §3 and §5: "the current
 * picture" by area). Filing is navigation only: it never changes the record.
 */
export const RecordPlace = z.object({
  projectId: Id,
  projectName: z.string(),
  /** True when the project is the home project of that source. */
  home: z.boolean(),
  /** Null: filed in the project, in no folder of it. */
  folderId: Id.nullable(),
  /** The folder's path inside its project, outermost first, for example "Release one › Hosting". */
  folderPath: z.string().nullable(),
});
export type RecordPlace = z.infer<typeof RecordPlace>;

export const CurrentDecision = z.object({
  record: RecordSummary,
  approval: ApprovalView,
  /** Records this decision replaced, oldest last. */
  replaced: z.array(z.object({ id: Id, title: z.string(), approvedAt: IsoTime.nullable() })),
  primaryEvidence: EvidenceView.nullable(),
  staleness: z.object({
    lastObservedAt: IsoTime.nullable(),
    label: z.enum(['observed', 'stale', 'unknown']),
  }),
  /**
   * Where the sources it quotes are filed: home projects first, then by project and folder name. Empty when none is
   * filed anywhere. Absent from APIs older than the picture's areas.
   */
  filedIn: z.array(RecordPlace).optional(),
});
export type CurrentDecision = z.infer<typeof CurrentDecision>;

/**
 * What a row of `GET /v1/records?current=true` says about a record that counts now: the parts of a `CurrentDecision`
 * besides the record itself and where it is filed, worked out the same way. Who confirmed it and with what authority
 * (`approval`, the latest), the records it replaced (`replaced`, oldest last), the passage it rests on
 * (`primaryEvidence`, with the source's title, the lines and the anchor state; `available: false` when the source was
 * deleted) and whether it was seen in practice lately (`staleness`).
 */
export const RecordCurrentFacts = CurrentDecision.pick({ approval: true, replaced: true, primaryEvidence: true, staleness: true });
export type RecordCurrentFacts = z.infer<typeof RecordCurrentFacts>;
/**
 * A row of `GET /v1/records`. `current` is there only when the list was asked for with `current=true`.
 * Serious gap 10 of the New look (ADR-0023 §6: a record is shown as its sentence, with the quote it came from and a link
 * to where it was said), on every row: `primaryEvidence`, the passage it rests on, picked as for the current decisions
 * (the first evidence marked primary, else the first): the source's id and title, the revision, the locator with its
 * excerpt, characters and lines, and the anchor state; `available: false` when the source was deleted; null when the
 * record quotes nothing. `filedIn`: where the sources it quotes are filed, home projects first, as `CurrentDecision`
 * gives it; empty when none is filed anywhere.
 */
export const RecordListItem = RecordSummary.extend({
  current: RecordCurrentFacts.optional(),
  primaryEvidence: EvidenceView.nullable(),
  filedIn: z.array(RecordPlace),
});
export type RecordListItem = z.infer<typeof RecordListItem>;

/**
 * `GET /v1/decisions/current` and `GET /v1/questions/open`. `asOf` shows the view as it stood at that moment, rebuilt
 * from the record history (every change is kept as a version): what was confirmed and not yet replaced then, with
 * each record's title and stage as they were. Without it, the view is as it is now. `projectId` keeps the records
 * that quote a source filed in that project (an area of the picture); filing is as it is now.
 */
export const PictureQuery = z.object({ asOf: IsoTime.optional(), projectId: Id.optional() });
export type PictureQuery = z.infer<typeof PictureQuery>;

// ----- reading view (ADR-0015 §3) ------------------------------------------------------------
// A revision laid out for reading, with every quoted passage marked where it sits. The text is never changed:
// every block names the [start, end) slices of the raw revision text (UTF-16 offsets, as in a locator) that a
// reader shows, one slice per displayed line or paragraph, joined by line breaks. A mark is highlighted wherever
// its [startChar, endChar) meets a slice. Nothing is rendered as HTML or Markdown.

export const ReadingRange = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);
export const ReadingBlock = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message'), index: z.number().int().positive(), role: z.enum(['user', 'assistant']),
    /** The speaker as the stored text names it, for example "ChatGPT (imported)" or "user prompt". Data, not instructions. */
    speaker: z.string(),
    at: IsoTime.nullable(), start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), ranges: z.array(ReadingRange),
  }),
  z.object({
    type: z.literal('heading'), level: z.number().int().min(1).max(6),
    start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), ranges: z.array(ReadingRange),
  }),
  z.object({ type: z.literal('paragraph'), start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), ranges: z.array(ReadingRange) }),
  /** Text the importer or hook wrote around a conversation (its title line, how it was captured). */
  z.object({ type: z.literal('note'), start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), ranges: z.array(ReadingRange) }),
]);
export type ReadingBlock = z.infer<typeof ReadingBlock>;
export const ReadingLayout = z.object({
  kind: z.enum(['conversation', 'document']),
  format: z.enum(['conversation_import', 'claude_code_hook', 'plain']),
  blocks: z.array(ReadingBlock),
});
export type ReadingLayout = z.infer<typeof ReadingLayout>;

/** A record's quoted passage in this revision. `anchorResult` moved = found again at a new place after a new revision. */
export const ReadingMark = z.object({
  evidenceId: Id,
  recordId: Id,
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  anchorResult: AnchorResult,
  role: EvidenceRole,
  record: RecordSummary,
});
export type ReadingMark = z.infer<typeof ReadingMark>;

/** A record quoting this source somewhere other than the revision being read: an older revision, or not found again. */
export const ReadingElsewhere = z.object({
  evidenceId: Id,
  recordId: Id,
  revisionId: Id.nullable(),
  revisionNo: z.number().int().nullable(),
  anchorResult: AnchorResult,
  excerpt: z.string(),
  record: RecordSummary,
});
export type ReadingElsewhere = z.infer<typeof ReadingElsewhere>;

/**
 * ADR-0025 §3 and §4: one part of a file's map, as the Reader shows it: a page, a sheet, a slide, a slide's notes or a
 * heading, where it sits in the text layer by [startChar, endChar) (UTF-16 offsets, as in a locator; empty for a part
 * with no text, at the place it would be), and whether it held text. Pages, sheets, slides and notes lie in order and do
 * not overlap; headings lie inside them or, in a Word file, on their own. A name (a sheet's, a heading's words) is text
 * from the file: data, never instructions, and never-send with its source.
 */
export const ReadingPart = z.object({
  kind: FilePartKind,
  /** From 1, as the file counts them: a page's or slide's number, a sheet's position; notes carry their slide's number. */
  number: z.number().int().positive(),
  /** A sheet's name or a heading's words; null for the other kinds. */
  name: z.string().nullable(),
  /** A heading's level, 1 to 9; null for the other kinds. */
  level: z.number().int().min(1).max(9).nullable(),
  /** A sheet the file hides: read like any other, and shown as a hidden sheet. */
  hidden: z.boolean(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  state: FilePartState,
  /**
   * A read sheet's text lines as runs `[row, column, lines]`: `lines` lines on the rows `row` to `row + lines - 1`, each
   * starting in column `column` (1 is A); a line's cells are separated by tabs. Null on every other part.
   */
  lineRuns: z.array(z.tuple([z.number().int().positive(), z.number().int().positive(), z.number().int().positive()])).nullable(),
});
export type ReadingPart = z.infer<typeof ReadingPart>;

export const ReadingQuery = z.object({ revisionId: Id.optional() });
export const ReadingView = z.object({
  source: SourceView,
  revision: RevisionView.extend({ isCurrent: z.boolean() }),
  layout: ReadingLayout,
  /** Ordered by startChar, then by endChar. Rejected records are included; a reader decides how to show them. */
  marks: z.array(ReadingMark),
  elsewhere: z.array(ReadingElsewhere),
  /**
   * ADR-0025 §4: the map of a file that is not text (its pages, sheets, slides, notes and headings, in order), so the
   * Reader shows the text layer part by part and says which parts held no text. Absent for a revision that is not a
   * file; an empty list for a file with no parts (one that was not read, or a Word file without headings).
   */
  parts: z.array(ReadingPart).optional(),
});
export type ReadingView = z.infer<typeof ReadingView>;

// One page of a revision, as the Reader shows it (ADR-0025 §9; owner's page budget, 21 Dec 2026). The API works out the
// pages (`@poii/contracts/reader`) and sends one, so a 300-page file costs the Reader what a short one does.

/** The marks a reader may keep in view: one kind, or those awaiting review (`waiting`). */
export const ReadingShow = z.enum(['decision', 'requirement', 'fact', 'question', 'waiting']);
export type ReadingShow = z.infer<typeof ReadingShow>;
/** How many of a list a page of the reading lists: other versions' passages, records marked here, pages with marks. */
export const READING_LISTED_MAX = 50;

/**
 * `GET /v1/sources/:id/reading/page` query. The page is the one the open mark (`mark`, its evidence id) starts on, else
 * the one the picked passage (`select`, "start-end", at most 4,000 characters) starts on, else the one the passage a link
 * points to (`start` and `end`) starts on, or `page` when part of that passage is on it, else `page`; the nearest page
 * there is. `show` narrows what the lists and the neighbours of the open mark count. `size=small`: pages about half as
 * long (the text beside its raw export). `records=1`: also the records marked in this source.
 */
export const ReadingPageQuery = z.strictObject({
  revisionId: Id.optional(),
  page: z.coerce.number().int().min(1).max(10_000_000).optional(),
  mark: Id.optional(),
  select: z.string().regex(/^\d{1,9}-\d{1,9}$/).optional(),
  start: z.string().max(40).optional(),
  end: z.string().max(40).optional(),
  show: ReadingShow.optional(),
  size: z.enum(['full', 'small']).default('full'),
  records: z.enum(['0', '1']).default('0'),
});
export type ReadingPageQuery = z.infer<typeof ReadingPageQuery>;

const Offset = z.number().int().nonnegative();
/** A block on a page: all of it, or, when it is longer than a page, only the slices shown (`at`: its place in the layout). */
export const ReadingPagePart = z.object({ at: Offset, block: ReadingBlock, continued: z.boolean(), continues: z.boolean() });
/** One part of a file on a page, under its heading ("Page 4 of 20"), or a run of parts with no text; a sheet's rows as cells. */
export const ReadingFileSection = z.object({
  first: Offset, last: Offset, number: z.number().int().positive(), heading: z.string(), kind: FilePartKind,
  noText: z.boolean(), continued: z.boolean(), continues: z.boolean(),
  parts: z.array(ReadingPagePart),
  rows: z.array(z.object({
    row: z.number().int().positive(), at: Offset, cells: z.array(z.object({ column: z.number().int().positive(), start: Offset, end: Offset })),
  })).nullable(),
});
export type ReadingFileSection = z.infer<typeof ReadingFileSection>;
/** The message a passage starts in; `whole`: the passage ends in it too. */
export const ReadingPageMessage = z.object({
  index: z.number().int().positive(), role: z.enum(['user', 'assistant']), speaker: z.string(), at: IsoTime.nullable(), whole: z.boolean(),
});

export const ReadingPageView = z.object({
  source: SourceView,
  /** Without its text: `text` is this page's. */
  revision: RevisionMeta.extend({ isCurrent: z.boolean() }),
  kind: ReadingLayout.shape.kind,
  format: ReadingLayout.shape.format,
  /** How many messages the whole conversation has; 0 for a document. */
  messages: Offset,
  /** Characters in the whole text (UTF-16 code units, as every offset). */
  length: Offset,
  page: z.number().int().positive(),
  pages: z.number().int().positive(),
  /** What the page answers for: a mark that starts in [start, end) is listed with this page. */
  bounds: z.object({ start: Offset, end: Offset }),
  /** The raw text from the first character shown to the last: `start` its offset in the whole text, `line` its line, from 1. */
  text: z.object({ start: Offset, line: z.number().int().positive(), text: z.string() }),
  /** The blocks shown, in order. Empty for a file shown by sections, whose blocks are in them. */
  shown: z.array(ReadingPagePart),
  /** Where Markdown is styled on this page (`@poii/contracts/reader` markdownSpans). Always empty for a file. */
  styled: z.array(z.object({ start: Offset, end: Offset, kind: z.enum(['strong', 'em', 'code', 'syntax']) })),
  /** For a file that is not text (ADR-0025 §4); null for text. */
  file: z.object({
    /** This page by the file's own pages, sheets or slides, and the page in words ("Pages 1 to 9 of 20"); null for a Word file. */
    sections: z.array(ReadingFileSection).nullable(),
    words: z.string().nullable(),
    main: z.enum(['page', 'sheet', 'slide']).nullable(),
    /** The parts of the whole file with no text, named ("Pages 3 and 7 to 9"). */
    noText: z.object({ count: Offset, words: z.array(z.string()) }),
  }).nullable(),
  /** The marks that start or are drawn on this page, and those on the open mark's or picked passage; ordered as in `ReadingView`. */
  marks: z.array(ReadingMark),
  /** The marks of the whole revision, counted, and the way through those `show` keeps. */
  marked: z.object({
    total: Offset,
    waiting: Offset,
    kinds: z.partialRecord(RecordKind, Offset),
    /** How many `show` keeps. */
    listed: Offset,
    first: Id.nullable(),
    last: Id.nullable(),
    /** Around the open mark: among those `show` keeps, or among all when it leaves the open mark out. */
    previous: Id.nullable(),
    next: Id.nullable(),
    /** The other pages on which marks that `show` keeps start: the nearest READING_LISTED_MAX, in order, and how many more. */
    pages: z.array(z.object({ page: z.number().int().positive(), marks: z.number().int().positive() })),
    morePages: Offset,
    /** Records a copy kept on a device would show: allowed to leave the server, and not rejected. */
    copyRecords: Offset,
  }),
  /** With `records=1`: the records marked here that take more evidence (not rejected), in text order, at most READING_LISTED_MAX. */
  records: z.array(z.object({ id: Id, title: z.string(), kind: RecordKind, reviewState: ReviewState })).nullable(),
  /** The open mark's passage or the picked one: its words, its place in a file (ADR-0025 §3), the message it starts in. */
  opened: z.object({
    by: z.enum(['mark', 'select']), start: Offset, end: Offset, text: z.string(), place: Place.nullable(), message: ReadingPageMessage.nullable(),
  }).nullable(),
  /**
   * The passage a link points to, placed on the pages (`@poii/contracts/reader` placePassage): what is highlighted here,
   * the first and last message it runs over, and the pages holding the rest. `placed` null: it is not in this version.
   */
  passage: z.object({
    cut: z.boolean(),
    placed: z.object({
      span: z.object({ start: Offset, end: Offset }),
      here: z.array(z.object({ start: Offset, end: Offset, at: Offset })),
      anchor: Offset.nullable(),
      near: z.boolean(),
      speakerLine: z.boolean(),
      messages: z.array(z.number().int().positive()).max(2),
      earlierPage: z.number().int().positive().nullable(),
      laterPage: z.number().int().positive().nullable(),
      place: Place.nullable(),
    }).nullable(),
  }).nullable(),
  /** "In this document": a document's headings (at most 60), each with its page and the marks in its part. */
  outline: z.array(z.object({ at: Offset, level: z.number().int(), depth: Offset, title: z.string(), page: z.number().int().positive(), marks: Offset })),
  /** Passages quoted from another version: how many, and the first READING_LISTED_MAX. */
  elsewhere: z.object({ total: Offset, shown: z.array(ReadingElsewhere) }),
});
export type ReadingPageView = z.infer<typeof ReadingPageView>;

// ----- recognition (ADR-0015 §6, levels 1, 2, 4, 5 and 7) -------------------------------------
// Recognition only links: it never merges, deletes or changes anything, and it stays inside one workspace.

export const RecognitionQuery = z.object({ revisionId: Id.optional() });

/** Another source with a revision holding the same content (its newest such revision). */
export const RecognitionMatch = z.object({
  sourceId: Id,
  title: z.string(),
  revisionId: Id,
  revisionNo: z.number().int().positive(),
  isCurrentRevision: z.boolean(),
});
export type RecognitionMatch = z.infer<typeof RecognitionMatch>;

/** Another source that holds some of this revision's passages (after normalisation), in any of its revisions. */
export const RecognitionOverlapSource = z.object({
  sourceId: Id,
  title: z.string(),
  /** How many of this revision's compared passages it holds. */
  sharedPassageCount: z.number().int().positive(),
});
export type RecognitionOverlapSource = z.infer<typeof RecognitionOverlapSource>;

export const IdentifierKind = z.enum(['url', 'doi', 'isbn', 'title_author']);
export type IdentifierKind = z.infer<typeof IdentifierKind>;
export const SourceIdentifier = z.object({ kind: IdentifierKind, value: z.string() });
/** Another source identified the same way (level 5): the same cleaned link, DOI, ISBN, or title and author. */
export const RecognitionSameSource = z.object({
  sourceId: Id,
  title: z.string(),
  /** What they share. */
  identifiers: z.array(SourceIdentifier),
});
export type RecognitionSameSource = z.infer<typeof RecognitionSameSource>;

export const RecognitionView = z.object({
  sourceId: Id,
  revisionId: Id,
  revisionNo: z.number().int().positive(),
  isCurrentRevision: z.boolean(),
  contentSha256: z.string(),
  /** SHA-256 of the normalised text (level 2). Null while the revision is not indexed yet (`indexed: false`). */
  normalisedSha256: z.string().nullable(),
  /** False until the background indexer reaches a revision stored before passages existed: levels 2 and 4 are then empty. */
  indexed: z.boolean(),
  /** Level 1: other sources with a revision of exactly these bytes. */
  sameBytes: z.array(RecognitionMatch),
  /** Level 2: other sources with a revision of the same text after normalisation, not already listed in sameBytes. */
  sameText: z.array(RecognitionMatch),
  /** Level 4: how much of this revision other sources already hold, passage by passage ("82% already in POII"). */
  overlap: z.object({
    /** Every passage of this revision. */
    passageCount: z.number().int().nonnegative(),
    /**
     * Messages and paragraphs of at least minPassageChars characters: a short "Yes, go ahead." says nothing about where
     * a text came from, headings are labels, and notes are an importer's or hook's own lines.
     */
    comparedPassageCount: z.number().int().nonnegative(),
    /** Compared passages that at least one other source holds. */
    sharedPassageCount: z.number().int().nonnegative(),
    /** sharedPassageCount / comparedPassageCount, 0 when nothing was compared. */
    share: z.number().min(0).max(1),
    minPassageChars: z.number().int().positive(),
    /** How many other sources share at least one passage. */
    sourceCount: z.number().int().nonnegative(),
    /** Those sources, most shared passages first, at most RECOGNITION_MAX_SOURCES. */
    sources: z.array(RecognitionOverlapSource),
  }),
  /** Level 5: what identifies this revision (from its origin, and for a document from the start of its text). */
  identifiers: z.array(SourceIdentifier),
  /** Level 5: other sources identified the same way, at most RECOGNITION_MAX_SOURCES. */
  sameSource: z.array(RecognitionSameSource),
});
export type RecognitionView = z.infer<typeof RecognitionView>;
export const RECOGNITION_MAX_SOURCES = 100;

// ----- what changed (ADR-0015 §3, "the current picture") -------------------------------------

export const ChangesQuery = z.object({
  since: IsoTime,
  limit: z.coerce.number().int().min(1).max(200).default(100),
  /**
   * `1`: only the changes the caller made (`record_version.changed_by_actor_id` is the caller's actor: for a person,
   * the person; for a token or a connected assistant, its own actor, never the person behind it), each with `filedIn`.
   * For Home's "Where you stopped" (ADR-0023 §9 item 2). `0`, the default: everyone's changes, answered as before.
   */
  mine: z.enum(['0', '1']).default('0'),
});
/** One change to a record since a moment, newest first. `record` is the record as it is now. */
export const ChangeView = z.object({
  changeKind: z.enum(['create', 'edit', 'confirm', 'reject', 'supersede', 'status', 'evidence']),
  versionNo: z.number().int().positive(),
  changedAt: IsoTime,
  changedByDisplayName: z.string(),
  note: z.string().nullable(),
  record: RecordSummary,
  /**
   * Only with `mine=1`: where the sources the record quotes are filed, worked out as `CurrentDecision.filedIn` (home
   * projects first; archived projects left out); empty when they are filed nowhere. Absent without `mine=1`.
   */
  filedIn: z.array(RecordPlace).optional(),
});
export type ChangeView = z.infer<typeof ChangeView>;

export const SearchQuery = z.object({
  q: z.string().min(1).max(500),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** ADR-0028: `1` also asks for what is close in meaning (`byMeaning`), where search by meaning is switched on. */
  meaning: z.enum(['0', '1']).optional(),
});

/** ADR-0015 §8: one passage of a revision, [startChar, endChar) in UTF-16 code units like every locator. */
export const SearchPassage = z.object({
  revisionId: Id,
  /** 0, 1, 2 … in text order within the revision. */
  ordinal: z.number().int().nonnegative(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  /** 1-based line of startChar. */
  startLine: z.number().int().positive(),
  /**
   * ADR-0025 §3 and §9: in a file that is not text (a PDF, an office file), the page, sheet and cells, slide (or its
   * notes) or paragraph the passage lies in, worked out from the revision's map as a locator's `place` is. Absent for
   * a text source, so its hits are unchanged.
   */
  place: Place.optional(),
});
export type SearchPassage = z.infer<typeof SearchPassage>;

export const SearchHit = z.object({
  type: z.enum(['source', 'record']),
  id: Id,
  title: z.string(),
  headline: z.string(),
  rank: z.number(),
  /**
   * For sources: the first word of the query inside the best-matching passage (offsets into the whole revision text),
   * so the UI can open the original there. Null when that word is not found literally (the match was a stem).
   */
  span: z.object({
    revisionId: Id, startChar: z.number().int(), endChar: z.number().int(), startLine: z.number().int(),
    /** ADR-0025 §3: in a file that is not text, the place of the word (a sheet's single cell, say); absent for a text source. */
    place: Place.optional(),
  }).nullable(),
  reviewState: ReviewState.nullable(),
  kind: z.string().nullable(),
  /**
   * ADR-0015 §8. For sources: the passage (a message or paragraph of the current revision, at most 2,000 characters)
   * that matched best, whose text the headline is taken from; the reading view can open at [startChar, endChar).
   * Null for records. Absent from APIs older than passage search.
   */
  passage: SearchPassage.nullable().optional(),
  /**
   * For sources: how many passages of the current revision match the query; when the answer is `truncated`, how many
   * of the passages looked at. Null for records.
   */
  matchingPassages: z.number().int().nonnegative().nullable().optional(),
});
/**
 * ADR-0028 search by meaning: what is close in meaning to the query and was not found by its words, best first, at most
 * ten. `rank` is then the similarity (0 to 1), not comparable with the rank of a hit by words; `span` is null and nothing
 * is marked in the `headline`. Never-send material is never here, for anyone: it is found by its words only. `state`:
 * `ready`; `reading`: something is still to be read, so more may be found later; `unavailable`: the model on POII's
 * server did not answer in time.
 */
export const SearchMeaning = z.object({ state: z.enum(['ready', 'reading', 'unavailable']), hits: z.array(SearchHit).max(10) });
export type SearchMeaning = z.infer<typeof SearchMeaning>;
export const SearchResponse = z.object({
  query: z.string(),
  hits: z.array(SearchHit),
  /**
   * ADR-0015 §8, search at size: true when more passages (or more records) hold all the words of the query than one
   * search looks at. The hits are then the best matches among the first `rankLimit` of them in the order they are
   * stored (mostly the order they were added), not among all. For a phrase, the passages holding its words count, side
   * by side or not, so a phrase can find nothing among them while this is true. More words narrow the search. In AI
   * context never-send material is left out before the limit, so it never makes this true. Absent from older APIs.
   */
  truncated: z.boolean().optional(),
  /** The most passages, and separately records, one search looks at (`POII_SEARCH_RANK_LIMIT`). Absent from older APIs. */
  rankLimit: z.number().int().positive().optional(),
  /**
   * ADR-0028: only with `meaning=1`, while search by meaning is on (`POII_MEANING_SEARCH_ENABLED`), and for a query that does not
   * ask for exact words (a phrase in quotation marks, a minus sign, `or`). `hits` is the same with and without it.
   */
  byMeaning: SearchMeaning.optional(),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// ----- exports --------------------------------------------------------------------------------

export const CONTEXT_PACK_FORMAT = 'poii.context-pack';
export const CONTEXT_PACK_VERSION = 1;
export const BACKUP_FORMAT = 'poii.backup';
export const BACKUP_VERSION = 1;

export const ContextPackRequest = z.object({
  /** 'ai' excludes never-send-to-AI sources and the records derived from them. */
  destination: z.enum(['person', 'ai']).default('person'),
  kinds: z.array(RecordKind).optional(),
  reviewStates: z.array(ReviewState).default(['confirmed']),
  lifecycleStatuses: z.array(LifecycleStatus).optional(),
  recordIds: z.array(Id).optional(),
  sourceIds: z.array(Id).optional(),
  includeExcerpts: z.boolean().default(true),
  title: z.string().max(200).optional(),
});
export type ContextPackRequest = z.infer<typeof ContextPackRequest>;

export const ManifestSource = z.object({
  sourceId: Id,
  title: z.string().nullable(),
  revisionId: Id.nullable(),
  contentSha256: z.string().nullable(),
  reason: z.string(),
});

export const ContextPackManifest = z.object({
  format: z.literal(CONTEXT_PACK_FORMAT),
  formatVersion: z.literal(CONTEXT_PACK_VERSION),
  exportRunId: Id,
  generatedAt: IsoTime,
  destination: z.enum(['person', 'ai']),
  selection: z.record(z.string(), z.unknown()),
  included: z.array(ManifestSource),
  excluded: z.array(ManifestSource),
  unavailable: z.array(ManifestSource),
  recordCount: z.number().int().nonnegative(),
});
export type ContextPackManifest = z.infer<typeof ContextPackManifest>;

export const ContextPackResponse = z.object({
  exportRunId: Id,
  manifest: ContextPackManifest,
  markdown: z.string(),
  json: z.record(z.string(), z.unknown()),
});
export type ContextPackResponse = z.infer<typeof ContextPackResponse>;

export const ExportRunView = z.object({
  id: Id,
  kind: z.enum(['context_pack', 'backup']),
  formatVersion: z.number().int(),
  createdAt: IsoTime,
  contentSha256: z.string(),
  manifest: z.record(z.string(), z.unknown()),
});

/**
 * `POST /v1/restore`: either a v1 document in the body (200, `RestoreResponse`; bodies up to 100 MB), or a completed
 * resumable upload of a backup file of any size, v2 or v1 (202, the `backup.restore` job, whose result is a
 * `RestoreJobResult`).
 */
export const RestoreRequest = z.union([
  z.object({ backup: z.record(z.string(), z.unknown()) }),
  z.object({ uploadId: Id }),
]);
export type RestoreRequest = z.infer<typeof RestoreRequest>;
export const RestoreResponse = z.object({
  restored: z.object({
    sources: z.number().int(), revisions: z.number().int(), records: z.number().int(), approvals: z.number().int(),
    evidence: z.number().int(), versions: z.number().int(), actors: z.number().int(), tombstones: z.number().int(),
    auditEvents: z.number().int(),
    /** ADR-0015 §6: arrivals restored; absent when the backup predates arrivals. */
    sourceArrivals: z.number().int().optional(),
  }),
  workspaceId: Id,
  /** True when this exact backup had already been restored into this workspace; nothing was written. */
  alreadyRestored: z.boolean().optional(),
});
export type RestoreResponse = z.infer<typeof RestoreResponse>;

/** One row of a backed-up table: column names in camelCase, times as ISO strings. */
export const BackupRow = z.record(z.string(), z.unknown());

/** The poii.backup v1 document (ADR-0008): the complete workspace with identical ids and original bytes. */
export const BackupDocument = z.object({
  format: z.literal(BACKUP_FORMAT),
  formatVersion: z.literal(BACKUP_VERSION),
  generatedAt: IsoTime,
  exportRunId: Id.optional(),
  workspace: z.object({ id: Id, name: z.string(), createdAt: IsoTime }),
  actors: z.array(BackupRow),
  sources: z.array(BackupRow),
  /** Each revision carries contentText and originalBase64 (the bytes from the storage port). */
  revisions: z.array(BackupRow),
  tombstones: z.array(BackupRow),
  records: z.array(BackupRow),
  versions: z.array(BackupRow),
  evidence: z.array(BackupRow),
  approvals: z.array(BackupRow),
  auditEvents: z.array(BackupRow),
  exportRuns: z.array(BackupRow),
  /**
   * ADR-0015 §6: every arrival of content. Optional so that backups made before arrivals existed still restore
   * (they restore with no arrivals). An install older than this field ignores it, so it restores without arrivals.
   */
  sourceArrivals: z.array(BackupRow).optional(),
});
export type BackupDocument = z.infer<typeof BackupDocument>;

/**
 * poii.backup v2 (docs/backup-format.md): one gzip-compressed stream of newline-delimited JSON (a header, one line per
 * row, originals once per SHA-256 in parts, a trailer with counts and a SHA-256), made and restored by jobs.
 */
export const BACKUP_STREAM_VERSION = 2;

/** `GET /v1/backups`: one backup of the workspace (v1 or v2), newest first. */
export const BackupView = z.object({
  id: Id,
  formatVersion: z.number().int(),
  createdAt: IsoTime,
  createdByActorId: Id,
  /** What the download is called: `poii-backup-<workspace>-<time>.ndjson.gz` (v2) or `.json` (v1). */
  fileName: z.string(),
  /** Size and SHA-256 of the file (v2); null for v1. */
  byteLength: z.number().int().nonnegative().nullable(),
  sha256: z.string().nullable(),
  /** v2: the trailer's SHA-256 of the uncompressed lines; v1: of the canonical JSON. */
  contentSha256: z.string(),
  /** Rows per kind (the keys of RestoreResponse.restored). */
  counts: z.record(z.string(), z.number()),
  /** True when the file is kept in this install's storage and can be downloaded. */
  available: z.boolean(),
  /** When a person removed the file from this install's storage (`DELETE /v1/backups/:id/file`); the record stays. */
  fileRemovedAt: IsoTime.nullable(),
  /** `job`, `http`, `backup-cli` …; null for older backups. */
  via: z.string().nullable(),
  /** Where the backup runner wrote it (target and object key), when it did. */
  destination: z.object({ target: z.string(), objectKey: z.string().nullable() }).nullable(),
});
export type BackupView = z.infer<typeof BackupView>;

/** The result of a `backup.create` job. */
export const BackupJobResult = z.object({
  backupId: Id,
  fileName: z.string(),
  byteLength: z.number().int().nonnegative(),
  sha256: z.string(),
  contentSha256: z.string(),
  counts: z.record(z.string(), z.number()),
});
export type BackupJobResult = z.infer<typeof BackupJobResult>;

/** The result of a `backup.restore` job. */
export const RestoreJobResult = RestoreResponse.extend({
  formatVersion: z.number().int(),
  /** What identifies this backup: restoring the same one again changes nothing. */
  backupSha256: z.string(),
  /** v2: rows per table. */
  tables: z.record(z.string(), z.number()).optional(),
});
export type RestoreJobResult = z.infer<typeof RestoreJobResult>;

export type SearchHit = z.infer<typeof SearchHit>;
export type ExportRunView = z.infer<typeof ExportRunView>;

/**
 * `GET /v1/exports`: newest first, `limit` at a time (owner's page budget: 50 by default, at most 100) from `offset`.
 * `view=summary`: each list in the manifest (and in its `selection`) is given as how many it holds, a number, so a page
 * that lists the exports carries no source lists; `GET /v1/exports/:id` has them in full.
 */
export const ListExportsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  view: z.enum(['full', 'summary']).default('full'),
});
export type ListExportsQuery = z.infer<typeof ListExportsQuery>;
export type ManifestSource = z.infer<typeof ManifestSource>;

// #13 AI ----------------------------------------------------------------------------------------------
// AI-assisted candidate extraction (ADR-0007). Two steps: preview shows exactly the text that would be sent;
// execute sends only that text. Sources and records that are never-send-to-AI are refused (409 ai_not_allowed).

export const aiProviders = ['anthropic', 'openai'] as const;
export const AiProvider = z.enum(aiProviders);
export type AiProvider = z.infer<typeof AiProvider>;

/**
 * ADR-0018 §1: three tiers of model per provider; the task decides the tier, the settings each tier's model. `top` is
 * used only when a person chooses it, never as a fallback and never picked by POII.
 */
export const AiTier = z.enum(['small', 'mid', 'top']);
export type AiTier = z.infer<typeof AiTier>;
/**
 * The AI tasks. `find_decisions`: candidate records in a span of one source; its own tier is `mid`. `ask` (ADR-0020):
 * one turn of an Ask POII chat; its own tier is `mid`. `organise` (ADR-0021): suggestions of labels, projects and folders
 * for the passages of one source; its own tier is `small`. `work` (ADR-0024 §1): one turn of an Ask POII chat in
 * "Work with a model", in which the model asks POII to read inside the scope the person allowed; its own tier is `mid`.
 * A consent given before `work` existed does not cover it.
 */
export const AiTask = z.enum(['find_decisions', 'ask', 'organise', 'work']);
export type AiTask = z.infer<typeof AiTask>;
/**
 * The tasks a preview (`POST /v1/ai/preview`) and a run may name: finding decisions in a span, and organising one
 * source's passages (a run refuses `organise` until organising runs exist, ADR-0021 §9). `ask` is not one of them: a chat
 * turn is previewed and sent through `/v1/chats` (ADR-0020 §6), and so is `work` (ADR-0024). A consent may name any task
 * but `work` (AiConsentGrantRequest): `ask` only for a chat or the workspace, never for a source.
 */
export const AiSpanTask = AiTask.exclude(['ask', 'work']);
export type AiSpanTask = z.infer<typeof AiSpanTask>;
/** ADR-0021 §3: `new`, only passages no earlier organising request of the source covered; `all`, every passage again. */
export const AiOrganiseScope = z.enum(['new', 'all']);
export type AiOrganiseScope = z.infer<typeof AiOrganiseScope>;

export const AiPreviewRequest = z.object({
  sourceId: Id,
  /** Defaults to the source's current revision. */
  revisionId: Id.optional(),
  /** Defaults to the whole revision. */
  startChar: z.number().int().nonnegative().optional(),
  endChar: z.number().int().positive().optional(),
  /** Existing records sent as "already recorded" context. */
  recordIds: z.array(Id).max(20).default([]),
  provider: AiProvider.optional(),
  /** ADR-0018: the task: `find_decisions` (the default) for a span, or `organise` (ADR-0021) for one source's passages. */
  task: AiSpanTask.default('find_decisions'),
  /** A tier a person chose; defaults to the task's own tier. `top` needs the capability `ai_execute`. */
  tier: AiTier.optional(),
  /**
   * `organise` only (ADR-0021 §3, §4): which passages of the current revision (`new`, the default, or `all`) and which part
   * of several (from 1, the default). `organise` takes no span, revision or context records (`400 not_for_task`).
   */
  scope: AiOrganiseScope.optional(),
  part: z.number().int().min(1).max(10_000).optional(),
});
export type AiPreviewRequest = z.infer<typeof AiPreviewRequest>;

/** ADR-0021: how many labels, projects and folders of the vocabulary. */
const AiOrganiseNames = z.object({ labels: z.number().int().nonnegative(), projects: z.number().int().nonnegative(), folders: z.number().int().nonnegative() });
/**
 * ADR-0021 §4, §5: what an `organise` preview holds. `passages`: those of the current revision (`total`), those an earlier
 * request covered (left out under `new`), those longer than one request may hold (left out, never cut), those still to
 * send in every part, and those in this part. `vocabulary`: the names sent, those left out by the limits (the most used
 * are kept), and those withheld because they are attached to material that is never sent to AI.
 */
export const AiOrganisePreview = z.object({
  scope: AiOrganiseScope,
  part: z.number().int().positive(),
  parts: z.number().int().positive(),
  passages: z.object({
    total: z.number().int().nonnegative(),
    covered: z.number().int().nonnegative(),
    tooLong: z.number().int().nonnegative(),
    toSend: z.number().int().nonnegative(),
    inThisPart: z.number().int().positive(),
  }),
  vocabulary: z.object({ sent: AiOrganiseNames, leftOut: AiOrganiseNames, withheld: AiOrganiseNames }),
});
export type AiOrganisePreview = z.infer<typeof AiOrganisePreview>;

/**
 * ADR-0018 §6, reused results: a stored answer for exactly the same text sent, provider, model, output limit and
 * instructions, in this workspace, made within the last 90 days (default, owner to confirm). Shared among everyone in the
 * workspace who may use AI there; never in a backup. Using it sends nothing and spends nothing (`reuseCostUsd` 0): no
 * reservation, no ledger row, no cap or consent ceiling used. Its candidates are anchored again against the current text.
 */
export const AiReuseOffer = z.object({
  resultId: Id,
  task: AiTask,
  provider: AiProvider,
  model: z.string(),
  tier: AiTier,
  /** When the provider answered ("Already done on …"); the stored result is removed at `expiresAt`, 90 days later. */
  madeAt: IsoTime,
  expiresAt: IsoTime,
  /** When it was last used instead of a call; null when never. */
  lastUsedAt: IsoTime.nullable(),
  /** What the call that made it cost then, at the prices of `priceVersion` (`reported` usage, or the upper `estimate`). */
  costThenUsd: z.number().nonnegative(),
  costBasis: z.enum(['reported', 'estimate']),
  priceVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Using it costs nothing. */
  reuseCostUsd: z.literal(0),
  /** The candidates in the stored answer, before they are anchored again and rejected ones are left out. */
  candidateCount: z.number().int().nonnegative(),
  /** The preview of the call that made it: `GET /v1/ai/sent/:madeWithPreviewId` shows what was sent then. */
  madeWithPreviewId: Id,
});
export type AiReuseOffer = z.infer<typeof AiReuseOffer>;

/** ADR-0018 §6: the stored result a reply used, and how many of its candidates were left out as rejected before. */
export const AiReuseUsed = AiReuseOffer.extend({
  /** Candidates not made again: a person rejected the same model's suggestion of the same kind on the same span (ADR-0015 §6). */
  leftOutRejected: z.number().int().nonnegative(),
});
export type AiReuseUsed = z.infer<typeof AiReuseUsed>;

export const AiPreviewResponse = z.object({
  previewId: Id,
  provider: AiProvider,
  model: z.string(),
  task: AiTask,
  /** The tier whose model this preview uses, and the task's own tier (they differ only when a person chose another). */
  tier: AiTier,
  defaultTier: AiTier,
  /** ADR-0018 §4: the price table the estimate used, as the date its prices were read (YYYY-MM-DD). Execute refuses another. */
  priceVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The same request at the task's own tier, when this preview uses another and that tier is available. */
  comparedToDefault: z.object({ tier: AiTier, model: z.string(), estimatedCostUsd: z.number().nonnegative() }).nullable(),
  /** Exactly what will be sent as the single user message, byte for byte. */
  promptText: z.string(),
  promptSha256: z.string(),
  sourceId: Id,
  revisionId: Id,
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().positive(),
  recordIds: z.array(Id),
  inputTokensEstimate: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().positive(),
  /** Upper estimate (estimated input plus the maximum output); this amount is reserved against the cap on execute. */
  estimatedCostUsd: z.number().nonnegative(),
  /** What is left of the monthly cap in force now. */
  remainingCapUsd: z.number().nonnegative(),
  monthlyCapUsd: z.number().nonnegative(),
  /** ADR-0015 §11: the daily cap in force and what is left of it today (UTC). Execute must fit both. */
  dailyCapUsd: z.number().nonnegative(),
  remainingDailyCapUsd: z.number().nonnegative(),
  expiresAt: IsoTime,
  /**
   * ADR-0018 §6: the stored result for exactly this request, when there is one and the caller may use AI (`ai_execute`);
   * otherwise null. Execute with `reuse: true` to use it, or without (`reuse: false`, "Run again") to call the provider at
   * the estimate above; that answer then replaces it.
   */
  reuse: AiReuseOffer.nullable(),
  /** ADR-0021: the part, the passages and the vocabulary of an `organise` preview; null for other tasks. */
  organise: AiOrganisePreview.nullable(),
});
export type AiPreviewResponse = z.infer<typeof AiPreviewResponse>;

/**
 * `reuse` (ADR-0018 §6): true uses the stored result the preview named instead of calling the provider (409
 * reuse_unavailable when it is no longer held: nothing is sent and the preview stays usable); left out or false sends the
 * previewed text ("Run again"), and a complete answer replaces the stored result.
 */
export const AiExecuteRequest = z.object({ previewId: Id, reuse: z.boolean().optional() });
export type AiExecuteRequest = z.infer<typeof AiExecuteRequest>;

/** `out_of_credit`: the provider refused because the account has no API credit or quota left (nothing billed). */
export const AiOutcome = z.enum(['ok', 'malformed', 'refused', 'truncated', 'provider_error', 'out_of_credit', 'network_error']);
export type AiOutcome = z.infer<typeof AiOutcome>;

/** One period's ledger against its cap in force: spent (settled), reserved (calls in flight), remaining, calls. */
export const AiUsagePeriod = z.object({
  capUsd: z.number().nonnegative(),
  spentUsd: z.number().nonnegative(),
  reservedUsd: z.number().nonnegative(),
  remainingUsd: z.number().nonnegative(),
  calls: z.number().int().nonnegative(),
});
export type AiUsagePeriod = z.infer<typeof AiUsagePeriod>;

/** ADR-0015 §11: what is left of one cap for the provider that answered, right after the call, and when it starts again. */
export const AiCapLeft = AiUsagePeriod.extend({ resetsAt: IsoTime });
export type AiCapLeft = z.infer<typeof AiCapLeft>;

/**
 * ADR-0019 §1: how POII asks before it sends. `every_request` ("Ask every time"): a preview the person sees, then
 * execute. `once` ("Ask once") and `standing` ("Standing approval"): a consent the person gave, within a stated scope;
 * `POST /v1/ai/run` sends under it and every reply shows what was sent. A consent is to send and to spend, never to
 * confirm a record.
 */
export const AiConsentMode = z.enum(['every_request', 'once', 'standing']);
export type AiConsentMode = z.infer<typeof AiConsentMode>;

/**
 * ADR-0019 §7: what one consent has counted against its ceiling so far, the call just made included: settled costs plus
 * calls in progress at their reserved upper estimate (`spentUsd`), the part of it that is an estimate (calls in progress
 * and calls whose provider reported no usage), and what is left of its ceiling (null when it has none).
 */
export const AiConsentCost = z.object({
  ceilingUsd: z.number().positive().nullable(),
  spentUsd: z.number().nonnegative(),
  estimatedUsd: z.number().nonnegative(),
  remainingUsd: z.number().nonnegative().nullable(),
});
export type AiConsentCost = z.infer<typeof AiConsentCost>;

/**
 * ADR-0015 §11, cost on every reply. Amounts follow the cap ledger: `callUsd` is the provider's reported usage at the
 * list price (`basis` `reported`); without reported usage the preview's upper estimate stays counted (`estimate`); a
 * refusal with the provider's error envelope counts nothing (`not_billed`).
 */
export const AiReplyCost = z.object({
  /** This call's cost in USD, as counted against the caps (the same as `usage.costUsd`). */
  callUsd: z.number().nonnegative(),
  basis: z.enum(['reported', 'estimate', 'not_billed']),
  /** ADR-0018 §4: the price table the call was settled at (YYYY-MM-DD). */
  priceVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Input tokens read from the provider's cache (part of the input); null when the provider reported no usage. */
  cacheReadTokens: z.number().int().nonnegative().nullable(),
  /**
   * The running total of what the reply belongs to: an extraction from one source (`kind` `source`, `id` the source), or
   * an Ask POII chat (`chat`, `id` the chat, every `ask` call of its turns; ADR-0020 §7).
   */
  total: z.object({
    kind: z.enum(['source', 'chat']),
    id: Id,
    /** Every AI call for it so far, this one included, across providers and months: settled costs plus calls in progress at their reserved estimate. */
    totalUsd: z.number().nonnegative(),
    /** The part of `totalUsd` that is an estimate: calls in progress, and calls whose provider reported no usage. */
    estimatedUsd: z.number().nonnegative(),
    calls: z.number().int().nonnegative(),
  }),
  /** Today (UTC) and this month for the provider that answered, against the caps in force. */
  daily: AiCapLeft,
  monthly: AiCapLeft,
  /** ADR-0019 §7: in `once` and `standing`, what the consent has spent and what is left of its ceiling; null in `every_request`. */
  consent: AiConsentCost.nullable(),
});
export type AiReplyCost = z.infer<typeof AiReplyCost>;

export const AiExecuteResponse = z.object({
  previewId: Id,
  provider: AiProvider,
  model: z.string(),
  task: AiTask,
  tier: AiTier,
  outcome: AiOutcome,
  /** Readable problems (malformed output, dropped candidates, provider errors). Never contains prompt text. */
  errors: z.array(z.string()),
  /** The candidate records created (reviewState candidate, statementMode ai_extracted). Never confirmed. */
  records: z.array(RecordSummary),
  usage: z.object({
    /** The whole input, cached parts included. */
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    /** ADR-0018 §4: the parts of the input settled at the cache-read and the cache-write price; null without reported usage. */
    cacheReadTokens: z.number().int().nonnegative().nullable(),
    cacheWriteTokens: z.number().int().nonnegative().nullable(),
    reservedUsd: z.number().nonnegative(),
    costUsd: z.number().nonnegative(),
    /** True when the cost comes from the provider's reported usage. */
    reconciled: z.boolean(),
  }),
  /** ADR-0015 §11. Null only when the ledger could not be read after the call (the cost is settled and the candidates stored either way). */
  cost: AiReplyCost.nullable(),
  /**
   * ADR-0019 §5: how the person asked, and the consent the call was sent under (null in `every_request`). The text sent
   * is never in the reply: `GET /v1/ai/sent/:previewId` rebuilds it and shows it only when its sha256 equals `promptSha256`.
   */
  consentMode: AiConsentMode,
  consentId: Id.nullable(),
  promptSha256: z.string(),
  /** The length of the text sent, in UTF-16 code units. */
  promptChars: z.number().int().nonnegative(),
  /**
   * ADR-0018 §6: the stored result this reply used instead of calling the provider, or null when the provider was called.
   * With a reuse nothing was sent or counted: `outcome` is `ok`, `usage` is zero with null tokens, `cost` is null, and
   * `GET /v1/ai/sent/:previewId` is 404; what was sent when the result was made is at `reuse.madeWithPreviewId`.
   */
  reuse: AiReuseUsed.nullable(),
  /** The stored result this reply's answer is: the one used, or the one a complete answer was kept as; null otherwise. */
  storedResultId: Id.nullable(),
  /** ADR-0021: what an `organise` answer stored (`records` is empty then); null for other tasks. */
  organise: z.lazy(() => AiOrganiseReply).nullable(),
});
export type AiExecuteResponse = z.infer<typeof AiExecuteResponse>;

/** The month at the top level (as before) and, since ADR-0015 §11, today (UTC) in `daily`. */
export const AiUsageProvider = AiUsagePeriod.extend({
  provider: AiProvider,
  daily: AiUsagePeriod,
});
export const AiUsageResponse = z.object({
  /** Calendar month in UTC, YYYY-MM. */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  /** When the monthly figures start again: the first instant of the next UTC month. */
  monthResetsAt: IsoTime,
  /** Calendar day in UTC, YYYY-MM-DD. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** When the daily figures start again: the next UTC midnight. */
  dayResetsAt: IsoTime,
  providers: z.array(AiUsageProvider),
});
export type AiUsageResponse = z.infer<typeof AiUsageResponse>;

/** ADR-0018 §4: a model's prices, USD per million tokens; `longContext` the rates for the whole request above its threshold. */
const AiRates = {
  inputUsdPerMTok: z.number().nonnegative(),
  outputUsdPerMTok: z.number().nonnegative(),
  cacheWriteUsdPerMTok: z.number().nonnegative(),
  cacheReadUsdPerMTok: z.number().nonnegative(),
};
export const AiModelPricing = z.object({
  ...AiRates,
  longContext: z.object({ overInputTokens: z.number().int().positive(), ...AiRates }).nullable(),
});
export type AiModelPricing = z.infer<typeof AiModelPricing>;

export const AiStatusResponse = z.object({
  enabled: z.boolean(),
  defaultProvider: AiProvider.nullable(),
  /** ADR-0018 §4: the price table's version, the date its prices were read (YYYY-MM-DD): "prices as of". */
  priceVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Each task and its own tier. */
  tasks: z.array(z.object({ task: AiTask, tier: AiTier })),
  providers: z.array(z.object({
    provider: AiProvider,
    /** At least one tier can be used. */
    configured: z.boolean(),
    /** The model of finding decisions' own tier (`mid`); `tiers` lists all three. */
    model: z.string(),
    reason: z.string().nullable(),
    /** The caps in force (stored by the owner, or the setting); `GET /v1/ai/caps` says which. */
    monthlyCapUsd: z.number().nonnegative(),
    dailyCapUsd: z.number().nonnegative(),
    /** The list price of `model`. */
    pricing: z.object({ inputUsdPerMTok: z.number(), outputUsdPerMTok: z.number() }).nullable(),
    /** ADR-0018 §2: each tier's model, whether it can be used (or why not) and its prices. */
    tiers: z.array(z.object({
      tier: AiTier,
      model: z.string(),
      available: z.boolean(),
      reason: z.string().nullable(),
      pricing: AiModelPricing.nullable(),
      /**
       * ADR-0019 §5: the most one request can cost at this model within POII's limits on input and output (the largest
       * upper estimate it can reserve), in USD; null when the model has no price.
       */
      perRequestMaxUsd: z.number().nonnegative().nullable(),
      /**
       * The same for each task at this model (ADR-0021: an organising request carries a vocabulary as well as its passages,
       * and its parts stay under the model's long-prompt threshold); `perRequestMaxUsd` is finding decisions', as before.
       */
      perRequestMaxUsdByTask: z.record(AiTask, z.number().nonnegative().nullable()),
    })),
  })),
  previewTtlSeconds: z.number().int().positive(),
  maxInputChars: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  logRequestText: z.boolean(),
});
export type AiStatusResponse = z.infer<typeof AiStatusResponse>;

// ADR-0015 §11 (release one, step 6): the caps in force, and changing one (the owner, with the password entered again).
export const AiCapPeriod = z.enum(['daily', 'monthly']);
export type AiCapPeriod = z.infer<typeof AiCapPeriod>;
/** The highest cap `PUT /v1/ai/caps` accepts, per period, in USD (a guard against a slip of the keyboard; owner to confirm). */
export const AI_CAP_MAX_USD: Readonly<Record<AiCapPeriod, number>> = { daily: 100, monthly: 1000 };
/** True for a whole number of cents. */
const wholeCents = (usd: number) => Math.abs(usd * 100 - Math.round(usd * 100)) < 1e-6;

export const AiCapView = z.object({
  provider: AiProvider,
  period: AiCapPeriod,
  /** The cap in force, in USD; 0 means AI with this provider is stopped for the period. */
  capUsd: z.number().nonnegative(),
  /** `stored`: the owner set it (it wins over the setting); `setting`: POII_AI_DAILY_CAP_USD_* or POII_AI_MONTHLY_CAP_USD_*. */
  source: z.enum(['stored', 'setting']),
  /** The setting, which applies again only if the stored value is gone (a restore starts from the settings). */
  settingCapUsd: z.number().nonnegative(),
  /** When the stored value was last changed, and by whom; null for a setting. */
  changedAt: IsoTime.nullable(),
  changedByActorId: Id.nullable(),
});
export type AiCapView = z.infer<typeof AiCapView>;

/** `GET /v1/ai/caps` (capability `read`) and the reply of `PUT /v1/ai/caps`. */
export const AiCapsResponse = z.object({
  /** Every provider, daily then monthly. */
  caps: z.array(AiCapView),
  maxCapUsd: z.object({ daily: z.number().positive(), monthly: z.number().positive() }),
  /** Whether this actor may change caps here: the `manage_caps` capability, and a sign-in with a password (local-signin). */
  canChange: z.boolean(),
});
export type AiCapsResponse = z.infer<typeof AiCapsResponse>;

/**
 * `PUT /v1/ai/caps` (capability `manage_caps`): one cap, in USD with at most two decimals, from 0 (stopped) to
 * AI_CAP_MAX_USD for the period. `currentPassword` is the signed-in person's password, entered again; it is checked and
 * never stored, logged or audited.
 */
export const AiCapChangeRequest = z.object({
  provider: AiProvider,
  period: AiCapPeriod,
  capUsd: z.number().nonnegative().refine(wholeCents, 'capUsd has at most two decimals (whole cents)'),
  currentPassword: z.string().min(1).max(128),
}).superRefine((value, ctx) => {
  if (value.capUsd > AI_CAP_MAX_USD[value.period]) {
    ctx.addIssue({ code: 'custom', path: ['capUsd'], message: `A ${value.period} cap is at most USD ${AI_CAP_MAX_USD[value.period]}` });
  }
});
export type AiCapChangeRequest = z.infer<typeof AiCapChangeRequest>;

// ADR-0019 (release one, step 6): AI consent modes. A consent ("an approval" on screen) is a person's own permission to
// send and to spend within a stated scope; it never confirms a record. Only `ai_execute` gives or uses one; a standing
// one also needs `manage_caps` and the password entered again.

/**
 * What a consent covers: one source (`once`), one chat (`once`, from step 7), the whole workspace (`standing`), or one
 * organising run (`once`, ADR-0021 §8: its `id` is the run's job, and it covers only the requests that job makes for the
 * sources on its list, fixed when it was approved; given by `POST /v1/ai/organise/runs`, never by `POST /v1/ai/consents`).
 */
export const AiConsentSubjectKind = z.enum(['source', 'chat', 'workspace', 'run']);
export type AiConsentSubjectKind = z.infer<typeof AiConsentSubjectKind>;
/** `in_force` until it reaches `expiresAt` (`expired`) or is ended (`ended`, with `endReason`). */
export const AiConsentState = z.enum(['in_force', 'expired', 'ended']);
export type AiConsentState = z.infer<typeof AiConsentState>;
/**
 * Why a consent ended: its person (or the owner) withdrew it (cancelling an organising run withdraws the run's own
 * approval too); a new consent for the same provider and subject replaced it; POII ended it because its source was
 * marked never send to AI or deleted; or (ADR-0021 §8) the organising run it was given for finished. Allowing the source
 * again does not bring it back.
 */
export const AiConsentEndReason = z.enum(['withdrawn', 'replaced', 'never_send', 'subject_deleted', 'run_finished']);
export type AiConsentEndReason = z.infer<typeof AiConsentEndReason>;
/** `409 consent_required`, `details.reason`: no consent in force (another person's id is `unknown` too). */
export const AiConsentRequiredReason = z.enum(['unknown', 'ended', 'expired']);
export type AiConsentRequiredReason = z.infer<typeof AiConsentRequiredReason>;
/**
 * `409 consent_out_of_scope`, `details.reason`: the part of the request the consent does not cover (ADR-0019 §2).
 * `scope` (ADR-0024 §3): the chat's scope was widened since the consent was given (a file, folder or chat added,
 * `named` to `folder`, `none` to `named`), or its turn limit raised.
 */
export const AiConsentScopeReason = z.enum(['task', 'provider', 'tier', 'model', 'price_version', 'subject', 'ceiling', 'scope']);
export type AiConsentScopeReason = z.infer<typeof AiConsentScopeReason>;
/** A consent still in force that a request would find out of scope: a tier's model or the price table changed since. */
export const AiConsentRenewal = z.enum(['model', 'price_version']);
export type AiConsentRenewal = z.infer<typeof AiConsentRenewal>;
/** ADR-0019 §6: why "What was sent" shows no text. */
export const AiSentUnavailableReason = z.enum(['never_send', 'not_held', 'changed']);
export type AiSentUnavailableReason = z.infer<typeof AiSentUnavailableReason>;

/**
 * ADR-0019 §2: how long a consent lasts when the grant names no end (`default`), and the longest it may last (`max`), in
 * hours from when it is given (default, owner to confirm).
 */
export const AI_CONSENT_EXPIRY_HOURS: Readonly<Record<'once' | 'standing', { default: number; max: number }>> = {
  once: { default: 24, max: 30 * 24 },
  standing: { default: 90 * 24, max: 365 * 24 },
};
/** ADR-0019 §2: the ceiling a grant gets when it names none, in USD; `standing` has none (default, owner to confirm). */
export const AI_CONSENT_DEFAULT_CEILING_USD: Readonly<Record<'once' | 'standing', number | null>> = { once: 1, standing: null };
/** ADR-0019 §9: the largest ceiling, in USD, as for a monthly cap; the smallest is one cent. */
export const AI_CONSENT_MAX_CEILING_USD = 1000;

/**
 * One task a consent covers, at one tier, with the model that tier had when it was given. ADR-0024 §3: a `once` consent
 * for a chat that works with a model (task `work`) also names the chat's turn limit when it was given (`turnLimitUsd`);
 * a turn with a higher limit is outside it (`consent_out_of_scope`, `scope`).
 */
export const AiConsentTask = z.object({ task: AiTask, tier: AiTier, model: z.string(), turnLimitUsd: z.number().positive().optional() });
export type AiConsentTask = z.infer<typeof AiConsentTask>;

/**
 * `GET /v1/ai/consents` (one per consent) and the reply of `POST /v1/ai/consents`. Amounts count the ledger rows sent
 * under the consent: `spentUsd` is settled costs plus calls in progress at their reserved upper estimate, of which
 * `reservedUsd` is in progress and `estimatedUsd` is an estimate; `remainingUsd` is what is left of the ceiling (null
 * without one). `needsRenewal` names why a request would be out of scope although the consent is in force.
 */
export const AiConsentView = z.object({
  id: Id,
  mode: z.enum(['once', 'standing']),
  state: AiConsentState,
  grantedByActorId: Id,
  grantedByDisplayName: z.string().nullable(),
  /** `title` is the source's title while it exists; null for the workspace and for a deleted source. */
  subject: z.object({ kind: AiConsentSubjectKind, id: Id.nullable(), title: z.string().nullable() }),
  provider: AiProvider,
  tasks: z.array(AiConsentTask).min(1),
  /** The price table in force when it was given (YYYY-MM-DD). */
  priceVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ceilingUsd: z.number().positive().nullable(),
  spentUsd: z.number().nonnegative(),
  reservedUsd: z.number().nonnegative(),
  estimatedUsd: z.number().nonnegative(),
  remainingUsd: z.number().nonnegative().nullable(),
  calls: z.number().int().nonnegative(),
  /** The most one request under it can cost, at the dearest of its models now (`perRequestMaxUsd` of the status); null without a price. */
  perRequestMaxUsd: z.number().nonnegative().nullable(),
  needsRenewal: AiConsentRenewal.nullable(),
  createdAt: IsoTime,
  expiresAt: IsoTime,
  endedAt: IsoTime.nullable(),
  /** Null when POII ended it (never send, deleted) or it has not ended. */
  endedByActorId: Id.nullable(),
  endReason: AiConsentEndReason.nullable(),
  replacesConsentId: Id.nullable(),
});
export type AiConsentView = z.infer<typeof AiConsentView>;

/** `GET /v1/ai/consents`: in force first, then the rest, newest first. */
export const AiConsentsResponse = z.object({
  consents: z.array(AiConsentView),
  /** This actor may give a `once` consent (`ai_execute`). */
  canGrant: z.boolean(),
  /** This actor may give a `standing` consent: `ai_execute` and `manage_caps`, and a sign-in with a password (local-signin). */
  canGrantStanding: z.boolean(),
});
export type AiConsentsResponse = z.infer<typeof AiConsentsResponse>;

/** One call sent under a consent; `source`, `revision` and span are null once its preview went with its source. */
export const AiConsentUse = z.object({
  previewId: Id,
  at: IsoTime,
  task: AiTask.nullable(),
  tier: AiTier.nullable(),
  model: z.string(),
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
  costUsd: z.number().nonnegative(),
  /** As in `AiReplyCost`; a call in progress counts its reserved upper estimate (`estimate`). */
  basis: z.enum(['reported', 'estimate', 'not_billed']),
  outcome: AiOutcome.nullable(),
});
export type AiConsentUse = z.infer<typeof AiConsentUse>;

/** `GET /v1/ai/consents/:id`: one consent and its uses, newest first, at most 100. */
export const AiConsentDetail = AiConsentView.extend({ uses: z.array(AiConsentUse).max(100) });
export type AiConsentDetail = z.infer<typeof AiConsentDetail>;

/**
 * The tasks a consent may name. ADR-0024 §3: `work` names a chat that works with a model (a `once` consent then names
 * the chat's newest scope version and its turn limit, which the server fills in) or, in a `standing` one, every such chat.
 */
export const AiConsentGrantTask = AiTask;
export type AiConsentGrantTask = z.infer<typeof AiConsentGrantTask>;

/**
 * `POST /v1/ai/consents` (`ai_execute`; `standing` also `manage_caps` and `currentPassword`). `once` names one source or
 * one of the caller's Ask POII chats (ADR-0020 §7), `standing` the workspace. A chat's consent names the task of its mode
 * (`ask` for "From my records", `work` for "Work with a model", ADR-0024 §3; `400 not_for_task` otherwise); a source's
 * names neither. Each task once per tier; the server fills in each tier's model and the price version, and for `work`
 * the chat's scope version and turn limit. A missing `ceilingUsd` gets the mode's default (USD 1.00 for `once`, USD 2.00
 * for `once` on a chat that works with a model, CHAT_WORK_CONSENT_CEILING_USD; none for `standing`); `null` asks for
 * none. A missing `expiresAt` gets the mode's default. `currentPassword` is checked and never stored, logged or audited.
 */
export const AiConsentGrantRequest = z.object({
  mode: z.enum(['once', 'standing']),
  subject: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('source'), id: Id }), z.object({ kind: z.literal('chat'), id: Id }), z.object({ kind: z.literal('workspace') }),
  ]),
  provider: AiProvider,
  tasks: z.array(z.object({ task: AiConsentGrantTask, tier: AiTier })).min(1).max(AiConsentGrantTask.options.length * AiTier.options.length),
  ceilingUsd: z.number().min(0.01).max(AI_CONSENT_MAX_CEILING_USD).refine(wholeCents, 'ceilingUsd has at most two decimals (whole cents)')
    .nullable().optional(),
  expiresAt: IsoTime.optional(),
  replacesConsentId: Id.optional(),
  currentPassword: z.string().min(1).max(128).optional(),
}).superRefine((value, ctx) => {
  const allowed = value.mode === 'once' ? ['source', 'chat'] : ['workspace'];
  if (!allowed.includes(value.subject.kind)) {
    ctx.addIssue({ code: 'custom', path: ['subject', 'kind'], message: `A ${value.mode} consent covers ${value.mode === 'once' ? 'one source or one chat' : 'the whole workspace'}` });
  }
  const seen = new Set<string>();
  for (const [index, t] of value.tasks.entries()) {
    const key = `${t.task}:${t.tier}`;
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['tasks', index], message: `${t.task} at ${t.tier} is named twice` });
    seen.add(key);
    // ADR-0020 §7 and ADR-0024 §3: a chat is sent only with the task `ask` or `work`; a source's span with neither.
    if (value.subject.kind === 'chat' && t.task !== 'ask' && t.task !== 'work') {
      ctx.addIssue({ code: 'custom', path: ['tasks', index, 'task'], message: 'An approval for a chat names the task ask or work only' });
    }
    if (value.subject.kind === 'source' && (t.task === 'ask' || t.task === 'work')) {
      ctx.addIssue({ code: 'custom', path: ['tasks', index, 'task'], message: `An approval for a source cannot name the task ${t.task}; approve the chat instead` });
    }
  }
  if (value.mode === 'standing' && !value.currentPassword) {
    ctx.addIssue({ code: 'custom', path: ['currentPassword'], message: 'A standing approval needs the password entered again' });
  }
});
export type AiConsentGrantRequest = z.infer<typeof AiConsentGrantRequest>;

/**
 * `POST /v1/ai/run` (`ai_execute`): the preview request plus the consent to send under; answers `AiExecuteResponse`.
 * `reuse` (ADR-0018 §6): left out or true uses the stored result for exactly this request when there is one (nothing sent,
 * nothing spent, the consent's ceiling untouched); false calls the provider again ("Run again") and replaces it.
 */
export const AiRunRequest = AiPreviewRequest.extend({ consentId: Id, reuse: z.boolean().optional() });
export type AiRunRequest = z.infer<typeof AiRunRequest>;

/** ADR-0020 §3: one message of a multi-turn request (an Ask POII chat), as sent: its role and its words. */
export const AiMessage = z.object({ role: z.enum(['user', 'assistant']), text: z.string() });
export type AiMessage = z.infer<typeof AiMessage>;

/**
 * `GET /v1/ai/sent/:previewId` (capability `read`; answers with AI off): what was sent, rebuilt from the stored preview
 * and shown only when its sha256 equals the one stored, all or nothing. Without text (`unavailableReason`), only what
 * the ledger holds is given: when, to which provider and model, under which mode and consent, the cost and the sha256.
 * The request also carried the fixed answer format, the model id and `maxOutputTokens`, and no other text.
 */
export const AiSentView = z.object({
  previewId: Id,
  /** When it was sent: the moment its cost was reserved. */
  sentAt: IsoTime,
  provider: AiProvider,
  model: z.string(),
  task: AiTask.nullable(),
  tier: AiTier.nullable(),
  consentMode: AiConsentMode,
  consentId: Id.nullable(),
  promptSha256: z.string(),
  promptChars: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  basis: z.enum(['reported', 'estimate', 'not_billed']).nullable(),
  outcome: AiOutcome.nullable(),
  /** The exact single user message; null with `unavailableReason`. */
  promptText: z.string().nullable(),
  /**
   * ADR-0020 §3, for an Ask POII turn (task `ask`) only: the system part and every message of the request, history
   * included, all or nothing (null with `unavailableReason`). Absent for every other task.
   */
  system: z.string().nullable().optional(),
  messages: z.array(AiMessage).nullable().optional(),
  unavailableReason: AiSentUnavailableReason.nullable(),
  /** The material, while the text is shown; null (and empty) otherwise. */
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
  recordIds: z.array(Id),
  instructionsVersion: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  /**
   * ADR-0024 §11 (§15 PR 6), for a turn of "Work with a model" (task `work`) only: every round of the turn, the list of
   * its reads, and the full text of every request, all or nothing. Absent for every other task.
   */
  work: z.lazy(() => AiSentWork).nullable().optional(),
});
export type AiSentView = z.infer<typeof AiSentView>;
// end #13 AI ------------------------------------------------------------------------------------------
// #16 ops
/** GET /health/version: what is running. Informational; readiness never depends on it. */
export const HealthVersion = z.object({
  version: z.string(),
  builtAt: z.string().nullable(),
  node: z.string(),
  /** Newest applied and newest shipped migration names (without `.sql`); null when unknown. */
  migrations: z.object({ applied: z.string().nullable(), latest: z.string().nullable() }),
  /** The most recent backup run, or null when none was recorded (or the record is unreadable). */
  backup: z.object({
    lastRunAt: IsoTime,
    lastTarget: z.enum(['local', 's3']),
    lastStatus: z.enum(['running', 'succeeded', 'failed']),
  }).nullable(),
});
export type HealthVersion = z.infer<typeof HealthVersion>;
// #14 auth and tokens (ADR-0009) ----------------------------------------------------------------------

/**
 * Better Auth's session cookie on the API (local-signin; cookie prefix `poii`). With Secure cookies (a
 * non-loopback WEB_BASE_URL) the name carries the `__Secure-` prefix. The web app keeps the value in its own
 * cookie and forwards it under this name.
 */
export const AUTH_SESSION_COOKIE = 'poii.session_token';
export const AUTH_SESSION_COOKIE_SECURE = '__Secure-poii.session_token';
/** Header every cookie-authenticated mutation of a POII endpoint (outside /v1/auth) must carry: `x-poii-csrf: 1`. */
export const CSRF_HEADER = 'x-poii-csrf';

/** `POST /v1/auth/sign-in/username` (Better Auth username plugin). */
export const SignInRequest = z.object({
  username: z.string().trim().min(3).max(30),
  password: z.string().min(1).max(128),
});
export type SignInRequest = z.infer<typeof SignInRequest>;

/** Better Auth's sign-in reply; the session itself travels in the Set-Cookie header. */
export const SignInResponse = z.object({
  redirect: z.boolean(),
  token: z.string(),
  user: z.object({ id: z.string(), username: z.string().nullish(), actorId: Id.nullish() }).passthrough(),
});
export type SignInResponse = z.infer<typeof SignInResponse>;

/** `POST /v1/auth/change-password`; POII always revokes the other sessions. */
export const ChangePasswordRequest = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
  revokeOtherSessions: z.literal(true),
});
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

/** Better Auth's error body on /v1/auth/* (POII endpoints use `{ error, message, requestId }`). */
export const AuthErrorBody = z.object({ code: z.string().optional(), message: z.string() });
export type AuthErrorBody = z.infer<typeof AuthErrorBody>;

export const tokenScopes = ['read', 'propose'] as const;
export const TokenScope = z.enum(tokenScopes);
export type TokenScope = z.infer<typeof TokenScope>;

export const CreateTokenRequest = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(TokenScope).min(1).max(2),
  expiresAt: IsoTime,
});
export type CreateTokenRequest = z.infer<typeof CreateTokenRequest>;

export const TokenView = z.object({
  id: Id,
  name: z.string(),
  scopes: z.array(TokenScope),
  /** First characters of the secret, for recognising a token; never enough to use it. */
  secretPrefix: z.string(),
  /** The agent_token actor everything this token proposes is attributed to. */
  actorId: Id,
  ownerActorId: Id,
  createdAt: IsoTime,
  expiresAt: IsoTime,
  lastUsedAt: IsoTime.nullable(),
  revokedAt: IsoTime.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});
export type TokenView = z.infer<typeof TokenView>;

/** The only response that ever contains the secret. */
export const CreatedTokenResponse = z.object({ token: TokenView, secret: z.string() });
export type CreatedTokenResponse = z.infer<typeof CreatedTokenResponse>;
// #19 agent instructions export ----------------------------------------------------------------------
// A rebuildable projection of the current-decisions view into AGENTS.md and CLAUDE.md (docs/agent-instructions-export.md).
// Stored as an export_run whose manifest carries `format: "poii.agent-instructions"`.

export const AGENT_INSTRUCTIONS_FORMAT = 'poii.agent-instructions';
export const AGENT_INSTRUCTIONS_VERSION = 1;
export const agentInstructionFileNames = ['AGENTS.md', 'CLAUDE.md'] as const;
export const AgentInstructionFileName = z.enum(agentInstructionFileNames);
export type AgentInstructionFileName = z.infer<typeof AgentInstructionFileName>;

/** `POST /v1/exports/agent-instructions` takes no options: the selection is always the current-decisions view. */
export const AgentInstructionsRequest = z.object({}).strict();
export type AgentInstructionsRequest = z.infer<typeof AgentInstructionsRequest>;

export const AgentInstructionsFile = z.object({
  name: AgentInstructionFileName,
  /** UTF-8 byte length of the whole file (header and body). */
  bytes: z.number().int().positive(),
  /** SHA-256 of the whole file; differs per run because the header carries the run id and time. */
  sha256: z.string(),
});
export type AgentInstructionsFile = z.infer<typeof AgentInstructionsFile>;

export const AgentInstructionsIncluded = z.object({
  recordId: Id,
  kind: RecordKind,
  title: z.string(),
  /** Number of evidence spans cited for this record. */
  citations: z.number().int().nonnegative(),
});
export const AgentInstructionsWithheld = z.object({
  recordId: Id,
  kind: RecordKind,
  title: z.string(),
  reason: z.literal('never_send_to_ai'),
});

export const AgentInstructionsResponse = z.object({
  format: z.literal(AGENT_INSTRUCTIONS_FORMAT),
  formatVersion: z.literal(AGENT_INSTRUCTIONS_VERSION),
  exportRunId: Id,
  generatedAt: IsoTime,
  workspace: z.object({ id: Id, name: z.string() }),
  /** SHA-256 of the canonical body (everything after the `<!-- poii:body -->` line); equal for equal decisions. */
  contentSha256: z.string(),
  files: z.array(AgentInstructionsFile),
  included: z.array(AgentInstructionsIncluded),
  withheld: z.array(AgentInstructionsWithheld),
});
export type AgentInstructionsResponse = z.infer<typeof AgentInstructionsResponse>;
// end #19 agent instructions export ------------------------------------------------------------------

// "Do your AI tools know?" (ADR-0015 §3, the decision page) ---------------------------------------------
// What AI tools were last given about one record: the newest files for coding agents (AGENTS.md, CLAUDE.md), the
// newest context packs made for AI, and the tokens through which tools read POII live. Read-only: it compares
// stored export runs with the record's history and changes nothing.

/**
 * - `up_to_date`: what was given matches the record as it is now (included after its last change, or left out
 *   because it no longer counts).
 * - `out_of_date`: made before the record's last change, or still presenting a record that no longer counts.
 * - `withheld`: left out because the record is never sent to AI.
 * - `not_included`: this pack's selection did not take the record.
 */
export const KnownByState = z.enum(['up_to_date', 'out_of_date', 'withheld', 'not_included']);
export type KnownByState = z.infer<typeof KnownByState>;
/** How many of the newest packs for AI `GET /v1/records/:id/known-by` compares. */
export const KNOWN_BY_PACKS = 3;
export const RecordKnownBy = z.object({
  recordId: Id,
  /** The record's last change, or the confirmation of what replaced it: what a tool must have seen to be up to date. */
  lastChangedAt: IsoTime,
  /** Confirmed and not replaced: a record AI tools should be given. */
  counts: z.boolean(),
  /** False when the record quotes a never-send source: tools reading POII see its title only. */
  aiAllowed: z.boolean(),
  /** The newest files for coding agents; null when none was ever made. */
  agentFiles: z.object({ exportRunId: Id, generatedAt: IsoTime, state: KnownByState }).nullable(),
  /** The newest packs made for AI, newest first. */
  packs: z.array(z.object({ exportRunId: Id, title: z.string().nullable(), generatedAt: IsoTime, state: KnownByState })),
  /**
   * Tokens that can read POII live (not revoked or expired), so tools using them always see the record as it is now.
   * Names are listed only to someone who may manage tokens; anyone else gets just the count.
   */
  liveReaders: z.array(z.object({ name: z.string(), lastUsedAt: IsoTime.nullable() })),
  liveReaderCount: z.number().int().nonnegative(),
});
export type RecordKnownBy = z.infer<typeof RecordKnownBy>;

// #18 read-only API and MCP ----------------------------------------------------------------------------
// External read clients (docs/api.md, "Read-only API for external clients"). A client that is itself an AI
// (an MCP server, Claude, ChatGPT, Cursor) sends `X-POII-AI-Context: 1`; the read endpoints then apply the
// never-send-to-AI rule of ADR-0007: never-send sources answer 409 ai_not_allowed or are left out of lists,
// and records derived from them carry their title and ids only.

/** Request header. `1` marks the caller as an AI context; absent or `0` means it is not. Anything else is 400. */
export const AI_CONTEXT_HEADER = 'x-poii-ai-context';
/** Response header on an AI-context list: how many items were left out as never-send-to-AI material. */
export const WITHHELD_HEADER = 'x-poii-withheld';
export const WITHHELD_REASON = 'never_send_to_ai';

/** What an AI-context read shows of a record derived from a never-send source: its title and ids, nothing else. */
export const WithheldRecord = z.object({
  id: Id,
  kind: RecordKind,
  title: z.string(),
  supersedesRecordId: Id.nullable(),
  supersededByRecordId: Id.nullable(),
  contentWithheld: z.literal(true),
  reason: z.literal(WITHHELD_REASON),
});
export type WithheldRecord = z.infer<typeof WithheldRecord>;

/** `GET /v1/records`, `GET /v1/sources/:id/records` in AI context. */
export const AiRecordSummary = z.union([WithheldRecord, RecordSummary]);
export type AiRecordSummary = z.infer<typeof AiRecordSummary>;
/** `GET /v1/records?current=true` in AI context: a withheld record never carries `current`. */
export const AiRecordListItem = z.union([WithheldRecord, RecordListItem]);
export type AiRecordListItem = z.infer<typeof AiRecordListItem>;
/** `GET /v1/records/:id` in AI context (version snapshots are empty objects there). */
export const AiRecordDetail = z.union([WithheldRecord, RecordDetail]);
export type AiRecordDetail = z.infer<typeof AiRecordDetail>;

export const WithheldCurrentDecision = z.object({ record: WithheldRecord, contentWithheld: z.literal(true) });
export type WithheldCurrentDecision = z.infer<typeof WithheldCurrentDecision>;
/** `GET /v1/decisions/current` in AI context. */
export const AiCurrentDecision = z.union([WithheldCurrentDecision, CurrentDecision]);
export type AiCurrentDecision = z.infer<typeof AiCurrentDecision>;

/** Largest span `GET /v1/sources/:id/revisions/:revisionId/span` returns. */
export const MAX_SPAN_CHARS = 200_000;
export const SourceSpanQuery = z.object({
  startChar: z.coerce.number().int().min(0),
  endChar: z.coerce.number().int().min(1),
});
export type SourceSpanQuery = z.infer<typeof SourceSpanQuery>;

/** One span of one revision, with the locator fields a citation needs. Offsets are UTF-16 code units. */
export const SourceSpanView = z.object({
  sourceId: Id,
  sourceTitle: z.string(),
  revisionId: Id,
  revisionNo: z.number().int().positive(),
  /** False when a newer revision of the source exists. */
  isCurrentRevision: z.boolean(),
  revisionContentSha256: z.string(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().positive(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  text: z.string(),
  /** sha256 of `text`; equals a locator's excerptSha256 for the same span. */
  textSha256: z.string(),
  /**
   * ADR-0025 §3: in a file that is not text, the page, sheet and cells, slide (or its notes) or paragraph of the span,
   * as a locator of the same span would name it. Absent for a text source.
   */
  place: Place.optional(),
});
export type SourceSpanView = z.infer<typeof SourceSpanView>;
// end #18 read-only API and MCP ------------------------------------------------------------------------

// #20 conversation import ----------------------------------------------------------------------
// Selected conversations from the official ChatGPT and Claude.ai exports (docs/conversation-import.md).
// Nothing here creates records or approvals: an import creates sources only.

export const conversationProviders = ['chatgpt', 'claude'] as const;
export const ConversationProvider = z.enum(conversationProviders);
export type ConversationProvider = z.infer<typeof ConversationProvider>;

/** At most this many conversations per import request: selected, never bulk. */
export const CONVERSATION_IMPORT_MAX_SELECTED = 50;

/** The most characters of `fileText`: the API's JSON body limit (100 MB) bounds the request anyway. */
export const CONVERSATION_FILE_TEXT_MAX_CHARS = 100_000_000;
const oneOfFileAndText = (v: { file?: unknown; fileText?: string }) => (v.file !== undefined) !== (v.fileText !== undefined);
const ONE_OF_FILE_AND_TEXT = 'Send the export either as file (parsed JSON) or as fileText (the exact text of the file), not both';

/**
 * One export's `conversations.json`, sent as JSON (the API's JSON body limit applies): either `file`, the parsed
 * array, or `fileText`, the exact text of the file (ADR-0023 §8). Only `fileText` lets an import keep each
 * conversation's raw export byte for byte; with `file` the bytes never reach the API.
 */
export const ConversationPreviewRequest = z.object({
  file: z.unknown().optional(),
  fileText: z.string().min(1).max(CONVERSATION_FILE_TEXT_MAX_CHARS).optional(),
  fileName: z.string().max(500).optional(),
}).refine(oneOfFileAndText, ONE_OF_FILE_AND_TEXT);
export type ConversationPreviewRequest = z.infer<typeof ConversationPreviewRequest>;

/** How a conversation in the file relates to what this workspace already holds (by origin key). */
export const ConversationImportState = z.enum(['new', 'unchanged', 'changed', 'older', 'deleted']);
export type ConversationImportState = z.infer<typeof ConversationImportState>;

export const ConversationSummary = z.object({
  provider: ConversationProvider,
  id: z.string(),
  originKey: z.string(),
  title: z.string(),
  messageCount: z.number().int().nonnegative(),
  firstMessageAt: IsoTime.nullable(),
  lastMessageAt: IsoTime.nullable(),
  /** Messages whose export carries no usable timestamp; they are rendered as "time unknown". */
  unknownTimeCount: z.number().int().nonnegative(),
  /** Messages on the imported path that are not rendered (system, tool, hidden or empty). */
  skippedMessageCount: z.number().int().nonnegative(),
  /** ChatGPT only: messages on branches other than the current one; never imported. */
  otherBranchMessageCount: z.number().int().nonnegative(),
  importState: ConversationImportState,
  sourceId: Id.nullable(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const ConversationPreviewResponse = z.object({
  provider: ConversationProvider,
  importedFrom: z.enum(['chatgpt-export', 'claude-export']),
  conversationCount: z.number().int().nonnegative(),
  conversations: z.array(ConversationSummary),
});
export type ConversationPreviewResponse = z.infer<typeof ConversationPreviewResponse>;

export const ConversationImportRequest = z.object({
  file: z.unknown().optional(),
  /** ADR-0023 §8: the exact text of the file. Each imported conversation's raw export is then kept as an original. */
  fileText: z.string().min(1).max(CONVERSATION_FILE_TEXT_MAX_CHARS).optional(),
  fileName: z.string().max(500).optional(),
  conversationIds: z.array(z.string().min(1).max(200)).min(1).max(CONVERSATION_IMPORT_MAX_SELECTED)
    .refine(ids => new Set(ids).size === ids.length, 'conversationIds must be unique'),
  /** When the export was produced, if the caller knows it. Recorded in origin; never inferred. */
  exportedAt: IsoTime.optional(),
  aiAllowed: z.boolean().default(true),
}).refine(oneOfFileAndText, ONE_OF_FILE_AND_TEXT);
export type ConversationImportRequest = z.infer<typeof ConversationImportRequest>;

/**
 * Who said one message, resolved for a response (stored in origin as `origin.messages` + `origin.attribution`, the
 * same shape as the #21 hook capture). Attribution, never approval.
 */
export const ImportedMessageAttribution = z.object({
  index: z.number().int().positive(),
  messageId: z.string().nullable(),
  exportRole: z.enum(['user', 'assistant']),
  /** assistant for assistant messages; unknown for the export's user until the owner says otherwise on a record. */
  statedRole: z.enum(['assistant', 'unknown']),
  /** The provider's ai_assistant actor for assistant messages; null for user messages. */
  statedByActorId: Id.nullable(),
  statementMode: z.literal('quoted'),
  createdAt: IsoTime.nullable(),
  timeStatus: z.enum(['known', 'unknown']),
  /** The message block (header and quoted text) in the revision the map was computed for. */
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
});
export type ImportedMessageAttribution = z.infer<typeof ImportedMessageAttribution>;

export const ConversationImportOutcome = z.enum(['created', 'revised', 'unchanged', 'older_revision', 'deleted_skipped', 'duplicate_content']);
export type ConversationImportOutcome = z.infer<typeof ConversationImportOutcome>;

export const ConversationImportResult = z.object({
  conversationId: z.string(),
  originKey: z.string(),
  title: z.string(),
  outcome: ConversationImportOutcome,
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  revisionNo: z.number().int().positive().nullable(),
  messageCount: z.number().int().nonnegative(),
  messages: z.array(ImportedMessageAttribution),
  /**
   * ADR-0023 §8, the raw export of the revision named here: `held` (kept by this import), `already_held` (kept by an
   * earlier one; nothing was written), `not_held` (the request carried parsed JSON, the text already exists as another
   * source, or the conversation was deleted and is not brought back).
   */
  rawExport: z.enum(['held', 'already_held', 'not_held']),
});
export type ConversationImportResult = z.infer<typeof ConversationImportResult>;

/**
 * ADR-0023 §8: `POST /v1/raw-exports/backfill` (202) starts the `raw_export.backfill` job, which reads the kept
 * uploads again and keeps the raw export of every conversation already imported from them. Its result, on the job:
 * `{ uploads, uploadsMissing, conversations, held, alreadyHeld, notImported, noMatchingRevision }`.
 */
export const RawExportBackfillResponse = z.object({ jobId: Id });
export type RawExportBackfillResponse = z.infer<typeof RawExportBackfillResponse>;

/**
 * ADR-0023 §8, "a new readable copy is made from it only when a person asks": `POST /v1/sources/:id/revisions/from-original`
 * (202) starts the `source.revision_from_original` job, which reads the current revision's held original again with
 * the importer this POII runs now. Follow it at `GET /v1/jobs/:id`; its `result` is a `RevisionFromOriginalResult`.
 */
export const RevisionFromOriginalResponse = z.object({ jobId: Id });
export type RevisionFromOriginalResponse = z.infer<typeof RevisionFromOriginalResponse>;
/**
 * The job's result. `revision_added`: the new readable copy is a new revision (`revisionId`, `revisionNo`), made from the
 * same held original as `fromRevisionId`, and every mark was re-anchored to it as for any new revision (`reanchored`).
 * `same_text`: the importer this POII runs now makes exactly the text the current revision holds, so no revision was
 * added; that revision now says it was made by this version (`textMadeBy`), and nothing else changed.
 */
export const RevisionFromOriginalResult = z.object({
  outcome: z.enum(['revision_added', 'same_text']),
  sourceId: Id,
  fromRevisionId: Id,
  revisionId: Id,
  revisionNo: z.number().int().positive(),
  /** The importer that made the readable copy before, and the one that made it now. */
  previousTextMadeBy: TextMadeBy,
  textMadeBy: TextMadeBy,
  reanchored: z.object({ exact: z.number().int().nonnegative(), moved: z.number().int().nonnegative(), lost: z.number().int().nonnegative() }),
});
export type RevisionFromOriginalResult = z.infer<typeof RevisionFromOriginalResult>;

export const ConversationImportResponse = z.object({
  provider: ConversationProvider,
  importedFrom: z.enum(['chatgpt-export', 'claude-export']),
  assistantActor: z.object({ id: Id, displayName: z.string() }),
  results: z.array(ConversationImportResult),
});
export type ConversationImportResponse = z.infer<typeof ConversationImportResponse>;

export const MessageAttributionQuery = z.object({
  sourceId: Id,
  /** Defaults to the source's current revision. */
  revisionId: Id.optional(),
  startChar: z.coerce.number().int().nonnegative(),
  endChar: z.coerce.number().int().positive(),
}).refine(q => q.endChar > q.startChar, { message: 'endChar must be greater than startChar', path: ['endChar'] });
export type MessageAttributionQuery = z.infer<typeof MessageAttributionQuery>;

export const MessageAttributionResponse = z.object({
  sourceId: Id,
  revisionId: Id,
  /** Every message block the span overlaps, read from the revision's own block headers. */
  messages: z.array(ImportedMessageAttribution),
  /** What a candidate citing this span should carry; null when the span crosses roles or touches no message. */
  suggestion: z.object({
    statedRole: z.enum(['assistant', 'unknown']),
    statedByActorId: Id.nullable(),
    statementMode: z.literal('quoted'),
  }).nullable(),
  reason: z.enum(['single_role', 'mixed_roles', 'outside_messages']),
});
export type MessageAttributionResponse = z.infer<typeof MessageAttributionResponse>;
// end #20 conversation import ----
// #17 AccessLobby OIDC (ADR-0012) -------------------------------------------------------------------
// Better Auth plugin endpoints under /v1/auth/accesslobby (present only when POII_ACCESSLOBBY_ISSUER is set).
// Errors use Better Auth's `{ code, message }` (AuthErrorBody), e.g. 403 NOT_LINKED, 503 ACCESSLOBBY_UNAVAILABLE.

/** `GET /v1/auth/accesslobby/status`; `link` and `sessionVia` only with a session. */
export const AccessLobbyStatus = z.object({
  enabled: z.literal(true),
  signedIn: z.boolean(),
  link: z.object({
    issuer: z.string(),
    /** AccessLobby's durable person ID (`person.id` from its `GET /v1/me`). */
    personId: z.string(),
    linkedAt: IsoTime,
    lastSignInAt: IsoTime.nullable(),
  }).nullable(),
  sessionVia: z.enum(['accesslobby', 'password']).nullable(),
  /**
   * ADR-0012 Amendment 1, item 4: AccessLobby's own page where a person verifies their email (`<AccessLobby web>/verify-email`,
   * no parameters), or null when POII_ACCESSLOBBY_WEB_URL is not set.
   */
  verifyEmailUrl: z.url().nullable(),
  /** ADR-0016 Amendment 1, part C: whether invited people join and sign in with AccessLobby too. Absent from an older API. */
  teamSignIn: z.boolean().optional(),
  /** With a session: whether this person may connect AccessLobby, and whether they have a POII password. */
  canConnect: z.boolean().optional(),
  hasPassword: z.boolean().optional(),
});
export type AccessLobbyStatus = z.infer<typeof AccessLobbyStatus>;

/**
 * `POST /v1/auth/accesslobby/sign-in`; `next` is a same-site path to return to. `fresh` asks AccessLobby for a new login
 * (`prompt=login`), after AccessLobby said the previous sign-in had ended (peer guide §9). `/link` takes `{}`.
 */
export const AccessLobbySignInRequest = z.object({ next: z.string().max(512).optional(), fresh: z.boolean().optional() });
export type AccessLobbySignInRequest = z.infer<typeof AccessLobbySignInRequest>;

/**
 * `POST /v1/auth/accesslobby/join` (ADR-0016 Amendment 1, part C): starts joining by an invitation with an AccessLobby
 * account in place of a login and password. Only while team sign-in is on.
 */
export const AccessLobbyJoinRequest = z.strictObject({ secret: z.string().min(1).max(128), displayName: z.string().trim().min(1).max(200) });
export type AccessLobbyJoinRequest = z.infer<typeof AccessLobbyJoinRequest>;

/** Reply of `/sign-in`, `/join` and `/link`: AccessLobby's authorization URL and the browser binding (keep it in an HttpOnly cookie). */
export const AccessLobbyFlowStarted = z.object({ url: z.url(), binding: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
export type AccessLobbyFlowStarted = z.infer<typeof AccessLobbyFlowStarted>;

/** `POST /v1/auth/accesslobby/callback`: the redirect's parameters plus the flow's binding. */
export const AccessLobbyCallbackRequest = z.object({
  state: z.string().min(1).max(512),
  binding: z.string().min(1).max(128),
  code: z.string().min(1).max(4096).optional(),
  iss: z.string().max(1024).optional(),
  error: z.string().max(200).optional(),
});
export type AccessLobbyCallbackRequest = z.infer<typeof AccessLobbyCallbackRequest>;

/** Sign-in replies with the session in `Set-Cookie` (like the password sign-in); a link keeps the current session. */
export const AccessLobbyCallbackResponse = z.discriminatedUnion('intent', [
  z.object({ intent: z.literal('signin'), next: z.string() }),
  z.object({ intent: z.literal('link') }),
  /** Joined and signed in, with the session in `Set-Cookie`. */
  z.object({ intent: z.literal('join') }),
]);
export type AccessLobbyCallbackResponse = z.infer<typeof AccessLobbyCallbackResponse>;

/** `POST /v1/auth/accesslobby/unlink`: the local password, so disconnecting can never lock the owner out. */
export const AccessLobbyUnlinkRequest = z.object({ password: z.string().min(1).max(128) });
export type AccessLobbyUnlinkRequest = z.infer<typeof AccessLobbyUnlinkRequest>;

/**
 * `POST /v1/auth/accesslobby/sign-out-all`: every POII session ended. `endSessionUrl` is null when AccessLobby could not be
 * reached. `accessLobbyEnded` says whether AccessLobby confirmed ending this browser's sign-in (`POST /v1/session/end` or
 * `/v1/peer-sessions/end`, ADR-0012 Amendment 1, item 6); false for a password session.
 */
export const AccessLobbySignOutAllResponse = z.object({ endSessionUrl: z.url().nullable(), accessLobbyEnded: z.boolean() });
export type AccessLobbySignOutAllResponse = z.infer<typeof AccessLobbySignOutAllResponse>;

/** `POST /v1/auth/accesslobby/backchannel-logout` (form or JSON): 200 `{}` or 400 INVALID_LOGOUT_TOKEN. */
export const AccessLobbyBackchannelLogoutRequest = z.object({ logout_token: z.string().min(1).max(16_384) });
export type AccessLobbyBackchannelLogoutRequest = z.infer<typeof AccessLobbyBackchannelLogoutRequest>;
// end #17 AccessLobby OIDC --------------------------------------------------------------------------

// ----- jobs and resumable uploads (ADR-0017) -----------------------------------------------------
// Long work runs in the background: the page starts it, then checks on it. No request waits longer than a few
// seconds, so a proxy that cuts long requests (Cloudflare: about 100 seconds) never cuts POII's work.

export const JobStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export type JobStatus = z.infer<typeof JobStatus>;
export const JobView = z.object({
  id: Id,
  kind: z.string(),
  status: JobStatus,
  /** `done` of `total` (null when not known yet), and a plain message. */
  progress: z.object({ done: z.number().nonnegative().optional(), total: z.number().nonnegative().nullable().optional(), message: z.string().optional() }),
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  cancelRequested: z.boolean(),
  createdByActorId: Id,
  createdAt: IsoTime,
  startedAt: IsoTime.nullable(),
  finishedAt: IsoTime.nullable(),
  updatedAt: IsoTime,
});
export type JobView = z.infer<typeof JobView>;
export const ListJobsQuery = z.object({
  kind: z.string().max(100).optional(),
  status: JobStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
export const CreateUploadRequest = z.object({
  fileName: z.string().min(1).max(500),
  mediaType: z.string().max(200).default('application/octet-stream'),
  byteLength: z.number().int().positive(),
  /** Optional: when given, the assembled file must have exactly this SHA-256. */
  sha256: Sha256Hex.optional(),
});
export type CreateUploadRequest = z.infer<typeof CreateUploadRequest>;
export const UploadStatus = z.enum(['receiving', 'assembling', 'complete', 'failed', 'cancelled']);
export const UploadView = z.object({
  id: Id,
  fileName: z.string(),
  mediaType: z.string(),
  byteLength: z.number().int().positive(),
  chunkSize: z.number().int().positive(),
  chunkCount: z.number().int().positive(),
  /** Indexes (0-based) of the parts already received. */
  received: z.array(z.number().int().nonnegative()),
  status: UploadStatus,
  /** Set once complete: the SHA-256 of the whole file, under which it is stored once. */
  sha256: Sha256Hex.nullable(),
  jobId: Id.nullable(),
  error: z.string().nullable(),
  createdAt: IsoTime,
  completedAt: IsoTime.nullable(),
  expiresAt: IsoTime,
});
export type UploadView = z.infer<typeof UploadView>;

// ----- import library (ADR-0015 §4) --------------------------------------------------------------
// A batch of uploads read into one item per conversation or document. Every item is readable before anything is
// imported, is marked "bring in", "skip" or "later", and is imported only when someone chooses to. Nothing syncs.

export const ImportDecision = z.enum(['undecided', 'bring_in', 'skip', 'later']);
export type ImportDecision = z.infer<typeof ImportDecision>;
export const ImportItemStatus = z.enum(['not_imported', 'queued', 'imported', 'failed']);
export type ImportItemStatus = z.infer<typeof ImportItemStatus>;
export const ImportItemKind = z.enum(['conversation', 'document']);

export const CreateImportBatchRequest = z.object({
  /** Completed uploads (ADR-0017): a ChatGPT or Claude export (ZIP or conversations.json), or documents. */
  uploadIds: z.array(Id).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'uploadIds must be unique'),
});
export type CreateImportBatchRequest = z.infer<typeof CreateImportBatchRequest>;

export const ImportBatchView = z.object({
  id: Id,
  status: z.enum(['reading', 'ready', 'failed']),
  uploads: z.array(z.object({ uploadId: Id, fileName: z.string(), sha256: z.string(), byteLength: z.number().int().nonnegative() })),
  readJobId: Id.nullable(),
  counts: z.object({ conversations: z.number().int(), documents: z.number().int(), unreadable: z.number().int() }),
  /** What the batch held that POII did not read, in plain groups, with a few example file names. */
  notRead: z.array(z.object({ kind: z.string(), count: z.number().int(), examples: z.array(z.string()) })),
  /** Conversations that could not be read (the first 50), by position in the export. */
  problems: z.array(z.object({ position: z.number().int(), reason: z.string() })),
  /**
   * Projects found in the export (ChatGPT project ids, Claude project uuids), with a name when the export has one.
   * `poiiProject`: the POII project that stands for it (ADR-0015 §5), or null while it is only a suggestion.
   */
  projects: z.array(z.object({
    id: z.string(), provider: ConversationProvider, name: z.string().nullable(), itemCount: z.number().int(),
    poiiProject: z.object({ id: Id, name: z.string() }).nullable(),
  })),
  /**
   * The assistant of the first conversation in the batch, by position, when the export has no projects to tell it by
   * (the upload's name says which assistant it came from); null otherwise. Saves the web app one call per upload.
   */
  firstProvider: ConversationProvider.nullable(),
  /** Review progress: how many items are decided, chosen, imported and reviewed. */
  progress: z.object({
    total: z.number().int(), undecided: z.number().int(), bringIn: z.number().int(), skip: z.number().int(), later: z.number().int(),
    imported: z.number().int(), failed: z.number().int(), reviewed: z.number().int(),
  }),
  error: z.string().nullable(),
  createdAt: IsoTime,
  readAt: IsoTime.nullable(),
  /**
   * When an item of the batch was last marked bring in, skip or later: the newest `decided_at` of its items, whoever
   * marked it (the person who opened the batch, or someone who oversees the work). Marking an item undecided again
   * clears its time, so only items that still hold a decision count; null while none does. For Home's "Where you
   * stopped" (ADR-0023 §9 item 2). Absent from APIs older than it.
   */
  lastDecidedAt: IsoTime.nullable().optional(),
});
export type ImportBatchView = z.infer<typeof ImportBatchView>;

/**
 * ADR-0015 §5: accept export projects as POII projects. Each goes to `projectId` when given; otherwise to the project
 * that already stands for it, else the one with the same name, else a new one. The batch's imported items from that
 * export project are filed there by rule, and so are its items imported later.
 */
export const AcceptExportProjectsRequest = z.object({
  accept: z.array(z.object({ exportProjectId: z.string().min(1).max(200), projectId: Id.optional() })).min(1).max(500)
    .refine(list => new Set(list.map(a => a.exportProjectId)).size === list.length, 'Each export project once'),
});
export type AcceptExportProjectsRequest = z.infer<typeof AcceptExportProjectsRequest>;
export const AcceptExportProjectsResponse = z.object({
  projects: z.array(z.object({ exportProjectId: z.string(), projectId: Id, name: z.string(), created: z.boolean() })),
  filed: z.number().int(),
});
export type AcceptExportProjectsResponse = z.infer<typeof AcceptExportProjectsResponse>;

/**
 * ADR-0025 §9, a file in the import library: its type as recognised from its content (never from its name alone), its
 * bytes' SHA-256 and size, and how much of it was read, with the same codes as a revision's `reading` (ADR-0014: one
 * label each). Importing it brings the file in as `POST /v1/sources/files` does: its original is kept, and the same
 * bytes already in the workspace are the same file (`existingState: "unchanged"`).
 */
export const ImportItemFile = z.object({
  mediaType: z.string(),
  sha256: z.string(),
  byteLength: z.number().int().positive(),
  reading: z.object({ state: FileReadState, reason: FileReadReason.nullable() }),
});
export type ImportItemFile = z.infer<typeof ImportItemFile>;

export const ImportItemView = z.object({
  id: Id,
  batchId: Id,
  position: z.number().int().nonnegative(),
  kind: ImportItemKind,
  provider: z.enum(['chatgpt', 'claude']).nullable(),
  externalId: z.string().nullable(),
  originKey: z.string().nullable(),
  title: z.string(),
  fileName: z.string().nullable(),
  createdAt: IsoTime.nullable(),
  updatedAt: IsoTime.nullable(),
  projectId: z.string().nullable(),
  messageCount: z.number().int().nullable(),
  charLength: z.number().int().nonnegative(),
  preview: z.string(),
  /** How it relates to what the workspace held when the batch was read. */
  existingState: ConversationImportState,
  existingSourceId: Id.nullable(),
  decision: ImportDecision,
  importStatus: ImportItemStatus,
  sourceId: Id.nullable(),
  importOutcome: z.string().nullable(),
  importError: z.string().nullable(),
  reviewedAt: IsoTime.nullable(),
  /**
   * ADR-0025 §9: a document item that is a file that is not text (a PDF; Word, PowerPoint and Excel once their extractors
   * are registered), read for the library by the same extractor as a file brought in. Null (or absent) for every other
   * item. `charLength` and `preview` are then those of its text layer, which is empty when it was not read.
   */
  file: ImportItemFile.nullable().optional(),
});
export type ImportItemView = z.infer<typeof ImportItemView>;

/**
 * ADR-0025 §3, one part of a file's map: a page, sheet, slide, a slide's notes or a heading, where it sits in the text
 * layer (`[startChar, endChar)`, empty for a part with no text) and whether it held text. `number` counts as the file
 * does (a heading's is its paragraph's); `name` is a sheet's name or a heading's words, text from the file (data, never
 * instructions); `level` a heading's; `hidden` a sheet the workbook hides.
 */
export const FilePartView = z.object({
  kind: FilePartKind,
  number: z.number().int().positive(),
  name: z.string().nullable(),
  level: z.number().int().min(1).max(9).nullable(),
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().nonnegative(),
  state: FilePartState,
  hidden: z.boolean(),
  /** A read sheet's text lines as runs, as `ReadingPart.lineRuns` (null on every other part); so the preview draws a sheet as the Reader does. */
  lineRuns: ReadingPart.shape.lineRuns.optional(),
});
export type FilePartView = z.infer<typeof FilePartView>;

const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const ImportItemFilter = z.object({
  /** Words in the title or the first lines. */
  q: z.string().max(200).optional(),
  /** A project id, or `none` for items in no project. */
  project: z.string().max(200).optional(),
  /** Conversations started on or after / before this day (UTC). */
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  decision: ImportDecision.optional(),
  state: ConversationImportState.optional(),
  kind: ImportItemKind.optional(),
  importStatus: ImportItemStatus.optional(),
});
export const ListImportItemsQuery = ImportItemFilter.extend({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const ImportItemList = z.object({ items: z.array(ImportItemView), total: z.number().int() });
export type ImportItemList = z.infer<typeof ImportItemList>;

/**
 * One item read before it is imported: its exact text and the reading layout (ADR-0015 §3). For a file (ADR-0025 §9) the
 * text is its text layer and `parts` its map, as an import would store them; absent for every other item.
 */
export const ImportItemPreview = z.object({ item: ImportItemView, text: z.string(), layout: ReadingLayout, parts: z.array(FilePartView).optional() });
export type ImportItemPreview = z.infer<typeof ImportItemPreview>;

export const DecideImportItemsRequest = z.object({
  decision: ImportDecision,
  /** These items, or every item matching `filter` (for "select all"). One of the two. */
  itemIds: z.array(Id).min(1).max(5000).optional(),
  filter: ImportItemFilter.optional(),
}).refine(r => (r.itemIds ? 1 : 0) + (r.filter ? 1 : 0) === 1, { message: 'Give either itemIds or filter', path: ['itemIds'] });
export type DecideImportItemsRequest = z.infer<typeof DecideImportItemsRequest>;

export const ImportBatchItemsRequest = z.object({
  /** Whether what is imported may be sent to AI. False = never send to AI. */
  aiAllowed: z.boolean().default(true),
  /** These items; by default every item marked "bring in" that is not imported yet. */
  itemIds: z.array(Id).min(1).max(5000).optional(),
});
export type ImportBatchItemsRequest = z.infer<typeof ImportBatchItemsRequest>;
export const ImportBatchItemsResponse = z.object({ jobId: Id, queued: z.number().int() });

/** The review queue: imported items not yet marked reviewed, one at a time, in export order. */
export const ImportReviewView = z.object({ total: z.number().int(), reviewed: z.number().int(), next: ImportItemView.nullable() });
export type ImportReviewView = z.infer<typeof ImportReviewView>;

// ----- files and folders (ADR-0015 §5) -----------------------------------------------------------
// A navigation view over the same sources: projects at the top, folders inside them, a source filed in several
// places with one home project. Filing never changes a source, its revisions or its records.

export const ExternalRef = z.object({ provider: z.enum(['chatgpt', 'claude']), id: z.string().min(1).max(200) });
export const ProjectView = z.object({
  id: Id,
  name: z.string(),
  description: z.string(),
  /** Every source filed here is never sent to AI. Turning it off loosens nothing already tightened. */
  neverSendDefault: z.boolean(),
  externalRefs: z.array(ExternalRef),
  sourceCount: z.number().int().nonnegative(),
  folderCount: z.number().int().nonnegative(),
  createdAt: IsoTime,
  archivedAt: IsoTime.nullable(),
});
export type ProjectView = z.infer<typeof ProjectView>;
export const CreateProjectRequest = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  neverSendDefault: z.boolean().default(false),
  externalRefs: z.array(ExternalRef).max(20).default([]),
});
export const UpdateProjectRequest = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  neverSendDefault: z.boolean().optional(),
  archived: z.boolean().optional(),
});

export const FolderView = z.object({
  id: Id,
  projectId: Id,
  parentFolderId: Id.nullable(),
  name: z.string(),
  /** Sources filed directly in this folder. */
  sourceCount: z.number().int().nonnegative(),
  createdAt: IsoTime,
});
export type FolderView = z.infer<typeof FolderView>;
export const CreateFolderRequest = z.object({ projectId: Id, parentFolderId: Id.nullable().default(null), name: z.string().trim().min(1).max(200) });
export const UpdateFolderRequest = z.object({ name: z.string().trim().min(1).max(200).optional(), parentFolderId: Id.nullable().optional() });

/** File sources in a project (optionally as their home) or in a folder (which files them in its project too). */
export const FilingRequest = z.object({
  sourceIds: z.array(Id).min(1).max(1000),
  projectId: Id.optional(),
  folderId: Id.optional(),
  home: z.boolean().default(false),
}).refine(r => !!r.projectId !== !!r.folderId, { message: 'Give either projectId or folderId', path: ['projectId'] });
/** Take sources out of a project (and its folders) or out of one folder. The sources stay. */
export const UnfilingRequest = z.object({
  sourceIds: z.array(Id).min(1).max(1000),
  projectId: Id.optional(),
  folderId: Id.optional(),
}).refine(r => !!r.projectId !== !!r.folderId, { message: 'Give either projectId or folderId', path: ['projectId'] });

export const SourceFiling = z.object({
  sourceId: Id,
  projects: z.array(z.object({ id: Id, name: z.string(), isHome: z.boolean(), filedByRule: z.boolean() })),
  /** Each folder with the names on its way down from the project, for "Project › Folder › Subfolder". */
  folders: z.array(z.object({ id: Id, name: z.string(), projectId: Id, path: z.array(z.string()) })),
});
export type SourceFiling = z.infer<typeof SourceFiling>;
/** `GET /v1/filings?sourceIds=`: where each of several sources is filed, one `SourceFiling` each, in the order asked; unknown ids left out. */
export const ListFilingsQuery = z.object({ sourceIds: IdList });

/**
 * `GET /v1/folders`: every folder of the workspace in one call, for pages that show or name the folders of several
 * projects (Files and folders, Rules, All suggestions, Search's "Jump to"), in place of one
 * `GET /v1/projects/:id/folders` per project. Folders of projects in use only by default; `archived=true` adds those
 * of archived projects. Paged: at most `limit` (1 to 1,000, default 1,000) by project, then name.
 */
export const ListFoldersQuery = z.object({
  archived: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(1000).default(1000),
  offset: z.coerce.number().int().min(0).default(0),
  /** `projects`: the projects too, under the same `archived` filter (as `GET /v1/projects`), for pages that name both. */
  include: z.enum(['projects']).optional(),
});
export const FolderListResponse = z.object({
  items: z.array(FolderView),
  /** With `include=projects` only. */
  projects: z.array(ProjectView).optional(),
  /** How many folders there are in all under the same filter; more than `offset + items.length` means another page. */
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type FolderListResponse = z.infer<typeof FolderListResponse>;

/** `GET /v1/ai/setup`: `include=folders` adds what "Look in" offers (ADR-0024 §3). */
export const AiSetupQuery = z.object({ include: z.enum(['folders']).optional() });
/**
 * `GET /v1/ai/setup`: what a page that asks with AI needs before it can offer to, in one call (owner's page budget, 21
 * Dec 2026: at most 6 calls in 2 rounds a page). A page reads it beside its own data without knowing first who is
 * asking: every part is null while AI is off, or for whoever may not use it (`ai_execute`). `GET /v1/ai/status`,
 * `/v1/ai/consents` and `/v1/folders?include=projects` stay for any other caller.
 */
export const AiSetupResponse = z.object({
  status: AiStatusResponse.nullable(),
  consents: AiConsentsResponse.nullable(),
  /** The first page of `GET /v1/folders?include=projects`; null unless asked for. */
  folders: FolderListResponse.nullable(),
});
export type AiSetupResponse = z.infer<typeof AiSetupResponse>;

/** What a passage row of the search page shows of its source, beyond the hit itself. */
export const SearchPageSource = z.object({
  id: Id,
  aiAllowed: z.boolean(),
  createdAt: IsoTime,
  /** When the newest revision (the one searched) came in; null when the source has none. */
  revisionCreatedAt: IsoTime.nullable(),
});
export type SearchPageSource = z.infer<typeof SearchPageSource>;
/** What a record row of the search page shows of the record, beyond the hit itself. */
export const SearchPageRecord = RecordSummary.pick({
  id: true, statedByDisplayName: true, recordedAt: true, aiAllowed: true, supersededByReviewState: true,
}).extend({
  /** The passage it rests on: the first evidence marked primary, else the first; null when it quotes nothing. */
  primaryEvidence: EvidenceView.nullable(),
});
export type SearchPageRecord = z.infer<typeof SearchPageRecord>;
/**
 * `GET /v1/search/page`: the search page in one answer (project API rules, 14 Dec 2026). `search` is exactly what
 * `GET /v1/search` answers; `sources` and `records` say what each row shows beyond its hit, one entry per hit (those of
 * `byMeaning` too);
 * `filings` says where each source is filed, for the passage hits and for the sources the record hits quote. Read with
 * batched queries, whatever the number of hits.
 */
export const SearchPageResponse = z.object({
  search: SearchResponse,
  sources: z.array(SearchPageSource),
  records: z.array(SearchPageRecord),
  filings: z.array(SourceFiling),
});
export type SearchPageResponse = z.infer<typeof SearchPageResponse>;

/** Saved views that fill themselves. */
export const BrowseView = z.enum(['decided_now', 'waiting', 'replaced', 'never_sent', 'unfiled']);
export type BrowseView = z.infer<typeof BrowseView>;
/** Which sources a browse shows by whether they are archived. */
export const BrowseArchived = z.enum(['active', 'archived', 'all']);
export type BrowseArchived = z.infer<typeof BrowseArchived>;
export const BrowseQuery = z.object({
  projectId: Id.optional(),
  folderId: Id.optional(),
  /** With projectId: `top` = filed in the project but in none of its folders (default); `all` = everything in it. */
  scope: z.enum(['top', 'all']).default('top'),
  view: BrowseView.optional(),
  /** Sources with this label confirmed on them or on one of their passages (ADR-0015 §6). */
  labelId: Id.optional(),
  q: z.string().max(200).optional(),
  /**
   * ADR-0023 §5, the flat list's Active, Archived and All in Files and folders. `active`: sources that are not
   * archived; `archived`: archived ones only; `all` or left out: both, as before this filter existed. It narrows
   * every place and saved view, and `total` with it. Each item says whether it is archived, and since when, in
   * `source.archivedAt`.
   */
  archived: BrowseArchived.optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const BrowseResponse = z.object({
  /** `source.archivedAt` is null for a source in use, and the moment it was archived otherwise. */
  items: z.array(z.object({ source: SourceView, filing: SourceFiling })),
  /** How many sources the query matches, `archived` included: "Showing all N" or "Showing 1-50 of N" under the list. */
  total: z.number().int(),
  /**
   * Decision 30 of the owner (2026-12-15), the counts on Active, Archived and All in Files and folders ("All N"): the
   * sources of the same place, saved view, label and title filter, whatever `archived` asked, split by whether they
   * are archived. `active + archived` is "All N". In AI context, like `total`, never-send sources are left out.
   */
  byArchived: z.object({ active: z.number().int().nonnegative(), archived: z.number().int().nonnegative() }),
});
export type BrowseResponse = z.infer<typeof BrowseResponse>;

export const OpeningScreen = z.enum(['start', 'files', 'ask']);
export type OpeningScreen = z.infer<typeof OpeningScreen>;
/** A person's own settings (ADR-0016 §1). */
export const PersonSettings = z.object({ openingScreen: OpeningScreen });
export type PersonSettings = z.infer<typeof PersonSettings>;
export const UpdatePersonSettings = PersonSettings.partial();

/** A visit ends after this long without a page of POII opened (ADR-0015 §3, "since your last visit"). */
export const VISIT_GAP_MINUTES = 30;
/**
 * `POST /v1/me/visit`: the web app says, once per page it shows, that the person is here. The answer says when
 * their previous visit ended, so Start can show what changed since then. Stored per person and workspace; only the
 * person themselves ever sees it.
 */
export const VisitResponse = z.object({
  /** When this visit began. */
  visitStartedAt: IsoTime,
  /** The last moment the person was in POII before this visit; null on their first visit. */
  previousVisitAt: IsoTime.nullable(),
});
export type VisitResponse = z.infer<typeof VisitResponse>;

// ----- what a person opened last (ADR-0023 §9 item 2: Home's "Where you stopped" and the menu's Recent) ----------
// The visit call may name the item its page shows. POII keeps, per person and workspace, the most recent distinct items
// they opened, newest first, at most RECENT_ITEMS_KEPT, with where in a source they were when the page knew it. Only the
// person themselves reads it back (`GET /v1/me/recent`): never another person, whatever their role, never a token, the
// connector or an AI context. They can clear it (`DELETE /v1/me/recent`).

/**
 * How many items a person's list keeps. Home's "Where you stopped" shows a few and the menu's Recent five; ten leaves
 * room for items left out when read (deleted since) while the list stays a short memory, not a history.
 */
export const RECENT_ITEMS_KEPT = 10;
/** What a page shows that a person can open again: a source (also a file or an imported conversation), a record, or an Ask POII chat. */
export const OpenedKind = z.enum(['source', 'record', 'chat']);
export type OpenedKind = z.infer<typeof OpenedKind>;
/** The largest character offset a position may name: a source's text is at most this long. */
const OPENED_MAX_CHAR = 20_000_000;
/**
 * Where in a source the person was, as far as the page knew it: a passage or a point by characters of the text it showed
 * (`?start=&end=` on the source page, `?select=` in the Reader), the Reader's page (`?page=`), or the mark it had open
 * (`?mark=`, the mark's evidence id). Each part is optional; none at all means the top. `endChar` needs a `startChar`
 * before it. Kept as given: when it is read back, the text may have changed since.
 */
export const OpenedPosition = z.strictObject({
  startChar: z.number().int().min(0).max(OPENED_MAX_CHAR).optional(),
  endChar: z.number().int().min(1).max(OPENED_MAX_CHAR).optional(),
  page: z.number().int().min(1).max(100_000).optional(),
  markId: Id.optional(),
}).refine(p => p.endChar === undefined || (p.startChar !== undefined && p.endChar > p.startChar), {
  message: 'endChar needs a smaller startChar', path: ['endChar'],
});
export type OpenedPosition = z.infer<typeof OpenedPosition>;
/** The item a page shows, as the visit call names it. A chat is named by its id (which is its source's id). */
export const OpenedItem = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('source'), id: Id, position: OpenedPosition.optional() }),
  z.strictObject({ kind: z.literal('record'), id: Id }),
  z.strictObject({ kind: z.literal('chat'), id: Id }),
]);
export type OpenedItem = z.infer<typeof OpenedItem>;
/**
 * `POST /v1/me/visit` body: `{}`, or `{ opened }` on a page that shows one item. Naming an item needs a signed-in
 * person (a token or the connector gets 403 `person_required`). An item that is not in the workspace is not noted;
 * the visit still is.
 */
export const VisitRequest = z.strictObject({ opened: OpenedItem.optional() });
export type VisitRequest = z.infer<typeof VisitRequest>;

/**
 * `GET /v1/me/recent` query: how many items to answer with, at most RECENT_ITEMS_KEPT (the default), and whether to
 * work out how far the person got in each (`extent=true`, for Home's "Where you stopped"; the menu's Recent does not
 * ask, so the call on every page reads no text). Nothing else.
 */
export const RecentQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(RECENT_ITEMS_KEPT).default(RECENT_ITEMS_KEPT),
  extent: z.enum(['true', 'false']).default('false'),
});
export type RecentQuery = z.infer<typeof RecentQuery>;
/** What a person counts in an item they opened: the Reader's pages, a text's passages, a conversation's messages, a chat's questions. */
export const RecentExtentUnit = z.enum(['page', 'passage', 'message', 'turn']);
export type RecentExtentUnit = z.infer<typeof RecentExtentUnit>;
/**
 * How far through an item the person got (owner decision 24, 2026-12-15: Home says it in a sentence, such as "Message
 * 40 of 212"). Worked out when the list is read, from the item as it is now; nothing more is kept. A source's position
 * (the open mark, else the passage, else the Reader's page) falls in one of its messages when the Reader shows it as a
 * conversation, else in one of its passages (ADR-0015 §6: a paragraph, heading or note, at most 2,000 characters); a
 * Reader page is that page; a chat is at its newest question. Two numbers and a unit, never any of the item's text.
 */
export const RecentExtent = z.object({
  unit: RecentExtentUnit,
  /** Where the person was, counted from 1: the page, the passage or message holding the position, the chat's newest question. */
  at: z.number().int().min(1),
  /**
   * How many the item holds in all, `at` among them; null for a page: the Reader cuts a text into pages by size as it
   * shows it (with its marks and styling), so only the Reader counts them.
   */
  of: z.number().int().min(1).nullable(),
}).refine(e => e.of === null || e.at <= e.of, { message: 'at is past the end', path: ['at'] });
export type RecentExtent = z.infer<typeof RecentExtent>;
/** One item a person opened, as it is now. */
export const RecentItem = z.object({
  kind: OpenedKind,
  id: Id,
  /** Its title as it is now, never as it was when it was opened. */
  title: z.string(),
  /** The last time the person opened it. */
  openedAt: IsoTime,
  /** Sources only: where the person was, when the page knew it; null otherwise. */
  position: OpenedPosition.nullable(),
  /**
   * False when it is never send to AI (a source or chat marked so, or a record derived from one). The person still
   * reads it; a screen says so in words.
   */
  aiAllowed: z.boolean(),
  /** A source or chat that was archived, and since when; null when in use, and always for a record. */
  archivedAt: IsoTime.nullable(),
  /**
   * Only with `extent=true`: how far the person got. Null for a record, for a source opened at the top (no position),
   * for a position that no longer falls in the text (a mark since moved to another version, a text not cut into
   * passages yet) and for a chat with no question yet.
   */
  extent: RecentExtent.nullable().optional(),
});
export type RecentItem = z.infer<typeof RecentItem>;
/**
 * `GET /v1/me/recent`: the person's own list, newest first. Every item listed still exists in the workspace and can be
 * read by them, with its current title. Items deleted since they were opened are left out and counted in `leftOut`,
 * never shown with their old title.
 */
export const RecentResponse = z.object({
  items: z.array(RecentItem),
  /** Kept items left out because they no longer exist. */
  leftOut: z.number().int().min(0),
});
export type RecentResponse = z.infer<typeof RecentResponse>;

/** How many projects and recent items `POST /v1/frame` gives for the menu. */
export const FRAME_PROJECTS = 5;
export const FRAME_RECENT = 5;
/**
 * `POST /v1/frame`: everything the app's frame (the menu and the page's shell) needs for one page, in one call (owner's
 * page budget, 21 Dec 2026: at most 6 calls in 2 rounds a page). It records the visit as `POST /v1/me/visit` does
 * (the body is the same, `VisitRequest`) and then answers who is asking, how many records wait for review, the first projects in use,
 * what the person opened last (this page's item included) and, for whoever may spend, what AI cost. A part that the
 * caller may not read is null. `POST /v1/me/visit`, `GET /v1/me`, `/v1/records/count`, `/v1/me/recent` and `/v1/ai/usage`
 * stay for any other caller.
 */
export const FrameResponse = z.object({
  visit: VisitResponse,
  me: MeResponse,
  /** Records awaiting review, counted exactly as `GET /v1/records/count?reviewState=candidate`. */
  waitingForReview: z.number().int().nonnegative(),
  /** The first FRAME_PROJECTS projects in use, by name, and how many there are in all. */
  projects: z.object({ items: z.array(z.object({ id: Id, name: z.string() })), total: z.number().int().nonnegative() }),
  /** `GET /v1/me/recent?limit=FRAME_RECENT`, after this visit; null for a token, which keeps no such list. */
  recent: RecentResponse.nullable(),
  /** `GET /v1/ai/usage`; null for whoever may not spend (`ai_execute`). */
  aiUsage: AiUsageResponse.nullable(),
});
export type FrameResponse = z.infer<typeof FrameResponse>;

// ----- labels, assignments and rules (ADR-0015 §6) ------------------------------------------------
// Topics (one shared tree with synonyms), tags (personal, mergeable, promotable to a topic) and mentions share one
// table with a kind column. Assignments say what a label is attached to, who or what made it, and whether it is
// suggested, confirmed or rejected; a rejected suggestion does not come back. Rules without AI apply at once, are
// marked "by rule" and can be undone.

export const LabelKind = z.enum(['topic', 'tag', 'mention']);
export type LabelKind = z.infer<typeof LabelKind>;
export const MentionType = z.enum(['person', 'app', 'technology', 'organisation', 'link', 'publication']);
export type MentionType = z.infer<typeof MentionType>;
export const AssignmentState = z.enum(['suggested', 'confirmed', 'rejected']);
export type AssignmentState = z.infer<typeof AssignmentState>;
/** `agent`: an owner token working for the owner; what it attaches is a suggestion. */
export const AssignmentMadeBy = z.enum(['person', 'agent', 'rule', 'ai']);
export type AssignmentMadeBy = z.infer<typeof AssignmentMadeBy>;

const LabelName = z.string().trim().min(1).max(200);
const Synonyms = z.array(z.string().trim().min(1).max(200)).max(50);

export const LabelView = z.object({
  id: Id,
  kind: LabelKind,
  name: z.string(),
  description: z.string(),
  parentLabelId: Id.nullable(),
  synonyms: z.array(z.string()),
  mentionType: MentionType.nullable(),
  url: z.string().nullable(),
  /** Set when this label was merged: follow it to the label it went into. */
  mergedIntoLabelId: Id.nullable(),
  /** Confirmed assignments. */
  assignmentCount: z.number().int().nonnegative(),
  /** Suggestions waiting for a decision. */
  suggestionCount: z.number().int().nonnegative(),
  createdAt: IsoTime,
  archivedAt: IsoTime.nullable(),
});
export type LabelView = z.infer<typeof LabelView>;
export const ListLabelsQuery = z.object({
  kind: LabelKind.optional(),
  /** Matches the name or a synonym (for suggestions while typing). */
  q: z.string().max(200).optional(),
  archived: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  /**
   * `used`: the most used first (confirmed assignments), then by name: a pick-list shows the first 100 and finds the
   * rest by words (`q`; owner's page budget, 22 Dec 2026). `name`, the default: by name.
   */
  order: z.enum(['name', 'used']).default('name'),
  /**
   * Comma-separated. `ancestors`: after the labels listed, the broader topics of the topics among them, so a picker can
   * show each path. `rules`: also every label a rule of the workspace adds, archived or merged ones too, so the rules'
   * page can name them without a second call.
   */
  include: z.preprocess(
    v => (typeof v === 'string' ? [...new Set(v.split(',').map(x => x.trim()).filter(Boolean))] : v),
    z.array(z.enum(['ancestors', 'rules'])).max(2),
  ).optional(),
  /**
   * Only these labels (at most 200), as `GET /v1/labels/:id` gives each: archived and merged ones included, whatever
   * `archived` says, so a page can name labels a rule or a record still points at in one call.
   */
  ids: IdList.optional(),
});
export const CreateLabelRequest = z.object({
  kind: LabelKind,
  name: LabelName,
  description: z.string().max(2000).default(''),
  parentLabelId: Id.nullable().default(null),
  synonyms: Synonyms.default([]),
  mentionType: MentionType.optional(),
  url: z.url().max(2000).optional(),
}).refine(l => (l.kind === 'mention') === (l.mentionType !== undefined), { message: 'A mention needs mentionType; other labels take none', path: ['mentionType'] })
  .refine(l => l.kind === 'topic' || l.parentLabelId === null, { message: 'Only topics have a broader topic', path: ['parentLabelId'] });
export const UpdateLabelRequest = z.object({
  name: LabelName.optional(),
  description: z.string().max(2000).optional(),
  parentLabelId: Id.nullable().optional(),
  synonyms: Synonyms.optional(),
  url: z.url().max(2000).nullable().optional(),
  /** Only `topic`, and only from a tag: promotes a tag to a topic. */
  kind: z.literal('topic').optional(),
  archived: z.boolean().optional(),
});
export const MergeLabelRequest = z.object({ into: Id });

export const AssignmentTarget = z.union([
  z.object({ sourceId: Id }).strict(),
  z.object({ sourceId: Id, revisionId: Id, startChar: z.number().int().nonnegative(), endChar: z.number().int().positive() }).strict()
    .refine(t => t.endChar > t.startChar, { message: 'endChar must be after startChar', path: ['endChar'] }),
  z.object({ recordId: Id }).strict(),
]);
export type AssignmentTarget = z.infer<typeof AssignmentTarget>;
export const AssignmentView = z.object({
  id: Id,
  label: z.object({ id: Id, kind: LabelKind, name: z.string() }),
  target: z.enum(['source', 'passage', 'record']),
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  startChar: z.number().int().nullable(),
  endChar: z.number().int().nullable(),
  recordId: Id.nullable(),
  madeBy: AssignmentMadeBy,
  madeByActorId: Id,
  ruleId: Id.nullable(),
  aiModel: z.string().nullable(),
  state: AssignmentState,
  confidence: z.number().nullable(),
  createdAt: IsoTime,
  decidedAt: IsoTime.nullable(),
});
export type AssignmentView = z.infer<typeof AssignmentView>;
/** A person with authority attaches a label (confirmed); an owner token suggests one. */
export const CreateAssignmentRequest = z.object({ labelId: Id, target: AssignmentTarget });
export const DecideAssignmentRequest = z.object({ state: z.enum(['confirmed', 'rejected']) });
export const ListAssignmentsQuery = z.object({
  labelId: Id.optional(),
  sourceId: Id.optional(),
  recordId: Id.optional(),
  state: AssignmentState.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  /**
   * `targets`: each assignment also says what it is on (`on`), read with batched queries, so a label's page needs no
   * call per source, passage or record (project API rules, 14 Dec 2026).
   */
  include: z.enum(['targets']).optional(),
});
/**
 * What an assignment is on, given with `GET /v1/assignments?include=targets`: the source's title (for a source or a
 * passage), the passage's own words as a short excerpt (at most 160 characters, spaces folded, cut at a word), and for
 * a record its summary with the passage it rests on (the first evidence marked primary, else the first). A part is
 * null when what it names is gone, or past the number looked up (100 passages' revisions, 100 records).
 */
export const AssignmentTargetView = z.object({
  sourceTitle: z.string().nullable(),
  excerpt: z.string().nullable(),
  record: RecordSummary.extend({ primaryEvidence: EvidenceView.nullable() }).nullable(),
});
export type AssignmentTargetView = z.infer<typeof AssignmentTargetView>;
export const AssignmentWithTarget = AssignmentView.extend({ on: AssignmentTargetView });
export type AssignmentWithTarget = z.infer<typeof AssignmentWithTarget>;

export const RuleCondition = z.object({
  /** Conversations from this export project (as their source's origin records it). */
  exportProject: ExternalRef.optional(),
  /** Words in the title, ignoring case. */
  titleContains: z.string().trim().min(1).max(200).optional(),
  sourceKind: z.enum(['paste', 'upload', 'import']).optional(),
}).strict().refine(c => Object.keys(c).length > 0, 'A rule needs at least one condition');
export type RuleCondition = z.infer<typeof RuleCondition>;
export const RuleAction = z.object({ projectId: Id.optional(), folderId: Id.optional(), labelId: Id.optional() }).strict()
  .refine(a => Object.keys(a).length > 0, 'A rule needs something to do');
export type RuleAction = z.infer<typeof RuleAction>;
export const RuleView = z.object({
  id: Id,
  name: z.string(),
  condition: RuleCondition,
  action: RuleAction,
  enabled: z.boolean(),
  /** What it did that still stands: sources filed in projects and folders, labels attached. */
  applied: z.object({ projects: z.number().int(), folders: z.number().int(), labels: z.number().int() }),
  createdAt: IsoTime,
  lastAppliedAt: IsoTime.nullable(),
});
export type RuleView = z.infer<typeof RuleView>;
export const CreateRuleRequest = z.object({ name: z.string().trim().min(1).max(200), condition: RuleCondition, action: RuleAction });
export const UpdateRuleRequest = z.object({ name: z.string().trim().min(1).max(200).optional(), enabled: z.boolean().optional() });
export const RuleRunResponse = z.object({ rule: RuleView, matched: z.number().int(), filed: z.number().int(), labelled: z.number().int() });
export type RuleRunResponse = z.infer<typeof RuleRunResponse>;
export const RuleUndoResponse = z.object({ rule: RuleView, removed: z.object({ projects: z.number().int(), folders: z.number().int(), labels: z.number().int() }) });
export type RuleUndoResponse = z.infer<typeof RuleUndoResponse>;

// ----- organising suggestions (ADR-0021 §6, §7, §11) ------------------------------------------------
// AI suggests labels for a source or one of its passages, new tags and mentions, and filings of a source in a project
// or folder; an owner token suggests labels too. Nothing is applied until a person with authority (`confirm`) accepts
// it, one by one or up to SUGGESTIONS_MAX_DECISIONS at a time. A decided suggestion stays, and the same suggestion (the
// same source, or the same passage text in it, and the same label by id, or by kind and name before it exists) never
// comes back. Who suggested it (`madeByActorId`), who asked for it (`requestedByActorId`) and who decided it
// (`decidedByActorId`) are three facts, kept apart.

/** `label`: an existing label (an assignment); `new_label`: a tag or mention not created yet; `filing`: a project or folder. */
export const SuggestionKind = z.enum(['label', 'new_label', 'filing']);
export type SuggestionKind = z.infer<typeof SuggestionKind>;
/** ADR-0021 §6: why an item of an AI answer was not stored; a reply counts them per reason (`dropped`). */
export const SuggestionDropReason = z.enum([
  'unknown_ref', 'bad_new_label', 'not_allowed_here', 'quote_not_found', 'already_there', 'rejected_before', 'duplicate', 'over_limit',
]);
export type SuggestionDropReason = z.infer<typeof SuggestionDropReason>;
/** ADR-0021 §7: the most decisions one `POST /v1/suggestions/decide` takes. */
export const SUGGESTIONS_MAX_DECISIONS = 200;
/** ADR-0021 §4 and §6: the most suggestions kept from one AI answer; the rest are dropped (`over_limit`). */
export const SUGGESTIONS_MAX_PER_ANSWER = 100;
/** ADR-0021 §6: the longest name of a new label an AI suggests, on one line. */
export const SUGGESTION_NEW_LABEL_MAX_CHARS = 80;

/**
 * `GET /v1/suggestions` (one per suggestion) and the reply of `PATCH /v1/suggestions/:id`. Decide a `label` with
 * `{ kind: 'assignment', id }` and the others with `{ kind: 'suggestion', id }`.
 */
export const SuggestionView = z.object({
  kind: SuggestionKind,
  /** The assignment's id (`label`) or the suggestion's (`new_label`, `filing`). */
  id: Id,
  state: AssignmentState,
  /** `record` only for a label an owner token suggested on a record; AI suggests nothing on records in release one. */
  target: z.enum(['source', 'passage', 'record']),
  /** The subject source; null for a record. */
  source: z.object({ id: Id, title: z.string() }).nullable(),
  recordId: Id.nullable(),
  /** A passage: its revision and exact [startChar, endChar), and the normalised hash of its text when AI suggested it. */
  revisionId: Id.nullable(),
  startChar: z.number().int().nullable(),
  endChar: z.number().int().nullable(),
  passageSha256: z.string().nullable(),
  /** `label`; for a confirmed `new_label`, the label confirming created or found (null once that label is deleted). */
  label: z.object({ id: Id, kind: LabelKind, name: z.string() }).nullable(),
  /** `new_label`: the label confirming creates, unless one of that kind and name exists by then. */
  newLabel: z.object({ kind: z.enum(['tag', 'mention']), name: z.string(), mentionType: MentionType.nullable() }).nullable(),
  /**
   * `filing`: the project, or the folder and its project; `path` is the project's name then each folder's ("Project",
   * "Folder", "Subfolder"). `neverSend`: the project is never send to AI, so filing there marks the source so too.
   */
  filing: z.object({ projectId: Id, folderId: Id.nullable(), path: z.array(z.string()), neverSend: z.boolean() }).nullable(),
  /** `ai` for every `new_label` and `filing`; `ai` or `agent` (an owner token) for a `label`. */
  madeBy: AssignmentMadeBy,
  /** Who suggested it: the AI assistant actor of the provider and model, or the token. */
  madeByActorId: Id,
  /** The person who asked AI for it; null for a token's suggestion. */
  requestedByActorId: Id.nullable(),
  /** AI only: the provider and model that answered, the preview of the request, and the reused result it came from. */
  ai: z.object({ provider: AiProvider, model: z.string(), previewId: Id.nullable(), resultId: Id.nullable() }).nullable(),
  /** The AI's own estimate, from 0 to 1. */
  confidence: z.number().min(0).max(1).nullable(),
  /** AI only: why, as a span of an immutable revision of the source and its text (null when the text cannot be read). */
  evidence: z.object({ revisionId: Id, startChar: z.number().int(), endChar: z.number().int(), quote: z.string().nullable() }).nullable(),
  /** A confirmed `new_label`: the assignment confirming made (null once it is deleted). */
  resultAssignmentId: Id.nullable(),
  createdAt: IsoTime,
  decidedAt: IsoTime.nullable(),
  decidedByActorId: Id.nullable(),
});
export type SuggestionView = z.infer<typeof SuggestionView>;
/**
 * `folderId` and `projectId`: suggestions on the sources filed there, and filings into it. `labelId`: that label's
 * suggestions (`label`), and new labels whose confirming led to it. `jobId` (ADR-0021 §9): what an organising run's
 * requests stored. `state` defaults to `suggested` (waiting).
 */
export const ListSuggestionsQuery = z.object({
  sourceId: Id.optional(),
  jobId: Id.optional(),
  folderId: Id.optional(),
  projectId: Id.optional(),
  labelId: Id.optional(),
  kind: SuggestionKind.optional(),
  state: AssignmentState.default('suggested'),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  /** `actors`: the names of who made, asked for and decided the suggestions listed (owner's page budget: no /v1/actors). */
  include: z.enum(['actors']).optional(),
});
/** Newest first; `total` counts every suggestion the filters match, without the ones left out in AI context. */
export const SuggestionsResponse = z.object({
  items: z.array(SuggestionView),
  total: z.number().int().nonnegative(),
  /** With `include=actors` only. */
  actors: z.array(z.object({ id: Id, displayName: z.string() })).optional(),
});
export type SuggestionsResponse = z.infer<typeof SuggestionsResponse>;
export const DecideSuggestionRequest = z.object({ state: z.enum(['confirmed', 'rejected']) });
export const SuggestionDecision = z.object({ kind: z.enum(['assignment', 'suggestion']), id: Id, state: z.enum(['confirmed', 'rejected']) });
export type SuggestionDecision = z.infer<typeof SuggestionDecision>;
export const DecideSuggestionsRequest = z.object({ decisions: z.array(SuggestionDecision).min(1).max(SUGGESTIONS_MAX_DECISIONS) });
/** `unchanged`: it was already in that state; `not_possible`: see `reason`. */
export const SuggestionDecisionOutcome = z.enum(['confirmed', 'rejected', 'unchanged', 'not_possible']);
export type SuggestionDecisionOutcome = z.infer<typeof SuggestionDecisionOutcome>;
/**
 * Why a decision was no longer possible: it is gone (its source or folder was deleted, or the id is unknown), its label
 * or project was archived, or a new label or filing was already decided the other way (those are decided once).
 */
export const SuggestionNotPossibleReason = z.enum(['not_found', 'label_archived', 'project_archived', 'suggestion_decided']);
export type SuggestionNotPossibleReason = z.infer<typeof SuggestionNotPossibleReason>;
export const SuggestionDecisionResult = z.object({
  kind: z.enum(['assignment', 'suggestion']),
  id: Id,
  outcome: SuggestionDecisionOutcome,
  reason: SuggestionNotPossibleReason.nullable(),
  /** The suggestion after the decision; null when it is gone. */
  suggestion: SuggestionView.nullable(),
  /** A filing in a never-send project: the sources it marked never send to AI (0 or 1). */
  tightened: z.number().int().nonnegative(),
});
export type SuggestionDecisionResult = z.infer<typeof SuggestionDecisionResult>;
/** One result per decision, in the order asked, each decided on its own. */
export const DecideSuggestionsResponse = z.object({ results: z.array(SuggestionDecisionResult) });
export type DecideSuggestionsResponse = z.infer<typeof DecideSuggestionsResponse>;

/**
 * ADR-0021 §3, §6: what one `organise` answer stored (`AiExecuteResponse.organise`). Every suggestion waits for a person
 * (`GET /v1/suggestions?sourceId=`); `dropped` counts the items not stored, per reason; `covered` the passages this
 * request covered, so that `new` leaves them out from then on (0 unless the answer was complete).
 */
export const AiOrganiseReply = z.object({
  scope: AiOrganiseScope,
  part: z.number().int().positive(),
  parts: z.number().int().positive(),
  suggestions: z.array(z.object({ kind: SuggestionKind, id: Id })),
  dropped: z.partialRecord(SuggestionDropReason, z.number().int().positive()),
  covered: z.number().int().nonnegative(),
});
export type AiOrganiseReply = z.infer<typeof AiOrganiseReply>;

// ----- organising runs (ADR-0021 §9) ------------------------------------------------------------------------------------
// Under `once` and `standing`, organising is always a run: a background job (`ai.organise_run`) over a list of sources
// fixed when it starts, one request at a time, within the caps and the run's consent. Only a person starts one; nothing
// starts one by itself. Its progress and each source's outcome are read from `GET /v1/jobs/:id` (`result`), and
// `POST /v1/jobs/:id/cancel` stops it and withdraws the run's own approval.

/** The job kind of an organising run. */
export const ORGANISE_RUN_JOB_KIND = 'ai.organise_run';
/** ADR-0021 §9: the most sources one run organises (default, owner to confirm); a longer list takes the first ones still to do. */
export const ORGANISE_RUN_MAX_SOURCES = 200;
/** The most source ids one request may list (a selection in Files and folders). */
export const ORGANISE_RUN_MAX_LISTED = 1000;
/** The most sources a list given by `from` is read to: its newest 10,000 (a batch's first 10,000 items). */
export const ORGANISE_FROM_MAX_SOURCES = 10_000;

/**
 * Where a run's list comes from, when not listed: a folder and every folder below it, a project (everything filed in it,
 * its folders included), a saved view of Files and folders (`unfiled` is "Not in a folder yet"), or the items an import
 * batch brought in. Newest first, as Files and folders lists them; a batch in its own order. Read to
 * ORGANISE_FROM_MAX_SOURCES: the newest 10,000 sources (a batch's first 10,000 items).
 */
export const OrganiseRunFrom = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('folder'), id: Id }),
  z.object({ kind: z.literal('project'), id: Id }),
  z.object({ kind: z.literal('view'), view: BrowseView }),
  z.object({ kind: z.literal('import_batch'), id: Id }),
]);
export type OrganiseRunFrom = z.infer<typeof OrganiseRunFrom>;

/**
 * `POST /v1/ai/organise/runs` (`ai_execute`, with an Idempotency-Key): either `sources` or `from`. Without `consentId`
 * the run gets its own approval (a `once` consent whose subject is the run): `ceilingUsd` defaults to the run's upper
 * estimate rounded up to the cent, `expiresAt` to 24 hours. With `consentId` the run uses the caller's own `standing`
 * approval, or a `once` approval of its one source; each must name `organise` at the run's tier. `provider` defaults to
 * the consent's, then the default provider; `tier` to organising's own (`small`); `scope` to `new`.
 */
export const OrganiseRunRequest = z.object({
  sources: z.array(Id).min(1).max(ORGANISE_RUN_MAX_LISTED).optional(),
  from: OrganiseRunFrom.optional(),
  provider: AiProvider.optional(),
  tier: AiTier.optional(),
  scope: AiOrganiseScope.default('new'),
  ceilingUsd: z.number().min(0.01).max(AI_CONSENT_MAX_CEILING_USD).refine(wholeCents, 'ceilingUsd has at most two decimals (whole cents)').optional(),
  expiresAt: IsoTime.optional(),
  consentId: Id.optional(),
}).superRefine((value, ctx) => {
  if ((value.sources === undefined) === (value.from === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['sources'], message: 'Give either sources or from' });
  }
  if (value.consentId !== undefined && (value.ceilingUsd !== undefined || value.expiresAt !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['consentId'], message: 'ceilingUsd and expiresAt are for the run’s own approval; leave them out with consentId' });
  }
});
export type OrganiseRunRequest = z.infer<typeof OrganiseRunRequest>;

/**
 * `202` of `POST /v1/ai/organise/runs`: the job, the consent it sends under (`runApproval` when the request gave the run
 * its own), and the list fixed now: `sourceIds` (at most 200), the never-send sources left out (`neverSend`, the first
 * 1,000 ids in `neverSendSourceIds`), those with nothing to send (`nothingNew`: everything organised before under `new`,
 * or no text), and those still to do beyond the first 200 (`remaining`). `requests` and `estimatedCostUsd`: the requests
 * the list needs now and the sum of their upper estimates, each reserved in turn as it is sent.
 */
export const OrganiseRunStarted = z.object({
  jobId: Id,
  consentId: Id,
  runApproval: z.boolean(),
  provider: AiProvider,
  tier: AiTier,
  model: z.string(),
  scope: AiOrganiseScope,
  sourceIds: z.array(Id).min(1).max(ORGANISE_RUN_MAX_SOURCES),
  neverSend: z.number().int().nonnegative(),
  neverSendSourceIds: z.array(Id).max(ORGANISE_RUN_MAX_LISTED),
  nothingNew: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  requests: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
  /** The consent's ceiling and end (for the run's own approval, as just given). */
  ceilingUsd: z.number().positive().nullable(),
  expiresAt: IsoTime,
});
export type OrganiseRunStarted = z.infer<typeof OrganiseRunStarted>;

/**
 * `POST /v1/ai/organise/estimate` (`ai_execute`, AI on), the same body as starting a run: what that run would fix and
 * reserve now, without starting anything (no job, no approval, no preview, nothing sent). A run's approval form shows it
 * (ADR-0021 §8, §10): the list and what is left out, the requests and their upper estimate, the vocabulary's counts (the
 * same for every source of the workspace: sent, left out by the limits, withheld as never send), and the ceiling and end
 * the run's own approval would get by default (the estimate rounded up to the cent, 24 hours), or those of the consent
 * named. The same refusals as starting the run.
 */
export const OrganiseRunEstimate = OrganiseRunStarted.omit({ jobId: true, consentId: true, runApproval: true }).extend({
  vocabulary: AiOrganisePreview.shape.vocabulary,
});
export type OrganiseRunEstimate = z.infer<typeof OrganiseRunEstimate>;

/** What organising cost over a period, from the ledger (ADR-0021 §8). */
export const AiOrganiseCost = z.object({
  /** The sources sent for organising, each counted once, among those still held. */
  sources: z.number().int().nonnegative(),
  /** Their organising calls. */
  requests: z.number().int().nonnegative(),
  /** What those calls cost: settled from reported usage, else (in progress, or no usage reported) their upper estimate. */
  costUsd: z.number().nonnegative(),
  /** The part of `costUsd` that is an estimate. */
  estimatedUsd: z.number().nonnegative(),
  /** `costUsd` per 100 sources organised; null without one. */
  per100Usd: z.number().nonnegative().nullable(),
  /** Calls for sources deleted since: they cannot be counted per source, so they are left out of the figures above. */
  deletedSources: z.object({ requests: z.number().int().nonnegative(), costUsd: z.number().nonnegative() }),
});
export type AiOrganiseCost = z.infer<typeof AiOrganiseCost>;

/**
 * `GET /v1/ai/organise/cost` (`read`; answers with AI off too): ADR-0015's AI cost target, the cost of organising per 100
 * conversations organised, from the ledger (`ai_usage` with the task `organise`), counted per source sent, for the last
 * 30 days (from `last30Days.from` until `asOf`) and since the start. An earlier answer used again costs nothing and adds
 * no ledger row, so it is not counted.
 */
export const AiOrganiseCostResponse = z.object({
  asOf: IsoTime,
  last30Days: AiOrganiseCost.extend({ from: IsoTime }),
  sinceStart: AiOrganiseCost,
});
export type AiOrganiseCostResponse = z.infer<typeof AiOrganiseCostResponse>;

/**
 * ADR-0021 §9, a source in a run: `sent`; `reused` (every request used an earlier answer and cost nothing); `nothing_new`;
 * `never_send` (marked never send to AI since the run started: skipped, never sent); `failed` (a provider error, or a
 * malformed or truncated answer, for at least one request: that request created nothing and its passages stay new);
 * `not_sent` (not reached yet, or the run stopped first).
 */
export const OrganiseRunSourceOutcome = z.enum(['sent', 'reused', 'nothing_new', 'never_send', 'failed', 'not_sent']);
export type OrganiseRunSourceOutcome = z.infer<typeof OrganiseRunSourceOutcome>;

/**
 * Why a run ended: it went through its list (`finished`), or it stopped at a cap (`cap_reached`), at its consent's ceiling
 * (`ceiling`), because the consent was withdrawn (`withdrawn`) or expired (`expired`), the provider had no credit left
 * (`out_of_credit`), it was cancelled (`cancelled`), the consent no longer covered it (`out_of_scope`: the tier's model or
 * the prices changed), or AI, the provider or the tier could no longer be used (`unavailable`). Null while it runs.
 */
export const OrganiseRunStop = z.enum([
  'finished', 'cap_reached', 'ceiling', 'withdrawn', 'expired', 'out_of_credit', 'cancelled', 'out_of_scope', 'unavailable',
]);
export type OrganiseRunStop = z.infer<typeof OrganiseRunStop>;

/**
 * One request of a run: its part, its preview (`GET /v1/ai/sent/:previewId` shows what was sent), `sent` or `reused`, or
 * `sent_before` when the job was taken over after a restart and found the part already claimed (never sent twice; its
 * outcome and cost from the ledger), the provider's outcome, its cost, and what its answer stored.
 */
export const OrganiseRunRequestResult = z.object({
  part: z.number().int().positive(),
  previewId: Id,
  status: z.enum(['sent', 'reused', 'sent_before']),
  outcome: AiOutcome.nullable(),
  costUsd: z.number().nonnegative(),
  suggestions: z.number().int().nonnegative(),
  dropped: z.partialRecord(SuggestionDropReason, z.number().int().positive()),
  covered: z.number().int().nonnegative(),
});
export type OrganiseRunRequestResult = z.infer<typeof OrganiseRunRequestResult>;

export const OrganiseRunSource = z.object({
  sourceId: Id,
  outcome: OrganiseRunSourceOutcome,
  /** For `failed`, the error code or the provider's outcome; null otherwise. */
  reason: z.string().nullable(),
  /** The parts its passages were cut into when it was reached; 0 before. */
  parts: z.number().int().nonnegative(),
  requests: z.array(OrganiseRunRequestResult),
  costUsd: z.number().nonnegative(),
});
export type OrganiseRunSource = z.infer<typeof OrganiseRunSource>;

/**
 * `JobView.result` of an `ai.organise_run` job, kept up to date after every request while it runs (a page shows its
 * progress with it) and final once it has ended. `costUsd` is the run's total; `reusedSources` how many sources used an
 * earlier answer and cost nothing; `stopDetails` the refusal that stopped it (for a cap, its `period`).
 */
export const OrganiseRunResult = z.object({
  v: z.literal(1),
  consentId: Id,
  runApproval: z.boolean(),
  provider: AiProvider,
  tier: AiTier,
  model: z.string(),
  scope: AiOrganiseScope,
  stop: OrganiseRunStop.nullable(),
  stopDetails: z.record(z.string(), z.unknown()).nullable(),
  sources: z.array(OrganiseRunSource),
  neverSendAtStart: z.number().int().nonnegative(),
  counts: z.record(OrganiseRunSourceOutcome, z.number().int().nonnegative()),
  requests: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  reusedSources: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative(),
});
export type OrganiseRunResult = z.infer<typeof OrganiseRunResult>;

/** `folder:<id>`, `project:<id>`, `import_batch:<id>` or `view:<code>` as an OrganiseRunFrom to check; anything else unchanged, to fail. */
function fromWords(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const at = value.indexOf(':');
  if (at < 0) return value;
  const kind = value.slice(0, at);
  const rest = value.slice(at + 1);
  return kind === 'view' ? { kind, view: rest } : { kind, id: rest };
}

/**
 * What `GET /v1/ai/organise/pending` counts: a list as a run takes it (OrganiseRunFrom), or one source (`source`), for
 * the count the Reader shows next to its own "Suggest labels and folders". A run takes one source by its id
 * (`OrganiseRunRequest.sources`), so `source` is for the count only: a run's `from` does not take it.
 */
export const OrganisePendingFrom = z.discriminatedUnion('kind', [
  ...OrganiseRunFrom.options,
  z.object({ kind: z.literal('source'), id: Id }),
]);
export type OrganisePendingFrom = z.infer<typeof OrganisePendingFrom>;

/**
 * The query of `GET /v1/ai/organise/pending`: `from` (OrganisePendingFrom), written as a page's address writes it:
 * `folder:<id>`, `project:<id>`, `import_batch:<id>`, `view:<code>` or `source:<id>`. Without it, the whole workspace.
 */
export const OrganisePendingQuery = z.object({
  from: z.preprocess(fromWords, OrganisePendingFrom).optional(),
});
export type OrganisePendingQuery = z.infer<typeof OrganisePendingQuery>;

/**
 * `GET /v1/ai/organise/pending` (`read`; answers with AI off too): how many sources of the list, or of the whole workspace,
 * a person could still ask AI to organise (ADR-0021 §2, §3), for the count ADR-0021 §2 puts next to "Suggest labels and
 * folders" on Start, the review queue and Files and folders; for one source (the Reader), whether it is still to do. The same reading as a run's list under `scope` `new`:
 * `sources`, those with passages not organised yet (a current revision with a passage no earlier organising request of
 * that source covered, or one not indexed yet), never-send ones left out; `neverSend`, the never-send sources left out, a
 * number only; and `nothingNew`, those with nothing new (everything organised before, or no text). A list is read as a
 * run reads it, to its newest ORGANISE_FROM_MAX_SOURCES (a batch's first 10,000 items), so the three add up to at most
 * 10,000; `limited` is true when the list goes on past them (the sources past them are not counted, as a run does not
 * take them), and always false for the whole workspace. Counts only: no id, title or name, and nothing is sent, created
 * or audited.
 */
export const OrganisePending = z.object({
  sources: z.number().int().nonnegative(),
  neverSend: z.number().int().nonnegative(),
  nothingNew: z.number().int().nonnegative(),
  limited: z.boolean(),
});
export type OrganisePending = z.infer<typeof OrganisePending>;

// ----- typed links between sources (ADR-0015 §6, recognition level 7) ----------------------------
// A person with authority links (confirmed); an owner token or recognition suggests. Only a person with authority
// confirms or rejects; a rejected suggestion does not come back. Links never merge, change or delete a source.

export const LinkKind = z.enum(['same_as', 'replaces', 'supports', 'contradicts', 'mentions', 'comes_from']);
export type LinkKind = z.infer<typeof LinkKind>;
export const LinkMadeBy = z.enum(['person', 'agent', 'recognition', 'ai']);
export type LinkMadeBy = z.infer<typeof LinkMadeBy>;
export const LinkView = z.object({
  id: Id,
  kind: LinkKind,
  fromSource: z.object({ id: Id, title: z.string() }),
  toSource: z.object({ id: Id, title: z.string() }),
  madeBy: LinkMadeBy,
  madeByActorId: Id,
  state: z.enum(['suggested', 'confirmed', 'rejected']),
  /** Why recognition suggested it: `{ level, identifiers? }`. */
  basis: z.record(z.string(), z.unknown()),
  note: z.string(),
  createdAt: IsoTime,
  decidedAt: IsoTime.nullable(),
});
export type LinkView = z.infer<typeof LinkView>;
/** `same_as` has no direction; every other kind reads "from … to …" (the from-source replaces, supports … the to-source). */
export const CreateLinkRequest = z.object({
  fromSourceId: Id,
  toSourceId: Id,
  kind: LinkKind,
  note: z.string().max(2000).default(''),
}).refine(l => l.fromSourceId !== l.toSourceId, { message: 'A source does not link to itself', path: ['toSourceId'] });
export const DecideLinkRequest = z.object({ state: z.enum(['confirmed', 'rejected']) });
export const ListLinksQuery = z.object({ state: z.enum(['suggested', 'confirmed', 'rejected']).optional() });
/**
 * `GET /v1/links?sourceIds=`: the links of several sources in one call (a project's Connections), each link once,
 * newest first, both ways, as `GET /v1/sources/:id/links` gives them for each. At most 200 sources; unknown ids are
 * left out. In AI context, never-send sources are left out and so are links to them, counted in X-POII-Withheld.
 */
export const ListLinksForSourcesQuery = z.object({
  sourceIds: IdList,
  state: z.enum(['suggested', 'confirmed', 'rejected']).optional(),
});

// ADR-0016 slice 1: people, roles and invitations ----------------------------------------------------
// The owner invites one more person by a one-time link (7 days, used once, revocable; only its SHA-256 is stored) as an
// approver or a viewer, and can remove them; removal takes effect on their next request. docs/api.md, People.

/** The roles an invitation can give. The owner is never invited. */
export const InvitableRole = z.enum(['approver', 'viewer']);
export type InvitableRole = z.infer<typeof InvitableRole>;

// ADR-0022: the approver's own AI allowance, off by default. The owner allows an approver to use AI, within the
// approver's own daily cap per provider, and may allow the top tier; the workspace's caps apply too, and the first
// reached stops. docs/api.md, "People and invitations".

/** `on`: the approver may send to AI within their own daily caps; `off`: never set, or taken away. */
export const AiAllowanceState = z.enum(['on', 'off']);
export type AiAllowanceState = z.infer<typeof AiAllowanceState>;
/** Whose cap a `409 cap_reached` names (`details.scope`): the workspace's (per provider) or the person's own daily cap. */
export const AiCapScope = z.enum(['workspace', 'person']);
export type AiCapScope = z.infer<typeof AiCapScope>;
/** The daily cap the allowance form fills in for each provider the first time, in USD (default, owner to confirm). */
export const AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD = 1;

/** One provider's part of an allowance: the person's own daily cap, and their own figures for today (UTC). */
export const AiAllowanceProviderDay = z.object({
  provider: AiProvider,
  /** 0 means nothing can be sent to this provider. */
  dailyCapUsd: z.number().nonnegative(),
  spentUsd: z.number().nonnegative(),
  reservedUsd: z.number().nonnegative(),
  remainingUsd: z.number().nonnegative(),
  calls: z.number().int().nonnegative(),
});
export type AiAllowanceProviderDay = z.infer<typeof AiAllowanceProviderDay>;

/** An approver's AI allowance, as the owner (`GET /v1/people`) and the approver themself (`GET /v1/ai/allowance`) see it. */
export const AiAllowanceView = z.object({
  actorId: Id,
  state: AiAllowanceState,
  topTierAllowed: z.boolean(),
  /** When it was last turned on; null when it never was. */
  allowedAt: IsoTime.nullable(),
  /** When it was last changed (turned on, changed or taken away), and by whom; null when it never was. */
  changedAt: IsoTime.nullable(),
  changedByActorId: Id.nullable(),
  /** Every provider, in the order of `aiProviders`. */
  providers: z.array(AiAllowanceProviderDay),
  /** The UTC day the figures are for, and when the daily caps start again. */
  day: z.string(),
  dayResetsAt: IsoTime,
});
export type AiAllowanceView = z.infer<typeof AiAllowanceView>;

/**
 * `PUT /v1/people/:actorId/ai-allowance` (`manage_people` and `manage_caps`): turns the allowance on, or changes it.
 * Each daily cap is whole cents from 0 to AI_CAP_MAX_USD.daily. `currentPassword` is the owner's password, entered
 * again; it is checked and never stored, logged or audited.
 */
export const AiAllowanceSetRequest = z.strictObject({
  dailyCapUsd: z.strictObject({
    anthropic: z.number().nonnegative().max(AI_CAP_MAX_USD.daily).refine(wholeCents, 'at most two decimals (whole cents)'),
    openai: z.number().nonnegative().max(AI_CAP_MAX_USD.daily).refine(wholeCents, 'at most two decimals (whole cents)'),
  }),
  topTierAllowed: z.boolean(),
  currentPassword: z.string().min(1).max(128),
});
export type AiAllowanceSetRequest = z.infer<typeof AiAllowanceSetRequest>;

/** `GET /v1/ai/allowance`: the caller's own; null for anyone whose AI does not come from an allowance (owner, viewer, token). */
export const MyAiAllowanceResponse = z.object({ allowance: AiAllowanceView.nullable() });
export type MyAiAllowanceResponse = z.infer<typeof MyAiAllowanceResponse>;

export const MemberView = z.object({
  actorId: Id,
  displayName: z.string(),
  role: MemberRole,
  /** Who created the invitation this person accepted; null for the owner. */
  invitedByActorId: Id.nullable(),
  joinedAt: IsoTime,
  /** When the person was removed; the membership is kept for history. */
  removedAt: IsoTime.nullable(),
  /** ADR-0022: an approver's AI allowance (on or off); null for the owner, a viewer and anyone removed. */
  aiAllowance: AiAllowanceView.nullable(),
});
export type MemberView = z.infer<typeof MemberView>;

export const InvitationView = z.object({
  id: Id,
  role: InvitableRole,
  createdAt: IsoTime,
  expiresAt: IsoTime,
  createdByActorId: Id,
});
export type InvitationView = z.infer<typeof InvitationView>;

/** `GET /v1/people` (capability `manage_people`): every member, removed ones too, and the invitations still open. */
export const PeopleResponse = z.object({ members: z.array(MemberView), invitations: z.array(InvitationView) });
export type PeopleResponse = z.infer<typeof PeopleResponse>;

export const CreateInvitationRequest = z.strictObject({ role: InvitableRole });
export type CreateInvitationRequest = z.infer<typeof CreateInvitationRequest>;

/** The only response that ever holds the link's secret, inside `path` (the web app's invitation page). */
export const CreatedInvitationResponse = z.object({ invitation: InvitationView, path: z.string() });
export type CreatedInvitationResponse = z.infer<typeof CreatedInvitationResponse>;

/** `GET /v1/invitations/:secret`: what a valid link gives, and until when. Nothing about the workspace. */
export const InvitationCheck = z.object({ role: InvitableRole, expiresAt: IsoTime });
export type InvitationCheck = z.infer<typeof InvitationCheck>;

/** The owner's rules: a login of 3 to 30 letters, digits, _ or . (case-insensitive), a password of 12 to 128 characters. */
export const AcceptInvitationRequest = z.strictObject({
  login: z.string().trim().regex(/^[A-Za-z0-9_.]{3,30}$/),
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(200),
});
export type AcceptInvitationRequest = z.infer<typeof AcceptInvitationRequest>;

/** The new person, signed in: the session is in `Set-Cookie`, as after a password sign-in (`signedIn: false` when it could not be). */
export const AcceptInvitationResponse = z.object({ actorId: Id, displayName: z.string(), role: InvitableRole, signedIn: z.boolean() });
export type AcceptInvitationResponse = z.infer<typeof AcceptInvitationResponse>;

// ADR-0016 Amendment 1, part B: team admin ----------------------------------------------------------
// The admin role, changing a role, ending a person's sign-ins and the Team admin page's one call. Off (404) unless
// POII_TEAM_ADMIN_ENABLED=true. docs/api.md, "Team admin".

/** The roles a person can be given after they joined. Never the owner's. */
export const AssignableRole = z.enum(['admin', 'approver', 'viewer']);
export type AssignableRole = z.infer<typeof AssignableRole>;
export const SetMemberRoleRequest = z.strictObject({ role: AssignableRole });
export type SetMemberRoleRequest = z.infer<typeof SetMemberRoleRequest>;
export const SetMemberRoleResponse = z.object({ actorId: Id, role: AssignableRole });
export type SetMemberRoleResponse = z.infer<typeof SetMemberRoleResponse>;
export const EndSessionsResponse = z.object({ sessionsEnded: z.number().int().min(0) });
export type EndSessionsResponse = z.infer<typeof EndSessionsResponse>;

export const TeamQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type TeamQuery = z.infer<typeof TeamQuery>;
export const TeamMemberView = z.object({
  actorId: Id,
  displayName: z.string(),
  role: MemberRole,
  joinedAt: IsoTime,
  /** Browsers signed in now, and when the newest of them signed in. */
  sessions: z.number().int().min(0),
  lastSignInAt: IsoTime.nullable(),
  /** The ways this person can sign in. */
  password: z.boolean(),
  accessLobby: z.boolean(),
  /** Whether the caller may change this person's role and end their sign-ins. */
  manageable: z.boolean(),
});
export type TeamMemberView = z.infer<typeof TeamMemberView>;
/** `GET /v1/team` (`manage_roles`): the people who are in, how they sign in, and what is switched on. */
export const TeamResponse = z.object({
  members: z.array(TeamMemberView),
  total: z.number().int().min(0),
  openInvitations: z.number().int().min(0),
  features: z.object({ passwordSignIn: z.boolean(), accessLobby: z.boolean(), teamSignIn: z.boolean(), auditLog: z.boolean(), connector: z.boolean(), ai: z.boolean() }),
});
export type TeamResponse = z.infer<typeof TeamResponse>;

// ADR-0016 §4: the audit log -------------------------------------------------------------------------
// Who did what and when, read from the append-only audit_event table. Off (404) unless POII_AUDIT_LOG_ENABLED=true;
// capability `view_audit`. docs/api.md, "Audit log".

/**
 * What an event is about: `access` (sign-in, people, roles, invitations, tokens, connectors), `ai` (what was sent, caps,
 * consents), `out` (what left POII: exports, share links, backups and restores, exports of this log), `content`
 * (everything else: sources, records, labels, filing, jobs).
 */
export const AuditArea = z.enum(['access', 'ai', 'out', 'content']);
export type AuditArea = z.infer<typeof AuditArea>;

const AuditFilter = z.object({
  /** From this moment on. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Up to, and not including, this moment. */
  to: z.iso.datetime({ offset: true }).optional(),
  area: AuditArea.optional(),
  /** Only what this actor did. */
  actorId: Id.optional(),
});
export const AuditListQuery = AuditFilter.extend({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** `nextCursor` of the page before. */
  cursor: z.string().max(200).optional(),
}).strict();
export type AuditListQuery = z.infer<typeof AuditListQuery>;
export const AuditExportQuery = AuditFilter.extend({ format: z.enum(['csv', 'jsonl']).default('csv') }).strict();
export type AuditExportQuery = z.infer<typeof AuditExportQuery>;

export const AuditEventView = z.object({
  id: Id,
  at: IsoTime,
  /** Null when POII did it itself, or nobody was signed in (a refused sign-in). */
  actorId: Id.nullable(),
  actorDisplayName: z.string().nullable(),
  /** For example `member.removed`. */
  action: z.string(),
  targetType: z.string(),
  targetId: Id.nullable(),
  /** The event's details as JSON text, at most 300 characters; `detailsCut` when there is more (the export has it all). */
  details: z.string(),
  detailsCut: z.boolean(),
});
export type AuditEventView = z.infer<typeof AuditEventView>;
/** `GET /v1/audit`: newest first. */
export const AuditListResponse = z.object({ events: z.array(AuditEventView), nextCursor: z.string().nullable() });
export type AuditListResponse = z.infer<typeof AuditListResponse>;

// ADR-0016 slice 2: read-only share links -----------------------------------------------------------
// The owner shares one item by a link: a conversation with its marks, a record's story, the current picture, or a
// stored context pack (ADR-0016 §6, ADR-0015 §9). A link expires (30 days by default), can be revoked, leaves out
// never-send material unless the owner includes it for that link, and logs every view with a coarse client class.
// Only the SHA-256 of its secret is stored. docs/api.md, "Share links".

export const ShareLinkKind = z.enum(['conversation', 'story', 'picture', 'context_pack']);
export type ShareLinkKind = z.infer<typeof ShareLinkKind>;
/** `active` until it expires or is revoked; a revoked link stays `revoked` after its expiry too. */
export const ShareLinkState = z.enum(['active', 'expired', 'revoked']);
export type ShareLinkState = z.infer<typeof ShareLinkState>;
/** A coarse description of who opened a link, from the visitor's user agent; the user agent itself is never stored. */
export const ShareViewerClient = z.enum(['browser_desktop', 'browser_mobile', 'bot', 'other']);
export type ShareViewerClient = z.infer<typeof ShareViewerClient>;

/** Default lifetime of a link, and the longest one that can be chosen. */
export const SHARE_LINK_DEFAULT_DAYS = 30;
export const SHARE_LINK_MAX_DAYS = 365;
/**
 * The header the web app sends with a shared page's read: the visitor's user agent, which the API reduces to a
 * `ShareViewerClient` and then drops. Without it the request's own `User-Agent` is used.
 */
export const SHARE_VIEWER_AGENT_HEADER = 'x-poii-viewer-agent';

/** A link as its owner sees it. Never its secret. */
export const ShareLinkView = z.object({
  id: Id,
  kind: ShareLinkKind,
  /** The source (`conversation`), record (`story`) or export run (`context_pack`); null for `picture`. */
  targetId: Id.nullable(),
  /** `picture` only: the project the picture is limited to; null for the whole workspace. */
  projectId: Id.nullable(),
  /**
   * What the item is called now, so the owner can tell links apart: the source's title (`conversation`), the record's
   * title (`story`), or the project's name (`picture` of one project). Null for the whole picture, for a context pack
   * (named by `targetMadeAt`), and when the item is gone.
   */
  targetTitle: z.string().nullable(),
  /** `context_pack` only: when the pack was made. Null otherwise, and when the export is gone. */
  targetMadeAt: IsoTime.nullable(),
  /** The item is no longer in POII (it was deleted), so the link answers 410 `share_link_target_gone`. */
  targetGone: z.boolean(),
  includeNeverSend: z.boolean(),
  state: ShareLinkState,
  createdAt: IsoTime,
  createdByActorId: Id,
  expiresAt: IsoTime,
  revokedAt: IsoTime.nullable(),
  revokedByActorId: Id.nullable(),
  viewCount: z.number().int().nonnegative(),
  lastViewedAt: IsoTime.nullable(),
});
export type ShareLinkView = z.infer<typeof ShareLinkView>;

/**
 * `POST /v1/share-links` (capability `share`; `includeNeverSend: true` also needs `delete`). `targetId` is required for
 * every kind but `picture`, which takes none; `projectId` is for `picture` only. `expiresAt` defaults to 30 days from
 * now and must be in the future and at most 365 days ahead.
 */
export const CreateShareLinkRequest = z.strictObject({
  kind: ShareLinkKind,
  targetId: Id.optional(),
  projectId: Id.optional(),
  expiresAt: IsoTime.optional(),
  includeNeverSend: z.boolean().default(false),
}).superRefine((value, ctx) => {
  if (value.kind === 'picture' && value.targetId !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['targetId'], message: 'A picture link takes no targetId (use projectId to limit it to a project)' });
  }
  if (value.kind !== 'picture' && value.targetId === undefined) {
    ctx.addIssue({ code: 'custom', path: ['targetId'], message: `A ${value.kind} link needs a targetId` });
  }
  if (value.kind !== 'picture' && value.projectId !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['projectId'], message: 'Only a picture link takes a projectId' });
  }
});
export type CreateShareLinkRequest = z.infer<typeof CreateShareLinkRequest>;

/** The only response that ever holds the link's secret, inside `path` (the web app's shared page, `/s/<secret>`). */
export const CreatedShareLinkResponse = z.object({ link: ShareLinkView, path: z.string() });
export type CreatedShareLinkResponse = z.infer<typeof CreatedShareLinkResponse>;

/** `GET /v1/share-links?kind=&targetId=`: the workspace's links, newest first. */
export const ListShareLinksQuery = z.object({ kind: ShareLinkKind.optional(), targetId: Id.optional() });
export type ListShareLinksQuery = z.infer<typeof ListShareLinksQuery>;

/** `GET /v1/share-links/:id/views?limit=`: the newest views first (`limit` 1–500, default 100). */
export const ShareLinkViewsQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });
export const ShareViewEntry = z.object({ viewedAt: IsoTime, client: ShareViewerClient });
export type ShareViewEntry = z.infer<typeof ShareViewEntry>;

// What a shared page receives (`GET /v1/shared/:secret`, public). Only what the page shows: no workspace name, no actor
// ids (people appear by display name), no ids of sources, revisions, evidence or projects, no tokens. Who said
// something (attribution) stays apart from who confirmed it (approval), as in every other view.

/** A record as a shared page shows it. */
export const SharedRecord = z.object({
  kind: RecordKind,
  title: z.string(),
  reviewState: ReviewState,
  lifecycleStatus: LifecycleStatus,
  statedRole: StatedRole,
  statementMode: StatementMode,
  statedByDisplayName: z.string().nullable(),
  recordedAt: IsoTime,
  effectiveAt: IsoTime.nullable(),
  effectiveAtStatus: TimeStatus,
  observedAt: IsoTime.nullable(),
  observedAtStatus: TimeStatus,
});
export type SharedRecord = z.infer<typeof SharedRecord>;

export const SharedApproval = z.object({
  approvedByDisplayName: z.string(),
  authority: Authority,
  approvedAt: IsoTime,
  note: z.string().nullable(),
});
export type SharedApproval = z.infer<typeof SharedApproval>;

/** A quoted passage: the text as it was quoted, where it sits, and whether it is still found there. */
export const SharedEvidence = z.object({
  sourceTitle: z.string().nullable(),
  revisionNo: z.number().int().nullable(),
  role: EvidenceRole,
  anchorResult: AnchorResult,
  /** False when the source was deleted; `excerpt` then says so instead of quoting it. */
  available: z.boolean(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  /**
   * ADR-0025 §3, §7: in a file that is not text, where the passage lies (page, sheet and cells, slide or its notes,
   * paragraph under its heading), as its locator names it; absent for a text source. Shown only with the passage: a
   * never-send source's evidence is left out with it unless the link includes never-send material.
   */
  place: Place.optional(),
  excerpt: z.string(),
});
export type SharedEvidence = z.infer<typeof SharedEvidence>;

const SharedCommon = {
  expiresAt: IsoTime,
  /** Records left out because they are derived from never-send material (only when the link does not include it). */
  withheld: z.number().int().nonnegative(),
};

/** A confirmed record quoting the conversation, with its passages in the revision shown. */
export const SharedMark = z.object({
  record: SharedRecord.extend({ body: z.string() }),
  approval: SharedApproval.nullable(),
  spans: z.array(z.object({
    startChar: z.number().int().nonnegative(),
    endChar: z.number().int().nonnegative(),
    /** ADR-0025 §3, §7: in a file that is not text, where the passage lies, as its locator names it; absent for a text source. */
    place: Place.optional(),
    anchorResult: AnchorResult,
    role: EvidenceRole,
  })),
});
export type SharedMark = z.infer<typeof SharedMark>;

export const SharedConversation = z.object({
  kind: z.literal('conversation'),
  ...SharedCommon,
  source: z.object({ title: z.string(), kind: z.string(), mediaType: z.string(), createdAt: IsoTime }),
  /** The current revision, laid out as `GET /v1/sources/:id/reading` lays it out. */
  revision: z.object({ revisionNo: z.number().int().positive(), createdAt: IsoTime, contentText: z.string() }),
  layout: ReadingLayout,
  /** Confirmed records only (candidates are left out), ordered by their first passage. */
  marks: z.array(SharedMark),
  /**
   * ADR-0025 §4 and §7: the map of a file that is not text, as `ReadingView.parts` gives it, so a guest reads its text
   * under the headings of its pages, sheets and slides, as the Reader shows it. The map is the places of the text and
   * nothing more: nothing of the original (its name, size or hash) and nothing of how it was read goes through a link.
   * Absent for a source that is not a file.
   */
  parts: z.array(ReadingPart).optional(),
});

export const SharedStory = z.object({
  kind: z.literal('story'),
  ...SharedCommon,
  record: SharedRecord.extend({
    body: z.string(),
    timeConflicts: z.array(z.object({ value: IsoTime.nullable(), note: z.string().optional() })).nullable(),
    rejectedAt: IsoTime.nullable(),
    rejectionReason: z.string().nullable(),
  }),
  evidence: z.array(SharedEvidence),
  approvals: z.array(SharedApproval),
  versions: z.array(z.object({
    versionNo: z.number().int().positive(),
    changeKind: z.enum(['create', 'edit', 'confirm', 'reject', 'supersede', 'status', 'evidence']),
    changedByDisplayName: z.string(),
    changedAt: IsoTime,
    note: z.string().nullable(),
  })),
  /** The records it replaced, nearest first. */
  replaced: z.array(SharedRecord),
  /** The confirmed records that replaced it, nearest first. */
  replacedBy: z.array(SharedRecord),
});

export const SharedDecision = z.object({
  record: SharedRecord,
  approval: SharedApproval,
  /** Titles of the records this decision replaced, nearest first. */
  replaced: z.array(z.object({ title: z.string(), approvedAt: IsoTime.nullable() })),
  primaryEvidence: SharedEvidence.nullable(),
  staleness: z.object({ lastObservedAt: IsoTime.nullable(), label: z.enum(['observed', 'stale', 'unknown']) }),
});
export type SharedDecision = z.infer<typeof SharedDecision>;

export const SharedPicture = z.object({
  kind: z.literal('picture'),
  ...SharedCommon,
  /** The project the link is limited to, by name; null for the whole workspace. */
  project: z.object({ name: z.string() }).nullable(),
  /** The current decisions, computed when the page is read (the rule of `GET /v1/decisions/current`). */
  decisions: z.array(SharedDecision),
  /** Confirmed questions still open (the rule of `GET /v1/questions/open`, without suggestions), newest first. */
  openQuestions: z.array(SharedRecord),
});

export const SharedContextPack = z.object({
  kind: z.literal('context_pack'),
  ...SharedCommon,
  /** The stored pack as `GET /v1/exports/:id` returns it, without actor ids. */
  pack: ContextPackResponse,
});

/** `GET /v1/shared/:secret`: one item, all a shared page needs. */
export const SharedItem = z.discriminatedUnion('kind', [SharedConversation, SharedStory, SharedPicture, SharedContextPack]);
export type SharedItem = z.infer<typeof SharedItem>;

// ADR-0015 §13 connector (step 8, first slice) ------------------------------------------------------
// POII as an OAuth 2.1 authorisation server for its MCP endpoint, so an assistant such as Claude or ChatGPT can read
// POII on a person's behalf after that person allowed it. Off unless POII_CONNECTOR_ENABLED=true; then every route below
// exists, otherwise each answers 404. The OAuth endpoints themselves are Better Auth's (errors `{ error,
// error_description }` as RFC 6749 says); these are POII's own around them. docs/api.md, "Connector (ADR-0015 §13)".

/** What a connector may do: read, and later propose. Never confirm, reject, delete or manage anything. */
export const ConnectorScope = z.enum(['read', 'propose']);
export type ConnectorScope = z.infer<typeof ConnectorScope>;
/** The display name of a connector's assistant actor: the client's name, then this. Its model is "not stated". */
export const CONNECTOR_ASSISTANT_SUFFIX = ', through the connector';
/** The signed authorisation request the web page received, passed back as it came (the page's query string, without `?`). */
const OAuthQuery = z.string().min(1).max(8192);

/** `GET /v1/connector/authorization?oauthQuery=`: what the consent page shows (any signed-in person). */
export const ConnectorAuthorizationQuery = z.object({ oauthQuery: OAuthQuery });
export type ConnectorAuthorizationQuery = z.infer<typeof ConnectorAuthorizationQuery>;
export const ConnectorAuthorizationView = z.object({
  client: z.object({
    clientId: z.string(),
    /** The name the owner gave the client when registering it (or the client's own, with open registration). */
    name: z.string(),
    /** Where the browser goes back to after the decision: the host of the request's redirect URI. */
    redirectHost: z.string(),
  }),
  /** The POII scopes asked for. */
  scopes: z.array(ConnectorScope),
  /** True when the client asked to stay connected (a refresh token, scope `offline_access`). */
  staysConnected: z.boolean(),
  /** Whether this person may allow it (capability `manage_connectors`); anyone signed in may deny. */
  canConnect: z.boolean(),
  /** An active connection of this client for this person exists already; allowing again keeps it and its assistant actor. */
  alreadyConnected: z.boolean(),
});
export type ConnectorAuthorizationView = z.infer<typeof ConnectorAuthorizationView>;

/** `POST /v1/connector/authorization`: allow (capability `manage_connectors`) or deny the request. */
export const ConnectorDecisionRequest = z.strictObject({ oauthQuery: OAuthQuery, decision: z.enum(['allow', 'deny']) });
export type ConnectorDecisionRequest = z.infer<typeof ConnectorDecisionRequest>;
/** Where to send the browser next: the client's redirect URI with a code (allow) or `error=access_denied` (deny). */
export const ConnectorDecisionResponse = z.object({ redirectTo: z.string() });
export type ConnectorDecisionResponse = z.infer<typeof ConnectorDecisionResponse>;

/** A registered client as the owner sees it. Never its secret. */
export const ConnectorClientView = z.object({
  clientId: z.string(),
  name: z.string(),
  redirectUris: z.array(z.string()),
  /** False: a public client (PKCE, no secret). True: it also authenticates with its secret at the token endpoint. */
  confidential: z.boolean(),
  /** `owner`: registered in POII. `open_registration`: registered itself while open registration was on. */
  registeredBy: z.enum(['owner', 'open_registration']),
  disabled: z.boolean(),
  createdAt: IsoTime.nullable(),
});
export type ConnectorClientView = z.infer<typeof ConnectorClientView>;

/**
 * `POST /v1/connector/clients` (capability `manage_connectors`): register a client. Redirect URIs are exact: all https
 * (a web client such as `https://claude.ai/api/mcp/auth_callback`) or all http on a loopback address (a client on this
 * computer; any port matches). `confidential: true` returns a secret once.
 */
export const CreateConnectorClientRequest = z.strictObject({
  name: z.string().trim().min(1).max(100),
  redirectUris: z.array(z.url().max(2048)).min(1).max(10),
  confidential: z.boolean().default(false),
});
export type CreateConnectorClientRequest = z.infer<typeof CreateConnectorClientRequest>;
export const CreatedConnectorClientResponse = z.object({
  client: ConnectorClientView,
  /** Shown once, only for a confidential client; POII keeps it encrypted. */
  clientSecret: z.string().nullable(),
});
export type CreatedConnectorClientResponse = z.infer<typeof CreatedConnectorClientResponse>;

export const ConnectorGrantState = z.enum(['active', 'revoked']);
export type ConnectorGrantState = z.infer<typeof ConnectorGrantState>;
/** One connection a person allowed, as the owner sees it (`GET /v1/connector/grants`, newest first). */
export const ConnectorGrantView = z.object({
  id: Id,
  clientId: z.string(),
  clientName: z.string(),
  scopes: z.array(ConnectorScope),
  /** The ai_assistant actor its calls are attributed to ("<client name>, through the connector"). */
  assistantActorId: Id,
  assistantDisplayName: z.string(),
  createdByActorId: Id,
  state: ConnectorGrantState,
  createdAt: IsoTime,
  lastUsedAt: IsoTime.nullable(),
  revokedAt: IsoTime.nullable(),
  revokedByActorId: Id.nullable(),
});
export type ConnectorGrantView = z.infer<typeof ConnectorGrantView>;

// ----- Saving chats from connected tools (ADR-0026 §11) -------------------------------------------
// A chat in a tool the person connected is saved while it happens: each message when it arrives, the readable copy (one
// source of kind `import`, rendered like an imported conversation, every message line quoted with "> ") in revisions
// when the chat settles. Off unless POII_CAPTURE_ENABLED=true; then the routes below exist, otherwise each answers 404.
// `POST /v1/captures/messages` takes a capture token only (scope `capture`); every other route needs a signed-in person
// holding `manage_connectors`. Nothing POII returns to a tool carries saved text: replies hold counts, keys and ids.
// docs/api.md, "Saving chats from connected tools (ADR-0026)".

/**
 * ADR-0026 §3: the scope of a capture token, made only by a capture connection (`POST /v1/captures/connections`), never
 * by `POST /v1/tokens` (which offers `read` and `propose`). It adds messages to chats of its own connection and does
 * nothing else: it reads nothing, creates no other source and proposes nothing (every other route refuses it).
 */
export const CAPTURE_TOKEN_SCOPE = 'capture';
/** The tools a chat can be saved from (§1), in the order they are built. */
export const CaptureTool = z.enum(['claude_code', 'claude', 'chatgpt']);
export type CaptureTool = z.infer<typeof CaptureTool>;
/** How a tool saves (§1): POII's hook on the person's computer, or the assistant's save tool through the connector. */
export const CaptureWay = z.enum(['hook', 'connector']);
export type CaptureWay = z.infer<typeof CaptureWay>;
/** How faithful a saved chat's words are (§1): word for word (the hook), or as the assistant retells them. */
export const CaptureFidelity = z.enum(['exact', 'retold']);
export type CaptureFidelity = z.infer<typeof CaptureFidelity>;
/**
 * Where a saved chat stands: `saving`; `ended` (the tool said it ended; a later message saves it again); `stopped`
 * (its connection stopped saving); `limit` (it reached POII's limit, §9: later messages are only counted); `deleted`
 * (its source was deleted in POII: later messages are only counted, never brought back, §8).
 */
export const CaptureChatState = z.enum(['saving', 'ended', 'stopped', 'limit', 'deleted']);
export type CaptureChatState = z.infer<typeof CaptureChatState>;
/**
 * Why POII did not keep a message's text (§8, §9, §3): `changed` (its key was saved before with other text; the first
 * stays), `too_large` (over the per-message limit: saved as POII's note of its size), `deleted` (its chat was deleted in
 * POII), `alone` (an answer still without its prompt when the chat settled), `limit` (the chat had reached POII's limit).
 */
export const CaptureRefusedReason = z.enum(['changed', 'too_large', 'deleted', 'alone', 'limit']);
export type CaptureRefusedReason = z.infer<typeof CaptureRefusedReason>;
/**
 * Why saving made a chat never-send (§6), when it did: the connection's choice for new chats, the tool's own request
 * (`neverSend: true`; the hook's `aiAllowed: false`), or a message copying a passage of a source marked never send to AI.
 */
export const CaptureNeverSendReason = z.enum(['connection', 'tool', 'passage']);
export type CaptureNeverSendReason = z.infer<typeof CaptureNeverSendReason>;
/**
 * A connection as the screen states it (§5): `waiting` (no message yet), `saving`, or `stopped` (saving switched off,
 * or stopped for good: a hook's token revoked, a connector connection no longer saving).
 */
export const CaptureConnectionState = z.enum(['waiting', 'saving', 'stopped']);
export type CaptureConnectionState = z.infer<typeof CaptureConnectionState>;
/** Who said a message: the person, or the assistant (stated by the connection's assistant actor, §7). */
export const CaptureMessageRole = z.enum(['person', 'assistant']);
export type CaptureMessageRole = z.infer<typeof CaptureMessageRole>;
/**
 * The error codes of saving chats (§11). `capture_off` (403: saving is switched off for this connection, or it stopped),
 * `capture_scope_required` (403: the capture route takes a capture token only), `capture_chat_mismatch` (409: the
 * request names another tool than its connection's, or a chat key of another connection or conversation),
 * `capture_message_changed` (a key saved before arrived with other text: refused and counted per message, reason
 * `changed`; the first stays), `capture_chat_deleted` (409: the chat was deleted in POII; its new messages were dropped
 * and counted), `capture_chat_limit` (409: the chat reached POII's limit; its new messages were counted),
 * `capture_request_too_large` (413: more than 50 messages, 1,000,000 characters or a 2 MB body in one request; nothing of
 * it was saved).
 */
export const CaptureErrorCode = z.enum([
  'capture_off', 'capture_scope_required', 'capture_chat_mismatch', 'capture_message_changed', 'capture_chat_deleted',
  'capture_chat_limit', 'capture_request_too_large',
]);
export type CaptureErrorCode = z.infer<typeof CaptureErrorCode>;

/** §9: the most messages one capture request carries (a constant). */
export const CAPTURE_MAX_MESSAGES_PER_REQUEST = 50;
/** §9: the most characters (UTF-16 code units, as every locator) of message text in one capture request (a constant). */
export const CAPTURE_MAX_REQUEST_CHARS = 1_000_000;
/** §9: the largest request body the capture route reads; a larger one is refused before it is parsed (a constant). */
export const CAPTURE_MAX_BODY_BYTES = 2 * 1024 * 1024;
/** §9 (default, owner to confirm): characters per message (POII_CAPTURE_MAX_MESSAGE_CHARS). A longer one is saved as a note. */
export const CAPTURE_DEFAULT_MAX_MESSAGE_CHARS = 200_000;
/** §9 (default, owner to confirm): characters per saved chat (POII_CAPTURE_MAX_CHAT_CHARS), the hook's limit until now. */
export const CAPTURE_DEFAULT_MAX_CHAT_CHARS = 5_000_000;
/** §9 (default, owner to confirm): capture requests per connection per minute (POII_CAPTURE_RATE_LIMIT_PER_MINUTE). */
export const CAPTURE_DEFAULT_RATE_LIMIT_PER_MINUTE = 120;
/** §9: messages waiting to settle before a revision is written at once (a constant). */
export const CAPTURE_MAX_WAITING_MESSAGES = 500;
/** §2 (default, owner to confirm; open question 1): a chat with no new message for this long settles. */
export const CAPTURE_QUIET_MINUTES = 10;
/** §2 (default, owner to confirm; open question 1): while messages wait, a revision is written at least this often. */
export const CAPTURE_SETTLE_EVERY_MINUTES = 30;

/** The tool's own key of a message: the hook's `<prompt_id>/prompt` and `<prompt_id>/answer/<12 hex>`, or a position. */
export const CaptureMessageKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/);
/** The tool's own id of a conversation (Claude Code's `session_id`). */
export const CaptureToolChatId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/);
/** POII's own key of a saved chat, valid only for its connection (`C-4F2A90`). */
export const CaptureChatKey = z.string().regex(/^C-[0-9A-Z]{5,12}$/);
/** A redaction pattern's name as the tool reports it (`aws-access-key`, `project-pattern-1`); never the value it hit. */
const CaptureRedactionName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/);
/**
 * What a tool sends of a chat (ADR-0026 §3, the hook's `capture` setting): the person's prompts, the assistant's answers.
 * With answers only, an answer is kept without its prompt; with prompts only, a prompt without an answer is no gap.
 */
export const CaptureSaves = z.enum(['prompts', 'answers']);
export type CaptureSaves = z.infer<typeof CaptureSaves>;

/** What the tool's own redaction did to a message (§3): how many lines it withheld, and the names of the patterns that hit. */
export const CaptureRedaction = z.strictObject({
  withheldLines: z.number().int().min(0).max(CAPTURE_MAX_REQUEST_CHARS),
  patterns: z.array(CaptureRedactionName).max(50),
});
export type CaptureRedaction = z.infer<typeof CaptureRedaction>;

/**
 * One message of `POST /v1/captures/messages`. `key`: the hook's `<prompt_id>/prompt` and
 * `<prompt_id>/answer/<first 12 hex of the text's sha256>`, or `transcript/<n>/prompt` and `transcript/<n>/answer/<hex>`
 * in the catch-up; an answer pairs with the prompt of its own turn (the key before `/answer/`). `text` is the message
 * after the tool's own redaction (§3: a line that looked like a secret is already replaced by the tool's withheld
 * marker), and `redaction` says what that did. `at`: when the tool saw it (the hook: when it ran). The length limits of
 * §9 are checked after parsing, so that they answer their own codes (the 2 MB body bounds what is parsed).
 */
export const CaptureMessageInput = z.strictObject({
  key: CaptureMessageKey,
  role: CaptureMessageRole,
  text: z.string().max(CAPTURE_MAX_BODY_BYTES),
  at: IsoTime.optional(),
  redaction: CaptureRedaction.optional(),
});
export type CaptureMessageInput = z.infer<typeof CaptureMessageInput>;

/**
 * `POST /v1/captures/messages` (a capture token only, §3 and §11): messages of one chat, in the order the tool sent them.
 * `tool` must be the connection's. `chat`: the tool's id of the conversation (Claude Code's `session_id`). `project`: the
 * project folder's name only, never a path (empty is the same as none). `neverSend: true` (the hook sends it for the
 * opt-in file's `aiAllowed: false`) makes the chat never-send; it only tightens, and `false` changes nothing (§6).
 * `saves`: what the tool sends of this chat (the hook's `capture` setting; both when left out). `ended: true`: the tool
 * says the chat ended (Claude Code's `SessionEnd`); it settles at once, and a later message opens it again. `catchUp:
 * true`: these messages come from the end-of-session check, and each one is nothing new when the chat already holds a
 * message of the same role and text (§8), whatever its key. At most 50 messages and 1,000,000 characters (413
 * capture_request_too_large); `messages: []` only with `ended: true`.
 */
export const CaptureMessagesRequest = z.strictObject({
  tool: CaptureTool,
  chat: CaptureToolChatId,
  project: z.string().max(300).regex(/^[^\p{Cc}]*$/u, 'One line of text, without control characters').optional(),
  hookVersion: z.number().int().min(1).max(1000).optional(),
  neverSend: z.boolean().optional(),
  saves: z.array(CaptureSaves).min(1).max(2).refine(list => new Set(list).size === list.length, 'Each value once').optional(),
  ended: z.boolean().optional(),
  catchUp: z.boolean().optional(),
  messages: z.array(CaptureMessageInput),
}).refine(body => body.messages.length > 0 || body.ended === true, { message: 'Send at least one message, or ended: true', path: ['messages'] });
export type CaptureMessagesRequest = z.infer<typeof CaptureMessagesRequest>;

/** A message whose text POII did not keep, by the tool's key. */
export const CaptureRefusedMessage = z.strictObject({ key: CaptureMessageKey, reason: CaptureRefusedReason });
export type CaptureRefusedMessage = z.infer<typeof CaptureRefusedMessage>;

/**
 * The reply of `POST /v1/captures/messages`: counts, keys and ids, never text (§6, §10). `chat` is POII's key of the saved
 * chat and `sourceId` its source; both null only for `ended: true` with no messages for a chat POII never saw. `saved`:
 * messages this request added (a message over the size limit is saved as POII's note and is also listed in `refused`
 * with `too_large`); `skipped`: messages the chat already held (`already_saved`, §8); `refused`: messages whose text was
 * not kept; `waiting`: messages saved and not yet in the readable copy; `totalMessages`: messages the chat holds now.
 */
export const CaptureMessagesResponse = z.strictObject({
  chat: CaptureChatKey.nullable(),
  sourceId: Id.nullable(),
  state: CaptureChatState.nullable(),
  saved: z.number().int().min(0),
  skipped: z.number().int().min(0),
  refused: z.array(CaptureRefusedMessage),
  waiting: z.number().int().min(0),
  totalMessages: z.number().int().min(0),
});
export type CaptureMessagesResponse = z.infer<typeof CaptureMessagesResponse>;

/** A capture token as the connection screen shows it: never its secret. */
export const CaptureTokenView = z.object({
  id: Id,
  /** First characters of the secret, for recognising it. */
  secretPrefix: z.string(),
  expiresAt: IsoTime,
  lastUsedAt: IsoTime.nullable(),
  revokedAt: IsoTime.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
});
export type CaptureTokenView = z.infer<typeof CaptureTokenView>;

/** A connected tool (§5), as the owner sees it (`GET /v1/captures/connections` lists them with their newest chats). */
export const CaptureConnectionView = z.object({
  id: Id,
  tool: CaptureTool,
  way: CaptureWay,
  fidelity: CaptureFidelity,
  state: CaptureConnectionState,
  saving: z.boolean(),
  /** The never-send choice for new chats: false = kept away from AI. */
  aiAllowed: z.boolean(),
  /** The actor that states the assistant's messages ("Claude Code, through the POII hook"). */
  assistantActorId: Id,
  assistantDisplayName: z.string(),
  /** The connector connection it saves through; null for a hook. */
  connectorGrantId: Id.nullable(),
  /** A hook's capture token; null for a connector connection. */
  token: CaptureTokenView.nullable(),
  chats: z.number().int().min(0),
  messages: z.number().int().min(0),
  lastMessageAt: IsoTime.nullable(),
  createdByActorId: Id,
  createdAt: IsoTime,
  stoppedAt: IsoTime.nullable(),
  stoppedByActorId: Id.nullable(),
});
export type CaptureConnectionView = z.infer<typeof CaptureConnectionView>;

/**
 * `POST /v1/captures/connections` (`manage_connectors`): connect a tool. Claude Code makes a capture token (shown once, in
 * `secret`), which expires at `expiresAt` (within 366 days, as owner tokens; 90 days when not given). Claude and ChatGPT
 * name an active connector connection (`connectorGrantId`) whose saving this switches on. `aiAllowed`: the never-send
 * choice for new chats; a request that names none keeps them away from AI (§6, the API's default).
 */
export const CreateCaptureConnectionRequest = z.discriminatedUnion('tool', [
  z.strictObject({ tool: z.literal('claude_code'), aiAllowed: z.boolean().default(false), expiresAt: IsoTime.optional() }),
  z.strictObject({ tool: z.enum(['claude', 'chatgpt']), aiAllowed: z.boolean().default(false), connectorGrantId: Id }),
]);
export type CreateCaptureConnectionRequest = z.infer<typeof CreateCaptureConnectionRequest>;
/** The only reply that ever holds a capture token's secret (a hook connection); null for a connector connection. */
export const CreatedCaptureConnectionResponse = z.object({ connection: CaptureConnectionView, secret: z.string().nullable() });
export type CreatedCaptureConnectionResponse = z.infer<typeof CreatedCaptureConnectionResponse>;

/**
 * `PATCH /v1/captures/connections/:id` (`manage_connectors`): saving on or off, and the never-send choice for new chats,
 * which only tightens here (`aiAllowed: false`). A stopped connection cannot be switched on again: connect again.
 */
export const UpdateCaptureConnectionRequest = z.strictObject({
  saving: z.boolean().optional(),
  aiAllowed: z.literal(false).optional(),
}).refine(body => body.saving !== undefined || body.aiAllowed !== undefined, { message: 'Nothing to change' });
export type UpdateCaptureConnectionRequest = z.infer<typeof UpdateCaptureConnectionRequest>;

/**
 * `GET /v1/captures/chats?connection=<id>` (`manage_connectors`): the saved chats of one connection, the one with the
 * newest message first, `limit` at a time (owner's page budget: 50 by default, at most 100) from `offset`.
 */
export const CaptureChatsQuery = z.object({
  connection: Id,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type CaptureChatsQuery = z.infer<typeof CaptureChatsQuery>;

/** How many messages POII did not keep, by reason (CaptureRefusedReason). */
export const CaptureNotSavedCounts = z.object({
  changed: z.number().int().min(0),
  too_large: z.number().int().min(0),
  deleted: z.number().int().min(0),
  alone: z.number().int().min(0),
  limit: z.number().int().min(0),
});
export type CaptureNotSavedCounts = z.infer<typeof CaptureNotSavedCounts>;

/**
 * A saved chat (§2, §5): its counts and times, never its text (the source holds the readable copy). `waiting`: messages
 * saved and not yet in the readable copy; `settlesBy`: when they will show at the latest (null when none waits).
 * `promptsWithoutAnswer` and `notSaved.alone` are the gaps the screen names. `title` and `aiAllowed` are the source's
 * (null once it was deleted).
 */
export const CaptureChatView = z.object({
  id: Id,
  connectionId: Id,
  chat: CaptureChatKey,
  tool: CaptureTool,
  fidelity: CaptureFidelity,
  state: CaptureChatState,
  sourceId: Id.nullable(),
  title: z.string().nullable(),
  aiAllowed: z.boolean().nullable(),
  neverSendReason: CaptureNeverSendReason.nullable(),
  /** What the tool said it sends of this chat (its latest request). */
  saves: z.array(CaptureSaves),
  messages: z.number().int().min(0),
  characters: z.number().int().min(0),
  waiting: z.number().int().min(0),
  promptsWithoutAnswer: z.number().int().min(0),
  notSaved: CaptureNotSavedCounts,
  firstMessageAt: IsoTime.nullable(),
  lastMessageAt: IsoTime.nullable(),
  lastSettledAt: IsoTime.nullable(),
  settlesBy: IsoTime.nullable(),
  endedAt: IsoTime.nullable(),
  createdAt: IsoTime,
});
export type CaptureChatView = z.infer<typeof CaptureChatView>;

/** How many of each connection's saved chats `GET /v1/captures/connections` carries. */
export const CAPTURE_RECENT_CHATS = 5;

/**
 * `GET /v1/captures/connections` (`manage_connectors`): the connected tools, those not stopped first, then newest
 * first, `limit` at a time from `offset`. Each carries its newest saved chats, so the Assistants page needs no call per
 * connection (owner's API rules); the rest of a connection's chats are `GET /v1/captures/chats`. Fewer at a time than
 * other lists, because each one carries chats.
 */
export const CaptureConnectionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type CaptureConnectionsQuery = z.infer<typeof CaptureConnectionsQuery>;

/** One connected tool of that list, with its newest saved chats (at most CAPTURE_RECENT_CHATS). */
export const CaptureConnectionListItem = CaptureConnectionView.extend({ recentChats: z.array(CaptureChatView).max(CAPTURE_RECENT_CHATS) });
export type CaptureConnectionListItem = z.infer<typeof CaptureConnectionListItem>;

// ----- Ask POII (ADR-0020 §10) -------------------------------------------------------------------
// A chat is a source of kind `chat` whose id is the chat's id. Answers come from confirmed records first, with checked
// citations; nothing is confirmed from a chat. The replies of starting a chat, saving a message, sending, proposing and
// changing a chat carry ids and states, never text, because they are stored for `Idempotency-Key` replay (owner question
// #83); they are strict objects so that no text can be added to them by accident. Reads (GET) carry the text.

/** ADR-0020 §1 (default, owner to confirm): the longest message, in UTF-16 code units, like every locator. */
export const CHAT_MESSAGE_MAX_CHARS = 4000;
/** ADR-0020 §1 (default, owner to confirm): the most turns a chat holds; then "Continue in a new chat". */
export const CHAT_MAX_TURNS = 50;
/** ADR-0020 §2: the longest passage "Ask about this passage" sends as the first item of the first turn. */
export const CHAT_PINNED_MAX_CHARS = 4000;

/** What a chat may draw on: the whole workspace, or one source and the records that quote it. */
export const ChatScopeKind = z.enum(['workspace', 'source']);
export type ChatScopeKind = z.infer<typeof ChatScopeKind>;
/**
 * Where a turn stands: the message is saved first (`unsent`); `waiting` while its job runs (one per chat); then answered
 * by a provider (`answered`), answered by POII without AI (`answered_without_ai`), or not answered (`failed`, with its
 * code; "Send again" makes a new preview). ADR-0024 (`model` chats only): `to_check`, a turn waiting for the person to
 * check the reads the model asked for under "Ask every time" (it counts as in flight); `stopped`, a turn that ended at a
 * limit without an answer (`failureCode` `work_round_limit` or `work_turn_limit`), whose reads stay in the history.
 */
export const ChatTurnState = z.enum(['unsent', 'waiting', 'answered', 'answered_without_ai', 'failed', 'to_check', 'stopped']);
export type ChatTurnState = z.infer<typeof ChatTurnState>;
/** How far an answer covers the question; `not_covered`: POII says so, and where it looked, and never guesses. */
export const ChatCoverage = z.enum(['answered', 'partly', 'not_covered']);
export type ChatCoverage = z.infer<typeof ChatCoverage>;
/**
 * The label of an item a request sent, and of a citation and a statement (the strongest of its citations): a confirmed
 * record that is current, a confirmed record replaced by a newer one, a candidate, or a passage of a source.
 */
export const ChatItemLabel = z.enum(['confirmed', 'replaced', 'candidate', 'source']);
export type ChatItemLabel = z.infer<typeof ChatItemLabel>;
/** An item is a record (at the version sent) or a passage (a source, revision and characters). */
export const ChatItemKind = z.enum(['record', 'passage']);
export type ChatItemKind = z.infer<typeof ChatItemKind>;
/**
 * The error codes of Ask POII: all 409, except `chat_not_yours` (403: only the person who started a chat sends its turns)
 * and `chat_proposal_evidence` (400). ADR-0020 step 3: `chat_archived` (an archived chat takes no message and sends
 * nothing until it is unarchived), `chat_turn_answered` (an answered turn is not sent again; ask again in a new message)
 * and `chat_turn_not_latest` (only the newest turn is sent, so an answer always follows its own question in the chat's
 * text). Step 6: `chat_proposal_evidence` (`POST /v1/records` with `fromChatId`: a person's own proposal from a chat cites
 * only a passage that a checked citation of the chat opened, or the person's own message in it). `send_in_progress`:
 * `POST /v1/chats/:id/turns/:n/send` with an `Idempotency-Key` whose first request is still on its way after a short
 * wait; nothing was done for this one, and the same key answers the first one's reply once it is there.
 *
 * ADR-0024 §12 ("Work with a model"): `chat_mode_fixed` (409: a chat's mode is chosen when it starts and never changes;
 * the person starts a new chat), `chat_scope_too_large` (400: more named files or chats than CHAT_SCOPE_MAX_FILES or
 * CHAT_SCOPE_MAX_CHATS), `attachment_not_text` (400: POII cannot read this kind of file yet; nothing was attached and
 * nothing was sent), `attachment_never_send` (409: the file contains a passage of a source marked never send to AI),
 * `attachment_too_large` (400: more than CHAT_ATTACHMENT_MAX_BYTES), `attachment_limit` (409: the message or the chat
 * holds as many attachments as it may), `instructions_never_send` (409: "Your own instructions" contain a passage of a
 * source marked never send to AI; nothing was saved) and `turn_limit_too_low` (409: the turn limit cannot pay for one
 * round of the request as it stands). §15 PR 6: `chat_round_not_waiting` (409: no round of the turn waits for the
 * person's check under "Ask every time": it was checked already, or the turn moved on). ADR-0024 §6 with ADR-0025 (the
 * owner's decision of 2026-12-14): a PDF or an office file attached is read by a job first (CHAT_ATTACH_FILE_JOB), and
 * `attachment_reading` (409) refuses Preview and Send of the turn while one is still being read; `attachment_not_text`
 * then means a kind POII does not take at all (sound, video, archives, programs; text with control characters).
 */
export const ChatErrorCode = z.enum([
  'source_is_chat', 'chat_turn_in_flight', 'chat_turn_limit', 'chat_scope_gone', 'chat_not_yours',
  'chat_archived', 'chat_turn_answered', 'chat_turn_not_latest', 'chat_proposal_evidence', 'send_in_progress',
  'chat_mode_fixed', 'chat_scope_too_large', 'attachment_not_text', 'attachment_never_send', 'attachment_too_large',
  'attachment_limit', 'instructions_never_send', 'turn_limit_too_low', 'chat_round_not_waiting', 'attachment_reading',
]);
export type ChatErrorCode = z.infer<typeof ChatErrorCode>;

const TurnNo = z.number().int().min(1).max(CHAT_MAX_TURNS);
const ChatMessageText = z.string().min(1).max(CHAT_MESSAGE_MAX_CHARS).refine(text => text.trim().length > 0, 'The message is empty');
const PriceVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// Ask POII, "Work with a model" (ADR-0024 §12), here so that the requests and views below can name its types.
// The second mode of a chat: the model asks POII to read, inside the scope the person allowed, and every read is listed.
// Its codes, limits and the requests that set a chat's scope, its own instructions and its attachments (ADR-0024 §15
// PRs 1 and 2, with the mode, scope and turn limit of `POST /v1/chats`). The turn's rounds and reads, the statements'
// basis and "What was sent" for this mode come with the PRs that build them (PRs 5 and 6), and so do
// `GET /v1/chats/:id/turns/:n/reads` and `POST /v1/chats/:id/turns/:n/rounds/:r`. From PR 4 a turn of this mode is sent
// with AI: its preview is ChatWorkPreviewResponse, and its job runs the rounds (ADR-0024 §2, §4): the turn ends
// `answered`, `stopped` at a limit (ChatTurnStopCode), `to_check` under "Ask every time" (the person's choice:
// ChatRoundChoiceRequest, PR 6), or `failed`.

/** ADR-0024 §3 (default, owner to confirm): the most files a `named` scope names, attachments not counted. */
export const CHAT_SCOPE_MAX_FILES = 20;
/** ADR-0024 §3: the most earlier chats a scope names (`chats.kind` `named`). */
export const CHAT_SCOPE_MAX_CHATS = 10;
/**
 * ADR-0024 §6 (default, owner to confirm): attachments per message and per chat, and the largest text file, in bytes. A
 * PDF, an office file or a picture may be as large as Files takes (ADR-0025 §8, the setting `POII_FILE_MAX_BYTES`;
 * the owner's decision of 2026-12-14): its text is sent from its beginning, whole or its first part.
 */
export const CHAT_ATTACHMENTS_PER_MESSAGE = 5;
export const CHAT_ATTACHMENTS_PER_CHAT = 20;
export const CHAT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** ADR-0024 §10: the longest "Your own instructions", in UTF-16 code units like every locator. */
export const CHAT_INSTRUCTIONS_MAX_CHARS = 2000;
/**
 * ADR-0024 §4 and open question 1 (default, owner to confirm): a turn's limit in money when the person sets none, at every
 * tier (setting `POII_AI_WORK_TURN_LIMIT_USD`); the highest a person may set is the highest daily cap.
 */
export const CHAT_WORK_TURN_LIMIT_USD = 1;
export const CHAT_WORK_TURN_LIMIT_MAX_USD = AI_CAP_MAX_USD.daily;
/** ADR-0024 §3 (default, owner to confirm): the ceiling of a `once` consent for a chat of this mode, when it names none. */
export const CHAT_WORK_CONSENT_CEILING_USD = 2;
/** ADR-0024 §9 (default, owner to confirm): the most statements an answer of this mode keeps. */
export const CHAT_WORK_MAX_STATEMENTS = 40;

/** ADR-0024 §1: a chat's mode, chosen when it starts and never changed (`409 chat_mode_fixed`). Existing chats are `records`. */
export const ChatMode = z.enum(['records', 'model']);
export type ChatMode = z.infer<typeof ChatMode>;
/**
 * ADR-0024 §3: what files the model may ask to read: only what the person attaches or names (`named`, the default for a
 * new chat), one folder or one project and everything in it as it is at each read, or everything but never-send.
 */
export const ChatFilesScopeKind = z.enum(['named', 'folder', 'project', 'workspace']);
export type ChatFilesScopeKind = z.infer<typeof ChatFilesScopeKind>;
/** ADR-0024 §7: which earlier chats it may ask to read; never another person's chats. `none` is the default. */
export const ChatChatsScopeKind = z.enum(['none', 'named', 'mine']);
export type ChatChatsScopeKind = z.infer<typeof ChatChatsScopeKind>;
/**
 * ADR-0024 §9: what a statement of an answer rests on: `records`, at least one checked citation; `model`, none: the
 * model's own reasoning or knowledge, kept and labelled on the statement itself (open question 8).
 */
export const ChatStatementBasis = z.enum(['records', 'model']);
export type ChatStatementBasis = z.infer<typeof ChatStatementBasis>;
/**
 * ADR-0024 §7: the labels of a citation, strongest first: those of ADR-0020 (ChatItemLabel), then a passage of an earlier
 * chat the model read, said by a model (`earlier_answer`) or written by the person (`earlier_message`).
 */
export const ChatCitationLabel = z.enum(['confirmed', 'replaced', 'candidate', 'source', 'earlier_answer', 'earlier_message']);
export type ChatCitationLabel = z.infer<typeof ChatCitationLabel>;
/**
 * ADR-0024 §2 and §6: one read of a turn: a file the person attached (sent with the message), or what the model asked
 * for: a list of what is in scope, a file read from a place, a search, or an earlier chat. Each is listed under
 * "What was sent", served or refused.
 */
export const ChatReadKind = z.enum(['attachment', 'list', 'read_file', 'search', 'read_chat']);
export type ChatReadKind = z.infer<typeof ChatReadKind>;
/** ADR-0024 §2: a read was sent whole, sent in part (a line from POII says which characters), or not sent. */
export const ChatReadOutcome = z.enum(['whole', 'part', 'refused']);
export type ChatReadOutcome = z.infer<typeof ChatReadOutcome>;
/**
 * ADR-0024 §2: why a read was not sent. The model gets one fixed line for `out_of_scope`, `never_send` and `gone` alike
 * (`(Not available to this chat.)`), so it cannot learn that a never-send file exists; the person sees which it was.
 */
export const ChatReadRefusal = z.enum(['out_of_scope', 'never_send', 'gone', 'no_text', 'limit', 'person_refused', 'not_understood']);
export type ChatReadRefusal = z.infer<typeof ChatReadRefusal>;
/**
 * ADR-0024 §4: the failure code of a `stopped` turn: the model still asked to read after the last round, or the next
 * round no longer fitted inside the turn's limit. Nothing more was sent; the reads stay in the chat.
 */
export const ChatTurnStopCode = z.enum(['work_round_limit', 'work_turn_limit']);
export type ChatTurnStopCode = z.infer<typeof ChatTurnStopCode>;

const ChatKeyText = z.string().regex(/^[FGC][1-9][0-9]{0,3}$/);
const ScopeVersionNo = z.number().int().min(1);
/** Ids named once each; the API refuses more than the scope's limit with `400 chat_scope_too_large` (`details.max`). */
const NamedIds = z.array(Id).max(100).refine(ids => new Set(ids).size === ids.length, 'Each is named once');

/**
 * ADR-0024 §3: what files a chat of this mode may ask to read. `named` lists the sources named in "Look in" (a chat
 * started from a file's Reader starts with that file); attachments made in the chat are in its scope whatever it says.
 */
export const ChatFilesScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('named'), sourceIds: NamedIds.default([]) }),
  z.strictObject({ kind: z.literal('folder'), folderId: Id }),
  z.strictObject({ kind: z.literal('project'), projectId: Id }),
  z.strictObject({ kind: z.literal('workspace') }),
]);
export type ChatFilesScope = z.infer<typeof ChatFilesScope>;
/** ADR-0024 §7: which of the person's own earlier chats it may ask to read. */
export const ChatChatsScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('named'), chatIds: NamedIds.refine(ids => ids.length > 0, 'Name at least one chat') }),
  z.strictObject({ kind: z.literal('mine') }),
]);
export type ChatChatsScope = z.infer<typeof ChatChatsScope>;
/** ADR-0024 §3: the scope of a chat of this mode. Each change is a new version; a wider one asks for approval again. */
export const ChatModelScope = z.strictObject({
  files: ChatFilesScope,
  chats: ChatChatsScope.default({ kind: 'none' }),
});
export type ChatModelScope = z.infer<typeof ChatModelScope>;

/** ADR-0024 §4: a turn's limit in USD, whole cents, at most CHAT_WORK_TURN_LIMIT_MAX_USD. */
export const ChatTurnLimitUsd = z.number().min(0.01).max(CHAT_WORK_TURN_LIMIT_MAX_USD)
  .refine(wholeCents, 'The turn limit has at most two decimals (whole cents)');
/**
 * ADR-0024 §10: "Your own instructions", the person's words for one chat, sent with every message while they are set.
 * Empty (or only spaces) clears them. They are checked for never-send passages like a message.
 */
export const ChatInstructionsText = z.string().max(CHAT_INSTRUCTIONS_MAX_CHARS);

/**
 * `PUT /v1/chats/:id/scope` (the person who started a chat of this mode): a new version of its scope. The same scope
 * again changes nothing (`changed` false). A wider scope (a file, folder or chat added, `named` to `folder`, `none` to
 * `named`) is `widened`: a consent given for the earlier version asks again (`consent_out_of_scope`, reason `scope`).
 * Narrowing does not unsend what the chat already read.
 */
export const SetChatScopeRequest = ChatModelScope;
export type SetChatScopeRequest = z.infer<typeof SetChatScopeRequest>;
/** Ids, the version and its hash, never titles. */
export const ChatScopeSavedResponse = z.strictObject({
  chatId: Id, versionNo: ScopeVersionNo, scopeSha256: Sha256Hex, changed: z.boolean(), widened: z.boolean(),
});
export type ChatScopeSavedResponse = z.infer<typeof ChatScopeSavedResponse>;

/** `PUT /v1/chats/:id/instructions` (the person who started a chat of this mode): a new version of its own instructions. */
export const SetChatInstructionsRequest = z.strictObject({ text: ChatInstructionsText });
export type SetChatInstructionsRequest = z.infer<typeof SetChatInstructionsRequest>;
/**
 * The version, its hash and whether instructions are set now; never the text. The same text again changes nothing
 * (`changed` false), and so does clearing instructions that were never set (`versionNo` and `textSha256` null).
 */
export const ChatInstructionsSavedResponse = z.strictObject({
  chatId: Id, versionNo: z.number().int().min(1).nullable(), textSha256: Sha256Hex.nullable(), set: z.boolean(), changed: z.boolean(),
});
export type ChatInstructionsSavedResponse = z.infer<typeof ChatInstructionsSavedResponse>;

/**
 * `POST /v1/chats/:id/attachments` (the person who started a chat of this mode): attaches a completed upload
 * (`POST /v1/uploads`) to the newest turn, which is not sent yet. It becomes an ordinary source of kind `upload`, stated
 * by the person, recognised by its content: an exact copy of a source is that source, with its flags. Text is attached
 * at once (201); a PDF, an office file or a picture is read first by a job (202, ChatAttachmentAcceptedResponse; the
 * owner's decision of 2026-12-14), which runs the never-send checks on its text and only then keeps the source and
 * attaches it (its result: ChatFileAttached). A kind POII does not take is refused (`400 attachment_not_text`); a
 * passage of a never-send source is refused (`409 attachment_never_send`), and so is a file too large
 * (`400 attachment_too_large`: more than CHAT_ATTACHMENT_MAX_BYTES of text, or more than Files keeps) or the limits per
 * message and per chat (`409 attachment_limit`, counting files still being read). Nothing is sent.
 */
export const AddChatAttachmentRequest = z.strictObject({
  turnNo: TurnNo,
  uploadId: Id,
  /** The source's title; defaults to the uploaded file's name. */
  title: z.string().trim().min(1).max(500).optional(),
});
export type AddChatAttachmentRequest = z.infer<typeof AddChatAttachmentRequest>;
/** 201 (or 200 when the file was attached to this turn before): ids and the key, never the title or text. */
export const ChatAttachmentSavedResponse = z.strictObject({
  chatId: Id, turnNo: TurnNo, sourceId: Id, revisionId: Id, key: ChatKeyText,
  /** The file is an exact copy of a source that already existed, and was attached as that source. */
  sameContent: z.boolean(),
});
export type ChatAttachmentSavedResponse = z.infer<typeof ChatAttachmentSavedResponse>;
/** 202: a PDF, an office file or a picture, read by the job before it is attached (CHAT_ATTACH_FILE_JOB). */
export const ChatAttachmentAcceptedResponse = z.strictObject({ chatId: Id, turnNo: TurnNo, jobId: Id });
export type ChatAttachmentAcceptedResponse = z.infer<typeof ChatAttachmentAcceptedResponse>;
/**
 * The job that reads a file attached in "Work with a model" (ADR-0024 §6 with ADR-0025 §7). It fails with
 * `attachment_never_send`, `attachment_limit` or `attachment_not_text` and keeps nothing; any other failure is POII's
 * own (the web says it could not take the file in).
 */
export const CHAT_ATTACH_FILE_JOB = 'chat.attach_file';
/** The job's result: the attachment as ChatAttachmentSavedResponse says it, the type recognised and how much was read. */
export const ChatFileAttached = ChatAttachmentSavedResponse.extend({
  mediaType: z.string(),
  reading: z.object({ state: FileReadState, reason: FileReadReason.nullable() }).nullable(),
});
export type ChatFileAttached = z.infer<typeof ChatFileAttached>;

// ADR-0020 (continued): the requests and views of a chat.

export const ChatScope = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workspace') }),
  z.strictObject({ kind: z.literal('source'), sourceId: Id }),
]);
export type ChatScope = z.infer<typeof ChatScope>;

/** "Ask about this passage": a span of one revision, at most CHAT_PINNED_MAX_CHARS long. */
export const ChatPinnedPassage = z.strictObject({
  sourceId: Id,
  revisionId: Id,
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().positive(),
}).refine(p => p.endChar > p.startChar && p.endChar - p.startChar <= CHAT_PINNED_MAX_CHARS, {
  message: `A pinned passage is 1 to ${CHAT_PINNED_MAX_CHARS} characters`, path: ['endChar'],
});
export type ChatPinnedPassage = z.infer<typeof ChatPinnedPassage>;

/**
 * `POST /v1/chats` (`propose`; `ai_execute` to answer with AI): starts a chat with its first message. Creates the source
 * (kind `chat`, unfiled) and its first revision, and saves turn 1 (`unsent`). `provider` and `tier` default to the
 * settings and the task's own tier when the caller may use AI; without AI the chat has neither.
 *
 * "From my records" (ADR-0020), as before: `mode` may be left out or be `records`.
 */
export const CreateRecordsChatRequest = z.strictObject({
  mode: z.literal('records').optional(),
  message: ChatMessageText,
  scope: ChatScope,
  pinned: ChatPinnedPassage.optional(),
  provider: AiProvider.optional(),
  tier: AiTier.optional(),
});
export type CreateRecordsChatRequest = z.infer<typeof CreateRecordsChatRequest>;
/**
 * ADR-0024 "Work with a model": `mode` `model`, fixed for the chat's life. `scope` is what the model may ask POII to read
 * (its version 1; the default, owner to confirm, is `named` with nothing named: only what the person attaches);
 * `turnLimitUsd` the most one turn may cost (default CHAT_WORK_TURN_LIMIT_USD); `instructions` "Your own instructions"
 * (version 1, checked for never-send passages like the message: `409 instructions_never_send`). No `pinned`: a chat
 * started from a file's Reader names that file in its scope. Sends nothing.
 */
export const CreateModelChatRequest = z.strictObject({
  mode: z.literal('model'),
  message: ChatMessageText,
  scope: ChatModelScope,
  turnLimitUsd: ChatTurnLimitUsd.optional(),
  instructions: ChatInstructionsText.optional(),
  provider: AiProvider.optional(),
  tier: AiTier.optional(),
});
export type CreateModelChatRequest = z.infer<typeof CreateModelChatRequest>;
/** Either mode. The API reads a body with `mode` `model` as CreateModelChatRequest and any other as CreateRecordsChatRequest. */
export const CreateChatRequest = z.union([CreateRecordsChatRequest, CreateModelChatRequest]);
export type CreateChatRequest = z.infer<typeof CreateChatRequest>;
/** 201: ids and the state, never text. */
export const ChatCreatedResponse = z.strictObject({ chatId: Id, turnNo: TurnNo, state: ChatTurnState });
export type ChatCreatedResponse = z.infer<typeof ChatCreatedResponse>;

/**
 * `PATCH /v1/chats/:id` (the person who started it): at least one of them. Changing `provider` or `tier` asks again.
 * ADR-0024: `mode` never changes (another mode than the chat's is `409 chat_mode_fixed`; its own changes nothing);
 * `turnLimitUsd` only in a chat of "Work with a model" (`409 chat_mode_fixed` otherwise); raising it asks again.
 */
export const UpdateChatRequest = z.strictObject({
  title: z.string().trim().min(1).max(500).optional(),
  provider: AiProvider.optional(),
  tier: AiTier.optional(),
  mode: ChatMode.optional(),
  turnLimitUsd: ChatTurnLimitUsd.optional(),
}).refine(body => body.title !== undefined || body.provider !== undefined || body.tier !== undefined || body.mode !== undefined
  || body.turnLimitUsd !== undefined, 'Nothing to change');
export type UpdateChatRequest = z.infer<typeof UpdateChatRequest>;
/**
 * The reply of `PATCH /v1/chats/:id`: no title, which can hold the words of the first message. `turnLimitUsd` only for a
 * chat of "Work with a model".
 */
export const ChatUpdatedResponse = z.strictObject({
  chatId: Id, provider: AiProvider.nullable(), tier: AiTier.nullable(), updatedAt: IsoTime, turnLimitUsd: z.number().positive().optional(),
});
export type ChatUpdatedResponse = z.infer<typeof ChatUpdatedResponse>;

/** `POST /v1/chats/:id/turns` (the person who started it): saves the next message as a new revision of the chat. */
export const AddChatTurnRequest = z.strictObject({ message: ChatMessageText });
export type AddChatTurnRequest = z.infer<typeof AddChatTurnRequest>;
/** 201: the message is saved; nothing is sent. */
export const ChatTurnSavedResponse = z.strictObject({ chatId: Id, turnNo: TurnNo, state: ChatTurnState });
export type ChatTurnSavedResponse = z.infer<typeof ChatTurnSavedResponse>;

/**
 * `POST /v1/chats/:id/turns/:n/send`: under the preview the person saw ("Ask every time", `ai_execute`), under a consent
 * in force (`ai_execute`), or without AI (`propose`): POII answers with what it found, labelled, at no cost.
 */
export const SendChatTurnRequest = z.union([
  z.strictObject({ previewId: Id }),
  z.strictObject({ consentId: Id }),
  z.strictObject({ withoutAi: z.literal(true) }),
]);
export type SendChatTurnRequest = z.infer<typeof SendChatTurnRequest>;
/** `202` with the job (`waiting`), or `200` when POII answered by itself (`jobId` null). Ids and the state, never text. */
export const ChatTurnSentResponse = z.strictObject({ chatId: Id, turnNo: TurnNo, state: ChatTurnState, jobId: Id.nullable() });
export type ChatTurnSentResponse = z.infer<typeof ChatTurnSentResponse>;

/**
 * `POST /v1/chats/:id/turns/:n/proposals/:i` (`propose`, a person): saves that AI-drafted proposal as a candidate. No body.
 * A person's own proposal goes through `POST /v1/records` with `fromChatId` instead.
 */
export const ProposeChatProposalRequest = z.strictObject({});
export type ProposeChatProposalRequest = z.infer<typeof ProposeChatProposalRequest>;
/**
 * 201: the candidate's id. Stated by the AI actor that answered (`ai_extracted`), created by the caller; never confirmed.
 * 200 with the same id when the proposal was proposed before: proposing twice never makes two candidates.
 */
export const ChatProposalSavedResponse = z.strictObject({ chatId: Id, turnNo: TurnNo, proposalNo: z.number().int().min(1).max(5), recordId: Id });
export type ChatProposalSavedResponse = z.infer<typeof ChatProposalSavedResponse>;

/** One new item of a turn's request: its key, kind and label, and the record at the version sent or the passage's place. */
export const ChatItemView = z.object({
  key: z.string().regex(/^[A-Z][1-9][0-9]{0,3}$/),
  kind: ChatItemKind,
  label: ChatItemLabel,
  recordId: Id.nullable(),
  recordVersionNo: z.number().int().positive().nullable(),
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
});
export type ChatItemView = z.infer<typeof ChatItemView>;
/**
 * ADR-0020 step 3: an item of a turn, with what a reader needs to open it: the items its request sent (step 5), or those
 * POII found and listed when it answered without AI. `title` and `revisionNo` are read now, null once what it names is
 * gone (`available` false). Read only (GET), never stored for replay.
 */
export const ChatTurnItemView = ChatItemView.extend({
  revisionNo: z.number().int().positive().nullable(),
  title: z.string().nullable(),
  available: z.boolean(),
  /**
   * ADR-0025 §3: a passage of a file that is not text names where it lies (page, sheet and cells, slide or its notes,
   * paragraph under its heading), worked out from the revision's map as a locator's `place` is. Absent for a passage of
   * a text source or a chat, for a record, and once the passage is no longer available.
   */
  place: Place.optional(),
});
export type ChatTurnItemView = z.infer<typeof ChatTurnItemView>;

/** What a request replaced by a fixed line because it is never send to AI now, by earlier turn. */
export const ChatLeftOut = z.object({ turnNo: TurnNo, itemKeys: z.array(z.string()), answer: z.boolean(), message: z.boolean() });
export type ChatLeftOut = z.infer<typeof ChatLeftOut>;

/**
 * `POST /v1/chats/:id/turns/:n/preview` (`ai_execute`, the person who started it), for "Ask every time": the exact
 * request, its estimate and its limits, as `POST /v1/ai/preview` gives them, and never stored for replay. `historyFrom`
 * is the first turn whose messages it sends; `leftOut` what it no longer sends; `items` this turn's new material.
 */
export const ChatTurnPreviewResponse = z.object({
  previewId: Id,
  chatId: Id,
  turnNo: TurnNo,
  provider: AiProvider,
  model: z.string(),
  task: z.literal('ask'),
  tier: AiTier,
  defaultTier: AiTier,
  priceVersion: PriceVersion,
  system: z.string(),
  messages: z.array(AiMessage).min(1),
  promptSha256: z.string(),
  promptChars: z.number().int().nonnegative(),
  historyFrom: TurnNo,
  leftOut: z.array(ChatLeftOut),
  items: z.array(ChatItemView),
  inputTokensEstimate: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().positive(),
  /** The upper estimate: the whole request at the cache-write price plus the whole output limit (ADR-0018 §4, §5). */
  estimatedCostUsd: z.number().nonnegative(),
  remainingCapUsd: z.number().nonnegative(),
  monthlyCapUsd: z.number().nonnegative(),
  dailyCapUsd: z.number().nonnegative(),
  remainingDailyCapUsd: z.number().nonnegative(),
  expiresAt: IsoTime,
});
export type ChatTurnPreviewResponse = z.infer<typeof ChatTurnPreviewResponse>;

/** ADR-0024 §4: the limits a turn of "Work with a model" runs under (settings; defaults, owner to confirm). */
export const ChatWorkLimits = z.object({
  maxRounds: z.number().int().positive(),
  maxRequests: z.number().int().positive(),
  maxReadChars: z.number().int().positive(),
  maxInputChars: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
});
export type ChatWorkLimits = z.infer<typeof ChatWorkLimits>;

/**
 * One message of a work request as the person sees it before it is sent (ADR-0024 §3, §11): the person's side and the
 * model's earlier answers as text; an earlier round's reply only by its hash and the number of its items (the model's
 * reasoning is never shown, §11); the results of an earlier round's reads as text.
 */
export const ChatWorkMessage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), text: z.string() }),
  z.object({ kind: z.literal('assistant'), text: z.string() }),
  z.object({ kind: z.literal('reply'), replySha256: z.string(), itemCount: z.number().int().nonnegative() }),
  z.object({ kind: z.literal('results'), results: z.array(z.object({ callId: z.string(), text: z.string() })), note: z.string().nullable() }),
]);
export type ChatWorkMessage = z.infer<typeof ChatWorkMessage>;

/** ADR-0024 §6: an attachment of the message as the first request sends it: whole, in part (which characters), or not. */
export const ChatWorkAttachmentView = z.object({
  readKey: z.string().nullable(),
  fileKey: z.string().nullable(),
  sourceId: Id,
  outcome: ChatReadOutcome,
  reason: ChatReadRefusal.nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
  totalChars: z.number().int().nonnegative().nullable(),
});
export type ChatWorkAttachmentView = z.infer<typeof ChatWorkAttachmentView>;

/**
 * ADR-0024 §11 (§15 PR 6), the list of reads: one read of a turn, in the order asked (round, then place in the reply;
 * round 0 is a file the person attached to the message). What was asked: the kind (null when the request named none of
 * the five) and its target, a key POII issued in this chat with what it names; `title` is null where naming it would
 * reveal something marked never send to AI (an earlier chat's title also while the first message it is cut from matches
 * never-send material), or once it is gone (`available` false). Null `target`: the top of the scope (a list) or all of it
 * (a search), or a key POII never issued. The outcome: sent whole, in part (`startChar` to `endChar` of `totalChars`; for
 * an earlier chat, its turns `fromTurnNo` to `toTurnNo`, the later ones left for another read), refused with its reason,
 * or null while the person has not chosen under "Ask every time". `chars` is
 * the size of the text as sent and `textSha256Prefix` the first 12 characters of its sha256. `sentInRound` is the round
 * whose request carried it; null while no request has (the next round was not sent). Never the text of a read, never
 * the words the model asked to search for.
 */
export const ChatReadView = z.object({
  roundNo: z.number().int().min(0).max(20),
  orderNo: z.number().int().min(1),
  kind: ChatReadKind.nullable(),
  target: z.object({
    kind: z.enum(['file', 'folder', 'project', 'chat']),
    key: ChatKeyText,
    title: z.string().nullable(),
    available: z.boolean(),
  }).nullable(),
  outcome: ChatReadOutcome.nullable(),
  reason: ChatReadRefusal.nullable(),
  readKey: z.string().regex(/^R[1-9][0-9]{0,3}$/).nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
  totalChars: z.number().int().nonnegative().nullable(),
  /** An earlier chat read and sent (ADR-0024 §7): the first and the last of its turns sent; null for every other read. */
  fromTurnNo: TurnNo.nullable(),
  toTurnNo: TurnNo.nullable(),
  chars: z.number().int().nonnegative().nullable(),
  textSha256Prefix: z.string().regex(/^[0-9a-f]{12}$/).nullable(),
  sentInRound: z.number().int().min(1).max(20).nullable(),
  /**
   * ADR-0025 §3: for a file read whole or in part (a PDF, a workbook, a presentation, a Word file), where in the file
   * the characters sent lie: its pages, its slides, a sheet's cells (one place per sheet, at most CHAT_READ_MAX_PLACES),
   * or paragraphs under a heading. Absent for text, and for a file whose title is not shown (never send to AI, gone).
   */
  places: z.array(Place).max(20).optional(),
});
export type ChatReadView = z.infer<typeof ChatReadView>;
/** The most places a read lists (a workbook's sheets): the first ones, in order. */
export const CHAT_READ_MAX_PLACES = 20;

/** ADR-0024 §4: why a round ended: its reply asked to read, answered, still asked to read at the round limit, or failed. */
export const ChatRoundEnd = z.enum(['reads', 'answer', 'limit', 'failed']);
export type ChatRoundEnd = z.infer<typeof ChatRoundEnd>;
/**
 * ADR-0024 §11 (§15 PR 6): one round of a turn (one provider call): the sha256 of its request, stored before it was sent;
 * how it ended (null while it runs) and the sha256 of the reply as received; the ledger's figures for it: tokens in, read
 * from and written to the cache, out, its cost and the cost's basis; and its own upper bound, checked against the turn
 * limit before it was sent.
 */
export const ChatRoundView = z.object({
  roundNo: z.number().int().min(1).max(20),
  requestSha256: Sha256Hex,
  sentAt: IsoTime,
  endedAs: ChatRoundEnd.nullable(),
  endedAt: IsoTime.nullable(),
  replySha256: Sha256Hex.nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  cacheReadTokens: z.number().int().nonnegative().nullable(),
  cacheWriteTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  basis: z.enum(['reported', 'estimate', 'not_billed']).nullable(),
  boundUsd: z.number().nonnegative(),
});
export type ChatRoundView = z.infer<typeof ChatRoundView>;
/**
 * ADR-0024 §11: a turn's rounds and its reads, for the newest sending of the turn (`ChatTurnView.work`, the reads route).
 * `maxRounds`: the most rounds that sending may take (§2, §4: `POII_AI_WORK_MAX_ROUNDS` as its preview recorded it), so a
 * question can say which step it is on of how many at most (§13, "Step 2 of at most 5").
 */
export const ChatTurnWorkView = z.object({
  rounds: z.array(ChatRoundView),
  reads: z.array(ChatReadView),
  maxRounds: z.number().int().positive(),
});
export type ChatTurnWorkView = z.infer<typeof ChatTurnWorkView>;
/** `GET /v1/chats/:id/turns/:n/reads` (`read`): the rounds and the reads of a turn of "Work with a model". */
export const ChatTurnReadsView = ChatTurnWorkView.extend({
  chatId: Id,
  turnNo: TurnNo,
  /** The preview of the newest sending; null before the turn was sent with AI. */
  previewId: Id.nullable(),
  /** As in `ChatTurnWorkView`; null before the turn was sent with AI. */
  maxRounds: z.number().int().positive().nullable(),
});
export type ChatTurnReadsView = z.infer<typeof ChatTurnReadsView>;

/**
 * ADR-0024 §3, "Ask every time" in a turn of several rounds (open question 4: every round is checked): what one choice
 * sends. The next request is exactly the round's request, then the model's reply as received (shown by its hash and the
 * number of its items: its reasoning is never shown), then `results` one per read request in the order asked, then
 * POII's `note`. `requestSha256` is the sha256 of that whole request (canonical form version 2); the choice names it.
 */
export const ChatRoundChoiceView = z.object({
  requestSha256: Sha256Hex,
  results: z.array(z.object({ callId: z.string(), text: z.string() })),
  note: z.string().nullable(),
  requestChars: z.number().int().nonnegative(),
  /** The next round's upper estimate (ADR-0018 §4). */
  estimatedCostUsd: z.number().nonnegative(),
});
export type ChatRoundChoiceView = z.infer<typeof ChatRoundChoiceView>;
/**
 * `GET /v1/chats/:id/turns/:n/rounds/:r` (`ai_execute`, the person who started the chat, while the turn waits for the
 * check of round `r`): what the model asks to read, as "Send these" would send it (with titles, sizes and outcomes),
 * and the exact next request for each choice. Nothing is read for the model and nothing is sent until the person chooses
 * (`POST` the same address). 409 `chat_round_not_waiting` when no round of the turn waits for this check.
 */
export const ChatRoundCheckView = z.object({
  chatId: Id,
  turnNo: TurnNo,
  roundNo: z.number().int().min(1).max(20),
  previewId: Id,
  /** The round's own request, as sent: "What was sent" shows it whole. */
  requestSha256: Sha256Hex,
  reply: z.object({ replySha256: Sha256Hex, itemCount: z.number().int().nonnegative() }),
  /** What the model asks for, in order, as "Send these" would send it. */
  asked: z.array(ChatReadView),
  send: ChatRoundChoiceView,
  without: ChatRoundChoiceView,
  /** What the turn has cost so far, and its limit (ADR-0024 §4); the rest is reserved again when the person chooses. */
  spentUsd: z.number().nonnegative(),
  turnLimitUsd: z.number().positive(),
  limits: ChatWorkLimits,
  /** Rounds still allowed after this one. */
  roundsLeft: z.number().int().nonnegative(),
});
export type ChatRoundCheckView = z.infer<typeof ChatRoundCheckView>;
/**
 * `POST /v1/chats/:id/turns/:n/rounds/:r` (`ai_execute`, the person who started the chat): the person's choice under
 * "Ask every time". `send`: the reads are served (each checked again) and sent; `without`: each request gets "(Not read:
 * the person chose not to send this.)". `requestSha256` names the next request the person saw (`ChatRoundCheckView`);
 * when it would now differ, nothing is done (409 `preview_stale`: check again). 202 with the job that sends it
 * (`ChatTurnSentResponse`, `waiting`). Tokens and the connector cannot choose (403).
 */
export const ChatRoundChoiceRequest = z.strictObject({ choice: z.enum(['send', 'without']), requestSha256: Sha256Hex });
export type ChatRoundChoiceRequest = z.infer<typeof ChatRoundChoiceRequest>;

/**
 * "What was sent" for a turn of "Work with a model" (`AiSentView.work`, ADR-0024 §11). The first request whole (the
 * definitions, the instructions, every message: a reply only by its hash and the number of its items), then per round
 * what its request added to the one before it (the reply and its results, `added`; null for the first round): each
 * round's request is the one before it, byte for byte, with these messages after it. Texts are shown only when every
 * round rebuilds to the sha256 stored for it before it was sent, all or nothing: otherwise `tools`, `instructions`,
 * `messages` and every `added` are null and `AiSentView.unavailableReason` says why. The rounds' figures and the list
 * of reads stay (no text, no never-send title).
 */
export const AiSentWork = z.object({
  turnNo: TurnNo,
  turnLimitUsd: z.number().positive().nullable(),
  envelopeSha256: Sha256Hex.nullable(),
  canonicalVersion: z.number().int().positive().nullable(),
  tools: z.array(z.object({ name: z.string(), description: z.string(), parameters: z.record(z.string(), z.unknown()) })).nullable(),
  instructions: z.string().nullable(),
  messages: z.array(ChatWorkMessage).nullable(),
  rounds: z.array(ChatRoundView.extend({ added: z.array(ChatWorkMessage).nullable() })),
  reads: z.array(ChatReadView),
});
export type AiSentWork = z.infer<typeof AiSentWork>;

/**
 * `POST /v1/chats/:id/turns/:n/preview` for a chat that works with a model (ADR-0024 §3, "Check before it is sent"): the
 * exact first request (the read requests' definitions, the instructions, every message), the first round's estimate, the
 * turn limit reserved whole when it is sent, and the limits. `historyPlainTo` is the last earlier turn it sends in the
 * plain form (null: every earlier turn as sent). What later rounds read is listed as it happens.
 */
export const ChatWorkPreviewResponse = z.object({
  previewId: Id,
  chatId: Id,
  turnNo: TurnNo,
  provider: AiProvider,
  model: z.string(),
  task: z.literal('work'),
  tier: AiTier,
  defaultTier: AiTier,
  priceVersion: PriceVersion,
  tools: z.array(z.object({ name: z.string(), description: z.string(), parameters: z.record(z.string(), z.unknown()) })),
  instructions: z.string(),
  messages: z.array(ChatWorkMessage).min(1),
  promptSha256: z.string(),
  envelopeSha256: z.string(),
  promptChars: z.number().int().nonnegative(),
  historyFrom: TurnNo,
  historyPlainTo: TurnNo.nullable(),
  leftOut: z.array(ChatLeftOut),
  attachments: z.array(ChatWorkAttachmentView),
  inputTokensEstimate: z.number().int().nonnegative(),
  maxOutputTokens: z.number().int().positive(),
  /** The first round's upper estimate (ADR-0018 §4, §5). */
  estimatedCostUsd: z.number().nonnegative(),
  /** The most the whole turn may cost; reserved whole when it is sent (ADR-0024 §4). */
  turnLimitUsd: z.number().positive(),
  limits: ChatWorkLimits,
  remainingCapUsd: z.number().nonnegative(),
  monthlyCapUsd: z.number().nonnegative(),
  dailyCapUsd: z.number().nonnegative(),
  remainingDailyCapUsd: z.number().nonnegative(),
  expiresAt: IsoTime,
});
export type ChatWorkPreviewResponse = z.infer<typeof ChatWorkPreviewResponse>;

/**
 * A checked citation: the place it resolved to, with the title and the quote while they are held. ADR-0024 §7: in a chat
 * of "Work with a model" a quote from an earlier chat the model read is labelled by the block it lies in
 * (`earlier_answer`, `earlier_message`); its place is a passage of that chat, and `title` is the chat's.
 */
export const ChatCitationView = z.object({
  citationNo: z.number().int().min(1).max(5),
  itemKey: z.string(),
  label: ChatCitationLabel,
  recordId: Id.nullable(),
  recordVersionNo: z.number().int().positive().nullable(),
  sourceId: Id.nullable(),
  revisionId: Id.nullable(),
  revisionNo: z.number().int().positive().nullable(),
  startChar: z.number().int().nonnegative().nullable(),
  endChar: z.number().int().positive().nullable(),
  /** The source's or the record's title; null once it is deleted. */
  title: z.string().nullable(),
  /** The quote, read from the stored text at the place; null once that text is gone. */
  quote: z.string().nullable(),
  available: z.boolean(),
  /**
   * ADR-0025 §3: a cited passage of a file that is not text names where it lies (page, sheet and cells, slide or its
   * notes, paragraph under its heading), worked out from the revision's map as a locator's `place` is. Absent for a
   * passage of a text source or a chat, for a record, and once the passage is no longer available (as its title and
   * quote are).
   */
  place: Place.optional(),
});
export type ChatCitationView = z.infer<typeof ChatCitationView>;
/**
 * A kept statement, in the model's words. ADR-0024 §9, `basis`: `records`, with the strongest label of its checked
 * citations (the only basis of "From my records"); `model` (a chat of "Work with a model" only), the model's own, with no
 * citation and no label: it is shown labelled "From the model, not from your records". A statement whose only citations
 * are to earlier chats has basis `records` and the label `earlier_answer` or `earlier_message`: it is never counted
 * under "From your records" (§7). Up to 20 statements in the first mode, CHAT_WORK_MAX_STATEMENTS in the second.
 */
export const ChatStatementView = z.object({
  statementNo: z.number().int().min(1).max(CHAT_WORK_MAX_STATEMENTS),
  text: z.string(),
  basis: ChatStatementBasis,
  label: ChatCitationLabel.nullable(),
  citations: z.array(ChatCitationView).max(5),
}).superRefine((st, ctx) => {
  const cited = st.citations.length > 0 && st.label !== null;
  if (st.basis === 'records' ? !cited : st.citations.length > 0 || st.label !== null) {
    ctx.addIssue({ code: 'custom', message: 'A statement from records has a label and a citation; one from the model has neither', path: ['basis'] });
  }
});
export type ChatStatementView = z.infer<typeof ChatStatementView>;
/** An AI-drafted candidate under an answer, citing a checked passage; `recordId` once a person proposed it. */
export const ChatProposalView = z.object({
  proposalNo: z.number().int().min(1).max(5),
  kind: RecordKind,
  title: z.string(),
  body: z.string(),
  itemKey: z.string(),
  sourceId: Id,
  revisionId: Id,
  startChar: z.number().int().nonnegative(),
  endChar: z.number().int().positive(),
  recordId: Id.nullable(),
  proposedByActorId: Id.nullable(),
  proposedAt: IsoTime.nullable(),
});
export type ChatProposalView = z.infer<typeof ChatProposalView>;
/** Items per label. */
export const ChatLabelCounts = z.object({
  confirmed: z.number().int().nonnegative(),
  replaced: z.number().int().nonnegative(),
  candidate: z.number().int().nonnegative(),
  source: z.number().int().nonnegative(),
});
export type ChatLabelCounts = z.infer<typeof ChatLabelCounts>;
/** What the citation check kept and removed, what retrieval found and sent, and the never-send matches left out (a count). */
export const ChatTurnCounts = z.object({
  statementsKept: z.number().int().nonnegative(),
  /** ADR-0024 §9: of the statements kept, those whose basis is the model (always 0 in "From my records"). */
  statementsModel: z.number().int().nonnegative(),
  statementsRemoved: z.number().int().nonnegative(),
  citationsKept: z.number().int().nonnegative(),
  citationsRemoved: z.number().int().nonnegative(),
  found: ChatLabelCounts,
  sent: ChatLabelCounts,
  neverSendLeftOut: z.number().int().nonnegative(),
});
export type ChatTurnCounts = z.infer<typeof ChatTurnCounts>;

/**
 * One turn (`GET /v1/chats/:id/turns/:n`, and in `ChatDetail`): the person's message, attributed to the person; the
 * answer, attributed to the AI actor of the provider and model (or to POII for an answer without AI), with its
 * statements, citations and POII's own block; the proposals; the counts; and the cost. `answerAiAllowed` false: the
 * answer is withheld from AI, because something in its request is never send to AI now; people still read it.
 */
export const ChatTurnView = z.object({
  turnNo: TurnNo,
  state: ChatTurnState,
  failureCode: z.string().nullable(),
  askedByActorId: Id,
  askedByDisplayName: z.string().nullable(),
  askedAt: IsoTime,
  message: z.object({ revisionId: Id, startChar: z.number().int().nonnegative(), endChar: z.number().int().positive(), text: z.string() }),
  answer: z.object({
    answeredByActorId: Id,
    answeredByDisplayName: z.string().nullable(),
    provider: AiProvider.nullable(),
    model: z.string().nullable(),
    revisionId: Id,
    coverage: ChatCoverage.nullable(),
    statements: z.array(ChatStatementView),
    /** POII's block: the sources of the citations, what POII removed, and where it looked. */
    poiiText: z.string().nullable(),
    answeredAt: IsoTime,
  }).nullable(),
  proposals: z.array(ChatProposalView),
  /** The items of the request sent, or, for an answer without AI, those POII found and listed, in key order. */
  items: z.array(ChatTurnItemView),
  counts: ChatTurnCounts,
  searchWords: z.array(z.string()),
  answerAiAllowed: z.boolean(),
  /** ADR-0020 §8: the note under a withheld answer (it stays readable by people); null otherwise. Read only. */
  withheldNote: z.string().nullable(),
  /** The preview sent (`GET /v1/ai/sent/:previewId` shows what was sent) and its job; null before. */
  previewId: Id.nullable(),
  jobId: Id.nullable(),
  /** The cost of this turn's call with the chat's running total (`total.kind` `chat`); null without a call. */
  cost: AiReplyCost.nullable(),
  /**
   * ADR-0024 §11, a turn of "Work with a model" sent with AI: the rounds and the reads of its newest sending, in order
   * (the turn's `items` are then what its requests sent: the files read or attached, `R…`, and the search items, `M…`).
   * Null for every other turn.
   */
  work: ChatTurnWorkView.nullable(),
  /**
   * With `?include=sent` on `GET /v1/chats/:id/turns/:n` only: what `GET /v1/ai/sent/:previewId` answers for the turn, so
   * "What was sent" is one call. Null when nothing was sent, and in AI context.
   */
  sent: AiSentView.nullable().optional(),
});
export type ChatTurnView = z.infer<typeof ChatTurnView>;
/** `GET /v1/chats/:id/turns/:n`. */
export const ChatTurnQuery = z.object({ include: z.enum(['sent']).optional() });
export type ChatTurnQuery = z.infer<typeof ChatTurnQuery>;

/** One chat (`GET /v1/chats`, newest first). Title, never-send (as kept), archiving and filing are its source's. */
export const ChatView = z.object({
  id: Id,
  title: z.string(),
  /** `sourceId` null with `kind` `source`: that source was deleted, and the chat can no longer send (`chat_scope_gone`). */
  scope: z.object({ kind: ChatScopeKind, sourceId: Id.nullable() }),
  createdByActorId: Id,
  createdByDisplayName: z.string().nullable(),
  provider: AiProvider.nullable(),
  tier: AiTier.nullable(),
  /** The source's flag as kept: false when the person marked it never send, or an answer of it is withheld (§8). */
  aiAllowed: z.boolean(),
  /** The person's own flag, which decides whether the chat may send. */
  aiAllowedRequested: z.boolean(),
  archivedAt: IsoTime.nullable(),
  turnCount: z.number().int().nonnegative().max(CHAT_MAX_TURNS),
  createdAt: IsoTime,
  updatedAt: IsoTime,
  /**
   * Only in `GET /v1/chats?order=last_used`: when the chat was last used, the newest moment one of its turns was asked
   * or answered (when it has no turn, when it was started). Unlike `updatedAt`, renaming the chat, choosing its model or
   * a change of its never-send flag (which a rule or another person can make) does not move it. Absent otherwise.
   */
  lastUsedAt: IsoTime.optional(),
  /** ADR-0024 §1: `records` ("From my records", every chat started before it) or `model` ("Work with a model"). */
  mode: ChatMode,
  /** ADR-0024 §4: the most one turn may cost, in USD; null in the first mode. */
  turnLimitUsd: z.number().positive().nullable(),
});
export type ChatView = z.infer<typeof ChatView>;

/**
 * ADR-0024 §3: one thing a scope version names, read now: a source (a file named), the folder or project of the scope,
 * or an earlier chat. `key` is the one POII issued for it in this chat. `title` is null once it is gone (`available`
 * false) and, in AI context, for a source or chat that is never send to AI. `aiAllowed` false: it is never send to AI now,
 * so no read of it is ever served (null for a folder or project, and once it is gone).
 */
export const ChatScopeItemView = z.object({
  kind: z.enum(['source', 'folder', 'project', 'chat']),
  id: Id,
  key: ChatKeyText.nullable(),
  title: z.string().nullable(),
  available: z.boolean(),
  aiAllowed: z.boolean().nullable(),
});
export type ChatScopeItemView = z.infer<typeof ChatScopeItemView>;
/** ADR-0024 §3: the chat's scope in force (its newest version), as `PUT /v1/chats/:id/scope` takes it, with its items. */
export const ChatScopeVersionView = z.object({
  versionNo: ScopeVersionNo,
  scopeSha256: Sha256Hex,
  scope: ChatModelScope,
  items: z.array(ChatScopeItemView),
  setByActorId: Id,
  setAt: IsoTime,
});
export type ChatScopeVersionView = z.infer<typeof ChatScopeVersionView>;
/** ADR-0024 §10: "Your own instructions" in force (their newest version), the person's words. */
export const ChatInstructionsView = z.object({
  versionNo: z.number().int().min(1),
  text: z.string().min(1).max(CHAT_INSTRUCTIONS_MAX_CHARS),
  textSha256: Sha256Hex,
  setAt: IsoTime,
});
export type ChatInstructionsView = z.infer<typeof ChatInstructionsView>;
/**
 * ADR-0024 §6: a file attached in the chat, the source it became, the turn it goes with and its key. `title` is read
 * now: null once the source is deleted (`available` false) and, in AI context, while it is never send to AI.
 */
export const ChatAttachmentView = z.object({
  turnNo: TurnNo,
  sourceId: Id,
  revisionId: Id,
  key: ChatKeyText.nullable(),
  title: z.string().nullable(),
  available: z.boolean(),
  aiAllowed: z.boolean().nullable(),
  attachedByActorId: Id,
  attachedAt: IsoTime,
  /**
   * ADR-0025: how much of a file was read (null for a text file). `not_read`: the model cannot read it either, and
   * nothing of it is sent; `read_in_part`: its pages, sheets or slides with no text are left out.
   */
  reading: z.object({ state: FileReadState, reason: FileReadReason.nullable() }).nullable().optional(),
});
export type ChatAttachmentView = z.infer<typeof ChatAttachmentView>;
/** A file attached to a turn that is still being read (CHAT_ATTACH_FILE_JOB queued or running). */
export const ChatAttachingView = z.object({ jobId: Id, turnNo: TurnNo });
export type ChatAttachingView = z.infer<typeof ChatAttachingView>;
/** ADR-0024: what a chat of "Work with a model" holds besides its turns. Null in `ChatDetail` for a chat of the first mode. */
export const ChatWorkView = z.object({
  scope: ChatScopeVersionView,
  /** Null when none are set (never, or cleared). */
  instructions: ChatInstructionsView.nullable(),
  /** Oldest first. */
  attachments: z.array(ChatAttachmentView),
  /** Files still being read before they are attached, oldest first: Preview and Send of their turn wait for them. */
  attaching: z.array(ChatAttachingView).optional(),
});
export type ChatWorkView = z.infer<typeof ChatWorkView>;
/**
 * `GET /v1/chats` (`read`): `mine=1` for the caller's own chats. `order`: `started` (the default), newest started first,
 * as before; `last_used`, last used first (`lastUsedAt`), so a chat started long ago and continued today comes first
 * (Home's "Where you stopped", ADR-0023 §9 item 2).
 */
export const ListChatsQuery = z.object({
  mine: z.enum(['0', '1']).default('0'),
  archived: z.enum(['true', 'false', 'all']).default('false'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  order: z.enum(['started', 'last_used']).default('started'),
});
export type ListChatsQuery = z.infer<typeof ListChatsQuery>;
/** `GET /v1/chats/:id` (`read`): its turns newest first, in pages; `before` asks for the turns before that one. */
export const ChatDetailQuery = z.object({
  before: z.coerce.number().int().min(2).max(CHAT_MAX_TURNS + 1).optional(),
  limit: z.coerce.number().int().min(1).max(CHAT_MAX_TURNS).default(10),
  /** The evidence of one question too (ChatEvidenceView): the view of the panel it is for. */
  evidence: z.enum(['where', 'marks', 'sent']).optional(),
  /** Its question; else the newest on this page with an answer, else the newest. */
  turn: z.coerce.number().int().min(1).max(CHAT_MAX_TURNS).optional(),
  /** `where`: the place of the answer it opens at, by the number of its citation's chip; else the first. */
  cite: z.coerce.number().int().min(1).max(200).optional(),
});
export type ChatDetailQuery = z.infer<typeof ChatDetailQuery>;
/**
 * What the chat page shows beside one question (ADR-0023 §4), read with the chat in one call (owner's page budget, 21 Dec
 * 2026: two rounds): what each part says is known only from the chat's own answer. Asked for with `?evidence=`.
 */
export const ChatEvidenceView = z.object({
  /** The question it is about; null in a chat with none. */
  turnNo: TurnNo.nullable(),
  /**
   * `where`: the passage the answer opens at, with the words around it and, in a conversation, who said it, in which
   * message and when. Null when that place is a record, is gone, or no part of the text holds it.
   */
  place: z.object({
    sourceId: Id, revisionId: Id, startChar: z.number().int().nonnegative(), endChar: z.number().int().positive(), sourceTitle: z.string(),
    before: z.string(), after: z.string(),
    message: z.object({ index: z.number().int().nonnegative(), speaker: z.string(), at: z.string().nullable() }).nullable(),
  }).nullable(),
  /** `sent`: what `GET /v1/ai/sent/:previewId` answers for the question; null when nothing was sent, or it is on its way. */
  sent: AiSentView.nullable(),
  /** The confirmed decisions marked in the chat that a decision in force has replaced. */
  replacedRecordIds: z.array(Id),
});
export type ChatEvidenceView = z.infer<typeof ChatEvidenceView>;
export const ChatDetail = ChatView.extend({
  turns: z.array(ChatTurnView),
  /** The `before` of the next page of earlier turns; null when there are none. */
  nextBefore: z.number().int().min(2).max(CHAT_MAX_TURNS).nullable(),
  /**
   * ADR-0020 §3 and §8: what the next turn's request no longer sends because it is never send to AI now (or gone), by
   * earlier turn answered by a provider: items, a withheld answer, a message that pastes never-send material.
   */
  leftOut: z.array(ChatLeftOut),
  /**
   * ADR-0020 §1 and §8: why the chat cannot send (the person marked it never send to AI), or that something it used is
   * never send to AI now and is no longer sent, with the answers that used it; null when neither.
   */
  neverSendNote: z.string().nullable(),
  /**
   * The one source a source chat is about, named so the chat page needs no call of its own (owner's page budget);
   * null for a workspace chat, when that source was deleted, and in AI context when it is never send to AI.
   */
  scopeSource: z.object({ id: Id, title: z.string(), aiAllowed: z.boolean() }).nullable(),
  /** ADR-0024: the scope, "Your own instructions" and the attachments of a chat of "Work with a model"; null otherwise. */
  work: ChatWorkView.nullable(),
  /** With `?evidence=` only; null in AI context, which has no such panel. */
  evidence: ChatEvidenceView.nullable().optional(),
});
export type ChatDetail = z.infer<typeof ChatDetail>;

// ----- Home in one call (owner's page budget, 21 Dec 2026) ------------------------------------------------------------

/**
 * `GET /v1/home` query. Home (ADR-0023 §4) reads its lists with these sizes: the files it shows (Files and folders' own
 * list, newest first), the changes, the person's own chats, how many stale decisions it names, and for how many of the
 * changed records it shows what replaced what. The files and changes are read in larger numbers when the person has
 * been here before (`sinceVisit…`), to count what came since. The changes are those since the person's previous visit,
 * or of the last seven days on a first visit.
 */
export const HomeQuery = z.strictObject({
  sourcesLimit: z.coerce.number().int().min(1).max(50).default(24),
  sinceVisitSourcesLimit: z.coerce.number().int().min(1).max(50).default(50),
  changesLimit: z.coerce.number().int().min(1).max(100).default(30),
  sinceVisitChangesLimit: z.coerce.number().int().min(1).max(100).default(100),
  /** The person's own chats, last used first (`order=last_used`). */
  chatsLimit: z.coerce.number().int().min(1).max(50).default(6),
  staleLimit: z.coerce.number().int().min(0).max(10).default(2),
  changedShown: z.coerce.number().int().min(0).max(20).default(5),
  /** "Where you stopped": what the person opened last (`GET /v1/me/recent?extent=true`), at most ten. */
  openedLimit: z.coerce.number().int().min(1).max(10).default(10),
  /** "Where you stopped": the person's own changes to records over `workDays` days (`GET /v1/changes?mine=1`). */
  workLimit: z.coerce.number().int().min(1).max(50).default(20),
  workDays: z.coerce.number().int().min(1).max(90).default(30),
});
export type HomeQuery = z.infer<typeof HomeQuery>;
/**
 * `GET /v1/home`: everything Home reads besides the frame (`POST /v1/frame`), in one call and alongside it, each part
 * as its own read answers it: `GET /v1/browse?limit=`, `GET /v1/changes?since=&limit=`, `GET /v1/chats?mine=1&limit=`,
 * `GET /v1/import-batches` (null for whoever may not bring anything in), `GET /v1/ai/status` (null unless the caller
 * may ask with AI: `propose`, `ai_execute` and AI on) and the total of `GET /v1/suggestions`. Of `GET /v1/decisions/current`
 * only what Home shows: how many there are, the first `staleLimit` stale ones, and those of the first `changedShown`
 * different records among the changes. `chatFilings`: where each listed chat is filed when its source is not among
 * the files listed. A person's page: an AI context gets `409 ai_not_allowed`.
 */
export const HomeResponse = z.object({
  version: z.string(),
  /**
   * When the person's previous visit ended, as `POST /v1/me/visit` (or the frame) answers it for this page, whichever
   * of the two calls comes first; null on a first visit.
   */
  previousVisitAt: IsoTime.nullable(),
  browse: BrowseResponse,
  /**
   * What changed (`GET /v1/changes`, at most the limit asked for, newest first), counted by record: how many different
   * records and how many different decisions changed, and the newest change of each of the first `changedShown`.
   */
  changed: z.object({
    records: z.number().int().nonnegative(),
    decisions: z.number().int().nonnegative(),
    latest: z.array(ChangeView),
  }),
  decisions: z.object({
    total: z.number().int().nonnegative(),
    stale: z.array(CurrentDecision),
    forChanges: z.array(CurrentDecision),
  }),
  /** The person's own chats, last used first (`GET /v1/chats?mine=1&order=last_used`). */
  chats: z.array(ChatView),
  /** Where each listed chat, and each source the person opened, is filed when it is not among the files listed. */
  chatFilings: z.array(SourceFiling),
  importBatches: z.array(ImportBatchView).nullable(),
  aiStatus: AiStatusResponse.nullable(),
  suggestionsWaiting: z.number().int().nonnegative(),
  /** What the person opened last, with how far they got (`GET /v1/me/recent?extent=true`); null for a token or the connector. */
  opened: RecentResponse.nullable(),
  /** The person's own changes to records (`GET /v1/changes?mine=1`); null for whoever may not propose. */
  work: z.array(ChangeView).nullable(),
  /**
   * For the records the person opened: those among the current decisions, and those waiting for review (of the first
   * 200), so "Where you stopped" can name each one's kind and place.
   */
  openedRecords: z.object({ decided: z.array(CurrentDecision), waiting: z.array(RecordSummary) }),
});
export type HomeResponse = z.infer<typeof HomeResponse>;

// ----- Files and folders in one call (owner's page budget, 21 Dec 2026) -------------------------------------------------

/**
 * `GET /v1/files/page` query: the list's place as `GET /v1/browse` takes it, the item whose details show (`item`; the
 * first one listed when left out), and how many of its waiting suggestions to give (`suggestionsLimit`).
 */
export const FilesPageQuery = BrowseQuery.extend({
  item: Id.optional(),
  suggestionsLimit: z.coerce.number().int().min(1).max(100).default(100),
}).strict();
export type FilesPageQuery = z.infer<typeof FilesPageQuery>;
/** How many sources each saved view holds, and how many there are in all, under the same `archived` filter. */
export const BrowseCounts = z.object({ everything: z.number().int().nonnegative(), views: z.record(BrowseView, z.number().int().nonnegative()) });
export type BrowseCounts = z.infer<typeof BrowseCounts>;
/**
 * `GET /v1/files/page`: Files and folders in one call. `projects` as `GET /v1/projects?archived=true`; `folders`: every
 * folder of a project in use, and of the archived project in view, as `GET /v1/folders?archived=true` gives them
 * (at most 1,000); `browse` as `GET /v1/browse`; `counts` for the tree; `hiddenArchived`: with `archived=active`, on the
 * first page of an empty place, how many archived files it holds (0 otherwise). `waiting`: the organising suggestions
 * waiting in this place (`total`, as `GET /v1/suggestions` with the place's folder or project; every one in saved views
 * and at the top) and for each listed source. `chosen`: the item whose details show, with where it is filed and its
 * waiting suggestions; null when the list is empty and none was asked for, a problem when the one asked for cannot be
 * read. `actors`: the names of everyone the chosen item's suggestions name. A person's page: an AI context gets
 * `409 ai_not_allowed`.
 */
export const FilesPageResponse = z.object({
  projects: z.array(ProjectView),
  folders: z.array(FolderView),
  browse: BrowseResponse,
  counts: BrowseCounts,
  hiddenArchived: z.number().int().nonnegative(),
  waiting: z.object({ total: z.number().int().nonnegative(), bySource: z.array(z.object({ sourceId: Id, count: z.number().int().nonnegative() })) }),
  chosen: z.union([
    z.object({ source: SourceView, filing: SourceFiling, suggestions: SuggestionsResponse }),
    z.object({ problem: z.object({ status: z.number().int(), error: z.string(), message: z.string() }) }),
  ]).nullable(),
  actors: z.array(z.object({ id: Id, displayName: z.string() })),
});
export type FilesPageResponse = z.infer<typeof FilesPageResponse>;

// ----- the Reader's context in one call (owner's page budget, 21 Dec 2026) ----------------------------------------------

/** How many current decisions a "Does it replace an earlier decision?" list shows with no words typed, and with words. */
export const REPLACE_SHOWN = 5;
export const REPLACE_FOUND = 20;
/**
 * `GET /v1/sources/:id/reader` query, alongside `GET /v1/sources/:id/reading`. `mark`: the open mark (its evidence id,
 * as the Reader's address names it), whose record comes with the answer; `replace`: the words typed to find the decision it replaces. `labels=1`: the label choices, for labelling a picked
 * passage; `find`: the words to find records to add it to; `addTo`: the record a passage is added to; `details=1`: what
 * the open Details show (the label choices with them). `pictureShown`: how many of each heading the current-picture
 * pane lists.
 */
/** How many sources found by title "Link to another source" offers. */
export const LINK_FIND_TITLES = 10;
export const ReaderQuery = z.strictObject({
  /** The version read, when not the newest: what POII already holds is of that version. */
  revisionId: Id.optional(),
  mark: Id.optional(),
  replace: z.string().max(200).optional(),
  labels: z.enum(['0', '1']).default('0'),
  find: z.string().max(200).optional(),
  addTo: Id.optional(),
  details: z.enum(['0', '1']).default('0'),
  /**
   * `0`: Details' source leaves out the newest version's text (`details.textLeftOut`): the Reader reads a page of it at
   * a time (`GET /v1/sources/:id/reading/page`), and quotes passages from `passageWords` (owner's page budget).
   */
  text: z.enum(['0', '1']).default('1'),
  pictureShown: z.coerce.number().int().min(0).max(10).default(3),
  nearby: z.coerce.number().int().min(1).max(50).default(30),
  /** Details' "Link to another source": words to find one by (its title, and the text by search), or the one chosen. */
  linkq: z.string().trim().max(200).optional(),
  linkTo: Id.optional(),
});
export type ReaderQuery = z.infer<typeof ReaderQuery>;
/** A record a decision in force replaced, with that decision: only what a mark and its card say. */
export const ReplacedByEntry = z.object({ recordId: Id, by: z.object({ id: Id, title: z.string() }) });
export type ReplacedByEntry = z.infer<typeof ReplacedByEntry>;
/** A problem with one part of a combined answer: the error the part's own endpoint would have answered. */
export const PartProblem = z.object({ problem: z.object({ status: z.number().int(), error: z.string(), message: z.string() }) });
export type PartProblem = z.infer<typeof PartProblem>;
/**
 * `GET /v1/sources/:id/reader`: everything the Reader shows besides the text and its marks, in one call. Each part as
 * its own read answers it: `filing` (`GET /v1/sources/:id/filing`), `nearby` (`GET /v1/browse` of the place the source
 * is read in, its home project's folder or project; null when filed nowhere), `assignments` (`GET /v1/assignments?
 * sourceId=`), `suggestions` (`GET /v1/suggestions?sourceId=`, at most 100) with `actors`, the names they and the
 * versions in Details give. Of the current decisions only what the Reader shows: how many and the first few, what each
 * replaced (`replacedBy`), the open mark's record's own (`selected`) and the decisions it may replace (`replaceChoices`).
 * Of the open questions and the week's changes, how many and the first few. Optional parts are null unless asked for.
 * A person's page: an AI context gets `409 ai_not_allowed`.
 */
export const ReaderContextResponse = z.object({
  filing: SourceFiling,
  /** `GET /v1/sources/:id/links` and `GET /v1/sources/:id/recognition?revisionId=`, for the head's line and Details. */
  links: z.array(LinkView),
  recognition: z.union([RecognitionView, PartProblem]),
  nearby: BrowseResponse.nullable(),
  assignments: z.array(AssignmentView),
  suggestions: SuggestionsResponse,
  /**
   * The words of the labelled and suggested passages above that are in the version read or the newest one, each once, the
   * first 100 in the text: at most 160 characters each, spaces folded, cut at a word.
   */
  passageWords: z.array(z.object({ revisionId: Id, startChar: z.number().int(), endChar: z.number().int(), text: z.string() })),
  actors: z.array(z.object({ id: Id, displayName: z.string() })),
  decisions: z.object({
    total: z.number().int().nonnegative(),
    shown: z.array(CurrentDecision),
    replacedBy: z.array(ReplacedByEntry),
    selected: CurrentDecision.nullable(),
    replaceChoices: z.object({ total: z.number().int().nonnegative(), shown: z.array(CurrentDecision) }).nullable(),
  }),
  openQuestions: z.object({ total: z.number().int().nonnegative(), shown: z.array(RecordSummary) }),
  changed: z.object({ records: z.number().int().nonnegative(), latest: z.array(ChangeView) }),
  record: z.union([RecordDetail, PartProblem]).nullable(),
  labels: z.array(LabelView).nullable(),
  found: z.union([SearchResponse, PartProblem]).nullable(),
  addTo: z.union([RecordDetail, PartProblem]).nullable(),
  details: z.object({
    source: SourceDetail,
    quoting: z.array(RecordSummary),
    replaceable: z.array(z.object({ id: Id, title: z.string(), kind: RecordKind })),
    /** Everyone "Write a record" may name as having said it (`GET /v1/actors`). */
    actors: z.array(ActorView),
    /** With `text=0`: `source.currentRevision.contentText` is empty. */
    textLeftOut: z.boolean(),
  }).nullable(),
  /**
   * With `linkq`: the sources whose title holds its words (`GET /v1/sources?archived=all&title=`, LINK_FIND_TITLES) and
   * the search's 20 best (`GET /v1/search?limit=20`). With `linkTo`: that source (`GET /v1/sources?ids=&archived=all`), or null.
   */
  linkFind: z.object({ byTitle: z.array(SourceView), byText: z.union([SearchResponse, PartProblem]) }).nullable(),
  linkTo: SourceView.nullable(),
  /**
   * When the source is a chat saved from a connected tool (ADR-0026 §2), else null: how faithful its words are, and the
   * messages saved but not in the readable copy yet, with when they show at the latest. `settlesBy` is null when none
   * waits, or while saving chats is off (nothing settles then, so nothing is promised).
   */
  savedChat: z.object({
    id: Id, fidelity: CaptureFidelity, waiting: z.number().int().nonnegative(), settlesBy: IsoTime.nullable(),
  }).nullable(),
});
export type ReaderContextResponse = z.infer<typeof ReaderContextResponse>;

// ----- A label's page in one call (owner's page budget, 21 Dec 2026) --------------------------------------------------

/** `GET /v1/labels/:id/page` query: the page of sources tagged with it (`offset`, `sourcesLimit`). */
export const LabelPageQuery = z.strictObject({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  sourcesLimit: z.coerce.number().int().min(1).max(50).default(50),
});
export type LabelPageQuery = z.infer<typeof LabelPageQuery>;
/**
 * `GET /v1/labels/:id/page`: what a label's page shows, read at once on the server. `label` as `GET /v1/labels/:id`
 * gives it; for a merged label only that (the page leads to the label it went into), the rest null. Otherwise the
 * topics it may be moved under (every topic, archived ones included, up to 500), its assignments with what each is on
 * (500, `include=targets`), the sources tagged with it (as `GET /v1/browse?labelId=`), its label suggestions (100), and
 * the names of who made, asked for and decided them.
 */
export const LabelPageResponse = z.object({
  label: LabelView,
  topics: z.array(LabelView).nullable(),
  assignments: z.array(AssignmentWithTarget).nullable(),
  browse: BrowseResponse.nullable(),
  suggestions: SuggestionsResponse.nullable(),
  actors: z.array(z.object({ id: Id, displayName: z.string() })),
});
export type LabelPageResponse = z.infer<typeof LabelPageResponse>;

// ----- A project's page in one call (owner's page budget, 21 Dec 2026) ------------------------------------------------

export const ProjectSection = z.enum(['overview', 'chats', 'files', 'records', 'connections']);
export type ProjectSection = z.infer<typeof ProjectSection>;
/** How many of each list a project's Overview shows. */
export const PROJECT_OVERVIEW_ROWS = 3;
/**
 * `GET /v1/projects/:id/page` query: the section shown, the sources it reads (`sourcesLimit`; Records reads only their
 * count) and, in Files and folders, their page (`offset`).
 */
export const ProjectPageQuery = z.strictObject({
  section: ProjectSection.default('overview'),
  sourcesLimit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  linksRead: z.coerce.number().int().min(1).max(200).default(50),
});
export type ProjectPageQuery = z.infer<typeof ProjectPageQuery>;
/**
 * `GET /v1/projects/:id/page`: what a project's page shows in its section, read at once. `project` as in
 * `GET /v1/projects?archived=true` (404 when it is not there). Overview: the first PROJECT_OVERVIEW_ROWS current
 * decisions and open questions of the project and how many suggestions wait there; Records: all of them. Every section:
 * the project's sources (`GET /v1/browse?projectId=&scope=all`). Files and folders: its folders. Connections: the import
 * batches (null for someone who may not bring things in), the connected assistants (actors that came through the
 * connector) and the links of the first `linksRead` sources (`GET /v1/links?sourceIds=`).
 */
export const ProjectPageResponse = z.object({
  project: ProjectView,
  decisions: z.array(CurrentDecision).nullable(),
  questions: z.array(RecordSummary).nullable(),
  browse: BrowseResponse,
  folders: z.array(FolderView).nullable(),
  waiting: z.number().int().nonnegative().nullable(),
  connections: z.object({
    batches: z.array(ImportBatchView).nullable(),
    connectors: z.array(ActorView),
    links: z.array(LinkView),
  }).nullable(),
});
export type ProjectPageResponse = z.infer<typeof ProjectPageResponse>;

// ----- A record's page in one call (owner's page budget, 21 Dec 2026) -------------------------------------------------

/** `GET /v1/records/:id/page` query: words to find among the decisions it may replace (`?replace=` on the page). */
export const RecordPageQuery = z.strictObject({ replace: z.string().trim().max(200).optional() });
export type RecordPageQuery = z.infer<typeof RecordPageQuery>;
/**
 * `GET /v1/records/:id/page`: what a record's page shows, read at once. `record` as `GET /v1/records/:id` (404 when it
 * is not there); every actor (the edit form names who said it); the other records quoting the source of its first
 * passage (`around`); for a confirmed record "Do your AI tools know?" (`knownBy`). For a decision that is not
 * rejected, of the decisions in force only what the page uses: this one's entry (`selected`), the decision that took its
 * place when an approval replaced it (`replacedBy`), and, when it names none it replaces, the decisions it may replace
 * (REPLACE_SHOWN of them, or REPLACE_FOUND matching `replace`), with how many there are.
 */
export const RecordPageResponse = z.object({
  record: RecordDetail,
  actors: z.array(ActorView),
  around: z.array(RecordSummary).nullable(),
  knownBy: z.union([RecordKnownBy, PartProblem]).nullable(),
  decisions: z.object({
    selected: CurrentDecision.nullable(),
    replacedBy: ReplacedByEntry.nullable(),
    replaceChoices: z.object({ total: z.number().int().nonnegative(), shown: z.array(CurrentDecision) }).nullable(),
  }).nullable(),
});
export type RecordPageResponse = z.infer<typeof RecordPageResponse>;

// ----- The current picture in one call (owner's page budget, 21 Dec 2026) ---------------------------------------------

/**
 * `GET /v1/picture/page` query: the area (`projectId`; one not in use counts as none) and the moment (`asOf`, as
 * `GET /v1/decisions/current`), the changes since (`since`, a moment, or `visit` for the end of the previous visit as
 * Home counts it), and how many of each list it sends (50 by default, at most 100).
 */
export const PicturePageQuery = z.strictObject({
  projectId: Id.optional(),
  asOf: IsoTime.optional(),
  since: z.union([IsoTime, z.literal('visit')]),
  decisionsLimit: z.coerce.number().int().min(1).max(100).default(50),
  questionsLimit: z.coerce.number().int().min(1).max(100).default(50),
  waitingShown: z.coerce.number().int().min(0).max(20).default(10),
  changesLimit: z.coerce.number().int().min(1).max(100).default(50),
});
export type PicturePageQuery = z.infer<typeof PicturePageQuery>;
const Counted = <T extends z.ZodTypeAny>(item: T) => z.object({ total: z.number().int().nonnegative(), items: z.array(item) });
/**
 * `GET /v1/picture/page`: the current picture as its page shows it. `projects`: the areas to choose from (in use, by
 * name); `areaId`: the one shown, or null for all. The first of the decisions in force and the open questions (with how
 * many there are), the first records waiting for review (with the exact count), the changes since `sinceAt`, and
 * `involved`: the decisions in force now that the page names as replacements, those that replaced a decision shown as it
 * was on a day and those a shown confirmation made current, in the order of `GET /v1/decisions/current`; for today and
 * every area, without those already among `decisions` (the same entries).
 */
export const PicturePageResponse = z.object({
  projects: z.array(z.object({ id: Id, name: z.string() })),
  areaId: Id.nullable(),
  sinceAt: IsoTime,
  decisions: Counted(CurrentDecision),
  questions: Counted(RecordSummary),
  waiting: Counted(RecordSummary),
  changes: z.array(ChangeView),
  involved: z.array(CurrentDecision),
});
export type PicturePageResponse = z.infer<typeof PicturePageResponse>;
// ADR-0027 work apps --------------------------------------------------------------------------------
// Apps POII reads from: GitHub, Slack, Jira, Google Drive and email. Off unless POII_WORK_APPS_ENABLED=true and its key is
// set; then every route below exists, otherwise each answers 404. What is read becomes a source, never a record: a
// person still marks, confirms and rejects. Not the connector of ADR-0015 §13, through which an assistant reads POII.

export const WorkApp = z.enum(['github', 'slack', 'jira', 'google_drive', 'email']);
export type WorkApp = z.infer<typeof WorkApp>;
/** How often a connection may be read in the background, in minutes: every hour, six hours or day. */
export const WORK_APP_INTERVALS = [60, 360, 1440] as const;
const WorkAppInterval = z.union([z.literal(60), z.literal(360), z.literal(1440)]);
/** The most connections one workspace holds; `GET /v1/connector-apps` returns them all in one reply. */
export const WORK_APPS_MAX = 20;
/** The most repositories, channels, projects or folders of one connection. */
export const WORK_APP_PLACES_MAX = 20;

const places = <T extends z.ZodType<string>>(item: T) => z.array(item).min(1).max(WORK_APP_PLACES_MAX)
  .refine(list => new Set(list).size === list.length, 'Each one only once');
/** Where a connection reads. Never a secret: the key is sent apart, kept encrypted and never returned. */
export const WorkAppSettings = z.discriminatedUnion('app', [
  z.strictObject({ app: z.literal('github'), repositories: places(z.string().regex(/^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/, 'Write a repository as owner/name')) }),
  z.strictObject({ app: z.literal('slack'), channels: places(z.string().regex(/^[CG][A-Z0-9]{6,20}$/, 'Write a channel as its ID, such as C0123456789')) }),
  z.strictObject({
    app: z.literal('jira'),
    /** The part before `.atlassian.net`. */
    site: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Write the part before .atlassian.net'),
    email: z.email().max(254),
    projects: places(z.string().regex(/^[A-Z][A-Z0-9_]{1,99}$/, 'Write a project as its key, such as SHOP')),
  }),
  /** Google Drive reads whatever is shared with the service account, so it names no places. */
  z.strictObject({ app: z.literal('google_drive') }),
  z.strictObject({
    app: z.literal('email'),
    /** The IMAP server; always over TLS on port 993. */
    host: z.string().max(253).regex(/^(?=.*[a-z])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, 'Write the IMAP server, such as imap.gmail.com'),
    user: z.string().min(1).max(254).regex(/^[^\u0000-\u001f\u007f]+$/),
    folders: places(z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/)),
  }),
]);
export type WorkAppSettings = z.infer<typeof WorkAppSettings>;

/** The token, password or key file of a connection. */
const WorkAppSecret = z.string().min(1).max(20_000);
export const CreateWorkAppRequest = z.strictObject({
  name: z.string().trim().min(1).max(100),
  settings: WorkAppSettings,
  secret: WorkAppSecret,
  /** false (the default) = never send to AI, for everything this connection brings in. */
  aiAllowed: z.boolean().default(false),
  /** Read by itself every `everyMinutes`; off by default, and then only when a person asks. */
  background: z.boolean().default(false),
  everyMinutes: WorkAppInterval.default(1440),
  /** Nothing older than this is read; the default is 30 days ago. */
  readFrom: IsoTime.optional(),
});
export type CreateWorkAppRequest = z.infer<typeof CreateWorkAppRequest>;
/** New `settings` need the `secret` again, so a stored key is never sent to a server it was not given for. */
export const UpdateWorkAppRequest = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  settings: WorkAppSettings.optional(),
  secret: WorkAppSecret.optional(),
  aiAllowed: z.boolean().optional(),
  background: z.boolean().optional(),
  everyMinutes: WorkAppInterval.optional(),
}).refine(v => Object.keys(v).length > 0, 'Nothing to change')
  .refine(v => v.settings === undefined || v.secret !== undefined, { message: 'Give the key again when changing where to read', path: ['secret'] });
export type UpdateWorkAppRequest = z.infer<typeof UpdateWorkAppRequest>;

/** What reading brought in: new sources, new revisions, items already held, and items left out. */
export const WorkAppCounts = z.object({
  added: z.number().int().nonnegative(), revised: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(), leftOut: z.number().int().nonnegative(),
});
export type WorkAppCounts = z.infer<typeof WorkAppCounts>;
export const WorkAppState = z.enum(['ready', 'reading', 'needs_attention']);
export type WorkAppState = z.infer<typeof WorkAppState>;
export const WorkAppView = z.object({
  id: Id,
  name: z.string(),
  settings: WorkAppSettings,
  /** Who the app says the key belongs to. */
  account: z.string(),
  aiAllowed: z.boolean(),
  background: z.boolean(),
  everyMinutes: z.number().int(),
  readFrom: IsoTime,
  /** `needs_attention`: the app refused the key or a place, and background reading waits until someone changes it. */
  state: WorkAppState,
  /** The job reading it now, or null. */
  jobId: Id.nullable(),
  /** When it last read to the end, or null. */
  lastReadAt: IsoTime.nullable(),
  /** When it reads next by itself, or null. */
  nextReadAt: IsoTime.nullable(),
  /** Everything it brought in so far. */
  totals: WorkAppCounts,
  /** The last failure, until a reading succeeds. */
  problem: z.object({ code: z.string(), message: z.string() }).nullable(),
  createdAt: IsoTime,
});
export type WorkAppView = z.infer<typeof WorkAppView>;
/** `GET /v1/connector-apps`: every connection, newest first, at most WORK_APPS_MAX. */
export const WorkAppsResponse = z.object({ items: z.array(WorkAppView), max: z.number().int() });
export type WorkAppsResponse = z.infer<typeof WorkAppsResponse>;
// end ADR-0027 work apps ----------------------------------------------------------------------------
