// ADR-0025: what an extractor is. An extractor reads one kind of file that is not text (PDF, Word, PowerPoint, Excel)
// and gives back its text layer, the map of where each page, sheet, slide, notes block or heading sits in that text, and
// a state that says whether the file was read, read in part or not read, and why. It is a pure module: bytes in, an
// Extraction out. It never reads or writes a file, never opens the network, never starts a process, never runs anything
// the file holds and never opens a file nested inside it (§8). It runs only inside the child process that
// run-child.ts starts for one file, under the limits of limits.ts; checkExtraction in answer.ts checks its answer
// twice, in the child before it is sent and in the API after it arrives, and refuses anything this file does not allow.
//
// Writing a new extractor (each one is registered by name in registry.ts):
// - Export an `Extractor`. Its `name` and `version` are stored on every revision it makes, with the exact versions of
//   the libraries it uses (§5). The rules that turn the file into text (order, line and paragraph breaks, cells) are
//   part of the version: any change to the text or the map that the same bytes give needs a higher version.
// - Use only plain, erasable TypeScript (no enums, namespaces or constructor parameter properties) and import only
//   files under apps/api/src/file-reading/ and the packages the extractor names in `libraries`: in development the
//   child loads these files with Node's own type stripping, and it may read nothing else.
// - Return a state for anything you recognise (a password, damage, a passed limit). Throw only for the unexpected: the
//   child turns a thrown RangeError (memory, depth) into `not_read`/`stopped` and anything else into `not_read`/`damaged`.
//   An error's message never leaves the child: it may quote the file.
// - Check the limits that are yours (pages, sheets, rows, cells, slides, unpacked sizes) before the work they bound,
//   and stop with `tooLarge(...)` as soon as one is passed. A text layer is never cut short (§8).
// - Put only text from the file into `text` (§2): no words of POII's own, no markers. Join parts with a blank line
//   ("\n\n"); the separator belongs to no part. Pass every string from the file through `storableText`.
// - The codes (states, reasons, part kinds and states, what was left out) are the ones packages/contracts and the map
//   table use (ADR-0025 §9); a part has the map table's fields.

/** ADR-0025 §1: the file-level state (`readState`; packages/contracts `fileReadStates`). */
export const READ_STATES = ['read', 'read_in_part', 'not_read'] as const;
export type ReadState = (typeof READ_STATES)[number];

/** ADR-0025 §1: why a file was not read (`readReason`); set only, and always, with `not_read`. */
export const READ_REASONS = ['no_text', 'locked', 'damaged', 'too_large', 'type_not_read', 'stopped'] as const;
export type ReadReason = (typeof READ_REASONS)[number];

/** ADR-0025 §3: the kinds of rows in the map. */
export const PART_KINDS = ['page', 'sheet', 'slide', 'notes', 'heading'] as const;
export type PartKind = (typeof PART_KINDS)[number];

/** ADR-0025 §3: a part's own state. A part with no text has an empty range. */
export const PART_STATES = ['read', 'no_text'] as const;
export type PartState = (typeof PART_STATES)[number];

/**
 * ADR-0025 §3, a sheet that was read: where its text lines sit in the grid, as runs. `[row, column, lines]` says that
 * `lines` text lines, one after another, are the consecutive rows `row` to `row + lines - 1`, each starting in column
 * `column`; rows and columns are counted from 1 (column A is 1). A gap between filled rows, or another first column,
 * starts a new run, so a sheet has exactly one way of saying it. Each filled row is one line; its cells, from the first
 * to the last filled one, are separated by a tab, and a tab or a line break inside a cell becomes a space. So the cell
 * under any character is its line's row, and its column is the line's first column plus the tabs before it on that
 * line. The same shape as the map table's `line_runs`.
 */
export type SheetLineRun = readonly [row: number, column: number, lines: number];

/** The longest name a part may carry, in UTF-16 code units; an extractor cuts a longer sheet name or heading. */
export const MAX_PART_NAME = 500;

/**
 * One row of the map (ADR-0025 §3), the same fields as the map table. Offsets are UTF-16 code units of
 * `Extraction.text`, `[start, end)`, as every locator's are.
 *
 * - The map is in order of `start`; a heading comes after the page or slide it lies in.
 * - Pages, sheets, slides and notes never overlap one another. Notes follow their slide.
 * - A heading always holds text (its own words); it lies inside a page or slide, or, in a Word file, on its own.
 */
export interface Part {
  kind: PartKind;
  /**
   * Counted from 1, as the file counts them: a page's or slide's number; a sheet's place in the workbook; for notes,
   * their slide's number; for a heading, the number of its own paragraph (paragraphs are the text's blocks between
   * blank lines).
   */
  number: number;
  /** A sheet's name (unique in the file) or a heading's words, 1 to MAX_PART_NAME characters; null for other kinds. */
  name: string | null;
  /** A heading's level, 1 to 9; null for the other kinds. */
  level: number | null;
  start: number;
  end: number;
  state: PartState;
  /** A sheet that was read: where its lines sit in the grid. Null on every other part, an empty sheet included. */
  lineRuns: SheetLineRun[] | null;
  /** A sheet the workbook hides: read like any other and labelled "hidden sheet" (ADR-0025 §1). */
  hidden: boolean;
}

/**
 * ADR-0025 §1 and §8: what a file holds that POII did not read or open, so the file can say so ("This file holds
 * macros. POII never runs them."; "3 embedded files, not opened"). The codes are packages/contracts `fileLeftOutKinds`,
 * and one more that the contract does not have yet: `linked_content`, content the file names from outside itself and
 * would fetch to show (a remote template, a linked picture, data linked from another workbook), which §8 says is never
 * fetched and §12 test 11 says the file must report. The contract must gain the same code before an extractor's
 * answer with it is stored (ADR-0025 §11 PR 4).
 */
export const LEFT_OUT_KINDS = [
  'pictures', 'charts', 'embedded_files', 'macros', 'headers_footers', 'tracked_deletions', 'form_fields', 'linked_content',
] as const;
export type LeftOutKind = (typeof LEFT_OUT_KINDS)[number];

/** How many of each kind the file holds; a kind it holds none of is left out. */
export type LeftOut = Partial<Record<LeftOutKind, number>>;

/**
 * What the file states about itself, when it does (ADR-0025 §2): kept as data under "Technical details", never the
 * title by itself, never instructions. Each at most MAX_PART_NAME characters. Dates as ISO 8601 strings when the
 * file's own value can be read as one.
 */
export interface Stated {
  title: string | null;
  author: string | null;
  created: string | null;
  modified: string | null;
}

/** The limits an extractor keeps itself (ADR-0025 §8). The child's own limits (time, memory, input) are in limits.ts. */
export interface ExtractLimits {
  /** The text layer, in UTF-16 code units: 20,000,000 (today's limit for any source). */
  maxTextChars: number;
  /** A PDF that is read: its size in bytes. */
  maxPdfBytes: number;
  /** A PDF that is read: its pages. */
  maxPdfPages: number;
  /** An office file that is read: its size as stored, in bytes. */
  maxOfficeBytes: number;
  /** An office file: its entries (files in the ZIP). */
  maxOfficeEntries: number;
  /** An office file: one part, unpacked, in bytes. */
  maxOfficePartBytes: number;
  /** An office file: every part it opens, unpacked, together, in bytes. */
  maxOfficeUnpackedBytes: number;
  /** A workbook: its sheets. */
  maxSheets: number;
  /** A workbook: its filled rows, all sheets together. */
  maxRows: number;
  /** A workbook: its filled cells, all sheets together. */
  maxCells: number;
  /** A presentation: its slides. */
  maxSlides: number;
}

/** The name of a limit, as `too_large` names it: an extractor's own, or one the child or the job holds. */
export type LimitName = keyof ExtractLimits | 'maxInputBytes' | 'maxMapBytes';

/** ADR-0025 §1, `too_large`: which limit was passed, what it allows, and the file's own figure when it is known. */
export interface PassedLimit {
  name: LimitName;
  allowed: number;
  found: number | null;
}

/** What an extractor gives back for one file. */
export interface Extraction {
  state: ReadState;
  /** Set exactly when `state` is `not_read`. */
  reason: ReadReason | null;
  /** Set exactly when `reason` is `too_large`. */
  limit: PassedLimit | null;
  /**
   * The file's type as recognised from its content (ADR-0025 §1), for example `application/pdf` or
   * `application/vnd.openxmlformats-officedocument.wordprocessingml.document`; null when it could not be recognised.
   */
  mediaType: string | null;
  /** The text layer: only text from the file, parts joined by a blank line. Empty when the file was not read. */
  text: string;
  /** The map. Empty for a file that was not read, except `no_text`, which may list its pages, each with no text. */
  parts: Part[];
  /** What the file holds that POII did not read or open. */
  leftOut: LeftOut;
  stated: Stated;
}

/** ADR-0025 §5: who made a text layer. Stored on every revision it makes. */
export interface ExtractorInfo {
  /** For example `poii.pdf-text`. Lower case, dots and dashes. */
  name: string;
  /** Raised whenever the same bytes would give another text or map. */
  version: number;
  /** The exact versions of the libraries it uses, for example `{ "pdfjs-dist": "6.5.438" }`. */
  libraries: Readonly<Record<string, string>>;
}

export interface Extractor extends ExtractorInfo {
  /** The types it reads, as `Extraction.mediaType` names them. */
  mediaTypes: readonly string[];
  /**
   * Reads one file. `bytes` is the whole original and stays the caller's: never changed, never kept. The same bytes and
   * the same version give the same Extraction, character for character (§5).
   */
  extract(bytes: Uint8Array, limits: ExtractLimits): Promise<Extraction>;
}

export const NOTHING_STATED: Stated = Object.freeze({ title: null, author: null, created: null, modified: null });

/** A file that was not read, for a reason other than `too_large` (use `tooLarge`). */
export function notRead(
  reason: Exclude<ReadReason, 'too_large'>,
  extra: { mediaType?: string | null; parts?: Part[]; leftOut?: LeftOut; stated?: Stated } = {},
): Extraction {
  return {
    state: 'not_read', reason, limit: null, mediaType: extra.mediaType ?? null, text: '', parts: extra.parts ?? [],
    leftOut: extra.leftOut ?? {}, stated: extra.stated ?? NOTHING_STATED,
  };
}

/** A file that passed a limit: not read at all, never cut short (ADR-0025 §8). */
export function tooLarge(limit: PassedLimit, extra: { mediaType?: string | null; leftOut?: LeftOut; stated?: Stated } = {}): Extraction {
  return {
    state: 'not_read', reason: 'too_large', limit, mediaType: extra.mediaType ?? null, text: '', parts: [],
    leftOut: extra.leftOut ?? {}, stated: extra.stated ?? NOTHING_STATED,
  };
}

/**
 * Text from a file, made storable: a lone surrogate becomes U+FFFD (the text is stored as UTF-8, and offsets must
 * survive that), and so does a NUL character (a revision's text may not hold one). Nothing else is changed. Pass every
 * string from the file through this before it goes into `text`, a part's `name` or `stated`.
 */
export function storableText(s: string): string {
  return s.replace(UNSTORABLE, '�');
}

/** A NUL, a high surrogate not followed by a low one, or a low surrogate not preceded by a high one. */
const UNSTORABLE =/\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
