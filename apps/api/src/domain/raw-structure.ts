// ADR-0023 §8, Structure: one part of an imported conversation's raw export, read as JSON (GET
// /v1/sources/:id/original/structure). The JSON is never built as objects: the scanner only finds where each value
// starts and ends, so what is listed is exactly what the bytes say, in the order they say it, and costs one pass over
// the text per level. The answer is small whatever the export holds: at most RAW_STRUCTURE_ROWS rows, and every name,
// text and path in it is cut by what it weighs in the page (weightOf). Pure: no storage, no HTTP.
import {
  RAW_STRUCTURE_AT_WEIGHT, RAW_STRUCTURE_PAGE, type RawJsonKind, type RawStructurePart, type RawStructureRow,
} from '@poii/contracts';

export const isPart = (kind: RawJsonKind) => kind === 'object' || kind === 'array';

/** A value in the text: where it starts and ends (characters, end exclusive) and its kind. */
export type JsonSpan = { start: number; end: number; kind: RawJsonKind };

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

const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
function digits(t: string, i: number): number {
  while (isDigit(t.charCodeAt(i))) i++;
  return i;
}

/** Where the number starting at `i` ends, as JSON spells numbers; `i` when there is none. */
function numberEnd(t: string, i: number): number {
  let j = t.charCodeAt(i) === 0x2d ? i + 1 : i;
  if (!isDigit(t.charCodeAt(j))) return i;
  j = t.charCodeAt(j) === 0x30 ? j + 1 : digits(t, j);
  if (t.charCodeAt(j) === 0x2e && isDigit(t.charCodeAt(j + 1))) j = digits(t, j + 1);
  const e = t.charCodeAt(j);
  if (e === 0x65 || e === 0x45) {
    const sign = t.charCodeAt(j + 1);
    const from = sign === 0x2b || sign === 0x2d ? j + 2 : j + 1;
    if (isDigit(t.charCodeAt(from))) j = digits(t, from);
  }
  return j;
}

function kindAt(t: string, start: number): RawJsonKind {
  const c = t.charCodeAt(start);
  if (c === 0x22) return 'string';
  if (c === 0x7b) return 'object';
  if (c === 0x5b) return 'array';
  if (t.startsWith('true', start) || t.startsWith('false', start)) return 'boolean';
  if (t.startsWith('null', start)) return 'null';
  if (c === 0x2d || isDigit(c)) return 'number';
  throw new JsonShapeError(start, start >= t.length ? 'The text ends where a value should be' : 'Something that is not a JSON value');
}

/** Where the value starting exactly at `start` ends. Nested values are skipped over, not read. */
function valueEnd(t: string, start: number, kind: RawJsonKind): number {
  if (kind === 'string') return stringEnd(t, start);
  if (isPart(kind)) return partEnd(t, start);
  if (kind === 'null') return start + 4;
  if (kind === 'boolean') return start + (t.charCodeAt(start) === 0x74 ? 4 : 5);
  const end = numberEnd(t, start);
  if (end === start) throw new JsonShapeError(start, 'Something that is not a JSON value');
  return end;
}

/** The whole text as one value, with nothing but white space after it. */
export function jsonRoot(t: string): JsonSpan {
  // A byte-order mark before the value is not JSON's, but it is harmless and stays in Raw.
  const start = skipSpace(t, t.charCodeAt(0) === 0xfeff ? 1 : 0);
  const kind = kindAt(t, start);
  const end = valueEnd(t, start, kind);
  const after = skipSpace(t, end);
  if (after < t.length) throw new JsonShapeError(after, 'Something after the end of the value');
  return { start, end, kind };
}

/**
 * Calls `visit` with each value directly inside `part`, in the order written, until it returns false: its position,
 * where its name is written (an object's; -1 in a list) and where the value is. Nothing is built per value, so a list
 * of a million numbers costs one pass.
 */
function eachChild(
  t: string, part: JsonSpan,
  visit: (index: number, nameStart: number, nameEnd: number, start: number, end: number, kind: RawJsonKind) => boolean,
): void {
  const object = part.kind === 'object';
  const close = object ? 0x7d : 0x5d;
  let i = skipSpace(t, part.start + 1);
  if (t.charCodeAt(i) === close) return;
  for (let index = 0; ; index++) {
    let nameStart = -1;
    let nameEnd = -1;
    if (object) {
      if (t.charCodeAt(i) !== 0x22) throw new JsonShapeError(i, 'A field without a name');
      nameStart = i;
      nameEnd = stringEnd(t, i);
      i = skipSpace(t, nameEnd);
      if (t.charCodeAt(i) !== 0x3a) throw new JsonShapeError(i, 'A field name without a colon after it');
      i = skipSpace(t, i + 1);
    }
    const kind = kindAt(t, i);
    const end = valueEnd(t, i, kind);
    if (!visit(index, nameStart, nameEnd, i, end, kind)) return;
    i = skipSpace(t, end);
    const c = t.charCodeAt(i);
    if (c === 0x2c) i = skipSpace(t, i + 1);
    else if (c === close) return;
    else throw new JsonShapeError(i, `A comma or ${object ? '}' : ']'} missing`);
  }
}

/** A string as written, read: its escapes turned into characters. */
function readString(t: string, start: number, end: number): string {
  try {
    return JSON.parse(t.slice(start, end)) as string;
  } catch {
    throw new JsonShapeError(start, 'A text with an escape JSON does not have');
  }
}

/** A value inside an object (by its name) or a list (by its position from 0). */
export type JsonChild = { name: string | number; span: JsonSpan };

/** The values from position `from` on, at most `most` of them, and how many there are in all. */
export function jsonChildren(t: string, part: JsonSpan, from = 0, most = Infinity): { children: JsonChild[]; count: number } {
  const children: JsonChild[] = [];
  let count = 0;
  if (isPart(part.kind)) {
    eachChild(t, part, (index, nameStart, nameEnd, start, end, kind) => {
      count++;
      if (index >= from && children.length < most) {
        children.push({ name: nameStart < 0 ? index : readString(t, nameStart, nameEnd), span: { start, end, kind } });
      }
      return true;
    });
  }
  return { children, count };
}

/** The value of one step below `span` (an object's field, a list's position), or null when there is none. */
export function jsonStep(t: string, span: JsonSpan, step: string): JsonChild | null {
  if (!isPart(span.kind)) return null;
  const position = span.kind === 'array' ? (/^(?:0|[1-9]\d{0,8})$/.test(step) ? Number(step) : -1) : null;
  // As most fields are written; a name written with escapes is read and compared.
  const plain = JSON.stringify(step);
  let found: JsonChild | null = null;
  eachChild(t, span, (index, nameStart, nameEnd, start, end, kind) => {
    const is = position !== null
      ? index === position
      : (nameEnd - nameStart === plain.length && t.startsWith(plain, nameStart))
        || (t.slice(nameStart, nameEnd).includes('\\') && readString(t, nameStart, nameEnd) === step);
    if (!is) return true;
    found = { name: position ?? step, span: { start, end, kind } };
    return false;
  });
  return found;
}

// ----- Paths: JSON Pointer (RFC 6901) -------------------------------------------------------------------------------

/** "" or "/mapping/abc/message" as its steps. The query's schema has checked that it is a pointer (RawStructureQuery). */
export function pointerSteps(at: string): string[] {
  return at === '' ? [] : at.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}
const pointerStep = (name: string | number) => `/${String(name).replace(/~/g, '~0').replace(/\//g, '~1')}`;

/** The pointer one step below `at`; null when it would be longer than an address of the view takes. */
function below(at: string, name: string | number): string | null {
  // A long name is never worth encoding, and a broken character (half of a pair) cannot be.
  if (typeof name === 'string' && (name.length > RAW_STRUCTURE_AT_WEIGHT || /\p{Surrogate}/u.test(name))) return null;
  const next = at + pointerStep(name);
  return encodeURIComponent(next).length <= RAW_STRUCTURE_AT_WEIGHT ? next : null;
}

// ----- What is listed -----------------------------------------------------------------------------------------------

/**
 * A page lists at most this many values, those of the part opened and of the parts below it together, so that it keeps
 * to the reading view's 100 KB of HTML (ADR-0023 §11): a row weighs some 300 bytes in the page, up to twice that with a
 * text in it (it is sent twice, as HTML and as React's data), and the Reader around it some 40 KB.
 */
export const STRUCTURE_ROWS = 80;
/** Inside a nested part, this many values are listed before it says how many more there are. */
export const STRUCTURE_NESTED = 20;
/** How many levels below the part opened are drawn; deeper parts are links that open them. */
export const STRUCTURE_DEPTH = 4;
/** Nested values are listed as long as all rows together weigh less than this (rowWeight). */
export const STRUCTURE_WEIGHT = 15_000;
/**
 * A name, a value in a row, and a value opened on its own: how many characters show, and what they may weigh. A value
 * whose path weighs more than STRUCTURE_LONG_PATH shows less, for the path is in the page as well.
 */
export const STRUCTURE_NAME = { chars: 80, weight: 100 };
export const STRUCTURE_TEXT = { chars: 100, weight: 110 };
export const STRUCTURE_LONG_PATH = 110;
export const STRUCTURE_TEXT_LONG_PATH = { chars: 100, weight: 45 };
export const STRUCTURE_TEXT_OPENED = { chars: 20_000, weight: 24_000 };

/** What a character weighs in a page: its UTF-8 bytes, or how HTML and React's data spell it where they escape it. */
function weightAt(s: string, i: number): number {
  const c = s.charCodeAt(i);
  if (c === 0x22 || c === 0x26 || c === 0x27 || c === 0x3c || c === 0x3e || c === 0x5c || c < 0x20) return 6;
  if (c < 0x80) return 1;
  if (c < 0x800 || (c >= 0xd800 && c <= 0xdfff)) return 2;
  return 3;
}

/** The start of a text, as far as the limit goes, never between the two halves of a character. */
export function cutText(s: string, limit: { chars: number; weight: number }): string {
  let i = 0;
  for (let weight = 0; i < s.length && i < limit.chars; i++) {
    weight += weightAt(s, i);
    if (weight > limit.weight) break;
  }
  if (i < s.length && i > 0 && /[\ud800-\udbff]/.test(s[i - 1]!)) i--;
  return s.slice(0, i);
}

/** A text's characters (its escapes read), or any other value as written, cut; its whole length when it was. */
function valueOf(t: string, span: JsonSpan, limit: { chars: number; weight: number }): { value: string; length?: number } {
  const whole = span.kind === 'string' ? readString(t, span.start, span.end) : t.slice(span.start, span.end);
  const value = cutText(whole, limit);
  return value.length === whole.length ? { value } : { value, length: whole.length };
}

type Drawn = { row: RawStructureRow; span: JsonSpan };

function rowOf(t: string, child: JsonChild, parentAt: string | null): Drawn {
  const name = typeof child.name === 'number' ? child.name : cutText(child.name, STRUCTURE_NAME);
  const at = parentAt === null ? null : below(parentAt, child.name);
  const text = at && encodeURIComponent(at).length > STRUCTURE_LONG_PATH ? STRUCTURE_TEXT_LONG_PATH : STRUCTURE_TEXT;
  const row: RawStructureRow = {
    name,
    ...(typeof child.name === 'string' && name !== child.name ? { nameLength: child.name.length } : {}),
    at,
    kind: child.span.kind,
    ...(isPart(child.span.kind) ? { count: jsonChildren(t, child.span, 0, 0).count } : valueOf(t, child.span, text)),
  };
  return { row, span: child.span };
}

function rowWeight(row: RawStructureRow): number {
  let weight = 100 + (row.at ? encodeURIComponent(row.at).length : 0);
  for (const s of [String(row.name), row.value ?? '']) for (let i = 0; i < s.length; i++) weight += weightAt(s, i);
  return weight;
}

/**
 * What Structure draws for the part at `at`: its values from `from` on (RAW_STRUCTURE_PAGE of them), and below them,
 * level by level, the values of the parts they hold, as long as the page has rows and weight left and down to
 * STRUCTURE_DEPTH levels. A part left out is a link that opens it. Null when the path names nothing. Throws
 * JsonShapeError when the text is not JSON.
 */
export function structureOf(t: string, at: string, from: number): RawStructurePart | null {
  let span = jsonRoot(t);
  const path: RawStructurePart['path'] = [];
  let here = '';
  for (const step of pointerSteps(at)) {
    const next = jsonStep(t, span, step);
    if (!next) return null;
    here += pointerStep(next.name);
    path.push({ name: next.name, at: here });
    span = next.span;
  }
  const place = { path, at: here, kind: span.kind, startByte: Buffer.byteLength(t.slice(0, span.start), 'utf8') };
  if (!isPart(span.kind)) return { ...place, count: 0, from: 0, rows: [], ...valueOf(t, span, STRUCTURE_TEXT_OPENED) };

  let listed = jsonChildren(t, span, from, RAW_STRUCTURE_PAGE);
  const start = from < listed.count ? from : 0;
  if (start !== from) listed = jsonChildren(t, span, 0, RAW_STRUCTURE_PAGE);
  const drawn = listed.children.map(c => rowOf(t, c, here));
  let rowsLeft = STRUCTURE_ROWS - drawn.length;
  let weightLeft = STRUCTURE_WEIGHT - drawn.reduce((n, d) => n + rowWeight(d.row), 0);
  // Breadth first: every part of the first level before any of the second, so the page shows the shape near the top.
  const queue = drawn.filter(d => isPart(d.row.kind)).map(d => ({ ...d, depth: 1 }));
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { row, span: part, depth } = next;
    const shown = Math.min(row.count ?? 0, STRUCTURE_NESTED);
    if (depth >= STRUCTURE_DEPTH || shown > rowsLeft || weightLeft <= 0) continue;
    const children = shown ? jsonChildren(t, part, 0, shown).children.map(c => rowOf(t, c, row.at)) : [];
    const weight = children.reduce((n, d) => n + rowWeight(d.row), 0);
    if (weight > weightLeft) continue;
    rowsLeft -= shown;
    weightLeft -= weight;
    row.children = children.map(d => d.row);
    for (const child of children) if (isPart(child.row.kind)) queue.push({ ...child, depth: depth + 1 });
  }
  return { ...place, count: listed.count, from: start, rows: drawn.map(d => d.row) };
}
