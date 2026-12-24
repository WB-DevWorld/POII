// ADR-0025 §1, §3, §5, §8: the PDF extractor, `poii.pdf-text` version 1. It reads the text of each page with PDF.js
// (pdfjs-dist, pinned) and gives the text layer page by page, each page a part of the map. It runs only in the reading
// child (child-host.ts), never in the API.
//
// PDF.js is used for text only, in the child's own thread (its "fake worker"), with everything that draws, fetches or
// runs switched off. The options, checked against pdfjs-dist 6.5.438's own DocumentInitParameters (src/display/api.js):
// - `data`: a copy of the bytes (PDF.js moves the array it is given); never `url`, `range` or `httpHeaders`;
// - `disableRange`, `disableStream`, `disableAutoFetch`: the whole file is in memory; nothing is fetched in parts;
// - `useWorkerFetch: false`, no `standardFontDataUrl`, no `wasmUrl`, no `iccUrl`, `useWasm: false`: no fonts, programs
//   or colour profiles are fetched; text needs none of them;
// - `cMapUrl`: PDF.js's own character maps, read from its own package directory (the child may read it and nothing
//   else), which turn the codes of East Asian fonts into characters;
// - `useSystemFonts: false`, `disableFontFace: true`, `isOffscreenCanvasSupported: false`,
//   `isImageDecoderSupported: false`, `enableHWA: false`, `enableXfa: false`, `pdfBug: false`: nothing is drawn and no
//   XFA form is built;
// - no `password`: POII never asks for one (a file that needs one is `locked`);
// - `stopAtErrors: false`: like any viewer, PDF.js reads what it can of a page with an error in it.
// PDF.js 6 has no `isEvalSupported` option any more: it builds no code from strings, and the child forbids it anyway.
// No script, form action or link in the file is ever run or followed: only getTextContent, getMetadata, getAttachments
// (names only: PDF.js 6 lists attachments without unpacking them) and getFieldObjects are called.
//
// The rules that make the text (part of version 1):
// - A file that does not start with `%PDF-` within its first 1,024 bytes is not a PDF: `damaged`. One that does not end
//   with `%%EOF` within its last 1,024 bytes, padding (NUL bytes and white space) after it aside, was cut off: `damaged`.
// - Each page's text is PDF.js's text items in order, each followed by a line break where PDF.js says a line ends
//   (`hasEOL`); every line loses its trailing spaces, more than one blank line in a row becomes one, and blank lines at
//   the start and the end of the page go. A page left with no text is `no_text` (a picture of a page, a blank page).
// - Pages are joined by a blank line, in page order. A page with no text has an empty range at the end of the text so
//   far.
// - All pages without text: `not_read`/`no_text`, with the pages listed. Some: `read_in_part`. None: `read`.
// - The file's own title, author, creation and modification dates from its document information, when stated.
// - What it holds that is not read (ADR-0025 §1), counted: its attached files (`embedded_files`) and its form fields
//   (`form_fields`, by name; a field's value is not page text). Pictures are not counted: telling them apart means
//   decoding them; a page that holds only pictures is listed as a page with no text.
// - Limits: the file's size (`maxPdfBytes`), its pages (`maxPdfPages`, before any page is read), the text
//   (`maxTextChars`, as pages are read). Passing one makes the file `too_large`.
import { fileURLToPath } from 'node:url';
import {
  MAX_PART_NAME, NOTHING_STATED, notRead, storableText, tooLarge, type Extraction, type Extractor, type ExtractLimits, type LeftOut, type Part,
  type Stated,
} from './extractor.js';
import { PDF_EXTRACTOR, PDF_MEDIA_TYPE } from './pdf-info.js';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

// PDF.js runs its worker's code in this thread when the worker's module is already loaded here.
const WORKER_MODULE: string = 'pdfjs-dist/legacy/build/pdf.worker.mjs';
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import(WORKER_MODULE);

// A path (PDF.js reads it with fs.readFile in Node) ending with '/', as PDF.js asks; it adds a name from its own fixed
// list of character maps and '.bcmap', never a name from the file.
const CMAPS = `${fileURLToPath(new URL('../../cmaps', import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs')))}/`;
const WINDOW = 1_024;
const PDF_START = Buffer.from('%PDF-', 'latin1');
const PDF_END = Buffer.from('%%EOF', 'latin1');

function startsLikePdf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, WINDOW)).indexOf(PDF_START) !== -1;
}

/** NUL and white space, which some programs pad a finished file with. */
const isPadding = (byte: number) => byte === 0x00 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d || byte === 0x20;

function endsLikePdf(bytes: Uint8Array): boolean {
  let end = bytes.length;
  while (end > 0 && isPadding(bytes[end - 1]!)) end--;
  const from = Math.max(0, end - WINDOW);
  return Buffer.from(bytes.buffer, bytes.byteOffset + from, end - from).indexOf(PDF_END) !== -1;
}

/** A page's text by the rules above. */
export function pageText(items: readonly unknown[]): string {
  let raw = '';
  for (const item of items) {
    if (typeof item === 'object' && item !== null && 'str' in item && typeof item.str === 'string') {
      raw += item.str + ('hasEOL' in item && item.hasEOL === true ? '\n' : '');
    }
  }
  return storableText(raw)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

/** A stated value as the map and the details keep it: storable, trimmed, at most MAX_PART_NAME characters, or null. */
function statedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let text = storableText(value).trim();
  if (text.length > MAX_PART_NAME) {
    const cut = /[\uD800-\uDBFF]/.test(text[MAX_PART_NAME - 1]!) ? MAX_PART_NAME - 1 : MAX_PART_NAME;
    text = text.slice(0, cut).trimEnd();
  }
  return text === '' ? null : text;
}

function statedDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const date = pdfjs.PDFDateString.toDateObject(value);
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

/** What the file states about itself; a document information that PDF.js cannot read states nothing. */
async function statedBy(document: pdfjs.PDFDocumentProxy): Promise<Stated> {
  let info: unknown;
  try {
    ({ info } = await document.getMetadata());
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return NOTHING_STATED;
  }
  const fields = (typeof info === 'object' && info !== null ? info : {}) as Record<string, unknown>;
  return {
    title: statedText(fields.Title), author: statedText(fields.Author), created: statedDate(fields.CreationDate),
    modified: statedDate(fields.ModDate),
  };
}

/** How many of a kind there are, or nothing when there are none or PDF.js could not tell. */
async function counted(list: () => Promise<Map<string, unknown> | null>): Promise<number> {
  try {
    return (await list())?.size ?? 0;
  } catch {
    return 0;
  }
}

async function leftOutOf(document: pdfjs.PDFDocumentProxy): Promise<LeftOut> {
  const leftOut: LeftOut = {};
  const files = await counted(() => document.getAttachments());
  if (files > 0) leftOut.embedded_files = files;
  const fields = await counted(() => document.getFieldObjects());
  if (fields > 0) leftOut.form_fields = fields;
  return leftOut;
}

/** What a failure of PDF.js means for the file. A RangeError (memory, depth) goes on to the child, which stops. */
function failed(error: unknown, stated: Stated = NOTHING_STATED): Extraction {
  if (error instanceof RangeError) throw error;
  if (error instanceof pdfjs.PasswordException) return notRead('locked', { mediaType: PDF_MEDIA_TYPE, stated });
  return notRead('damaged', { mediaType: PDF_MEDIA_TYPE, stated });
}

function page(number: number, start: number, end: number): Part {
  return { kind: 'page', number, name: null, level: null, start, end, state: end > start ? 'read' : 'no_text', lineRuns: null, hidden: false };
}

async function extract(bytes: Uint8Array, limits: ExtractLimits): Promise<Extraction> {
  if (bytes.length > limits.maxPdfBytes) return tooLarge({ name: 'maxPdfBytes', allowed: limits.maxPdfBytes, found: bytes.length });
  if (!startsLikePdf(bytes)) return notRead('damaged');
  if (!endsLikePdf(bytes)) return notRead('damaged', { mediaType: PDF_MEDIA_TYPE });

  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    useWorkerFetch: false,
    useWasm: false,
    cMapUrl: CMAPS,
    cMapPacked: true,
    useSystemFonts: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableHWA: false,
    enableXfa: false,
    pdfBug: false,
    stopAtErrors: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  let stated = NOTHING_STATED;
  try {
    const document = await task.promise;
    stated = await statedBy(document);
    const pages = document.numPages;
    if (pages > limits.maxPdfPages) {
      return tooLarge({ name: 'maxPdfPages', allowed: limits.maxPdfPages, found: pages }, { mediaType: PDF_MEDIA_TYPE, stated });
    }
    let text = '';
    const parts: Part[] = [];
    for (let number = 1; number <= pages; number++) {
      const proxy = await document.getPage(number);
      const content = await proxy.getTextContent();
      proxy.cleanup();
      const words = pageText(content.items);
      if (words === '') {
        parts.push(page(number, text.length, text.length));
        continue;
      }
      const separator = text === '' ? '' : '\n\n';
      if (text.length + separator.length + words.length > limits.maxTextChars) {
        return tooLarge({ name: 'maxTextChars', allowed: limits.maxTextChars, found: null }, { mediaType: PDF_MEDIA_TYPE, stated });
      }
      text += separator;
      parts.push(page(number, text.length, text.length + words.length));
      text += words;
    }
    const leftOut = await leftOutOf(document);
    const read = parts.filter(part => part.state === 'read').length;
    if (read === 0) return notRead('no_text', { mediaType: PDF_MEDIA_TYPE, parts, leftOut, stated });
    return { state: read === parts.length ? 'read' : 'read_in_part', reason: null, limit: null, mediaType: PDF_MEDIA_TYPE, text, parts, leftOut, stated };
  } catch (error) {
    return failed(error, stated);
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

export const pdfExtractor: Extractor = {
  name: PDF_EXTRACTOR.name,
  version: PDF_EXTRACTOR.version,
  libraries: PDF_EXTRACTOR.libraries,
  mediaTypes: PDF_EXTRACTOR.mediaTypes,
  extract,
};
