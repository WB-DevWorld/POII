// ADR-0024 §13, the screens of Ask POII's second mode, "Work with a model": pure helpers for the message box, the chat
// page, "Check before it is sent" and the page that changes what a chat may read (unit-tested in test/ai-work.test.ts).
// What "Look in" offers and how its choice is read back, the earlier chats, "Your own instructions", the attachments and
// the turn limit as the forms post them, the scope in one line of words, and why a question stopped.
//
// The API checks everything again: the scope, never-send, the limits, the consent and who may send. Nothing here sends,
// reads or confirms anything; an answer is never a record. Only types come from @poii/contracts: the pages hand in the
// limits, so this file loads no schema.
import type {
  AiProvider, AiTier, ChatAttachmentView, ChatChatsScope, ChatFilesScope, ChatMode, ChatModelScope, ChatReadView, ChatRoundView, ChatStatementView,
  ChatTurnStopCode, ChatTurnWorkView, ChatWorkView, FolderView, ProjectView,
} from '@poii/contracts';
import { ASK_HOWS, isId, parseMessage, parseModel, type AskHow } from './ai-ask';
import { chatChatsScopeTerms, chatFilesScopeTerms, chatReadOutcomeTerms, chatReadRefusalTerms, chatRoundEndTerms, chatTurnStopTerms, labelOf } from './labels';
import { formatUsd } from './ai-spending';

/** ADR-0024 §1: the task of the second mode has its own tier, mid (WORK_DEFAULT_TIER in the API). */
export const WORK_DEFAULT_TIER = 'mid' as const;

/** The limits the forms are read against: the contract's, handed in by the pages and actions. */
export type WorkLimits = {
  /** CHAT_SCOPE_MAX_FILES: files a `named` scope names, attachments not counted. */
  scopeMaxFiles: number;
  /** CHAT_SCOPE_MAX_CHATS: earlier chats a scope names. */
  scopeMaxChats: number;
  /** CHAT_ATTACHMENTS_PER_MESSAGE and CHAT_ATTACHMENT_MAX_BYTES (a text file; a PDF or an office file may be larger). */
  attachmentsPerMessage: number;
  attachmentMaxBytes: number;
  /** CHAT_INSTRUCTIONS_MAX_CHARS. */
  instructionsMaxChars: number;
  /** CHAT_WORK_TURN_LIMIT_MAX_USD: the highest turn limit a person may set. */
  turnLimitMaxUsd: number;
};

/** The mode a form posts (`mode`): "Work with a model" only when it says so; everything else is "From my records". */
export function modeOf(fd: FormData): ChatMode {
  return fd.get('mode') === 'model' ? 'model' : 'records';
}

/** The mode the address asks /ask to start with (`?mode=model`). */
export const modeParam = (value: string | undefined): ChatMode => (value === 'model' ? 'model' : 'records');

/** The two modes as the message box offers them, each with its one line (ADR-0024 §13). */
export const MODE_LINES: Readonly<Record<ChatMode, string>> = {
  records: 'POII picks what is read; every statement is cited.',
  model: 'The model asks to read from what you allow; it may also reason beyond your records.',
};

// ----- "Look in": the files the model may read ------------------------------------------------------------------------

export type LookInOption = { value: string; label: string };
export type LookInGroup = { label: string; options: LookInOption[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The value of the "Look in" select for a files scope: `named`, `workspace`, `project:<id>` or `folder:<id>`. */
export function lookInValue(scope: ChatFilesScope): string {
  switch (scope.kind) {
    case 'folder':
      return `folder:${scope.folderId}`;
    case 'project':
      return `project:${scope.projectId}`;
    default:
      return scope.kind;
  }
}

/**
 * The files scope a "Look in" value names. `named` takes the files the form names (`sourceIds`, a chat started from a
 * file's Reader, and those already named on the scope page). Null for a value that is none of them.
 */
export function parseLookIn(value: string, sourceIds: readonly string[]): ChatFilesScope | null {
  if (value === 'named') return { kind: 'named', sourceIds: [...new Set(sourceIds.filter(id => UUID.test(id)))] };
  if (value === 'workspace') return { kind: 'workspace' };
  const m = /^(folder|project):(.+)$/.exec(value);
  if (!m || !UUID.test(m[2]!)) return null;
  return m[1] === 'folder' ? { kind: 'folder', folderId: m[2]! } : { kind: 'project', projectId: m[2]! };
}

/**
 * The choices of "Look in" (ADR-0024 §3): only what the person attaches or names (the default, owner to confirm), then
 * each project, then each project's folders with their path ("Clients › Contracts"), then everything except never-send.
 * Archived projects are left out. A select, so it works without JavaScript.
 */
export function lookInGroups(projects: readonly Pick<ProjectView, 'id' | 'name' | 'archivedAt'>[], folders: ReadonlyMap<string, readonly FolderView[]>): LookInGroup[] {
  const live = projects.filter(p => !p.archivedAt);
  const groups: LookInGroup[] = [{ label: 'What the model may read', options: [{ value: 'named', label: labelOf(chatFilesScopeTerms, 'named') }] }];
  if (live.length) {
    groups.push({ label: 'One project', options: live.map(p => ({ value: `project:${p.id}`, label: p.name })) });
    const folderOptions = live.flatMap(p => folderPaths(folders.get(p.id) ?? []).map(f => ({ value: `folder:${f.id}`, label: `${p.name} › ${f.path}` })));
    if (folderOptions.length) groups.push({ label: 'One folder', options: folderOptions });
  }
  groups.push({ label: 'Everything', options: [{ value: 'workspace', label: labelOf(chatFilesScopeTerms, 'workspace') }] });
  return groups;
}

/** Each folder with the names on its way down from the project ("Contracts › 2026"), in that order. */
export function folderPaths(folders: readonly FolderView[]): Array<{ id: string; path: string }> {
  const byId = new Map(folders.map(f => [f.id, f]));
  const pathOf = (f: FolderView): string[] => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (let at: FolderView | undefined = f; at && !seen.has(at.id); at = at.parentFolderId ? byId.get(at.parentFolderId) : undefined) {
      seen.add(at.id);
      names.unshift(at.name);
    }
    return names;
  };
  return folders.map(f => ({ id: f.id, path: pathOf(f).join(' › ') })).sort((a, b) => a.path.localeCompare(b.path));
}

// ----- earlier chats ------------------------------------------------------------------------------------------------

const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * The earlier chats the model may read (`chats`: `none`, `named` or `mine`; `chatIds` the chats named). Only the person's
 * own chats are offered; the API refuses another person's.
 */
export function parseChatsScope(fd: FormData, maxChats: number): Parsed<ChatChatsScope> {
  const kind = field(fd, 'chats');
  if (kind === '' || kind === 'none') return { ok: true, value: { kind: 'none' } };
  if (kind === 'mine') return { ok: true, value: { kind: 'mine' } };
  if (kind !== 'named') return { ok: false, message: 'Choose which earlier chats the model may read.' };
  const ids = [...new Set(fd.getAll('chatIds').filter((v): v is string => typeof v === 'string' && UUID.test(v)))];
  if (!ids.length) return { ok: false, message: 'Tick the earlier chats the model may read, or choose No earlier chats.' };
  if (ids.length > maxChats) return { ok: false, message: `Name at most ${maxChats} earlier chats; ${ids.length} are ticked.` };
  return { ok: true, value: { kind: 'named', chatIds: ids } };
}

/** The scope a form posts: "Look in" (`lookIn`, with the files it names, `namedSourceIds`) and the earlier chats. */
export function parseScope(fd: FormData, limits: Pick<WorkLimits, 'scopeMaxFiles' | 'scopeMaxChats'>): Parsed<ChatModelScope> {
  const files = parseLookIn(field(fd, 'lookIn') || 'named', fd.getAll('namedSourceIds').filter((v): v is string => typeof v === 'string'));
  if (!files) return { ok: false, message: 'Choose where the model may look again.' };
  if (files.kind === 'named' && files.sourceIds.length > limits.scopeMaxFiles) {
    return { ok: false, message: `Name at most ${limits.scopeMaxFiles} files; attach the rest, or choose a folder or project.` };
  }
  const chats = parseChatsScope(fd, limits.scopeMaxChats);
  if (!chats.ok) return chats;
  return { ok: true, value: { files, chats: chats.value } };
}

// ----- "Your own instructions", the turn limit, the attachments ------------------------------------------------------

/**
 * "Your own instructions" as the API takes them: line ends as one `\n`, at most the limit. Empty (or only spaces) clears
 * them. Null when the form has no such field (a page that does not offer them).
 */
export function parseInstructions(fd: FormData, maxChars: number): Parsed<string | null> {
  if (!fd.has('instructions')) return { ok: true, value: null };
  const text = field(fd, 'instructions').replace(/\r\n?/g, '\n');
  if (text.length > maxChars) {
    return { ok: false, message: `Your own instructions are at most ${maxChars.toLocaleString('en-US')} characters; these have ${text.length.toLocaleString('en-US')}.` };
  }
  return { ok: true, value: text.trim() ? text : '' };
}

/** Whole cents, as for a limit: "1", "1.5", "1.50", "$1.50". */
const AMOUNT = /^\$?\s*(\d+)(?:\.(\d{1,2}))?$/;

/** The turn limit (`turnLimit`): the most one question may cost, whole cents from $0.01 to the highest daily cap. Null when empty. */
export function parseTurnLimit(text: string, maxUsd: number): Parsed<number | null> {
  const value = text.trim();
  if (!value) return { ok: true, value: null };
  const m = AMOUNT.exec(value);
  const usd = m ? Number(`${m[1]}.${(m[2] ?? '0').padEnd(2, '0')}`) : NaN;
  if (!m || usd < 0.01 || usd > maxUsd) {
    return { ok: false, message: `Give the most one question may cost in US dollars and whole cents, from $0.01 to ${formatUsd(maxUsd)}.` };
  }
  return { ok: true, value: usd };
}

/** One file the person attached: what a form post gives (a File), or what a test hands in. */
export type Attached = { name: string; size: number; type: string };

/**
 * The most the message box sends in one go, every file together: the form's limit (next.config.ts, the server action's
 * body), as for a file brought into Files without JavaScript (ADR-0025 §9).
 */
export const ATTACH_FORM_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The files of the "Attach" field (`attach`) that were chosen: a form posts an empty part when none was. More than the
 * limit per message, or more than the form sends together, is refused here, before anything is saved. What kind a file
 * is, whether it is too large for its kind (a text file of more than CHAT_ATTACHMENT_MAX_BYTES, a file larger than Files
 * keeps) and whether it holds a passage of a never-send source, the API decides by its content.
 */
export function attachedFiles<T extends Attached>(fd: { getAll(name: string): unknown[] }, limits: Pick<WorkLimits, 'attachmentsPerMessage'>): Parsed<T[]> {
  const files = fd.getAll('attach').filter((v): v is T => typeof v === 'object' && v !== null && 'size' in v && 'name' in v && (v as T).size > 0);
  if (files.length > limits.attachmentsPerMessage) {
    return { ok: false, message: `Attach at most ${limits.attachmentsPerMessage} files to one message; ${files.length} are chosen.` };
  }
  if (files.reduce((n, f) => n + f.size, 0) > ATTACH_FORM_MAX_BYTES) {
    const mb = Math.round(ATTACH_FORM_MAX_BYTES / (1024 * 1024));
    return { ok: false, message: `${files.length === 1 ? `${files[0]!.name} is` : 'The files are together'} larger than ${mb} MB, the most the message box sends. Nothing was attached and nothing was sent.` };
  }
  return { ok: true, value: files };
}

/**
 * ADR-0024 §6 with ADR-0025: what the chat says under an attached file that is not text, by how much of it POII read.
 * Null for text and for a file read whole.
 */
export function attachmentReadingWords(reading: ChatAttachmentView['reading']): string | null {
  if (reading?.state === 'not_read') return 'POII kept this file but could not read it, so the model cannot read it either. Nothing of it was sent.';
  if (reading?.state === 'read_in_part') return 'Read in part: the pages, slides or sheets with no text are left out, and POII tells the model which.';
  return null;
}

// ----- the scope in words ------------------------------------------------------------------------------------------

const quoted = (title: string | null): string => (title ? `“${title}”` : 'one that is no longer there');

/** "This folder “Contracts”", "Only what I attach or name: “Pricing talks”", "Everything except never-send". */
export function filesScopeWords(work: Pick<ChatWorkView, 'scope'>): string {
  const { scope, items } = work.scope;
  const label = labelOf(chatFilesScopeTerms, scope.files.kind);
  switch (scope.files.kind) {
    case 'folder':
    case 'project': {
      const item = items.find(i => i.kind === scope.files.kind);
      return `${label} ${quoted(item?.title ?? null)}`;
    }
    case 'named': {
      const named = items.filter(i => i.kind === 'source');
      if (!named.length) return label;
      const names = named.slice(0, 3).map(i => quoted(i.title));
      return `${label}: ${names.join(', ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''}`;
    }
    default:
      return label;
  }
}

/** "No earlier chats", "All my chats", "The chats I name: “Launch plan”". */
export function chatsScopeWords(work: Pick<ChatWorkView, 'scope'>): string {
  const { scope, items } = work.scope;
  const label = labelOf(chatChatsScopeTerms, scope.chats.kind);
  if (scope.chats.kind !== 'named') return label;
  const named = items.filter(i => i.kind === 'chat');
  return named.length ? `${label}: ${named.map(i => quoted(i.title)).join(', ')}` : label;
}

/** ADR-0024 §13: the scope in one line at the top of the chat ("Looks in: This folder “Clients” · No earlier chats"). */
export const scopeLine = (work: Pick<ChatWorkView, 'scope'>): string => `Looks in: ${filesScopeWords(work)} · ${chatsScopeWords(work)}`;

/** The attachments a turn's message went with, oldest first. */
export const turnAttachments = (work: Pick<ChatWorkView, 'attachments'> | null, turnNo: number) =>
  (work?.attachments ?? []).filter(a => a.turnNo === turnNo);

// ----- a question that stopped, and the ways of answering --------------------------------------------------------------

/** The words of a question that stopped at a limit without an answer (ADR-0024 §4), by its code. */
export function stoppedWords(code: string | null): { label: string; meaning: string } {
  if (code === 'work_round_limit' || code === 'work_turn_limit') {
    const term = chatTurnStopTerms[code as ChatTurnStopCode];
    return { label: term.label, meaning: term.meaning };
  }
  return { label: 'Stopped at a limit', meaning: code ? `The question stopped before the model answered (code: ${code}). Nothing more was sent.` : 'The question stopped before the model answered. Nothing more was sent.' };
}

/** ADR-0024 §4: the words "Go on" puts in the message box after a question stopped at its step limit. */
export const GO_ON_WORDS = 'Go on.';

// ----- the steps of a question and its reads (ADR-0024 §11, §13) ----------------------------------------------------

const count = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * What one read asked for, in words: "“Pricing talks, March”", "the list of “Clients”", "a search", "the earlier chat
 * “Launch plan”". A target POII may not name (marked never send to AI, or a name withheld) is named by its key only.
 * Never the words the model searched for: the API never gives them.
 */
export function readTargetWords(read: Pick<ChatReadView, 'kind' | 'target'>): string {
  const t = read.target;
  const named = t ? (t.title ? `“${t.title}”` : `${t.kind === 'chat' ? 'chat' : t.kind} ${t.key}, not named here`) : null;
  switch (read.kind) {
    case 'attachment':
      return named ? `${named}, attached by you` : 'a file you attached';
    case 'list':
      return named ? `the list of ${named}` : 'the list of what it may read';
    case 'search':
      return named ? `a search in ${named}` : 'a search in what you allowed';
    case 'read_chat':
      return named ? `the earlier chat ${named}` : 'an earlier chat by a key POII never gave';
    case 'read_file':
      return named ?? 'a file by a key POII never gave';
    default:
      return 'a request POII does not take';
  }
}

/**
 * How much of a read was sent: "Sent whole (1,200 characters)", "Sent in part: characters 0 to 25,000 of 80,000", for an
 * earlier chat "Sent in part: turns 1 to 3 (4,800 characters)", or why not.
 */
export function readOutcomeWords(
  read: Pick<ChatReadView, 'outcome' | 'reason' | 'startChar' | 'endChar' | 'totalChars' | 'chars'> & Partial<Pick<ChatReadView, 'fromTurnNo' | 'toTurnNo'>>,
): string {
  if (read.outcome === null) return 'Waiting for your choice';
  if (read.outcome === 'refused') return read.reason ? labelOf(chatReadRefusalTerms, read.reason) : labelOf(chatReadOutcomeTerms, 'refused');
  const size = read.chars !== null ? ` (${count(read.chars, 'character', 'characters')})` : '';
  const from = read.fromTurnNo ?? null;
  const to = read.toTurnNo ?? null;
  if (from !== null && to !== null) {
    return `${labelOf(chatReadOutcomeTerms, read.outcome)}: ${from === to ? `turn ${from}` : `turns ${from} to ${to}`}${size}`;
  }
  if (read.outcome === 'part' && read.startChar !== null && read.endChar !== null && read.totalChars !== null) {
    return `${labelOf(chatReadOutcomeTerms, 'part')}: characters ${read.startChar.toLocaleString('en-US')} to ${read.endChar.toLocaleString('en-US')} of ${read.totalChars.toLocaleString('en-US')}`;
  }
  return `${labelOf(chatReadOutcomeTerms, read.outcome)}${size}`;
}

/** ADR-0024 §3: the round check of "Ask every time", a page of its own (a sheet on a phone). */
export const roundCheckHref = (chatId: string, turnNo: number, roundNo: number): string =>
  `/ask/${encodeURIComponent(chatId)}/turns/${turnNo}/rounds/${roundNo}`;

/** The reads the model asked for, without the files the person attached ("5 reads", the link under an answer). */
export const modelReads = (work: Pick<ChatTurnWorkView, 'reads'> | null): ChatReadView[] => (work?.reads ?? []).filter(r => r.kind !== 'attachment');

export const readsWords = (n: number): string => count(n, 'read', 'reads');

/** "“Pricing talks, March” and 2 more": what a step reads, by the requests of the round before it. */
function readsOfStep(reads: readonly ChatReadView[]): string {
  if (!reads.length) return 'nothing';
  const first = readTargetWords(reads[0]!);
  return reads.length === 1 ? first : `${first} and ${count(reads.length - 1, 'more', 'more')}`;
}

export type StepLine = { roundNo: number; words: string; ended: string | null; running: boolean };

/** What the steps are drawn from: a question’s rounds and reads, and the round limit its sending runs under when known. */
export type WorkSteps = Pick<ChatTurnWorkView, 'rounds' | 'reads'> & { maxRounds?: number | null };

/**
 * The step a round is, counted from the first round of the question’s newest sending: a question sent again after a
 * failure starts again at step 1, as its round limit does (the API numbers its rounds on, `firstRoundNo`).
 */
export const stepNo = (roundNo: number, firstRoundNo: number): number => roundNo - firstRoundNo + 1;

/**
 * ADR-0024 §13, the steps of a question from its stored rounds: "Step 1 of at most 5: your question", "Step 2 of at most
 * 5: reading “Pricing talks, March”", each with how it ended (null while it runs). A step reads what the model asked for
 * in the step before it. "of at most 5" is the round limit the sending runs under (`maxRounds`), left out when not known.
 */
export function stepLines(work: WorkSteps): StepLine[] {
  const of = work.maxRounds ? ` of at most ${work.maxRounds}` : '';
  const first = work.rounds[0]?.roundNo ?? 1;
  const attached = work.reads.filter(r => r.roundNo === 0).length;
  return work.rounds.map((round: ChatRoundView) => {
    const asked = work.reads.filter(r => r.roundNo === round.roundNo - 1 && r.kind !== 'attachment');
    const what = round.roundNo === first
      ? `your question${attached ? `, with ${count(attached, 'file', 'files')} you attached` : ''}`
      : `reading ${readsOfStep(asked)}`;
    return {
      roundNo: round.roundNo,
      words: `Step ${stepNo(round.roundNo, first)}${of}: ${what}`,
      ended: round.endedAs ? labelOf(chatRoundEndTerms, round.endedAs) : null,
      running: round.endedAs === null,
    };
  });
}

/** The step a waiting question is on, in one line ("Step 2 of at most 5: reading “Pricing talks, March”"); null before the first. */
export function currentStepWords(work: WorkSteps | null): string | null {
  if (!work?.rounds.length) return null;
  const lines = stepLines(work);
  return (lines.find(l => l.running) ?? lines[lines.length - 1]!).words;
}

/**
 * ADR-0024 §9, the coverage line of an answer of this mode: "From your records: 4 statements. From the model: 3." A
 * statement that cites only earlier chats is counted on its own ("From earlier chats: 1."), never as from your records.
 */
export function workCoverageWords(statements: ReadonlyArray<Pick<ChatStatementView, 'basis' | 'citations'>>): string {
  let records = 0;
  let model = 0;
  let earlier = 0;
  for (const st of statements) {
    if (st.basis === 'model' || !st.citations.length) model += 1;
    else if (st.citations.every(c => c.label === 'earlier_answer' || c.label === 'earlier_message')) earlier += 1;
    else records += 1;
  }
  const statementsOf = (n: number) => count(n, 'statement', 'statements');
  const parts = [records ? `From your records: ${statementsOf(records)}.` : 'Nothing in this answer comes from your records.'];
  if (earlier) parts.push(`From earlier chats: ${statementsOf(earlier)}.`);
  if (model) parts.push(`From the model: ${statementsOf(model)}.`);
  return parts.join(' ');
}

// ----- a new chat of this mode (/ask) -------------------------------------------------------------------------------

/**
 * On /ask the choices of this mode post under names of their own (`workHow`, `workModel`, `workConsentId`), beside
 * those of "From my records" in the same form (components/ai/AskHowFields.tsx `names`).
 */
export const WORK_FIELD_NAMES = { how: 'workHow', model: 'workModel', consentId: 'workConsentId' } as const;

export type WorkStartForm = {
  message: string;
  how: AskHow;
  scope: ChatModelScope;
  /** "Your own instructions"; null or empty for none. */
  instructions: string | null;
  turnLimitUsd: number | null;
  provider?: AiProvider;
  tier?: AiTier;
  consentId?: string;
};

/** Reads /ask's form for a chat of "Work with a model": the question, the way POII answers, the scope, the rest. */
export function parseWorkStart(fd: FormData, limits: WorkLimits): Parsed<WorkStartForm> {
  const message = parseMessage(fd);
  if (!message.ok) return message;
  const howText = field(fd, WORK_FIELD_NAMES.how);
  if (!(ASK_HOWS as readonly string[]).includes(howText)) return { ok: false, message: 'Choose how POII answers.' };
  const how = howText as AskHow;
  const scope = parseScope(fd, limits);
  if (!scope.ok) return scope;
  const instructions = parseInstructions(fd, limits.instructionsMaxChars);
  if (!instructions.ok) return instructions;
  const turnLimit = parseTurnLimit(field(fd, 'turnLimit'), limits.turnLimitMaxUsd);
  if (!turnLimit.ok) return turnLimit;
  const form: WorkStartForm = { message: message.message, how, scope: scope.value, instructions: instructions.value, turnLimitUsd: turnLimit.value };
  if (how !== 'without_ai') {
    const chosen = field(fd, WORK_FIELD_NAMES.model);
    if (chosen) {
      const model = parseModel(chosen);
      if (!model) return { ok: false, message: 'Choose the provider and model again.' };
      form.provider = model.provider;
      form.tier = model.tier;
    } else if (how === 'approve') {
      return { ok: false, message: 'Choose the provider and model to approve.' };
    }
  }
  if (how === 'consent') {
    const consentId = field(fd, WORK_FIELD_NAMES.consentId);
    if (!isId(consentId)) return { ok: false, message: 'The approval is missing. Reload the page.' };
    form.consentId = consentId;
  }
  return { ok: true, value: form };
}
