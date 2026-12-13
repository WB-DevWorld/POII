// An Office Open XML file (.docx, .xlsx, .pptx and their macro, template and show twins) is a ZIP archive of parts
// with a list of content types and relationships between the parts (ECMA-376 Part 2, Open Packaging Conventions).
// This module opens one from bytes held in memory, recognises which kind it is by its content, never by a name,
// and reads the parts an extractor asks for, as a stream of XML (ADR-0025 §1 and §8).
//
// Limits are checked before anything is unpacked: the file's size, the number of entries, each part's declared size
// and the running total of declared sizes of the parts opened (ExtractLimits: maxOfficeBytes, maxOfficeEntries,
// maxOfficePartBytes, maxOfficeUnpackedBytes). yauzl then stops a part that unpacks to anything but its declared size.
// Nothing is written to disk, and a name from the archive is only ever a lookup key.
//
// Only the parts that hold text, and the small lists that lead to them (content types, relationships, styles, the
// file's stated properties), are ever opened. Macros, embedded files, pictures and charts are counted from the
// archive's directory and never opened; targets outside the file (linked pictures, remote templates, linked workbooks)
// are counted from the relationships and never fetched.
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';
import type { ExtractLimits, Part } from './extractor.js';
import { damaged, passed, Unreadable } from './unreadable.js';
import { attr, DEFAULT_MAX_XML_DEPTH, is, NS, XmlStream, type XmlVisitor } from './xml-stream.js';

export type OfficeKind = 'docx' | 'xlsx' | 'pptx';

/** The three OOXML media types (ADR-0025 §2): a macro, template or show twin is recorded as its plain kind. */
export const OFFICE_MEDIA_TYPES: Readonly<Record<OfficeKind, string>> = Object.freeze({
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});

/** The content type of the main part decides the kind (ECMA-376 Part 1 §11-13; [MS-OFFMACRO2] for the macro twins). */
const MAIN_PART_TYPES: Readonly<Record<string, { kind: OfficeKind; macros: boolean }>> = Object.freeze({
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml': { kind: 'docx', macros: false },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml': { kind: 'docx', macros: false },
  'application/vnd.ms-word.document.macroenabled.main+xml': { kind: 'docx', macros: true },
  'application/vnd.ms-word.template.macroenabledtemplate.main+xml': { kind: 'docx', macros: true },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': { kind: 'xlsx', macros: false },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': { kind: 'xlsx', macros: false },
  'application/vnd.ms-excel.sheet.macroenabled.main+xml': { kind: 'xlsx', macros: true },
  'application/vnd.ms-excel.template.macroenabled.main+xml': { kind: 'xlsx', macros: true },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml': { kind: 'pptx', macros: false },
  'application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml': { kind: 'pptx', macros: false },
  'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml': { kind: 'pptx', macros: false },
  'application/vnd.ms-powerpoint.presentation.macroenabled.main+xml': { kind: 'pptx', macros: true },
  'application/vnd.ms-powerpoint.slideshow.macroenabled.main+xml': { kind: 'pptx', macros: true },
  'application/vnd.ms-powerpoint.template.macroenabled.main+xml': { kind: 'pptx', macros: true },
});

/** Office files POII recognises but does not read: the binary workbook (.xlsb). */
const KEPT_NOT_READ_TYPES = new Set(['application/vnd.ms-excel.sheet.binary.macroenabled.main']);

// An OLE compound file: the old formats (.doc, .xls, .ppt) and an OOXML file locked with a password, which Office
// wraps in one (ADR-0025 §1: they look alike until opened, so they share the state `locked`).
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b]);

/** What an office file holds that is never opened, run or fetched, counted (office.ts turns it into `leftOut`). */
export interface OfficeCounts {
  /** Macro parts; at least 1 for a macro-enabled file. */
  macros: number;
  embeddedFiles: number;
  pictures: number;
  /** Charts and diagrams (SmartArt), whose words live outside the page, slide or sheet. */
  charts: number;
  /** Targets outside the file that are not plain links: linked pictures, remote templates, linked files (`linked_content`). */
  linkedContent: number;
  headersFooters: number;
  trackedDeletions: number;
  formFields: number;
  /** Slides or sheets with comments, which this version does not read (the interface has no word for it yet). */
  commentsNotRead: number;
}

export const NO_COUNTS: Readonly<OfficeCounts> = Object.freeze({
  macros: 0,
  embeddedFiles: 0,
  pictures: 0,
  charts: 0,
  linkedContent: 0,
  headersFooters: 0,
  trackedDeletions: 0,
  formFields: 0,
  commentsNotRead: 0,
});

/** What one office extractor read from an opened package. */
export interface OfficeRead {
  text: string;
  parts: Part[];
  /** Counts only the extractor can know (Word's tracked deletions and form fields). */
  counts: Partial<OfficeCounts>;
}

export interface Relationship {
  id: string;
  /** The last segment of the relationship type ("officeDocument", "styles", "slide" …), the same in both flavours. */
  type: string;
  /** The part it points to, as a key of the package; null for a target outside the file or outside the package. */
  target: string | null;
  external: boolean;
}

/** A part name as a lookup key: no leading slash, lower case (part names compare without case, ECMA-376 Part 2). */
export const partKey = (name: string) => name.replace(/^\/+/, '').toLowerCase();

/** The relationships part of `source` ('' for the package itself). */
export function relsPartOf(source: string): string {
  const key = partKey(source);
  const slash = key.lastIndexOf('/');
  return slash === -1 ? `_rels/${key}.rels` : `${key.slice(0, slash)}/_rels/${key.slice(slash + 1)}.rels`;
}

/** Resolves a relationship's target against its source part; null when it leaves the package. */
export function resolveTarget(source: string, target: string): string | null {
  let path = target.split('#')[0]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  const base = path.startsWith('/') ? [] : partKey(source).split('/').slice(0, -1);
  const segments = [...base];
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else segments.push(segment);
  }
  return segments.length ? partKey(segments.join('/')) : null;
}

const lastSegment = (type: string) => type.slice(type.lastIndexOf('/') + 1);

async function* chunksOf(stream: Readable): AsyncGenerator<Buffer> {
  for await (const chunk of stream) yield chunk as Buffer;
}

export class OfficePackage {
  private readonly zip: yauzl.ZipFile;
  private readonly entries: ReadonlyMap<string, yauzl.Entry>;
  private readonly limits: ExtractLimits;
  private unpacked = 0;
  private readonly relsCache = new Map<string, Relationship[]>();
  private readonly defaults = new Map<string, string>();
  private readonly overrides = new Map<string, string>();
  private macroMain = false;
  /** The main part (word/document.xml, xl/workbook.xml, ppt/presentation.xml in files that use the usual names). */
  mainPart = '';
  kind: OfficeKind = 'docx';

  private constructor(zip: yauzl.ZipFile, entries: ReadonlyMap<string, yauzl.Entry>, limits: ExtractLimits) {
    this.zip = zip;
    this.entries = entries;
    this.limits = limits;
  }

  /**
   * Opens the package and recognises it. Throws Unreadable: `locked` for an OLE file or an encrypted entry,
   * `too_large` past the size and entry limits, `damaged` for anything that is not a readable OOXML package, and
   * `type_not_read` for an OOXML kind POII keeps without reading (.xlsb).
   */
  static async open(bytes: Uint8Array, limits: ExtractLimits): Promise<OfficePackage> {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (buffer.length > limits.maxOfficeBytes) throw passed('maxOfficeBytes', limits.maxOfficeBytes, buffer.length);
    if (buffer.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE)) throw new Unreadable('locked');
    if (!buffer.subarray(0, 2).equals(ZIP_SIGNATURE)) throw damaged();

    let zip: yauzl.ZipFile;
    try {
      zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, decodeStrings: false, validateEntrySizes: true, strictFileNames: false });
    } catch {
      throw damaged();
    }
    if (zip.entryCount > limits.maxOfficeEntries) throw passed('maxOfficeEntries', limits.maxOfficeEntries, zip.entryCount);

    const entries = new Map<string, yauzl.Entry>();
    try {
      for await (const entry of zip.eachEntry()) {
        // With decodeStrings off the name arrives as bytes. OOXML part names are ASCII; UTF-8 covers every producer.
        const raw = entry.fileName as unknown;
        const name = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        if (name.endsWith('/')) continue;
        const key = partKey(name);
        // Two entries with one name would let two readers see two different files.
        if (entries.has(key)) throw damaged();
        entries.set(key, entry);
      }
    } catch (error) {
      if (error instanceof Unreadable) throw error;
      // yauzl refuses strong encryption while it reads the directory.
      throw error instanceof Error && /encrypt/i.test(error.message) ? new Unreadable('locked') : damaged();
    }
    for (const entry of entries.values()) if (entry.isEncrypted()) throw new Unreadable('locked');

    // The content types and the package's relationships name the main part, and its content type the kind.
    const pkg = new OfficePackage(zip, entries, limits);
    await pkg.readContentTypes();
    const officeDocument = (await pkg.relationships('')).find(r => r.type === 'officeDocument' && r.target && entries.has(r.target));
    if (!officeDocument?.target) throw damaged();
    pkg.mainPart = officeDocument.target;
    const mainType = pkg.contentType(pkg.mainPart);
    if (mainType && KEPT_NOT_READ_TYPES.has(mainType)) throw new Unreadable('type_not_read');
    const known = mainType ? MAIN_PART_TYPES[mainType] : undefined;
    if (!known) throw damaged();
    pkg.kind = known.kind;
    pkg.macroMain = known.macros;
    return pkg;
  }

  get extractLimits(): Readonly<ExtractLimits> {
    return this.limits;
  }

  has(part: string): boolean {
    return this.entries.has(partKey(part));
  }

  /** The part's content type, lower case. */
  contentType(part: string): string | null {
    const key = partKey(part);
    const override = this.overrides.get(key);
    if (override !== undefined) return override;
    const dot = key.lastIndexOf('.');
    return dot === -1 ? null : (this.defaults.get(key.slice(dot + 1)) ?? null);
  }

  /** Reads one part as XML into `visitor`. A missing part is damaged. */
  async read(part: string, visitor: XmlVisitor): Promise<void> {
    const key = partKey(part);
    const entry = this.entries.get(key);
    if (!entry) throw damaged();
    const declared = entry.uncompressedSize;
    const { maxOfficePartBytes, maxOfficeUnpackedBytes } = this.limits;
    if (declared > maxOfficePartBytes) throw passed('maxOfficePartBytes', maxOfficePartBytes, declared);
    if (this.unpacked + declared > maxOfficeUnpackedBytes) throw passed('maxOfficeUnpackedBytes', maxOfficeUnpackedBytes, this.unpacked + declared);
    this.unpacked += declared;

    let stream: Readable;
    try {
      stream = await this.zip.openReadStreamPromise(entry);
    } catch {
      throw damaged();
    }
    const xml = new XmlStream(visitor, DEFAULT_MAX_XML_DEPTH);
    let decoder: TextDecoder | null = null;
    let head = Buffer.alloc(0);
    try {
      for await (const chunk of chunksOf(stream)) {
        if (decoder) {
          xml.write(decoder.decode(chunk, { stream: true }));
          continue;
        }
        // The encoding is decided by the first two bytes.
        head = Buffer.concat([head, chunk]);
        if (head.length < 2) continue;
        decoder = decoderFor(head);
        xml.write(decoder.decode(head, { stream: true }));
      }
      if (!decoder) {
        decoder = decoderFor(head);
        xml.write(decoder.decode(head, { stream: true }));
      }
      xml.write(decoder.decode());
      xml.end();
    } catch (error) {
      stream.destroy();
      if (error instanceof Unreadable) throw error;
      // A size that is not the declared one, a broken deflate stream, bytes that are not UTF-8 or UTF-16.
      throw damaged();
    }
  }

  /** The relationships of `source` ('' for the package). A source with no relationships part has none. */
  async relationships(source: string): Promise<Relationship[]> {
    const relsPart = relsPartOf(source);
    const cached = this.relsCache.get(relsPart);
    if (cached) return cached;
    const found: Relationship[] = [];
    if (this.entries.has(relsPart)) {
      await this.read(relsPart, {
        open: element => {
          if (!is(element, NS.packageRel, 'Relationship')) return;
          const id = attr(element, 'Id') ?? '';
          const type = lastSegment(attr(element, 'Type') ?? '');
          const target = attr(element, 'Target') ?? '';
          const external = (attr(element, 'TargetMode') ?? '').toLowerCase() === 'external';
          found.push({ id, type, target: external ? null : resolveTarget(source, target), external });
        },
      });
    }
    this.relsCache.set(relsPart, found);
    return found;
  }

  /** The target of the first relationship of `source` of one type that points at a part present in the package. */
  async related(source: string, type: string): Promise<string | null> {
    const rel = (await this.relationships(source)).find(r => r.type === type && r.target && this.entries.has(r.target));
    return rel?.target ?? null;
  }

  /** The target of relationship `id` of `source`, if it points at a part present in the package. */
  async target(source: string, id: string): Promise<string | null> {
    const rel = (await this.relationships(source)).find(r => r.id === id);
    return rel?.target && this.entries.has(rel.target) ? rel.target : null;
  }

  /** What the file holds that is never opened or fetched, from the directory and every relationships part. */
  async counts(): Promise<OfficeCounts> {
    const names = [...this.entries.keys()].sort();
    const count = (pattern: RegExp) => names.filter(n => pattern.test(n)).length;
    const macroParts = count(/(^|\/)vbaproject\.bin$/) + count(/^xl\/macrosheets\/[^/]+$/);
    const counts: OfficeCounts = {
      ...NO_COUNTS,
      macros: macroParts || (this.macroMain ? 1 : 0),
      embeddedFiles: count(/(^|\/)embeddings\/[^/]+$/),
      pictures: count(/(^|\/)media\/[^/]+$/),
      charts: count(/(^|\/)charts\/chart[^/]*\.xml$/) + count(/(^|\/)diagrams\/data[^/]*\.xml$/),
      headersFooters: this.kind === 'docx' ? count(/^word\/(header|footer)[^/]*\.xml$/) : 0,
      // One comments part per slide (ppt/comments/) or per sheet (xl/commentsN.xml) that has comments.
      commentsNotRead: count(/^ppt\/comments\/[^/]+\.xml$/) + count(/^xl\/comments[^/]*\.xml$/),
    };
    for (const relsPart of names.filter(n => /(^|\/)_rels\/[^/]*\.rels$/.test(n))) {
      for (const rel of await this.relationships(sourceOfRels(relsPart))) {
        if (rel.external && rel.type !== 'hyperlink') counts.linkedContent++;
      }
    }
    return counts;
  }

  close(): void {
    this.zip.close();
  }

  private async readContentTypes(): Promise<void> {
    if (!this.entries.has('[content_types].xml')) throw damaged();
    await this.read('[Content_Types].xml', {
      open: element => {
        const type = (attr(element, 'ContentType') ?? '').toLowerCase();
        if (is(element, NS.contentTypes, 'Default')) this.defaults.set((attr(element, 'Extension') ?? '').toLowerCase(), type);
        else if (is(element, NS.contentTypes, 'Override')) this.overrides.set(partKey(attr(element, 'PartName') ?? ''), type);
      },
    });
  }
}

/** The part a relationships part belongs to: "word/_rels/document.xml.rels" → "word/document.xml"; "_rels/.rels" → "". */
function sourceOfRels(relsPart: string): string {
  const slash = relsPart.lastIndexOf('/_rels/');
  const folder = slash === -1 ? '' : relsPart.slice(0, slash + 1);
  const file = relsPart.slice(relsPart.lastIndexOf('/') + 1).replace(/\.rels$/, '');
  return `${folder}${file}`;
}

/** UTF-16 when the part starts with its byte order mark, else UTF-8 (the two encodings OOXML allows). */
function decoderFor(head: Uint8Array): TextDecoder {
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true });
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true });
  return new TextDecoder('utf-8', { fatal: true });
}
