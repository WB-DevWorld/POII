// poii.backup v2 (docs/backup-format.md): one gzip-compressed stream of newline-delimited JSON. Lines are written and
// read one at a time, so memory stays flat whatever the size of the workspace:
//
//   {"format":"poii.backup","formatVersion":2,"workspace":{…},"generatedAt":"…","poiiVersion":"…",…}   header
//   {"t":"<table>","r":{…row…}}                                   one line per row, tables in restore order
//   {"t":"source_revision","r":{…},"o":"<sha256>"}                 a row whose original bytes are in storage
//   {"o":"<sha256>","part":0,"of":2,"b":"<base64>"}               the original, once per SHA-256, in parts
//   {"trailer":{"counts":{…},"originals":{…},"lines":n,"sha256":"…"}}   counts, and the SHA-256 of every byte before it
//
// Nothing here touches the database or storage: the service feeds rows in and takes rows out.
import { createHash } from 'node:crypto';
import { constants as bufferConstants } from 'node:buffer';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

export const BACKUP_FORMAT = 'poii.backup';
export const STREAM_VERSION = 2;
/** Bytes of an original per line (before base64): a few MB, so no line is ever huge because of an original. */
export const ORIGINAL_PART_BYTES = 4 * 1024 * 1024;
/** File name suffix and media type of a v2 backup. */
export const STREAM_SUFFIX = '.poii-backup.ndjson.gz';
export const STREAM_MEDIA_TYPE = 'application/gzip';
/** The longest line a reader accepts: the longest string Node can hold (one row is parsed as one string). */
export const MAX_LINE_BYTES = Math.min(bufferConstants.MAX_STRING_LENGTH, 1024 * 1024 * 1024);

const SHA256 = /^[0-9a-f]{64}$/;

export interface StreamHeader {
  format: typeof BACKUP_FORMAT;
  formatVersion: typeof STREAM_VERSION;
  /** The backed-up workspace; a restore creates it with this id. */
  workspace: { id: string; name: string; createdAt: string };
  generatedAt: string;
  /** The POII build that wrote it (GIT_SHA). */
  poiiVersion: string;
  /** The export_run id of this backup. */
  backupId: string;
  /** Tables in the order their rows follow. */
  tables: string[];
  originalPartBytes: number;
}

export interface StreamTrailer {
  /** Rows per table (every table of the header, zero included). */
  counts: Record<string, number>;
  /** Distinct originals and their bytes. */
  originals: { count: number; byteLength: number };
  /** Lines before the trailer, the header included. */
  lines: number;
  /** SHA-256 (hex) of every byte before the trailer line, uncompressed. */
  sha256: string;
}

/** A backup that cannot be read: wrong format, cut short, edited, or not matching its trailer. */
export class BackupFormatError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

/** Turns rows and originals into lines; counts them and hashes every byte it hands out until the trailer. */
export class StreamEncoder {
  private readonly hash = createHash('sha256');
  private readonly counts: Record<string, number> = {};
  private originals = { count: 0, byteLength: 0 };
  private lines = 0;

  constructor(private readonly tables: readonly string[]) {
    for (const t of tables) this.counts[t] = 0;
  }

  private line(value: unknown): Buffer {
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
    this.hash.update(bytes);
    this.lines++;
    return bytes;
  }

  header(header: StreamHeader): Buffer {
    return this.line(header);
  }

  row(table: string, row: Record<string, unknown>, original?: string): Buffer {
    if (!(table in this.counts)) throw new Error(`Table ${table} is not in the header`);
    this.counts[table]!++;
    return this.line(original ? { t: table, r: row, o: original } : { t: table, r: row });
  }

  /** One part of an original. Call with part 0 … of-1 in order, right after the row that names it first. */
  originalPart(sha256: string, part: number, of: number, bytes: Uint8Array): Buffer {
    if (part === 0) this.originals.count++;
    this.originals.byteLength += bytes.byteLength;
    return this.line({ o: sha256, part, of, b: Buffer.from(bytes).toString('base64') });
  }

  /** The last line. Not part of its own hash. */
  trailer(): { bytes: Buffer; trailer: StreamTrailer } {
    const trailer: StreamTrailer = { counts: { ...this.counts }, originals: { ...this.originals }, lines: this.lines, sha256: this.hash.digest('hex') };
    return { bytes: Buffer.from(`${JSON.stringify({ trailer })}\n`, 'utf8'), trailer };
  }

  get rowCounts(): Readonly<Record<string, number>> {
    return this.counts;
  }
}

/** Joins small buffers into pieces of about `size` bytes, so a compressor gets fewer, larger writes. */
export async function* coalesce(source: AsyncIterable<Buffer>, size = 256 * 1024): AsyncGenerator<Buffer> {
  let pending: Buffer[] = [];
  let bytes = 0;
  for await (const piece of source) {
    pending.push(piece);
    bytes += piece.byteLength;
    if (bytes >= size) {
      yield pending.length === 1 ? pending[0]! : Buffer.concat(pending, bytes);
      pending = [];
      bytes = 0;
    }
  }
  if (bytes) yield Buffer.concat(pending, bytes);
}

/**
 * Splits a byte stream into lines (without the newline). Every line must end with a newline: bytes after the last
 * newline mean the file was cut short. A line longer than `maxLineBytes` is refused.
 */
export async function* splitLines(source: AsyncIterable<Uint8Array>, maxLineBytes = MAX_LINE_BYTES): AsyncGenerator<Buffer> {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  for await (const raw of source) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    let start = 0;
    for (let at = chunk.indexOf(10, start); at !== -1; at = chunk.indexOf(10, start)) {
      const piece = chunk.subarray(start, at);
      if (pendingBytes + piece.byteLength > maxLineBytes) throw new BackupFormatError('line_too_long', 'A line of the backup is longer than POII can read');
      yield pendingBytes ? Buffer.concat([...pending, piece], pendingBytes + piece.byteLength) : piece;
      pending = [];
      pendingBytes = 0;
      start = at + 1;
    }
    if (start < chunk.byteLength) {
      const rest = chunk.subarray(start);
      pendingBytes += rest.byteLength;
      if (pendingBytes > maxLineBytes) throw new BackupFormatError('line_too_long', 'A line of the backup is longer than POII can read');
      // Copy: the source may reuse its buffer.
      pending.push(Buffer.from(rest));
    }
  }
  if (pendingBytes) throw new BackupFormatError('truncated', 'The backup ends in the middle of a line: the file was cut short');
}

/** Decompresses a gzip stream; a cut or damaged file becomes a BackupFormatError. */
export async function* gunzip(source: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  const unzip = createGunzip();
  const input = Readable.from(source, { objectMode: false });
  input.on('error', error => unzip.destroy(error));
  input.pipe(unzip);
  try {
    for await (const chunk of unzip) yield chunk as Buffer;
  } catch (error) {
    if (error instanceof BackupFormatError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'Z_BUF_ERROR' || /unexpected end of file/i.test(String((error as Error).message))) {
      throw new BackupFormatError('truncated', 'The backup file was cut short (its compressed data ends early)');
    }
    if (code?.startsWith('Z_')) throw new BackupFormatError('damaged', 'The backup file is damaged (its compressed data cannot be read)');
    throw error;
  } finally {
    input.destroy();
    unzip.destroy();
  }
}

export type StreamEntry =
  | { kind: 'header'; header: StreamHeader }
  /** `original`: the SHA-256 of this row's original; `originalFollows`: its bytes come next (first time seen). */
  | { kind: 'row'; table: string; row: Record<string, unknown>; original: string | null; originalFollows: boolean; bytes: number }
  | { kind: 'trailer'; trailer: StreamTrailer };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Reads a v2 stream (already decompressed) entry by entry and checks everything the format promises: the header first,
 * rows grouped by table in the header's order, each original right after the first row naming it, in consecutive parts
 * whose bytes hash to its name, and a trailer whose counts and SHA-256 match what came before it, with nothing after.
 * Any mismatch throws a BackupFormatError. After a row with `originalFollows`, read the bytes with `originalBytes()`
 * (or skip them: the next `next()` still reads and checks them).
 */
export class StreamReader {
  private readonly lines: AsyncIterator<Buffer>;
  private readonly hash = createHash('sha256');
  private header: StreamHeader | null = null;
  private tableIndex = -1;
  private readonly counts: Record<string, number> = {};
  private readonly seen = new Set<string>();
  private originals = { count: 0, byteLength: 0 };
  private lineCount = 0;
  /** An original whose parts come next and have not been read yet. */
  private pendingOriginal: string | null = null;
  private finished = false;

  constructor(lines: AsyncIterable<Buffer>) {
    this.lines = lines[Symbol.asyncIterator]();
  }

  private async nextLine(): Promise<Buffer | null> {
    const step = await this.lines.next();
    return step.done ? null : step.value;
  }

  private parse(line: Buffer): Record<string, unknown> {
    let value: unknown;
    try {
      value = JSON.parse(line.toString('utf8'));
    } catch {
      throw new BackupFormatError('damaged', `Line ${this.lineCount + 1} of the backup is not valid JSON`);
    }
    if (!isObject(value)) throw new BackupFormatError('damaged', `Line ${this.lineCount + 1} of the backup is not a JSON object`);
    return value;
  }

  private take(line: Buffer): void {
    this.hash.update(line);
    this.hash.update('\n');
    this.lineCount++;
  }

  get headerLine(): StreamHeader | null {
    return this.header;
  }

  /** Stops reading and lets go of the source (a file stays open otherwise until it is collected). */
  async close(): Promise<void> {
    await this.lines.return?.(undefined);
  }

  async next(): Promise<StreamEntry | null> {
    if (this.finished) return null;
    if (this.pendingOriginal) for await (const _ of this.originalBytes()) void _;
    const line = await this.nextLine();
    if (line === null) throw new BackupFormatError('truncated', 'The backup ends before its trailer: the file was cut short');
    const value = this.parse(line);

    if (!this.header) {
      if (value.format !== BACKUP_FORMAT) throw new BackupFormatError('not_a_backup', 'This file is not a POII backup');
      if (value.formatVersion !== STREAM_VERSION) throw new BackupFormatError('unsupported_version', `This backup has format version ${String(value.formatVersion)}; this reader takes version ${STREAM_VERSION}`);
      const ws = value.workspace;
      if (!isObject(ws) || typeof ws.id !== 'string' || typeof ws.name !== 'string' || typeof ws.createdAt !== 'string'
        || !Array.isArray(value.tables) || !value.tables.every(t => typeof t === 'string')) {
        throw new BackupFormatError('damaged', 'The backup header is incomplete');
      }
      this.header = value as unknown as StreamHeader;
      for (const t of this.header.tables) this.counts[t] = 0;
      this.take(line);
      return { kind: 'header', header: this.header };
    }

    if ('trailer' in value) {
      const trailer = value.trailer;
      if (!isObject(trailer) || !isObject(trailer.counts) || typeof trailer.sha256 !== 'string') throw new BackupFormatError('damaged', 'The backup trailer is incomplete');
      const digest = this.hash.digest('hex');
      if (trailer.sha256 !== digest) throw new BackupFormatError('hash_mismatch', 'The backup does not match its own checksum: it was changed or damaged after it was made');
      const expected = trailer.counts as Record<string, unknown>;
      for (const name of new Set([...Object.keys(expected), ...Object.keys(this.counts)])) {
        if ((expected[name] ?? 0) !== (this.counts[name] ?? 0)) {
          throw new BackupFormatError('count_mismatch', `The backup says it holds ${String(expected[name] ?? 0)} rows of ${name} but ${this.counts[name] ?? 0} were read`);
        }
      }
      const originals = isObject(trailer.originals) ? trailer.originals : {};
      if (originals.count !== this.originals.count || originals.byteLength !== this.originals.byteLength) {
        throw new BackupFormatError('count_mismatch', 'The originals in the backup do not match its trailer');
      }
      if (trailer.lines !== this.lineCount) throw new BackupFormatError('count_mismatch', 'The number of lines does not match the backup trailer');
      if ((await this.nextLine()) !== null) throw new BackupFormatError('damaged', 'The backup has data after its trailer');
      this.finished = true;
      return { kind: 'trailer', trailer: trailer as unknown as StreamTrailer };
    }

    if (typeof value.t === 'string') {
      const index = this.header.tables.indexOf(value.t);
      if (index === -1) throw new BackupFormatError('damaged', `The backup has rows of ${value.t}, a table its header does not list`);
      if (index < this.tableIndex) throw new BackupFormatError('damaged', `Rows of ${value.t} appear after rows of a later table`);
      if (!isObject(value.r)) throw new BackupFormatError('damaged', `A row of ${value.t} is not an object`);
      this.tableIndex = index;
      this.counts[value.t]!++;
      this.take(line);
      let original: string | null = null;
      let originalFollows = false;
      if (value.o !== undefined) {
        if (typeof value.o !== 'string' || !SHA256.test(value.o)) throw new BackupFormatError('damaged', `A row of ${value.t} names an original that is not a SHA-256`);
        original = value.o;
        originalFollows = !this.seen.has(original);
        if (originalFollows) {
          this.seen.add(original);
          this.pendingOriginal = original;
        }
      }
      return { kind: 'row', table: value.t, row: value.r, original, originalFollows, bytes: line.byteLength };
    }

    if (typeof value.o === 'string') throw new BackupFormatError('damaged', 'The backup has original bytes that no row names');
    throw new BackupFormatError('damaged', `Line ${this.lineCount + 1} of the backup is neither a row, an original nor the trailer`);
  }

  /** The bytes of the original the last row announced, part by part; throws if they do not hash to its SHA-256. */
  async *originalBytes(): AsyncGenerator<Buffer> {
    const sha256 = this.pendingOriginal;
    if (!sha256) return;
    this.pendingOriginal = null;
    const hash = createHash('sha256');
    for (let part = 0, of = 1; part < of; part++) {
      const line = await this.nextLine();
      if (line === null) throw new BackupFormatError('truncated', 'The backup ends in the middle of an original: the file was cut short');
      const value = this.parse(line);
      if (value.o !== sha256 || value.part !== part || typeof value.b !== 'string' || !Number.isInteger(value.of) || (value.of as number) < 1) {
        throw new BackupFormatError('damaged', `Part ${part} of original ${sha256.slice(0, 12)}… is missing or out of order`);
      }
      if (part === 0) of = value.of as number;
      else if (value.of !== of) throw new BackupFormatError('damaged', `The parts of original ${sha256.slice(0, 12)}… disagree on their number`);
      this.take(line);
      const bytes = Buffer.from(value.b, 'base64');
      hash.update(bytes);
      this.originals.byteLength += bytes.byteLength;
      yield bytes;
    }
    this.originals.count++;
    if (hash.digest('hex') !== sha256) throw new BackupFormatError('original_mismatch', `Original ${sha256.slice(0, 12)}… does not match its SHA-256: the backup was changed or damaged`);
  }
}

/**
 * The first bytes of an age-encrypted file (https://age-encryption.org/v1), binary or armored. The scheduled runner
 * encrypts what it sends off the server this way (ADR-0015 §8, `age-stage.ts`); the format inside is unchanged.
 */
export const AGE_MAGIC = 'age-encryption.org/v1\n';
export const AGE_ARMOR_BEGIN = '-----BEGIN AGE ENCRYPTED FILE-----';

/** Why POII refuses an encrypted backup: it never receives the private key that opens one. */
export const ENCRYPTED_BACKUP_MESSAGE = 'This backup is encrypted (age). POII never receives the private key that opens it: decrypt the file on your own computer first (for example `age -d -i <your key file> -o backup.ndjson.gz <file>.age`), then restore the decrypted .ndjson.gz file';

/** What kind of backup a byte stream holds, from its first bytes. `age`: an encrypted file, to be decrypted first. */
export type BackupKind = 'v2-gzip' | 'v2-plain' | 'v1-json' | 'age';

/** Looks at the first bytes (gzip magic, age's first line, or a first JSON line naming format version 2) without consuming the stream. */
export async function sniffBackup(source: AsyncIterable<Uint8Array>): Promise<{ kind: BackupKind; stream: AsyncIterable<Uint8Array>; close: () => Promise<void> }> {
  const iterator = source[Symbol.asyncIterator]();
  const head: Uint8Array[] = [];
  let bytes = 0;
  let ended = false;
  while (bytes < 64 * 1024) {
    const step = await iterator.next();
    if (step.done) {
      ended = true;
      break;
    }
    head.push(step.value);
    bytes += step.value.byteLength;
  }
  const first = Buffer.concat(head.map(h => Buffer.from(h.buffer, h.byteOffset, h.byteLength)));
  const stream = (async function* replay() {
    try {
      if (first.byteLength) yield first;
      if (!ended) for (let step = await iterator.next(); !step.done; step = await iterator.next()) yield step.value;
    } finally {
      if (!ended) await iterator.return?.(undefined);
    }
  })();
  /** For a caller that only looked: lets go of the source. */
  const close = async () => {
    await stream.return(undefined);
    if (!ended) await iterator.return?.(undefined);
  };
  if (first.byteLength >= 2 && first[0] === 0x1f && first[1] === 0x8b) return { kind: 'v2-gzip', stream, close };
  const start = first.subarray(0, 64).toString('latin1');
  if (start.startsWith(AGE_MAGIC) || start.trimStart().startsWith(AGE_ARMOR_BEGIN)) return { kind: 'age', stream, close };
  const newline = first.indexOf(10);
  if (newline > 0) {
    try {
      const header = JSON.parse(first.subarray(0, newline).toString('utf8')) as Record<string, unknown>;
      if (header.format === BACKUP_FORMAT && header.formatVersion === STREAM_VERSION) return { kind: 'v2-plain', stream, close };
    } catch {
      // Not a header line on its own: a v1 document (one JSON object) or not a backup at all.
    }
  }
  return { kind: 'v1-json', stream, close };
}
