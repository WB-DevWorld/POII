// ADR-0025 §3 and §4: a sheet's cells, worked out from its text and its line runs. Pure. The Reader draws a sheet as
// a table from `sheetTable` (each cell a range of the text layer, so selecting cells gives character offsets like any
// other selection), and the place of a passage on a sheet comes from `cellAt` ("sheet Prices, B2:D9").
//
// The rule the Excel extractor writes by (extractor.ts, SheetLineRun): each filled row is one line of the sheet's
// text; its cells, from the first to the last filled one, are separated by a tab. So the cell under a character is its
// line's row, and its column is the line's first column plus the tabs before it on that line.
import type { Part } from './extractor.js';

/** The last column Excel allows (XFD) and its last row. */
export const MAX_COLUMN = 16_384;
export const MAX_ROW = 1_048_576;

/** A column's letters: 1 is A, 27 is AA, 16384 is XFD. */
export function columnName(column: number): string {
  let name = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** A cell's reference, "B2". */
export const cellRef = (column: number, row: number) => `${columnName(column)}${row}`;

/** A reference such as "B2" as [column, row]; null when it is not one Excel allows. */
export function parseCellRef(ref: string): [column: number, row: number] | null {
  const m = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!m) return null;
  let column = 0;
  for (const ch of m[1]!) column = column * 26 + (ch.charCodeAt(0) - 64);
  const row = Number(m[2]);
  return column <= MAX_COLUMN && row <= MAX_ROW ? [column, row] : null;
}

export interface Cell {
  column: number;
  row: number;
}

/**
 * The cell under the character at `at` of a sheet part that was read; null when `at` is outside the part or on a line
 * break between rows.
 */
export function cellAt(text: string, part: Part, at: number): Cell | null {
  if (part.kind !== 'sheet' || !part.lineRuns || at < part.start || at >= part.end || text[at] === '\n') return null;
  let line = 0;
  let lineStart = part.start;
  for (let i = text.indexOf('\n', part.start); i !== -1 && i < at; i = text.indexOf('\n', i + 1)) {
    line++;
    lineStart = i + 1;
  }
  let tabs = 0;
  for (let i = lineStart; i < at; i++) if (text.charCodeAt(i) === 9) tabs++;
  let before = 0;
  for (const [row, column, lines] of part.lineRuns) {
    if (line < before + lines) return { row: row + (line - before), column: column + tabs };
    before += lines;
  }
  return null;
}

/** "B2:D9" for the rectangle with these two cells at its corners, in either order; "B2" for one cell. */
export function rangeOf(a: Cell, b: Cell): string {
  const top = cellRef(Math.min(a.column, b.column), Math.min(a.row, b.row));
  const bottom = cellRef(Math.max(a.column, b.column), Math.max(a.row, b.row));
  return top === bottom ? top : `${top}:${bottom}`;
}

export interface TableCell {
  column: number;
  /** "B2". */
  ref: string;
  /** The cell's text in the text layer, `[start, end)`; empty for an empty cell between two filled ones. */
  start: number;
  end: number;
}

export interface TableRow {
  row: number;
  cells: TableCell[];
}

export interface SheetTable {
  /** The leftmost and rightmost columns with a cell; 0 for a sheet with no text. */
  firstColumn: number;
  lastColumn: number;
  /** The filled rows, in order. A row that is not listed is empty, as are columns outside a row's cells. */
  rows: TableRow[];
}

/** A sheet part as a table of text ranges. */
export function sheetTable(text: string, part: Part): SheetTable {
  const rows: TableRow[] = [];
  let firstColumn = 0;
  let lastColumn = 0;
  if (part.kind !== 'sheet' || !part.lineRuns) return { firstColumn, lastColumn, rows };
  let at = part.start;
  for (const [firstRow, column, lines] of part.lineRuns) {
    for (let n = 0; n < lines; n++) {
      const newline = text.indexOf('\n', at);
      const lineEnd = newline === -1 || newline > part.end ? part.end : newline;
      const cells: TableCell[] = [];
      let start = at;
      for (let c = column; ; c++) {
        const tab = text.indexOf('\t', start);
        const end = tab === -1 || tab > lineEnd ? lineEnd : tab;
        cells.push({ column: c, ref: cellRef(c, firstRow + n), start, end });
        if (end === lineEnd) break;
        start = end + 1;
      }
      const last = cells[cells.length - 1]!.column;
      firstColumn = firstColumn === 0 ? column : Math.min(firstColumn, column);
      lastColumn = Math.max(lastColumn, last);
      rows.push({ row: firstRow + n, cells });
      at = lineEnd + 1;
    }
  }
  return { firstColumn, lastColumn, rows };
}
