// Home's two lists (ADR-0023 §4, §9 item 2): "Where you stopped", and the exports "Since your last visit" names. Built
// only from what POII already keeps, per person where POII keeps it per person:
// - the person's own Ask POII chats (`GET /v1/chats?mine=1`, table `chat`), by when each was last used;
// - the exports the person is going through (`GET /v1/import-batches`, tables `import_batch` and `import_item`: the
//   person's own, or every one for someone who oversees the work), with how far each has come;
// - what the person brought in (`GET /v1/browse`, table `source`, `created_by_actor_id`), with what waits in it.
// POII keeps no note of what a person opened or read, or how far: what they only read cannot be listed (see the PR).
// Pure helpers, unit-tested in test/home-lists.test.ts. Only types come from @poii/contracts; the page hands in what it read.
import type { BrowseResponse, ChatView, ImportBatchView, SourceFiling } from '@poii/contracts';
import { readingPlace } from './files';
import { stoppedRows } from './home';
import { codeTitle, importBatchStatusTerms, importDecisionTerms, importItemStatusTerms, labelOf, sourceKindTerms } from './labels';

type BrowseItem = BrowseResponse['items'][number];

/** How a row's tag is drawn: where it came from, something that waits, or something under way. */
export type StopTone = 'source' | 'waiting' | 'open';

/** One row of "Where you stopped": the words first, then where it is filed (or how far it has come) and when, then tags. */
export type StopRow = {
  kind: 'chat' | 'export' | 'file';
  id: string;
  href: string;
  /** The chat's title (its first question), the export's file names, or the file's title. */
  title: string;
  /**
   * "Project › Folder" where it is filed; null when it is filed nowhere; undefined when POII did not say (then nothing
   * is claimed). An export is never filed: its `progress` stands in its place.
   */
  place: string | null | undefined;
  /** An export only: how far it has come, in words ("12 of 40 still to choose"). */
  progress: string | null;
  /** The moment the row is ordered by: when a chat was last used, an export opened, a file brought in. */
  at: string;
  atWords: 'last used' | 'opened' | 'brought in';
  /** What it is or where it stands, as a plain word, with the code in `data-code` and the tooltip. */
  tag: { label: string; code: string; title: string | undefined; tone: StopTone };
  /** Records quoting it that wait for review (a file, or a chat POII found in the same list). */
  waiting: number;
};

/** How many rows "Where you stopped" shows, and at most how many of each kind, so one kind never crowds out the rest. */
export const STOP_ROWS = 6;
export const STOP_CAPS = { chat: 3, export: 2, file: 3 } as const;

/** "Project › Folder › Subfolder", the project alone, or null when filed nowhere. */
export function placeWords(filing: SourceFiling): string | null {
  const place = readingPlace(filing);
  if (!place) return null;
  return place.folder ? place.folder.path.filter(Boolean).join(' › ') || place.project.name : place.project.name;
}

/** What POII said about a source in the list it read: where it is filed, and how many wait in it. */
export type Known = { place: string | null; waiting: number };
export function knownFrom(items: readonly BrowseItem[]): Map<string, Known> {
  return new Map(items.map(({ source, filing }) => [source.id, { place: placeWords(filing), waiting: source.candidateCount }]));
}

/** The person's chats that hold a question, last used first; archived ones are left out. */
export function chatStops(chats: readonly ChatView[], known: ReadonlyMap<string, Known>): StopRow[] {
  return chats
    .filter(c => !c.archivedAt && c.turnCount > 0)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .map(c => ({
      kind: 'chat',
      id: c.id,
      href: `/ask/${encodeURIComponent(c.id)}`,
      title: c.title,
      place: known.get(c.id)?.place,
      progress: null,
      at: c.updatedAt,
      atWords: 'last used',
      tag: { label: labelOf(sourceKindTerms, 'chat'), code: 'chat', title: codeTitle(sourceKindTerms, 'chat'), tone: 'source' },
      waiting: known.get(c.id)?.waiting ?? 0,
    }));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** An export's name: the files it was read from, as the import library names it. */
export function exportTitle(batch: Pick<ImportBatchView, 'uploads'>): string {
  return batch.uploads.map(u => u.fileName).filter(Boolean).join(', ') || 'An export';
}

/**
 * Where an export stands for the person going through it, or null when nothing is left to do in it: being read; items
 * still to choose; items chosen to bring in and not brought in yet; items set aside for later; brought in and not
 * reviewed yet. Each leads to that part of the import library. One that could not be read is not work to carry on:
 * "Since your last visit" names it.
 */
export function exportStep(batch: ImportBatchView): Pick<StopRow, 'href' | 'progress' | 'tag'> | null {
  const base = `/imports/library/${encodeURIComponent(batch.id)}`;
  const p = batch.progress;
  if (batch.status === 'reading') {
    return { href: base, progress: 'being read now', tag: tagOf(importBatchStatusTerms, 'reading', 'open') };
  }
  if (batch.status !== 'ready') return null;
  if (p.undecided > 0) {
    return { href: `${base}?decision=undecided`, progress: `${p.undecided} of ${p.total} still to choose`, tag: tagOf(importDecisionTerms, 'undecided', 'waiting') };
  }
  const chosen = p.bringIn - p.imported - p.failed;
  if (chosen > 0) {
    return { href: `${base}?decision=bring_in&importStatus=not_imported`, progress: `${plural(chosen, 'item', 'items')} chosen, not brought in yet`, tag: tagOf(importItemStatusTerms, 'not_imported', 'waiting') };
  }
  if (p.later > 0) {
    return { href: `${base}?decision=later`, progress: `${plural(p.later, 'item', 'items')} set aside for later`, tag: tagOf(importDecisionTerms, 'later', 'waiting') };
  }
  const unreviewed = p.imported - p.reviewed;
  if (unreviewed > 0) {
    return { href: `${base}/review`, progress: `${plural(unreviewed, 'item', 'items')} brought in, not reviewed yet`, tag: tagOf(importItemStatusTerms, 'imported', 'waiting') };
  }
  return null;
}

function tagOf(terms: Parameters<typeof labelOf>[0], code: string, tone: StopTone): StopRow['tag'] {
  return { label: labelOf(terms, code), code, title: codeTitle(terms, code), tone };
}

/** The exports the person is going through, newest first, each at the step where they stopped. */
export function exportStops(batches: readonly ImportBatchView[]): StopRow[] {
  return [...batches]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .flatMap(batch => {
      const step = exportStep(batch);
      return step
        ? [{ kind: 'export' as const, id: batch.id, title: exportTitle(batch), place: undefined, at: batch.createdAt, atWords: 'opened' as const, waiting: 0, ...step }]
        : [];
    });
}

/**
 * What the person brought in themselves (not a chat, not archived), newest first as the API lists them: Home's own
 * rows for a file (`stoppedRows`), kept to the person.
 */
export function fileStops(items: readonly BrowseItem[], actorId: string): StopRow[] {
  const mine = items.filter(({ source }) => source.kind !== 'chat' && source.createdByActorId === actorId);
  return stoppedRows(mine, mine.length).map(row => ({
    kind: 'file',
    id: row.id,
    href: row.href,
    title: row.title,
    place: row.place,
    progress: null,
    at: row.at,
    atWords: 'brought in',
    tag: { label: row.origin.label, code: row.origin.code, title: codeTitle(sourceKindTerms, row.origin.code), tone: 'source' },
    waiting: row.waiting,
  }));
}

/** The rows of "Where you stopped": at most STOP_CAPS of each kind, then the newest STOP_ROWS of them all. */
export function whereYouStopped(parts: { chats: readonly StopRow[]; exports: readonly StopRow[]; files: readonly StopRow[] }, limit = STOP_ROWS): StopRow[] {
  return [...parts.chats.slice(0, STOP_CAPS.chat), ...parts.exports.slice(0, STOP_CAPS.export), ...parts.files.slice(0, STOP_CAPS.file)]
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, limit);
}

/** One export "Since your last visit" names: read and ready to go through, or that could not be read. */
export type ExportNews = { id: string; href: string; title: string; words: string; at: string; atWords: 'read' | 'opened'; tag: StopRow['tag'] };

/**
 * Exports read since a moment (ready to go through), and those started since then that could not be read; newest
 * first. One still being read is not news yet: "Where you stopped" shows it.
 */
export function exportsSince(batches: readonly ImportBatchView[], since: string): ExportNews[] {
  return batches
    .flatMap((batch): ExportNews[] => {
      const href = `/imports/library/${encodeURIComponent(batch.id)}`;
      if (batch.status === 'ready' && batch.readAt && batch.readAt >= since) {
        const found = [
          batch.counts.conversations ? plural(batch.counts.conversations, 'conversation', 'conversations') : '',
          batch.counts.documents ? plural(batch.counts.documents, 'document', 'documents') : '',
        ].filter(Boolean).join(' and ');
        return [{
          id: batch.id, href, title: exportTitle(batch), words: found ? `${found} to go through` : 'nothing in it to bring in',
          at: batch.readAt, atWords: 'read', tag: tagOf(importBatchStatusTerms, 'ready', 'source'),
        }];
      }
      if (batch.status === 'failed' && batch.createdAt >= since) {
        return [{
          id: batch.id, href, title: exportTitle(batch), words: 'the import library says why',
          at: batch.createdAt, atWords: 'opened', tag: tagOf(importBatchStatusTerms, 'failed', 'waiting'),
        }];
      }
      return [];
    })
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/**
 * The project everything brought in since the last visit is filed in, when it is one project (in one folder of it or
 * several), so "Since your last visit" can open it; null when any of it is filed nowhere or elsewhere.
 */
export function filedInProject(items: readonly BrowseItem[]): { id: string; name: string } | null {
  const places = items.map(({ filing }) => readingPlace(filing));
  if (!places.length || places.some(place => !place)) return null;
  const projects = new Set(places.map(place => place!.project.id));
  return projects.size === 1 ? places[0]!.project : null;
}

/** "filed in Garden" when everything brought in since the last visit is filed in one place; empty otherwise. */
export function filedInWords(items: readonly BrowseItem[]): string {
  const places = new Set(items.map(({ filing }) => placeWords(filing)));
  const [only] = places.size === 1 ? [...places] : [null];
  return only ? `, filed in ${only}` : '';
}
