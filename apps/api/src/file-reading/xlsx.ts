// ADR-0025 PR 7: the Excel extractor (.xlsx, .xlsm, and the templates). Bytes in; text layer, map with each sheet's
// line runs, and state out. Its name, version and libraries are XLSX_EXTRACTOR in office-info.ts.
//
// The rules of version 1 (part of the version: changing any of them changes the text or the map, ADR-0025 §5):
// - Sheets in the workbook's order, each a `sheet` part numbered 1, 2, 3 … in that order, with its name; a hidden or
//   very hidden sheet is read like any other and marked hidden. Sheets are separated by a blank line.
// - Each filled row is one line; its cells, from the first to the last filled one, are separated by a tab, an empty
//   cell between them giving an empty field. Rows are separated by a line break. A tab or a line break inside a cell
//   becomes a space. The map gives each line its row and first column (ADR-0025 §3), so every character has a cell.
// - A cell is filled when its value, as read, is not empty. The value is the one the file stored: a formula is never
//   worked out, and a formula with no stored value (none, or an empty one that is not text) reads "[not calculated]"
//   (ADR-0025 §1). Text cells (shared or
//   inline, without their phonetic guides) as written; booleans as TRUE or FALSE; errors as stored ("#DIV/0!");
//   numbers as stored ("4.5", not "€4.50"). A number whose cell has a date format (the built-in formats 14 to 17 and
//   22, or a format of the file's own with a day or a year in it) is an ISO date, "2026-03-01", or date and time,
//   "2026-03-01T12:00:00", in the workbook's date system (1900 or 1904); one that is no date stays as stored.
// - A chart sheet, a dialog sheet or a macro sheet is a sheet with no text: it is never opened.
// - A sheet with no filled cell is a part with an empty range and the state `no_text`, so the file reads "Read in part".
// - Not read: comments and notes on cells, headers and footers (counted), pictures, charts, embedded files, defined
//   names, data validation lists, and the formulas themselves.
// - Limits (ADR-0025 §8): sheets in the workbook, filled rows and filled cells in all sheets together, and the text,
//   with the shared strings counted against the text limit as they are read.
import type { Part, SheetLineRun } from './extractor.js';
import { MAX_PART_NAME } from './extractor.js';
import type { OfficePackage, OfficeRead } from './office-package.js';
import { MAX_COLUMN, MAX_ROW, parseCellRef } from './sheet-table.js';
import { cleanText, oneLine, TextLayer } from './text-layer.js';
import { damaged, passed } from './unreadable.js';
import { attr, is, NS } from './xml-stream.js';

/** What a formula with no stored value reads (ADR-0025 §1). */
export const NOT_CALCULATED = '[not calculated]';

/** More cell formats than Excel allows (64,000) means the file is not one Excel wrote or could open. */
const MAX_STYLES = 65_536;

/** The sheet kinds of a workbook, by relationship type: only worksheets hold cells that are read. */
const SHEET_TYPES = new Set(['worksheet', 'chartsheet', 'dialogsheet', 'xlMacrosheet', 'xlIntlMacrosheet']);

interface SheetEntry {
  name: string;
  hidden: boolean;
  /** The worksheet part; null for a chart, dialog or macro sheet. */
  part: string | null;
}

/** ST_Xstring escapes: "_x000D_" is a carriage return, "_x005F_" an underscore that starts what looks like one. */
const decodeEscapes = (text: string) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** A cell's text as one line of the layer. */
const cellText = (value: string) => oneLine(cleanText(decodeEscapes(value)));

const isTrue = (value: string | undefined) => value === '1' || value === 'true';

async function workbookSheets(pkg: OfficePackage): Promise<{ sheets: SheetEntry[]; date1904: boolean }> {
  const limit = pkg.extractLimits.maxSheets;
  const found: Array<{ name: string; hidden: boolean; id: string }> = [];
  let count = 0;
  let date1904 = false;
  await pkg.read(pkg.mainPart, {
    open: (el, path) => {
      if (path.length === 2 && is(el, NS.sheet, 'workbookPr')) date1904 = isTrue(attr(el, 'date1904'));
      if (path.length !== 3 || !is(el, NS.sheet, 'sheet') || !is(path[1], NS.sheet, 'sheets')) return;
      // Counted past the limit without being kept, so the file's own figure can be named.
      if (++count > limit) return;
      const state = attr(el, 'state');
      found.push({ name: attr(el, 'name') ?? '', hidden: state === 'hidden' || state === 'veryHidden', id: attr(el, 'id', NS.rel) ?? '' });
    },
  });
  if (count > limit) throw passed('maxSheets', limit, count);

  const rels = await pkg.relationships(pkg.mainPart);
  const names = new Set<string>();
  const sheets: SheetEntry[] = [];
  for (const sheet of found) {
    const name = oneLine(cleanText(sheet.name));
    // Excel's names are 1 to 31 characters and unique in the workbook; the map needs both.
    if (name.trim() === '' || name.length > MAX_PART_NAME || names.has(name)) throw damaged();
    names.add(name);
    const rel = rels.find(r => r.id === sheet.id);
    if (!rel?.target || !pkg.has(rel.target) || !SHEET_TYPES.has(rel.type)) throw damaged();
    sheets.push({ name, hidden: sheet.hidden, part: rel.type === 'worksheet' ? rel.target : null });
  }
  return { sheets, date1904 };
}

/** The shared strings, in order and as written (escapes are decoded with the cell), counted against the text limit. */
async function sharedStrings(pkg: OfficePackage): Promise<string[]> {
  const part = await pkg.related(pkg.mainPart, 'sharedStrings');
  if (!part) return [];
  const { maxTextChars, maxCells } = pkg.extractLimits;
  const strings: string[] = [];
  let current: string[] | null = null;
  let chars = 0;
  await pkg.read(part, {
    open: (el, path) => {
      if (path.length === 2 && is(el, NS.sheet, 'si')) {
        // More strings than cells could ever use them.
        if (strings.length >= maxCells) throw passed('maxCells', maxCells, null);
        current = [];
      }
    },
    close: (el, path) => {
      if (path.length === 2 && is(el, NS.sheet, 'si') && current) {
        strings.push(current.join(''));
        current = null;
      }
    },
    text: (text, path) => {
      const el = path[path.length - 1]!;
      // si > t, or si > r > t; never si > rPh > t (a phonetic guide).
      if (!current || !is(el, NS.sheet, 't') || !(path.length === 3 || (path.length === 4 && is(path[2], NS.sheet, 'r')))) return;
      chars += text.length;
      if (chars > maxTextChars) throw passed('maxTextChars', maxTextChars, null);
      current.push(text);
    },
  });
  return strings;
}

/** Built-in number formats that are dates (ECMA-376 Part 1 §18.8.30). */
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 22]);

/** Whether a format code shows a date: a day or a year outside quoted text, escapes and [brackets]. */
export function isDateFormat(code: string): boolean {
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/[_*]./g, '').replace(/\[[^\]]*\]/g, '');
  return /[dy]/i.test(bare);
}

/** For each cell style (the `s` of a cell), whether its number format is a date. */
async function dateStyles(pkg: OfficePackage): Promise<boolean[]> {
  const part = await pkg.related(pkg.mainPart, 'styles');
  if (!part) return [];
  const custom = new Map<number, boolean>();
  const formats: number[] = [];
  await pkg.read(part, {
    open: (el, path) => {
      if (path.length === 3 && is(el, NS.sheet, 'numFmt') && is(path[1], NS.sheet, 'numFmts')) {
        if (custom.size >= MAX_STYLES) throw damaged();
        custom.set(Number(attr(el, 'numFmtId')), isDateFormat(attr(el, 'formatCode') ?? ''));
      } else if (path.length === 3 && is(el, NS.sheet, 'xf') && is(path[1], NS.sheet, 'cellXfs')) {
        if (formats.length >= MAX_STYLES) throw damaged();
        formats.push(Number(attr(el, 'numFmtId') ?? '0'));
      }
    },
  });
  return formats.map(id => custom.get(id) ?? BUILT_IN_DATES.has(id));
}

const DAY_SECONDS = 86_400;
const LAST_DATE = Date.UTC(9999, 11, 31, 23, 59, 59);
const NUMBER = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/**
 * A stored number as an ISO date in the workbook's date system; null when it is no date. In the 1900 system day 1 is
 * 1900-01-01 and day 60 is the 29 February 1900 that never was (Excel keeps Lotus 1-2-3's mistake), so day 61 is
 * 1900-03-01; in the 1904 system day 0 is 1904-01-01.
 */
export function serialDate(stored: string, date1904: boolean): string | null {
  if (!NUMBER.test(stored)) return null;
  const serial = Number(stored);
  if (!Number.isFinite(serial)) return null;
  let base: number;
  if (date1904) {
    if (serial < 0) return null;
    base = Date.UTC(1904, 0, 1);
  } else {
    if (serial < 1 || (serial >= 60 && serial < 61)) return null;
    base = serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  }
  const seconds = Math.round(serial * DAY_SECONDS);
  const ms = base + seconds * 1000;
  if (ms > LAST_DATE) return null;
  const iso = new Date(ms).toISOString();
  return seconds % DAY_SECONDS === 0 ? iso.slice(0, 10) : iso.slice(0, 19);
}

interface ReadCounts {
  rows: number;
  cells: number;
  headersFooters: number;
}

interface CellState {
  column: number;
  type: string;
  style: number;
  formula: boolean;
  /** The value element was there (an empty one is a value too: a formula's empty text). */
  valueSeen: boolean;
  value: string[];
  inline: string[];
}

/** Reads one worksheet into the layer: its lines, and the runs that place them in the grid. */
async function readWorksheet(
  pkg: OfficePackage,
  part: string,
  layer: TextLayer,
  strings: readonly string[],
  dates: readonly boolean[],
  date1904: boolean,
  counts: ReadCounts,
): Promise<{ start: number; end: number; lineRuns: SheetLineRun[] | null }> {
  const { maxRows, maxCells, maxTextChars } = pkg.extractLimits;
  const runs: Array<[number, number, number]> = [];
  let start = -1;
  let end = -1;
  let row = 0;
  /** The row before this one, and whether this row's number was guessed (a row element written without it). */
  let rowBefore = 0;
  let rowGuessed = false;
  /** The last column of the row so far, filled or not: cells come in order, left to right. */
  let lastColumn = 0;
  let rowCells: Array<[number, string]> = [];
  let cell: CellState | null = null;
  let cellChars = 0;
  let headerFooterText = false;

  const valueOf = (c: CellState): string => {
    const stored = c.value.join('');
    if (c.type === 'inlineStr') return c.inline.length ? c.inline.join('') : stored;
    // Some programs write a formula they have not worked out with an empty value element (openpyxl does). Only a formula
    // whose result is text (`str`) can have an empty result; for every other type an empty value is no value.
    if (c.formula && (!c.valueSeen || (stored === '' && c.type !== 'str'))) return NOT_CALCULATED;
    switch (c.type) {
      case 's': {
        if (!c.valueSeen) return '';
        const text = /^\d{1,15}$/.test(stored) ? strings[Number(stored)] : undefined;
        if (text === undefined) throw damaged();
        return text;
      }
      case 'b':
        return stored === '1' ? 'TRUE' : stored === '0' ? 'FALSE' : stored;
      case 'n':
        return (dates[c.style] && serialDate(stored, date1904)) || stored;
      case 'str':
      case 'e':
      case 'd':
        return stored;
      default:
        throw damaged();
    }
  };

  const endRow = () => {
    if (rowCells.length === 0) return;
    if (++counts.rows > maxRows) throw passed('maxRows', maxRows, null);
    const first = rowCells[0]![0];
    let line = rowCells[0]![1];
    for (let i = 1; i < rowCells.length; i++) line += '\t'.repeat(rowCells[i]![0] - rowCells[i - 1]![0]) + rowCells[i]![1];
    const [s, e] = layer.push(line, start === -1 ? '\n\n' : '\n');
    if (start === -1) start = s;
    end = e;
    const last = runs[runs.length - 1];
    if (last && last[0] + last[2] === row && last[1] === first) last[2]++;
    else runs.push([row, first, 1]);
    rowCells = [];
  };

  await pkg.read(part, {
    open: (el, path) => {
      const depth = path.length;
      if (depth === 3 && is(el, NS.sheet, 'row') && is(path[1], NS.sheet, 'sheetData')) {
        // A row written without its number takes it from its first cell's reference, or else follows the one before;
        // rows come in order, top to bottom.
        const r = attr(el, 'r');
        const next = r === undefined ? row + 1 : Number(r);
        if (!Number.isSafeInteger(next) || next <= row || next > MAX_ROW) throw damaged();
        rowBefore = row;
        rowGuessed = r === undefined;
        row = next;
        lastColumn = 0;
      } else if (depth === 4 && is(el, NS.sheet, 'c') && is(path[2], NS.sheet, 'row') && is(path[1], NS.sheet, 'sheetData')) {
        const r = attr(el, 'r');
        let column = lastColumn + 1;
        if (r !== undefined) {
          const ref = parseCellRef(r);
          if (ref && ref[1] !== row && rowGuessed && lastColumn === 0 && ref[1] > rowBefore) row = ref[1];
          if (!ref || ref[1] !== row) throw damaged();
          column = ref[0];
        }
        if (column > MAX_COLUMN || column <= lastColumn) throw damaged();
        lastColumn = column;
        cell = { column, type: attr(el, 't') ?? 'n', style: Number(attr(el, 's') ?? '0'), formula: false, valueSeen: false, value: [], inline: [] };
        cellChars = 0;
      } else if (depth === 5 && cell && is(path[3], NS.sheet, 'c')) {
        if (is(el, NS.sheet, 'f')) cell.formula = true;
        else if (is(el, NS.sheet, 'v')) cell.valueSeen = true;
      } else if (depth === 3 && is(path[1], NS.sheet, 'headerFooter')) {
        headerFooterText = false;
      }
    },
    close: (el, path) => {
      const depth = path.length;
      if (depth === 4 && cell && is(el, NS.sheet, 'c')) {
        const text = cellText(valueOf(cell));
        const column = cell.column;
        cell = null;
        if (text === '') return;
        if (++counts.cells > maxCells) throw passed('maxCells', maxCells, null);
        rowCells.push([column, text]);
      } else if (depth === 3 && is(el, NS.sheet, 'row')) {
        endRow();
      } else if (depth === 3 && is(path[1], NS.sheet, 'headerFooter') && headerFooterText) {
        counts.headersFooters++;
      }
    },
    text: (text, path) => {
      const depth = path.length;
      if (cell && depth >= 5 && is(path[3], NS.sheet, 'c')) {
        const el = path[depth - 1]!;
        let kept: string[] | null = null;
        if (depth === 5 && is(el, NS.sheet, 'v')) kept = cell.value;
        // c > is > t, or c > is > r > t; never c > is > rPh > t.
        else if (is(path[4], NS.sheet, 'is') && is(el, NS.sheet, 't') && (depth === 6 || (depth === 7 && is(path[5], NS.sheet, 'r')))) kept = cell.inline;
        if (!kept) return;
        cellChars += text.length;
        if (cellChars > maxTextChars) throw passed('maxTextChars', maxTextChars, null);
        kept.push(text);
      } else if (depth === 3 && is(path[1], NS.sheet, 'headerFooter') && text.trim() !== '') {
        headerFooterText = true;
      }
    },
  });
  if (start === -1) return { start: layer.length, end: layer.length, lineRuns: null };
  return { start, end, lineRuns: runs.map(([r, c, n]) => [r, c, n] as const) };
}

/** Reads the workbook in an opened package. */
export async function readXlsx(pkg: OfficePackage): Promise<OfficeRead> {
  const { sheets, date1904 } = await workbookSheets(pkg);
  const strings = await sharedStrings(pkg);
  const dates = await dateStyles(pkg);
  const layer = new TextLayer(pkg.extractLimits.maxTextChars);
  const counts: ReadCounts = { rows: 0, cells: 0, headersFooters: 0 };
  const parts: Part[] = [];
  for (const [index, sheet] of sheets.entries()) {
    const read = sheet.part ? await readWorksheet(pkg, sheet.part, layer, strings, dates, date1904, counts) : null;
    const lineRuns = read?.lineRuns ?? null;
    const start = lineRuns ? read!.start : layer.length;
    const end = lineRuns ? read!.end : layer.length;
    parts.push({ kind: 'sheet', number: index + 1, name: sheet.name, level: null, start, end, state: lineRuns ? 'read' : 'no_text', lineRuns, hidden: sheet.hidden });
  }
  return { text: layer.text(), parts, counts: { headersFooters: counts.headersFooters } };
}
