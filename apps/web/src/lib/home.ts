// Home (ADR-0023 §4): pure helpers for the page that replaces Start, unit-tested in test/home.test.ts. Only types come
// from @poii/contracts. Nothing here asks the API: the page hands in what it read.
import type { BrowseResponse, SourceView } from '@poii/contracts';
import { readingPlace } from './files';
import { countLabel, sourceOrigin } from './format';
import { browseViewTerms, labelOf, sourceKindTerms } from './labels';

/** ADR-0023 §9: how POII describes itself. Home's purpose line says exactly this. */
export const HOME_DESCRIPTION =
  'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.';

/** Where Home lives. `/start` leads here (a temporary redirect), and "/" shows it for whoever opens POII on Home. */
export const HOME_PATH = '/home';

/**
 * An old address folded into a new one (ADR-0023 §5): the new path with the old address's query, every value of
 * every name in the order it came. The part after `#` never reaches a server; the browser carries it over itself.
 */
export function foldedHref(path: string, query: Record<string, string | string[] | undefined>): string {
  const kept = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const one of Array.isArray(value) ? value : [value]) if (typeof one === 'string') kept.append(name, one);
  }
  const text = kept.toString();
  return text ? `${path}?${text}` : path;
}

type BrowseItem = BrowseResponse['items'][number];

/** One row of "Where you stopped": the title first, then where it is filed and when it came in, then tags (ADR-0023 §6). */
export type StoppedRow = {
  id: string;
  /** A file opens in the reading view; an Ask POII chat opens as the chat, where the next question is asked. */
  href: string;
  title: string;
  /** The project it is filed in ("Project › Folder" when it is in a folder), or null: filed nowhere yet. */
  place: string | null;
  /** When it was brought in, or when the chat was started: the only time POII holds for it. */
  at: string;
  atWords: 'brought in' | 'started';
  /** Where it came from, in a word or two ("ChatGPT", "Slack", "Pasted"), with the code of how it came in. */
  origin: { label: string; code: SourceView['kind'] };
  /** Records quoting it that wait for review. */
  waiting: number;
};

/**
 * The rows of "Where you stopped", newest first as the API lists them, without archived items. Built only from what
 * `/v1/browse` returns: POII keeps no record of what a person last opened or how far they read (see the PR text).
 */
export function stoppedRows(items: readonly BrowseItem[], limit: number): StoppedRow[] {
  return items
    .filter(({ source }) => !source.archivedAt)
    .slice(0, limit)
    .map(({ source, filing }) => {
      const origin = sourceOrigin(source, labelOf(sourceKindTerms, source.kind));
      const place = readingPlace(filing);
      const chat = source.kind === 'chat';
      return {
        id: source.id,
        href: chat ? `/ask/${encodeURIComponent(source.id)}` : `/sources/${encodeURIComponent(source.id)}/read`,
        title: origin.title,
        place: place ? (place.folder ? place.folder.path.filter(Boolean).join(' › ') || place.project.name : place.project.name) : null,
        at: source.createdAt,
        atWords: chat ? 'started' : 'brought in',
        origin: { label: origin.label, code: source.kind },
        waiting: source.candidateCount,
      };
    });
}

/** The words for an item filed nowhere: the saved view's own label ("Not in a folder yet"), one label per code. */
export const UNFILED_WORDS = browseViewTerms.unfiled.label;

/** "1 awaiting review", "3 awaiting review": how many wait in an item, in the glossary's words for a candidate. */
export const waitingTag = (count: number): string => `${count} awaiting review`;

/** One choice of "Look in": the whole workspace (an empty value), or one file by its id. */
export type LookInChoice = { value: string; label: string };
export const LOOK_IN_ALL = 'All of my workspace';

/**
 * What "Look in" offers, as far as an Ask POII chat can be scoped today (the contract's `ChatScopeKind`: the whole
 * workspace, or one source): the files just listed that Ask POII may draw on. Not a chat (a chat cannot be asked about)
 * and not marked never send to AI (the API refuses both). A project or a folder cannot be a scope yet.
 */
export function lookInFiles(items: readonly BrowseItem[], limit: number): LookInChoice[] {
  return items
    .filter(({ source }) => !source.archivedAt && source.kind !== 'chat' && source.aiAllowed)
    .slice(0, limit)
    .map(({ source }) => ({ value: source.id, label: sourceOrigin(source, '').title }));
}

/** What a kind of source is called where Home says what was brought in: pasted and imported chats are conversations. */
const BROUGHT_IN_AS: Record<SourceView['kind'], 'conversation' | 'file'> = { paste: 'conversation', import: 'conversation', chat: 'conversation', upload: 'file' };

/**
 * What was brought in, by kind, as "Since your last visit" says it (the New look's "3 conversations brought in"):
 * "3 conversations", "1 file", "2 conversations and 1 file". When the count reached the most the page reads, the
 * split is not known: "50+ conversations and files".
 */
export function broughtInWords(kinds: readonly SourceView['kind'][], limit: number): string {
  if (kinds.length >= limit) return `${countLabel(kinds.length, limit)} conversations and files`;
  const conversations = kinds.filter(k => BROUGHT_IN_AS[k] === 'conversation').length;
  const files = kinds.length - conversations;
  return [
    conversations ? `${conversations} ${conversations === 1 ? 'conversation' : 'conversations'}` : '',
    files ? `${files} ${files === 1 ? 'file' : 'files'}` : '',
  ].filter(Boolean).join(' and ');
}

/**
 * The count line of "Since your last visit", from what was counted: records that changed, sources brought in, exports
 * read (or that could not be read), and decisions to check. "100+" when a count reached the most the page reads, never
 * a figure it cannot know. Null when nothing changed.
 */
export function sinceCountWords(c: {
  changed: number; changedLimit: number; broughtIn: number; broughtInLimit: number; checks: number; exportsRead?: number; exportsFailed?: number;
}): string | null {
  const read = c.exportsRead ?? 0;
  const failed = c.exportsFailed ?? 0;
  const parts = [
    c.changed ? `${countLabel(c.changed, c.changedLimit)} ${c.changed === 1 ? 'record changed' : 'records changed'}` : '',
    c.broughtIn ? `${countLabel(c.broughtIn, c.broughtInLimit)} ${c.broughtIn === 1 ? 'source was brought in' : 'sources were brought in'}` : '',
    read ? `${read} ${read === 1 ? 'export was read' : 'exports were read'}` : '',
    failed ? `${failed} ${failed === 1 ? 'export could not be read' : 'exports could not be read'}` : '',
    c.checks ? `${c.checks} ${c.checks === 1 ? 'decision is worth a check' : 'decisions are worth a check'}` : '',
  ].filter(Boolean);
  if (!parts.length) return null;
  const line = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${line}.`;
}
