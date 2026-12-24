// ADR-0025 §4: the text of a file that is not text, page by page of the Reader: each page, sheet and slide under its own
// heading, whole parts while they fit. Pure; shared by the API, which sends one page at a time, and the web app.
import type { FilePartKind } from '../vocabulary.js';
import type { ReadingBlock, ReadingLayout, ReadingPart } from '../api.js';
import { readingPages, type PagePart, type ReadingPage } from './pages.js';

/** Pages, sheets, slides and notes: every part of a map but a heading. */
const isBlock = (p: ReadingPart) => p.kind !== 'heading';

/** "3", "3 and 5", "3, 5 and 7 to 9": numbers in order, runs of three or more as "from to". At most `most` groups. */
export function numbersWords(numbers: readonly number[], most = 12): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const groups: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    if (j - i >= 2) groups.push(`${sorted[i]} to ${sorted[j]}`);
    else for (let k = i; k <= j; k++) groups.push(String(sorted[k]));
    i = j + 1;
  }
  const shown = groups.length > most ? [...groups.slice(0, most), `${groups.length - most} more`] : groups;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : (shown[0] ?? '');
}

/** A name from a file on one line: control characters and line breaks become a space. */
export const oneLine = (name: string) => name.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();

/** Column 1 is A, 26 is Z, 27 is AA; at most XFD (16,384), as a sheet names them. */
export function columnName(column: number): string {
  let name = '';
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** How a kind of part is named in the plural, and in a sentence. */
export const PART_WORDS: Record<FilePartKind, { one: string; many: string }> = {
  page: { one: 'page', many: 'pages' },
  sheet: { one: 'sheet', many: 'sheets' },
  slide: { one: 'slide', many: 'slides' },
  notes: { one: 'slide’s notes', many: 'slides’ notes' },
  heading: { one: 'heading', many: 'headings' },
};

/** The main kind of part of a file: pages, sheets or slides; null for a file read by paragraphs (Word) or with none. */
export function mainPartKind(parts: readonly ReadingPart[]): 'page' | 'sheet' | 'slide' | null {
  const kind = parts.find(p => p.kind === 'page' || p.kind === 'sheet' || p.kind === 'slide')?.kind;
  return kind === 'page' || kind === 'sheet' || kind === 'slide' ? kind : null;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Pages 3 and 7 to 9", "Slide 4", the sheets "Notes" and "Chart": the parts with no text, named. */
function partsNamed(parts: readonly ReadingPart[]): string {
  const kind = parts[0]!.kind;
  const many = parts.length > 1;
  if (kind === 'sheet') {
    const names = parts.map(p => `“${oneLine(p.name ?? `Sheet ${p.number}`)}”`);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]!;
    return `${many ? 'The sheets' : 'The sheet'} ${list}`;
  }
  if (kind === 'notes') return `The notes of ${many ? 'slides' : 'slide'} ${numbersWords(parts.map(p => p.number))}`;
  const w = PART_WORDS[kind];
  return `${capital(many ? w.many : w.one)} ${numbersWords(parts.map(p => p.number))}`;
}

/** The parts of a file with no text: how many, and named, one entry a kind ("Pages 3 and 7 to 9"). */
export type NoTextNamed = { count: number; words: string[] };
export function noTextNamed(parts: readonly ReadingPart[]): NoTextNamed {
  const empty = parts.filter(p => p.state === 'no_text' && p.kind !== 'heading');
  const kinds = [...new Set(empty.map(p => p.kind))];
  return { count: empty.length, words: kinds.map(k => partsNamed(empty.filter(p => p.kind === k))) };
}

/** The heading a part is shown under: "Page 4 of 20", "Pages 3 to 9 of 20", "Sheet: Prices", "Slide 7, notes". */
export function partHeading(parts: readonly ReadingPart[], first: ReadingPart, last: ReadingPart = first): string {
  const pages = parts.filter(p => p.kind === 'page').length;
  const range = first.number === last.number ? `${first.number}` : `${first.number} to ${last.number}`;
  switch (first.kind) {
    case 'page':
      return `${first === last ? 'Page' : 'Pages'} ${range} of ${pages}`;
    case 'sheet':
      return `Sheet: ${oneLine(first.name ?? String(first.number))}${first.hidden ? ' (hidden sheet)' : ''}`;
    case 'slide':
      return `${first === last ? 'Slide' : 'Slides'} ${range}`;
    case 'notes':
      return `${first === last ? 'Slide' : 'Slides'} ${range}, notes`;
    case 'heading':
      return oneLine(first.name ?? '');
  }
}

/** A sheet's cell: its column, and its text as a range of the text layer (empty between two filled cells). */
export type SheetCell = { column: number; start: number; end: number };
/** A filled row of a sheet: its row number, and the block (its text line) the Reader's layout has for it. */
export type SheetRow = { row: number; at: number; cells: SheetCell[] };

/** How the Reader lays out a file's text, and which blocks each part holds. */
export type FileLayout = {
  layout: ReadingLayout;
  /** Pages, sheets or slides: read a part at a time under their headings. False for a Word file, read by paragraphs. */
  paged: boolean;
  /** For each part, the indices of its blocks in `layout.blocks` (none for a part with no text). */
  blocksOf: number[][];
  /** For each read sheet, its rows (one block each). */
  rowsOf: Map<number, SheetRow[]>;
};

/** Paragraphs of [from, to): runs of non-blank lines, one range per line (a carriage return is not shown). */
function paragraphs(text: string, from: number, to: number): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  let ranges: Array<[number, number]> = [];
  const close = () => {
    if (ranges.length) blocks.push({ type: 'paragraph', start: ranges[0]![0], end: ranges[ranges.length - 1]![1], ranges });
    ranges = [];
  };
  for (let start = from; start <= to; ) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 || nl > to ? to : nl;
    const shownEnd = end > start && text[end - 1] === '\r' ? end - 1 : end;
    if (text.slice(start, shownEnd).trim()) ranges.push([start, shownEnd]);
    else close();
    if (end >= to) break;
    start = end + 1;
  }
  close();
  return blocks;
}

/** A read sheet's rows: each filled row one line of its text, cells separated by tabs (ADR-0025 §3). */
function sheetRows(text: string, part: ReadingPart, firstBlock: number): { rows: SheetRow[]; blocks: ReadingBlock[] } {
  const rows: SheetRow[] = [];
  const blocks: ReadingBlock[] = [];
  let at = part.startChar;
  for (const [firstRow, column, lines] of part.lineRuns ?? []) {
    for (let n = 0; n < lines && at <= part.endChar; n++) {
      const newline = text.indexOf('\n', at);
      const lineEnd = newline === -1 || newline > part.endChar ? part.endChar : newline;
      const cells: SheetCell[] = [];
      for (let c = column, start = at; ; c++) {
        const tab = text.indexOf('\t', start);
        const end = tab === -1 || tab > lineEnd ? lineEnd : tab;
        cells.push({ column: c, start, end });
        if (end === lineEnd) break;
        start = end + 1;
      }
      rows.push({ row: firstRow + n, at: firstBlock + blocks.length, cells });
      blocks.push({ type: 'paragraph', start: at, end: lineEnd, ranges: [[at, lineEnd]] });
      at = lineEnd + 1;
    }
  }
  return { rows, blocks };
}

/**
 * The Reader's layout of a file's text from its map, grouped by part: a "# " line of a PDF's text is text, not a
 * heading. Each page, slide or notes block is its paragraphs; each row of a read sheet is a block; a Word file is its
 * paragraphs, a heading of the map shown as a heading at its level. Every block lies in one part, and every offset is
 * the text's own. The blocks are the API's own for a file (apps/api/src/domain/reading-layout.ts, `ReadingView.layout`,
 * which the offline copy and a share link draw); test/file-parts.test.ts pins that the two are the same.
 */
export function fileLayout(parts: readonly ReadingPart[], text: string): FileLayout {
  const blocks: ReadingBlock[] = [];
  const blocksOf: number[][] = parts.map(() => []);
  const rowsOf = new Map<number, SheetRow[]>();
  const paged = parts.some(isBlock);
  if (paged) {
    parts.forEach((part, i) => {
      if (part.kind === 'heading' || part.state !== 'read' || part.endChar <= part.startChar) return;
      if (part.kind === 'sheet' && part.lineRuns) {
        const { rows, blocks: rowBlocks } = sheetRows(text, part, blocks.length);
        rowsOf.set(i, rows);
        for (const b of rowBlocks) blocksOf[i]!.push(blocks.push(b) - 1);
        return;
      }
      for (const b of paragraphs(text, part.startChar, part.endChar)) blocksOf[i]!.push(blocks.push(b) - 1);
    });
  } else {
    // Headings are their own paragraphs, in text order, so one pass over both finds each.
    const headings = parts.filter(p => p.kind === 'heading' && p.endChar > p.startChar);
    let k = 0;
    for (const b of paragraphs(text, 0, text.length)) {
      while (k < headings.length && headings[k]!.endChar < b.end) k++;
      const heading = headings[k] && headings[k]!.startChar <= b.start ? headings[k] : undefined;
      blocks.push(heading ? { type: 'heading', level: Math.min(6, heading.level ?? 1), start: b.start, end: b.end, ranges: b.ranges } : b);
    }
  }
  return { layout: { kind: 'document', format: 'plain', blocks }, paged, blocksOf, rowsOf };
}

/** One part shown on a reader's page under its heading, or a run of parts with no text under one heading. */
export type FileSection = {
  /** The indices in the map of the first and the last part shown. */
  first: number;
  last: number;
  /** The first part's own number: a page's or slide's, or a sheet's position. */
  number: number;
  heading: string;
  kind: FilePartKind;
  noText: boolean;
  /** The part began on an earlier reader's page, or goes on on the next one. */
  continued: boolean;
  continues: boolean;
  /** The part's blocks shown here (for a sheet, one a row). */
  parts: PagePart[];
  /** A read sheet: its rows shown here, as a table. */
  rows: SheetRow[] | null;
};

/** A reader's page of a file: its blocks (as lib/reading.ts pages them, for marks and passages) and its sections. */
export type FilePage = ReadingPage & { sections: FileSection[] };

/** What a section's heading and a part with no text add to the page, in bytes (lib/reading.ts PAGE_COSTS). */
const SECTION_COST = 600;
/**
 * What a row of a sheet adds beyond its text: the row and its row number, each filled cell's markup and each empty
 * cell's (a table is as wide as the widest of its rows on the page). Next sends all of it twice, as HTML and as data.
 * Measured on whole pages; test/files-office.spec.ts holds a page of a big sheet to the HTML budget.
 */
const ROW_COST = 220;
const CELL_COST = 230;
const EMPTY_CELL_COST = 150;
/** From this many columns a page's rows are drawn as lines, not as a table (components/FileParts.tsx). */
export const WIDE_SHEET_COLUMNS = 60;

/** About what a block adds to the page, as lib/reading.ts weighs it (PAGE_COSTS): its markup and its characters. */
function blockWeight(text: string, block: Pick<ReadingBlock, 'ranges'>): number {
  let w = 150;
  for (const [a, b] of block.ranges) {
    w += 100;
    for (let i = a; i < b; i++) {
      const code = text.charCodeAt(i);
      w += code >= 0x80 ? 5 : code === 0x22 || code === 0x3c || code === 0x3e || code === 0x26 ? 10 : 2;
    }
  }
  return w;
}

/**
 * The reader's pages of a file read by pages, sheets or slides: whole parts while they fit in `budget` (lib/reading.ts
 * PAGE_WEIGHT), a part longer than a page over several, each under its heading ("Page 4 of 20, continued" after the
 * first); a run of parts with no text is one section. Always at least one page.
 */
export function filePages(
  parts: readonly ReadingPart[],
  file: FileLayout,
  text: string,
  marks: readonly { startChar: number; endChar: number; record: { title: string } }[] = [],
  budget: number,
): FilePage[] {
  const pages: FilePage[] = [];
  let sections: FileSection[] = [];
  let used = 0;
  let start = 0;
  const turn = () => {
    if (!sections.length) return;
    const blocks = sections.flatMap(s => s.parts);
    pages.push({ start, parts: blocks, sections });
    sections = [];
    used = 0;
  };
  /** Starts a new page at `at` when the current one has something and `weight` does not fit what is left. */
  const room = (weight: number, at: number) => {
    if (sections.length && used + weight > budget) turn();
    if (!sections.length) start = pages.length ? at : 0;
  };
  const blocksAt = (i: number) => file.blocksOf[i]!.map(at => ({ at, block: file.layout.blocks[at]! }));
  const markWeight = (a: number, b: number) => marks.filter(m => m.startChar >= a && m.startChar < b).length * 2700;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.kind === 'heading') continue;
    const empty = part.state !== 'read' || !file.blocksOf[i]!.length;
    if (empty) {
      // A run of pages or slides with no text is one section; each sheet keeps its own, under its name.
      let j = i;
      while (part.kind !== 'sheet' && j + 1 < parts.length && parts[j + 1]!.kind === part.kind && (parts[j + 1]!.state !== 'read' || !file.blocksOf[j + 1]!.length)) j++;
      room(SECTION_COST, part.startChar);
      sections.push({
        first: i, last: j, number: part.number, heading: partHeading(parts, part, parts[j]!), kind: part.kind, noText: true, continued: false, continues: false, parts: [], rows: null,
      });
      used += SECTION_COST;
      i = j;
      continue;
    }
    const heading = partHeading(parts, part);
    const rows = file.rowsOf.get(i);
    if (rows) {
      // A sheet: rows while they fit, a table on each page it runs over.
      let shown: SheetRow[] = [];
      let continued = false;
      const flush = (continues: boolean) => {
        if (!shown.length) return;
        sections.push({
          first: i, last: i, number: part.number, heading: continued ? `${heading}, continued` : heading, kind: part.kind, noText: false, continued, continues,
          parts: shown.map(r => ({ at: r.at, block: file.layout.blocks[r.at]!, continued: false, continues: false })), rows: shown,
        });
        shown = [];
        continued = true;
      };
      room(SECTION_COST, part.startChar);
      used += SECTION_COST;
      // The columns the table on this page runs over: a row that widens it adds an empty cell to every row above it.
      let from = 0;
      let to = -1;
      const drawn = (a: number, b: number) => Math.min(b - a + 1, WIDE_SHEET_COLUMNS);
      for (const row of rows) {
        const line = file.layout.blocks[row.at]!;
        const first = row.cells[0]!.column;
        const last = row.cells[row.cells.length - 1]!.column;
        const filled = row.cells.filter(c => c.end > c.start).length;
        const own = ROW_COST + CELL_COST * filled + blockWeight(text, line) + markWeight(line.start, line.end);
        /** With `above` rows over it, in a table that ran over `before` columns; the row of column letters widens too. */
        const weightIn = (a: number, b: number, above: number, before: number) =>
          own + EMPTY_CELL_COST * (Math.max(0, drawn(a, b) - filled) + (above + 1) * (drawn(a, b) - before));
        let weight = shown.length
          ? weightIn(Math.min(from, first), Math.max(to, last), shown.length, drawn(from, to))
          : weightIn(first, last, 0, 0);
        if (used + weight > budget && (shown.length || sections.length)) {
          flush(true);
          turn();
          start = line.start;
          used = SECTION_COST;
          weight = weightIn(first, last, 0, 0);
        }
        from = shown.length ? Math.min(from, first) : first;
        to = shown.length ? Math.max(to, last) : last;
        shown.push(row);
        used += weight;
      }
      flush(false);
      continue;
    }
    // Pages, slides and notes: the whole part when it fits a page, else cut as lib/reading.ts cuts a long text.
    const own = blocksAt(i);
    const weight = SECTION_COST + own.reduce((sum, { block }) => sum + blockWeight(text, block) + markWeight(block.start, block.end), 0);
    if (weight <= budget) {
      room(weight, part.startChar);
      sections.push({
        first: i, last: i, number: part.number, heading, kind: part.kind, noText: false, continued: false, continues: false,
        parts: own.map(({ at, block }) => ({ at, block, continued: false, continues: false })), rows: null,
      });
      used += weight;
      continue;
    }
    turn();
    start = pages.length ? part.startChar : 0;
    const cut = readingPages(own.map(b => b.block), text, marks, [], budget - SECTION_COST);
    cut.forEach((page, k) => {
      if (k > 0) {
        turn();
        start = page.parts[0]?.block.ranges[0]?.[0] ?? page.start;
      }
      const shown = page.parts.map(p => ({ ...p, at: own[p.at]!.at }));
      sections.push({
        first: i, last: i, number: part.number, heading: k ? `${heading}, continued` : heading, kind: part.kind, noText: false,
        continued: k > 0, continues: k < cut.length - 1, parts: shown, rows: null,
      });
      used = SECTION_COST + shown.reduce((sum, { block }) => sum + blockWeight(text, block), 0);
    });
  }
  turn();
  return pages.length ? pages : [{ start: 0, parts: [], sections: [] }];
}

/** "Pages 1 to 9 of 20", "Sheets 1 to 2 of 5", "Slide 3": what a reader's page of a file holds, for its pager. */
export function filePageWords(parts: readonly ReadingPart[], page: FilePage): string {
  const kind = mainPartKind(parts);
  const shown = page.sections.filter(s => s.kind === kind);
  if (!kind || !shown.length) return 'Part of the file';
  const total = parts.filter(p => p.kind === kind).length;
  const from = parts[shown[0]!.first]!.number;
  const to = parts[shown[shown.length - 1]!.last]!.number;
  const w = PART_WORDS[kind];
  return `${capital(from === to ? w.one : w.many)} ${from === to ? from : `${from} to ${to}`} of ${total}`;
}
