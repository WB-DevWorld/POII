// ADR-0025 §1: what kind of file this is, recognised by its content, never by its name alone. This runs in the API
// process, so it reads nothing but the first bytes of the file (HEAD_BYTES) and parses nothing: it compares them with
// the signatures each kind starts with. Reading the file (its text, its pages, an office file's parts) happens only in
// the reading child (run-child.ts), through a registered extractor.
//
// The name is used only where the content leaves a choice between kinds POII treats alike: which of Word, Excel and
// PowerPoint an Office Open XML package is when its first part does not say, which old Office format an OLE file is,
// and a saved e-mail. It never turns a file into another family: a PDF named `.txt` is a PDF, and text named `.pdf` is
// text. When the name and the content disagree, the content decides and `nameDisagrees` says so (the screen says it).
import type { ReadReason } from './extractor.js';

/** How many first bytes recognition looks at. */
export const HEAD_BYTES = 4096;

/**
 * What POII does with a kind (ADR-0025 §1):
 * - `read`: a kind an extractor may read (PDF; Word, PowerPoint and Excel once their extractors are registered). The job
 *   looks the media type up in the registry (registry.ts); a kind with no extractor yet is kept, not read
 *   (`type_not_read`).
 * - `text`: a text file; it becomes a source of text, as a paste does.
 * - `kept`: kept, not read, with `reason` (pictures, OpenDocument, RTF, EPUB, saved e-mails: `type_not_read`; an OLE
 *   file, which is an old Office format or a locked new one: `locked`).
 * - `refused`: sound, video, archives, programs and anything unknown. POII is not a file store.
 */
export type FileHandling = 'read' | 'text' | 'kept' | 'refused';

export interface RecognisedFile {
  handling: FileHandling;
  /** The type as recognised. `application/octet-stream` for a refused file whose kind POII does not know. */
  mediaType: string;
  /** With `kept`: why it is not read. */
  reason: Exclude<ReadReason, 'too_large' | 'stopped' | 'damaged' | 'no_text'> | null;
  /** True when the name's extension says another kind than the content. */
  nameDisagrees: boolean;
}

export const PDF = 'application/pdf';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** What each extension says a file is, for the names this module knows. */
const BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  pdf: PDF,
  docx: DOCX, docm: DOCX, dotx: DOCX, dotm: DOCX,
  xlsx: XLSX, xlsm: XLSX, xltx: XLSX, xltm: XLSX,
  pptx: PPTX, pptm: PPTX, ppsx: PPTX, ppsm: PPTX, potx: PPTX, potm: PPTX,
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  msg: 'application/vnd.ms-outlook', eml: 'message/rfc822',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff',
  heic: 'image/heic', heif: 'image/heif',
  rtf: 'application/rtf', epub: 'application/epub+zip',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  txt: 'text/plain', text: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', csv: 'text/csv',
  tsv: 'text/tab-separated-values', json: 'application/json',
});

/** The OOXML folder each kind keeps its main part in, when the package's first entry lies in one. */
const OOXML_FOLDERS: ReadonlyArray<[string, string]> = [['word/', DOCX], ['xl/', XLSX], ['ppt/', PPTX]];
/** Names an Office Open XML package's first entry has: its content types, its relationships, its parts. */
const OOXML_FIRST = /^(\[Content_Types\]\.xml|_rels\/|docProps\/|customXml\/|word\/|xl\/|ppt\/)/;

const ascii = (head: Uint8Array, from: number, to: number) => Buffer.from(head.subarray(from, Math.min(to, head.length))).toString('latin1');
const startsWith = (head: Uint8Array, bytes: readonly number[], at = 0) => bytes.every((b, i) => head[at + i] === b);

/** The lower-case extension of a file name, without its dot; '' when it has none. */
export function extensionOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** True for bytes that can be text: valid UTF-8 (a character cut by the end of `head` aside) with no NUL. */
function looksLikeText(head: Uint8Array, whole: boolean): boolean {
  if (head.length === 0) return false;
  if (head.includes(0)) return false;
  let bytes = head;
  // A multi-byte character cut by the end of the head is not a fault; drop up to three bytes of it.
  if (!whole) {
    let cut = 0;
    for (let i = head.length - 1; i >= 0 && i >= head.length - 3; i--) {
      if ((head[i]! & 0xc0) === 0x80) continue;
      if (head[i]! >= 0xc0) cut = head.length - i;
      break;
    }
    bytes = head.subarray(0, head.length - cut);
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  // Control characters other than tab, line feed, form feed and carriage return mean a binary file.
  for (const b of bytes) if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0c && b !== 0x0d && b !== 0x1b) return false;
  return true;
}

/** The ISO base media brands of pictures (HEIC and HEIF); every other brand (MP4, QuickTime, AVIF video...) is refused. */
const PICTURE_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

function kept(mediaType: string, reason: RecognisedFile['reason'] = 'type_not_read'): Omit<RecognisedFile, 'nameDisagrees'> {
  return { handling: 'kept', mediaType, reason };
}

/**
 * Recognises a file from its first bytes (`head`, at most HEAD_BYTES; `whole` when they are the whole file) and its name.
 */
export function recogniseFile(head: Uint8Array, fileName: string, whole = head.length < HEAD_BYTES): RecognisedFile {
  const ext = extensionOf(fileName);
  const named = BY_EXTENSION[ext] ?? null;
  const found = recogniseContent(head, ext, whole);
  const family = (type: string) => (type.startsWith('text/') || type === 'application/json' ? 'text' : type);
  const nameDisagrees = named !== null && family(named) !== family(found.mediaType)
    && !(found.handling === 'kept' && found.reason === 'locked' && ['doc', 'xls', 'ppt', 'docx', 'xlsx', 'pptx', 'msg'].includes(ext));
  return { ...found, nameDisagrees };
}

function recogniseContent(head: Uint8Array, ext: string, whole: boolean): Omit<RecognisedFile, 'nameDisagrees'> {
  // PDF: "%PDF-" at the start; a file that starts with another kind's signature is that kind, even when a PDF sits
  // inside it (an archive that stores one uncompressed, say). Further down, "%PDF-" anywhere in the first kilobyte.
  if (ascii(head, 0, 5) === '%PDF-') return { handling: 'read', mediaType: PDF, reason: null };

  // ZIP: an Office Open XML package, OpenDocument or EPUB (each kept or read), or another archive (refused).
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04])) {
    const nameLength = (head[26] ?? 0) | ((head[27] ?? 0) << 8);
    const extraLength = (head[28] ?? 0) | ((head[29] ?? 0) << 8);
    const first = ascii(head, 30, 30 + nameLength);
    if (first === 'mimetype') {
      // OpenDocument and EPUB store their type, uncompressed, as the first entry.
      const type = ascii(head, 30 + nameLength + extraLength, 30 + nameLength + extraLength + 80).match(/^[a-z0-9.+/-]+/)?.[0] ?? '';
      if (type.startsWith('application/vnd.oasis.opendocument.') || type === 'application/epub+zip') return kept(type);
      return { handling: 'refused', mediaType: 'application/zip', reason: null };
    }
    if (OOXML_FIRST.test(first)) {
      const folder = OOXML_FOLDERS.find(([prefix]) => first.startsWith(prefix))?.[1];
      const named = BY_EXTENSION[ext];
      const mediaType = folder ?? ([DOCX, XLSX, PPTX].includes(named ?? '') ? named! : DOCX);
      return { handling: 'read', mediaType, reason: null };
    }
    return { handling: 'refused', mediaType: 'application/zip', reason: null };
  }

  // OLE compound file: the old Office formats, a new one locked with a password, or a saved Outlook message.
  if (startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    if (ext === 'msg') return kept('application/vnd.ms-outlook');
    const old = BY_EXTENSION[ext];
    return kept(old && ['doc', 'xls', 'ppt'].includes(ext) ? old : 'application/x-ole-storage', 'locked');
  }

  // Pictures.
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return kept('image/png');
  if (startsWith(head, [0xff, 0xd8, 0xff])) return kept('image/jpeg');
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return kept('image/gif');
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return kept('image/webp');
  if (startsWith(head, [0x49, 0x49, 0x2a, 0x00]) || startsWith(head, [0x4d, 0x4d, 0x00, 0x2a])) return kept('image/tiff');
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (PICTURE_BRANDS.has(brand)) return kept(brand.startsWith('he') ? 'image/heic' : 'image/heif');
    return { handling: 'refused', mediaType: 'application/octet-stream', reason: null };
  }

  // RTF is text, but not text POII reads: it is markup for a word processor.
  if (ascii(head, 0, 5) === '{\\rtf') return kept('application/rtf');

  // PDF: a reader accepts some bytes before "%PDF-", within the first kilobyte.
  if (ascii(head, 0, 1024).includes('%PDF-')) return { handling: 'read', mediaType: PDF, reason: null };

  if (looksLikeText(head, whole)) {
    if (ext === 'eml') return kept('message/rfc822');
    const named = BY_EXTENSION[ext];
    const mediaType = named && (named.startsWith('text/') || named === 'application/json') ? named : 'text/plain';
    return { handling: 'text', mediaType, reason: null };
  }
  return { handling: 'refused', mediaType: 'application/octet-stream', reason: null };
}

/** The file name extension a download of this type is given, when POII knows one. */
export function extensionFor(mediaType: string): string {
  const preferred: Record<string, string> = {
    [PDF]: 'pdf', [DOCX]: 'docx', [XLSX]: 'xlsx', [PPTX]: 'pptx', 'image/jpeg': 'jpg', 'image/tiff': 'tiff', 'text/plain': 'txt',
    'text/markdown': 'md', 'application/x-ole-storage': 'bin',
  };
  if (preferred[mediaType]) return preferred[mediaType];
  return Object.entries(BY_EXTENSION).find(([, type]) => type === mediaType)?.[0] ?? 'bin';
}
