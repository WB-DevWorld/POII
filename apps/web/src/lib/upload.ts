// Pure helpers for uploads: text files, and the files POII keeps as files (ADR-0025).

/** Media type for an uploaded text file; browsers often leave `.md` untyped. */
export function guessMediaType(fileName: string, browserType: string | null | undefined): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'text/markdown';
  if (lower.endsWith('.json')) return 'application/json';
  if (browserType && browserType.length <= 100) return browserType;
  return 'text/plain';
}

// ----- is the chosen file text? -----------------------------------------------------------------------------------
// A source is kept for good as text (sources are immutable), and its text is searched and quoted. So a chosen file is
// judged by its content, never by its name or by what the browser calls it: the form's `accept` list is only a hint,
// and a PDF named notes.txt is still a PDF. A file that is not text saved as UTF-8 is never stored as text.
//
// ADR-0025 §1: a PDF, a Word, Excel or PowerPoint file, a picture, an RTF file or an e-book is brought in as a file
// (KEPT_KINDS): POII keeps its original unchanged and reads its text when it can; the API recognises it again by its
// content. Sound, video, archives and anything else that is not text are refused before anything is saved, as POII
// does not keep them.

/** What a file that is not text is, as far as its first bytes say. */
export type FileKind = 'pdf' | 'office' | 'zip' | 'picture' | 'sound_or_video' | 'archive' | 'rich_text' | 'ebook';

/** The kinds POII keeps as files (ADR-0025 §1): brought in from an upload, not refused. */
export const KEPT_KINDS: ReadonlySet<FileKind> = new Set<FileKind>(['pdf', 'office', 'picture', 'rich_text', 'ebook']);

export type UploadReading =
  | { ok: true; text: string }
  /** No bytes, or nothing but spaces and line ends. */
  | { ok: false; reason: 'empty' }
  /** A known kind of file that is not plain text. */
  | { ok: false; reason: 'kind'; kind: FileKind }
  /** Text, but not saved as UTF-8; `savedAs` when the file itself shows how. */
  | { ok: false; reason: 'not_utf8'; savedAs?: 'UTF-16' | 'UTF-32' }
  /** Not text, of no kind known here. */
  | { ok: false; reason: 'binary' };

export type UploadRefused = Exclude<UploadReading, { ok: true }>;

const ascii = (text: string) => Array.from(text, c => c.charCodeAt(0));
const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0) =>
  bytes.length >= at + signature.length && signature.every((byte, i) => bytes[at + i] === byte);
const textAt = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));

/** Openings that settle what a file is on their own: no text file starts with one of these. */
const SURE: readonly (readonly [FileKind, readonly number[]])[] = [
  ['rich_text', ascii('{\\rtf1')],
  ['office', [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]], // Word, Excel and PowerPoint before 2007
  ['picture', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]], // PNG
  ['picture', [0xff, 0xd8, 0xff]], // JPEG
  ['picture', [0x49, 0x49, 0x2a, 0x00]], // TIFF
  ['picture', [0x4d, 0x4d, 0x00, 0x2a]],
  ['sound_or_video', [0x1a, 0x45, 0xdf, 0xa3]], // Matroska, WebM
  ['archive', [0x1f, 0x8b, 0x08]], // gzip
  ['archive', [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]], // 7z
  ['archive', [...ascii('Rar!'), 0x1a, 0x07]],
  ['archive', [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]], // xz
];

/** A kind the opening bytes prove, whatever follows them. A PDF or an RTF file can be all plain letters. */
function sureKind(bytes: Uint8Array): FileKind | null {
  if (startsWith(bytes, ascii('%PDF-')) && /^\d\.\d/.test(textAt(bytes, 5, 3))) return 'pdf';
  for (const [kind, signature] of SURE) if (startsWith(bytes, signature)) return kind;
  // ZIP: a .docx, .xlsx, .pptx or OpenDocument file is a ZIP whose first entries say so.
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08])) {
    const head = textAt(bytes, 0, 4096);
    if (head.includes('mimetypeapplication/epub+zip')) return 'ebook';
    return head.includes('[Content_Types].xml') || head.includes('mimetypeapplication/vnd.oasis.opendocument') ? 'office' : 'zip';
  }
  return null;
}

/**
 * A kind whose opening is ordinary letters ("GIF89a", "RIFF", "ID3"), which a sentence could also start with. It only
 * names the kind of a file already found not to be text; it never refuses one. The short ones also need the bytes
 * that follow them in a real file, so that "BMW …" in an older encoding is not called a picture.
 */
function likelyKind(bytes: Uint8Array): FileKind | null {
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'picture';
  if (startsWith(bytes, ascii('BM')) && startsWith(bytes, [0, 0, 0, 0], 6)) return 'picture';
  if (startsWith(bytes, ascii('RIFF')) && bytes.length >= 12) {
    const form = textAt(bytes, 8, 4);
    if (form === 'WEBP') return 'picture';
    if (form === 'WAVE' || form === 'AVI ') return 'sound_or_video';
  }
  // MP4, QuickTime, HEIC and AVIF: a size, then "ftyp" and the brand.
  if (bytes[0] === 0 && startsWith(bytes, ascii('ftyp'), 4) && bytes.length >= 12) {
    return /^(hei[cfsx]|hev[cx]|mif1|msf1|avi[fs])$/.test(textAt(bytes, 8, 4)) ? 'picture' : 'sound_or_video';
  }
  if (startsWith(bytes, [...ascii('OggS'), 0]) || (startsWith(bytes, ascii('fLaC')) && bytes.length > 4 && (bytes[4]! & 0x7f) === 0)) return 'sound_or_video';
  if (startsWith(bytes, ascii('ID3')) && bytes.length > 4 && bytes[3]! <= 4 && bytes[4] === 0) return 'sound_or_video';
  if (startsWith(bytes, ascii('BZh')) && startsWith(bytes, ascii('1AY&SY'), 4)) return 'archive'; // bzip2
  if (startsWith(bytes, ascii('ustar'), 257)) return 'archive'; // tar
  return null;
}

/** UTF-16 without a mark at the start: every second byte of Latin text is zero, always on the same side. */
function looksUtf16(bytes: Uint8Array): boolean {
  const pairs = Math.floor(Math.min(bytes.length, 4096) / 2);
  if (pairs < 2) return false;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < pairs; i++) {
    if (bytes[2 * i] === 0) even++;
    if (bytes[2 * i + 1] === 0) odd++;
  }
  return Math.max(even, odd) >= pairs * 0.6 && Math.min(even, odd) <= pairs * 0.02;
}

/** Control characters text does not hold: all below a space except tab, line ends, form feed and escape. */
const isStrayControl = (code: number) => (code < 0x20 && (code < 0x09 || code > 0x0d) && code !== 0x1b) || code === 0x7f;

/** How much of a file is looked at to tell text with a stray control character from a file that is not text. */
const SAMPLE = 65_536;
/** A few stray control characters are still text; more than four, and more than one in fifty, are not. */
const tooManyControls = (controls: number, sampled: number) => controls > 4 && controls > sampled / 50;

/** Why bytes that are not UTF-8 text were refused. `decoded`: they are valid UTF-8, but not text. */
function refused(bytes: Uint8Array, decoded: boolean): UploadRefused {
  const kind = likelyKind(bytes);
  if (kind) return { ok: false, reason: 'kind', kind };
  if (looksUtf16(bytes)) return { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' };
  if (decoded) return { ok: false, reason: 'binary' };
  // Text in an older encoding (Windows-1252, Latin-1) has no zero bytes and next to no control bytes.
  const sample = bytes.subarray(0, SAMPLE);
  let controls = 0;
  for (const byte of sample) {
    if (byte === 0) return { ok: false, reason: 'binary' };
    if (isStrayControl(byte)) controls++;
  }
  return tooManyControls(controls, sample.length) ? { ok: false, reason: 'binary' } : { ok: false, reason: 'not_utf8' };
}

/**
 * Reads the bytes of a chosen file as text, or says why it is not text POII can keep. Only UTF-8 is accepted (with or
 * without a mark at the start, in any script, with emoji), and it is decoded strictly: a byte that is not UTF-8
 * refuses the file instead of becoming a "�" that would stay in the source for good. For a file that is accepted,
 * the text is exactly what `File.text()` gives.
 */
export function readTextUpload(bytes: Uint8Array): UploadReading {
  if (bytes.length === 0) return { ok: false, reason: 'empty' };
  const kind = sureKind(bytes);
  if (kind) return { ok: false, reason: 'kind', kind };
  // The marks UTF-32 and UTF-16 text starts with. Neither is valid UTF-8.
  if (startsWith(bytes, [0xff, 0xfe, 0x00, 0x00]) || startsWith(bytes, [0x00, 0x00, 0xfe, 0xff])) return { ok: false, reason: 'not_utf8', savedAs: 'UTF-32' };
  if (startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff])) return { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' };

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return refused(bytes, false);
  }
  // A zero character cannot be stored, and text does not hold one.
  if (text.includes('\u0000')) return refused(bytes, true);
  const sampled = Math.min(text.length, SAMPLE);
  let controls = 0;
  for (let i = 0; i < sampled; i++) if (isStrayControl(text.charCodeAt(i))) controls++;
  if (tooManyControls(controls, sampled)) return refused(bytes, true);
  if (!text.trim()) return { ok: false, reason: 'empty' };
  return { ok: true, text };
}

/** True when the start of a file reads as UTF-8 text, a character cut at its end allowed, with no zero character. */
function startsAsText(head: Uint8Array): boolean {
  if (head.includes(0)) return false;
  for (let cut = 0; cut <= Math.min(3, head.length); cut++) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, head.length - cut));
      return true;
    } catch {
      // a character cut at the end of the sample: try one byte shorter
    }
  }
  return false;
}

/**
 * The kind of a file POII keeps as a file (KEPT_KINDS), from its first bytes (the first 4 KB are enough), or null:
 * the file is text, or a kind that is refused. The browser decides with it whether to send a chosen file in parts
 * (ADR-0017); the server reads the whole file with readTextUpload, and the API recognises it again by its content.
 */
export function keptFileKind(head: Uint8Array): FileKind | null {
  if (head.length === 0) return null;
  const kind = sureKind(head) ?? (startsAsText(head) ? null : likelyKind(head));
  return kind && KEPT_KINDS.has(kind) ? kind : null;
}

/** The code a refused file is shown under (`data-code` on the notice): the file is empty, or it is not text. */
export const uploadRefusalCode = (reading: UploadRefused) => (reading.reason === 'empty' ? 'file_empty' : 'file_not_text');

/** The file's name as a message shows it: no control characters, and not longer than a line. */
function shownName(fileName: string): string {
  const clean = fileName.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!clean) return 'The file';
  return `"${clean.length > 80 ? `${clean.slice(0, 79)}…` : clean}"`;
}

/**
 * What the file is, and why it was refused. A kind POII keeps as a file (KEPT_KINDS) is refused only where a source is
 * text, as a new version of it: a new version of a text source is text too (ADR-0025 §5).
 */
const WHAT_IT_IS: Record<FileKind, string> = {
  pdf: 'is a PDF, and this source is text, so a new version of it must be text too',
  office: 'is a Word, Excel, PowerPoint or similar office file, and this source is text, so a new version of it must be text too',
  zip: 'is a ZIP file, and this form cannot open one',
  picture: 'is a picture, and this source is text, so a new version of it must be text too',
  sound_or_video: 'is a sound or video file, and POII does not keep those',
  archive: 'is a packed archive, and this form cannot open one',
  rich_text: 'is a rich text (RTF) file, and this source is text, so a new version of it must be text too',
  ebook: 'is an e-book (EPUB), and this source is text, so a new version of it must be text too',
};

const COPY_OR_SAVE_AS_TEXT = 'Copy its text and paste it here, or save it as a text or Markdown file and choose that.';
/** For a kind POII keeps as a file, refused as a new version of a text source. */
const AS_ITS_OWN = 'Bring the file in as a source of its own under "Add a source", or copy its text and paste it here.';

const HOW_TO_FIX: Record<FileKind, string> = {
  pdf: AS_ITS_OWN,
  office: AS_ITS_OWN,
  zip: 'If it is a ChatGPT or Claude export, bring it in under Import ("Bring in an export or files"). Otherwise unpack it and choose a file from it.',
  picture: AS_ITS_OWN,
  sound_or_video: 'Paste a written copy of what is said instead.',
  archive: 'Unpack it and choose a file from it.',
  rich_text: AS_ITS_OWN,
  ebook: AS_ITS_OWN,
};

const TAKEN_TODAY =
  'POII takes pasted text, text and Markdown files, PDFs, Word, Excel and PowerPoint files, pictures, and ChatGPT or Claude exports (under Import).';

/**
 * Why a chosen file was refused, in plain words (ADR-0014 §3): what is wrong with it, that nothing was saved, and how
 * to bring its text in today.
 */
export function uploadRefusal(fileName: string, reading: UploadRefused): string {
  const name = shownName(fileName);
  switch (reading.reason) {
    case 'empty':
      return `${name} is empty: there is no text in it. Nothing was saved. Choose a file with text in it, or paste the text here.`;
    case 'kind':
      return `${name} ${WHAT_IT_IS[reading.kind]}. Nothing was saved. ${HOW_TO_FIX[reading.kind]}${reading.kind === 'zip' || KEPT_KINDS.has(reading.kind) ? '' : ` ${TAKEN_TODAY}`}`;
    case 'not_utf8':
      return `${name} is text, but it is saved as ${reading.savedAs ?? 'something other than UTF-8'}, and POII reads only UTF-8 today. Nothing was saved, because some of its characters would have been stored broken for good. Save it again as UTF-8 in a text editor (in Notepad: Save as, then Encoding: UTF-8) and choose it again, or paste the text here.`;
    case 'binary':
      return `${name} is not a text file, and POII does not keep this kind of file. Nothing was saved. ${COPY_OR_SAVE_AS_TEXT} ${TAKEN_TODAY}`;
  }
}
