// ADR-0020 §2 and §4: the answers POII writes by itself, with no AI call and no cost. Pure.
//
// - "Find without AI": the items POII found, each with its key, label and kind, and where POII looked. No statements.
// - "Nothing POII found covers this.": when nothing is found, and where POII looked.
//
// POII writes these from its own counts, never from a model. What they hold is saved in the chat's text, a source that
// may be sent elsewhere (search in AI context, the connector, finding decisions, share links, offline copies), so they
// hold only POII's own words and the person's own search words: no title or text of what was found (the chat's API view
// names each item and opens it), and no count of never-send matches (search in AI context never gives one; the turn's
// view does). Default here, owner to confirm: ADR-0020 §4 also lists titles and the never-send count in POII's block;
// they can be written there once never-send reaches chats (§12 step 4) and keeps a chat's flag from what it holds.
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
