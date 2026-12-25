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
import type { FilePartKind, FileReading, Place, ReadingLayout, ReadingPart, RevisionOriginal } from '@poii/contracts';
import { PART_WORDS, columnName, mainPartKind, noTextNamed, oneLine, type NoTextNamed } from '@poii/contracts/reader';
import { formatBytes } from './backup';
import { lineRange } from './format';
import { plural } from './labelling';

// The text laid out page by page of the Reader: packages/contracts/src/reader/file-pages.ts, shared with the API.
export {
  WIDE_SHEET_COLUMNS, columnName, fileLayout, filePageWords, filePages, mainPartKind, noTextNamed, numbersWords, oneLine, partHeading,
  type FileLayout, type FilePage, type FileSection, type NoTextNamed, type SheetCell, type SheetRow,
} from '@poii/contracts/reader';

// ----- numbers and names in words ------------------------------------------------------------------------------------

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
  return fileStateSentencesOf(reading, mainPartKind(parts), noTextNamed(parts));
}

/** The same, from what the API says of the whole map beside one page of it (`ReadingPageView.file`). */
export function fileStateSentencesOf(
  reading: Pick<FileReading, 'state' | 'reason' | 'limit'>, main: 'page' | 'sheet' | 'slide' | null, empty: NoTextNamed,
): string[] {
  if (reading.state === 'read') {
    return [`This is the text POII read from the file${byPart(main)}. The layout, pictures and formatting are in the original.`];
  }
  if (reading.state === 'read_in_part') {
    const named = empty.words;
    const many = empty.count > 1;
    const which = named.length ? named.join('; ') : 'Some parts of it';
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
