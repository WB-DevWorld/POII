// ADR-0025 PR 6 and 7: the office extractors, written against the interface of extractor.ts. Bytes in; an Extraction
// out (text layer, map, state, what the file holds that was not read, what it states about itself). They read nothing
// but the bytes given: no disk, no network, nothing run. They run inside the reading child (ADR-0025 §8), which adds the
// time and memory limits, the file's own size limit and checks the answer.
//
// Each extractor reads one kind and recognises it by the file's content (its parts list and the main part's content
// type), never by its name (ADR-0025 §1): handed another kind of office file, it answers `not_read`/`damaged` ("not the
// kind of file its name says"). `extractOffice` reads whichever kind the content says, for callers that have not
// told the kinds apart (the import library, ADR-0025 PR 9).
//
// Their names, versions and libraries are in office-info.ts, which registry.ts reads without loading this file.
import {
  LEFT_OUT_KINDS,
  MAX_PART_NAME,
  notRead,
  NOTHING_STATED,
  tooLarge,
  type Extraction,
  type Extractor,
  type ExtractLimits,
  type LeftOut,
  type LeftOutKind,
  type Stated,
} from './extractor.js';
import { readDocx } from './docx.js';
import { DOCX_EXTRACTOR, OFFICE_MEDIA_TYPES, PPTX_EXTRACTOR, type OfficeKind } from './office-info.js';
import { NO_COUNTS, OfficePackage, type OfficeCounts, type OfficeRead } from './office-package.js';
import { readPptx } from './pptx.js';
import { readXlsx, XLSX_EXTRACTOR } from './xlsx.js';
import { cleanText, shortName } from './text-layer.js';
import { damaged, Unreadable } from './unreadable.js';
import { is } from './xml-stream.js';

type Reader = (pkg: OfficePackage) => Promise<OfficeRead>;

const READERS: Readonly<Partial<Record<OfficeKind, Reader>>> = Object.freeze({ docx: readDocx, pptx: readPptx, xlsx: readXlsx });

export const docxExtractor: Extractor = Object.freeze({
  ...DOCX_EXTRACTOR,
  extract: (bytes: Uint8Array, limits: ExtractLimits) => run(bytes, limits, 'docx'),
});

export const pptxExtractor: Extractor = Object.freeze({
  ...PPTX_EXTRACTOR,
  extract: (bytes: Uint8Array, limits: ExtractLimits) => run(bytes, limits, 'pptx'),
});

export const xlsxExtractor: Extractor = Object.freeze({
  ...XLSX_EXTRACTOR,
  mediaTypes: Object.freeze([OFFICE_MEDIA_TYPES.xlsx]),
  extract: (bytes: Uint8Array, limits: ExtractLimits) => run(bytes, limits, 'xlsx'),
});

/** Reads a Word, Excel or PowerPoint file, whichever its content says it is. */
export function extractOffice(bytes: Uint8Array, limits: ExtractLimits): Promise<Extraction> {
  return run(bytes, limits, null);
}

async function run(bytes: Uint8Array, limits: ExtractLimits, expected: OfficeKind | null): Promise<Extraction> {
  let pkg: OfficePackage | null = null;
  let mediaType: string | null = null;
  let counts: OfficeCounts = NO_COUNTS;
  let stated: Stated = NOTHING_STATED;
  try {
    pkg = await OfficePackage.open(bytes, limits);
    mediaType = OFFICE_MEDIA_TYPES[pkg.kind];
    if (expected && pkg.kind !== expected) throw damaged();
    counts = await pkg.counts();
    stated = await statedProperties(pkg);
    const read = READERS[pkg.kind];
    if (!read) throw new Unreadable('type_not_read');
    const result = await read(pkg);
    counts = { ...counts, ...result.counts };
    const leftOut = leftOutFrom(counts);
    // A file with no text lists its slides or sheets, each with none, so the Reader can say so one by one.
    if (result.text === '') return notRead('no_text', { mediaType, parts: result.parts, leftOut, stated });
    const noText = result.parts.some(p => p.state === 'no_text');
    return { state: noText ? 'read_in_part' : 'read', reason: null, limit: null, mediaType, text: result.text, parts: result.parts, leftOut, stated };
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    const leftOut = leftOutFrom(counts);
    if (error.reason === 'too_large' && error.limit) return tooLarge(error.limit, { mediaType, leftOut, stated });
    return notRead(error.reason === 'too_large' ? 'damaged' : error.reason, { mediaType, leftOut, stated });
  } finally {
    pkg?.close();
  }
}

/**
 * Where each kind of the interface's `leftOut` comes from. Targets outside the file that are not plain links (a
 * linked picture, a remote template, a linked file; never fetched, ADR-0025 §8) are `linked_content` (§12 test 11).
 * Counted but not in it, for want of a kind (said in the PR): unread comments on slides and sheets. Diagrams
 * (SmartArt) count as charts: their words, too, live outside the page.
 */
const LEFT_OUT_FROM: Readonly<Record<LeftOutKind, keyof OfficeCounts>> = Object.freeze({
  pictures: 'pictures',
  charts: 'charts',
  embedded_files: 'embeddedFiles',
  macros: 'macros',
  headers_footers: 'headersFooters',
  tracked_deletions: 'trackedDeletions',
  form_fields: 'formFields',
  linked_content: 'linkedContent',
});

/** The interface's `leftOut`, in its own order of kinds: each kind the file holds, with its count. */
export function leftOutFrom(counts: OfficeCounts): LeftOut {
  const leftOut: LeftOut = {};
  for (const kind of LEFT_OUT_KINDS) {
    const count = counts[LEFT_OUT_FROM[kind]];
    if (count > 0) leftOut[kind] = count;
  }
  return leftOut;
}

const CORE = {
  dc: ['http://purl.org/dc/elements/1.1/'],
  terms: ['http://purl.org/dc/terms/'],
};

/** An ISO 8601 date and time as the file gives it (W3CDTF), in one form; null when it is not one. */
function isoDate(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value.trim());
  if (!m) return null;
  // A time with no zone is read as UTC, so the result never depends on the server's time zone.
  const text = m[4] ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? '00'}${m[7] ?? ''}${m[8] ?? 'Z'}` : `${m[1]}-${m[2]}-${m[3]}T00:00:00Z`;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * What the file states about itself (docProps/core.xml: title, creator, created, modified), kept as data (ADR-0025
 * §2). A file that states nothing, or whose properties part cannot be read, states nothing; it is still read.
 */
async function statedProperties(pkg: OfficePackage): Promise<Stated> {
  const part = await pkg.related('', 'core-properties');
  if (!part) return NOTHING_STATED;
  const found: Record<keyof Stated, string[]> = { title: [], author: [], created: [], modified: [] };
  let field: keyof Stated | null = null;
  try {
    await pkg.read(part, {
      open: (el, path) => {
        if (path.length !== 2) return;
        if (is(el, CORE.dc, 'title')) field = 'title';
        else if (is(el, CORE.dc, 'creator')) field = 'author';
        else if (is(el, CORE.terms, 'created')) field = 'created';
        else if (is(el, CORE.terms, 'modified')) field = 'modified';
      },
      close: (_el, path) => {
        if (path.length === 2) field = null;
      },
      text: text => {
        if (field) found[field].push(text);
      },
    });
  } catch (error) {
    if (error instanceof Unreadable && error.reason === 'too_large') throw error;
    return NOTHING_STATED;
  }
  const words = (key: 'title' | 'author') => {
    const value = shortName(cleanText(found[key].join('')), MAX_PART_NAME);
    return value === '' ? null : value;
  };
  return { title: words('title'), author: words('author'), created: isoDate(found.created.join('')), modified: isoDate(found.modified.join('')) };
}
