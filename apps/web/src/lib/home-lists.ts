// Home's two lists (ADR-0023 §4, §9 item 2): "Where you stopped", and the exports "Since your last visit" names.
// "Where you stopped" is the person's own, newest first, from:
// - what they opened last (`GET /v1/me/recent`): sources, records and chats, each leading back where they were;
// - their Ask POII chats, by when each was last used (`GET /v1/chats?mine=1&order=last_used`, `lastUsedAt`);
// - the records they worked on (`GET /v1/changes?mine=1`), each with where it is filed (`filedIn`);
// - the exports they are going through (`GET /v1/import-batches`), at the step where they stopped, dated by when an
//   item of each was last chosen (`lastDecidedAt`), or by when it was opened while none is.
// One item shows once, at its newest moment. What POII knows of an item from the other lists Home reads (where it is
// filed, how a source came in, a record's kind) is said with it.
// Pure helpers, unit-tested in test/home-lists.test.ts. Only types come from @poii/contracts; the page hands in what it read.
import type {
  BrowseResponse, ChangeView, ChatView, CurrentDecision, ImportBatchView, RecentItem, RecordPlace, RecordSummary, SourceFiling, SourceView,
} from '@poii/contracts';
import { readingPlace } from './files';
import { latestPerRecord, sourceOrigin } from './format';
import {
  changeKindTerms, codeTitle, importBatchStatusTerms, importDecisionTerms, importItemStatusTerms, labelOf, openedKindTerms, recordKindTerms,
  reviewStateTerms, sourceKindTerms,
} from './labels';
import { recentHref } from './recent';

type BrowseItem = BrowseResponse['items'][number];

/** How a row's tag is drawn: what it is, something that waits, under way, confirmed, or never sent to AI. */
export type StopTone = 'source' | 'waiting' | 'open' | 'confirmed' | 'never';
/** A kind or a state as a plain word, with its code in `data-code` and the tooltip. */
export type StopTag = { label: string; code: string; title: string | undefined; tone: StopTone };

/** One row of "Where you stopped": the words first, then where it is filed (or how far it has come) and when, then tags. */
export type StopRow = {
  kind: 'file' | 'record' | 'chat' | 'export';
  id: string;
  /** Where the person was: a source at its mark, passage or page; a record; a chat; an export at its step. */
  href: string;
  /** The source's title (without the app it came from), the record, the chat's first question, the export's files. */
  title: string;
  /**
   * "Project › Folder" where it is filed; null when it is filed nowhere; undefined when POII did not say (then nothing
   * is claimed). An export is never filed: its `progress` stands in its place.
   */
  place: string | null | undefined;
  /** An export only: how far it has come, in words ("12 of 40 still to choose"). */
  progress: string | null;
  /**
   * How far the person got, in a sentence (owner decision 24): "Page 3 of 12", "Message 40 of 212", "Passage 5 of 9",
   * "Question 4 in this chat"; "Opened at the start" for a source opened at its top; null when nothing can be said (a
   * record, an export, a position that no longer falls in the text).
   */
  reached: string | null;
  /** The moment the row is ordered by: when it was opened, a chat last used, a record or an export last worked on. */
  at: string;
  atWords: 'opened' | 'last used' | 'worked on';
  /** What it is, or what the person did last (a record's change, an export's step). */
  tag: StopTag;
  /** States said after it: awaiting review, archived, never sent to AI. */
  also: StopTag[];
  /** Records quoting it that wait for review (a source or a chat POII found in the files it read). */
  waiting: number;
};

/** How many rows "Where you stopped" shows, and at most how many of each kind, so one kind never crowds out the rest. */
export const STOP_ROWS = 6;
export const STOP_CAPS = { file: 3, record: 2, chat: 3, export: 2 } as const;

const ARCHIVED: StopTag = { label: 'Archived', code: 'archived', title: 'Archived: kept, and out of the lists in use', tone: 'waiting' };
const NEVER_SENT: StopTag = { label: 'Never sent to AI', code: 'never_send_to_ai', title: 'Never sent to any AI provider (aiAllowed: false)', tone: 'never' };

function tagOf(terms: Parameters<typeof labelOf>[0], code: string, tone: StopTone): StopTag {
  return { label: labelOf(terms, code), code, title: codeTitle(terms, code), tone };
}

const newestFirst = (a: { at: string }, b: { at: string }) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

/** "Project › Folder › Subfolder", the project alone, or null when filed nowhere. */
export function placeWords(filing: SourceFiling): string | null {
  const place = readingPlace(filing);
  if (!place) return null;
  return place.folder ? place.folder.path.filter(Boolean).join(' › ') || place.project.name : place.project.name;
}

/** Where a record is filed, in the same words (its first place: home projects first); undefined when POII did not say. */
export function recordPlaceWords(places: readonly RecordPlace[] | undefined): string | null | undefined {
  if (!places) return undefined;
  const [first] = places;
  if (!first) return null;
  return first.folderPath ? `${first.projectName} › ${first.folderPath}` : first.projectName;
}

/** What POII said about a source in a list Home read: its title without its app, how it came in, where it is filed, what waits. */
export type KnownSource = { title: string; origin: { label: string; code: SourceView['kind'] }; place: string | null; waiting: number };
export function knownFrom(items: readonly BrowseItem[]): Map<string, KnownSource> {
  return new Map(items.map(({ source, filing }) => {
    const origin = sourceOrigin(source, labelOf(sourceKindTerms, source.kind));
    return [source.id, { title: origin.title, origin: { label: origin.label, code: source.kind }, place: placeWords(filing), waiting: source.candidateCount }];
  }));
}

/** What POII said about a record in a list Home read: its kind, whether it waits for review, where it is filed. */
export type KnownRecord = { kind: RecordSummary['kind']; reviewState: RecordSummary['reviewState']; place: string | null | undefined };
export function knownRecords(lists: {
  work?: readonly ChangeView[]; decided?: readonly CurrentDecision[]; waiting?: readonly RecordSummary[];
}): Map<string, KnownRecord> {
  const known = new Map<string, KnownRecord>();
  const add = (r: RecordSummary, place: string | null | undefined) => {
    const had = known.get(r.id);
    known.set(r.id, { kind: r.kind, reviewState: r.reviewState, place: had?.place !== undefined ? had.place : place });
  };
  for (const c of lists.work ?? []) add(c.record, recordPlaceWords(c.filedIn));
  for (const d of lists.decided ?? []) add(d.record, recordPlaceWords(d.filedIn));
  for (const r of lists.waiting ?? []) add(r, undefined);
  return known;
}

/** Awaiting review, archived, never sent to AI: what is said after an item's kind. */
function statesOf(item: { reviewState?: RecordSummary['reviewState']; archivedAt?: string | null; aiAllowed?: boolean }): StopTag[] {
  return [
    ...(item.reviewState === 'candidate' ? [tagOf(reviewStateTerms, 'candidate', 'waiting')] : []),
    ...(item.archivedAt ? [ARCHIVED] : []),
    ...(item.aiAllowed === false ? [NEVER_SENT] : []),
  ];
}

/** "Question 4 in this chat": a chat is where its newest question is. */
const questionWords = (n: number) => `Question ${n} in this chat`;

/**
 * How far the person got in what they opened, in a sentence (owner decision 24), from what `GET /v1/me/recent?extent=true`
 * worked out: a page of the Reader (with how many when POII counted them), a passage or a message of the text, a
 * chat's newest question. A source opened at its top was "Opened at the start". Null when nothing can be said: a
 * record, a chat with no question, a position that no longer falls in the text, or an answer without an extent.
 */
export function reachedWords(item: Pick<RecentItem, 'kind' | 'position' | 'extent'>): string | null {
  const e = item.extent;
  if (e) {
    if (e.unit === 'turn') return questionWords(e.at);
    const unit = e.unit === 'page' ? 'Page' : e.unit === 'message' ? 'Message' : 'Passage';
    return e.of === null ? `${unit} ${e.at}` : `${unit} ${e.at} of ${e.of}`;
  }
  return item.kind === 'source' && item.position === null ? 'Opened at the start' : null;
}

/**
 * What the person opened last, newest first as `GET /v1/me/recent` lists it: a source in the Reader where they were,
 * a record, a chat. Its title as it is now, and what the other lists say of it: how a source came in (so an imported
 * title is said without its app in front) and where it is filed; a record's kind and where it is filed.
 */
export function openedStops(items: readonly RecentItem[], known: { sources: ReadonlyMap<string, KnownSource>; records: ReadonlyMap<string, KnownRecord> }): StopRow[] {
  return items.map((item): StopRow => {
    const at = { id: item.id, href: recentHref(item), progress: null, reached: reachedWords(item), at: item.openedAt, atWords: 'opened' as const };
    if (item.kind === 'record') {
      const record = known.records.get(item.id);
      return {
        ...at, kind: 'record', title: item.title, place: record?.place, waiting: 0,
        tag: record ? tagOf(recordKindTerms, record.kind, 'source') : tagOf(openedKindTerms, 'record', 'source'),
        also: statesOf({ reviewState: record?.reviewState, aiAllowed: item.aiAllowed }),
      };
    }
    const source = known.sources.get(item.id);
    const chat = item.kind === 'chat' || source?.origin.code === 'chat';
    const tag: StopTag = source
      ? { label: source.origin.label, code: source.origin.code, title: codeTitle(sourceKindTerms, source.origin.code), tone: 'source' }
      : chat ? tagOf(sourceKindTerms, 'chat', 'source') : tagOf(openedKindTerms, 'source', 'source');
    return {
      ...at, kind: chat ? 'chat' : 'file', title: source?.title ?? item.title, place: source?.place, waiting: source?.waiting ?? 0, tag,
      also: statesOf(item),
    };
  });
}

/**
 * The person's chats that hold a question, last used first as the API orders them (`order=last_used`): when one of
 * its questions was last asked or answered, not when it was renamed. A chat the API did not date that way is left out.
 */
export function chatStops(chats: readonly ChatView[], known: ReadonlyMap<string, KnownSource>): StopRow[] {
  return chats.flatMap((c): StopRow[] => (c.archivedAt || c.turnCount === 0 || !c.lastUsedAt ? [] : [{
    kind: 'chat',
    id: c.id,
    href: `/ask/${encodeURIComponent(c.id)}`,
    title: c.title,
    place: known.get(c.id)?.place,
    progress: null,
    reached: questionWords(c.turnCount),
    at: c.lastUsedAt,
    atWords: 'last used',
    tag: tagOf(sourceKindTerms, 'chat', 'source'),
    also: statesOf({ aiAllowed: c.aiAllowed }),
    waiting: known.get(c.id)?.waiting ?? 0,
  }]));
}

/**
 * The records the person worked on, newest first, once each at their latest change (`GET /v1/changes?mine=1` lists
 * newest first): what they did as the tag, where the record is filed (`filedIn`), and whether it still waits.
 */
export function recordStops(work: readonly ChangeView[]): StopRow[] {
  return latestPerRecord(work).map(c => ({
    kind: 'record',
    id: c.record.id,
    href: `/records/${encodeURIComponent(c.record.id)}`,
    title: c.record.title,
    place: recordPlaceWords(c.filedIn),
    progress: null,
    reached: null,
    at: c.changedAt,
    atWords: 'worked on',
    tag: tagOf(changeKindTerms, c.changeKind, c.changeKind === 'confirm' ? 'confirmed' : c.changeKind === 'supersede' ? 'open' : 'source'),
    also: statesOf({ reviewState: c.record.reviewState, aiAllowed: c.record.aiAllowed }),
    waiting: 0,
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

/**
 * The exports the person is going through, each at the step where they stopped, newest first: by when an item of it
 * was last chosen ("worked on", `lastDecidedAt`), or by when it was opened while nothing in it is chosen.
 */
export function exportStops(batches: readonly ImportBatchView[]): StopRow[] {
  return batches
    .flatMap((batch): StopRow[] => {
      const step = exportStep(batch);
      if (!step) return [];
      const worked = batch.lastDecidedAt ?? null;
      return [{
        kind: 'export', id: batch.id, title: exportTitle(batch), place: undefined, reached: null, at: worked ?? batch.createdAt,
        atWords: worked ? 'worked on' : 'opened', also: [], waiting: 0, ...step,
      }];
    })
    .sort(newestFirst);
}

/**
 * The rows of "Where you stopped". One item once, at its newest moment (on a tie, the first given: what was opened,
 * then a chat, a record, an export), with the place and how far the person got as another row knew them when the
 * newest did not say. Then at most
 * STOP_CAPS of each kind, and the newest STOP_ROWS of them all.
 */
export function whereYouStopped(
  parts: { opened: readonly StopRow[]; chats: readonly StopRow[]; records: readonly StopRow[]; exports: readonly StopRow[] },
  limit = STOP_ROWS,
): StopRow[] {
  const byId = new Map<string, StopRow>();
  for (const row of [...parts.opened, ...parts.chats, ...parts.records, ...parts.exports]) {
    const had = byId.get(row.id);
    if (!had) {
      byId.set(row.id, row);
      continue;
    }
    const [newer, older] = row.at > had.at ? [row, had] : [had, row];
    byId.set(row.id, {
      ...newer,
      place: newer.place === undefined ? older.place : newer.place,
      reached: newer.reached ?? older.reached,
    });
  }
  const shown = { file: 0, record: 0, chat: 0, export: 0 };
  return [...byId.values()].sort(newestFirst).filter(row => shown[row.kind]++ < STOP_CAPS[row.kind]).slice(0, limit);
}

/** One export "Since your last visit" names: read and ready to go through, or that could not be read. */
export type ExportNews = { id: string; href: string; title: string; words: string; at: string; atWords: 'read' | 'opened'; tag: StopTag };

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
    .sort(newestFirst);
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
