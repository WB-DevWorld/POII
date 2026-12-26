// Offline reading (ADR-0015 §10): what a device may keep of the items a person reads, and how a kept copy is
// described and checked again. Pure functions and constants, shared by the server pages that make the copies
// (app/offline/source|record/[id]), the check that runs whenever POII loads (app/offline/check), the pages that list
// and mark what is kept (app/offline/*.tsx) and the tests. The service worker (public/sw.js) is hand-written and
// repeats the constants it needs; test/service-worker.test.ts checks that both say the same.
//
// The rules:
// - Only a source (its reading view) and a record (its story) are kept, as copies the server makes for this purpose.
//   A copy shows the item alone: no menu, no side panes, no forms, and nothing about any other item but the records
//   marked in a source (title, kind, state, who said it, the passage).
// - Never-send is never kept (ADR-0007, ADR-0015 §14): a source with aiAllowed false, a record that is derived (its
//   stored aiAllowed is false, or live evidence cites a never-send source), and in a source's copy the marks of
//   derived records. The same rule as the API's AI context (docs/api.md), applied before anything reaches a device.
// - A copy belongs to one person (`person`, a key made from the workspace and the actor). The worker keeps one
//   person's copies at a time and drops them when someone else, or nobody, is signed in.
// - Each copy says what it was made from (`digest`), so the check can tell whether it was deleted (`gone`), may no
//   longer be on a device (`withheld`), changed (`changed`) or not (`same`).
import type { RecordDetail, RecordSummary, ReadingView, SourceView } from '@poii/contracts';

/** Raise when copies are stored differently: the worker then drops the older store and the list says so. */
export const READING_STORE_VERSION = 1;
/** The Cache Storage name of the reading store; public/sw.js names the same. */
export const READING_CACHE = `poii-reading-v${READING_STORE_VERSION}`;
/** The name of the `<meta>` a copy carries, and the header a kept copy carries, both holding encoded metadata. */
export const OFFLINE_META_NAME = 'poii-offline';
export const OFFLINE_HEADER = 'x-poii-offline';
/** The key, in the reading store, of its small state entry (whose store it is, when it was last checked, notes). */
export const STATE_KEY = '/offline/state.json';
/** Default, owner to confirm: at most this many items, newest first. */
export const MAX_ITEMS = 20;
/** Default, owner to confirm: a copy larger than this is not kept. */
export const MAX_ITEM_BYTES = 2_000_000;
/** Default, owner to confirm: the copies together stay under this; the oldest go first. */
export const MAX_STORE_BYTES = 10_000_000;
/** Default, owner to confirm: a copy older than this is dropped, even if nothing else pushed it out. */
export const MAX_AGE_DAYS = 30;
/** A source whose text is longer than this is not kept: its copy would pass MAX_ITEM_BYTES. */
export const MAX_TEXT_CHARS = 1_000_000;
/** The metadata's own version: a kept copy with another one is dropped by the worker and the list says so. */
export const META_VERSION = 1;

export type OfflineKind = 'source' | 'record';
export type OfflineItem = { kind: OfflineKind; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** "source:<id>" or "record:<id>". */
export const itemKey = (item: OfflineItem): string => `${item.kind}:${item.id}`;

export function itemFromKey(key: string): OfflineItem | null {
  const [kind, id, ...rest] = key.split(':');
  if (rest.length || (kind !== 'source' && kind !== 'record') || !id || !UUID.test(id)) return null;
  return { kind, id };
}

/** The item a page shows: /sources/<id> and /sources/<id>/read are the source, /records/<id> the record. */
export function itemOfPath(pathname: string): OfflineItem | null {
  const m = /^\/(sources|records)\/([^/]+)(\/read)?$/.exec(pathname);
  if (!m || !UUID.test(m[2]!) || (m[1] === 'records' && m[3])) return null;
  return { kind: m[1] === 'sources' ? 'source' : 'record', id: m[2]! };
}

/** Where the server makes an item's copy; the worker keeps it under this address too. */
export const copyPath = (item: OfflineItem): string => `/offline/${item.kind}/${item.id}`;

/** Where a person opens the item: the reading view of a source, the story of a record. */
export const itemHref = (item: OfflineItem): string => (item.kind === 'source' ? `/sources/${item.id}/read` : `/records/${item.id}`);

/** Why an item is not kept. `unavailable`: the page could not say (the API failed), so nothing changes. */
export type NotKept = 'never_send' | 'too_long' | 'unavailable';

/** What the server says about a copy, in its `<meta name="poii-offline">`. */
export type CopyMeta =
  | {
      v: typeof META_VERSION;
      keep: true;
      item: string;
      person: string;
      title: string;
      /** For the list: "conversation" or "document" for a source, the record's kind for a record. */
      what: string;
      savedAt: string;
      digest: string;
      /** A source: the records marked in its copy. */
      records: string[];
      /** A record: the sources its copy quotes. */
      sources: string[];
    }
  | { v: typeof META_VERSION; keep: false; item: string; reason: NotKept };

/** What the worker adds when it keeps a copy (the header OFFLINE_HEADER holds both). */
export type KeptMeta = Extract<CopyMeta, { keep: true }> & { storedAt: number; bytes: number; sheets: string[] };

// ----- never-send -------------------------------------------------------------------------------------------------

/** A record that may not leave the server for a device: the same "derived" as the API's AI context. */
export function recordDerived(record: Pick<RecordDetail, 'aiAllowed' | 'evidence'>): boolean {
  return !record.aiAllowed || record.evidence.some(e => e.sourceAiAllowed === false);
}

/** The marks a source's copy shows: allowed records, rejected ones left out. */
export function keptMarks(view: Pick<ReadingView, 'marks'>): ReadingView['marks'] {
  return view.marks.filter(m => m.record.aiAllowed && m.record.reviewState !== 'rejected');
}

/** Records citing a source that its copy may show (the check's view of the same thing). */
const shownRecords = (records: readonly RecordSummary[]) => records.filter(r => r.aiAllowed && r.reviewState !== 'rejected');

/** The records a source's copy shows, once each: those of its kept marks. */
export const shownInCopy = (view: Pick<ReadingView, 'marks'>): string[] => [...new Set(keptMarks(view).map(m => m.recordId))].sort();

/**
 * Why a source is not kept on a device, or null. Never-send; or too long: its text over MAX_TEXT_CHARS, or more
 * records shown in its copy than one check takes (MAX_CHECK_IDS: a copy the check cannot look into would be withheld
 * at every check and made again each time). The Reader's offline mark and the copy (`sourceMeta`) both ask this, so
 * the mark says "too long" whenever the copy is not kept for being too long.
 */
export function sourceNotKept({ aiAllowed, chars, records }: { aiAllowed: boolean; chars: number; records: number }): NotKept | null {
  if (!aiAllowed) return 'never_send';
  if (chars > MAX_TEXT_CHARS || records > MAX_CHECK_IDS) return 'too_long';
  return null;
}

/**
 * Why a record is not kept on a device, or null. Never-send (derived); or too long: more sources quoted in its copy
 * than one check takes (MAX_CHECK_IDS). The record page's offline mark and the copy (`recordMeta`) both ask this.
 */
export function recordNotKept(record: Pick<RecordDetail, 'aiAllowed' | 'evidence'>): NotKept | null {
  if (recordDerived(record)) return 'never_send';
  return quotedSources(record).length > MAX_CHECK_IDS ? 'too_long' : null;
}

// ----- digests ----------------------------------------------------------------------------------------------------

/**
 * What a source's copy was made from, as one print (`print64`) of the same length however many records cite it: its
 * title and revision, how many records cite it, and those it may show (each one's version, review state and what
 * replaced it). A copy is made again when any of these changes; and one source cited by thousands of records never
 * makes a check request too long for the other copies to be checked (`parseCheckRequest`).
 */
export function sourceDigest(source: Pick<SourceView, 'title' | 'currentRevision' | 'recordCount'>, records: readonly RecordSummary[]): string {
  const shown = shownRecords(records)
    .map(r => `${r.id}.${r.versionNo}.${r.reviewState}.${r.supersededByReviewState ?? '-'}`)
    .sort();
  return print64(JSON.stringify([source.title, source.currentRevision.id, source.recordCount, shown]));
}

/**
 * A print of a text in a fixed 16 hex characters (64 bits): two 32-bit multiply-xor hashes (FNV-1a's, and one with
 * MurmurHash's multiplier) run side by side and mixed at the end. It only has to tell that what a copy shows changed;
 * it is no secret and no signature. Plain arithmetic, synchronous, the same in Node and in a browser.
 */
export function print64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x2545f491;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  a = Math.imul(a ^ (a >>> 16), 0x85ebca6b);
  a ^= Math.imul(b ^ (b >>> 13), 0xc2b2ae35);
  b = Math.imul(b ^ (b >>> 16), 0x85ebca6b);
  b ^= Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** A quoted passage as a record's copy shows and links it; a place's fields sorted, so the same place reads the same. */
function passageOf({ id, available, locator: l }: RecordDetail['evidence'][number]): string {
  const place = l.place ? Object.entries(l.place).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : null;
  return JSON.stringify([id, available ? 1 : 0, l.revisionId, l.startChar, l.endChar, l.startLine, l.endLine, l.excerptSha256, place]);
}

/**
 * What a record's copy was made from, as one print (`print64`) of the same length however many passages it quotes:
 * its title and version, what it replaced and what replaced it, how many approvals, and each quoted passage (whether
 * its source is still there, and where it is: revision, characters, lines, words by their hash and, for a file, its
 * place, ADR-0025 §3). A copy is made again when any of these changes; and one record quoting thousands of passages
 * never makes a check request too long for the other copies to be checked (`parseCheckRequest`). The server makes it
 * twice, for the copy (app/offline/record) and for the check (app/offline/check), from the same record; the worker
 * only keeps it and sends it back.
 */
export function recordDigest(record: Pick<RecordDetail, 'versionNo' | 'title' | 'supersededBy' | 'supersedes' | 'evidence' | 'approvals'>): string {
  return print64(
    JSON.stringify([
      record.title,
      record.versionNo,
      record.supersedes?.id ?? null,
      record.approvals.length,
      record.supersededBy.map(r => `${r.id}.${r.reviewState}`),
      record.evidence.map(passageOf).sort(),
    ]),
  );
}

/** The sources a record's copy quotes: available evidence only (a deleted source's passage is not shown). */
export const quotedSources = (record: Pick<RecordDetail, 'evidence'>): string[] =>
  [...new Set(record.evidence.filter(e => e.available && e.sourceId).map(e => e.sourceId!))].sort();

/** A source's or a record's copy as the server makes it; not kept for the reasons `sourceNotKept` and `recordNotKept` give. */
export function sourceMeta(view: ReadingView, records: readonly RecordSummary[], person: string, now: Date): CopyMeta {
  const item = itemKey({ kind: 'source', id: view.source.id });
  const reason = sourceNotKept({ aiAllowed: view.source.aiAllowed, chars: view.revision.contentText.length, records: shownInCopy(view).length });
  if (reason) return { v: META_VERSION, keep: false, item, reason };
  return {
    v: META_VERSION,
    keep: true,
    item,
    person,
    title: view.source.title,
    what: view.layout.kind,
    savedAt: now.toISOString(),
    digest: sourceDigest(view.source, records),
    records: shownInCopy(view),
    sources: [],
  };
}

export function recordMeta(record: RecordDetail, person: string, now: Date): CopyMeta {
  const item = itemKey({ kind: 'record', id: record.id });
  const reason = recordNotKept(record);
  if (reason) return { v: META_VERSION, keep: false, item, reason };
  return {
    v: META_VERSION,
    keep: true,
    item,
    person,
    title: record.title,
    what: record.kind,
    savedAt: now.toISOString(),
    digest: recordDigest(record),
    records: [],
    sources: quotedSources(record),
  };
}

// ----- the check --------------------------------------------------------------------------------------------------

export type CheckStatus = 'same' | 'changed' | 'withheld' | 'gone' | 'unknown';
/**
 * What the worker sends for each kept copy. `tooMany`: set by `parseCheckRequest`, never sent; the copy's records or
 * sources were more than the check takes (`MAX_CHECK_IDS`), so they were left out and cannot be checked.
 */
export type CheckItem = { item: string; digest: string; records: string[]; sources: string[]; tooMany?: true };

/**
 * At most this many records (a source's copy) or sources (a record's copy) are checked for one copy. A copy with more
 * is answered `withheld` (`checkSource`, `checkRecord`) and never stops the other copies being checked.
 */
export const MAX_CHECK_IDS = 2000;

/**
 * A kept source against what the API says now. `source` null: deleted. Withheld when the source is never-send now, or
 * a record its copy shows was deleted or may no longer leave the server, or its records were too many to check
 * (`tooMany`); changed when anything else differs.
 *
 * Too many to check is withheld, not changed: on `withheld` the worker removes the copy first, then asks for a new
 * one, which the server makes under the rules of now (public/sw.js `reconcile`). On `changed` it keeps the copy it
 * has until a new one arrives, so a copy showing something withheld since would stay if that request failed.
 */
export function checkSource(kept: CheckItem, source: SourceView | null, records: readonly RecordSummary[]): CheckStatus {
  if (!source) return 'gone';
  if (kept.tooMany || !source.aiAllowed) return 'withheld';
  const now = new Map(records.map(r => [r.id, r]));
  if (kept.records.some(id => !now.get(id)?.aiAllowed)) return 'withheld';
  return sourceDigest(source, records) === kept.digest ? 'same' : 'changed';
}

/**
 * A kept record against what the API says now. Withheld when it is derived now, or a source its copy quotes was
 * deleted, or its sources were too many to check (`tooMany`, withheld for the reason `checkSource` gives).
 */
export function checkRecord(kept: CheckItem, record: RecordDetail | null): CheckStatus {
  if (!record) return 'gone';
  if (kept.tooMany || recordDerived(record)) return 'withheld';
  const quoted = new Set(quotedSources(record));
  if (kept.sources.some(id => !quoted.has(id))) return 'withheld';
  return recordDigest(record) === kept.digest ? 'same' : 'changed';
}

/**
 * A kept digest longer than this is not compared. A copy kept before digests had a fixed length could have one (a
 * record quoting thousands of passages, a source cited by thousands of records); it is checked as changed, so it goes
 * if deleted or withheld and is made again otherwise, with a digest of today's length. It never stops the other copies
 * being checked.
 */
const MAX_DIGEST_CHARS = 200_000;

/**
 * A check request as the worker sends it: at most twice MAX_ITEMS items, each well formed; null otherwise. An item
 * whose records or sources are more than MAX_CHECK_IDS is kept, with none of them and `tooMany` set: that one copy is
 * answered withheld, and the others are checked as ever.
 */
export function parseCheckRequest(body: unknown): { person: string; items: CheckItem[] } | null {
  if (!body || typeof body !== 'object') return null;
  const { person, items } = body as { person?: unknown; items?: unknown };
  if (typeof person !== 'string' || !PERSON.test(person) || !Array.isArray(items) || items.length > MAX_ITEMS * 2) return null;
  const ids = (value: unknown) => Array.isArray(value) && (value.length > MAX_CHECK_IDS || value.every(v => typeof v === 'string' && UUID.test(v)));
  const tooMany = (value: string[]) => value.length > MAX_CHECK_IDS;
  const out: CheckItem[] = [];
  for (const raw of items) {
    const it = raw as Partial<CheckItem> | null;
    if (!it || typeof it.item !== 'string' || !itemFromKey(it.item) || typeof it.digest !== 'string') return null;
    if (!ids(it.records) || !ids(it.sources)) return null;
    const digest = it.digest.length > MAX_DIGEST_CHARS ? '' : it.digest;
    if (tooMany(it.records!) || tooMany(it.sources!)) out.push({ item: it.item, digest, records: [], sources: [], tooMany: true });
    else out.push({ item: it.item, digest, records: it.records!, sources: it.sources! });
  }
  return { person, items: out };
}

// ----- encoding ---------------------------------------------------------------------------------------------------

/** The person key: 32 hex characters (lib/offline-person.ts makes it). */
export const PERSON = /^[0-9a-f]{32}$/;

/** UTF-8 JSON as base64url, so it sits in an attribute or a header as plain ASCII. */
export function encodeMeta(meta: unknown): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(meta))) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeJson(text: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0))));
  } catch {
    return null;
  }
}

/** A kept copy's metadata, from its header; null for anything else (a stylesheet, the state, an older format). */
export function decodeKept(header: string | null | undefined): KeptMeta | null {
  const meta = header ? (decodeJson(header) as Partial<KeptMeta> | null) : null;
  if (!meta || meta.v !== META_VERSION || meta.keep !== true || typeof meta.item !== 'string' || !itemFromKey(meta.item)) return null;
  if (typeof meta.title !== 'string' || typeof meta.what !== 'string' || typeof meta.storedAt !== 'number') return null;
  return meta as KeptMeta;
}

/** Words for what a kept item is, for the list. */
export function whatWords(what: string): string {
  return what === 'conversation' ? 'Conversation' : what === 'document' ? 'Document' : `${what.charAt(0).toUpperCase()}${what.slice(1).replace(/_/g, ' ')}`;
}
