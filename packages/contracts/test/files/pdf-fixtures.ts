// ADR-0025 §11 PR 3 and §12 tests 3, 4, 5, 13: small invented PDFs, made here so that every byte can be reviewed. No
// real document enters the repository: every word below was written for these tests, and nothing is written to disk.
// Each fixture is built the same way every time (no dates, no random identifiers), so its SHA-256 is fixed and a
// change to this file shows in pdf-extractor.test.ts.
//
// The writer knows just enough of PDF 1.7 for the tests: a catalog, a page tree, pages whose content draws lines of
// text in Helvetica (WinAnsi), lines of Japanese in a CID font (UniJIS-UCS2-H, not embedded) or a small grey picture,
// a document information dictionary, the standard security handler with a user password (RC4, 40 bits), and the
// hostile shapes of §12 test 4: a page stream that inflates to gigabytes, a page tree that loops, a page count of ten
// million, nesting a million deep.
import { createHash } from 'node:crypto';
import { constants, deflateRawSync } from 'node:zlib';

export interface PageSpec {
  /** Lines of text in Helvetica, WinAnsi characters only. */
  lines?: string[];
  /** Lines of Japanese text in a CID font, read through PDF.js's character maps. */
  japanese?: string[];
  /** Draws a small grey picture across the page. */
  picture?: boolean;
  /** Draws a picture of its own, of about this many bytes (grey noise, uncompressed), as a scan would. */
  imageBytes?: number;
  /** The page's content stream as given, compressed with FlateDecode when `flate` is true. */
  content?: { bytes: Uint8Array; flate: boolean };
}

export interface PdfSpec {
  pages: PageSpec[];
  /** Document information: Title, Author, CreationDate, ModDate (PDF date strings). */
  info?: Record<string, string>;
  /** Encrypts the file (RC4, 40 bits) so that it opens only with this user password. */
  password?: string;
  /** The page count the page tree states, whatever pages it holds. */
  statedPages?: number;
  /** The page tree names itself among its kids. */
  loop?: boolean;
  /** Entries added as they are to the catalog (an action to run on opening, say). */
  catalogExtra?: string;
  /** Entries added as they are to the first page (links, say). */
  firstPageExtra?: string;
  /** A file attached to the document, its stream compressed with FlateDecode when `flate` is true. */
  attachment?: { name: string; bytes: Uint8Array; flate: boolean };
  /** Text form fields on the first page, each with a value (which is not page text). */
  fields?: { name: string; value: string }[];
}

const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99,
};

/** A PDF literal string of WinAnsi text, in plain ASCII (other bytes as octal escapes). */
function winAnsiString(text: string): string {
  let out = '(';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    const byte = WIN_ANSI_EXTRA[ch] ?? (code < 0x20 || code > 0xff || (code >= 0x7f && code < 0xa0) ? -1 : code);
    if (byte < 0) throw new Error(`not a WinAnsi character: U+${code.toString(16)}`);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (byte < 0x80) out += ch;
    else out += `\\${byte.toString(8).padStart(3, '0')}`;
  }
  return `${out})`;
}

/** A PDF hex string of UTF-16 code units, for UniJIS-UCS2-H. */
function ucs2String(text: string): string {
  let out = '<';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `${out}>`;
}

/** `length` bytes of deterministic noise (xorshift32 from `seed`), which does not compress. */
function noise(length: number, seed: number): Buffer {
  const out = Buffer.alloc(length);
  let x = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

function pageContent(page: PageSpec): string {
  const ops: string[] = [];
  if (page.picture) ops.push('q 468 0 0 600 72 96 cm /Im1 Do Q');
  if (page.imageBytes) ops.push('q 468 0 0 600 72 96 cm /Im2 Do Q');
  if (page.lines?.length || page.japanese?.length) {
    ops.push('BT 72 740 Td 16 TL');
    for (const line of page.lines ?? []) ops.push(`/F1 12 Tf ${winAnsiString(line)} Tj T*`);
    for (const line of page.japanese ?? []) ops.push(`/F2 12 Tf ${ucs2String(line)} Tj T*`);
    ops.push('ET');
  }
  return `${ops.join('\n')}\n`;
}

// ----- RC4 and the standard security handler, revision 2 (PDF 1.7, 7.6.3) --------------------------------------------

const PADDING = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');

function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 0xff;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  const out = Buffer.alloc(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]!) & 0xff;
    [s[i], s[j]] = [s[j]!, s[i]!];
    out[n] = data[n]! ^ s[(s[i]! + s[j]!) & 0xff]!;
  }
  return out;
}

// MD5 is not chosen here: the PDF standard's security handler (revision 2) derives its key with it, and a reader opens
// the file no other way. It protects nothing: the password and the words behind it are invented.
const md5 = (...parts: Uint8Array[]) => createHash('md5').update(Buffer.concat(parts)).digest();
const padded = (password: string) => Buffer.concat([Buffer.from(password, 'latin1'), PADDING]).subarray(0, 32);

interface Security {
  key: Buffer;
  o: Buffer;
  u: Buffer;
  p: number;
  id: Buffer;
}

function security(userPassword: string): Security {
  const id = createHash('md5').update('poii invented fixture').digest();
  const p = -44; // print and copy refused, as many protected files say; it changes nothing here
  const o = rc4(md5(padded(`${userPassword}-owner`)).subarray(0, 5), padded(userPassword));
  const pBytes = Buffer.alloc(4);
  pBytes.writeInt32LE(p);
  const key = md5(padded(userPassword), o, pBytes, id).subarray(0, 5);
  return { key, o, u: rc4(key, PADDING), p, id };
}

function objectKey(key: Buffer, num: number): Buffer {
  const extra = Buffer.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, 0, 0]);
  return md5(key, extra).subarray(0, Math.min(16, key.length + 5));
}

// ----- the writer ----------------------------------------------------------------------------------------------------

type Body = string | { dict: string; stream: Uint8Array };

export function makePdf(spec: PdfSpec): Buffer {
  const objects: Body[] = [];
  const add = (body: Body) => objects.push(body);
  const ref = (num: number) => `${num} 0 R`;
  const sec = spec.password === undefined ? null : security(spec.password);
  const japanese = spec.pages.some(page => page.japanese?.length);
  const picture = spec.pages.some(page => page.picture);

  add(''); // 1: the catalog, once everything it names is numbered
  add(''); // 2: the page tree, once the pages are numbered
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
  let fonts = `/F1 ${ref(3)}`;
  if (japanese) {
    const at = objects.length + 1;
    add(`<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [${ref(at + 1)}] >>`);
    add(`<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor ${ref(at + 2)} /DW 1000 >>`);
    add('<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>');
    fonts += ` /F2 ${ref(at)}`;
  }
  let xobjects = '';
  if (picture) {
    add({ dict: '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8', stream: Buffer.from([0x40, 0x90, 0x90, 0xd0]) });
    xobjects = ` /XObject << /Im1 ${ref(objects.length)} >>`;
  }
  const fieldRefs = (spec.fields ?? []).map((field, i) =>
    ref(add(`<< /Type /Annot /Subtype /Widget /FT /Tx /T ${winAnsiString(field.name)} /V ${winAnsiString(field.value)} /Rect [72 ${560 - 30 * i} 300 ${580 - 30 * i}] /F 4 >>`)));
  const kids: number[] = [];
  for (const page of spec.pages) {
    const raw = page.content?.bytes ?? Buffer.from(pageContent(page), 'latin1');
    const flate = page.content?.flate ?? false;
    add({ dict: `<<${flate ? ' /Filter /FlateDecode' : ''}`, stream: raw });
    const content = objects.length;
    let ownImage = '';
    if (page.imageBytes) {
      const width = 256;
      const height = Math.max(1, Math.round(page.imageBytes / width));
      add({ dict: `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8`, stream: noise(width * height, objects.length) });
      ownImage = ` /XObject << /Im2 ${ref(objects.length)} >>`;
    }
    const extra = kids.length > 0 ? '' : [spec.firstPageExtra ?? '', fieldRefs.length ? `/Annots [${fieldRefs.join(' ')}]` : ''].filter(Boolean).map(e => ` ${e}`).join('');
    add(`<< /Type /Page /Parent ${ref(2)} /MediaBox [0 0 612 792] /Resources << /Font << ${fonts} >>${ownImage || xobjects} >> /Contents ${ref(content)}${extra} >>`);
    kids.push(objects.length);
  }
  let names = '';
  if (spec.attachment) {
    const { name, bytes, flate } = spec.attachment;
    add({ dict: `<< /Type /EmbeddedFile${flate ? ' /Filter /FlateDecode' : ''}`, stream: bytes });
    add(`<< /Type /Filespec /F ${winAnsiString(name)} /UF ${winAnsiString(name)} /EF << /F ${ref(objects.length)} >> >>`);
    names = ` /Names << /EmbeddedFiles << /Names [${winAnsiString(name)} ${ref(objects.length)}] >> >>`;
  }
  const form = fieldRefs.length ? ` /AcroForm << /Fields [${fieldRefs.join(' ')}] >>` : '';
  objects[0] = `<< /Type /Catalog /Pages ${ref(2)}${names}${form}${spec.catalogExtra ? ` ${spec.catalogExtra}` : ''} >>`;
  const kidRefs = [...(spec.loop ? [2] : []), ...kids].map(ref).join(' ');
  objects[1] = `<< /Type /Pages /Kids [${kidRefs}] /Count ${spec.statedPages ?? kids.length + (spec.loop ? 1 : 0)} >>`;
  let infoNum: number | null = null;
  if (spec.info) {
    add(`<< ${Object.entries(spec.info).map(([k, v]) => `/${k} ${winAnsiString(v)}`).join(' ')} >>`);
    infoNum = objects.length;
  }
  let encryptNum: number | null = null;
  if (sec) {
    add(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${sec.o.toString('hex')}> /U <${sec.u.toString('hex')}> /P ${sec.p} >>`);
    encryptNum = objects.length;
  }

  return writePdf(objects, { info: infoNum, encrypt: encryptNum, security: sec });
}

/**
 * Writes numbered objects (object 1 is the catalog) with their cross-reference table and trailer. Only streams are
 * encrypted, never strings: no encrypted fixture has a string that matters.
 */
function writePdf(objects: Body[], { info = null, encrypt = null, security: sec = null }: { info?: number | null; encrypt?: number | null; security?: Security | null } = {}): Buffer {
  const ref = (num: number) => `${num} 0 R`;
  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let length = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    const num = i + 1;
    offsets.push(length);
    let bytes: Buffer;
    if (typeof body === 'string') bytes = Buffer.from(`${num} 0 obj\n${body}\nendobj\n`, 'latin1');
    else {
      const stream = sec && num !== encrypt ? rc4(objectKey(sec.key, num), body.stream) : Buffer.from(body.stream);
      bytes = Buffer.concat([
        Buffer.from(`${num} 0 obj\n${body.dict} /Length ${stream.length} >>\nstream\n`, 'latin1'), stream, Buffer.from('\nendstream\nendobj\n', 'latin1'),
      ]);
    }
    chunks.push(bytes);
    length += bytes.length;
  });
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`)].join('');
  const trailer = [
    `/Size ${objects.length + 1}`, `/Root ${ref(1)}`, info ? `/Info ${ref(info)}` : '', encrypt ? `/Encrypt ${ref(encrypt)}` : '',
    sec ? `/ID [<${sec.id.toString('hex')}> <${sec.id.toString('hex')}>]` : '',
  ].filter(Boolean).join(' ');
  chunks.push(Buffer.from(`${xref}trailer\n<< ${trailer} >>\nstartxref\n${length}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(chunks);
}

/**
 * A PDF that really has 10 ** `levels` pages as far as any reader can tell, in a few kilobytes: a page tree with ten
 * kids at every level, where the first nine kids at a level are one shared subtree and only the last is its own, down
 * to one shared page and one last page. Its counts agree and its last page is there, so a reader that checks the count
 * against the last page (PDF.js does) believes it.
 */
export function sharedPageTree(levels: number): Buffer {
  const ref = (num: number) => `${num} 0 R`;
  const objects: Body[] = [];
  const add = (body: Body) => (objects.push(body), objects.length);
  add(`<< /Type /Catalog /Pages ${ref(2)} >>`); // 1
  add(''); // 2: the root of the tree
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const content = add({ dict: '<<', stream: Buffer.from('BT 72 740 Td /F1 12 Tf (One of very many pages.) Tj ET\n', 'latin1') });
  const page = (parent: number) => `<< /Type /Page /Parent ${ref(parent)} /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${ref(font)} >> >> /Contents ${ref(content)} >>`;
  // The shared subtrees, from the bottom: shared[0] is the shared page, shared[n] has 10 ** n pages.
  const shared: number[] = [];
  const sharedAt = (level: number) => shared[level]!;
  for (let level = 0; level < levels; level++) {
    const num = add('');
    shared.push(num);
  }
  // The last path, from the top: last[n] has 10 ** (levels - n) pages; its last kid is last[n + 1].
  const last: number[] = [2];
  for (let level = 1; level <= levels; level++) last.push(level === levels ? add('') : add(''));
  for (let level = 0; level < levels; level++) {
    const num = sharedAt(level);
    objects[num - 1] = level === 0
      ? page(sharedAt(1) ?? 2)
      : `<< /Type /Pages /Kids [${Array.from({ length: 10 }, () => ref(sharedAt(level - 1))).join(' ')}] /Count ${10 ** level} >>`;
  }
  for (let n = 0; n <= levels; n++) {
    const num = last[n]!;
    const below = levels - n; // this node has 10 ** below pages
    if (below === 0) {
      objects[num - 1] = page(last[n - 1]!);
      continue;
    }
    const kids = [...Array.from({ length: 9 }, () => ref(sharedAt(below - 1))), ref(last[n + 1]!)];
    objects[num - 1] = `<< /Type /Pages${n === 0 ? '' : ` /Parent ${ref(last[n - 1]!)}`} /Kids [${kids.join(' ')}] /Count ${10 ** below} >>`;
  }
  return writePdf(objects);
}

/**
 * A zlib stream that inflates to `mib` MiB of zero bytes, about one thousandth of that in size: the same deflate run
 * of 1 MiB, each ending with a full flush (so each starts afresh), repeated, then an empty last block and the checksum.
 */
export function inflateBomb(mib: number): Buffer {
  const run = deflateRawSync(Buffer.alloc(1024 * 1024), { level: 9, finishFlush: constants.Z_FULL_FLUSH });
  const last = deflateRawSync(Buffer.alloc(0));
  const adler = Buffer.alloc(4);
  adler.writeUInt32BE(((((mib * 1024 * 1024) % 65521) << 16) | 1) >>> 0);
  return Buffer.concat([Buffer.from([0x78, 0xda]), ...Array.from({ length: mib }, () => run), last, adler]);
}

// ----- the fixtures --------------------------------------------------------------------------------------------------

const prose = (page: number, lines: number) =>
  Array.from({ length: lines }, (_, i) => `Invented page ${page}, line ${i + 1}: the quarterly figures were checked twice.`);

/** Fixtures that read: each has expected hashes in pdf-extractor.test.ts. */
export const READABLE: Record<string, () => Buffer> = {
  /** Three pages of text, with a title, an author and dates. */
  'three-pages': () => makePdf({
    pages: [{ lines: ['A short invented report', '', 'It has three pages.'] }, { lines: prose(2, 3) }, { lines: ['The end of the report.'] }],
    info: { Title: 'An invented report', Author: 'Nobody in particular', CreationDate: 'D:20261201093000Z', ModDate: "D:20261202101500+01'00'" },
  }),
  /** Ten pages, of which 3 and 7 are pictures with no text (ADR-0025 §12 test 3). */
  'two-picture-pages-of-ten': () => makePdf({
    pages: Array.from({ length: 10 }, (_, i) => (i === 2 || i === 6 ? { picture: true } : { lines: prose(i + 1, 2) })),
  }),
  /** Characters beyond ASCII: accents, quotes, dashes, the euro sign; and Japanese through PDF.js's character maps. */
  'characters': () => makePdf({
    pages: [
      { lines: ['Grüße aus Köln — “quoted” and ‘single’ – €12.50', 'Café, naïve, façade, Øresund, smörgåsbord'] },
      { lines: ['Japanese, read through a character map:'], japanese: ['日本語の文章です。', '東京と大阪'] },
    ],
  }),
  /** Special characters of PDF strings: parentheses and a backslash. */
  'escapes': () => makePdf({ pages: [{ lines: ['Parentheses (like these) and a backslash \\ stay as they are.'] }] }),
  /** A form with two fields and an attached file: neither is read, and the file says it holds them (ADR-0025 §1). */
  'form-and-attachment': () => makePdf({
    pages: [{ lines: ['An invented form. Its fields and its attachment are not read.'] }],
    fields: [{ name: 'applicant', value: 'A field value that is not page text' }, { name: 'reference', value: 'REF-0001' }],
    attachment: { name: 'notes.txt', bytes: Buffer.from('An invented attachment that is never read.\n'), flate: false },
  }),
};

/** Fixtures that are not read, each with its reason. */
export const NOT_READ: Record<string, { make: () => Buffer; reason: string }> = {
  /** Every page a picture: a scan (ADR-0025 §12 test 3). */
  'scanned': { make: () => makePdf({ pages: [{ picture: true }, { picture: true }] }), reason: 'no_text' },
  /** Opens only with a password (ADR-0025 §12 test 13). */
  'locked-file': { make: () => makePdf({ pages: [{ lines: ['Words behind a password.'] }], password: 'invented-password' }), reason: 'locked' },
  /** A file cut off part way (ADR-0025 §12 test 13). */
  'cut-off': {
    make: () => {
      const whole = READABLE['three-pages']!();
      return whole.subarray(0, Math.floor(whole.length * 0.6));
    },
    reason: 'damaged',
  },
  /** Not a PDF at all, whatever its name says. */
  'not-a-pdf': { make: () => Buffer.from('Just some text that someone named report.pdf.\n'), reason: 'damaged' },
  /** Ten million pages (ADR-0025 §12 test 4), as far as a reader can tell: too large before a page is read. */
  'ten-million-pages': { make: () => sharedPageTree(7), reason: 'too_large' },
  /** A page tree that names itself among its kids (ADR-0025 §12 test 4). */
  'page-tree-loop': { make: () => makePdf({ pages: [{ lines: ['A page in a loop.'] }], loop: true }), reason: 'damaged' },
};

/**
 * A page tree that says it has ten million pages and holds one. PDF.js does not believe the count (it looks for the
 * last page, does not find it, and counts the pages there are), so the one page is read.
 */
export const countSaysTenMillion = () => makePdf({ pages: [{ lines: ['One real page.'] }], statedPages: 10_000_000 });

/** A page whose content stream inflates to `mib` MiB (ADR-0025 §12 test 4). */
export function inflatingPage(mib: number): Buffer {
  return makePdf({ pages: [{ lines: ['Before the bomb.'] }, { content: { bytes: inflateBomb(mib), flate: true } }] });
}

/**
 * A file that asks to run a script when it opens, links to a web address, a file and a program, and carries an
 * attachment that unpacks to `attachedMib` MiB: none of it may be run, followed or unpacked (ADR-0025 §8). The address
 * is a port on this machine that a test watches.
 */
export function scriptsLinksAndAttachment(port: number, attachedMib: number): Buffer {
  const web = `http://127.0.0.1:${port}`;
  return makePdf({
    pages: [{ lines: ['A page with a script, links and an attachment, none of which is used.'] }],
    catalogExtra: `/OpenAction << /S /JavaScript /JS (app.launchURL\\("${web}/opened"\\);) >> /AA << /WC << /S /URI /URI (${web}/closed) >> >>`,
    firstPageExtra: [
      '/Annots [',
      `<< /Type /Annot /Subtype /Link /Rect [72 700 300 720] /A << /S /URI /URI (${web}/link) >> >>`,
      `<< /Type /Annot /Subtype /Link /Rect [72 680 300 700] /A << /S /GoToR /F << /FS /URL /F (${web}/other.pdf) >> /D [0 /Fit] >> >>`,
      '<< /Type /Annot /Subtype /Link /Rect [72 660 300 680] /A << /S /Launch /F (calc.exe) >> >>',
      ']',
    ].join(' '),
    attachment: { name: 'attached.txt', bytes: inflateBomb(attachedMib), flate: true },
  });
}

/** A page whose content nests arrays `depth` deep. */
export function nestedPage(depth: number): Buffer {
  return makePdf({ pages: [{ content: { bytes: Buffer.from(`${'['.repeat(depth)}${']'.repeat(depth)}\n`, 'latin1'), flate: false } }] });
}

/**
 * `pages` pages of about `charsPerPage` characters each, for the limits and the memory report; with `imageBytes`, each
 * page also carries a picture of its own of about that size, as a scanned and recognised document does.
 */
export function manyPages(pages: number, charsPerPage: number, imageBytes = 0): Buffer {
  const line = 'An invented line for measuring, nothing from a real document, repeated to fill the page.';
  const perPage = Math.max(1, Math.round(charsPerPage / (line.length + 1)));
  return makePdf({
    pages: Array.from({ length: pages }, () => ({ lines: Array.from({ length: perPage }, () => line), ...(imageBytes ? { imageBytes } : {}) })),
  });
}

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
