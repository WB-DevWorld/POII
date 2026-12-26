// The four views of an imported conversation's raw export (ADR-0023 §8): Read, Structure, Raw and Side by side.
//
// Read is the readable copy, as the Reader shows it. Raw is the raw export POII holds, byte for byte as it sat in the
// export, shown as text. Structure is the same bytes read as JSON and shown as a tree. Side by side is Read and Raw
// next to each other. The views are links (`?view=`), rendered on the server, so they work without JavaScript, and
// nothing of the raw export is ever run or rendered as HTML.
//
// Raw and Side by side read the original a page at a time (RAW_PAGE_BYTES), so a long raw export keeps the page
// inside the reading view's budget, and only that page's bytes leave the API (a `Range` of GET
// /v1/sources/:id/original). Structure lists one part at a time (`?at=`, a JSON Pointer), read by the API (GET
// /v1/sources/:id/original/structure, apps/api/src/domain/raw-structure.ts), which answers with the rows to draw.
//
// Everything here is pure (no fetch, no React), so it is unit-tested in test/raw-views.test.ts.
import type { RawJsonKind, ReadingPageView } from '@poii/contracts';
import { SMALL_PAGE_WEIGHT } from '@poii/contracts/reader';
import { filterParam, idParam } from './reading';

// ----- Which views there are, and which one is open ---------------------------------------------------------------

/** The codes of the views, in the order the Reader offers them. Each has its label in lib/labels.ts. */
export const readerViews = ['read', 'structure', 'raw', 'side_by_side'] as const;
export type ReaderView = (typeof readerViews)[number];

/** `?view=`: one of the views, or nothing (Read). */
export function viewParam(value: string | undefined): ReaderView | undefined {
  return (readerViews as readonly string[]).includes(value ?? '') ? (value as ReaderView) : undefined;
}

/** What POII holds of a conversation's raw export, as `GET /v1/sources/:id` says it (SourceRawExport['state']). */
export type RawExportState = 'held' | 'not_held' | 'not_applicable';

/** The exports the conversation importer reads (`origin.importedFrom`); any other source has no raw export. */
const IMPORTED_FROM = ['chatgpt-export', 'claude-export'];

/** A JSON media type: `application/json`, or one ending in `+json`. */
export const isJsonMediaType = (mediaType: string) => /^application\/(?:[\w.+-]+\+)?json(?:\s*;.*)?$/i.test(mediaType.trim());

/**
 * Whether the version being read holds its raw export, worked out as the API does for the current version
 * (originals.service describeRawExport): an imported conversation whose revision has a held original and says what
 * made its text holds it; an imported conversation without one does not; any other source has none. Only a JSON
 * original is a raw export: a file that is not text (ADR-0025) also holds an original, read in its own way.
 */
export function rawExportState(view: Pick<ReadingPageView, 'source' | 'revision'>): RawExportState {
  const origin = view.source.origin as { importedFrom?: unknown };
  const imported = view.source.kind === 'import' && typeof origin.importedFrom === 'string' && IMPORTED_FROM.includes(origin.importedFrom);
  if (!imported) return 'not_applicable';
  const { original, textMadeBy } = view.revision;
  return original && textMadeBy && isJsonMediaType(original.mediaType) ? 'held' : 'not_held';
}

// ----- Raw, a page at a time ----------------------------------------------------------------------------------------

/**
 * How many bytes of the raw export a page shows (8 KiB, some two hundred lines of an indented export). A page is sent
 * twice, as HTML and again as the data React takes it over with (lib/reading.ts PAGE_WEIGHT), and JSON is full of
 * quotation marks, which the HTML spells in six bytes and React's data in four: each byte shown weighs up to 3.2 in
 * the response (measured on the ChatGPT fixture written on one line; 2.7 indented). test/raw-views.spec.ts weighs the
 * pages against the reading view's 100 KB budget.
 */
export const RAW_PAGE_BYTES = 8 * 1024;
/** What a page of Raw adds to the response, at most (see RAW_PAGE_BYTES). */
export const RAW_PAGE_WEIGHT = Math.ceil(RAW_PAGE_BYTES * 3.2);
/**
 * Side by side pages the readable copy by this weight (the API, `size=small`) instead of PAGE_WEIGHT, so that
 * the text and a page of Raw together weigh what a page of the Reader does.
 */
export const SIDE_TEXT_WEIGHT = SMALL_PAGE_WEIGHT;

export function rawPageCount(byteLength: number): number {
  return Math.max(1, Math.ceil(byteLength / RAW_PAGE_BYTES));
}

/** `?rawpage=`: a page of the raw export, 1 when missing or out of range. */
export function rawPageParam(value: string | undefined, pages: number): number {
  const n = /^\d{1,7}$/.test(value ?? '') ? Number(value) : 1;
  return n >= 1 && n <= pages ? n : 1;
}

/**
 * The bytes to read for a page: from three before its first byte (a cut may move back that far) to one past its last.
 * Without the length, which the address does not say, the end may be past the original's: the API cuts it there.
 */
export function rawPageWindow(page: number, byteLength = Infinity): { from: number; to: number } {
  const start = (page - 1) * RAW_PAGE_BYTES;
  const end = Math.min(page * RAW_PAGE_BYTES, byteLength);
  return { from: Math.max(0, start - 3), to: Math.min(byteLength, end + 1) };
}

/**
 * Where a cut falls: the nominal place, moved back to the start of the UTF-8 character it would split (at most three
 * bytes), so no page begins or ends inside a character. `bytes` holds the stream from the absolute offset `offset`.
 * Bytes that are not UTF-8 are left as they are: the cut never moves more than three bytes.
 */
function cutAt(bytes: Uint8Array, offset: number, at: number, byteLength: number): number {
  if (at <= 0 || at >= byteLength) return Math.max(0, Math.min(at, byteLength));
  let cut = at;
  for (let moved = 0; moved < 3 && cut > 0; moved++) {
    const b = bytes[cut - offset];
    if (b === undefined || (b & 0xc0) !== 0x80) break;
    cut--;
  }
  return cut;
}

/** A page of the raw export: where it starts and ends in the original (bytes, end exclusive) and its bytes. */
export type RawPage = { page: number; pages: number; start: number; end: number; bytes: Uint8Array };

/** The page, from the bytes read for its window (rawPageWindow). */
export function rawPageOf(windowBytes: Uint8Array, windowFrom: number, page: number, byteLength: number): RawPage {
  const pages = rawPageCount(byteLength);
  const available = windowFrom + windowBytes.byteLength;
  const start = Math.min(cutAt(windowBytes, windowFrom, (page - 1) * RAW_PAGE_BYTES, byteLength), available);
  const end = Math.max(start, Math.min(page >= pages ? byteLength : cutAt(windowBytes, windowFrom, page * RAW_PAGE_BYTES, byteLength), available));
  return { page, pages, start, end, bytes: windowBytes.subarray(start - windowFrom, end - windowFrom) };
}

/**
 * The bytes as text, exactly: UTF-8, a byte-order mark kept as a character. Bytes that are not UTF-8 (JSON is UTF-8,
 * so a raw export should have none) show as U+FFFD, and `replaced` says so.
 */
export function decodeRaw(bytes: Uint8Array): { text: string; replaced: boolean } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), replaced: false };
  } catch {
    return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), replaced: true };
  }
}

/** The page of Raw holding a byte of the raw export. */
export const rawPageAt = (byte: number) => Math.floor(byte / RAW_PAGE_BYTES) + 1;

// ----- Structure --------------------------------------------------------------------------------------------------

export const isPart = (kind: RawJsonKind) => kind === 'object' || kind === 'array';

/**
 * RAW_STRUCTURE_MAX_BYTES, RAW_STRUCTURE_PAGE and RAW_STRUCTURE_AT_WEIGHT of @poii/contracts, written out (a unit test
 * keeps them equal): this file imports only types from there, so its unit tests run under plain node.
 */
export const STRUCTURE_MAX_BYTES = 4 * 1024 * 1024;
export const STRUCTURE_PAGE = 40;
export const STRUCTURE_AT_WEIGHT = 200;

/** `?at=`: the part Structure opens, a JSON Pointer as the API takes it; the whole raw export when it is not one. */
export function pointerParam(value: string | undefined): string {
  if (!value?.startsWith('/') || value.length > STRUCTURE_AT_WEIGHT || /\p{Surrogate}/u.test(value)) return '';
  return encodeURIComponent(value).length <= STRUCTURE_AT_WEIGHT ? value : '';
}

/** `?from=`: where the listing of the part opened starts, a multiple of STRUCTURE_PAGE. */
export function fromParam(value: string | undefined): number {
  const n = /^\d{1,7}$/.test(value ?? '') ? Number(value) : 0;
  return n - (n % STRUCTURE_PAGE);
}

// ----- Links between the views ------------------------------------------------------------------------------------

/** Where a view link leads: the view, and its own place (the raw page, the part of Structure). */
export type ViewPlace = { view: ReaderView; rawPage?: number; at?: string; from?: number };

/**
 * The views of this Reader: which one is open, where, and the links between them. Each link keeps what the Reader
 * keeps across them (the version, the import review queue, the mark filter, the reading page and the Details panel),
 * so going back to Read lands where the person was.
 */
export type RawViews = {
  state: RawExportState;
  /** The view open: Read unless the raw export is held. */
  view: ReaderView;
  /** Raw or Structure: shown in place of the readable text. */
  replacesText: boolean;
  /** Side by side: the readable text and Raw next to each other, across the page. */
  wide: boolean;
  /** The weight a page of the readable text is filled to (lib/reading.ts readingPages): less in Side by side. */
  textBudget: number | undefined;
  rawPage: number;
  at: string;
  from: number;
  byteLength: number;
  /** A link to a view, from this place. */
  href: (place: ViewPlace) => string;
  /** Side by side: what a link of the readable copy (a page, a mark) keeps, so it stays side by side. */
  keep: (query: URLSearchParams) => void;
};

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The view the address names and its place in it, before the source is known; null for Read. */
export type AskedView = { view: Exclude<ReaderView, 'read'>; rawPage: number; at: string; from: number };

export function askedView(sp: Params): AskedView | null {
  const view = viewParam(one(sp.view));
  if (!view || view === 'read') return null;
  return { view, rawPage: rawPageParam(one(sp.rawpage), Infinity), at: pointerParam(one(sp.at)), from: fromParam(one(sp.from)) };
}

export function rawViewsOf(view: Pick<ReadingPageView, 'source' | 'revision'>, sp: Params, base: string): RawViews {
  const state = rawExportState(view);
  const byteLength = state === 'held' ? view.revision.original!.byteLength : 0;
  const open = state === 'held' ? (viewParam(one(sp.view)) ?? 'read') : 'read';
  const rawPage = rawPageParam(one(sp.rawpage), rawPageCount(byteLength));
  const at = open === 'structure' ? pointerParam(one(sp.at)) : '';
  const from = open === 'structure' ? fromParam(one(sp.from)) : 0;
  // What every view keeps, read back from the address as the Reader reads it.
  const kept = new URLSearchParams();
  const revision = idParam(one(sp.revision));
  const review = idParam(one(sp.review));
  const show = filterParam(one(sp.show));
  const page = one(sp.page);
  if (revision && !view.revision.isCurrent) kept.set('revision', revision);
  if (review) kept.set('review', review);
  if (show) kept.set('show', show);
  if (page && /^[1-9]\d{0,6}$/.test(page)) kept.set('page', page);
  if (one(sp.details) === '1') kept.set('details', '1');
  const href = (place: ViewPlace) => {
    const query = new URLSearchParams(kept);
    // Side by side pages the readable copy smaller (SIDE_TEXT_WEIGHT): its page numbers are not the Reader's.
    if ((place.view === 'side_by_side') !== (open === 'side_by_side')) query.delete('page');
    if (place.view !== 'read') query.set('view', place.view);
    if ((place.view === 'raw' || place.view === 'side_by_side') && place.rawPage && place.rawPage > 1) query.set('rawpage', String(place.rawPage));
    if (place.view === 'structure' && place.at) query.set('at', place.at);
    if (place.view === 'structure' && place.from) query.set('from', String(place.from));
    // Only the query: the links stay on this page and every row of Structure is a few bytes lighter.
    const qs = query.toString();
    return qs ? `?${qs}` : base;
  };
  const keep = (query: URLSearchParams) => {
    if (open !== 'side_by_side') return;
    query.set('view', 'side_by_side');
    if (rawPage > 1) query.set('rawpage', String(rawPage));
  };
  return {
    state,
    view: open,
    replacesText: open === 'raw' || open === 'structure',
    wide: open === 'side_by_side',
    textBudget: open === 'side_by_side' ? SIDE_TEXT_WEIGHT : undefined,
    rawPage,
    at,
    from,
    byteLength,
    href,
    keep,
  };
}
