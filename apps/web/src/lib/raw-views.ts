// The four views of an imported conversation's raw export (ADR-0023 §8): Read, Structure, Raw and Side by side.
//
// Read is the readable copy, as the Reader shows it. Raw is the raw export POII holds, byte for byte as it sat in the
// export, shown as text. Structure is the same bytes read as JSON and shown as a tree. Side by side is Read and Raw
// next to each other. The views are links (`?view=`), rendered on the server, so they work without JavaScript, and
// nothing of the raw export is ever run or rendered as HTML.
//
// Raw and Side by side read the original a page at a time (RAW_PAGE_BYTES), so a long raw export keeps the page
// inside the reading view's budget; Structure lists one part at a time (`?at=`, a JSON Pointer) and stops at a size
// (STRUCTURE_MAX_BYTES), past which it says so instead of drawing the tree. The JSON is never built as objects: the
// scanner below only finds where each value starts and ends, so what Structure lists is exactly what the bytes say,
// in the order they say it, and a raw export of several megabytes costs one pass over its text per level opened.
//
// Everything here is pure (no fetch, no React), so it is unit-tested in test/raw-views.test.ts.
import type { ReadingView } from '@poii/contracts';
import { PAGE_WEIGHT, filterParam, idParam } from './reading';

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
export function rawExportState(view: Pick<ReadingView, 'source' | 'revision'>): RawExportState {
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
 * Side by side pages the readable copy by this weight (lib/reading.ts readingPages) instead of PAGE_WEIGHT, so that
 * the text and a page of Raw together weigh what a page of the Reader does.
 */
export const SIDE_TEXT_WEIGHT = PAGE_WEIGHT - RAW_PAGE_WEIGHT;

export function rawPageCount(byteLength: number): number {
  return Math.max(1, Math.ceil(byteLength / RAW_PAGE_BYTES));
}

/** `?rawpage=`: a page of the raw export, 1 when missing or out of range. */
export function rawPageParam(value: string | undefined, pages: number): number {
  const n = /^\d{1,7}$/.test(value ?? '') ? Number(value) : 1;
  return n >= 1 && n <= pages ? n : 1;
}

/** The bytes to read for a page: from three before its first byte (a cut may move back that far) to one past its last. */
export function rawPageWindow(page: number, byteLength: number): { from: number; to: number } {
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

/** The page, from the bytes read for its window (rawPageWindow; fewer when the stream ended early). */
export function rawPageOf(windowBytes: Uint8Array, windowFrom: number, page: number, byteLength: number): RawPage {
  const pages = rawPageCount(byteLength);
  const available = windowFrom + windowBytes.byteLength;
  const start = Math.min(cutAt(windowBytes, windowFrom, (page - 1) * RAW_PAGE_BYTES, byteLength), available);
  const end = Math.max(start, Math.min(page >= pages ? byteLength : cutAt(windowBytes, windowFrom, page * RAW_PAGE_BYTES, byteLength), available));
  return { page, pages, start, end, bytes: windowBytes.subarray(start - windowFrom, end - windowFrom) };
}

/**
 * Bytes `from` to `to` (end exclusive) of a stream, read in order; the reading stops as soon as they are in, so a page
 * near the start of a long raw export never reads the rest. Fewer when the stream ends first.
 */
export async function readWindow(stream: ReadableStream<Uint8Array>, from: number, to: number): Promise<Uint8Array> {
  const out = new Uint8Array(Math.max(0, to - from));
  let filled = 0;
  let at = 0;
  const reader = stream.getReader();
  try {
    while (at < to) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkStart = at;
      at += value.byteLength;
      if (at <= from) continue;
      const a = Math.max(from, chunkStart) - chunkStart;
      const b = Math.min(to, at) - chunkStart;
      out.set(value.subarray(a, b), filled);
      filled += b - a;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return out.subarray(0, filled);
}

/**
 * Bytes `from` to `to` of an answer's body; null when it ended or broke off before they were in, so that a page says so
 * and never shows part of a raw export, or nothing, as if it were all of it.
 */
export async function readAnswer(answer: Response, from: number, to: number): Promise<Uint8Array | null> {
  if (!answer.body) return null;
  const bytes = await readWindow(answer.body, from, to).catch(() => null);
  return bytes?.byteLength === Math.max(0, to - from) ? bytes : null;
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

// ----- Reading JSON without building it -----------------------------------------------------------------------------

/** The kinds of JSON value. Each has its label in lib/labels.ts (jsonKindTerms). */
export const jsonKinds = ['object', 'array', 'string', 'number', 'boolean', 'null'] as const;
export type JsonKind = (typeof jsonKinds)[number];
export const isPart = (kind: JsonKind) => kind === 'object' || kind === 'array';

/** A value in the text: where it starts and ends (characters, end exclusive) and its kind. */
export type JsonSpan = { start: number; end: number; kind: JsonKind };

/** Text that is not JSON, and where (a character offset). */
export class JsonShapeError extends Error {
  constructor(public readonly at: number, what: string) {
    super(`${what}, at character ${at + 1}`);
    this.name = 'JsonShapeError';
  }
}

function skipSpace(t: string, i: number): number {
  while (i < t.length) {
    const c = t.charCodeAt(i);
    if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break;
    i++;
  }
  return i;
}

/** Where the string starting at `i` (a quotation mark) ends, just past its closing mark. */
function stringEnd(t: string, i: number): number {
  for (let j = i + 1; j < t.length; j++) {
    const c = t.charCodeAt(j);
    if (c === 0x5c) j++;
    else if (c === 0x22) return j + 1;
    else if (c < 0x20) throw new JsonShapeError(j, 'A control character inside a text');
  }
  throw new JsonShapeError(i, 'A text that does not end');
}

/** Where the object or array starting at `i` ends: brackets counted outside strings, nothing inside built. */
function partEnd(t: string, i: number): number {
  let depth = 0;
  for (let j = i; j < t.length; j++) {
    const c = t.charCodeAt(j);
    if (c === 0x22) j = stringEnd(t, j) - 1;
    else if (c === 0x7b || c === 0x5b) depth++;
    else if (c === 0x7d || c === 0x5d) {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  throw new JsonShapeError(i, 'A group that does not end');
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** The value starting at `i`, white space before it skipped. Nested values are skipped over, not read. */
export function jsonValueAt(t: string, i: number): JsonSpan {
  const start = skipSpace(t, i);
  const c = t[start];
  if (c === '"') return { start, end: stringEnd(t, start), kind: 'string' };
  if (c === '{') return { start, end: partEnd(t, start), kind: 'object' };
  if (c === '[') return { start, end: partEnd(t, start), kind: 'array' };
  if (t.startsWith('true', start)) return { start, end: start + 4, kind: 'boolean' };
  if (t.startsWith('false', start)) return { start, end: start + 5, kind: 'boolean' };
  if (t.startsWith('null', start)) return { start, end: start + 4, kind: 'null' };
  NUMBER.lastIndex = start;
  const m = NUMBER.exec(t);
  if (m && m[0].length) return { start, end: start + m[0].length, kind: 'number' };
  throw new JsonShapeError(start, start >= t.length ? 'The text ends where a value should be' : 'Something that is not a JSON value');
}

/** The whole text as one value, with nothing but white space after it. */
export function jsonRoot(t: string): JsonSpan {
  const root = jsonValueAt(t, 0);
  const after = skipSpace(t, root.end);
  if (after < t.length) throw new JsonShapeError(after, 'Something after the end of the value');
  return root;
}

/** A value inside an object (by its name) or an array (by its position from 0). */
export type JsonChild = { name: string | number; span: JsonSpan };

/** Calls `visit` with each value directly inside `part`, in the order written, until it returns false. */
function eachChild(t: string, part: JsonSpan, visit: (child: JsonChild) => boolean): void {
  const close = part.kind === 'object' ? '}' : ']';
  let i = skipSpace(t, part.start + 1);
  if (t[i] === close) return;
  for (let index = 0; ; index++) {
    let name: string | number = index;
    if (part.kind === 'object') {
      if (t[i] !== '"') throw new JsonShapeError(i, 'A field without a name');
      const nameEnd = stringEnd(t, i);
      name = JSON.parse(t.slice(i, nameEnd)) as string;
      i = skipSpace(t, nameEnd);
      if (t[i] !== ':') throw new JsonShapeError(i, 'A field name without a colon after it');
      i++;
    }
    const span = jsonValueAt(t, i);
    if (!visit({ name, span })) return;
    i = skipSpace(t, span.end);
    if (t[i] === ',') {
      i = skipSpace(t, i + 1);
      continue;
    }
    if (t[i] === close) return;
    throw new JsonShapeError(i, `A comma or ${close} missing`);
  }
}

export function jsonChildren(t: string, part: JsonSpan): JsonChild[] {
  if (!isPart(part.kind)) return [];
  const out: JsonChild[] = [];
  eachChild(t, part, child => {
    out.push(child);
    return true;
  });
  return out;
}

/** The value at a path from the root (object names and array positions), or null when there is none. */
export function jsonAt(t: string, root: JsonSpan, path: readonly string[]): JsonSpan | null {
  let span = root;
  for (const segment of path) {
    if (!isPart(span.kind)) return null;
    const wanted: string | number = span.kind === 'array' ? (/^(?:0|[1-9]\d{0,8})$/.test(segment) ? Number(segment) : -1) : segment;
    let found: JsonSpan | null = null;
    eachChild(t, span, child => {
      if (child.name !== wanted) return true;
      found = child.span;
      return false;
    });
    if (!found) return null;
    span = found;
  }
  return span;
}

// ----- Paths in links: JSON Pointer (RFC 6901) ---------------------------------------------------------------------

/** The longest `?at=` read, and the most steps in it. */
const POINTER_MAX = 2000;
const POINTER_STEPS = 64;

/** `?at=`: a JSON Pointer ("" or "/mapping/abc/message"), as its steps; [] (the whole raw export) when not one. */
export function pointerParam(value: string | undefined): string[] {
  if (!value || value.length > POINTER_MAX || !value.startsWith('/')) return [];
  const steps = value.slice(1).split('/');
  if (steps.length > POINTER_STEPS) return [];
  return steps.map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function pointerOf(path: readonly (string | number)[]): string {
  return path.map(s => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

// ----- Structure --------------------------------------------------------------------------------------------------

/**
 * Structure draws a tree for a raw export up to this size (4 MiB). The whole of it is read into the web server and
 * scanned once for each level opened; past this size the view says so and leads to Raw, which reads a page at a time
 * and has no limit. A single long conversation export is usually well under 1 MiB.
 */
export const STRUCTURE_MAX_BYTES = 4 * 1024 * 1024;
/**
 * The most rows one Structure page draws, all levels together, so the page keeps to the reading view's budget: a row
 * weighs some 300 bytes in the response, up to twice that with a text in it (it is sent twice, as HTML and as React's
 * data), and the Reader around it some 40 KB (test/raw-views.spec.ts weighs it).
 */
export const STRUCTURE_ROWS = 80;
/** The values of the part opened are listed this many at a time (`?from=`). */
export const STRUCTURE_PAGE = 50;
/** Inside a nested part, this many values are listed before it says how many more there are. */
export const STRUCTURE_NESTED = 20;
/** How many levels below the part opened are drawn; deeper parts are links that open them. */
export const STRUCTURE_DEPTH = 4;
/** A text in a row shows this many characters; the rest is one link away. */
export const STRUCTURE_TEXT = 100;
/** A text opened on its own shows this many characters; the rest is in Raw. */
export const STRUCTURE_TEXT_OPENED = 20_000;

/** `?from=`: where the listing of the part opened starts, a multiple of STRUCTURE_PAGE. */
export function fromParam(value: string | undefined): number {
  const n = /^\d{1,7}$/.test(value ?? '') ? Number(value) : 0;
  return n - (n % STRUCTURE_PAGE);
}

/** One value as Structure lists it. */
export type StructureRow = {
  /** Its name in the object above it, or its position (from 0) in the list above it. */
  name: string | number;
  /** The path to it from the root, for the link that opens it. */
  path: (string | number)[];
  kind: JsonKind;
  /** An object or a list: how many values it holds. */
  count?: number;
  /** Any other value: as written (a number, true, false, null), or the text it holds, cut at STRUCTURE_TEXT. */
  value?: string;
  /** A text that was cut: its whole length in characters. */
  length?: number;
  /** An object or a list drawn here: the values listed (the first STRUCTURE_NESTED). Absent: only a link opens it. */
  children?: StructureRow[];
};

/** The part opened, and what Structure draws of it. */
export type StructurePart = {
  path: (string | number)[];
  kind: JsonKind;
  /** Where it starts in the text (characters), for the way to the same place in Raw. */
  start: number;
  /** An object or a list: how many values it holds, and the ones listed on this page. */
  count: number;
  from: number;
  rows: StructureRow[];
  /** Any other value, in full up to STRUCTURE_TEXT_OPENED characters (a text), or as written. */
  value?: string;
  length?: number;
};

/** A text's characters (its escapes read), or any other value as written, cut at `max`. */
function valueOf(t: string, span: JsonSpan, max: number): { value: string; length?: number } {
  const written = t.slice(span.start, span.end);
  if (span.kind !== 'string') return { value: written };
  const text = JSON.parse(written) as string;
  if (text.length <= max) return { value: text };
  // Never cut between the two halves of a character outside the Basic Multilingual Plane.
  const cut = /[\ud800-\udbff]/.test(text[max - 1] ?? '') ? max - 1 : max;
  return { value: text.slice(0, cut), length: text.length };
}

function rowOf(t: string, child: JsonChild, parent: (string | number)[]): StructureRow & { span: JsonSpan } {
  const path = [...parent, child.name];
  if (isPart(child.span.kind)) {
    let count = 0;
    eachChild(t, child.span, () => {
      count++;
      return true;
    });
    return { name: child.name, path, kind: child.span.kind, count, span: child.span };
  }
  return { name: child.name, path, kind: child.span.kind, ...valueOf(t, child.span, STRUCTURE_TEXT), span: child.span };
}

/**
 * What Structure draws for the part at `path`: its values from `from` on (STRUCTURE_PAGE of them), and below them,
 * level by level, the values of the parts they hold, as long as the page has rows left (STRUCTURE_ROWS) and down to
 * STRUCTURE_DEPTH levels. A part left out is drawn as a link that opens it. Null when the path names nothing.
 * Throws JsonShapeError when the text is not JSON.
 */
export function structureOf(t: string, path: readonly string[], from: number): StructurePart | null {
  // The path as the values name it: positions in a list as numbers.
  let span = jsonRoot(t);
  const at: (string | number)[] = [];
  for (const step of path) {
    const next = jsonAt(t, span, [step]);
    if (!next) return null;
    at.push(span.kind === 'array' ? Number(step) : step);
    span = next;
  }
  if (!isPart(span.kind)) return { path: at, kind: span.kind, start: span.start, count: 0, from: 0, rows: [], ...valueOf(t, span, STRUCTURE_TEXT_OPENED) };

  const all = jsonChildren(t, span);
  const start = from < all.length ? from : 0;
  const rows = all.slice(start, start + STRUCTURE_PAGE).map(c => rowOf(t, c, at));
  let budget = STRUCTURE_ROWS - rows.length;
  // Breadth first: every part of the first level before any of the second, so the page shows the shape near the top.
  const queue = rows.filter(r => isPart(r.kind)).map(row => ({ row, depth: 1 }));
  while (queue.length) {
    const { row, depth } = queue.shift()!;
    if (depth >= STRUCTURE_DEPTH) continue;
    const shown = Math.min(row.count ?? 0, STRUCTURE_NESTED);
    if (shown > budget) continue;
    budget -= shown;
    const listed: Array<StructureRow & { span: JsonSpan }> = [];
    eachChild(t, row.span, child => {
      listed.push(rowOf(t, child, row.path));
      return listed.length < shown;
    });
    row.children = listed;
    for (const child of listed) if (isPart(child.kind)) queue.push({ row: child, depth: depth + 1 });
  }
  // Only what the page draws: the spans stay here.
  const strip = (r: StructureRow): StructureRow => ({
    name: r.name, path: r.path, kind: r.kind,
    ...(r.count === undefined ? {} : { count: r.count }),
    ...(r.value === undefined ? {} : { value: r.value }),
    ...(r.length === undefined ? {} : { length: r.length }),
    ...(r.children ? { children: r.children.map(strip) } : {}),
  });
  return { path: at, kind: span.kind, start: span.start, count: all.length, from: start, rows: rows.map(strip) };
}

/** The raw page holding a character of the text: its byte offset in UTF-8, over the page size. */
export function rawPageAt(t: string, char: number): number {
  return Math.floor(new TextEncoder().encode(t.slice(0, char)).byteLength / RAW_PAGE_BYTES) + 1;
}

// ----- Links between the views ------------------------------------------------------------------------------------

/** Where a view link leads: the view, and its own place (the raw page, the part of Structure). */
export type ViewPlace = { view: ReaderView; rawPage?: number; at?: readonly (string | number)[]; from?: number };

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
  at: string[];
  from: number;
  byteLength: number;
  /** A link to a view, from this place. */
  href: (place: ViewPlace) => string;
  /** Side by side: what a link of the readable copy (a page, a mark) keeps, so it stays side by side. */
  keep: (query: URLSearchParams) => void;
};

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function rawViewsOf(view: Pick<ReadingView, 'source' | 'revision'>, sp: Params, base: string): RawViews {
  const state = rawExportState(view);
  const byteLength = state === 'held' ? view.revision.original!.byteLength : 0;
  const open = state === 'held' ? (viewParam(one(sp.view)) ?? 'read') : 'read';
  const rawPage = rawPageParam(one(sp.rawpage), rawPageCount(byteLength));
  const at = open === 'structure' ? pointerParam(one(sp.at)) : [];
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
    if (place.view === 'structure' && place.at?.length) query.set('at', pointerOf(place.at));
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
