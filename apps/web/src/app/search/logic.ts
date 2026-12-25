// The search results page (ADR-0023 §5 and §6), worked out from what the API gives. Pure: no API calls, so it runs
// on the server and in unit tests alike. The page is the results of the menu's search field and of "Find only, no
// AI": one address, `/search?q=`, a plain GET form.
import type { BrowseResponse, EvidenceView, FolderView, Place, ProjectView, SearchPageSource, SearchResponse, SourceFiling } from '@poii/contracts';
import { placeWords } from '../../lib/file-parts';
import { filesHref, folderChoices, pathText, readingPlace } from '../../lib/files';
import { formatDay, type HeadlinePart } from '../../lib/format';
import { readerPassageHref } from '../../lib/offsets';
import { isChat, projectHref } from '../../lib/project-page';

export type Hit = SearchResponse['hits'][number];

/** The most results one search asks the API for, passages and records together. */
export const SEARCH_LIMIT = 50;
/** The longest query the API takes. */
export const QUERY_MAX = 500;

/**
 * A passage's snippet as a line of words. A conversation is kept as Markdown, each message as a quote, so a snippet holds
 * the quote marks of its lines ("> > When someone"). They are taken off the start of a line for display only: the text
 * itself and where the result opens (`span`) are untouched, and a ">" inside a line stays.
 */
export function withoutQuoteMarks(headline: string): string {
  return headline.replace(/(^|\n)[ \t]*(?:&gt;[ \t]?)+/g, '$1');
}

/** The words to search for, from `?q=`: trimmed and cut to what the API takes. Empty: nothing is searched. */
export function queryOf(value: string | undefined): string {
  return (value ?? '').trim().slice(0, QUERY_MAX);
}

/**
 * Where a result opens. A record: its page. A passage: the Reader at the first word found, else at the whole passage
 * (the match was another form of the word, so no word is found literally), else the source itself in the Reader (an
 * API older than passage search). The same address every "where it was said" link uses (`readerPassageHref`).
 */
export function hitHref(hit: Hit): string {
  if (hit.type === 'record') return `/records/${hit.id}`;
  if (hit.span) return readerPassageHref(hit.id, hit.span.revisionId, hit.span.startChar, hit.span.endChar);
  if (hit.passage && hit.passage.endChar > hit.passage.startChar) {
    return readerPassageHref(hit.id, hit.passage.revisionId, hit.passage.startChar, hit.passage.endChar);
  }
  return `/sources/${encodeURIComponent(hit.id)}/read`;
}

/** The line a passage result opens at, when the API says. */
export function hitLine(hit: Hit): number | null {
  return hit.span?.startLine ?? hit.passage?.startLine ?? null;
}

/**
 * Where a passage result opens, in the words that follow "opens". ADR-0025 §3: in a file that is not text, the place
 * of the word found (else of the whole passage), in the words the Reader, citations and packs use: "on page 4", "on
 * sheet Prices, C3", "on slide 7, notes", "on paragraph 12, under 'Pricing'". Never a line there: lines count in the
 * text POII read from the file, not in the file. A text source opens at its line, as before ("at line 3"). Null when
 * the API says neither.
 */
export function hitOpens(hit: Hit): string | null {
  const place = hit.span?.place ?? hit.passage?.place;
  if (place) return `on ${placeWords(place)}`;
  const line = hitLine(hit);
  return line ? `at line ${line}` : null;
}

/** The two groups of the page, each in the API's order (best match first). */
export function groupHits(hits: readonly Hit[]): { said: Hit[]; records: Hit[] } {
  return { said: hits.filter(h => h.type === 'source'), records: hits.filter(h => h.type === 'record') };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * One line saying how much was found. At the limit the API may hold more, and gives no total, so the line says "the
 * best" and never a count it does not know.
 */
export function summaryLine(q: string, said: number, records: number, limit = SEARCH_LIMIT): string {
  const total = said + records;
  // Only names were found ("Jump to"): say that nothing that was said and no record holds the words.
  if (!total) return `No passage or record holds “${q}”, but the names below do.`;
  const parts = [said ? plural(said, 'passage', 'passages') : '', records ? plural(records, 'record', 'records') : ''].filter(Boolean).join(' and ');
  if (total >= limit) return `The ${total} best results for “${q}”: ${parts}. There may be more; add a word to narrow the search.`;
  return `${plural(total, 'result', 'results')} for “${q}”: ${parts}.`;
}

const WORD_EDGE_BEFORE = '(?<![\\p{L}\\p{N}])';
const WORD_EDGE_AFTER = '(?![\\p{L}\\p{N}])';

/**
 * A record's title cut where the words the search marked occur in it, so they are shown marked in the sentence
 * itself. The API marks words in a snippet of title and text; the same words, as whole words in any case, are marked
 * here. Nothing is marked when none of them is in the title.
 */
export function titleParts(title: string, headline: readonly HeadlinePart[]): HeadlinePart[] {
  const words = [...new Set(headline.filter(p => p.hit).map(p => p.text.trim().toLowerCase()).filter(Boolean))];
  if (!words.length) return [{ text: title, hit: false }];
  const escaped = words.sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const found = new RegExp(`${WORD_EDGE_BEFORE}(?:${escaped.join('|')})${WORD_EDGE_AFTER}`, 'giu');
  const parts: HeadlinePart[] = [];
  let at = 0;
  for (const match of title.matchAll(found)) {
    if (match.index > at) parts.push({ text: title.slice(at, match.index), hit: false });
    parts.push({ text: match[0], hit: true });
    at = match.index + match[0].length;
  }
  if (at < title.length) parts.push({ text: title.slice(at), hit: false });
  return parts.length ? parts : [{ text: title, hit: false }];
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * What a record's snippet says beyond its title. The API takes the snippet from the title and the text together, so it
 * often opens with the title, and for a record found by its title alone it only repeats it. The title is already the
 * row's first line: it is taken off the front of the snippet, and nothing is left when the snippet holds nothing more.
 */
export function snippetBeyondTitle(title: string, headline: readonly HeadlinePart[]): HeadlinePart[] {
  const snippet = headline.map(p => p.text).join('');
  if (!flat(snippet) || flat(title).includes(flat(snippet))) return [];
  const lead = snippet.length - snippet.trimStart().length;
  if (!title || !snippet.startsWith(title, lead)) return [...headline];
  let skip = lead + title.length;
  const rest: HeadlinePart[] = [];
  for (const part of headline) {
    if (skip >= part.text.length) {
      skip -= part.text.length;
      continue;
    }
    rest.push({ text: part.text.slice(skip), hit: part.hit });
    skip = 0;
  }
  if (rest[0]) rest[0] = { text: rest[0].text.trimStart(), hit: rest[0].hit };
  return rest.filter(part => part.text !== '');
}

/** The one name of the link from a record to the place it was said, as on a record's page. */
export const READ_WHERE_SAID = 'Read it where it was said';

/** How much of a quote a row shows before it is cut. */
export const ROW_QUOTE_CHARS = 240;

/** A quote for a row: on one line, cut at a word near `max` characters; the ellipsis only when something was left out. */
export function shortQuote(text: string, max = ROW_QUOTE_CHARS): string {
  const line = flat(text);
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trim()}…`;
}

type QuotedEvidence = Pick<EvidenceView, 'id' | 'sourceId' | 'sourceTitle' | 'revisionId' | 'available' | 'role' | 'locator' | 'retold'>;

/** The quote under a record's sentence: the words, where they are from and the way back to them. */
export type RowQuote = {
  /** The passage as it was said, shortened for the row; null when its source was deleted, so it is not shown. */
  text: string | null;
  sourceTitle: string | null;
  /** The source it is in, while that still exists: where the record is filed follows from it. */
  sourceId: string | null;
  /** An assistant retold the chat it is from (ADR-0026): the row says so beside the source. */
  retold?: true;
  /** The exact place in the reading view; null when the source is no longer available. */
  href: string | null;
  /**
   * ADR-0025 §3: in a file that is not text, where the words are (page, sheet and cells, slide or its notes, paragraph
   * under its heading), as the evidence's locator names it. Absent for a text source, whose row reads as it always did.
   */
  place?: Place;
};

/**
 * The quote a row shows for a record: its main evidence (the first marked so, else the first it has). Null when the
 * record quotes nothing: the row then shows no quote, never an invented one.
 */
export function rowQuote(evidence: readonly QuotedEvidence[] | null | undefined): RowQuote | null {
  const e = evidence?.find(x => x.role === 'primary') ?? evidence?.[0];
  if (!e) return null;
  // A deleted source's evidence keeps its place, as on the record's page ("it was on page 4").
  const place = e.locator.place ? { place: e.locator.place } : {};
  if (!e.available || !e.sourceId) return { text: null, sourceTitle: e.sourceTitle, sourceId: null, href: null, ...place };
  const text = shortQuote(e.locator.excerpt);
  if (!text) return null;
  const revision = e.revisionId ?? e.locator.revisionId;
  return {
    text, sourceTitle: e.sourceTitle, sourceId: e.sourceId, href: `/sources/${e.sourceId}/read?revision=${revision}&mark=${e.id}#mark-${e.id}`,
    ...(e.retold ? { retold: true as const } : {}),
    ...place,
  };
}

/**
 * Where a row's quote is from, before the way back to it: "In “Kiln notes”"; in a file that is not text, also where in
 * it, in the words the Reader, a record's story and citations use: "In “Harbour report”, page 4". Empty when the
 * source's title is not known.
 */
export function quoteFrom(quote: Pick<RowQuote, 'sourceTitle' | 'place'>): string {
  if (!quote.sourceTitle) return '';
  return `In “${quote.sourceTitle}”${quote.place ? `, ${placeWords(quote.place)}` : ''}`;
}

/** Where a row says its result belongs: the project, and the folder in it when there is one. */
export type RowPlace = { name: string; href: string };

/** The place a row names for a source: its home project (else the first) and its folder there. Null: filed nowhere. */
export function rowPlace(filing: SourceFiling): RowPlace | null {
  const place = readingPlace(filing);
  if (!place) return null;
  return {
    name: place.folder ? pathText(place.folder.path) || place.project.name : place.project.name,
    href: filesHref({ project: place.project.id, folder: place.folder?.id }),
  };
}

/** Each value once, in the order first seen. */
export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

/** Where a passage row says its source is, and when its newest version came in, with whether it is never sent to AI. */
export type RowSource = { day: string; dayIso: string; aiAllowed: boolean };

/** What a passage row shows from its source: the day of the version searched (the newest) and whether it may go to AI. */
export function rowSource(source: Pick<SearchPageSource, 'aiAllowed' | 'createdAt' | 'revisionCreatedAt'>): RowSource {
  const dayIso = source.revisionCreatedAt ?? source.createdAt;
  return { day: formatDay(dayIso), dayIso, aiAllowed: source.aiAllowed };
}

// ----- "Jump to": projects, folders and files whose names hold the words ---------------------------------------

/** How many of each kind of name "Jump to" lists. */
export const JUMP_EACH = 4;
/** The longest text the browse API takes as a title filter (`GET /v1/browse?q=`). */
const BROWSE_Q_MAX = 200;

/**
 * The words a name must hold to be listed under "Jump to", read from the query as the search reads it: quotation
 * marks are dropped (a phrase's words are each looked for), a word after a minus sign is one a name must not hold,
 * and a single letter is too little to go on. Lower case; empty when there is nothing to look for.
 */
export function nameWords(q: string): { words: string[]; without: string[] } {
  const words: string[] = [];
  const without: string[] = [];
  for (const raw of q.toLowerCase().replace(/["“”„]/g, ' ').split(/\s+/)) {
    if (raw.startsWith('-')) {
      if (raw.length > 2) without.push(raw.slice(1));
    } else if (raw.length > 1) words.push(raw);
  }
  return { words: unique(words), without: unique(without) };
}

/** Whether a name holds every word, anywhere in it and in any case, and none of the words left out. */
export function nameHolds(name: string, { words, without }: { words: readonly string[]; without: readonly string[] }): boolean {
  const lower = name.toLowerCase();
  return words.length > 0 && words.every(w => lower.includes(w)) && !without.some(w => lower.includes(w));
}

/** A name cut where the words occur in it, so they are shown marked (bold and underlined, as in the other rows). */
export function nameParts(name: string, words: readonly string[]): HeadlinePart[] {
  if (!words.length) return [{ text: name, hit: false }];
  const escaped = [...words].sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const found = new RegExp(escaped.join('|'), 'giu');
  const parts: HeadlinePart[] = [];
  let at = 0;
  for (const match of name.matchAll(found)) {
    if (match.index > at) parts.push({ text: name.slice(at, match.index), hit: false });
    parts.push({ text: match[0], hit: true });
    at = match.index + match[0].length;
  }
  if (at < name.length) parts.push({ text: name.slice(at), hit: false });
  return parts.length ? parts : [{ text: name, hit: false }];
}

/** The title filter sent to the browse API: the longest word, cut to what it takes. The rest are checked here. */
export function browseWord(words: readonly string[]): string | null {
  const longest = [...words].sort((a, b) => b.length - a.length)[0];
  return longest ? longest.slice(0, BROWSE_Q_MAX) : null;
}

/** One name under "Jump to": what it is called, what and where it is, and where it leads. */
export type JumpRow = { kind: 'project' | 'folder' | 'file' | 'chat'; id: string; name: string; what: string; href: string };

/**
 * "Jump to" (the New look's search, choice 13): projects, then folders, then files and chats whose names hold the
 * words, the first JUMP_EACH of each in the order the API gave them (by name for projects and folders, newest first
 * for files). A project links to its page, a folder to its place in All files and folders, a file to its reading view
 * and an Ask POII chat to the chat.
 */
export function jumpRows(
  q: string,
  projects: readonly Pick<ProjectView, 'id' | 'name' | 'archivedAt'>[],
  foldersOf: ReadonlyMap<string, FolderView[]>,
  items: BrowseResponse['items'],
): JumpRow[] {
  const want = nameWords(q);
  if (!want.words.length) return [];
  const projectRows: JumpRow[] = projects
    .filter(p => nameHolds(p.name, want))
    .slice(0, JUMP_EACH)
    .map(p => ({ kind: 'project', id: p.id, name: p.name, what: p.archivedAt ? 'Project, archived' : 'Project', href: projectHref(p.id) }));
  const folderRows: JumpRow[] = projects
    .flatMap(p =>
      folderChoices(foldersOf.get(p.id) ?? []).map(({ folder, path }) => ({
        kind: 'folder' as const,
        id: folder.id,
        name: folder.name,
        what: `Folder in ${pathText([p.name, ...path.slice(0, -1)])}`,
        href: filesHref({ project: p.id, folder: folder.id }),
      })),
    )
    .filter(row => nameHolds(row.name, want))
    .slice(0, JUMP_EACH);
  const fileRows: JumpRow[] = items
    .filter(({ source }) => nameHolds(source.title, want))
    .slice(0, JUMP_EACH)
    .map(({ source, filing }) => {
      const place = readingPlace(filing);
      const where = place ? pathText(place.folder ? place.folder.path : [place.project.name]) || place.project.name : 'Not filed in a project';
      const askChat = source.kind === 'chat';
      return {
        kind: isChat(source) ? 'chat' : 'file',
        id: source.id,
        name: source.title,
        what: [isChat(source) ? 'Chat' : 'File', where, formatDay(source.createdAt)].join(' · '),
        href: askChat ? `/ask/${encodeURIComponent(source.id)}` : `/sources/${encodeURIComponent(source.id)}/read`,
      };
    });
  return [...projectRows, ...folderRows, ...fileRows];
}
