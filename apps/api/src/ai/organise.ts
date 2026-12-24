// ADR-0021 (release one, step 7): the organising request. One source per request, only when a person asks (§2), and only
// its new passages unless the person asks for everything again (§3). This file holds:
//   - the answer's schema and parser (§4), sent to both providers as structured output, built only from features both
//     strict modes accept, as the candidates' schema is;
//   - the vocabulary (§4, §5): the labels, projects and folders a request may use, without every name withheld by
//     never-send (disclosure.ts withheldNames), the most used kept within the limits, in an order fixed by the state;
//   - choosing the passages and cutting them into parts (§3, §4): never more passage text than POII_AI_MAX_INPUT_CHARS
//     in one request, and never an input estimate above the model's long-prompt threshold;
//   - what a preview stores (`ai_preview.task_input`: ids, offsets and counts, never text) and rebuilding the exact
//     text from it, so execute and "What was sent" prove it by its sha256 (the names are read as they are now);
//   - checking an answer against its request (§6): references, passages, the limit; the labels module checks the rest
//     against the stored text and stores what is left as `suggested` rows (SuggestionsService.storeIn).
// Output is data: no field of an answer changes a state, an authority, a consent, a cap or never-send.
import { MentionType, SUGGESTION_NEW_LABEL_MAX_CHARS, SUGGESTIONS_MAX_PER_ANSWER } from '@poii/contracts';
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { badRequest, conflict } from '../common/errors.js';
import {
  folder, folderSource, label, labelAssignment, organisePassageDone, project, source, sourcePassage, sourceProject, sourceRevision,
} from '../db/schema/index.js';
import type { Exec, SourceRow } from '../db/types.js';
import { readingLayout, type MapPart } from '../domain/reading-layout.js';
import type {
  AiAnswerFormat, OrganiseAnswer, OrganiseItem, OrganiseNameCounts, OrganisePreviewInfo, OrganiseScope, ParsedAnswer, RawOrganiseSuggestion,
} from '../ports/ai-execution.js';
import { hasControlChar, hasNul, stripFence } from './candidates.js';
import { withheldNames, type WithheldNames } from './disclosure.js';
import { estimateInputTokens, estimateInputTokensOfBytes, maxBytesUnder } from './pricing.js';
import { buildOrganisePrompt, MARKER_CHARS, ORGANISE_INSTRUCTIONS_VERSION, organisePassageLine, type OrganisePromptInput } from './prompt.js';

/** ADR-0021 §4 (default, owner to confirm): the most labels, and projects and folders together, one request names. */
export const VOCABULARY_MAX_LABELS = 500;
export const VOCABULARY_MAX_PLACES = 200;
/** ADR-0021 §4 (default, owner to confirm): the vocabulary's lines together, in characters. */
export const VOCABULARY_MAX_CHARS = 24_000;
/** ADR-0021 §4: the synonyms sent with a label. */
export const VOCABULARY_MAX_SYNONYMS = 5;
/** ADR-0021 §4: a quote is at most this long. */
export const ORGANISE_QUOTE_MAX_CHARS = 300;

const MENTION_TYPES: readonly string[] = MentionType.options;

// ----- the answer ------------------------------------------------------------------------------------------------------

/** ADR-0021 §4: the JSON schema sent to both providers. Every field is required, with "" where it does not apply. */
export const ORGANISE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          newKind: { type: 'string', enum: ['', 'tag', 'mention'] },
          newName: { type: 'string' },
          mentionType: { type: 'string', enum: ['', ...MENTION_TYPES] },
          on: { type: 'string', enum: ['source', 'passage'] },
          passage: { type: 'string' },
          quote: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['ref', 'newKind', 'newName', 'mentionType', 'on', 'passage', 'quote', 'confidence'],
        additionalProperties: false,
      },
    },
  },
  required: ['suggestions'],
  additionalProperties: false,
};

/** Items beyond this are not even read; the first SUGGESTIONS_MAX_PER_ANSWER are checked, the rest dropped `over_limit`. */
const PARSE_MAX_ITEMS = 1000;

/**
 * Each item read leniently: a field of the wrong type becomes "" (or 0), and so does a string holding U+0000, which
 * PostgreSQL can hold nowhere (not even in the answer kept for reuse); the checks, not the parser, say why an item is not
 * stored. Only an item that is not an object at all is dropped here, with an error.
 */
const RawItem = z.object({
  ref: z.unknown(), newKind: z.unknown(), newName: z.unknown(), mentionType: z.unknown(), on: z.unknown(), passage: z.unknown(),
  quote: z.unknown(), confidence: z.unknown(),
}).partial();
const str = (value: unknown): string => (typeof value === 'string' && !hasNul(value) ? value : '');

/** Parses the model's text answer. Never throws. */
export function parseOrganiseText(text: string | null | undefined): ParsedAnswer {
  const none = { candidates: [], suggestions: [] };
  if (typeof text !== 'string' || !text.trim()) {
    return { ...none, errors: ['The provider returned no text answer; no suggestions were stored.'], malformed: true };
  }
  let json: unknown;
  try {
    json = JSON.parse(stripFence(text));
  } catch {
    return { ...none, errors: ['The provider answer is not valid JSON; no suggestions were stored.'], malformed: true };
  }
  const top = z.object({ suggestions: z.array(z.unknown()) }).safeParse(json);
  if (!top.success) {
    return { ...none, errors: ['The provider answer does not match the organising schema; no suggestions were stored.'], malformed: true };
  }
  const errors: string[] = [];
  const suggestions: RawOrganiseSuggestion[] = [];
  const items = top.data.suggestions;
  items.slice(0, PARSE_MAX_ITEMS).forEach((item, index) => {
    const parsed = RawItem.safeParse(item);
    if (!parsed.success || typeof item !== 'object' || item === null || Array.isArray(item)) {
      errors.push(`Suggestion ${index + 1} was dropped: it is not an object.`);
      return;
    }
    const v = parsed.data;
    suggestions.push({
      ref: str(v.ref), newKind: str(v.newKind), newName: str(v.newName), mentionType: str(v.mentionType), on: str(v.on),
      passage: str(v.passage), quote: str(v.quote), confidence: typeof v.confidence === 'number' && Number.isFinite(v.confidence) ? v.confidence : 0,
    });
  });
  if (items.length > PARSE_MAX_ITEMS) errors.push(`Only the first ${PARSE_MAX_ITEMS} of ${items.length} suggestions were read.`);
  return { candidates: [], suggestions, errors, malformed: false };
}

/** Organising's answer format (ADR-0021 §11: the provider clients take the task's schema). */
export const ORGANISE_FORMAT: AiAnswerFormat = { name: 'poii_organise', schema: ORGANISE_JSON_SCHEMA, parse: parseOrganiseText };

// ----- what a preview stores ---------------------------------------------------------------------------------------------

const Counts = z.object({ labels: z.number().int(), projects: z.number().int(), folders: z.number().int() });
/**
 * `ai_preview.task_input` of an organising preview (ADR-0021 §11): ids, offsets and counts, never text. With the revision
 * and the instructions' version it is what execute and "What was sent" rebuild the text from.
 */
export const OrganiseTaskInput = z.object({
  v: z.literal(1),
  scope: z.enum(['new', 'all']),
  part: z.number().int().positive(),
  parts: z.number().int().positive(),
  /** The passages of the revision sent, in order: their ordinal and exact span. */
  passages: z.array(z.object({ ordinal: z.number().int().nonnegative(), start: z.number().int().nonnegative(), end: z.number().int().positive() })).min(1),
  /** The vocabulary, in the order sent: L1 … are `labels`, J1 … `projects`, F1 … `folders`. */
  labels: z.array(z.string()),
  projects: z.array(z.string()),
  folders: z.array(z.string()),
  /** What is already on the source, by id; each is also in the vocabulary. */
  already: z.object({ labels: z.array(z.string()), projects: z.array(z.string()), folders: z.array(z.string()) }),
  counts: z.object({
    passages: z.object({ total: z.number().int(), covered: z.number().int(), tooLong: z.number().int(), toSend: z.number().int() }),
    vocabulary: z.object({ sent: Counts, leftOut: Counts, withheld: Counts }),
  }),
});
export type OrganiseTaskInput = z.infer<typeof OrganiseTaskInput>;

/** The task input of a stored preview, or null when it holds none (another task, or not readable). */
export function organiseTaskInput(value: unknown): OrganiseTaskInput | null {
  const parsed = OrganiseTaskInput.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** What a preview says about its request (the contract's `AiOrganisePreview`). */
export function organiseInfo(input: OrganiseTaskInput): OrganisePreviewInfo {
  return {
    scope: input.scope, part: input.part, parts: input.parts,
    passages: { ...input.counts.passages, inThisPart: input.passages.length },
    vocabulary: input.counts.vocabulary,
  };
}

// ----- rebuilding the text -----------------------------------------------------------------------------------------------

/** Why a stored request cannot be rebuilt: something it names is gone (`not_held`), or reads differently now (`changed`). */
export class OrganiseUnavailable extends Error {
  constructor(readonly reason: 'not_held' | 'changed') {
    super(reason);
  }
}

type LabelRow = typeof label.$inferSelect;

const json = (value: unknown) => JSON.stringify(value);

/** One vocabulary line, after its reference. A topic is sent with its broader topics' names, the root first. */
function labelLine(l: Pick<LabelRow, 'kind' | 'name' | 'mentionType' | 'synonyms'>, broader: string[]): string {
  const synonyms = l.synonyms.slice(0, VOCABULARY_MAX_SYNONYMS);
  return [
    l.kind, json(l.name),
    ...(l.kind === 'mention' && l.mentionType ? ['type', l.mentionType] : []),
    ...(broader.length ? ['broader', json(broader)] : []),
    ...(synonyms.length ? ['synonyms', json(synonyms)] : []),
  ].join(' ');
}
const projectLine = (name: string) => `project ${json(name)}`;
/** A folder as its path from its project: the project's name, then each folder's. */
const folderLine = (path: string[]) => `folder ${json(path)}`;

/**
 * A passage's header: its kind and, for a message, its speaker and time as the text stores them. `parts`: the map of a
 * file that is not text (ADR-0025 §4): its text is laid out from the map, so a line like a conversation's header is
 * text, never a message with a speaker.
 */
function passageHeaders(revisionText: string, origin: Record<string, unknown>, parts?: readonly MapPart[] | null) {
  const messages = readingLayout(revisionText, origin, parts).blocks.flatMap(b => (b.type === 'message' ? [b] : []));
  return (p: { kind: string; startChar: number }): string => {
    if (p.kind !== 'message') return p.kind;
    const m = messages.find(b => b.start <= p.startChar && p.startChar < b.end);
    return m ? `message speaker ${json(m.speaker)} time ${json(m.at ?? 'unknown')}` : 'message';
  };
}

/** The headers of a revision's passages (passageHeaders), with its map when it is a file that is not text. */
async function headersOf(exec: Exec, workspaceId: string, src: SourceRow, revision: { id: string; text: string; readState: string | null }) {
  // Loaded when first needed, not with this module: sources.repository.ts leads (through views.service.ts) to
  // result-cache.ts, which reads this module's ORGANISE_JSON_SCHEMA as it loads, so a static import is a cycle.
  const { revisionPartsOf } = await import('../modules/sources/sources.repository.js');
  const parts = revision.readState === null ? undefined : await revisionPartsOf(exec, workspaceId, revision.id);
  return passageHeaders(revision.text, (src.origin ?? {}) as Record<string, unknown>, parts);
}

/** The broader topics of each topic, root first, by id; read from every topic of the workspace. */
async function broaderPaths(exec: Exec, workspaceId: string): Promise<(id: string) => string[]> {
  const topics = await exec.select({ id: label.id, name: label.name, parentLabelId: label.parentLabelId }).from(label)
    .where(and(eq(label.workspaceId, workspaceId), eq(label.kind, 'topic')));
  const byId = new Map(topics.map(t => [t.id, t]));
  return id => {
    const path: string[] = [];
    for (let at = byId.get(id)?.parentLabelId ?? null, steps = 0; at && steps < 1000; steps++) {
      const t = byId.get(at);
      if (!t) break;
      path.unshift(t.name);
      at = t.parentLabelId;
    }
    return path;
  };
}

/** Every folder's path from its project (project name first), by folder id, for these projects. */
async function folderPaths(exec: Exec, workspaceId: string): Promise<Map<string, { projectId: string; path: string[] }>> {
  const projects = new Map((await exec.select({ id: project.id, name: project.name }).from(project).where(eq(project.workspaceId, workspaceId)))
    .map(p => [p.id, p.name]));
  const folders = await exec.select({ id: folder.id, projectId: folder.projectId, parentFolderId: folder.parentFolderId, name: folder.name })
    .from(folder).where(eq(folder.workspaceId, workspaceId));
  const byId = new Map(folders.map(f => [f.id, f]));
  const out = new Map<string, { projectId: string; path: string[] }>();
  for (const f of folders) {
    const names: string[] = [];
    for (let at: typeof f | undefined = f, steps = 0; at && steps < 1000; steps++) {
      names.unshift(at.name);
      at = at.parentFolderId ? byId.get(at.parentFolderId) : undefined;
    }
    out.set(f.id, { projectId: f.projectId, path: [projects.get(f.projectId) ?? '', ...names] });
  }
  return out;
}

/** One stored request, rebuilt: the exact text, and the passages it holds (ids for the answer's checks and the cache). */
export interface OrganiseRebuilt {
  promptText: string;
  passages: Array<{ id: string; ordinal: number; startChar: number; endChar: number; normalisedSha256: string }>;
  /** The vocabulary's ids by reference, and the kind of each label (for the answer's checks). */
  labels: Array<{ id: string; kind: LabelRow['kind'] }>;
  projects: string[];
  folders: string[];
}

/**
 * The exact text of an organising request, rebuilt from what its preview stored: the passages from the immutable
 * revision, and the names, the title and the paths as they are now. Throws OrganiseUnavailable when a passage, label,
 * project or folder it names is gone (`not_held`) or a passage's span no longer matches its index (`changed`).
 */
export async function rebuildOrganise(
  exec: Exec, workspaceId: string, sourceId: string, revisionId: string, input: OrganiseTaskInput, version: number = ORGANISE_INSTRUCTIONS_VERSION,
): Promise<OrganiseRebuilt> {
  const src = (await exec.select().from(source).where(and(eq(source.id, sourceId), eq(source.workspaceId, workspaceId))))[0];
  const revision = (await exec.select({ id: sourceRevision.id, text: sourceRevision.contentText, readState: sourceRevision.readState }).from(sourceRevision)
    .where(and(eq(sourceRevision.id, revisionId), eq(sourceRevision.sourceId, sourceId))))[0];
  if (!src || !revision) throw new OrganiseUnavailable('not_held');
  const { prompt, ...rest } = await assemble(exec, workspaceId, src, revision, input);
  return { promptText: buildOrganisePrompt(prompt, version), ...rest };
}

/** The parts of the text: the names as they are now, the passages from the revision, by what the task input names. */
async function assemble(
  exec: Exec, workspaceId: string, src: SourceRow, revision: { id: string; text: string; readState: string | null },
  input: Pick<OrganiseTaskInput, 'passages' | 'labels' | 'projects' | 'folders' | 'already'>,
): Promise<Omit<OrganiseRebuilt, 'promptText'> & { prompt: OrganisePromptInput }> {
  const ordinals = input.passages.map(p => p.ordinal);
  const rows = ordinals.length
    ? await exec.select().from(sourcePassage).where(and(eq(sourcePassage.revisionId, revision.id), inArray(sourcePassage.ordinal, ordinals)))
    : [];
  const byOrdinal = new Map(rows.map(r => [r.ordinal, r]));
  const header = await headersOf(exec, workspaceId, src, revision);
  const passages: OrganiseRebuilt['passages'] = [];
  const blocks: OrganisePromptInput['passages'] = [];
  for (const p of input.passages) {
    const row = byOrdinal.get(p.ordinal);
    if (!row) throw new OrganiseUnavailable('not_held');
    if (row.startChar !== p.start || row.endChar !== p.end) throw new OrganiseUnavailable('changed');
    passages.push({ id: row.id, ordinal: row.ordinal, startChar: row.startChar, endChar: row.endChar, normalisedSha256: row.normalisedSha256 });
    blocks.push({ ref: `P${row.ordinal}`, header: header(row), text: revision.text.slice(row.startChar, row.endChar) });
  }
  const vocabulary = await vocabularyLines(exec, workspaceId, input);
  return {
    prompt: { vocabulary: vocabulary.lines, already: vocabulary.already, source: { kind: src.kind, title: src.title }, passages: blocks },
    passages, labels: vocabulary.labels, projects: [...input.projects], folders: [...input.folders],
  };
}

/**
 * The vocabulary's lines as they read now (`L…`, `J…`, `F…`, in the order the task input names them), the references of
 * what is already on the source, and each label's kind. Throws OrganiseUnavailable when a name it names is gone.
 */
async function vocabularyLines(
  exec: Exec, workspaceId: string, input: Pick<OrganiseTaskInput, 'labels' | 'projects' | 'folders' | 'already'>,
): Promise<{ lines: string[]; already: string[]; labels: OrganiseRebuilt['labels'] }> {
  const labelRows = input.labels.length
    ? await exec.select().from(label).where(and(eq(label.workspaceId, workspaceId), inArray(label.id, input.labels)))
    : [];
  const labelsById = new Map(labelRows.map(l => [l.id, l]));
  const broader = await broaderPaths(exec, workspaceId);
  const projectRows = input.projects.length
    ? await exec.select({ id: project.id, name: project.name }).from(project).where(and(eq(project.workspaceId, workspaceId), inArray(project.id, input.projects)))
    : [];
  const projectsById = new Map(projectRows.map(p => [p.id, p.name]));
  const paths = input.folders.length ? await folderPaths(exec, workspaceId) : new Map<string, { projectId: string; path: string[] }>();

  const vocabulary: string[] = [];
  const labels: OrganiseRebuilt['labels'] = [];
  input.labels.forEach((id, i) => {
    const l = labelsById.get(id);
    if (!l) throw new OrganiseUnavailable('not_held');
    labels.push({ id, kind: l.kind });
    vocabulary.push(`L${i + 1} ${labelLine(l, l.kind === 'topic' ? broader(id) : [])}`);
  });
  input.projects.forEach((id, i) => {
    const name = projectsById.get(id);
    if (name === undefined) throw new OrganiseUnavailable('not_held');
    vocabulary.push(`J${i + 1} ${projectLine(name)}`);
  });
  input.folders.forEach((id, i) => {
    const f = paths.get(id);
    if (!f) throw new OrganiseUnavailable('not_held');
    vocabulary.push(`F${i + 1} ${folderLine(f.path)}`);
  });
  const refOf = (list: string[], prefix: string) => (id: string) => {
    const at = list.indexOf(id);
    if (at < 0) throw new OrganiseUnavailable('changed');
    return `${prefix}${at + 1}`;
  };
  const already = [
    ...input.already.labels.map(refOf(input.labels, 'L')),
    ...input.already.projects.map(refOf(input.projects, 'J')),
    ...input.already.folders.map(refOf(input.folders, 'F')),
  ];
  return { lines: vocabulary, already, labels };
}

// ----- planning a request --------------------------------------------------------------------------------------------------

interface VocabCandidate {
  type: 'topic' | 'tag' | 'mention' | 'project' | 'folder';
  id: string;
  /** Confirmed assignments of a label; sources filed for a project or folder. */
  uses: number;
  sortName: string;
  /** The line without its reference. */
  line: string;
}

const TYPE_ORDER: Record<VocabCandidate['type'], number> = { topic: 0, tag: 1, mention: 2, project: 3, folder: 4 };
/** Room for the longest reference and its space ("L500 "), so the budget holds whatever the numbering. */
const REF_ROOM = 6;
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** The most used first, then by name (lower case, then exactly), then by id: the same state always gives the same order. */
const rank = (a: VocabCandidate, b: VocabCandidate) => b.uses - a.uses || byCodePoint(a.sortName.toLowerCase(), b.sortName.toLowerCase())
  || byCodePoint(a.sortName, b.sortName) || byCodePoint(a.id, b.id);

/** ADR-0021 §4, §5: the vocabulary this workspace may send now, within the limits, and what was left out or withheld. */
async function chooseVocabulary(exec: Exec, workspaceId: string, withheld: WithheldNames) {
  const labelRows = await exec.select({
    id: label.id, kind: label.kind, name: label.name, mentionType: label.mentionType, synonyms: label.synonyms,
    uses: sql<number>`(SELECT count(*)::int FROM label_assignment la WHERE la.label_id = ${label.id} AND la.state = 'confirmed')`,
  }).from(label).where(and(eq(label.workspaceId, workspaceId), isNull(label.mergedIntoLabelId), isNull(label.archivedAt)));
  const projectRows = await exec.select({
    id: project.id, name: project.name,
    uses: sql<number>`(SELECT count(*)::int FROM source_project sp WHERE sp.project_id = ${project.id})`,
  }).from(project).where(and(eq(project.workspaceId, workspaceId), isNull(project.archivedAt)));
  const liveProjects = new Set(projectRows.map(p => p.id));
  const folderUses = new Map((await exec.execute<{ folder_id: string; n: number }>(sql`SELECT fs.folder_id, count(*)::int AS n FROM folder_source fs
    WHERE fs.workspace_id = ${workspaceId} GROUP BY fs.folder_id`)).rows.map(r => [r.folder_id, Number(r.n)]));
  const paths = await folderPaths(exec, workspaceId);
  const broader = await broaderPaths(exec, workspaceId);

  const withheldCount: OrganiseNameCounts = { labels: 0, projects: 0, folders: 0 };
  const candidates: VocabCandidate[] = [];
  for (const l of labelRows) {
    if (withheld.labels.has(l.id)) {
      withheldCount.labels++;
      continue;
    }
    candidates.push({ type: l.kind, id: l.id, uses: Number(l.uses), sortName: l.name, line: labelLine(l, l.kind === 'topic' ? broader(l.id) : []) });
  }
  for (const p of projectRows) {
    if (withheld.projects.has(p.id)) {
      withheldCount.projects++;
      continue;
    }
    candidates.push({ type: 'project', id: p.id, uses: Number(p.uses), sortName: p.name, line: projectLine(p.name) });
  }
  for (const [id, f] of paths) {
    if (!liveProjects.has(f.projectId)) continue;
    if (withheld.folders.has(id)) {
      withheldCount.folders++;
      continue;
    }
    candidates.push({ type: 'folder', id, uses: folderUses.get(id) ?? 0, sortName: f.path.join('\u0000'), line: folderLine(f.path) });
  }

  // The most used are kept: within the count of each group and the characters of all lines together.
  candidates.sort((a, b) => rank(a, b) || TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  const kept: VocabCandidate[] = [];
  const leftOut: OrganiseNameCounts = { labels: 0, projects: 0, folders: 0 };
  let labels = 0;
  let places = 0;
  let chars = 0;
  for (const c of candidates) {
    const isLabel = c.type === 'topic' || c.type === 'tag' || c.type === 'mention';
    const cost = REF_ROOM + c.line.length + 1;
    if ((isLabel ? labels >= VOCABULARY_MAX_LABELS : places >= VOCABULARY_MAX_PLACES) || chars + cost > VOCABULARY_MAX_CHARS) {
      leftOut[isLabel ? 'labels' : c.type === 'project' ? 'projects' : 'folders']++;
      continue;
    }
    kept.push(c);
    chars += cost;
    if (isLabel) labels++;
    else places++;
  }
  // Sent in this order: topics, tags, mentions, projects, folders; within each, the most used first.
  kept.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || rank(a, b));
  return {
    labels: kept.filter(c => TYPE_ORDER[c.type] <= 2).map(c => c.id),
    projects: kept.filter(c => c.type === 'project').map(c => c.id),
    folders: kept.filter(c => c.type === 'folder').map(c => c.id),
    leftOut,
    withheld: withheldCount,
  };
}

export interface OrganisePlanRequest {
  workspaceId: string;
  /** The source, already disclosed (it may go to AI). */
  source: SourceRow;
  scope: OrganiseScope;
  /** 1-based. */
  part: number;
  /** POII_AI_MAX_INPUT_CHARS: the passages one request holds, in characters (each passage's line and text). */
  maxInputChars: number;
  /** The model's long-prompt threshold in tokens, when it has one: a part's input estimate stays at or under it. */
  longPromptTokens: number | null;
  /** pricing.ts estimateInputTokens. */
  estimateTokens: (text: string) => number;
  /**
   * ADR-0021 §9: coverage as it was at this moment (a run's start), instead of now. A run's own answers then never move
   * its parts, so part N stays part N for the whole run, and so does the preview id derived from it.
   */
  coveredBefore?: Date | null;
}

export interface OrganisePlan {
  revisionId: string;
  taskInput: OrganiseTaskInput;
  rebuilt: OrganiseRebuilt;
}

type PassageRow = typeof sourcePassage.$inferSelect;

/** One passage as part of a request: its exact length in UTF-16 code units and in UTF-8 bytes. */
interface PassageBlock {
  row: PassageRow;
  chars: number;
  bytes: number;
}

/**
 * ADR-0021 §3: the source's current revision, its passages, how many an earlier request covered (by normalised text;
 * only coverage recorded before `coveredBefore`, when given), and those a request under `scope` would send. Null when the
 * source has no revision.
 */
async function passagesToSend(exec: Exec, sourceId: string, scope: OrganiseScope, coveredBefore: Date | null) {
  const revision = (await exec.select({
    id: sourceRevision.id, text: sourceRevision.contentText, indexed: sourceRevision.normalisedSha256, readState: sourceRevision.readState,
  })
    .from(sourceRevision).where(eq(sourceRevision.sourceId, sourceId)).orderBy(sourceRevision.revisionNo)).at(-1);
  if (!revision) return null;
  const rows = await exec.select().from(sourcePassage).where(eq(sourcePassage.revisionId, revision.id)).orderBy(sourcePassage.ordinal);
  const hashes = [...new Set(rows.map(r => r.normalisedSha256))];
  const done = hashes.length
    ? new Set((await exec.select({ hash: organisePassageDone.passageSha256 }).from(organisePassageDone).where(and(
      eq(organisePassageDone.sourceId, sourceId), inArray(organisePassageDone.passageSha256, hashes),
      coveredBefore ? lt(organisePassageDone.doneAt, coveredBefore) : undefined,
    ))).map(r => r.hash))
    : new Set<string>();
  const covered = rows.filter(r => done.has(r.normalisedSha256)).length;
  const wanted = scope === 'all' ? rows : rows.filter(r => !done.has(r.normalisedSha256));
  return { revision, rows, covered, wanted, notIndexed: !revision.indexed && !rows.length };
}

/**
 * ADR-0021 §4: the passages cut into parts at passage boundaries, so that a part's passages stay within maxInputChars
 * and its input estimate within the model's long-prompt threshold. `fixedBytes` is the text without passages; a part's
 * text is exactly that plus its blocks (prompt.ts joins lines, and every marker has the same length). A passage that
 * alone exceeds either limit is never cut: it is left out (`tooLong`).
 */
function cutParts(
  wanted: PassageRow[], revisionText: string, header: (p: { kind: string; startChar: number }) => string, fixedBytes: number,
  maxInputChars: number, longPromptTokens: number | null,
): { sendable: number; tooLong: number; parts: PassageBlock[][] } {
  const maxBytes = longPromptTokens === null ? Number.POSITIVE_INFINITY : maxBytesUnder(longPromptTokens);
  const placeholder = 'M'.repeat(MARKER_CHARS);
  const blocks: PassageBlock[] = wanted.map(r => {
    const block = `\n${organisePassageLine(placeholder, `P${r.ordinal}`, header(r))}\n${revisionText.slice(r.startChar, r.endChar)}`;
    return { row: r, chars: block.length, bytes: Buffer.byteLength(block, 'utf8') };
  });
  const sendable = blocks.filter(b => b.chars <= maxInputChars && fixedBytes + b.bytes <= maxBytes);
  const parts: PassageBlock[][] = [];
  let current: PassageBlock[] = [];
  let chars = 0;
  let bytes = fixedBytes;
  for (const b of sendable) {
    if (current.length && (chars + b.chars > maxInputChars || bytes + b.bytes > maxBytes)) {
      parts.push(current);
      current = [];
      chars = 0;
      bytes = fixedBytes;
    }
    current.push(b);
    chars += b.chars;
    bytes += b.bytes;
  }
  if (current.length) parts.push(current);
  return { sendable: sendable.length, tooLong: blocks.length - sendable.length, parts };
}

/**
 * ADR-0021 §3, §4: the request for one part of one source's organising. The current revision's passages, those already
 * covered left out under `new`; the vocabulary without withheld names; the passages cut into parts at passage
 * boundaries, so that a part's passages stay within maxInputChars and its input estimate within the model's long-prompt
 * threshold. A passage that alone exceeds either is never cut: it is left out and counted (`tooLong`); with the default
 * limit no passage can, because passages are at most 2,000 characters. 409 nothing_new when nothing is left to send;
 * 400 invalid_part for a part past the last.
 */
export async function planOrganise(exec: Exec, request: OrganisePlanRequest): Promise<OrganisePlan> {
  const { workspaceId, source: src } = request;
  const found = await passagesToSend(exec, src.id, request.scope, request.coveredBefore ?? null);
  if (!found) throw conflict('nothing_new', 'This source has no text to organise', { sourceId: src.id, passages: 0 });
  const { revision, rows, covered, wanted } = found;
  if (found.notIndexed) {
    throw conflict('nothing_new', 'This source’s passages are not indexed yet; try again in a minute', { sourceId: src.id, passages: 0, notIndexed: true });
  }

  const withheld = await withheldNames(exec, workspaceId);
  const vocabulary = await chooseVocabulary(exec, workspaceId, withheld);
  const already = await alreadyOn(exec, src.id, vocabulary);

  // The text without passages, and each passage's block: a part's size is exactly their sum.
  const names = { labels: vocabulary.labels, projects: vocabulary.projects, folders: vocabulary.folders, already };
  const fixed = buildOrganisePrompt((await assemble(exec, workspaceId, src, revision, { ...names, passages: [] })).prompt);
  const header = await headersOf(exec, workspaceId, src, revision);
  const cut = cutParts(wanted, revision.text, header, Buffer.byteLength(fixed, 'utf8'), request.maxInputChars, request.longPromptTokens);
  const { parts, tooLong } = cut;
  if (!parts.length) {
    throw conflict('nothing_new', request.scope === 'all'
      ? 'This source has no passage that can be sent'
      : 'Every passage of this source was organised before; nothing new to send (ask for everything again with scope "all")', {
      sourceId: src.id, passages: rows.length, covered, tooLong,
    });
  }
  if (request.part > parts.length) {
    throw badRequest('invalid_part', `This request has ${parts.length} part${parts.length === 1 ? '' : 's'}; part ${request.part} does not exist`, {
      parts: parts.length,
    });
  }
  const chosen = parts[request.part - 1]!;
  const taskInput: OrganiseTaskInput = {
    v: 1,
    scope: request.scope,
    ...names,
    part: request.part,
    parts: parts.length,
    passages: chosen.map(b => ({ ordinal: b.row.ordinal, start: b.row.startChar, end: b.row.endChar })),
    counts: {
      passages: { total: rows.length, covered, tooLong, toSend: cut.sendable },
      vocabulary: {
        sent: { labels: vocabulary.labels.length, projects: vocabulary.projects.length, folders: vocabulary.folders.length },
        leftOut: vocabulary.leftOut,
        withheld: vocabulary.withheld,
      },
    },
  };
  const rebuilt = await rebuildOrganise(exec, workspaceId, src.id, revision.id, taskInput);
  if (request.longPromptTokens !== null && request.estimateTokens(rebuilt.promptText) > request.longPromptTokens) {
    // Cannot happen with the sizes above; refused rather than sent at the long-prompt rates.
    throw conflict('nothing_new', 'This part would pass the model’s long-prompt threshold; nothing was prepared', { sourceId: src.id });
  }
  return { revisionId: revision.id, taskInput, rebuilt };
}

// ----- the size of a run ---------------------------------------------------------------------------------------------------

/** ADR-0021 §9: what one source of a run would send, planned now. */
export interface OrganiseSourceSize {
  sourceId: string;
  /** Each part's input estimate (estimateInputTokens of its exact text), in order; empty when nothing would be sent. */
  partTokens: number[];
  /** The current revision is not indexed yet: its parts are not known until it is. */
  notIndexed: boolean;
}

/**
 * ADR-0021 §8, §9: the requests a run over these sources would make now, each with its input estimate, planned exactly as
 * planOrganise plans each part (the same vocabulary, the same cut), so that the run's upper estimate is the sum of the
 * reservations its requests would make. The vocabulary is chosen once; sources are read one at a time. With it, the
 * vocabulary's counts (the same for every source: sent, left out by the limits, withheld as never send), for the run's
 * approval form (ADR-0021 §10).
 */
export async function organiseSizes(exec: Exec, request: {
  workspaceId: string; sources: SourceRow[]; scope: OrganiseScope; maxInputChars: number; longPromptTokens: number | null;
}): Promise<{ sizes: OrganiseSourceSize[]; vocabulary: OrganisePreviewInfo['vocabulary'] }> {
  const { workspaceId } = request;
  const vocabulary = await chooseVocabulary(exec, workspaceId, await withheldNames(exec, workspaceId));
  const counts: OrganisePreviewInfo['vocabulary'] = {
    sent: { labels: vocabulary.labels.length, projects: vocabulary.projects.length, folders: vocabulary.folders.length },
    leftOut: vocabulary.leftOut,
    withheld: vocabulary.withheld,
  };
  const names = { labels: vocabulary.labels, projects: vocabulary.projects, folders: vocabulary.folders };
  const { lines } = await vocabularyLines(exec, workspaceId, { ...names, already: { labels: [], projects: [], folders: [] } });
  const out: OrganiseSourceSize[] = [];
  for (const src of request.sources) {
    const found = await passagesToSend(exec, src.id, request.scope, null);
    if (!found || found.notIndexed) {
      out.push({ sourceId: src.id, partTokens: [], notIndexed: !!found?.notIndexed });
      continue;
    }
    const already = await alreadyOn(exec, src.id, vocabulary);
    const refs = [
      ...already.labels.map(id => `L${names.labels.indexOf(id) + 1}`),
      ...already.projects.map(id => `J${names.projects.indexOf(id) + 1}`),
      ...already.folders.map(id => `F${names.folders.indexOf(id) + 1}`),
    ];
    const fixed = buildOrganisePrompt({ vocabulary: lines, already: refs, source: { kind: src.kind, title: src.title }, passages: [] });
    const fixedBytes = Buffer.byteLength(fixed, 'utf8');
    const header = await headersOf(exec, workspaceId, src, found.revision);
    const { parts } = cutParts(found.wanted, found.revision.text, header, fixedBytes, request.maxInputChars, request.longPromptTokens);
    out.push({
      sourceId: src.id, notIndexed: false,
      partTokens: parts.map(part => estimateInputTokensOfBytes(fixedBytes + part.reduce((n, b) => n + b.bytes, 0))),
    });
  }
  return { sizes: out, vocabulary: counts };
}

/** A UTF-16 code unit that takes three UTF-8 bytes: the most any code unit takes, so the largest estimate. */
const WIDEST = '\u4e00';
/** Room for a title of 500 characters, each escaped as `\uXXXX` in the request (six bytes). */
const WIDEST_TITLE_CHARS = 1000;
const widestOrganise = new Map<string, number>();

/**
 * ADR-0019 §5 for organising (`perRequestMaxUsd`): the largest input estimate one organising request can have within
 * POII's limits. Passages of POII_AI_MAX_INPUT_CHARS code units, a vocabulary of VOCABULARY_MAX_CHARS, every name of the
 * vocabulary already on the source and the longest title, all of the widest characters; and never above the model's
 * long-prompt threshold, under which every part is cut (planOrganise).
 */
export function organiseMaxInputTokensEstimate(maxInputChars: number, longPromptTokens: number | null, version: number = ORGANISE_INSTRUCTIONS_VERSION): number {
  const key = `${version}:${maxInputChars}`;
  let widest = widestOrganise.get(key);
  if (widest === undefined) {
    const already = [
      ...Array.from({ length: VOCABULARY_MAX_LABELS }, (_, i) => `L${i + 1}`),
      ...Array.from({ length: VOCABULARY_MAX_PLACES }, (_, i) => `F${i + 1}`),
    ];
    widest = estimateInputTokens(buildOrganisePrompt({
      vocabulary: [WIDEST.repeat(VOCABULARY_MAX_CHARS)], already, source: { kind: 'upload', title: WIDEST.repeat(WIDEST_TITLE_CHARS) },
      passages: [{ ref: 'P0', header: 'message', text: WIDEST.repeat(maxInputChars) }],
    }, version));
    widestOrganise.set(key, widest);
  }
  return longPromptTokens === null ? widest : Math.min(widest, longPromptTokens);
}

/** ADR-0021 §4: what is already on the source and in the vocabulary: labels confirmed on it, and where it is filed. */
async function alreadyOn(exec: Exec, sourceId: string, vocabulary: { labels: string[]; projects: string[]; folders: string[] }) {
  const labels = new Set((await exec.select({ id: labelAssignment.labelId }).from(labelAssignment).where(and(
    eq(labelAssignment.sourceId, sourceId), eq(labelAssignment.target, 'source'), eq(labelAssignment.state, 'confirmed'),
  ))).map(r => r.id));
  const projects = new Set((await exec.select({ id: sourceProject.projectId }).from(sourceProject).where(eq(sourceProject.sourceId, sourceId))).map(r => r.id));
  const folders = new Set((await exec.select({ id: folderSource.folderId }).from(folderSource).where(eq(folderSource.sourceId, sourceId))).map(r => r.id));
  return {
    labels: vocabulary.labels.filter(id => labels.has(id)),
    projects: vocabulary.projects.filter(id => projects.has(id)),
    folders: vocabulary.folders.filter(id => folders.has(id)),
  };
}

// ----- checking an answer --------------------------------------------------------------------------------------------------

const REF = /^([LJF])([1-9][0-9]{0,5})$/;
const LINE_BREAK = /[\r\n\p{Zl}\p{Zp}]/u;

/**
 * ADR-0021 §6, the checks that need the request: at most SUGGESTIONS_MAX_PER_ANSWER items (`over_limit`); a reference
 * this request sent (`unknown_ref`), or else a new tag or mention, never a topic, named on one line without a control
 * character (`bad_new_label`);
 * projects and folders, and mentions, only where they belong, and a passage this request held (`not_allowed_here`).
 * What is left is mapped to ids; the labels module checks the quote against the stored text, what is already there or
 * was rejected, and duplicates, and stores the rest as `suggested`.
 */
export function checkOrganiseAnswer(
  raw: RawOrganiseSuggestion[], request: Pick<OrganiseRebuilt, 'labels' | 'projects' | 'folders' | 'passages'>,
): { items: OrganiseItem[]; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {};
  const drop = (reason: string) => { dropped[reason] = (dropped[reason] ?? 0) + 1; };
  const passages = new Map(request.passages.map(p => [`P${p.ordinal}`, p.id]));
  const items: OrganiseItem[] = [];
  raw.forEach((s, index) => {
    if (index >= SUGGESTIONS_MAX_PER_ANSWER) {
      drop('over_limit');
      return;
    }
    let what: OrganiseItem['what'];
    let isMention = false;
    let isPlace = false;
    const ref = s.ref.trim();
    if (ref) {
      const m = REF.exec(ref);
      const at = m ? Number(m[2]) - 1 : -1;
      if (m?.[1] === 'L' && request.labels[at]) {
        what = { kind: 'label', labelId: request.labels[at]!.id };
        isMention = request.labels[at]!.kind === 'mention';
      } else if (m?.[1] === 'J' && request.projects[at]) {
        what = { kind: 'filing', projectId: request.projects[at]! };
        isPlace = true;
      } else if (m?.[1] === 'F' && request.folders[at]) {
        what = { kind: 'filing', folderId: request.folders[at]! };
        isPlace = true;
      } else {
        drop('unknown_ref');
        return;
      }
    } else {
      const name = s.newName.trim();
      const kind = s.newKind.trim();
      if ((kind !== 'tag' && kind !== 'mention') || !name || name.length > SUGGESTION_NEW_LABEL_MAX_CHARS || LINE_BREAK.test(name)
        || hasControlChar(name) || (kind === 'mention' && !MENTION_TYPES.includes(s.mentionType))) {
        drop('bad_new_label');
        return;
      }
      what = { kind: 'new_label', labelKind: kind, name, mentionType: kind === 'mention' ? s.mentionType : null };
      isMention = kind === 'mention';
    }
    const on = s.on === 'source' || s.on === 'passage' ? s.on : null;
    const passageId = passages.get(s.passage.trim());
    // Projects and folders are for the whole source; mentions for the passage that names them (§1).
    if (!on || !passageId || (isPlace && on !== 'source') || (isMention && on !== 'passage')) {
      drop('not_allowed_here');
      return;
    }
    items.push({ what, on, passageId, quote: s.quote, confidence: Number.isFinite(s.confidence) ? Math.min(1, Math.max(0, s.confidence)) : 0 });
  });
  return { items, dropped };
}

/** ADR-0021: an organising answer, checked against its request, as the port returns it. */
export function organiseAnswer(
  input: OrganiseTaskInput, request: OrganiseRebuilt, raw: RawOrganiseSuggestion[], complete: boolean,
): OrganiseAnswer {
  const { items, dropped } = checkOrganiseAnswer(raw, request);
  return {
    scope: input.scope, part: input.part, parts: input.parts, items, dropped,
    passageHashes: [...new Set(request.passages.map(p => p.normalisedSha256))], complete,
  };
}

/**
 * ADR-0021 §3: the passages a complete answer, or a reused result, covered: recorded per source by their normalised
 * hash, with the preview, the reused result and the person who asked. Already covered ones keep their first record.
 * Returns how many were newly covered.
 */
export async function recordCoverage(
  tx: Exec, input: { workspaceId: string; sourceId: string; actorId: string; previewId: string; resultId: string | null; hashes: string[]; now: Date },
): Promise<number> {
  if (!input.hashes.length) return 0;
  const rows = await tx.insert(organisePassageDone).values(input.hashes.map(hash => ({
    workspaceId: input.workspaceId, sourceId: input.sourceId, passageSha256: hash, createdByActorId: input.actorId,
    aiPreviewId: input.previewId, aiResultId: input.resultId, doneAt: input.now,
  }))).onConflictDoNothing().returning({ hash: organisePassageDone.passageSha256 });
  return rows.length;
}
