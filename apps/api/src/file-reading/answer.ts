// ADR-0025 §8: the reading child's answer, checked like any input before anything is stored. checkExtraction runs twice:
// in the child on what its extractor returned, and in the API on what arrived from the child, which it never trusts.
// Its rules: the states and reasons of §1 and how they go together; the text no longer than its limit, with no NUL
// character and no lone surrogate (it is stored as UTF-8); every part's range inside the text and in order, pages,
// sheets, slides and notes never overlapping; a sheet's lines matching its text; nothing the interface does not name.
//
// On the wire (child to API, over the child's standard output): one line of JSON, the header, which holds everything but
// the text and says the text's length, its size in UTF-8 bytes and its SHA-256; then exactly that many bytes of text.
// The API cuts the stream off as soon as the header or the text passes its limit (AnswerReader).
import { createHash } from 'node:crypto';
import {
  LEFT_OUT_KINDS, MAX_PART_NAME, PART_KINDS, PART_STATES, READ_REASONS, READ_STATES, type Extraction, type ExtractLimits, type LeftOut,
  type LimitName, type Part, type PassedLimit, type SheetLineRun, type Stated,
} from './extractor.js';

/** Why an answer was refused: a code, never a piece of the answer (it may quote the file). */
export class BadAnswer extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'BadAnswer';
    this.code = code;
  }
}

const MAX_MEDIA_TYPE = 200;
const MEDIA_TYPE = /^[a-z]+\/[a-z0-9][a-z0-9.+-]*$/;
/** A NUL, or a surrogate that is not part of a pair. */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const LIMIT_NAMES: readonly LimitName[] = [
  'maxTextChars', 'maxPdfBytes', 'maxPdfPages', 'maxOfficeBytes', 'maxOfficeEntries', 'maxOfficePartBytes', 'maxOfficeUnpackedBytes', 'maxSheets', 'maxRows',
  'maxCells', 'maxSlides', 'maxInputBytes', 'maxMapBytes',
];
/** Pages, sheets, slides and notes: they never overlap one another. Headings lie inside them or on their own. */
const SPAN_KINDS = new Set<string>(['page', 'sheet', 'slide', 'notes']);

const EXTRACTION_KEYS = ['state', 'reason', 'limit', 'mediaType', 'text', 'parts', 'leftOut', 'stated'] as const;
const PART_KEYS = ['kind', 'number', 'name', 'level', 'start', 'end', 'state', 'lineRuns', 'hidden'] as const;
const STATED_KEYS = ['title', 'author', 'created', 'modified'] as const;

function fail(code: string): never {
  throw new BadAnswer(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (!isRecord(value)) fail(code);
  const own = Object.keys(value);
  if (own.length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) fail(code);
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], code: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) fail(code);
  return value as T;
}

function wholeNumber(value: unknown, min: number, code: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) fail(code);
  return value;
}

function label(value: unknown, code: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_PART_NAME || UNSTORABLE.test(value)) fail(code);
  return value;
}

function lineCount(text: string, start: number, end: number): number {
  if (end === start) return 0;
  let n = 1;
  for (let at = text.indexOf('\n', start); at !== -1 && at < end; at = text.indexOf('\n', at + 1)) n++;
  return n;
}

/** A sheet's line runs: they cover its text lines exactly, in row order, in the one way of saying them (extractor.ts). */
function checkLineRuns(value: unknown, text: string, start: number, end: number): SheetLineRun[] {
  if (!Array.isArray(value) || value.length === 0) fail('sheet_line_runs');
  let lines = 0;
  let previous: [number, number, number] | null = null;
  for (const run of value) {
    if (!Array.isArray(run) || run.length !== 3) fail('sheet_line_runs');
    const row = wholeNumber(run[0], 1, 'sheet_line_runs');
    const column = wholeNumber(run[1], 1, 'sheet_line_runs');
    const count = wholeNumber(run[2], 1, 'sheet_line_runs');
    if (previous) {
      const next: number = previous[0] + previous[2];
      if (row < next) fail('sheet_rows_order');
      if (row === next && column === previous[1]) fail('sheet_runs_not_joined');
    }
    previous = [row, column, count];
    lines += count;
  }
  if (lines !== lineCount(text, start, end)) fail('sheet_line_count');
  return value as SheetLineRun[];
}

function checkPart(value: unknown, text: string): Part {
  const part = exactKeys(value, PART_KEYS, 'part_shape');
  const kind = oneOf(part.kind, PART_KINDS, 'part_kind');
  wholeNumber(part.number, 1, 'part_number');
  const start = wholeNumber(part.start, 0, 'part_range');
  const end = wholeNumber(part.end, 0, 'part_range');
  if (end < start || end > text.length) fail('part_range');
  const state = oneOf(part.state, PART_STATES, 'part_state');
  if ((state === 'read') !== (end > start)) fail('part_state_range');
  const name = label(part.name, 'part_name');
  if ((kind === 'sheet' || kind === 'heading') !== (name !== null)) fail('part_name');
  if (kind === 'heading') {
    const level = wholeNumber(part.level, 1, 'part_level');
    if (level > 9) fail('part_level');
    if (state !== 'read') fail('heading_without_text');
  } else if (part.level !== null) fail('part_level');
  if (kind === 'sheet' && state === 'read') checkLineRuns(part.lineRuns, text, start, end);
  else if (part.lineRuns !== null) fail('sheet_line_runs');
  if (typeof part.hidden !== 'boolean' || (part.hidden && kind !== 'sheet')) fail('part_hidden');
  return part as unknown as Part;
}

function checkLimit(value: unknown): PassedLimit {
  const limit = exactKeys(value, ['name', 'allowed', 'found'], 'limit_shape');
  oneOf(limit.name, LIMIT_NAMES, 'limit_name');
  wholeNumber(limit.allowed, 0, 'limit_shape');
  if (limit.found !== null) wholeNumber(limit.found, 0, 'limit_shape');
  return limit as unknown as PassedLimit;
}

function checkLeftOut(value: unknown): LeftOut {
  if (!isRecord(value)) fail('left_out');
  for (const [kind, count] of Object.entries(value)) {
    oneOf(kind, LEFT_OUT_KINDS, 'left_out');
    wholeNumber(count, 1, 'left_out');
  }
  return value as LeftOut;
}

function checkStated(value: unknown): Stated {
  const stated = exactKeys(value, STATED_KEYS, 'stated');
  for (const key of STATED_KEYS) label(stated[key], 'stated');
  return stated as unknown as Stated;
}

/**
 * Checks an extractor's answer against every rule of ADR-0025 §1, §2, §3 and §8 and returns it typed. Throws BadAnswer
 * with a code; `text_too_long` means the text passed `maxTextChars` (the caller turns that into `too_large`).
 */
export function checkExtraction(value: unknown, limits: Pick<ExtractLimits, 'maxTextChars'>): Extraction {
  const x = exactKeys(value, EXTRACTION_KEYS, 'shape');
  const state = oneOf(x.state, READ_STATES, 'state');
  const reason = x.reason === null ? null : oneOf(x.reason, READ_REASONS, 'reason');
  if ((state === 'not_read') !== (reason !== null)) fail('state_reason');
  const limit = x.limit === null ? null : checkLimit(x.limit);
  if ((reason === 'too_large') !== (limit !== null)) fail('limit');
  if (x.mediaType !== null && (typeof x.mediaType !== 'string' || x.mediaType.length > MAX_MEDIA_TYPE || !MEDIA_TYPE.test(x.mediaType))) {
    fail('media_type');
  }
  if (typeof x.text !== 'string') fail('text');
  const text = x.text;
  if (text.length > limits.maxTextChars) fail('text_too_long');
  if (UNSTORABLE.test(text)) fail('text_unstorable');
  if (!Array.isArray(x.parts)) fail('parts');
  const parts = x.parts.map(part => checkPart(part, text));
  checkLeftOut(x.leftOut);
  checkStated(x.stated);

  // The map in order of start, a heading after the page or slide it lies in; pages, sheets, slides and notes never
  // overlapping one another.
  let spanEnd = 0;
  let previous: Part | null = null;
  const sheetNames = new Set<string>();
  for (const part of parts) {
    if (previous && (part.start < previous.start || (part.start === previous.start && SPAN_KINDS.has(part.kind) && !SPAN_KINDS.has(previous.kind)))) {
      fail('parts_order');
    }
    previous = part;
    if (SPAN_KINDS.has(part.kind)) {
      if (part.start < spanEnd) fail('parts_overlap');
      spanEnd = Math.max(spanEnd, part.end);
    }
    if (part.kind === 'sheet') {
      if (sheetNames.has(part.name!)) fail('sheet_name_twice');
      sheetNames.add(part.name!);
    }
  }

  const read = parts.filter(part => part.state === 'read').length;
  const noText = parts.length - read;
  if (state === 'not_read') {
    if (text !== '') fail('not_read_with_text');
    // A file with no text may list its pages, each with none; any other unread file has no map.
    if (parts.length > 0 && (reason !== 'no_text' || read > 0)) fail('not_read_with_parts');
  } else {
    if (text === '') fail('read_without_text');
    if (state === 'read' && noText > 0) fail('read_with_unread_part');
    if (state === 'read_in_part' && (noText === 0 || read === 0)) fail('read_in_part_parts');
  }
  return x as unknown as Extraction;
}

/** The SHA-256 of a text as UTF-8, in hex: how the answer's header names its text. */
export function textSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The header line of an answer, and its text as UTF-8. */
export function encodeAnswer(extraction: Extraction): { head: string; text: Buffer } {
  const text = Buffer.from(extraction.text, 'utf8');
  const { text: _text, ...rest } = extraction;
  const head = JSON.stringify({
    v: 1, ...rest, textLength: extraction.text.length, textBytes: text.length, textSha256: textSha256(extraction.text),
  });
  return { head: `${head}\n`, text };
}

const NEWLINE = 0x0a;
const HEAD_KEYS = ['v', ...EXTRACTION_KEYS.filter(key => key !== 'text'), 'textLength', 'textBytes', 'textSha256'];

/**
 * Reads an answer as it arrives, holding at most `maxMapBytes` of header and three bytes per allowed character of text
 * (the most UTF-8 needs for one UTF-16 code unit). `push` says `over` as soon as either is passed: the caller stops the
 * child then, and the file is too large to read (`passed` names the limit). It throws BadAnswer for output that is not
 * an answer (more text than the header announced, a header that is not one). `finish` checks what arrived and returns
 * it, or throws BadAnswer.
 */
export class AnswerReader {
  private readonly limits: { maxMapBytes: number; maxTextChars: number };
  private readonly headChunks: Buffer[] = [];
  private headBytes = 0;
  private head: Record<string, unknown> | null = null;
  private readonly textChunks: Buffer[] = [];
  private textBytesSeen = 0;
  private declaredTextBytes = 0;
  /** Which limit was passed, once one was. */
  passed: 'maxMapBytes' | 'maxTextChars' | null = null;

  constructor(limits: { maxMapBytes: number; maxTextChars: number }) {
    this.limits = limits;
  }

  /** Takes the next chunk of the child's output. */
  push(chunk: Buffer): 'more' | 'over' {
    if (this.passed) return 'over';
    let rest = chunk;
    if (!this.head) {
      const newline = rest.indexOf(NEWLINE);
      const take = newline === -1 ? rest.length : newline;
      if (this.headBytes + take > this.limits.maxMapBytes) {
        this.passed = 'maxMapBytes';
        return 'over';
      }
      this.headChunks.push(rest.subarray(0, take));
      this.headBytes += take;
      if (newline === -1) return 'more';
      this.head = this.parseHead();
      if (this.declaredTextBytes > 3 * this.limits.maxTextChars) {
        this.passed = 'maxTextChars';
        return 'over';
      }
      rest = rest.subarray(newline + 1);
    }
    this.textBytesSeen += rest.length;
    if (this.textBytesSeen > this.declaredTextBytes) fail('text_longer_than_declared');
    if (rest.length > 0) this.textChunks.push(rest);
    return 'more';
  }

  private parseHead(): Record<string, unknown> {
    let head: unknown;
    try {
      head = JSON.parse(Buffer.concat(this.headChunks).toString('utf8'));
    } catch {
      throw new BadAnswer('head_not_json');
    }
    this.headChunks.length = 0;
    const checked = exactKeys(head, HEAD_KEYS, 'head_shape');
    if (checked.v !== 1) fail('head_version');
    this.declaredTextBytes = wholeNumber(checked.textBytes, 0, 'head_text_bytes');
    wholeNumber(checked.textLength, 0, 'head_text_length');
    if (typeof checked.textSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(checked.textSha256)) fail('head_text_sha256');
    return checked;
  }

  /** The answer, checked. Call once the child's output has ended and `push` never said `over`. */
  finish(): Extraction {
    if (!this.head) fail('no_head');
    if (this.textBytesSeen !== this.declaredTextBytes) fail('text_shorter_than_declared');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(this.textChunks));
    } catch {
      throw new BadAnswer('text_not_utf8');
    }
    this.textChunks.length = 0;
    const { v: _v, textLength, textBytes: _bytes, textSha256: sha, ...rest } = this.head;
    if (text.length !== textLength) fail('text_length');
    if (textSha256(text) !== sha) fail('text_sha256');
    return checkExtraction({ ...rest, text }, this.limits);
  }
}
