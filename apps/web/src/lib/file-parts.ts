// ADR-0025 §1, §3 and §4: what the Reader says about a file that is not text (a PDF; Word, PowerPoint and Excel when
// their extractors land), and how it shows the text POII read from it. Pure, so it is tested without a browser.
//
// - The words of each state (§1): a label per code is in lib/labels.ts; the longer sentences the Reader says are here.
// - The map (`ReadingView.parts`): the text layer part by part, each under a plain heading ("Page 4 of 20", "Sheet:
//   Prices", "Slide 7", "Slide 7, notes"); a part with no text says so in place; a sheet is a table whose cells are
//   ranges of the text, built on the server. Long files are read a reader's page at a time, by whole parts while they
//   fit (lib/reading.ts weighs them), so the reading page keeps to its budget.
// - Places (§3): where a passage of a file sits, in the words a citation uses ("page 4", "sheet Prices, B2:D9"). The
//   API works out every place it stores or answers with (`locator.place` and the rest) in apps/api/src/domain/place.ts.
//   The web app cannot import that file, so `placeOf` is a copy of its rules, for what the Reader shows with no place
//   from the API: a passage picked or opened in the Reader, and a mark (ReadingMark carries no place). Both are checked
//   against the places of fixtures/place-agreement.json (apps/web/test/file-parts.test.ts and the API's
//   test/place-agreement.unit.test.ts), so the two cannot drift apart.
//
// Names and text in the map come from the file: data, never instructions. They are shown as text, never as HTML.
import type { FilePartKind, FileReading, Place, ReadingBlock, ReadingLayout, ReadingPart, RevisionOriginal } from '@poii/contracts';
import { formatBytes } from './backup';
import { lineRange } from './format';
import { plural } from './labelling';
import { readingPages, type PagePart, type ReadingPage } from './reading';

// ----- numbers and names in words ------------------------------------------------------------------------------------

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

/** What kind of file a media type is, in a word or two: "PDF", "Word", "Excel", "PowerPoint". */
export function fileKindWords(mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  if (type === 'application/pdf') return 'PDF';
  if (type.includes('wordprocessingml') || type === 'application/msword' || type.startsWith('application/vnd.ms-word')) return 'Word';
  if (type.includes('spreadsheetml') || type === 'application/vnd.ms-excel' || type.startsWith('application/vnd.ms-excel')) return 'Excel';
  if (type.includes('presentationml') || type === 'application/vnd.ms-powerpoint' || type.startsWith('application/vnd.ms-powerpoint')) return 'PowerPoint';
  if (type.startsWith('application/vnd.oasis.opendocument')) return 'OpenDocument';
  if (type === 'application/rtf' || type === 'text/rtf') return 'RTF';
  if (type === 'application/epub+zip') return 'EPUB';
  if (type === 'message/rfc822') return 'e-mail';
  if (type.startsWith('image/')) return `picture (${type.slice(6).replace(/^x-/, '').toUpperCase()})`;
  if (type.startsWith('text/')) return 'text';
  return 'file';
}

/**
 * What a source is, in the words of the line under its title in the Reader: "Conversation · 12 messages", the kind of
 * a file that is not text ("PDF", "Word"), or "Document". `fileMediaType`: the media type of a file's original, for a
 * file only. The offline copy and a share link name a source with the same words.
 */
export function sourceKindWords(layout: Pick<ReadingLayout, 'kind' | 'blocks'>, fileMediaType: string | null | undefined): string {
  if (layout.kind === 'conversation') return `Conversation · ${plural(layout.blocks.filter(b => b.type === 'message').length, 'message', 'messages')}`;
  return fileMediaType ? fileKindWords(fileMediaType) : 'Document';
}

/**
 * The name of a source's text where the whole of it is shown (the offline copy, a share link): "The conversation", "The
 * document", or for a file "Text read from the file", as the source page heads a file's text.
 */
export function sourceTextName(layoutKind: ReadingLayout['kind'], file: boolean): string {
  if (layoutKind === 'conversation') return 'The conversation';
  return file ? 'Text read from the file' : 'The document';
}

/** "Download the original (PDF, 2.3 MB)". */
export function downloadWords(original: Pick<RevisionOriginal, 'mediaType' | 'byteLength'>): string {
  return `Download the original (${fileKindWords(original.mediaType)}, ${formatBytes(original.byteLength)})`;
}

/** The web route that sends a revision's original as a download (app/sources/[id]/original/route.ts). */
export function originalHref(sourceId: string, revisionId: string): string {
  return `/sources/${encodeURIComponent(sourceId)}/original?revision=${encodeURIComponent(revisionId)}`;
}

// ----- places (ADR-0025 §3) ------------------------------------------------------------------------------------------

/**
 * A place in the words a citation uses: "page 4", "pages 4 to 5", "sheet Prices, B2:D9", "slide 7", "slide 7, notes",
 * "paragraph 12, under 'Pricing'". The same words as the API's (domain/plain-words.ts `placeWords`).
 */
export function placeWords(place: Place): string {
  const fromTo = (one: string, many: string, p: { from: number; to: number }) => (p.from === p.to ? `${one} ${p.from}` : `${many} ${p.from} to ${p.to}`);
  switch (place.kind) {
    case 'page':
      return fromTo('page', 'pages', place);
    case 'sheet':
      return `sheet ${oneLine(place.sheet)}, ${place.range}`;
    case 'slide':
      return `${fromTo('slide', 'slides', place)}${place.notes ? ', notes' : ''}`;
    case 'paragraph':
      return `${fromTo('paragraph', 'paragraphs', place)}${place.heading ? `, under '${oneLine(place.heading)}'` : ''}`;
  }
}

/** The place of a citation, when its locator has one: ", page 4" to follow a source's title and version. */
export function placeSuffix(locator: { place?: Place } | null | undefined): string {
  return locator?.place ? `, ${placeWords(locator.place)}` : '';
}

/** Pages, sheets, slides and notes: the parts a span of a PDF, a workbook or a presentation lies in. */
const isBlock = (p: ReadingPart) => p.kind !== 'heading';
const overlaps = (p: ReadingPart, start: number, end: number) => p.endChar > p.startChar && p.startChar < end && p.endChar > start;
const isEdgeSpace = (code: number) => code === 10 || code === 13 || code === 9 || code === 32;

function trimmed(text: string, start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s < e && isEdgeSpace(text.charCodeAt(s))) s++;
  while (e > s && isEdgeSpace(text.charCodeAt(e - 1))) e--;
  return s < e ? [s, e] : [start, end];
}

/** The paragraph `offset` lies in, from 1: the text's blocks between blank lines, as an extractor joins them. */
export function paragraphAt(text: string, offset: number): number {
  const blank = /\n(?:[ \t]*\n)+/g;
  let n = 1;
  for (let m = blank.exec(text); m && m.index + m[0].length <= offset; m = blank.exec(text)) {
    if (m.index > 0) n++;
  }
  return n;
}

/** The cell under the character at `offset` of a read sheet, as [row, column]; null when the map does not cover it. */
function cellAt(part: ReadingPart, text: string, offset: number): [number, number] | null {
  let line = 0;
  let lineStart = part.startChar;
  for (let at = text.indexOf('\n', part.startChar); at !== -1 && at < offset; at = text.indexOf('\n', at + 1)) {
    line++;
    lineStart = at + 1;
  }
  let tabs = 0;
  for (let at = text.indexOf('\t', lineStart); at !== -1 && at < offset; at = text.indexOf('\t', at + 1)) tabs++;
  let first = 0;
  for (const [row, column, lines] of part.lineRuns ?? []) {
    if (line < first + lines) return [row + line - first, column + tabs];
    first += lines;
  }
  return null;
}

const CELL_RANGE = /^[A-Z]{1,3}[1-9][0-9]{0,6}(:[A-Z]{1,3}[1-9][0-9]{0,6})?$/;

/**
 * ADR-0025 §3: the place of [start, end) in a file, from its map, by the rules of the API's domain/place.ts: the
 * first and last page or slide the span touches (`notes` when it lies wholly in notes); on one sheet, the block of
 * cells from the cell under its first character to the cell under its last; in a file with no pages, sheets or slides
 * (Word, with or without headings: a Word file with none has an empty map), its paragraphs under the last heading at or
 * before it. Null for a text source (no map), a span outside every part, and a span from one sheet into another. White
 * space at the span's edges names no cell or paragraph of its own.
 */
export function placeOf(parts: readonly ReadingPart[] | null | undefined, text: string, start: number, end: number): Place | null {
  if (!parts || !(end > start)) return null;
  let place: Place | null = null;
  if (!parts.some(isBlock)) {
    const [s, e] = trimmed(text, start, end);
    let heading: ReadingPart | null = null;
    for (const p of parts) if (p.kind === 'heading' && p.name && p.startChar <= s && (!heading || p.startChar >= heading.startChar)) heading = p;
    place = { kind: 'paragraph', from: paragraphAt(text, s), to: paragraphAt(text, e - 1), heading: heading?.name ?? null };
  } else {
    const blocks = parts.filter(p => isBlock(p) && overlaps(p, start, end));
    if (!blocks.length) return null;
    const kinds = new Set(blocks.map(p => p.kind));
    const numbers = blocks.map(p => p.number);
    const from = Math.min(...numbers);
    const to = Math.max(...numbers);
    if (kinds.size === 1 && kinds.has('page')) place = { kind: 'page', from, to };
    else if ([...kinds].every(k => k === 'slide' || k === 'notes')) place = { kind: 'slide', from, to, notes: blocks.every(p => p.kind === 'notes') };
    else if (kinds.size === 1 && kinds.has('sheet') && blocks.length === 1) {
      const part = blocks[0]!;
      if (part.state !== 'read' || !part.name || !part.lineRuns) return null;
      const [s, e] = trimmed(text, Math.max(start, part.startChar), Math.min(end, part.endChar));
      const a = cellAt(part, text, s);
      const b = cellAt(part, text, e - 1);
      if (!a || !b) return null;
      const from = `${columnName(Math.min(a[1], b[1]))}${Math.min(a[0], b[0])}`;
      const to = `${columnName(Math.max(a[1], b[1]))}${Math.max(a[0], b[0])}`;
      const range = from === to ? from : `${from}:${to}`;
      place = CELL_RANGE.test(range) && part.name.length <= 500 ? { kind: 'sheet', sheet: part.name, range } : null;
    }
  }
  if (!place) return null;
  // A map that breaks its own rules gives no place rather than a wrong one.
  if ('from' in place && !(Number.isInteger(place.from) && place.from >= 1 && place.to >= place.from)) return null;
  return place;
}

// ----- the states and their words (ADR-0025 §1) ----------------------------------------------------------------------

/** How a kind of part is named in the plural, and in a sentence. */
const PART_WORDS: Record<FilePartKind, { one: string; many: string }> = {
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
function partsNamed(parts: readonly ReadingPart[]): { words: string; many: boolean } {
  const kind = parts[0]!.kind;
  const many = parts.length > 1;
  if (kind === 'sheet') {
    const names = parts.map(p => `“${oneLine(p.name ?? `Sheet ${p.number}`)}”`);
    const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]!;
    return { words: `${many ? 'The sheets' : 'The sheet'} ${list}`, many };
  }
  if (kind === 'notes') return { words: `The notes of ${many ? 'slides' : 'slide'} ${numbersWords(parts.map(p => p.number))}`, many };
  const w = PART_WORDS[kind];
  return { words: `${capital(many ? w.many : w.one)} ${numbersWords(parts.map(p => p.number))}`, many };
}

/** What each limit on reading a file allows, as the end of "POII reads …". */
function limitWords(name: string, allowed: number, found: number | null): string | null {
  const n = (x: number) => x.toLocaleString('en-GB');
  const size = (x: number) => formatBytes(x);
  const is = (f: (x: number) => string) => (found === null ? '' : `; this one is ${f(found)}`);
  const has = (unit: string) => (found === null ? '' : `; this one has ${n(found)} ${unit}`);
  switch (name) {
    case 'maxPdfPages':
      return `PDF files of up to ${n(allowed)} pages${has('pages')}`;
    case 'maxPdfBytes':
      return `PDF files of up to ${size(allowed)}${is(size)}`;
    case 'maxOfficeBytes':
      return `Word, Excel and PowerPoint files of up to ${size(allowed)}${is(size)}`;
    case 'maxInputBytes':
      return `files of up to ${size(allowed)}${is(size)}`;
    case 'maxTextChars':
      return `up to ${n(allowed)} characters of text from one file${found === null ? '; this one holds more' : `; this one holds ${n(found)}`}`;
    case 'maxOfficeEntries':
      return `office files holding up to ${n(allowed)} parts inside them${has('parts')}`;
    case 'maxOfficePartBytes':
      return `office files whose parts unpack to up to ${size(allowed)} each${found === null ? '' : `; a part of this one unpacks to ${size(found)}`}`;
    case 'maxOfficeUnpackedBytes':
      return `office files that unpack to up to ${size(allowed)} in all${found === null ? '' : `; this one unpacks to ${size(found)}`}`;
    case 'maxSheets':
      return `workbooks of up to ${n(allowed)} sheets${has('sheets')}`;
    case 'maxRows':
      return `workbooks of up to ${n(allowed)} filled rows${has('rows')}`;
    case 'maxCells':
      return `workbooks of up to ${n(allowed)} filled cells${has('cells')}`;
    case 'maxSlides':
      return `presentations of up to ${n(allowed)} slides${has('slides')}`;
    default:
      return null;
  }
}

/** For "too large to read": the limit the file passed and the file's own figure, in a sentence. */
export function tooLargeSentence(limit: FileReading['limit']): string {
  const said = limit ? limitWords(limit.name, limit.allowed, limit.found) : null;
  return said
    ? `POII kept the file unchanged but did not read it: it reads ${said}.`
    : 'POII kept the file unchanged but did not read it: the file passed one of the limits on reading a file.';
}

/** "page by page", "sheet by sheet", "slide by slide"; plain for a file read by paragraphs. */
function byPart(kind: 'page' | 'sheet' | 'slide' | null): string {
  return kind ? `, ${kind} by ${kind}` : '';
}

/**
 * What the Reader says about a file's state, in the words of ADR-0025 §1, one sentence or two a paragraph. A file
 * read in part names the parts that hold no text; a file not read says why, and that it is found by browsing, not by
 * its words.
 */
export function fileStateSentences(reading: Pick<FileReading, 'state' | 'reason' | 'limit'>, parts: readonly ReadingPart[]): string[] {
  const main = mainPartKind(parts);
  if (reading.state === 'read') {
    return [`This is the text POII read from the file${byPart(main)}. The layout, pictures and formatting are in the original.`];
  }
  if (reading.state === 'read_in_part') {
    const empty = parts.filter(p => p.state === 'no_text' && p.kind !== 'heading');
    const kinds = [...new Set(empty.map(p => p.kind))];
    const named = kinds.map(k => partsNamed(empty.filter(p => p.kind === k)));
    const many = empty.length > 1;
    const which = named.length ? named.map(n => n.words).join('; ') : 'Some parts of it';
    const place = main ? PART_WORDS[main] : { one: 'part', many: 'parts' };
    return [
      `${which} ${many || !named.length ? 'hold' : 'holds'} no text (${many ? 'they' : 'it'} may be ${many ? 'pictures' : 'a picture'} or blank). ` +
        `POII kept ${many ? 'them' : 'it'} but did not read ${many ? 'them' : 'it'}. Nothing on ${many ? `those ${place.many}` : `that ${place.one}`} can be found by search or quoted.`,
      `The rest is the text POII read from the file${byPart(main)}. The layout, pictures and formatting are in the original.`,
    ];
  }
  const browse = 'It can be found by browsing, not by its words, and nothing in it can be quoted.';
  switch (reading.reason) {
    case 'no_text':
      return [
        'This file is made of pictures of pages. POII kept it unchanged but did not read it: it does not read text from pictures yet. ' +
          'It cannot be found by its words or quoted. Download the original to read it.',
      ];
    case 'locked':
      return [
        'POII kept the file unchanged. It does not open files that need a password, or files in the old Office formats (.doc, .xls, .ppt). ' +
          'Save a copy without a password, or as .docx, .xlsx or .pptx, and bring that in.',
        browse,
      ];
    case 'damaged':
      return ['POII kept the file unchanged but could not read it: it is damaged, or not the kind of file its name says.', browse];
    case 'too_large':
      return [tooLargeSentence(reading.limit), browse];
    case 'type_not_read':
      return ['POII does not read this kind of file yet. It kept the file unchanged.', browse];
    case 'stopped':
      return ['Reading took too long or too much memory, so POII stopped. The file is kept unchanged.', browse];
    default:
      return ['POII kept the file unchanged but did not read it.', browse];
  }
}

/** What a page, sheet or slide with no text says in its place in the Reader. */
export function noTextSentence(kind: FilePartKind, many: boolean): string {
  if (kind === 'sheet') return 'This sheet holds no text (it may hold only charts or pictures, or be empty). POII kept it but did not read it.';
  const w = PART_WORDS[kind];
  return many
    ? `These ${w.many} hold no text (they may be pictures or blank). POII kept them but did not read them: nothing on them can be found by search or quoted.`
    : `This ${w.one} holds no text (it may be a picture or blank). POII kept it but did not read it: nothing on it can be found by search or quoted.`;
}

/** "Read by poii.pdf-text, version 1, with pdfjs-dist 6.5.438". */
export function readByWords(madeBy: { name: string; version: number } | null | undefined, libraries: Record<string, string> = {}): string | null {
  if (!madeBy) return null;
  const libs = Object.entries(libraries).map(([name, version]) => `${name} ${version}`);
  return `${madeBy.name}, version ${madeBy.version}${libs.length ? `, with ${libs.join(', ')}` : ''}`;
}

// ----- the text layer, part by part (ADR-0025 §4) --------------------------------------------------------------------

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
    const headings = parts.filter(p => p.kind === 'heading' && p.endChar > p.startChar);
    for (const b of paragraphs(text, 0, text.length)) {
      const heading = headings.find(h => h.startChar <= b.start && b.end <= h.endChar);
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
        first: i, last: j, heading: partHeading(parts, part, parts[j]!), kind: part.kind, noText: true, continued: false, continues: false, parts: [], rows: null,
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
          first: i, last: i, heading: continued ? `${heading}, continued` : heading, kind: part.kind, noText: false, continued, continues,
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
        first: i, last: i, heading, kind: part.kind, noText: false, continued: false, continues: false,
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
        first: i, last: i, heading: k ? `${heading}, continued` : heading, kind: part.kind, noText: false,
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

// ----- after a file is brought in (ADR-0025 §9) ----------------------------------------------------------------------

/** What a finished bring-in job hands back (`FileBroughtIn`), as far as the next page needs it. */
type BroughtIn = {
  outcome: string;
  deduplicated: boolean;
  neverSendTightened: boolean;
  reading: { state: string; reason: string | null } | null;
  nameDisagrees: boolean;
  filing?: { filed: boolean; neverSendTightened: boolean };
};

/**
 * The notice the Reader opens with after a file was brought in (lib/notices.ts). `revision`: it was brought in as a
 * new version of a source, where the same bytes again add nothing.
 */
export function broughtInNotice(result: BroughtIn, revision = false): string {
  if (revision && result.outcome === 'same_content') return 'file-same';
  // Added from a project's page, as a source of text added there says it (app/actions.ts, createSourceAction).
  if (result.filing && !result.filing.filed) return 'created-not-filed';
  if (result.neverSendTightened) return 'deduplicated-never-send';
  if (result.filing?.neverSendTightened) return 'filed-never-send';
  if (result.deduplicated) return 'deduplicated';
  if (result.outcome === 'revision_added') return 'file-revision';
  if (result.nameDisagrees) return 'file-name-disagrees';
  if (!result.reading) return 'created-read';
  return result.reading.state === 'read' ? 'file-read' : result.reading.state === 'read_in_part' ? 'file-read-in-part' : 'file-not-read';
}

/**
 * What the file fields of "Add a source" and a file's "Add a revision" suggest to the browser's file picker: text, and
 * the kinds POII keeps as files (ADR-0025 §1). Only a hint: the content decides (lib/upload.ts, and the API again).
 */
export const FILE_ACCEPT = [
  '.md,.markdown,.txt,.json,text/plain,text/markdown,application/json',
  '.pdf,application/pdf',
  '.docx,.docm,.xlsx,.xlsm,.pptx,.pptm,.doc,.xls,.ppt,.odt,.ods,.odp,.rtf,.epub',
  '.png,.jpg,.jpeg,.webp,.heic,.gif,.tif,.tiff,image/*',
].join(',');

/**
 * What the import library's upload field suggests to the file picker (ADR-0015 §4, ADR-0025 §9): an export (a ZIP or
 * its JSON), the text documents the library reads (the API's DOCUMENT_EXTENSIONS, CSV and TSV as text), and the files
 * it reads before they are brought in: PDF, Word, Excel and PowerPoint (ADR-0025 §1). Pictures, old Office files and the
 * other kinds POII keeps unread are left out: the library only lists them as not read. Only a hint: the content decides.
 */
export const LIBRARY_ACCEPT = [
  '.zip,.json,application/zip,application/json',
  '.md,.markdown,.txt,.text,.csv,.tsv,text/plain,text/markdown,text/csv,text/tab-separated-values',
  '.pdf,application/pdf',
  '.docx,.docm,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx,.xlsm,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx,.pptm,application/vnd.openxmlformats-officedocument.presentationml.presentation',
].join(',');

/** For a new version of a source that is a file: the kinds POII keeps as files, without text. */
export const FILE_ONLY_ACCEPT = FILE_ACCEPT.split(',').filter(a => !/^(\.md|\.markdown|\.txt|\.json|text\/|application\/json)/.test(a)).join(',');

/**
 * Where a citation is, in its own words: "page 4" or "sheet Prices, B2:D9" for a passage of a file (its locator's
 * `place`, ADR-0025 §3), else its lines ("lines 3–5").
 */
export function citationWhere(locator: { startLine: number; endLine: number; place?: Place }): string {
  return locator.place ? placeWords(locator.place) : lineRange(locator.startLine, locator.endLine);
}
