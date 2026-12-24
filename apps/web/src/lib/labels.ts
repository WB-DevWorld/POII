// The words people see for POII's codes (ADR-0014, docs/glossary.md).
//
// A `Vocabulary<Code>` must name every code of the contract and nothing else, so `tsc` fails when the
// contract gains a code without a label.
//
// Two layers: the codes in `@poii/contracts` are what the API, the MCP server, exports and agents use, and they
// never change here. Each code has exactly one label for people, defined only in this file. A page shows the
// label and keeps the code in `data-code` (and in the tooltip), so a test, a script or a curious reader can
// still see exactly which code a word stands for. Change a label here and in docs/glossary.md together.
import type {
  ReviewDueReason,
  VoteChoice,
  ReviewOutcome,
  RelationKind,
  AiAllowanceState,
  AiCapScope,
  AiOrganiseReply,
  AiConsentEndReason,
  AiConsentMode,
  AiConsentRenewal,
  AiConsentRequiredReason,
  AiConsentScopeReason,
  AiConsentState,
  AiConsentSubjectKind,
  AiOrganiseScope,
  AiOutcome,
  AiReplyCost,
  AiSentUnavailableReason,
  AiTask,
  AiTier,
  AssignmentMadeBy,
  AssignmentState,
  AssignmentView,
  CaptureChatState,
  CaptureConnectionState,
  CaptureFidelity,
  CaptureNeverSendReason,
  CaptureRefusedReason,
  CaptureSaves,
  CaptureTool,
  CaptureWay,
  ChatChatsScopeKind,
  ChatCitationLabel,
  AuditArea,
  ChatCoverage,
  ChatFilesScopeKind,
  ChatItemLabel,
  ChatMode,
  ChatReadKind,
  ChatReadOutcome,
  ChatReadRefusal,
  ChatRoundEnd,
  ChatScopeKind,
  ChatStatementBasis,
  ChatTurnState,
  ChatTurnStopCode,
  ConnectorClientView,
  ConnectorGrantState,
  ConnectorScope,
  WorkApp,
  WorkAppState,
  ConversationImportOutcome,
  ConversationImportState,
  ImportBatchView,
  ImportDecision,
  ImportItemStatus,
  ImportItemView,
  ActorKind,
  AnchorResult,
  Authority,
  BrowseView,
  EvidenceRole,
  FileLeftOutKind,
  FilePartKind,
  FilePartState,
  FileReadReason,
  FileReadState,
  IdentifierKind,
  KnownByState,
  LabelKind,
  LifecycleStatus,
  LinkKind,
  LinkMadeBy,
  MemberRole,
  MentionType,
  OpenedKind,
  OpeningScreen,
  OrganiseRunSourceOutcome,
  OrganiseRunStop,
  PlaceKind,
  RawJsonKind,
  RecordKind,
  ReviewState,
  RevisionFromOriginalResult,
  RuleAction,
  RuleCondition,
  ShareLinkKind,
  ShareLinkState,
  ShareViewerClient,
  SourceRawExport,
  SourceView,
  StatedRole,
  StatementMode,
  SuggestionKind,
  TimeStatus,
} from '@poii/contracts';
import type { ReaderView } from './raw-views';
import type { ThemeChoice } from './theme';

export type Term = { label: string; meaning: string };

type Vocabulary<C extends string> = Record<C, Term>;

export const recordKindTerms: Vocabulary<RecordKind> = {
  fact: { label: 'Fact', meaning: 'Something that is or was true.' },
  requirement: { label: 'Requirement', meaning: 'Something that must be true or must be done.' },
  decision: { label: 'Decision', meaning: 'A choice that was made.' },
  question: { label: 'Open question', meaning: 'Something not yet answered or decided.' },
};

/**
 * A shape for each kind, shown beside its word and in its colour, so a kind never depends on colour alone (the
 * reading-first sketches: "kind is shown by word, shape and colour together"). Decorative: always aria-hidden.
 */
export const recordKindShapes: Record<RecordKind, string> = { decision: '◆', requirement: '■', fact: '●', question: '▲' };

/** The kinds counted in a heading ("Decisions · 3"). */
export const recordKindPlurals: Record<RecordKind, string> = {
  fact: 'Facts',
  requirement: 'Requirements',
  decision: 'Decisions',
  question: 'Open questions',
};

/** The shape for a kind; a code this table does not know gets none. */
export function shapeOf(kind: string): string {
  return (recordKindShapes as Record<string, string>)[kind] ?? '';
}

export const reviewStateTerms: Vocabulary<ReviewState> = {
  candidate: {
    label: 'Awaiting review',
    meaning: 'Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed.',
  },
  confirmed: { label: 'Confirmed', meaning: 'A person with authority confirmed it. The confirmation is recorded with name and time.' },
  rejected: { label: 'Rejected', meaning: 'A person with authority rejected it, with a reason. It is kept for history.' },
};

export const lifecycleStatusTerms: Vocabulary<LifecycleStatus> = {
  proposed: { label: 'Proposed', meaning: 'Suggested, not decided.' },
  decided: { label: 'Decided', meaning: 'Agreed, not yet carried out.' },
  implemented: { label: 'Implemented', meaning: 'Carried out or put in place.' },
  observed: { label: 'Seen in practice', meaning: 'Someone saw it to be true in reality, at the observed time.' },
  unknown: { label: 'Stage not known', meaning: 'Nobody has said where it stands. Not the same as "no".' },
};

export const statedRoleTerms: Vocabulary<StatedRole> = {
  owner: { label: 'Owner', meaning: 'The workspace owner said it.' },
  assistant: { label: 'AI assistant', meaning: 'An AI assistant said or wrote it. Never counts as the owner speaking.' },
  third_party: { label: 'Someone else', meaning: 'A person other than the owner said it, such as a colleague or supplier.' },
  unknown: { label: 'Role not known', meaning: 'It is not recorded in which role it was said.' },
};

export const statementModeTerms: Vocabulary<StatementMode> = {
  quoted: { label: 'Exact quote', meaning: 'The words are quoted exactly from the source.' },
  pasted: { label: 'Pasted text', meaning: 'Text pasted in as it was, for example from a chat.' },
  paraphrased: { label: 'In other words', meaning: 'A summary or paraphrase of what the source says.' },
  ai_extracted: { label: 'Drafted by AI', meaning: 'An AI drafted it from the source. It stays awaiting review until a person confirms it.' },
};

export const timeStatusTerms: Vocabulary<TimeStatus> = {
  known: { label: 'Known', meaning: 'The time is known and recorded.' },
  unknown: { label: 'Not known', meaning: 'Nobody has recorded the time. Not the same as "never".' },
  not_applicable: { label: 'Not applicable', meaning: 'A time does not make sense for this record.' },
  conflicting: { label: 'Sources disagree', meaning: 'Sources give different times. Each competing value is listed.' },
};

export const actorKindTerms: Vocabulary<ActorKind> = {
  person: { label: 'Person', meaning: 'A human.' },
  ai_assistant: { label: 'AI assistant', meaning: 'An AI assistant such as ChatGPT or Claude.' },
  agent_token: { label: 'Agent with a token', meaning: 'A program or AI agent using an access token.' },
  system: { label: 'POII itself', meaning: 'A change POII made on its own, such as re-anchoring a passage.' },
};

export const authorityTerms: Vocabulary<Authority> = {
  owner: { label: 'owner', meaning: 'The workspace owner, who can confirm anything.' },
  delegated: { label: 'delegated', meaning: 'Someone the owner gave authority to confirm.' },
};

/** A person's role in the workspace (ADR-0016): fixed when they join; to change it, remove them and invite them again. */
export const memberRoleTerms: Vocabulary<MemberRole> = {
  owner: { label: 'Owner', meaning: 'Can do everything, including inviting and removing people. There is one owner, who cannot be removed.' },
  admin: {
    label: 'Admin',
    meaning: 'Does what an approver does and runs the team: invites and removes people, changes roles and reads the audit log. Cannot delete, back up, share links, use AI or change limits, and cannot make or change another admin.',
  },
  approver: {
    label: 'Approver',
    meaning: 'Reads everything, adds sources and records, and confirms or rejects them. Their confirmations are recorded as delegated and name them. Uses AI only when the owner allows it.',
  },
  viewer: { label: 'Viewer', meaning: 'Reads everything and changes nothing.' },
};

/** The audit log (ADR-0016 §4): what an event is about. */
export const auditAreaTerms: Vocabulary<AuditArea> = {
  access: { label: 'People and access', meaning: 'Sign-ins, people, roles, invitations, tokens, connected assistants and settings.' },
  ai: { label: 'AI', meaning: 'What was sent to AI or refused, its limits and approvals.' },
  out: { label: 'What left POII', meaning: 'Exports, shared links, backups and restores, and downloads of the audit log.' },
  content: { label: 'Content', meaning: 'Sources, records, labels, files and folders, chats and background work.' },
};

export const evidenceRoleTerms: Vocabulary<EvidenceRole> = {
  primary: { label: 'Main evidence', meaning: 'The passage the record mainly rests on.' },
  supporting: { label: 'Supporting', meaning: 'A passage that backs the record up.' },
};

export const anchorResultTerms: Vocabulary<AnchorResult> = {
  exact: { label: 'Passage unchanged', meaning: 'The quoted passage is still in the source exactly as cited.' },
  moved: { label: 'Passage moved', meaning: 'The source changed; the passage was found at a new place.' },
  lost: { label: 'Passage not found', meaning: 'The source changed and the passage is no longer in it. Check the record.' },
};

/** How a record held up when someone checked it again (`outcome`; off unless POII_REVIEWS_ENABLED=true). */
export const reviewOutcomeTerms: Vocabulary<ReviewOutcome> = {
  still_holds: { label: 'Still holds', meaning: 'Checked again: it is still true and still followed.' },
  partly_holds: { label: 'Partly holds', meaning: 'Checked again: some of it is still true; the note says what changed.' },
  did_not_hold: { label: 'Did not hold', meaning: 'Checked again: it is no longer true or no longer followed. Replace it if something else was decided.' },
  could_not_tell: { label: 'Could not tell', meaning: 'Looked again but could not tell whether it still holds. It stays due for a check.' },
};

/** Why a record is due for a check (`reason`). */
export const reviewDueReasonTerms: Vocabulary<ReviewDueReason> = {
  review_date: { label: 'Check date reached', meaning: 'The date someone set to check it again has come.' },
  unchecked: { label: 'Not checked for a while', meaning: 'Nobody has confirmed or checked it for the chosen number of days.' },
};

/** A person's vote on a record put to a vote (`choice`; off unless POII_VOTES_ENABLED=true). */
export const voteChoiceTerms: Vocabulary<VoteChoice> = {
  agree: { label: 'Agree', meaning: 'Voted for confirming it as it stands.' },
  disagree: { label: 'Disagree', meaning: 'Voted against confirming it as it stands; the reason says why.' },
  abstain: { label: 'Abstain', meaning: 'Took part without voting for or against.' },
};

/** How another record relates to a record (`relations`; off unless POII_RELATED_RECORDS_ENABLED=true). */
export const relationKindTerms: Vocabulary<RelationKind> = {
  replaces: { label: 'Replaces', meaning: 'This record takes over from the other one once confirmed.' },
  replaced_by: { label: 'Replaced by', meaning: 'The other record takes over from this one once confirmed.' },
  same_source: { label: 'Same source', meaning: 'Both records quote passages of the same source.' },
  same_label: { label: 'Same label', meaning: 'Both records carry the same confirmed label.' },
};

/** Record history entries (`changeKind`). Not a contract enum export, so listed here with the API's values. */
export const changeKindTerms: Record<string, Term> = {
  create: { label: 'Created', meaning: 'The record was saved for the first time.' },
  edit: { label: 'Edited', meaning: 'Wording, attribution or times changed.' },
  confirm: { label: 'Confirmed', meaning: 'A person with authority confirmed it.' },
  reject: { label: 'Rejected', meaning: 'A person with authority rejected it.' },
  supersede: { label: 'Replacement linked', meaning: 'It was linked as the replacement of an earlier record.' },
  status: { label: 'Stage changed', meaning: 'Its stage or observed time changed.' },
  evidence: { label: 'Evidence changed', meaning: 'A quoted passage was added or removed.' },
};

/** Access token status (`TokenView.status`). */
export const tokenStatusTerms: Record<'active' | 'expired' | 'revoked', Term> = {
  active: { label: 'Active', meaning: 'The token works until it expires or is revoked.' },
  expired: { label: 'Expired', meaning: 'The token reached its end date and no longer works.' },
  revoked: { label: 'Revoked', meaning: 'A person stopped the token; it no longer works.' },
};

/** What a share link shows (`ShareLinkView.kind`, ADR-0016 slice 2). */
export const shareKindTerms: Vocabulary<ShareLinkKind> = {
  conversation: { label: 'Conversation', meaning: 'A conversation or document as it reads now, with the marks a person confirmed.' },
  story: { label: 'Story of a record', meaning: 'One confirmed record: what it says, who said it, who confirmed it, its quoted evidence and its history.' },
  picture: { label: 'Current picture', meaning: 'The decisions in force and the open questions, worked out each time the link is opened; for every project or one.' },
  context_pack: { label: 'Context pack', meaning: 'A context pack made on the Export page, as it was made.' },
};

/** Whether a share link still opens (`ShareLinkView.state`). */
export const shareLinkStateTerms: Vocabulary<ShareLinkState> = {
  active: { label: 'Open', meaning: 'Anyone who has the link can read the item until the link expires or is turned off.' },
  expired: { label: 'Expired', meaning: 'The link reached its end date and no longer opens.' },
  revoked: { label: 'Turned off', meaning: 'The owner turned the link off; it no longer opens.' },
};

/** What opened a share link, as POII tells from the visitor's browser (`ShareViewEntry.client`); nothing else is kept. */
export const shareViewerClientTerms: Vocabulary<ShareViewerClient> = {
  browser_desktop: { label: 'Browser on a computer', meaning: 'Someone opened the link in a browser on a computer.' },
  browser_mobile: { label: 'Browser on a phone', meaning: 'Someone opened the link in a browser on a phone or tablet.' },
  bot: { label: 'Link preview or robot', meaning: 'A chat app making a preview of the link, or a program that reads pages by itself.' },
  other: { label: 'Something else', meaning: 'A program POII could not tell apart.' },
};

/**
 * "Do your AI tools know?" on a record's page (`/v1/records/:id/known-by`): what one export for AI tools says about
 * the record, compared with the record as it stands.
 */
export const knownByStateTerms: Vocabulary<KnownByState> = {
  up_to_date: { label: 'Up to date', meaning: 'Made after the record last changed, and it shows the record as it stands.' },
  out_of_date: {
    label: 'Out of date',
    meaning: 'Made before the record last changed, or it still shows a replaced record as current. Make a new one.',
  },
  withheld: { label: 'Withheld: never sent to AI', meaning: 'Left out on purpose: the record quotes a source marked "Never send to AI".' },
  not_included: { label: 'Not included', meaning: 'It does not hold this record: it was not chosen, or this kind of record never goes in.' },
};

/** Staleness of a current decision (`/v1/decisions/current`). */
export const stalenessTerms: Record<'observed' | 'stale' | 'unknown', Term> = {
  observed: { label: 'Recently seen', meaning: 'Someone saw it in practice recently.' },
  stale: { label: 'Not seen lately', meaning: 'Last seen in practice a while ago. Worth checking it still holds.' },
  unknown: { label: 'Never checked', meaning: 'Nobody has recorded seeing it in practice.' },
};

/**
 * Where a question in "Still open" on the current picture stands (`/v1/questions/open`). Derived, not a contract field:
 * `open` is a confirmed question that nothing has answered; one not yet confirmed shows the review word instead.
 */
export const questionStateTerms: Record<'open' | 'candidate', Term> = {
  open: { label: 'Open', meaning: 'A confirmed question that nobody has answered or decided yet.' },
  candidate: reviewStateTerms.candidate,
};

/**
 * How a marked passage shows its record in the reading view (ADR-0015 §3). Derived, not a contract field:
 * `replaced` is a confirmed record with a confirmed successor (lib/reading.ts markStateOf); the others are its
 * `reviewState`. The words for `candidate`, `confirmed` and `rejected` are the review words.
 */
export const markStateTerms: Record<'candidate' | 'confirmed' | 'replaced' | 'rejected', Term> = {
  candidate: reviewStateTerms.candidate,
  confirmed: reviewStateTerms.confirmed,
  replaced: { label: 'Replaced', meaning: 'Confirmed once, then replaced by a confirmed record. Kept for history; no longer current.' },
  rejected: reviewStateTerms.rejected,
};

/**
 * ADR-0023 §8: the ways the Reader shows an imported conversation whose raw export POII holds (`?view=`, lib/raw-views.ts).
 * Not an API field: the address of the Reader.
 */
export const readerViewTerms: Vocabulary<ReaderView> = {
  read: { label: 'Read', meaning: 'The readable copy POII made from the conversation: its messages in order, with the marks on it.' },
  structure: { label: 'Structure', meaning: 'The raw export read as JSON and shown as a tree of its fields and lists, one part at a time.' },
  raw: { label: 'Raw', meaning: 'The raw export exactly as POII holds it, byte for byte as it sat in the export, shown as text.' },
  side_by_side: { label: 'Side by side', meaning: 'Read and Raw next to each other.' },
};

/** ADR-0023 §8: what POII holds of an imported conversation's raw export (`rawExport.state` on a source). */
export const rawExportStateTerms: Vocabulary<SourceRawExport['state']> = {
  held: { label: 'Raw export held', meaning: 'POII holds the exact bytes of this conversation as they sat in the export, every branch included. The readable copy was made from them.' },
  not_held: {
    label: 'Raw export not held',
    meaning: 'POII holds the readable copy only: the conversation was brought in before raw exports were kept and its upload is gone, or it was sent to POII already read, without its file.',
  },
  not_applicable: { label: 'No raw export', meaning: 'Not a conversation brought in from a ChatGPT or Claude export, so there is no raw export.' },
};

/**
 * ADR-0023 §8: what came of asking for a new readable copy of a conversation from its raw export
 * (`POST /v1/sources/:id/revisions/from-original`, the job's `result.outcome`).
 */
export const readableCopyOutcomeTerms: Vocabulary<RevisionFromOriginalResult['outcome']> = {
  revision_added: {
    label: 'New version made',
    meaning: 'The current importer made other text from the raw export, so the new readable copy is a new version of the source. Marks moved with it where the words are the same.',
  },
  same_text: {
    label: 'Same text, no new version',
    meaning: 'The current importer makes exactly the text this version already holds, so no new version was made. POII notes that the current importer made it.',
  },
};

/** The kinds of value the Structure view names (JSON's own six, RawJsonKind). */
export const jsonKindTerms: Vocabulary<RawJsonKind> = {
  object: { label: 'Fields', meaning: 'A group of named values (a JSON object).' },
  array: { label: 'List', meaning: 'Values in order (a JSON array).' },
  string: { label: 'Text', meaning: 'A piece of text (a JSON string).' },
  number: { label: 'Number', meaning: 'A number, as the export writes it.' },
  boolean: { label: 'True or false', meaning: 'A yes-or-no value (JSON true or false).' },
  null: { label: 'Empty', meaning: 'No value (JSON null).' },
};

/** Import library (ADR-0015 §4): how an item relates to what POII already holds. */
export const importStateTerms: Vocabulary<ConversationImportState> = {
  new: { label: 'New', meaning: 'POII does not hold this conversation yet.' },
  unchanged: { label: 'Already in POII', meaning: 'POII holds exactly this conversation; bringing it in again changes nothing.' },
  changed: { label: 'Changed since', meaning: 'POII holds an earlier version; bringing it in adds this one as a new version.' },
  older: { label: 'Older than POII’s copy', meaning: 'POII holds a later version of this conversation; nothing changes.' },
  deleted: { label: 'Deleted in POII', meaning: 'It was deleted in POII; bringing it in again does not bring it back.' },
};

/** Import library: what you chose for an item. */
export const importDecisionTerms: Vocabulary<ImportDecision> = {
  undecided: { label: 'Not decided', meaning: 'Nobody has chosen what to do with it yet.' },
  bring_in: { label: 'Bring in', meaning: 'Chosen to be imported as a source.' },
  skip: { label: 'Skip', meaning: 'Chosen not to be imported. It stays in the library.' },
  later: { label: 'Later', meaning: 'Set aside to decide later.' },
};

/** Import library: whether an item was imported. */
export const importItemStatusTerms: Vocabulary<ImportItemStatus> = {
  not_imported: { label: 'Not imported', meaning: 'Not imported yet.' },
  queued: { label: 'Waiting to import', meaning: 'Chosen and waiting for the import to reach it.' },
  imported: { label: 'Imported', meaning: 'Imported: it is a source in POII now.' },
  failed: { label: 'Import failed', meaning: 'The import could not bring it in; the reason is shown with it.' },
};

/** What importing a conversation did. */
export const importOutcomeTerms: Vocabulary<ConversationImportOutcome> = {
  created: { label: 'New source', meaning: 'It became a new source.' },
  revised: { label: 'New version', meaning: 'It was added as a new version of the source POII held.' },
  unchanged: { label: 'No change', meaning: 'POII already held exactly this; nothing changed.' },
  older_revision: { label: 'Older copy, no change', meaning: 'POII holds a later version; nothing changed.' },
  deleted_skipped: { label: 'Skipped: deleted in POII', meaning: 'It was deleted in POII, so it was not brought back.' },
  duplicate_content: { label: 'Same text already in POII', meaning: 'POII already held the same text in another source; nothing new was stored.' },
};

/** Import library: how far POII has read an upload (`ImportBatchView.status`). */
export const importBatchStatusTerms: Vocabulary<ImportBatchView['status']> = {
  reading: { label: 'Being read', meaning: 'POII is still listing what is in the upload. Nothing is imported meanwhile.' },
  ready: { label: 'Read', meaning: 'POII has listed the conversations and documents in the upload; you choose what to bring in.' },
  failed: { label: 'Could not be read', meaning: 'POII could not read the upload. The file is kept as it arrived, and the reason is shown with it.' },
};

/** Import library: what an item of an upload is (`ImportItemView.kind`). */
export const importItemKindTerms: Vocabulary<ImportItemView['kind']> = {
  conversation: { label: 'Conversation', meaning: 'A chat from a ChatGPT or Claude export.' },
  document: { label: 'Document', meaning: 'A Markdown or text file that was uploaded.' },
};

/**
 * What an export is (the Export page). `context_pack` and `backup` are the `kind` of an export run; `agent_instructions`
 * is derived: a `context_pack` run whose manifest format is `poii.agent-instructions`.
 */
export const exportKindTerms: Record<'context_pack' | 'agent_instructions' | 'backup', Term> = {
  context_pack: { label: 'Context pack', meaning: 'Records with the passages they quote, as Markdown and JSON, for a colleague or an AI to read.' },
  agent_instructions: {
    label: 'Agent instructions',
    meaning: 'The current decisions and requirements as AGENTS.md and CLAUDE.md, for a coding agent in another repository.',
  },
  backup: { label: 'Backup', meaning: 'A backup of the whole workspace, listed with the other exports. It is made, downloaded and restored on the Backup page.' },
};

/**
 * Why a context pack lists a source as included, left out or not possible to include (`reason` in the pack's manifest).
 * A plain string in the contract, so listed here with the API's values.
 */
export const packSourceReasonTerms: Record<string, Term> = {
  cited: { label: 'Quoted by a record', meaning: 'A record in the pack quotes this source.' },
  archived: { label: 'Archived', meaning: 'The source is archived, so the pack leaves it out.' },
  filtered: { label: 'Not chosen', meaning: 'The pack was asked for chosen sources only, and this one was not among them.' },
  never_send_to_ai: {
    label: 'Never sent to AI',
    meaning: 'The pack is for an AI and the source is marked "Never send to AI", so it and the records quoting it are left out. Its title is withheld too.',
  },
  deleted: { label: 'Deleted', meaning: 'The source was deleted. POII kept a note that it existed, not its text.' },
  not_found: { label: 'No longer in POII', meaning: 'POII holds no source with this id any more.' },
};

/** How a source came into POII (`SourceView.kind`). */
export const sourceKindTerms: Vocabulary<SourceView['kind']> = {
  paste: { label: 'Pasted', meaning: 'Text pasted into POII.' },
  upload: { label: 'Uploaded file', meaning: 'A file uploaded to POII. The file is kept exactly as it was.' },
  import: { label: 'Chat import', meaning: 'A conversation brought in from a ChatGPT or Claude export, or from the import library.' },
  chat: { label: 'Ask POII chat', meaning: 'A chat with Ask POII, kept as a source: your questions and its answers, each answer with the sources it used.' },
};

/**
 * Saved views in Files and folders (ADR-0015 §5, `GET /v1/browse?view=`). They fill themselves from the records;
 * nothing is moved or copied into them.
 */
export const browseViewTerms: Vocabulary<BrowseView> = {
  decided_now: { label: 'Decided now', meaning: 'Sources quoted by a decision that is confirmed and current.' },
  waiting: { label: 'Waiting for me', meaning: 'Sources with suggestions still to confirm or reject.' },
  replaced: { label: 'Replaced decisions', meaning: 'Sources quoted by a confirmed record that a newer confirmed record replaced.' },
  never_sent: { label: 'Never sent to AI', meaning: 'Sources POII never sends, or anything taken from them, to an AI provider.' },
  unfiled: { label: 'Not in a folder yet', meaning: 'Sources not filed in any project or folder yet. They are kept and searchable all the same.' },
};

/** Where POII opens for a person (`PersonSettings.openingScreen`, ADR-0015 §1 and §5). */
export const openingScreenTerms: Vocabulary<OpeningScreen> = {
  // The code stays `start` (codes are never renamed for wording, ADR-0014 §1); Home replaced Start (ADR-0023 §4).
  start: { label: 'Home', meaning: 'Opens on Home: ask, bring something in, carry on where you stopped, see what changed.' },
  files: { label: 'Files and folders', meaning: 'Opens on Files and folders: projects, folders and saved views.' },
  ask: { label: 'Ask POII', meaning: 'Opens on Ask POII: ask a question, answered from confirmed records first.' },
};

/**
 * What a person opened (`RecentItem.kind`, `GET /v1/me/recent`, ADR-0023 §9 item 2): Home's "Where you stopped" says it
 * of an item when it knows nothing closer (how a source came in, the kind of a record).
 */
export const openedKindTerms: Vocabulary<OpenedKind> = {
  source: { label: 'Source', meaning: 'A conversation or a document in POII: pasted, uploaded or brought in from an export.' },
  record: { label: 'Record', meaning: 'A fact, requirement, decision or open question, quoted from where it was said.' },
  chat: { label: 'Ask POII chat', meaning: 'A chat with Ask POII: your questions and its answers.' },
};

/**
 * Light or dark colours (ADR-0023 §3, lib/theme.ts). A choice kept on the device in a cookie: not a field of the
 * API and not an account setting, so it is not in the `glossary` list below, which names API fields.
 * docs/glossary.md lists it under "Theme".
 */
export const themeTitle = 'Theme';
export const themeChoiceTerms: Vocabulary<ThemeChoice> = {
  device: { label: 'As the device', meaning: 'Light or dark, as this phone or computer is set.' },
  light: { label: 'Light', meaning: 'Light colours, however the device is set.' },
  dark: { label: 'Dark', meaning: 'Dark colours, however the device is set.' },
};

/**
 * Typed links between sources (ADR-0015 §6, recognition level 7). Every kind except "same as" reads from one source
 * to the other: the from-source replaces, supports or contradicts the to-source, mentions it, or comes from it.
 */
export const linkKindTerms: Vocabulary<LinkKind> = {
  same_as: { label: 'Same as', meaning: 'Both are the same source, for example one chat saved twice. It has no direction.' },
  replaces: { label: 'Replaces', meaning: 'One source takes over from the other, such as a newer version of a document.' },
  supports: { label: 'Supports', meaning: 'One source backs up what the other says.' },
  contradicts: { label: 'Contradicts', meaning: 'One source says something that goes against the other.' },
  mentions: { label: 'Mentions', meaning: 'One source refers to the other.' },
  comes_from: { label: 'Comes from', meaning: 'One source was taken or made from the other, such as a summary of a chat.' },
};

/**
 * How a link reads on one source's page: `fromThis` when this source is the from-source, `toThis` when it is the
 * to-source. `{other}` stands for the other source. "Same as" has no direction, so both read the same.
 */
export const linkKindPhrases: Record<LinkKind, { fromThis: string; toThis: string }> = {
  same_as: { fromThis: 'Same as {other}', toThis: 'Same as {other}' },
  replaces: { fromThis: 'This replaces {other}', toThis: '{other} replaces this' },
  supports: { fromThis: 'This supports {other}', toThis: '{other} supports this' },
  contradicts: { fromThis: 'This contradicts {other}', toThis: '{other} contradicts this' },
  mentions: { fromThis: 'This mentions {other}', toThis: '{other} mentions this' },
  comes_from: { fromThis: 'This comes from {other}', toThis: '{other} comes from this' },
};

/** Who made a link (`LinkView.madeBy`). Only a person with authority confirms or rejects a suggestion. */
export const linkMadeByTerms: Vocabulary<LinkMadeBy> = {
  person: { label: 'Linked by a person', meaning: 'A person with authority linked the two sources. The link counts at once.' },
  agent: { label: 'Suggested by an agent', meaning: 'A program or AI agent with a token suggested it. It waits for a person with authority.' },
  recognition: {
    label: 'Suggested by POII',
    meaning: 'When a source arrived, POII found the same text, or the same link, DOI, ISBN, or title and author, and suggested it.',
  },
  ai: { label: 'Suggested by AI', meaning: 'An AI suggested it. It waits for a person with authority to confirm or reject it.' },
};

/** What identifies a source (ADR-0015 §6, recognition level 5), from its origin and, for a document, its first page. */
export const identifierKindTerms: Vocabulary<IdentifierKind> = {
  url: { label: 'Link', meaning: 'The web address it came from, cleaned: without http, www., tracking parameters and the like.' },
  doi: { label: 'DOI', meaning: 'A Digital Object Identifier, the number papers and reports are cited by.' },
  isbn: { label: 'ISBN', meaning: 'A book number, always written as ISBN-13.' },
  title_author: { label: 'Title and author', meaning: 'The title together with the author, when its origin names an author.' },
};

/** Topics, tags and mentions (ADR-0015 §6): one table of labels with a kind. */
export const labelKindTerms: Vocabulary<LabelKind> = {
  topic: { label: 'Topic', meaning: 'A subject in one shared tree. A topic can sit under a broader topic and has synonyms.' },
  tag: { label: 'Tag', meaning: 'A quick label of your own. Tags can be merged, and a tag can become a topic.' },
  mention: { label: 'Mention', meaning: 'Names a person, app, technology, organisation, link or publication that comes up.' },
};

/** What a mention names (`LabelView.mentionType`). */
export const mentionTypeTerms: Vocabulary<MentionType> = {
  person: { label: 'Person', meaning: 'A person who is named.' },
  app: { label: 'App', meaning: 'An app or online service.' },
  technology: { label: 'Technology', meaning: 'A technology, tool or method.' },
  organisation: { label: 'Organisation', meaning: 'A company, team, club or public body.' },
  link: { label: 'Link', meaning: 'A web address.' },
  publication: { label: 'Publication', meaning: 'A book, article, paper or other publication.' },
};

/** Whether a label on something is suggested, confirmed or rejected (`AssignmentView.state`). */
export const assignmentStateTerms: Vocabulary<AssignmentState> = {
  suggested: { label: 'Suggested', meaning: 'An agent or an AI suggested this label here. It waits until a person with authority confirms or rejects it.' },
  confirmed: { label: 'Confirmed', meaning: 'The label is on it: a person with authority put it there or confirmed it, or one of your rules did.' },
  rejected: { label: 'Rejected', meaning: 'A person with authority rejected this suggestion. It is kept, so the same suggestion does not come back.' },
};

/** Who or what put a label on something (`AssignmentView.madeBy`). */
export const assignmentMadeByTerms: Vocabulary<AssignmentMadeBy> = {
  person: { label: 'By a person', meaning: 'A person with authority put the label there.' },
  agent: { label: 'By an agent', meaning: 'An agent with an owner token suggested it. An agent only suggests.' },
  rule: { label: 'By rule', meaning: 'One of your rules put it there. Undoing the rule takes it out again.' },
  ai: { label: 'By AI', meaning: 'An AI suggested it when a person asked it to organise a source. It waits for a person with authority to confirm or reject it.' },
};

/** What a label is on (`AssignmentView.target`). */
export const assignmentTargetTerms: Vocabulary<AssignmentView['target']> = {
  source: { label: 'On a source', meaning: 'The label is on a whole source.' },
  passage: { label: 'On a passage', meaning: 'The label is on an exact passage of one version of a source.' },
  record: { label: 'On a record', meaning: 'The label is on a record.' },
};

/**
 * ADR-0021: what an organising suggestion is (`SuggestionView.kind`). Nothing is created, labelled or filed until a person
 * with authority confirms it.
 */
export const suggestionKindTerms: Vocabulary<SuggestionKind> = {
  label: { label: 'Label', meaning: 'A topic, tag or mention that exists, suggested for a source or one of its passages.' },
  new_label: { label: 'New label', meaning: 'A tag or mention that does not exist yet. Confirming it creates it and puts it on.' },
  filing: { label: 'Filing', meaning: 'A project or folder to file the source in. Confirming it files the source there, as filing by hand does.' },
};

/** ADR-0021 §6: why an item of an AI's organising answer was left out (`dropped`). Nothing of it was stored. */
// The codes are named through the reply that counts them (`AiOrganiseReply.dropped`), not by the contract's enum name:
// test/wcag-source.test.ts (2.5.1) would read the middle of that name as a drag-and-drop handler.
export const suggestionLeftOutReasonTerms: Vocabulary<keyof AiOrganiseReply['dropped']> = {
  unknown_ref: { label: 'Not in the list sent', meaning: 'It named a label, project or folder that was not in the list POII sent, or no longer exists.' },
  bad_new_label: { label: 'Not a usable new label', meaning: 'A new label must be a tag or a mention (with what it names), named on one line in at most 80 characters.' },
  not_allowed_here: { label: 'Not allowed there', meaning: 'A project or folder is for a whole source, never a passage, and the passage must be one of this source’s.' },
  quote_not_found: { label: 'Quote not found', meaning: 'The words it quoted as its reason are not in the passage it named.' },
  already_there: { label: 'Already there', meaning: 'The same label or place is already on it, or already waits there.' },
  rejected_before: { label: 'Rejected before', meaning: 'A person rejected the same suggestion there before, so it does not come back.' },
  duplicate: { label: 'Duplicate', meaning: 'The answer suggested the same thing twice; the one with the higher estimate was kept.' },
  over_limit: { label: 'Over the limit', meaning: 'One answer keeps at most 100 suggestions; the rest were left out.' },
};

/** The parts of a rule's condition (`RuleView.condition`): every part given must hold. */
export const ruleConditionTerms: Vocabulary<keyof RuleCondition> = {
  exportProject: { label: 'From an export project', meaning: 'Conversations from this project of a ChatGPT or Claude export.' },
  titleContains: { label: 'Words in the title', meaning: 'The title contains these words, ignoring capitals.' },
  sourceKind: { label: 'How it came in', meaning: 'Pasted, an uploaded file, or a chat import.' },
};

/** The parts of a rule's action (`RuleView.action`). */
export const ruleActionTerms: Vocabulary<keyof RuleAction> = {
  projectId: { label: 'File it in a project', meaning: 'Files the source in this project, marked as filed by rule.' },
  folderId: { label: 'File it in a folder', meaning: 'Files the source in this folder and its project, marked as filed by rule.' },
  labelId: { label: 'Add a label', meaning: 'Puts this label on the source, marked by rule.' },
};

/**
 * ADR-0018 §1: the tiers of AI model (`tier` in `POST /v1/ai/preview` and `GET /v1/ai/status`). Each provider has one
 * model per tier; the task picks the tier, and a person may choose another for one preview.
 */
export const aiTierTerms: Vocabulary<AiTier> = {
  small: { label: 'Quick', meaning: 'The provider’s cheapest and fastest model, for organising and classifying.' },
  mid: { label: 'Standard', meaning: 'The everyday model. Finding decisions uses it unless a person chooses another.' },
  top: {
    label: 'Most capable',
    meaning: 'The provider’s strongest and most expensive model. Used only when a person chooses it, never by POII on its own.',
  },
};

/** ADR-0018: the AI tasks (`task` in `POST /v1/ai/preview`). */
export const aiTaskTerms: Vocabulary<AiTask> = {
  find_decisions: { label: 'Finding decisions', meaning: 'Drafts candidate facts, requirements, decisions and questions from a part of one source.' },
  ask: { label: 'Ask POII', meaning: 'Answers a question from confirmed records first, citing each statement. It never confirms anything.' },
  organise: { label: 'Organising', meaning: 'Suggests projects, folders, topics, tags and mentions for the new passages of one source. It only suggests; a person confirms or rejects each one.' },
  work: {
    label: 'Work with a model',
    meaning: 'Answers in an Ask POII chat while the model asks POII to read files and earlier chats inside what you allowed. Every read is listed. It never confirms anything.',
  },
};

/** ADR-0021 §3: which passages of a source an organising request sends (`scope`). */
export const aiOrganiseScopeTerms: Vocabulary<AiOrganiseScope> = {
  new: { label: 'Only what is new', meaning: 'Only the passages no earlier organising request of this source covered, such as messages added since. The usual choice.' },
  all: { label: 'Everything again', meaning: 'Every passage of the source’s current text, organised before or not, for example after many new labels.' },
};

/** ADR-0019 §1: how POII asks before it sends (`consentMode`). An approval is to send and to spend, never to confirm a record. */
export const aiConsentModeTerms: Vocabulary<AiConsentMode> = {
  every_request: { label: 'Ask every time', meaning: 'POII shows exactly what it would send, and sends nothing until you press Send.' },
  once: { label: 'Ask once', meaning: 'You approve once for one source, within a stated scope and spending limit. POII then sends within it without asking again, and each reply shows what was sent.' },
  standing: { label: 'Standing approval', meaning: 'The owner approves, with the password, for the whole workspace within a stated scope, until it expires or is withdrawn. Each reply shows what was sent.' },
};

/** ADR-0019 §2: what an AI approval covers (`subject.kind`). */
export const aiConsentSubjectTerms: Vocabulary<AiConsentSubjectKind> = {
  source: { label: 'This source', meaning: 'The approval covers the tasks it names in one source: finding decisions, with context records that quote it, or organising it.' },
  chat: { label: 'This chat', meaning: 'The approval covers one Ask POII chat: each question of it, within its limit and until it ends.' },
  workspace: { label: 'Whole workspace', meaning: 'A standing approval covers every source in the workspace. Material marked never send to AI is never sent, whatever an approval says.' },
  run: { label: 'This run', meaning: 'The approval covers one organising run: the requests of that run only, for the sources on its list, fixed when it was approved. It ends when the run finishes or is cancelled.' },
};

/** ADR-0019 §9: whether an AI approval is in force (`state`). */
export const aiConsentStateTerms: Vocabulary<AiConsentState> = {
  in_force: { label: 'In force', meaning: 'POII may send within it until it expires or is withdrawn.' },
  expired: { label: 'Expired', meaning: 'It reached its end. POII asks again.' },
  ended: { label: 'Ended', meaning: 'It was withdrawn or replaced, or POII ended it. POII asks again.' },
};

/** ADR-0019 §4: why an AI approval ended (`endReason`). */
export const aiConsentEndReasonTerms: Vocabulary<AiConsentEndReason> = {
  withdrawn: { label: 'Withdrawn', meaning: 'The person who gave it, or the owner, withdrew it.' },
  replaced: { label: 'Replaced', meaning: 'A new approval for the same provider and subject took its place.' },
  never_send: { label: 'Ended: never send to AI', meaning: 'Its source was marked never send to AI. Allowing the source again does not bring the approval back.' },
  subject_deleted: { label: 'Ended: deleted', meaning: 'Its source was deleted. The approval stays as history.' },
  run_finished: { label: 'Ended: run finished', meaning: 'Its organising run finished, or stopped. A new run asks again.' },
};

/** ADR-0019 §6: why "What was sent" shows no text (`unavailableReason`). */
export const aiSentUnavailableTerms: Vocabulary<AiSentUnavailableReason> = {
  never_send: { label: 'Now never send to AI', meaning: 'It was sent while it was allowed. The source or a record in it has since been marked never send to AI, so POII no longer shows it.' },
  not_held: { label: 'No longer held', meaning: 'The source, a record in it or the stored request is gone (deleted, or not in a restored backup), so POII cannot rebuild it.' },
  changed: { label: 'Cannot be shown exactly', meaning: 'What POII can rebuild does not match what was sent, byte for byte, so it shows nothing rather than something else.' },
};

/**
 * ADR-0019 §2: why POII asks again although a request named an approval (`details.reason` of `409 consent_required`).
 * Nothing was sent; the page offers to approve again or to ask every time instead.
 */
export const aiConsentRequiredTerms: Vocabulary<AiConsentRequiredReason> = {
  unknown: {
    label: 'No approval',
    meaning: 'There is no approval of yours in force for this: none was given, it was given before your current membership, or it is someone else’s.',
  },
  ended: { label: 'Approval ended', meaning: 'Your approval was withdrawn or replaced, or POII ended it because its source was marked never send to AI or deleted.' },
  expired: { label: 'Approval expired', meaning: 'Your approval reached the end of its time. Every approval has one, so a forgotten approval ends.' },
};

/**
 * ADR-0019 §2: the part of a request an approval does not cover (`details.reason` of `409 consent_out_of_scope`).
 * Nothing was sent; the page offers to approve again with the scope filled in, changed only where needed.
 */
export const aiConsentScopeTerms: Vocabulary<AiConsentScopeReason> = {
  task: { label: 'Another task', meaning: 'The request asks for a task the approval does not name. A task added to POII later is never covered by an earlier approval.' },
  provider: { label: 'Another provider', meaning: 'The request goes to a provider the approval does not name. Each provider needs its own approval.' },
  tier: { label: 'Another model', meaning: 'The request uses a model (Quick, Standard or Most capable) the approval does not name. Most capable is covered only when named.' },
  model: { label: 'Model changed', meaning: 'The owner changed the model for that choice in the settings since the approval.' },
  price_version: { label: 'Prices changed', meaning: 'POII’s AI price table changed since the approval.' },
  subject: {
    label: 'Outside the approval',
    meaning: 'The request includes material the approval does not cover: another source, or a record that does not quote this source.',
  },
  ceiling: {
    label: 'Over the approval’s limit',
    meaning: 'What the approval has spent, plus the most this request could cost, would pass the approval’s own spending limit.',
  },
  scope: {
    label: 'More to read than approved',
    meaning: 'The chat may now read more than when you approved: a file, folder or chat was added to what it may read, or its limit per question was raised. Narrowing it never asks again.',
  },
};

/** ADR-0019 §9: why an approval still in force would make POII ask again (`needsRenewal`). */
export const aiConsentRenewalTerms: Vocabulary<AiConsentRenewal> = {
  model: { label: 'Model changed', meaning: 'The model of a choice it names changed in the settings since it was given. Approve again to use the new model.' },
  price_version: { label: 'Prices changed', meaning: 'POII’s AI prices changed since it was given. Approve again at the new prices.' },
};

/** What became of an AI request (`outcome`, ADR-0007): shown with each use of an approval and on "What was sent". */
export const aiOutcomeTerms: Vocabulary<AiOutcome> = {
  ok: { label: 'Answered', meaning: 'The provider answered and POII read its answer. Every record drafted waits for a person to confirm it.' },
  malformed: { label: 'Answer unreadable', meaning: 'The provider’s answer was not in the agreed format, so no records were drafted.' },
  refused: { label: 'Declined', meaning: 'The provider declined the request, so no records were drafted.' },
  truncated: { label: 'Answer cut short', meaning: 'The provider stopped at the limit on the answer’s length, and its answer could not be read whole.' },
  provider_error: { label: 'Provider error', meaning: 'The provider answered with an error, for example too many requests at once. Nothing is counted for it.' },
  out_of_credit: { label: 'No credit left', meaning: 'The provider account has no credit left. Nothing was drafted or charged.' },
  network_error: {
    label: 'No answer',
    meaning: 'The provider could not be reached or did not answer in time. Whether it worked on the request is unknown, so the most it could cost stays counted.',
  },
};

/** How the cost of an AI request was found (`basis`, ADR-0015 §11). */
export const aiCostBasisTerms: Vocabulary<AiReplyCost['basis']> = {
  reported: { label: 'Reported usage', meaning: 'Worked out from the usage the provider reported, each part at its list price.' },
  estimate: { label: 'Estimate', meaning: 'The provider reported no usage, or the call is still on its way, so the most it could cost is counted.' },
  not_billed: { label: 'Not billed', meaning: 'The provider refused the request before working on it, so nothing is counted.' },
};

/**
 * ADR-0018 §6, reused results: the two choices when POII already holds an answer for exactly the same text, model and
 * instructions (`reuse` in `POST /v1/ai/execute` and `POST /v1/ai/run`; a boolean, so not a contract enum). The stored
 * answer's cost then uses `aiCostBasisTerms` (`costBasis`).
 */
export const aiReuseChoiceTerms: Record<'true' | 'false', Term> = {
  true: {
    label: 'Use it',
    meaning: 'Use the answer POII already holds for exactly this text, model and instructions: nothing is sent and nothing is spent. ' +
      'Its drafts are made again, awaiting review, and suggestions rejected before are left out.',
  },
  false: {
    label: 'Run again',
    meaning: 'Ask the provider again, at the usual price, although POII holds an answer for exactly this request. A complete answer replaces the stored one.',
  },
};

/** ADR-0020 §9: what an Ask POII chat may draw on (`scope.kind`). */
export const chatScopeTerms: Vocabulary<ChatScopeKind> = {
  workspace: { label: 'Whole workspace', meaning: 'The chat may draw on every source and record in the workspace, except what is marked never send to AI.' },
  source: { label: 'One source', meaning: 'The chat draws only on one source and the records that quote it.' },
};

/** ADR-0020 §9: where a turn of a chat stands (`state`). */
export const chatTurnStateTerms: Vocabulary<ChatTurnState> = {
  unsent: { label: 'Not sent', meaning: 'Your message is saved in the chat. Nothing has been sent yet.' },
  waiting: { label: 'Waiting for the answer', meaning: 'POII sent the question and is waiting for the answer. The page shows it when it comes.' },
  answered: { label: 'Answered', meaning: 'The AI answered. Every statement kept points to a checked source; nothing was confirmed.' },
  answered_without_ai: { label: 'Answered without AI', meaning: 'POII answered by itself with what it found, labelled, at no cost. Nothing was sent to AI.' },
  failed: { label: 'No answer', meaning: 'There is no answer, for the reason shown. Send again to try once more.' },
  to_check: {
    label: 'Waiting for you to check',
    meaning: 'The model asked to read more. Under Ask every time POII shows what it asked for and sends nothing until you choose.',
  },
  stopped: {
    label: 'Stopped at a limit',
    meaning: 'The question reached a limit before the model answered, for the reason shown. Nothing more was sent; what it read stays in the chat.',
  },
};

/** ADR-0020 §4: how far an answer covers the question (`coverage`). */
export const chatCoverageTerms: Vocabulary<ChatCoverage> = {
  answered: { label: 'Answered', meaning: 'What POII found answers the question.' },
  partly: { label: 'Partly answered', meaning: 'What POII found answers part of the question; the answer says what is missing.' },
  not_covered: { label: 'Nothing found covers this', meaning: 'Nothing POII found covers the question. POII says where it looked and never guesses.' },
};

/** ADR-0020 §2: what an item an answer drew on is (`label`), shown on each statement and citation. */
export const chatItemLabelTerms: Vocabulary<ChatItemLabel> = {
  confirmed: reviewStateTerms.confirmed,
  replaced: markStateTerms.replaced,
  candidate: reviewStateTerms.candidate,
  source: { label: 'From a source, not a record', meaning: 'A passage of a source that no record states. Nobody has confirmed it.' },
};

/** ADR-0020 §3: what a chat no longer sends (`leftOut`), because it is marked never send to AI now. */
export const chatLeftOutTerms: Record<'left_out', Term> = {
  left_out: {
    label: 'No longer available to this chat',
    meaning: 'It is marked never send to AI now, so POII no longer sends it, or the answers that used it, in this chat.',
  },
};

/** ADR-0024 §1: how a chat works (`mode`), chosen when it starts and never changed. */
export const chatModeTerms: Vocabulary<ChatMode> = {
  records: { label: 'From my records', meaning: 'Answers come from your confirmed records first, each statement citing a checked source.' },
  model: {
    label: 'Work with a model',
    meaning: 'The model asks POII to read files and earlier chats inside what you allowed, and may answer in its own words, labelled. Every read is listed.',
  },
};

/** ADR-0024 §3: which files the model may ask to read in a chat (`scope.files.kind`). Never-send is never read. */
export const chatFilesScopeTerms: Vocabulary<ChatFilesScopeKind> = {
  named: { label: 'Only what I attach or name', meaning: 'The model may read only the files you attach to a message or name, up to 20.' },
  folder: { label: 'This folder', meaning: 'The model may read every file in one folder, as it is at each read: files added later are included.' },
  project: { label: 'This project', meaning: 'The model may read every file in one project, as it is at each read: files added later are included.' },
  workspace: { label: 'Everything except never-send', meaning: 'The model may list and read every file in the workspace, except what is marked never send to AI.' },
};

/** ADR-0024 §7: which earlier chats the model may ask to read (`scope.chats.kind`). Only your own, never by search. */
export const chatChatsScopeTerms: Vocabulary<ChatChatsScopeKind> = {
  none: { label: 'No earlier chats', meaning: 'The model cannot read any earlier chat.' },
  named: { label: 'The chats I name', meaning: 'The model may read the earlier chats of yours that you name, up to 10.' },
  mine: { label: 'All my chats', meaning: 'The model may read any chat you started, except one that holds material marked never send to AI.' },
};

/** ADR-0024 §9: what a statement of an answer rests on (`basis`), shown on the statement itself. */
export const chatStatementBasisTerms: Vocabulary<ChatStatementBasis> = {
  records: { label: 'From your records', meaning: 'The statement cites what the model read, and POII checked each quote against the text.' },
  model: { label: 'From the model, not from your records', meaning: 'The model’s own reasoning or knowledge. No source backs it; read it as a suggestion.' },
};

/** ADR-0024 §7: what a citation points to (`label` of a citation), strongest first. An earlier chat is never a record. */
export const chatCitationLabelTerms: Vocabulary<ChatCitationLabel> = {
  ...chatItemLabelTerms,
  earlier_answer: {
    label: 'From an earlier answer, not a record',
    meaning: 'Something a model said in an earlier chat. It is an answer, not a record; cite a record or a source for anything that matters.',
  },
  earlier_message: { label: 'You wrote this in an earlier chat', meaning: 'Your own words in an earlier chat. Nobody has confirmed them.' },
};

/** ADR-0024 §2 and §6: what one read of a question was (`kind` of a read), each listed under What was sent. */
export const chatReadKindTerms: Vocabulary<ChatReadKind> = {
  attachment: { label: 'Attached by you', meaning: 'A file you attached to your message, sent with it from its beginning.' },
  list: { label: 'Listed files', meaning: 'The model asked what it may read here: titles, lengths and dates of files in scope, never their text.' },
  read_file: { label: 'Read a file', meaning: 'The model asked to read a file in scope, from a place it named.' },
  search: { label: 'Searched', meaning: 'The model searched inside what you allowed, with POII’s own search. Never-send material is left out.' },
  read_chat: { label: 'Read an earlier chat', meaning: 'The model asked to read an earlier chat of yours that you allowed, each part labelled by who said it.' },
};

/** ADR-0024 §2: how much of a read was sent (`outcome` of a read). */
export const chatReadOutcomeTerms: Vocabulary<ChatReadOutcome> = {
  whole: { label: 'Sent whole', meaning: 'All of it was sent.' },
  part: { label: 'Sent in part', meaning: 'Part of it was sent; POII says which characters. The model can ask for the rest.' },
  refused: { label: 'Not sent', meaning: 'Nothing of it was sent, for the reason shown.' },
};

/**
 * ADR-0024 §2: why a read was not sent (`reason` of a read). The model gets one line for the first three alike, so it
 * cannot learn that a never-send file exists; you see which it was.
 */
export const chatReadRefusalTerms: Vocabulary<ChatReadRefusal> = {
  out_of_scope: { label: 'Not sent: outside what you allowed', meaning: 'The model asked for something outside this chat’s scope, or by a key POII never gave it.' },
  never_send: { label: 'Not sent: marked never send to AI', meaning: 'It is marked never send to AI, so POII did not send it or say that it exists.' },
  gone: { label: 'Not sent: no longer there', meaning: 'It was deleted, or you may no longer read it.' },
  no_text: { label: 'Not sent: POII has no text for it', meaning: 'POII kept this file but could not read its text, so the model cannot read it either.' },
  limit: { label: 'Not sent: this turn’s limit', meaning: 'The question had reached its limit of reads, characters or money, so the model was told to answer from what it had.' },
  person_refused: { label: 'Not sent: you chose not to send it', meaning: 'Under Ask every time you chose Answer without them.' },
  not_understood: { label: 'Not sent: the request was not understood', meaning: 'The model asked in a way POII does not take, so nothing was read.' },
};

/** ADR-0024 §4 and §11: how one step of a question (one round, one call to the model) ended (`endedAs` of a round). */
export const chatRoundEndTerms: Vocabulary<ChatRoundEnd> = {
  reads: { label: 'Asked to read', meaning: 'The model asked to read more before it answers; POII served what it allows in the next step.' },
  answer: { label: 'Answered', meaning: 'The model answered in this step.' },
  limit: { label: 'Stopped at the limit', meaning: 'The model still asked to read in the last step POII allows, or the next step would have passed the money limit.' },
  failed: { label: 'Failed', meaning: 'The call did not succeed, or POII could not use what came back. Nothing more was sent.' },
};

/** ADR-0024 §4: why a question stopped without an answer (`failureCode` of a stopped turn). */
export const chatTurnStopTerms: Vocabulary<ChatTurnStopCode> = {
  work_round_limit: {
    label: 'Did not finish in its steps',
    meaning: 'The model still asked to read after the last step POII allows for one question. Nothing more was sent; Go on asks it to continue.',
  },
  work_turn_limit: {
    label: 'Reached its limit in money',
    meaning: 'The next step would have passed this question’s limit in money. Nothing more was sent; the cost so far is shown.',
  },
};

/** ADR-0022: whether an approver may use AI (`state` of an AI allowance). Off unless the owner allows it. */
export const aiAllowanceStateTerms: Vocabulary<AiAllowanceState> = {
  on: { label: 'AI allowed', meaning: 'The owner allows this approver to use AI, within their own daily limit for each provider and the workspace’s limits.' },
  off: { label: 'No AI', meaning: 'This approver may not send anything to AI. The owner can allow it on People.' },
};

/** ADR-0022 §3: whose limit stopped an AI call (`details.scope` of `cap_reached`). */
export const aiCapScopeTerms: Vocabulary<AiCapScope> = {
  workspace: { label: 'Workspace limit', meaning: 'The daily or monthly limit for an AI provider that applies to everyone in the workspace.' },
  person: { label: 'Own daily limit', meaning: 'The daily limit for an AI provider that the owner set for one approver. The workspace’s limits apply too.' },
};

/** ADR-0015 §13: what a connected assistant may do through the connector (`scopes` of a connection). */
export const connectorScopeTerms: Vocabulary<ConnectorScope> = {
  read: { label: 'Read', meaning: 'Read the confirmed picture, search, records, quoted passages and context packs made for an AI. Material marked never send to AI stays withheld.' },
  propose: {
    label: 'Save and suggest',
    meaning: 'Save text as a new source and suggest records that quote an exact passage. Its suggestions wait for review by a person; it can never confirm them.',
  },
};

/** ADR-0015 §13: whether a connection still works (`state` of a connection). */
export const connectorGrantStateTerms: Vocabulary<ConnectorGrantState> = {
  active: { label: 'Connected', meaning: 'The assistant can use POII on behalf of the person who allowed it, until someone revokes it.' },
  revoked: { label: 'Revoked', meaning: 'Someone revoked the connection or disabled the assistant; it stopped on its next request.' },
};

/** ADR-0015 §13: how an assistant came to be registered (`registeredBy` of a registered assistant). */
export const connectorRegisteredByTerms: Vocabulary<ConnectorClientView['registeredBy']> = {
  owner: { label: 'Registered here', meaning: 'The owner registered it in POII, on the Assistants page.' },
  open_registration: { label: 'Registered itself', meaning: 'It registered itself while open registration was switched on (POII_CONNECTOR_OPEN_REGISTRATION).' },
};

/** ADR-0027: the apps POII reads from (`settings.app` of a work app's connection). */
export const workAppTerms: Vocabulary<WorkApp> = {
  github: { label: 'GitHub', meaning: 'Issues and pull requests of the repositories the owner names.' },
  slack: { label: 'Slack', meaning: 'Messages of the channels the owner names, with their threads.' },
  jira: { label: 'Jira', meaning: 'Issues of the Jira Cloud projects the owner names.' },
  google_drive: { label: 'Google Drive', meaning: 'Documents shared with the service account the owner made for POII.' },
  email: { label: 'Email', meaning: 'Messages in the mailbox folders the owner names.' },
};

/** ADR-0027: whether a work app's connection can be read (`state`). */
export const workAppStateTerms: Vocabulary<WorkAppState> = {
  ready: { label: 'Connected', meaning: 'POII can read it, when someone asks or at its time.' },
  reading: { label: 'Reading', meaning: 'POII is reading it now, or is about to.' },
  needs_attention: { label: 'Needs attention', meaning: 'The app refused the key or a place. POII does not read it by itself until the owner changes the connection.' },
};

/** ADR-0021 §9: what became of each source of an organising run (`sources[].outcome` in the job's result). */
export const organiseRunOutcomeTerms: Vocabulary<OrganiseRunSourceOutcome> = {
  sent: { label: 'Organised', meaning: 'POII sent its new passages and stored what the AI suggested. Every suggestion waits for a person to confirm it.' },
  reused: { label: 'Used an earlier answer', meaning: 'An earlier answer for exactly the same text was used. Nothing was sent and nothing was spent.' },
  nothing_new: { label: 'Nothing new', meaning: 'Every passage of the source was organised before, so nothing was sent.' },
  never_send: { label: 'Skipped: never send to AI', meaning: 'The source was marked never send to AI after the run started, so it was skipped and nothing of it was sent.' },
  failed: { label: 'Not organised', meaning: 'The provider answered with an error, or its answer could not be read whole, or the source could not be read. Nothing was stored from that request, and its passages stay new.' },
  not_sent: { label: 'Not reached', meaning: 'The run has not reached this source yet, or it stopped first. Nothing of it was sent.' },
};

/** ADR-0021 §9: why an organising run ended (`stop` in the job's result). */
export const organiseRunStopTerms: Vocabulary<OrganiseRunStop> = {
  finished: { label: 'Finished', meaning: 'The run went through its whole list.' },
  cap_reached: { label: 'Stopped: limit reached', meaning: 'The daily or monthly AI spending limit was reached. Sources not reached were not sent.' },
  ceiling: { label: 'Stopped: approval limit reached', meaning: 'The run reached the spending limit of its approval. Sources not reached were not sent.' },
  withdrawn: { label: 'Stopped: approval withdrawn', meaning: 'The approval the run used was withdrawn or replaced. Nothing more was sent.' },
  expired: { label: 'Stopped: approval expired', meaning: 'The approval the run used reached its end. Nothing more was sent.' },
  out_of_credit: { label: 'Stopped: no credit left', meaning: 'The provider account has no credit left. Nothing more was sent.' },
  cancelled: { label: 'Cancelled', meaning: 'A person cancelled the run. Its approval ended with it, and nothing more was sent.' },
  out_of_scope: { label: 'Stopped: approval does not cover it', meaning: 'The approval no longer covers the run, for example because the model or the prices changed. Approve again to go on.' },
  unavailable: { label: 'Stopped: AI not available', meaning: 'AI, the provider or the tier could no longer be used, or the person who started the run may no longer use AI. Nothing more was sent.' },
};

/** ADR-0026 §1 and §11: how faithful a saved chat's words are (`fidelity` of a saved chat or connection). */
export const captureFidelityTerms: Vocabulary<CaptureFidelity> = {
  exact: { label: 'Saved word for word', meaning: 'The words exactly as they were typed and answered, less any line that looked like a secret, which is withheld and marked.' },
  retold: {
    label: 'Retold by the assistant',
    meaning: 'The assistant wrote its own copy of the chat into POII. POII cannot check these words against what was said.',
  },
};

/** ADR-0026 §1: the tool a chat was saved from (`tool` of a saved chat or connection). */
export const captureToolTerms: Vocabulary<CaptureTool> = {
  claude_code: { label: 'Claude Code', meaning: 'Claude Code on your own computer, saving through POII’s hook.' },
  claude: { label: 'Claude', meaning: 'Claude on the web, the desktop app or a phone, saving through the connector when you ask it to.' },
  chatgpt: { label: 'ChatGPT', meaning: 'ChatGPT on the web, saving through the connector when you ask it to.' },
};

/** ADR-0026 §1: how a tool saves chats (`way` of a connection). */
export const captureWayTerms: Vocabulary<CaptureWay> = {
  hook: { label: 'Saved by POII’s hook', meaning: 'A small program POII ships runs on your computer after each message and sends it to POII.' },
  connector: { label: 'Saved through the connector', meaning: 'The assistant calls POII’s save tool through the connector, when you ask it to save the chat.' },
};

/** ADR-0026 §11: where a saved chat stands (`state` of a saved chat). */
export const captureChatStateTerms: Vocabulary<CaptureChatState> = {
  saving: { label: 'Saving', meaning: 'New messages of this chat are saved as they arrive.' },
  ended: { label: 'Finished', meaning: 'The tool said the chat ended. If it goes on, its new messages are saved here again.' },
  stopped: { label: 'Saving stopped', meaning: 'Saving was stopped for the tool this chat came from. What was saved stays.' },
  limit: { label: 'Stopped at POII’s limit', meaning: 'The chat reached the most POII saves for one chat. Later messages are counted, not saved.' },
  deleted: { label: 'Deleted in POII', meaning: 'Someone deleted this chat in POII. Its new messages are not saved; it is never brought back.' },
};

/** ADR-0026 §8, §9 and §11: why POII did not keep a message's text (`reason` of a refused message, and the counts). */
export const captureRefusedReasonTerms: Vocabulary<CaptureRefusedReason> = {
  changed: { label: 'Not saved: changed after it was saved', meaning: 'The tool sent this message again with other words. The first words stay.' },
  too_large: {
    label: 'Not saved: larger than POII’s limit',
    meaning: 'The message is longer than POII saves for one message. A note with its size stands in its place; nothing is cut silently.',
  },
  deleted: { label: 'Not saved: the chat was deleted', meaning: 'Someone deleted the chat in POII, so its new messages are dropped and counted.' },
  alone: { label: 'Not saved: an answer without its prompt', meaning: 'POII keeps an answer only when it follows a prompt that was typed, and this one’s prompt never arrived.' },
  limit: { label: 'Not saved: the chat reached POII’s limit', meaning: 'The chat already holds the most POII saves for one chat, so this message is counted, not saved.' },
};

/** ADR-0026 §5: where a connected tool stands (`state` of a connection). */
export const captureConnectionStateTerms: Vocabulary<CaptureConnectionState> = {
  waiting: { label: 'Waiting for the first message', meaning: 'Connected; nothing has arrived from the tool yet.' },
  saving: { label: 'Saving', meaning: 'Chats from this tool are saved as they happen.' },
  stopped: { label: 'Stopped', meaning: 'Nothing more is saved from this tool. What was saved stays.' },
};

/** ADR-0026 §6: why saving made a chat never send to AI (`neverSendReason` of a saved chat). */
export const captureNeverSendReasonTerms: Vocabulary<CaptureNeverSendReason> = {
  connection: { label: 'Kept away from AI by its connection', meaning: 'The tool was connected with "Keep chats from this tool away from AI".' },
  tool: { label: 'Kept away from AI at the tool’s request', meaning: 'The tool asked POII to keep this chat away from AI. A tool can only ask for more care, never less.' },
  passage: {
    label: 'Contains a never-send passage',
    meaning: 'A message in this chat contains a passage from a source marked never send to AI, so the whole chat is kept away from AI.',
  },
};

/** ADR-0026 §3: what a tool sends of a chat (`saves` of a saved chat; the hook's `capture` setting). */
export const captureSavesTerms: Vocabulary<CaptureSaves> = {
  prompts: { label: 'Prompts', meaning: 'The prompts the person sent are saved.' },
  answers: { label: 'Answers', meaning: 'The assistant’s final answers are saved.' },
};

/**
 * ADR-0026 §6: a connection's never-send choice for the chats it saves from now on (`aiAllowed` of a connection; a
 * boolean, so not a contract enum). Chosen when the tool is connected, with nothing preselected; afterwards only
 * tightened on the Assistants page.
 */
export const captureAiChoiceTerms: Record<'true' | 'false', Term> = {
  false: {
    label: 'Keep chats from this tool away from AI',
    meaning: 'Each new chat saved from this tool is marked never send to AI. Only a person with authority can allow one later, in POII.',
  },
  true: {
    label: 'Chats from this tool may be sent to AI',
    meaning: 'New chats saved from this tool may be sent to AI, like any source that allows it. The tool, or a copied never-send passage, can still keep one away from AI.',
  },
};

// ----- files that are not text (ADR-0025 §1, §3) ------------------------------------------------------------------
// The words of ADR-0025 §1's table: a file-level state, a reason when it was not read, and a state for each page, sheet
// or slide. The longer sentences the Reader says for each are in lib/file-parts.ts.

export const fileReadStateTerms: Vocabulary<FileReadState> = {
  read: { label: 'Read', meaning: 'POII read the text of the whole file. The layout, pictures and formatting are in the original, which is kept unchanged.' },
  read_in_part: {
    label: 'Read in part',
    meaning: 'Some pages, sheets or slides hold no text (they may be pictures or blank). POII kept them but did not read them: nothing on them can be found by search or quoted.',
  },
  not_read: {
    label: 'Not read',
    meaning: 'POII kept the file unchanged but has no text from it, so it can be found by browsing but not by its words, and cannot be quoted. Download the original to read it.',
  },
};

export const fileReadReasonTerms: Vocabulary<FileReadReason> = {
  no_text: { label: 'Not read: no text in it', meaning: 'The file is made of pictures of pages, such as a scan. POII does not read text from pictures yet.' },
  locked: {
    label: 'Not read: password-protected or old format',
    meaning: 'The file needs a password, or is in an old Office format (.doc, .xls, .ppt). POII opens neither; a copy without a password, or saved as .docx, .xlsx or .pptx, can be read.',
  },
  damaged: { label: 'Not read: damaged', meaning: 'POII could not read the file: it is damaged, or not the kind of file its name says.' },
  too_large: { label: 'Not read: too large to read', meaning: 'The file passed one of the limits on reading a file: its size, its pages, sheets or slides, or the length of its text.' },
  type_not_read: { label: 'Kept, not read', meaning: 'POII keeps this kind of file but does not read it yet.' },
  stopped: { label: 'Not read: reading was stopped', meaning: 'Reading took too long or too much memory, so POII stopped. The file is kept unchanged.' },
};

export const filePartKindTerms: Vocabulary<FilePartKind> = {
  page: { label: 'Page', meaning: 'A page of a PDF, numbered as the file numbers it.' },
  sheet: { label: 'Sheet', meaning: 'A sheet of a workbook, by its name. A hidden sheet is read like any other and says it is hidden.' },
  slide: { label: 'Slide', meaning: 'A slide of a presentation, numbered as the file numbers it.' },
  notes: { label: 'Slide notes', meaning: 'The speaker notes of a slide.' },
  heading: { label: 'Heading', meaning: 'A heading of a document. The paragraphs under it are found by it.' },
};

export const filePartStateTerms: Vocabulary<FilePartState> = {
  read: { label: 'Read', meaning: 'POII read the text of this page, sheet or slide.' },
  no_text: { label: 'No text', meaning: 'This page, sheet or slide holds no text (it may be a picture or blank). POII kept it but did not read it.' },
};

export const fileLeftOutTerms: Vocabulary<FileLeftOutKind> = {
  pictures: { label: 'Pictures', meaning: 'Text inside pictures is not read.' },
  charts: { label: 'Charts', meaning: 'Text inside charts is not read.' },
  embedded_files: { label: 'Files inside it', meaning: 'Files kept inside this file are never opened.' },
  macros: { label: 'Macros', meaning: 'The file holds macros. POII never runs them.' },
  headers_footers: { label: 'Headers and footers', meaning: 'The text of headers and footers is not read.' },
  tracked_deletions: { label: 'Tracked deletions', meaning: 'Text marked as deleted with tracked changes is not read.' },
  form_fields: { label: 'Form fields', meaning: 'What is typed into a form field is not read.' },
  linked_content: { label: 'Content linked from outside it', meaning: 'Pictures, templates or files the file links to are never fetched.' },
};

export const placeKindTerms: Vocabulary<PlaceKind> = {
  page: { label: 'Page', meaning: 'A passage of a PDF is found by its page: "page 4", "pages 4 to 5".' },
  sheet: { label: 'Sheet and cells', meaning: 'A passage of a workbook is found by its sheet and cells: "sheet Prices, B2:D9".' },
  slide: { label: 'Slide', meaning: 'A passage of a presentation is found by its slide: "slide 7", or "slide 7, notes" for its speaker notes.' },
  paragraph: { label: 'Paragraph', meaning: "A passage of a Word document is found by its paragraph and the heading above it: \"paragraph 12, under 'Pricing'\"." },
};

/** The label for a code; an unknown code is shown as it is, so nothing is ever hidden. */
export function labelOf(terms: Record<string, Term>, code: string | null | undefined): string {
  if (!code) return '';
  return terms[code]?.label ?? code.replace(/_/g, ' ');
}

/** Tooltip text: what the word means, plus the code the API and agents use. */
export function codeTitle(terms: Record<string, Term>, code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  const meaning = terms[code]?.meaning;
  return meaning ? `${meaning} (code: ${code})` : `code: ${code}`;
}

/** Everything the glossary page and docs/glossary.md list, in this order. */
export const glossary: { heading: string; field: string; terms: Record<string, Term> }[] = [
  { heading: 'Kind of record', field: 'kind', terms: recordKindTerms },
  { heading: 'Review', field: 'reviewState', terms: reviewStateTerms },
  { heading: 'Stage', field: 'lifecycleStatus', terms: lifecycleStatusTerms },
  { heading: 'Who said it: role', field: 'statedRole', terms: statedRoleTerms },
  { heading: 'Who said it: how', field: 'statementMode', terms: statementModeTerms },
  { heading: 'Times', field: 'effectiveAtStatus, observedAtStatus', terms: timeStatusTerms },
  { heading: 'Evidence', field: 'evidence role', terms: evidenceRoleTerms },
  { heading: 'Quoted passage after a source changes', field: 'anchorResult', terms: anchorResultTerms },
  { heading: 'Checked again', field: 'outcome', terms: reviewOutcomeTerms },
  { heading: 'Due for a check', field: 'reason', terms: reviewDueReasonTerms },
  { heading: 'Vote', field: 'choice', terms: voteChoiceTerms },
  { heading: 'Related records', field: 'relations', terms: relationKindTerms },
  { heading: 'History', field: 'changeKind', terms: changeKindTerms },
  { heading: 'Current decisions: last seen', field: 'staleness.label', terms: stalenessTerms },
  { heading: 'The current picture: still open', field: 'open questions', terms: questionStateTerms },
  { heading: 'Do your AI tools know?', field: 'state (known by)', terms: knownByStateTerms },
  { heading: 'Marks in the reading view', field: 'review state, or replaced', terms: markStateTerms },
  { heading: 'Ways to read a conversation', field: 'view (Reader address)', terms: readerViewTerms },
  { heading: 'Raw export of a conversation', field: 'rawExport.state', terms: rawExportStateTerms },
  { heading: 'A new readable copy', field: 'result.outcome (new readable copy)', terms: readableCopyOutcomeTerms },
  { heading: 'Structure: kinds of value', field: 'JSON value kind', terms: jsonKindTerms },
  { heading: 'Import library: compared with POII', field: 'existingState', terms: importStateTerms },
  { heading: 'Import library: your choice', field: 'decision', terms: importDecisionTerms },
  { heading: 'Import library: imported', field: 'importStatus', terms: importItemStatusTerms },
  { heading: 'What an import did', field: 'importOutcome', terms: importOutcomeTerms },
  { heading: 'Import library: an upload', field: 'status (import batches)', terms: importBatchStatusTerms },
  { heading: 'Import library: what an item is', field: 'kind (import items)', terms: importItemKindTerms },
  { heading: 'Exports: what they are', field: 'kind (exports)', terms: exportKindTerms },
  { heading: 'Context packs: why a source is in or out', field: 'reason (pack manifest)', terms: packSourceReasonTerms },
  { heading: 'People and programs', field: 'actor kind', terms: actorKindTerms },
  { heading: 'Authority to confirm', field: 'authority', terms: authorityTerms },
  { heading: 'People: roles', field: 'role', terms: memberRoleTerms },
  { heading: 'Audit log: what it is about', field: 'area (audit log)', terms: auditAreaTerms },
  { heading: 'Access tokens', field: 'token status', terms: tokenStatusTerms },
  { heading: 'Shared links: what they show', field: 'kind (share links)', terms: shareKindTerms },
  { heading: 'Shared links: whether they open', field: 'state (share links)', terms: shareLinkStateTerms },
  { heading: 'Shared links: what opened them', field: 'client (share link views)', terms: shareViewerClientTerms },
  { heading: 'How a source came in', field: 'source kind', terms: sourceKindTerms },
  { heading: 'Saved views in Files and folders', field: 'view', terms: browseViewTerms },
  { heading: 'Where POII opens', field: 'openingScreen', terms: openingScreenTerms },
  { heading: 'What you opened', field: 'kind (what you opened)', terms: openedKindTerms },
  { heading: 'Links between sources', field: 'link kind', terms: linkKindTerms },
  { heading: 'Who made a link', field: 'madeBy', terms: linkMadeByTerms },
  { heading: 'What identifies a source', field: 'identifier kind', terms: identifierKindTerms },
  { heading: 'Kinds of label', field: 'kind (labels)', terms: labelKindTerms },
  { heading: 'What a mention names', field: 'mentionType', terms: mentionTypeTerms },
  { heading: 'A label on something', field: 'state (assignments)', terms: assignmentStateTerms },
  { heading: 'Who put a label on', field: 'madeBy (assignments)', terms: assignmentMadeByTerms },
  { heading: 'What a label is on', field: 'target (assignments)', terms: assignmentTargetTerms },
  { heading: 'Kinds of suggestion', field: 'kind (suggestions)', terms: suggestionKindTerms },
  { heading: 'Rules: when', field: 'condition (rules)', terms: ruleConditionTerms },
  { heading: 'Rules: then', field: 'action (rules)', terms: ruleActionTerms },
  { heading: 'AI models', field: 'tier (AI)', terms: aiTierTerms },
  { heading: 'AI tasks', field: 'task (AI)', terms: aiTaskTerms },
  { heading: 'AI organising: what is sent', field: 'scope (AI organising)', terms: aiOrganiseScopeTerms },
  { heading: 'AI: how POII asks', field: 'consentMode', terms: aiConsentModeTerms },
  { heading: 'AI approvals: what they cover', field: 'subject.kind (AI approvals)', terms: aiConsentSubjectTerms },
  { heading: 'AI approvals: in force or not', field: 'state (AI approvals)', terms: aiConsentStateTerms },
  { heading: 'AI approvals: why they ended', field: 'endReason (AI approvals)', terms: aiConsentEndReasonTerms },
  { heading: 'What was sent: why it is not shown', field: 'unavailableReason', terms: aiSentUnavailableTerms },
  { heading: 'AI approvals: why POII asks again', field: 'details.reason (consent_required)', terms: aiConsentRequiredTerms },
  { heading: 'AI approvals: what they do not cover', field: 'details.reason (consent_out_of_scope)', terms: aiConsentScopeTerms },
  { heading: 'AI approvals: approve again to keep using', field: 'needsRenewal', terms: aiConsentRenewalTerms },
  { heading: 'AI answers', field: 'outcome (AI)', terms: aiOutcomeTerms },
  { heading: 'AI costs: how they were found', field: 'basis (AI cost)', terms: aiCostBasisTerms },
  { heading: 'AI: an answer POII already holds', field: 'reuse (AI)', terms: aiReuseChoiceTerms },
  { heading: 'Ask POII: what a chat draws on', field: 'scope.kind (chats)', terms: chatScopeTerms },
  { heading: 'Ask POII: where a question stands', field: 'state (chat turns)', terms: chatTurnStateTerms },
  { heading: 'Ask POII: how far an answer covers it', field: 'coverage', terms: chatCoverageTerms },
  { heading: 'Ask POII: what an answer drew on', field: 'label (chat items)', terms: chatItemLabelTerms },
  { heading: 'Ask POII: no longer sent', field: 'leftOut', terms: chatLeftOutTerms },
  { heading: 'Ask POII: how a chat works', field: 'mode (chats)', terms: chatModeTerms },
  { heading: 'Ask POII: files the model may read', field: 'scope.files.kind (chats)', terms: chatFilesScopeTerms },
  { heading: 'Ask POII: earlier chats the model may read', field: 'scope.chats.kind (chats)', terms: chatChatsScopeTerms },
  { heading: 'Ask POII: what a statement rests on', field: 'basis (chat statements)', terms: chatStatementBasisTerms },
  { heading: 'Ask POII: what a citation points to', field: 'label (chat citations)', terms: chatCitationLabelTerms },
  { heading: 'Ask POII: what the model read', field: 'kind (chat reads)', terms: chatReadKindTerms },
  { heading: 'Ask POII: how much of a read was sent', field: 'outcome (chat reads)', terms: chatReadOutcomeTerms },
  { heading: 'Ask POII: why a read was not sent', field: 'reason (chat reads)', terms: chatReadRefusalTerms },
  { heading: 'Ask POII: how a step ended', field: 'endedAs (rounds of a chat turn)', terms: chatRoundEndTerms },
  { heading: 'Ask POII: why a question stopped', field: 'failureCode (stopped chat turns)', terms: chatTurnStopTerms },
  { heading: 'AI for approvers', field: 'state (AI allowance)', terms: aiAllowanceStateTerms },
  { heading: 'AI limits: whose', field: 'scope (cap_reached)', terms: aiCapScopeTerms },
  { heading: 'Assistants: what they may do', field: 'scopes (connector)', terms: connectorScopeTerms },
  { heading: 'Assistants: connections', field: 'state (connector connections)', terms: connectorGrantStateTerms },
  { heading: 'Assistants: how they were registered', field: 'registeredBy (connector)', terms: connectorRegisteredByTerms },
  { heading: 'Saved chats: from which tool', field: 'tool (saved chats)', terms: captureToolTerms },
  { heading: 'Saved chats: how a tool saves', field: 'way (saved chats)', terms: captureWayTerms },
  { heading: 'Saved chats: how faithful the words are', field: 'fidelity (saved chats)', terms: captureFidelityTerms },
  { heading: 'Saved chats: connections', field: 'state (saved chat connections)', terms: captureConnectionStateTerms },
  { heading: 'Saved chats: where a chat stands', field: 'state (saved chats)', terms: captureChatStateTerms },
  { heading: 'Saved chats: messages not saved', field: 'reason (saved chat messages)', terms: captureRefusedReasonTerms },
  { heading: 'Saved chats: why kept away from AI', field: 'neverSendReason (saved chats)', terms: captureNeverSendReasonTerms },
  { heading: 'Saved chats: what a tool sends', field: 'saves (saved chats)', terms: captureSavesTerms },
  { heading: 'Saved chats: new chats and AI', field: 'aiAllowed (saved chat connections)', terms: captureAiChoiceTerms },
  { heading: 'Work apps', field: 'settings.app (work apps)', terms: workAppTerms },
  { heading: 'Work apps: connections', field: 'state (work apps)', terms: workAppStateTerms },
  { heading: 'AI organising: why a suggestion was left out', field: 'dropped (AI organising)', terms: suggestionLeftOutReasonTerms },
  { heading: 'Organising runs: each source', field: 'sources[].outcome (organising run)', terms: organiseRunOutcomeTerms },
  { heading: 'Organising runs: why they ended', field: 'stop (organising run)', terms: organiseRunStopTerms },
  { heading: 'Files: how much was read', field: 'reading.state', terms: fileReadStateTerms },
  { heading: 'Files: why one was not read', field: 'reading.reason', terms: fileReadReasonTerms },
  { heading: 'Files: their parts', field: 'kind (parts)', terms: filePartKindTerms },
  { heading: 'Files: a part with no text', field: 'state (parts)', terms: filePartStateTerms },
  { heading: 'Files: what was not read', field: 'reading.leftOut', terms: fileLeftOutTerms },
  { heading: 'Files: where a passage is', field: 'place.kind', terms: placeKindTerms },
];
