// Topics, tags, mentions and rules (ADR-0015 §6): what the pages, their server actions, the source page's labels
// panel and the unit tests share. Plain functions with no 'use client', so a server component may import them.
//
// The pages keep their state in the address: /labels takes `?q=` (a filter that matches names and synonyms),
// `?change=<label id>` (the label being changed), `?into=<label id>` (the label it would merge into) and
// `?archived=1`; /rules takes `?undo=<rule id>` and `?remove=<rule id>` (the confirmations). Only ids and fixed
// words are read from the address.
import type {
  AssignmentView, FolderView, ImportBatchView, LabelKind, LabelView, ProjectView, RuleAction, RuleCondition, RuleView,
} from '@poii/contracts';
import { idOrUndefined, pathText } from './files';
import { labelKindTerms, labelOf } from './labels';
import { MAX_PASSAGE } from './reading';

/** How many labels the pages ask for at once (the API's most). */
export const LABEL_LIMIT = 500;

/**
 * How many labels a pick-list offers (owner's page budget, 22 Dec 2026: lists of at most 100): the most used, with
 * their broader topics so each path shows. Any other label is found by typing its name: the add-a-label field is
 * matched on the server against every label, and the rules' list narrows with "Find a label".
 */
export const LABEL_CHOICES = 100;

/** `GET /v1/labels` for a pick-list: the LABEL_CHOICES most used (with words, those matching them) and their ancestors. */
export function labelChoicesPath(q?: string, include = 'ancestors'): string {
  const query = new URLSearchParams({ order: 'used', limit: String(LABEL_CHOICES), include });
  if (q) query.set('q', q);
  return `/v1/labels?${query.toString()}`;
}

/** What a person typed in the add-a-label field, without the kind an offered value ends with ("Solar (Tag)" → "Solar"). */
export function typedName(typed: string): string {
  return typed.replace(/\s+/g, ' ').trim().replace(/\s*\((Topic|Tag|Mention)\)$/i, '');
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
const same = (a: string, b: string) => a.toLocaleLowerCase('en') === b.toLocaleLowerCase('en');

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// ----- the topic tree --------------------------------------------------------------------------------

export type TopicNode = { label: LabelView; children: TopicNode[] };

/**
 * The topics among `labels` as a tree, by name at every level. A topic whose broader topic is not in the list
 * (archived, or not loaded) goes to the top, so nothing is ever hidden.
 */
export function topicTree(labels: LabelView[]): TopicNode[] {
  const topics = labels.filter(l => l.kind === 'topic');
  const nodes = new Map<string, TopicNode>(topics.map(l => [l.id, { label: l, children: [] }]));
  const top: TopicNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.label.parentLabelId ? nodes.get(node.label.parentLabelId) : undefined;
    // A parent that is the node itself, or one of its own narrower topics, would hide a loop: the API refuses
    // those, but the page still shows such a topic at the top rather than lose it.
    if (parent && parent !== node && !narrowerIds(topics, node.label.id).has(parent.label.id)) parent.children.push(node);
    else top.push(node);
  }
  const sort = (list: TopicNode[]) => {
    list.sort((a, b) => byName(a.label, b.label));
    for (const n of list) sort(n.children);
    return list;
  };
  return sort(top);
}

/** Every narrower topic of `id`, at any depth (never `id` itself). */
export function narrowerIds(labels: LabelView[], id: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const l of labels) {
    if (l.kind !== 'topic' || !l.parentLabelId) continue;
    children.set(l.parentLabelId, [...(children.get(l.parentLabelId) ?? []), l.id]);
  }
  const found = new Set<string>();
  const walk = (at: string) => {
    for (const child of children.get(at) ?? []) {
      if (child === id || found.has(child)) continue;
      found.add(child);
      walk(child);
    }
  };
  walk(id);
  return found;
}

/** The broader topics of `id`, from the top of the tree down (itself not included). */
export function broaderLine(labels: LabelView[], id: string): LabelView[] {
  const byId = new Map(labels.map(l => [l.id, l]));
  const line: LabelView[] = [];
  const seen = new Set([id]);
  for (let at = byId.get(byId.get(id)?.parentLabelId ?? ''); at && !seen.has(at.id); at = byId.get(at.parentLabelId ?? '')) {
    seen.add(at.id);
    line.unshift(at);
  }
  return line;
}

/** Every topic, depth first and by name, each with its path from the top ("Energy › Solar"), for a picker. */
export function topicChoices(labels: LabelView[]): { label: LabelView; path: string[] }[] {
  const out: { label: LabelView; path: string[] }[] = [];
  const walk = (nodes: TopicNode[], above: string[]) => {
    for (const n of nodes) {
      const path = [...above, n.label.name];
      out.push({ label: n.label, path });
      walk(n.children, path);
    }
  };
  walk(topicTree(labels), []);
  return out;
}

// ----- names, synonyms and the add-a-label field ------------------------------------------------------

/** Synonyms typed one per line or separated by commas: trimmed, without blanks or repeats (ignoring capitals). */
export function parseSynonyms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\n,;]/)) {
    const word = raw.replace(/\s+/g, ' ').trim();
    if (word && !out.some(w => same(w, word))) out.push(word);
  }
  return out;
}

/**
 * What the add-a-label field offers for a label (a `<datalist>` option): its name, or, when a label of another kind
 * has the same name, its name with its kind ("Budget (Topic)").
 */
export function choiceValue(label: LabelView, all: LabelView[]): string {
  const shared = all.some(l => l.id !== label.id && l.kind !== label.kind && same(l.name, label.name));
  return shared ? `${label.name} (${labelOf(labelKindTerms, label.kind)})` : label.name;
}

export type LabelMatch = { ok: true; label: LabelView; by: 'name' | 'synonym' } | { ok: false; reason: 'empty' | 'none' | 'ambiguous'; names: string[] };

/**
 * The label a person means by what they typed or chose in the add-a-label field: an offered value, else a name,
 * else a synonym, ignoring capitals. More than one label is "ambiguous": the page asks to choose from the list.
 */
export function matchLabel(labels: LabelView[], typed: string): LabelMatch {
  const text = typed.replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, reason: 'empty', names: [] };
  const usable = labels.filter(l => !l.mergedIntoLabelId && !l.archivedAt);
  const one = (found: LabelView[], by: 'name' | 'synonym'): LabelMatch | null => {
    if (found.length === 1) return { ok: true, label: found[0]!, by };
    if (found.length > 1) return { ok: false, reason: 'ambiguous', names: found.map(l => choiceValue(l, usable)) };
    return null;
  };
  return (
    one(usable.filter(l => same(choiceValue(l, usable), text)), 'name') ??
    one(usable.filter(l => same(l.name, text)), 'name') ??
    one(usable.filter(l => l.synonyms.some(s => same(s, text))), 'synonym') ?? { ok: false, reason: 'none', names: [] }
  );
}

// ----- passages ----------------------------------------------------------------------------------------

/** A passage on one line, cut at a word near `max` characters. */
export function excerpt(text: string, start: number, end: number, max = 160): string {
  const flat = text.slice(Math.max(0, start), Math.max(start, end)).replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

/** The words of labelled and suggested passages, as the Reader's context gives them (`ReaderContextResponse.passageWords`). */
export type PassageWords = ReadonlyArray<{ revisionId: string; startChar: number; endChar: number; text: string }>;
/** A passage's words, at most `max` characters; empty when they did not come with it. */
export function wordsOf(words: PassageWords, revisionId: string, start: number, end: number, max = 80): string {
  const found = words.find(w => w.revisionId === revisionId && w.startChar === start && w.endChar === end);
  return found ? excerpt(found.text, 0, found.text.length, max) : '';
}

/**
 * The reading view at a passage: that version of the source, with the passage picked (`?select=`), as the reading
 * view's own selection does. A passage longer than the reading view can pick opens that version from the start.
 */
export function passageHref(sourceId: string, revisionId: string, startChar: number, endChar: number): string {
  const base = `/sources/${encodeURIComponent(sourceId)}/read?revision=${encodeURIComponent(revisionId)}`;
  return endChar > startChar && endChar - startChar <= MAX_PASSAGE ? `${base}&select=${startChar}-${endChar}#new-mark` : base;
}

/** Assignments by what they are on, in the order the panels show them. */
export function byTarget(assignments: AssignmentView[]) {
  return {
    sources: assignments.filter(a => a.target === 'source'),
    passages: assignments.filter(a => a.target === 'passage'),
    records: assignments.filter(a => a.target === 'record'),
  };
}

// ----- the reading view's topic pane --------------------------------------------------------------------

export type ReaderPassage = { revisionId: string; startChar: number; endChar: number };
export type ReaderLabel = {
  label: AssignmentView['label'];
  /** On the source as a whole; `byRule` when one of the rules put it there. */
  onSource: boolean;
  byRule: boolean;
  /** The passages it is on, those in the version being read first, each in the order it comes in the text. */
  passages: ReaderPassage[];
};
export type ReaderLabels = { groups: Array<{ kind: LabelKind; labels: ReaderLabel[] }>; waiting: number };

/** The kinds of label in the order the topic pane shows them, with the heading of each group. */
export const labelKindGroups: Array<{ kind: LabelKind; heading: string }> = [
  { kind: 'topic', heading: 'Topics' },
  { kind: 'tag', heading: 'Tags' },
  { kind: 'mention', heading: 'Mentions' },
];

/**
 * The topic pane of the reading view (ADR-0015 §6): the labels confirmed on a source and on its passages, each label
 * once, grouped by kind (topics, tags, mentions; an empty group is left out) and by name. Labels on records are
 * left out: the pane is about the text. `waiting` counts the suggestions on the source and its passages that nobody
 * has decided on yet.
 */
export function readerLabels(assignments: AssignmentView[], shownRevisionId: string): ReaderLabels {
  const byLabel = new Map<string, ReaderLabel>();
  let waiting = 0;
  for (const a of assignments) {
    if (a.target === 'record') continue;
    if (a.state === 'suggested') waiting++;
    if (a.state !== 'confirmed') continue;
    const entry = byLabel.get(a.label.id) ?? { label: a.label, onSource: false, byRule: false, passages: [] };
    byLabel.set(a.label.id, entry);
    if (a.target === 'source') {
      entry.onSource = true;
      entry.byRule ||= a.madeBy === 'rule';
    } else if (a.revisionId && a.startChar !== null && a.endChar !== null) {
      entry.passages.push({ revisionId: a.revisionId, startChar: a.startChar, endChar: a.endChar });
    }
  }
  const order = (p: ReaderPassage, q: ReaderPassage) =>
    (p.revisionId === shownRevisionId ? 0 : 1) - (q.revisionId === shownRevisionId ? 0 : 1) ||
    p.revisionId.localeCompare(q.revisionId) || p.startChar - q.startChar || p.endChar - q.endChar;
  for (const entry of byLabel.values()) entry.passages.sort(order);
  const groups = labelKindGroups
    .map(({ kind }) => ({ kind, labels: [...byLabel.values()].filter(l => l.label.kind === kind).sort((x, y) => byName(x.label, y.label)) }))
    .filter(g => g.labels.length);
  return { groups, waiting };
}

// ----- the /labels address --------------------------------------------------------------------------------

export type LabelsPlace = { q?: string; change?: string; into?: string; archived?: boolean };

type Raw = Record<string, string | string[] | undefined>;
const firstOf = (raw: Raw, key: string) => {
  const v = raw[key];
  return Array.isArray(v) ? v[0] : v;
};

export function parseLabelsPlace(raw: Raw): LabelsPlace {
  const place: LabelsPlace = {};
  const q = firstOf(raw, 'q')?.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (q) place.q = q;
  const change = idOrUndefined(firstOf(raw, 'change'));
  if (change) place.change = change;
  const into = idOrUndefined(firstOf(raw, 'into'));
  if (change && into && into !== change) place.into = into;
  if (firstOf(raw, 'archived') === '1') place.archived = true;
  return place;
}

/** The address of /labels in a given state, with an optional notice key (a fixed word, lib/notices.ts). */
export function labelsHref(place: LabelsPlace, notice?: string, hash?: string): string {
  const query = new URLSearchParams();
  if (place.q) query.set('q', place.q);
  if (place.change) query.set('change', place.change);
  if (place.change && place.into) query.set('into', place.into);
  if (place.archived) query.set('archived', '1');
  if (notice) query.set('notice', notice);
  const text = query.toString();
  return `/labels${text ? `?${text}` : ''}${hash ? `#${hash}` : ''}`;
}

/**
 * Where an action on an assignment goes back to: a source page or a label page, by id only. Anything else is
 * refused, so a form can never send the browser somewhere else.
 */
export function returnPath(value: string | undefined): string | undefined {
  const m = /^\/(sources|labels)\/([0-9a-f-]{36})$/i.exec((value ?? '').trim());
  const id = idOrUndefined(m?.[2]);
  return m && id ? `/${m[1]!.toLowerCase()}/${id}` : undefined;
}

// ----- rules in plain words ------------------------------------------------------------------------------

export type Part = { code: string; text: string };

/** An export project the rule form can offer: from an import batch, or one a POII project stands for. */
export type KnownExportProject = { provider: 'chatgpt' | 'claude'; id: string; name: string | null; poiiProject: string | null; value: string };

/** The value of the rule form's export project choice: `provider:id`. */
export const exportProjectValue = (provider: string, id: string) => `${provider}:${id}`;

/** Reads the rule form's export project choice back; null for anything that is not `chatgpt:…` or `claude:…`. */
export function parseExportProjectValue(value: string): { provider: 'chatgpt' | 'claude'; id: string } | null {
  const m = /^(chatgpt|claude):(.{1,200})$/.exec(value.trim());
  return m ? { provider: m[1] as 'chatgpt' | 'claude', id: m[2]! } : null;
}

/**
 * Every export project POII knows of, each once: from the import batches (with the name the export gives, where it
 * gives one) and from the projects in Files and folders that stand for one. Named ones first, by name.
 */
export function knownExportProjects(batches: ImportBatchView[], projects: ProjectView[]): KnownExportProject[] {
  const byKey = new Map<string, KnownExportProject>();
  const add = (provider: 'chatgpt' | 'claude', id: string, name: string | null, poiiProject: string | null) => {
    const value = exportProjectValue(provider, id);
    const known = byKey.get(value);
    if (known) {
      known.name ??= name;
      known.poiiProject ??= poiiProject;
    } else {
      byKey.set(value, { provider, id, name, poiiProject, value });
    }
  };
  for (const batch of batches) for (const p of batch.projects) add(p.provider, p.id, p.name, p.poiiProject?.name ?? null);
  for (const project of projects) for (const ref of project.externalRefs) add(ref.provider, ref.id, null, project.name);
  return [...byKey.values()].sort((a, b) => {
    const an = a.name ?? a.poiiProject;
    const bn = b.name ?? b.poiiProject;
    if (an && bn) return an.localeCompare(bn) || a.id.localeCompare(b.id);
    return an ? -1 : bn ? 1 : a.id.localeCompare(b.id);
  });
}

/** How a known export project reads in the picker: "ChatGPT · Harbour build (g-p-…) · in Files and folders as …". */
export function exportProjectText(p: KnownExportProject): string {
  const parts = [`${providerName(p.provider)} · ${p.name ?? 'unnamed'} (${p.id})`];
  if (p.poiiProject) parts.push(`in Files and folders as “${p.poiiProject}”`);
  return parts.join(' · ');
}

const providerName = (provider: string) => (provider === 'chatgpt' ? 'ChatGPT' : provider === 'claude' ? 'Claude' : provider);

const kindPhrase: Record<string, string> = {
  paste: 'it was pasted in',
  upload: 'it is an uploaded file',
  import: 'it is a chat import',
};

/** A rule's condition as phrases, one per part, each with its code ("its title contains “invoice”"). */
export function conditionParts(condition: RuleCondition, projects: ProjectView[] = []): Part[] {
  const parts: Part[] = [];
  if (condition.exportProject) {
    const { provider, id } = condition.exportProject;
    const standsFor = projects.find(p => p.externalRefs.some(r => r.provider === provider && r.id === id));
    parts.push({
      code: 'exportProject',
      text: `it comes from the ${providerName(provider)} export project “${id}”${standsFor ? `, which “${standsFor.name}” stands for` : ''}`,
    });
  }
  if (condition.titleContains) parts.push({ code: 'titleContains', text: `its title contains “${condition.titleContains}”` });
  if (condition.sourceKind) parts.push({ code: 'sourceKind', text: kindPhrase[condition.sourceKind] ?? `it came in as “${condition.sourceKind}”` });
  return parts;
}

export type RuleNames = { projects: ProjectView[]; folders: FolderView[]; labels: LabelView[] };

/** A rule's action as phrases, one per part ("file it in “Bills › 2026”", "add the topic “Energy”"). */
export function actionParts(action: RuleAction, names: RuleNames): Part[] {
  const parts: Part[] = [];
  const project = (id: string) => names.projects.find(p => p.id === id);
  if (action.folderId) {
    const folder = names.folders.find(f => f.id === action.folderId);
    const line: string[] = [];
    for (let at = folder, steps = 0; at && steps < 1000; steps++) {
      line.unshift(at.name);
      const parentId = at.parentFolderId;
      at = parentId ? names.folders.find(f => f.id === parentId) : undefined;
    }
    const owner = folder ? project(folder.projectId) : undefined;
    parts.push({
      code: 'folderId',
      text: folder ? `file it in “${pathText([owner?.name ?? '', ...line])}”` : 'file it in a folder that is no longer there',
    });
  }
  if (action.projectId && !(action.folderId && names.folders.find(f => f.id === action.folderId)?.projectId === action.projectId)) {
    const p = project(action.projectId);
    parts.push({ code: 'projectId', text: p ? `file it in “${p.name}”` : 'file it in a project that is no longer there' });
  }
  if (action.labelId) {
    const label = names.labels.find(l => l.id === action.labelId);
    parts.push({
      code: 'labelId',
      text: label ? `add the ${labelOf(labelKindTerms, label.kind).toLowerCase()} “${label.name}”` : 'add a label that is no longer there',
    });
  }
  return parts;
}

/** "a, b and c". */
export function andList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** What a rule did that still stands, as the items undoing it would take out. Empty when nothing stands. */
export function appliedItems(applied: RuleView['applied']): string[] {
  const items: string[] = [];
  if (applied.projects) items.push(`${plural(applied.projects, 'source', 'sources')} it filed in a project`);
  if (applied.folders) items.push(`${plural(applied.folders, 'source', 'sources')} it filed in a folder`);
  if (applied.labels) items.push(`${plural(applied.labels, 'label', 'labels')} it added`);
  return items;
}
