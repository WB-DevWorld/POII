// Organising suggestions on screen (ADR-0021 §10): what the pages, the server action and the unit tests share. Plain
// functions with no 'use client'.
//
// A suggestion is a candidate until a person with authority confirms it, so every screen shows it as one: dashed, and
// in words ("Suggested by AI", the model, "the AI’s own estimate: 82%", "Why:" with the quote). Who suggested it, who
// asked for it and who decided it are three facts, shown apart. Every decision is a form: one button for one
// suggestion, ticked ones, or all shown. A decision names exactly the suggestions the page showed, never "whatever
// waits now".
//
// Addresses are rebuilt from ids and known codes only, so a link or a return address built here leads back to a POII
// page and nowhere else.
import type { ActorView, JobView, MentionType, OrganiseRunResult, SuggestionDecisionResult, SuggestionView } from '@poii/contracts';
import { filesHref, idOrUndefined, parsePlace } from './files';
import { actorName, formatDay, formatTime, midSentence, modelName } from './format';
import {
  aiTaskTerms, assignmentMadeByTerms, assignmentStateTerms, labelKindTerms, labelOf, mentionTypeTerms, organiseRunStopTerms, suggestionKindTerms,
} from './labels';

/** How many suggestions one page of /suggestions shows. */
export const SUGGESTIONS_PAGE = 50;
/** How many suggestions a source's own lists show at most (its page, the reading view, Files and folders). */
export const SOURCE_SUGGESTIONS = 100;
/** The most decisions one press takes; the action sends them to the API in parts of SUGGESTIONS_MAX_DECISIONS. */
export const MAX_DECISIONS_PER_PRESS = 500;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const REF = new RegExp(`^(assignment|suggestion):(${UUID})$`, 'i');
const PRESS = new RegExp(`^(confirmed|rejected)\\|(selected|shown|(?:assignment|suggestion):${UUID})$`, 'i');

export type DecisionRef = { kind: 'assignment' | 'suggestion'; id: string };
export type DecisionState = 'confirmed' | 'rejected';
/** What a press asks for: one suggestion, the ticked ones, or every one the page showed. */
export type Press = { state: DecisionState; which: 'selected' | 'shown' | DecisionRef };

/** The value a button or checkbox carries: a label is decided as its assignment, a new label or filing as itself. */
export function decisionRef(v: Pick<SuggestionView, 'kind' | 'id'>): string {
  return `${v.kind === 'label' ? 'assignment' : 'suggestion'}:${v.id}`;
}

export function parseDecisionRef(value: unknown): DecisionRef | null {
  const m = typeof value === 'string' ? REF.exec(value.trim()) : null;
  return m ? { kind: m[1]!.toLowerCase() as DecisionRef['kind'], id: m[2]!.toLowerCase() } : null;
}

/** The pressed button's value: `confirmed|selected`, `rejected|shown`, `confirmed|assignment:<id>` and so on. */
export function parsePress(value: unknown): Press | null {
  const m = typeof value === 'string' ? PRESS.exec(value.trim()) : null;
  if (!m) return null;
  const state = m[1]!.toLowerCase() as DecisionState;
  const which = m[2]!.toLowerCase();
  if (which === 'selected' || which === 'shown') return { state, which };
  return { state, which: parseDecisionRef(which)! };
}

/** The refs of a press, each once, in the order given; anything that is not a ref is left out. */
export function uniqueRefs(values: unknown[]): DecisionRef[] {
  const seen = new Set<string>();
  const out: DecisionRef[] = [];
  for (const value of values) {
    const ref = parseDecisionRef(value);
    if (!ref || seen.has(`${ref.kind}:${ref.id}`)) continue;
    seen.add(`${ref.kind}:${ref.id}`);
    out.push(ref);
  }
  return out;
}

export function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ----- after a decision ----------------------------------------------------------------------------------

export type DecisionSummary = {
  /** Decided as asked, or already so. */
  done: number;
  notPossible: number;
  /** The first reason one was not possible (`not_found`, `label_archived`, `project_archived`, `suggestion_decided`). */
  reason: string | null;
  /** Sources a filing marked never send to AI. */
  tightened: number;
};

export function summarise(results: Array<Pick<SuggestionDecisionResult, 'outcome' | 'reason' | 'tightened'>>): DecisionSummary {
  let done = 0;
  let notPossible = 0;
  let reason: string | null = null;
  let tightened = 0;
  for (const r of results) {
    tightened += r.tightened;
    if (r.outcome === 'not_possible') {
      notPossible++;
      reason ??= r.reason;
    } else done++;
  }
  return { done, notPossible, reason, tightened };
}

/**
 * The fixed notice after a decision (lib/notices.ts): one suggestion gets words for what it did (a label on, a new label
 * created, a source filed); several get one word for all. A filing into a never-send project, and a press where some
 * could no longer be decided, are said as warnings.
 */
export function decisionNotice(state: DecisionState, single: { kind: 'assignment' | 'suggestion'; suggestionKind?: SuggestionView['kind'] } | null, summary: DecisionSummary): string {
  if (single) {
    if (state === 'rejected') return 'suggestion-rejected';
    if (summary.tightened) return 'suggestion-filed-never-send';
    if (single.suggestionKind === 'filing') return 'suggestion-filed';
    if (single.suggestionKind === 'new_label') return 'suggestion-label-created';
    return 'suggestion-confirmed';
  }
  if (summary.tightened) return 'suggestions-never-send';
  if (summary.notPossible) return 'suggestions-partly';
  return state === 'confirmed' ? 'suggestions-confirmed' : 'suggestions-rejected';
}

/** Why one suggestion could not be decided, in plain words (a reason the API gives, `SuggestionNotPossibleReason`). */
export function notPossibleWords(reason: string | null): string {
  switch (reason) {
    case 'label_archived':
      return 'Its label is archived now, so it cannot be put on anything new. Unarchive the label first, or reject the suggestion. Nothing was changed.';
    case 'project_archived':
      return 'The project it would be filed in is archived now. Nothing was changed.';
    case 'suggestion_decided':
      return 'Someone decided it the other way already. A new label or a filing is decided once. Nothing was changed.';
    default:
      return 'It is gone: its source, project or folder was deleted. Nothing was changed.';
  }
}

// ----- addresses -----------------------------------------------------------------------------------------

/** The filters of /suggestions, from its address. Only ids and known codes are read. */
export type SuggestionsPlace = {
  source?: string;
  label?: string;
  /** An organising run (ADR-0021 §9): what its requests stored. */
  run?: string;
  where?: { kind: 'project' | 'folder'; id: string };
  kind?: SuggestionView['kind'];
  state?: 'confirmed' | 'rejected';
  offset?: number;
};

type Raw = Record<string, string | string[] | undefined> | URLSearchParams;

function one(raw: Raw, key: string): string | undefined {
  const value = raw instanceof URLSearchParams ? raw.get(key) ?? undefined : raw[key];
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v : undefined;
}

export function parseSuggestionsPlace(raw: Raw): SuggestionsPlace {
  const place: SuggestionsPlace = {};
  const source = idOrUndefined(one(raw, 'source'));
  if (source) place.source = source;
  const label = idOrUndefined(one(raw, 'label'));
  if (label) place.label = label;
  const run = idOrUndefined(one(raw, 'run'));
  if (run) place.run = run;
  const where = /^(project|folder):(.+)$/.exec(one(raw, 'where') ?? '');
  const whereId = idOrUndefined(where?.[2]);
  if (where && whereId) place.where = { kind: where[1] as 'project' | 'folder', id: whereId };
  // The kinds are the codes of suggestionKindTerms, which labels.test.ts keeps equal to the contract's SuggestionKind.
  const kind = one(raw, 'kind');
  if (kind && Object.hasOwn(suggestionKindTerms, kind)) place.kind = kind as SuggestionView['kind'];
  const state = one(raw, 'state');
  if (state === 'confirmed' || state === 'rejected') place.state = state;
  const offset = Number(one(raw, 'offset') ?? 0);
  if (Number.isInteger(offset) && offset > 0 && offset <= 100_000) place.offset = offset;
  return place;
}

function placeQuery(place: SuggestionsPlace): URLSearchParams {
  const query = new URLSearchParams();
  if (place.source) query.set('source', place.source);
  if (place.label) query.set('label', place.label);
  if (place.run) query.set('run', place.run);
  if (place.where) query.set('where', `${place.where.kind}:${place.where.id}`);
  if (place.kind) query.set('kind', place.kind);
  if (place.state) query.set('state', place.state);
  if (place.offset) query.set('offset', String(place.offset));
  return query;
}

/** The address of /suggestions with these filters, an optional notice key and an optional #part. */
export function suggestionsHref(place: SuggestionsPlace, notice?: string, hash?: string): string {
  const query = placeQuery(place);
  if (notice && /^[a-z-]+$/.test(notice)) query.set('notice', notice);
  const text = query.toString();
  return `/suggestions${text ? `?${text}` : ''}${hash && HASH.test(hash) ? `#${hash}` : ''}`;
}

/** The API's query for these filters (GET /v1/suggestions). */
export function suggestionsApiPath(place: SuggestionsPlace & { limit: number; include?: 'actors' }): string {
  const query = new URLSearchParams();
  if (place.source) query.set('sourceId', place.source);
  if (place.label) query.set('labelId', place.label);
  if (place.run) query.set('jobId', place.run);
  if (place.where) query.set(place.where.kind === 'folder' ? 'folderId' : 'projectId', place.where.id);
  if (place.kind) query.set('kind', place.kind);
  query.set('state', place.state ?? 'suggested');
  query.set('limit', String(place.limit));
  if (place.offset) query.set('offset', String(place.offset));
  if (place.include) query.set('include', place.include);
  return `/v1/suggestions?${query.toString()}`;
}

const HASH = /^[a-z][a-z0-9-]{0,40}$/;

/** A #part of a page a decision goes back to: lower-case words and dashes only. */
export function safeHash(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v && HASH.test(v) ? v : undefined;
}

/**
 * Where a decision goes back to, rebuilt from its known parts: a source's page or its reading view (staying in the
 * import review queue, at the version read), a label's page, the labels, /suggestions with its filters, or Files and
 * folders at its place. Anything else is undefined, so the address can lead nowhere else.
 */
export function suggestionsReturn(value: string | undefined): string | undefined {
  const raw = (value ?? '').trim();
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return undefined;
  let url: URL;
  try {
    url = new URL(raw, 'http://poii.invalid');
  } catch {
    return undefined;
  }
  if (url.origin !== 'http://poii.invalid') return undefined;
  const path = url.pathname;
  const source = new RegExp(`^/sources/(${UUID})(/read)?$`, 'i').exec(path);
  if (source) {
    const id = source[1]!.toLowerCase();
    if (!source[2]) return `/sources/${id}/read?panel=details&fold=labels`;
    const query = new URLSearchParams();
    const revision = idOrUndefined(url.searchParams.get('revision') ?? undefined);
    const review = idOrUndefined(url.searchParams.get('review') ?? undefined);
    if (revision) query.set('revision', revision);
    if (review) query.set('review', review);
    const text = query.toString();
    return `/sources/${id}/read${text ? `?${text}` : ''}`;
  }
  const label = new RegExp(`^/labels/(${UUID})$`, 'i').exec(path);
  if (label) return `/labels/${label[1]!.toLowerCase()}`;
  if (path === '/labels') return '/labels';
  if (path === '/suggestions') return suggestionsHref(parseSuggestionsPlace(url.searchParams));
  if (path === '/files') {
    const raw: Record<string, string> = {};
    for (const [k, v] of url.searchParams) raw[k] = v;
    return filesHref(parsePlace(raw));
  }
  return undefined;
}

/** `path` (from suggestionsReturn) with the notice set and a #part. */
export function withNotice(path: string, notice: string, hash?: string): string {
  const [base, search = ''] = path.split('?');
  const query = new URLSearchParams(search);
  if (/^[a-z-]+$/.test(notice)) query.set('notice', notice);
  const safe = safeHash(hash);
  return `${base}?${query.toString()}${safe ? `#${safe}` : ''}`;
}

// ----- words ---------------------------------------------------------------------------------------------

/** "Suggested by AI", "Suggested by an agent": the state and who made it, from their one label each. */
export function suggestedByWords(v: Pick<SuggestionView, 'madeBy'>): string {
  return `${labelOf(assignmentStateTerms, 'suggested')} ${midSentence(labelOf(assignmentMadeByTerms, v.madeBy))}`;
}

/** The AI's own confidence, said as its estimate and never as a fact: "the AI’s own estimate: 82%". */
export function estimateWords(confidence: number): string {
  const percent = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return `the AI’s own estimate: ${percent}%`;
}

/** The model as people say it ("Claude Haiku 5.5"). */
export function modelWords(v: Pick<SuggestionView, 'ai'>): string | null {
  return v.ai ? modelName(v.ai.model) : null;
}

/** "Confirmed by Sam, 4 Dec 2026": who decided it and when, apart from who suggested it. */
export function decidedWords(v: Pick<SuggestionView, 'state' | 'decidedAt'>, name: string | undefined): string | null {
  if (v.state === 'suggested') return null;
  const by = name ? ` by ${name}` : '';
  return `${labelOf(assignmentStateTerms, v.state)}${by}${v.decidedAt ? `, ${formatDay(v.decidedAt)}` : ''}`;
}

/** A new label's kind and what it names, in a phrase: "New tag", "New mention (technology)". */
export function newLabelWords(n: NonNullable<SuggestionView['newLabel']>): string {
  const type = n.mentionType ? ` (${labelOf(mentionTypeTerms, n.mentionType).toLowerCase()})` : '';
  return `New ${labelOf(labelKindTerms, n.kind).toLowerCase()}${type}`;
}

/** What a suggestion would do, in a few plain words for a button's accessible name: "tag Billing", "new tag Kubernetes". */
export function plainWhat(v: SuggestionView): string {
  if (v.kind === 'filing') return v.filing ? `filing in ${v.filing.path.join(' › ')}` : 'a filing';
  if (v.kind === 'new_label') return v.newLabel ? `${newLabelWords(v.newLabel).toLowerCase()} ${v.newLabel.name}` : 'a new label';
  return v.label ? `${labelOf(labelKindTerms, v.label.kind).toLowerCase()} ${v.label.name}` : 'a label';
}

/** The confirm button's words, naming its effect (ADR-0014 §2): "Confirm", "Create tag and confirm", "File it here". */
export function confirmWords(v: Pick<SuggestionView, 'kind' | 'newLabel'>): string {
  if (v.kind === 'filing') return 'File it here';
  if (v.kind === 'new_label') return `Create ${v.newLabel ? labelOf(labelKindTerms, v.newLabel.kind).toLowerCase() : 'label'} and confirm`;
  return 'Confirm';
}

// ----- grouping ------------------------------------------------------------------------------------------

/** Names by actor id, as people read them (an AI assistant's "Anthropic claude-haiku-5-5" reads "Claude Haiku 5.5 (Anthropic)"). */
export function actorNames(actors: Array<Pick<ActorView, 'id' | 'displayName'>>): Map<string, string> {
  return new Map(actors.map(a => [a.id, actorName(a.displayName)]));
}

/** Waiting suggestions per source id. */
export function countBySource(items: Array<Pick<SuggestionView, 'source'>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of items) if (v.source) out.set(v.source.id, (out.get(v.source.id) ?? 0) + 1);
  return out;
}

export type NewLabelGroup = {
  key: string;
  kind: 'tag' | 'mention';
  name: string;
  mentionType: MentionType | null;
  items: SuggestionView[];
  /** How many sources it is suggested on. */
  sources: number;
};

/**
 * New labels the AI suggested, grouped by kind and name as confirming would make them (case ignored), the most
 * suggested first, then by name: "Kubernetes (tag), suggested on 5 sources".
 */
export function newLabelGroups(items: SuggestionView[]): NewLabelGroup[] {
  const groups = new Map<string, NewLabelGroup>();
  for (const v of items) {
    if (v.kind !== 'new_label' || !v.newLabel) continue;
    const key = `${v.newLabel.kind}:${v.newLabel.name.toLocaleLowerCase('en')}`;
    const group = groups.get(key) ?? { key, kind: v.newLabel.kind, name: v.newLabel.name, mentionType: v.newLabel.mentionType, items: [], sources: 0 };
    group.items.push(v);
    groups.set(key, group);
  }
  for (const g of groups.values()) g.sources = new Set(g.items.map(v => v.source?.id).filter(Boolean)).size;
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
}

// ----- organising runs -----------------------------------------------------------------------------------

/** How many of the newest organising runs /suggestions offers to filter by, and names on the suggestions they stored. */
export const RUNS_LISTED = 20;

/**
 * The organising runs the caller may see, newest first (`GET /v1/jobs`). The kind is ORGANISE_RUN_JOB_KIND of
 * @poii/contracts, written out: this file imports only types from there, so its unit tests run under plain node.
 */
export const RUNS_API_PATH = `/v1/jobs?kind=ai.organise_run&limit=${RUNS_LISTED}`;

type RunJob = Pick<JobView, 'id' | 'createdAt' | 'status' | 'result'>;

/** The run's result as the job keeps it, or null before its first request (or for a job of another kind). */
function runResult(job: Pick<JobView, 'result'>): Pick<OrganiseRunResult, 'sources' | 'stop'> | null {
  const result = job.result as Partial<OrganiseRunResult> | null;
  return result && Array.isArray(result.sources) ? { sources: result.sources, stop: result.stop ?? null } : null;
}

/** Where a run is, in a word or two: why it ended (its one label each, ADR-0021 §9), or that it still goes. */
function runStateWord(job: RunJob): string {
  const result = runResult(job);
  if (result?.stop) return midSentence(labelOf(organiseRunStopTerms, result.stop));
  if (job.status === 'queued') return 'waiting to start';
  if (job.status === 'running') return 'still going';
  if (job.status === 'cancelled') return midSentence(labelOf(organiseRunStopTerms, 'cancelled'));
  return job.status === 'failed' ? 'ended with an error' : 'ended';
}

/**
 * An organising run as people read it, wherever a suggestion names its run: "Organising run of 4 Dec 2026, 14:05 UTC,
 * 3 sources, finished".
 */
export function runLabel(job: RunJob): string {
  const result = runResult(job);
  const sources = result ? `, ${result.sources.length} ${result.sources.length === 1 ? 'source' : 'sources'}` : '';
  return `${labelOf(aiTaskTerms, 'organise')} run of ${formatTime(job.createdAt)}${sources}, ${runStateWord(job)}`;
}

/** A run a suggestion came from: its id (the job's) and its label. */
export type RunName = { id: string; label: string };

/**
 * The run each request of these runs made, by the request's preview id: a suggestion names its run through the preview
 * it came from (`SuggestionView.ai.previewId`). One asked for every time has no run.
 */
export function runsByPreview(jobs: RunJob[]): Map<string, RunName> {
  const out = new Map<string, RunName>();
  for (const job of jobs) {
    const name = { id: job.id, label: runLabel(job) };
    for (const source of runResult(job)?.sources ?? []) for (const request of source.requests ?? []) out.set(request.previewId, name);
  }
  return out;
}
