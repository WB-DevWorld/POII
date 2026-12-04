// ADR-0020 §2 and §4: the answers POII writes by itself, with no AI call and no cost, and POII's block under an answer
// from a provider. Pure.
//
// - "Find without AI": the items POII found, each with its key, label and kind, and where POII looked. No statements.
// - "Nothing POII found covers this.": when nothing is found, and where POII looked; after a provider call, also when the
//   model said nothing covers it or no statement survived the citation check, with what POII removed and what it sent.
// - Under an answer from a provider: "Not from confirmed records" when no checked citation is to a confirmed record (and
//   what the answer drew on instead), the keys the statements cite with their labels and kinds, what the citation check
//   removed, where POII looked, and what the request sent.
//
// POII writes these from its own counts, never from a model. What they hold is saved in the chat's text, a source that
// may be sent elsewhere (search in AI context, the connector, finding decisions, share links, offline copies), so they
// hold only POII's own words and the person's own search words: no title or text of what was found (the chat's API view
// names each item and opens it), and no count of never-send matches (search in AI context never gives one; the turn's
// view does). Default here, owner to confirm: ADR-0020 §4 also lists titles and the never-send count in POII's block;
// they can be written there once never-send reaches chats (§12 step 4) and keeps a chat's flag from what it holds.
import type { AiAskItemLabel, CandidateKind } from '../../ports/ai-execution.js';
import { labelWords, recordKindWords, type FoundItem, type LabelCounts } from './retrieval.js';

export const NOTHING_COVERS_THIS = 'Nothing POII found covers this.';
export const FOUND_WITHOUT_AI =
  'Found without AI. Nothing was sent to an AI provider, and nothing here is a statement: these are the items POII found, strongest first. Open each one from the chat.';

export interface Looked {
  scope: 'workspace' | 'source';
  words: string[];
  found: LabelCounts;
  /** The passage the person asked about ("Ask about this passage"), listed first. */
  pinnedKey: string | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Where POII looked": the scope, the person's words it searched for, and what it found per label. */
export function whereLooked(looked: Looked): string {
  const scope = looked.scope === 'workspace' ? 'the whole workspace' : 'the one source this chat is about';
  const words = looked.words.length
    ? `for the words: ${looked.words.join(', ')}.`
    : 'but your message has no words to search for.';
  const f = looked.found;
  return [
    `Where POII looked: ${scope}, ${words}`,
    `Found: ${plural(f.confirmed, 'confirmed record', 'confirmed records')}, ${plural(f.replaced, 'replaced record', 'replaced records')}, `
      + `${plural(f.candidate, 'record awaiting review', 'records awaiting review')}, ${plural(f.source, 'passage', 'passages')}.`,
  ].join('\n');
}

/** One line per item: its key, label and kind. */
export function itemLine(key: string, item: FoundItem, pinned: boolean): string {
  if (item.kind === 'record') return `${key} · ${labelWords(item.label)} · ${recordKindWords(item.recordKind)} record`;
  return `${key} · ${labelWords('source')} · ${pinned ? 'the passage you asked about' : 'Passage'}`;
}

/** POII's answer without AI: the items found, or "Nothing POII found covers this.", then where it looked. */
export function answerWithoutAi(items: Array<{ key: string; item: FoundItem }>, looked: Looked): { text: string; coverage: 'not_covered' | null } {
  if (!items.length) return { text: `${NOTHING_COVERS_THIS}\n\n${whereLooked(looked)}`, coverage: 'not_covered' };
  const list = items.map(({ key, item }) => itemLine(key, item, key === looked.pinnedKey)).join('\n');
  return { text: `${FOUND_WITHOUT_AI}\n\n${list}\n\n${whereLooked(looked)}`, coverage: null };
}

// ----- POII's block under an answer from a provider (ADR-0020 §4) -------------------------------------------------------

export const NOT_FROM_CONFIRMED = 'Not from confirmed records.';
export const CHECKED_BY_POII = 'POII checked every citation against the items sent; a statement it cannot point to is never shown.';

/** One cited item: its key, its label, and a record's kind (null for a passage). */
export interface CitedItem {
  key: string;
  label: AiAskItemLabel;
  recordKind: CandidateKind | null;
}

export interface AiAnswerBlock {
  /** The items the kept statements cite, each once, in key order. */
  cited: CitedItem[];
  statementsKept: number;
  statementsRemoved: number;
  citationsRemoved: number;
  /** The model's own `not_covered`: POII says nothing covers it whatever it removed. */
  modelNotCovered: boolean;
  looked: Looked;
  /** The new items the request sent, per label. */
  sent: LabelCounts;
}

function sentLine(sent: LabelCounts): string {
  return `Sent to the AI provider with this message: ${plural(sent.confirmed, 'confirmed record', 'confirmed records')}, `
    + `${plural(sent.replaced, 'replaced record', 'replaced records')}, ${plural(sent.candidate, 'record awaiting review', 'records awaiting review')}, `
    + `${plural(sent.source, 'passage', 'passages')}.`;
}

function removedLine(b: Pick<AiAnswerBlock, 'statementsRemoved' | 'citationsRemoved'>): string | null {
  if (!b.statementsRemoved && !b.citationsRemoved) return null;
  return `POII removed ${plural(b.citationsRemoved, 'citation', 'citations')} it could not find in the items sent, and `
    + `${plural(b.statementsRemoved, 'statement', 'statements')} left with no checked citation.`;
}

const citedLine = (c: CitedItem) =>
  `${c.key} · ${labelWords(c.label)} · ${c.recordKind ? `${recordKindWords(c.recordKind)} record` : 'Passage'}`;

/**
 * POII's block under an answer from a provider, from its own counts and the keys the kept statements cite; never the
 * model's words, never a title. With no kept statement it is the whole reply: "Nothing POII found covers this."
 */
export function aiAnswerBlock(b: AiAnswerBlock): { text: string; nothingCovers: boolean } {
  const removed = removedLine(b);
  if (!b.statementsKept) {
    const parts = [NOTHING_COVERS_THIS];
    if (!b.modelNotCovered && removed) parts.push(removed);
    parts.push(whereLooked(b.looked), sentLine(b.sent));
    return { text: parts.join('\n\n'), nothingCovers: true };
  }
  const parts: string[] = [];
  if (!b.cited.some(c => c.label === 'confirmed')) {
    const drew: LabelCounts = { confirmed: 0, replaced: 0, candidate: 0, source: 0 };
    for (const c of b.cited) drew[c.label]++;
    const what = [
      drew.replaced ? plural(drew.replaced, 'replaced record', 'replaced records') : null,
      drew.candidate ? plural(drew.candidate, 'record awaiting review', 'records awaiting review') : null,
      drew.source ? plural(drew.source, 'passage from a source', 'passages from sources') : null,
    ].filter((x): x is string => !!x).join(', ');
    parts.push(`${NOT_FROM_CONFIRMED} This answer draws on ${what}.`);
  }
  parts.push(`Cited:\n${b.cited.map(citedLine).join('\n')}`);
  parts.push(removed ? `${CHECKED_BY_POII}\n${removed}` : CHECKED_BY_POII);
  parts.push(whereLooked(b.looked), sentLine(b.sent));
  return { text: parts.join('\n\n'), nothingCovers: false };
}
