// ADR-0025 §12, the acceptance tests (§11 PR 10): the parts of the fifteen tests that the other files tests leave
// open, through the real HTTP API on fresh, migrated databases, with real jobs, the real reading child running the
// registered extractors, and a real storage directory. Nothing is mocked. Every file is made by test code: the PDFs by
// file-reading/pdf-fixtures.ts, the Word, PowerPoint and Excel files by office-fixtures.ts, the hostile ones here.
// - Tests 1, 2, 3 and 14, every kind at once: a PDF read in part, a Word file, a presentation, a workbook, a scan, a
//   picture, an old Office file and a locked PDF are brought in; each original downloads as the upload, byte for byte;
//   every citation, search hit, span and pack citation names the place the extractor's own map gives (two separate
//   pieces of code: src/file-reading/places.ts on what the child answered, src/domain/place.ts on the stored map),
//   and lies under the part the Reader shows it under; cells B2:D9 of sheet "Prices" are "sheet Prices, B2:D9"; the
//   scan has no passage and is found by no word. Then a backup is restored into an empty install: the same text, map,
//   places, passages' places and originals, and no reading child is started (each one the API starts is counted).
// - Test 9: after deleting a PDF and a workbook that records cite, no file anywhere in storage holds their bytes or any
//   part of them; search finds nothing; each citation reads unavailable and keeps the place the API worked out.
// - Test 11: a macro Word file with a remote template, a linked picture and an embedded workbook, a macro workbook that
//   links another workbook, and a PDF with a script, links and an attachment (not on Windows, where a virus scanner
//   holds that upload; see the test), brought in through the job: no address
//   in them is opened, nothing nested is opened (each nested part is stored so that opening it would fail the file),
//   and each says what it holds.
// - Test 4, as far as the job goes: hostile office files and a hostile workbook end as not read with their reason,
//   the original kept byte for byte, every reading child gone, the API answering /health/live throughout and its
//   own resident memory under a stated ceiling. The child's own limits are file-reading-*.test.ts.
// Where each claim's other tests are: docs/release-one-status.md, "ADR-0025 acceptance".
import 'reflect-metadata';
import assert from 'node:assert/strict';
import childProcess, { type ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  BRING_IN_FILE_JOB, FileBroughtIn, JobView, Locator, ORIGINAL_SHA256_HEADER, Place, READ_AGAIN_JOB, READ_ALL_AGAIN_JOB, ReadingView, RecordDetail,
  SearchResponse, SourceDetail, SourceSpanView,
} from '@poii/contracts';
import { count, eq, inArray } from 'drizzle-orm';
import { job, sourcePassage } from '../src/db/schema/index.js';
import type { Extraction } from '../src/file-reading/extractor.js';
import { DEFAULT_READING_LIMITS, extractLimits } from '../src/file-reading/limits.js';
import { DOCX_EXTRACTOR, OFFICE_MEDIA_TYPES, PPTX_EXTRACTOR, XLSX_EXTRACTOR } from '../src/file-reading/office-info.js';
import { PDF_EXTRACTOR } from '../src/file-reading/pdf-info.js';
import { placeOf } from '../src/file-reading/places.js';
import { EXTRACTORS } from '../src/file-reading/registry.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { download, makeBackup, runJob, uploadFile as uploadBackup, workspaceRows } from './backup-helpers.js';
import { makePdf, NOT_READ, READABLE, scriptsLinksAndAttachment } from './file-reading/pdf-fixtures.js';
import { bringIn, original, sha, uploadFile, type Install } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';
import {
  contentTypesXml, docx, relsXml, slidesFixture, TYPES, W_NS, wordFixture, wordWithMacrosFixture, workbookFixture, xc, XML_HEAD, xlsx, xrow,
} from './office-fixtures.js';
import { makeZip } from './zip-writer.js';

const MB = 1024 * 1024;
const CHUNK = 64 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0x61, 0x63, 0x63]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1024, 9)]);

// ----- every reading child the API starts in this process ----------------------------------------------------------
// run-child.ts spawns Node on the reading child's entry (child-main), directly or through /bin/sh on Linux. The test
// wraps child_process.spawn (syncBuiltinESMExports carries the wrapper to every ES module's import of it) and keeps
// each such child, so that a test can count them and see that each one is gone.
const children: ChildProcess[] = [];
const realSpawn = childProcess.spawn;
function watchReadingChildren() {
  childProcess.spawn = ((...args: unknown[]) => {
    const started = (realSpawn as (...a: unknown[]) => ChildProcess)(...args);
    if (JSON.stringify(args.slice(0, 2)).includes('child-main')) children.push(started);
    return started;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
}
function unwatchReadingChildren() {
  childProcess.spawn = realSpawn;
  syncBuiltinESMExports();
}
const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

// ----- installs ---------------------------------------------------------------------------------------------------
type Fresh = { url: string; drop: () => Promise<void> };
const dbs: Fresh[] = [];
const apis: TestApi[] = [];
/** A fresh, migrated database and an API on it. Each install has its own database: two APIs on one would share jobs. */
async function install(env: Record<string, string> = {}): Promise<Install> {
  const fresh = await createFreshDatabase();
  dbs.push(fresh);
  const api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK), ...env });
  apis.push(api);
  return { api, c: client(api.base) };
}
async function closeAll() {
  for (const api of apis.splice(0)) await api.close();
  for (const db of dbs.splice(0)) await db.drop();
}

const detail = async (c: Client, id: string) => {
  const r = await c.get(`/v1/sources/${id}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return SourceDetail.parse(r.body);
};
/** Every file under a folder, with its bytes. */
function storedFiles(dir: string): Array<{ path: string; bytes: Buffer }> {
  const out: Array<{ path: string; bytes: Buffer }> = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...storedFiles(path));
    else out.push({ path, bytes: readFileSync(path) });
  }
  return out;
}
/** The paths of the stored files that hold `bytes` whole, or any one of its 256-byte windows from the middle and both ends. */
function holding(dir: string, bytes: Buffer): string[] {
  const window = 256;
  const middle = Math.max(0, Math.floor(bytes.length / 2) - window / 2);
  const pieces = [bytes, bytes.subarray(0, window), bytes.subarray(middle, middle + window), bytes.subarray(bytes.length - window)];
  return storedFiles(dir).filter(f => pieces.some(p => f.bytes.includes(p))).map(f => f.path);
}
/** The place src/file-reading/places.ts works out from what an extractor answered, in the contract's shape. */
function placeFromExtraction(extraction: Extraction, startChar: number, endChar: number): Place | null {
  const place = placeOf(extraction, startChar, endChar);
  assert.notEqual(place, 'invalid_span');
  if (place === null || place === 'invalid_span') return null;
  return place.kind === 'paragraph' ? { ...place, heading: place.heading ?? null } : place;
}
/** The same file read in this process by its registered extractor (the API never does): what the child answers. */
async function extractHere(extractor: string, bytes: Buffer): Promise<Extraction> {
  return (await EXTRACTORS[extractor]!.load()).extract(bytes, extractLimits(DEFAULT_READING_LIMITS));
}
const readingView = async (c: Client, id: string) => {
  const r = await c.get(`/v1/sources/${id}/reading`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return ReadingView.parse(r.body);
};
/** The part the Reader shows a span under: its page, slide, notes or sheet; for a Word file the heading above it. */
function partUnder(view: ReadingView, start: number) {
  const parts = view.parts ?? [];
  const word = parts.length > 0 && parts.every(p => p.kind === 'heading');
  if (word) return parts.filter(p => p.startChar <= start).at(-1) ?? null;
  return parts.find(p => p.kind !== 'heading' && p.startChar <= start && start < p.endChar) ?? null;
}

describe('ADR-0025 acceptance: every kind end to end, then the same after a restore (§12 tests 1, 2, 3, 14; integration, fresh databases)', { skip: skipIntegration }, () => {
  let one: Install;
  /** The files, as brought in: their bytes, the type POII recognised, the extractor that reads them. */
  const kinds = {
    pdf: { name: 'ten.pdf', bytes: READABLE['two-picture-pages-of-ten']!(), mediaType: 'application/pdf', extractor: PDF_EXTRACTOR.name, state: 'read_in_part' },
    word: { name: 'allotment-notes.docx', bytes: wordFixture(), mediaType: OFFICE_MEDIA_TYPES.docx, extractor: DOCX_EXTRACTOR.name, state: 'read' },
    slides: { name: 'seed-swap.pptx', bytes: slidesFixture(), mediaType: OFFICE_MEDIA_TYPES.pptx, extractor: PPTX_EXTRACTOR.name, state: 'read_in_part' },
    workbook: { name: 'plot-prices.xlsx', bytes: workbookFixture(), mediaType: OFFICE_MEDIA_TYPES.xlsx, extractor: XLSX_EXTRACTOR.name, state: 'read_in_part' },
    scan: {
      name: 'scan.pdf', bytes: makePdf({ pages: [{ picture: true }, { picture: true }], info: { Title: 'Invented Wrenfield minutes' } }),
      mediaType: 'application/pdf', extractor: PDF_EXTRACTOR.name, state: 'not_read',
    },
    picture: { name: 'photo.png', bytes: PNG, mediaType: 'image/png', extractor: null, state: 'not_read' },
    old: { name: 'minutes.doc', bytes: OLE, mediaType: 'application/msword', extractor: null, state: 'not_read' },
    locked: { name: 'locked.pdf', bytes: NOT_READ['password']!.make(), mediaType: 'application/pdf', extractor: PDF_EXTRACTOR.name, state: 'not_read' },
  } as const;
  type Kind = keyof typeof kinds;
  const sources = {} as Record<Kind, string>;
  const extractions = {} as Record<'pdf' | 'word' | 'slides' | 'workbook', Extraction>;
  /** Each citation made: the record, its file, its span and the place it must name. */
  const citations: Array<{ recordId: string; kind: Kind; startChar: number; endChar: number; place: Place; under: Record<string, unknown> }> = [];
  let childrenBeforeRestore = 0;

  before(async () => {
    watchReadingChildren();
    one = await install();
    for (const [kind, file] of Object.entries(kinds) as Array<[Kind, (typeof kinds)[Kind]]>) {
      const { result, upload } = await bringIn(one, file.name, Buffer.from(file.bytes));
      assert.ok(result, `${kind}: the job succeeded`);
      assert.equal(result.mediaType, file.mediaType, kind);
      assert.equal(result.reading?.state, file.state, `${kind}: ${JSON.stringify(result.reading)}`);
      assert.equal(upload.sha256, sha(file.bytes));
      sources[kind] = result.sourceId;
    }
    for (const kind of ['pdf', 'word', 'slides', 'workbook'] as const) extractions[kind] = await extractHere(kinds[kind].extractor, Buffer.from(kinds[kind].bytes));
  });

  after(async () => {
    unwatchReadingChildren();
    await closeAll();
  });

  test('test 1: every kind\'s original downloads as the upload: the same SHA-256, the same length, the same bytes', async () => {
    for (const kind of Object.keys(kinds) as Kind[]) {
      const file = kinds[kind];
      const got = await original(one.api, sources[kind]);
      assert.equal(got.status, 200, `${kind}: ${got.error}`);
      assert.equal(got.bytes.length, file.bytes.length, `${kind}: the length`);
      assert.equal(sha(got.bytes), sha(file.bytes), `${kind}: the SHA-256`);
      assert.ok(got.bytes.equals(Buffer.from(file.bytes)), `${kind}: byte for byte`);
      assert.equal(got.headers.get(ORIGINAL_SHA256_HEADER), sha(file.bytes), `${kind}: the hash POII states`);
      assert.equal(got.headers.get('content-type'), file.mediaType, kind);
      assert.match(got.headers.get('content-disposition') ?? '', /^attachment;/, kind);
      const d = await detail(one.c, sources[kind]);
      assert.deepEqual(
        [d.currentRevision.original?.sha256, d.currentRevision.original?.byteLength, d.currentRevision.textMadeBy?.name ?? null],
        [sha(file.bytes), file.bytes.length, file.extractor ?? 'poii.file-kind'],
        kind,
      );
    }
  });

  test('test 2: every citation, span, search hit and pack citation names the place the extractor\'s map gives, under the right heading', async () => {
    const text = async (kind: Kind) => (await detail(one.c, sources[kind])).currentRevision.contentText;
    const pdf = await text('pdf');
    const word = await text('word');
    const slides = await text('slides');
    const workbook = await text('workbook');
    for (const [kind, t] of [['pdf', pdf], ['word', word], ['slides', slides], ['workbook', workbook]] as const) {
      assert.equal(t, extractions[kind].text, `${kind}: the text layer is what the extractor reads`);
    }
    // Cells B2:D9 of sheet Prices: B2 is the second field of line 2 (row 2); D9 the last field of line 8 (row 9).
    const lines = workbook.split('\n');
    const lineStart = (n: number) => lines.slice(0, n - 1).reduce((sum, line) => sum + line.length + 1, 0);
    const b2d9 = { startChar: lineStart(2) + lines[1]!.indexOf('\t') + 1, endChar: lineStart(8) + lines[7]!.length };
    const over45 = { startChar: span(pdf, 'Invented page 4, line 2').startChar, endChar: span(pdf, 'Invented page 5, line 1: the quarterly figures were checked twice.').endChar };
    const wanted: Array<[Kind, { startChar: number; endChar: number }, Place, Record<string, unknown>]> = [
      ['pdf', span(pdf, 'Invented page 5, line 2: the quarterly figures were checked twice.'), { kind: 'page', from: 5, to: 5 }, { kind: 'page', number: 5 }],
      ['pdf', over45, { kind: 'page', from: 4, to: 5 }, { kind: 'page', number: 4 }],
      ['pdf', span(pdf, 'Invented page 10, line 1'), { kind: 'page', from: 10, to: 10 }, { kind: 'page', number: 10 }],
      ['word', span(word, 'The society meets on Saturday at the north gate.'), { kind: 'paragraph', from: 2, to: 2, heading: 'Spring planting' }, { kind: 'heading', name: 'Spring planting' }],
      ['word', span(word, 'A\t10 m²\t4.50'), { kind: 'paragraph', from: 7, to: 7, heading: 'Plot prices' }, { kind: 'heading', name: 'Plot prices' }],
      ['slides', span(slides, 'Labelled seed packets'), { kind: 'slide', from: 2, to: 2, notes: false }, { kind: 'slide', number: 2 }],
      ['slides', span(slides, 'Mention the tea rota.'), { kind: 'slide', from: 2, to: 2, notes: true }, { kind: 'notes', number: 2 }],
      ['slides', span(slides, 'Seed swap 2027'), { kind: 'slide', from: 1, to: 1, notes: false }, { kind: 'slide', number: 1 }],
      ['workbook', b2d9, { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' }, { kind: 'sheet', name: 'Prices' }],
      ['workbook', span(workbook, 'Watering rota'), { kind: 'sheet', sheet: 'Rota', range: 'A1' }, { kind: 'sheet', name: 'Rota', hidden: true }],
    ];
    const texts: Record<string, string> = { pdf, word, slides, workbook };
    for (const [kind, s, place, under] of wanted) {
      const what = `${kind} ${JSON.stringify(place)}`;
      const extraction = extractions[kind as 'pdf'];
      assert.deepEqual(placeFromExtraction(extraction, s.startChar, s.endChar), place, `${what}: the extractor's own map`);
      // The citation: its place worked out by the API, from the stored map.
      const made = await one.c.post('/v1/records', {
        kind: 'fact', title: `Cites ${what}`, statementMode: 'quoted', statedRole: 'third_party',
        evidence: [{ sourceId: sources[kind], ...s, role: 'primary' }],
      });
      assert.equal(made.status, 201, `${what}: ${JSON.stringify(made.body)}`);
      const evidence = RecordDetail.parse((await one.c.get(`/v1/records/${made.body.id}`)).body).evidence[0]!;
      const locator = Locator.parse(evidence.locator);
      assert.deepEqual(locator.place, place, `${what}: the citation`);
      assert.equal(locator.excerpt, texts[kind]!.slice(s.startChar, s.endChar), `${what}: exactly its characters`);
      // The span route.
      const spanReply = await one.c.get(`/v1/sources/${sources[kind]}/revisions/${locator.revisionId}/span?startChar=${s.startChar}&endChar=${s.endChar}`);
      assert.equal(spanReply.status, 200, JSON.stringify(spanReply.body));
      assert.deepEqual(SourceSpanView.parse(spanReply.body).place, place, `${what}: the span`);
      // The Reader opens those characters under the part that holds them.
      const view = await readingView(one.c, sources[kind]);
      assert.equal(view.revision.contentText.slice(s.startChar, s.endChar), texts[kind]!.slice(s.startChar, s.endChar));
      const part = partUnder(view, s.startChar);
      assert.ok(part, `${what}: a part holds it`);
      for (const [key, value] of Object.entries(under)) assert.equal((part as Record<string, unknown>)[key], value, `${what}: under ${key} ${String(value)}`);
      assert.equal((await one.c.post(`/v1/records/${made.body.id}/confirm`, {})).status, 200);
      citations.push({ recordId: made.body.id, kind, ...s, place, under });
    }
    // A context pack of all of them: each citation names the same place.
    const pack = await one.c.post('/v1/exports/context-pack', { destination: 'person', recordIds: citations.map(x => x.recordId) });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));
    const packed = pack.body.json.records as Array<{ id: string; evidence: Array<{ place?: unknown }> }>;
    for (const x of citations) assert.deepEqual(packed.find(r => r.id === x.recordId)!.evidence[0]!.place, x.place, `pack: ${x.kind} ${JSON.stringify(x.place)}`);
    // A citation from one sheet into another is refused.
    const across = await one.c.post('/v1/records', {
      kind: 'fact', title: 'Across two sheets', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [{ sourceId: sources.workbook, startChar: span(workbook, 'A\t2').startChar, endChar: span(workbook, 'Watering rota').endChar, role: 'primary' }],
    });
    assert.deepEqual([across.status, across.body.error], [400, 'invalid_span']);
    // Every search hit in a file names the place of its passage and of its word that the extractor's map gives.
    for (const [kind, q] of [['pdf', 'quarterly'], ['word', 'gloves'], ['slides', 'packets'], ['workbook', 'Watering']] as const) {
      const hits = SearchResponse.parse((await one.c.get(`/v1/search?q=${q}`)).body).hits.filter(h => h.id === sources[kind]);
      assert.equal(hits.length, 1, `${kind}: found by "${q}"`);
      const hit = hits[0]!;
      assert.deepEqual(hit.passage!.place, placeFromExtraction(extractions[kind], hit.passage!.startChar, hit.passage!.endChar), `${kind}: the hit's passage`);
      assert.deepEqual(hit.span!.place, placeFromExtraction(extractions[kind], hit.span!.startChar, hit.span!.endChar), `${kind}: the hit's word`);
      assert.ok(hit.span!.place, `${kind}: a hit in a file names a place`);
    }
  });

  test('test 3: a scan has no passage and is found by no word; it is browsed, not searched; a PDF read in part names its two picture pages', async () => {
    const scan = await detail(one.c, sources.scan);
    assert.deepEqual([scan.currentRevision.contentText, scan.currentRevision.reading?.state, scan.currentRevision.reading?.reason], ['', 'not_read', 'no_text']);
    const passages = await one.api.db.orm.select({ n: count() }).from(sourcePassage).where(eq(sourcePassage.sourceId, sources.scan));
    assert.equal(Number(passages[0]!.n), 0, 'no passage');
    assert.ok(kinds.scan.bytes.includes(Buffer.from('Wrenfield')), 'the word is in the file\'s own bytes');
    const hits = SearchResponse.parse((await one.c.get('/v1/search?q=Wrenfield')).body).hits;
    assert.ok(!hits.some(h => h.id === sources.scan), 'not found by a word the file holds outside its pages');
    const listed = (await one.c.get('/v1/sources')).body as Array<{ id: string }>;
    assert.ok(listed.some(s => s.id === sources.scan), 'found by browsing');
    const view = await readingView(one.c, sources.pdf);
    assert.deepEqual(view.parts!.filter(p => p.state === 'no_text').map(p => p.number), [3, 7]);
  });

  test('test 14: a backup restored into an empty install has the same text, map, places, passages and originals, and reads no file again', async () => {
    assert.ok(children.length >= 6, `the reading child was counted: ${children.length} started (the count is not vacuous)`);
    assert.ok(children.every(ended), 'every reading child is gone');
    childrenBeforeRestore = children.length;
    const me = (await one.c.get('/v1/me')).body;
    const { backupId } = await makeBackup(one.api, one.c);
    const { bytes: file } = await download(one.api, backupId);

    const three = await install();
    const up = await uploadBackup(three.api, three.c, file);
    const started = await three.c.post('/v1/restore', { uploadId: up.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const restoring = await runJob(three.api, three.c, started.body.id);
    assert.equal(restoring.status, 'succeeded', JSON.stringify(restoring));
    await three.api.app.get(JobRunner).drain();
    assert.equal(children.length, childrenBeforeRestore, 'no reading child was started by the restore');
    const reads = await three.api.db.orm.select({ kind: job.kind }).from(job).where(inArray(job.kind, [BRING_IN_FILE_JOB, READ_AGAIN_JOB, READ_ALL_AGAIN_JOB]));
    assert.deepEqual(reads, [], 'no job read a file');

    // The rows: sources, revisions (text, original, extractor, reading), the map and every citation with its place.
    const before = await workspaceRows(one.api, me.workspace.id);
    const after = await workspaceRows(three.api, me.workspace.id);
    for (const table of ['source', 'source_revision', 'source_revision_part', 'record_evidence']) {
      assert.ok((before[table] ?? []).length > 0, `${table}: rows to compare`);
      assert.deepEqual(after[table], before[table], `${table}: identical after the restore`);
    }
    for (const kind of Object.keys(kinds) as Kind[]) {
      const was = await detail(one.c, sources[kind]);
      const is = await detail(three.c, sources[kind]);
      assert.deepEqual(is.currentRevision, was.currentRevision, `${kind}: the same text, original, extractor and reading`);
      const got = await original(three.api, sources[kind]);
      assert.equal(got.status, 200, `${kind}: ${got.error}`);
      assert.ok(got.bytes.equals(Buffer.from(kinds[kind].bytes)), `${kind}: the original, byte for byte, after the restore`);
      assert.equal(got.headers.get(ORIGINAL_SHA256_HEADER), sha(kinds[kind].bytes), kind);
    }
    for (const x of citations) {
      const evidence = RecordDetail.parse((await three.c.get(`/v1/records/${x.recordId}`)).body).evidence[0]!;
      assert.deepEqual(Locator.parse(evidence.locator).place, x.place, `${x.kind}: the citation still names ${JSON.stringify(x.place)}`);
      const part = partUnder(await readingView(three.c, sources[x.kind]), x.startChar);
      for (const [key, value] of Object.entries(x.under)) assert.equal((part as Record<string, unknown> | null)?.[key], value, `${x.kind}: still under ${key} ${String(value)}`);
    }
    // Passages are made again from the restored text and map, with no file read: search finds the same places.
    for (const [kind, q] of [['pdf', 'quarterly'], ['word', 'gloves'], ['slides', 'packets'], ['workbook', 'Watering']] as const) {
      const hit = SearchResponse.parse((await three.c.get(`/v1/search?q=${q}`)).body).hits.find(h => h.id === sources[kind]);
      assert.ok(hit, `${kind}: found by "${q}" after the restore`);
      assert.deepEqual(hit.passage!.place, placeFromExtraction(extractions[kind], hit.passage!.startChar, hit.passage!.endChar), `${kind}: the passage's place`);
      assert.deepEqual(hit.span!.place, placeFromExtraction(extractions[kind], hit.span!.startChar, hit.span!.endChar), `${kind}: the word's place`);
    }
  });
});

describe('ADR-0025 acceptance: deleting a file source leaves none of its bytes in storage (§12 test 9; integration, a fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  before(async () => {
    one = await install();
  });
  after(closeAll);

  test('after deleting a PDF and a workbook that records cite: no stored file holds their bytes, search finds nothing, citations read unavailable and keep their place', async () => {
    const pdfBytes = makePdf({ pages: [{ lines: ['An invented note about the Thornwick ferry.'] }, { lines: ['Decision: the invented Thornwick ferry stops in winter.'] }] });
    const pdf = await bringIn(one, 'ferry.pdf', pdfBytes);
    // The same bytes uploaded a second time and brought in again: one source, two uploads.
    const again = await bringIn(one, 'ferry copy.pdf', pdfBytes);
    assert.equal(again.result?.sourceId, pdf.result?.sourceId);
    const bookBytes = workbookFixture();
    const book = await bringIn(one, 'plot-prices.xlsx', bookBytes);
    const ids = { pdf: pdf.result!.sourceId, book: book.result!.sourceId };

    const pdfText = (await detail(one.c, ids.pdf)).currentRevision.contentText;
    const bookText = (await detail(one.c, ids.book)).currentRevision.contentText;
    const cite = async (sourceId: string, s: { startChar: number; endChar: number }) => {
      const r = await one.c.post('/v1/records', {
        kind: 'decision', title: `Cites ${sourceId.slice(-4)}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...s, role: 'primary' }],
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.id as string;
    };
    const onPage = await cite(ids.pdf, span(pdfText, 'the invented Thornwick ferry stops in winter'));
    const onSheet = await cite(ids.book, span(bookText, 'A\t10\t4.5'));
    const placeOfEvidence = async (recordId: string) => {
      const evidence = RecordDetail.parse((await one.c.get(`/v1/records/${recordId}`)).body).evidence[0]!;
      return { sourceId: evidence.sourceId, place: Locator.parse(evidence.locator).place };
    };
    assert.deepEqual(await placeOfEvidence(onPage), { sourceId: ids.pdf, place: { kind: 'page', from: 2, to: 2 } }, 'the API worked the page out');
    assert.deepEqual(await placeOfEvidence(onSheet), { sourceId: ids.book, place: { kind: 'sheet', sheet: 'Prices', range: 'A2:C2' } }, 'and the cells');
    // Before: the bytes are stored, as the source's own original and as the upload (the check is not vacuous).
    assert.ok(holding(one.api.storageDir, pdfBytes).length >= 2, holding(one.api.storageDir, pdfBytes).join(', '));
    assert.ok(holding(one.api.storageDir, bookBytes).length >= 2, holding(one.api.storageDir, bookBytes).join(', '));
    const revisions = (await Promise.all([ids.pdf, ids.book].map(id => detail(one.c, id)))).map(d => d.currentRevision.id);

    for (const id of [ids.pdf, ids.book]) assert.equal((await one.c.del(`/v1/sources/${id}`, { reason: 'test' })).status, 204);
    await one.api.app.get(JobRunner).drain();

    assert.deepEqual(holding(one.api.storageDir, pdfBytes), [], 'no stored file holds the PDF\'s bytes, whole or in part');
    assert.deepEqual(holding(one.api.storageDir, bookBytes), [], 'no stored file holds the workbook\'s bytes, whole or in part');
    const passages = await one.api.db.orm.select({ n: count() }).from(sourcePassage).where(inArray(sourcePassage.sourceId, [ids.pdf, ids.book]));
    assert.equal(Number(passages[0]!.n), 0, 'no passage is left');
    for (const q of ['Thornwick', 'Watering']) {
      const hits = SearchResponse.parse((await one.c.get(`/v1/search?q=${q}`)).body).hits;
      assert.ok(!hits.some(h => h.id === ids.pdf || h.id === ids.book), `search finds nothing for "${q}"`);
    }
    for (const revisionId of revisions) {
      const r = await one.c.get(`/v1/sources/${ids.pdf}/revisions/${revisionId}/span?startChar=0&endChar=5`);
      assert.notEqual(r.status, 200, 'no span of the deleted file is served');
    }
    assert.deepEqual(await placeOfEvidence(onPage), { sourceId: null, place: { kind: 'page', from: 2, to: 2 } }, 'unavailable, and keeps its page');
    assert.deepEqual(await placeOfEvidence(onSheet), { sourceId: null, place: { kind: 'sheet', sheet: 'Prices', range: 'A2:C2' } }, 'unavailable, and keeps its cells');
    for (const id of [ids.pdf, ids.book]) assert.equal((await original(one.api, id)).status, 404, 'no original is served');
  });
});

describe('ADR-0025 acceptance: macros, links and nested files through the job, and hostile files through the job (§12 tests 11 and 4; integration, a fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    socket.destroy();
  });
  let port = 0;
  let remote = '';

  before(async () => {
    watchReadingChildren();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
    remote = `http://127.0.0.1:${port}`;
    one = await install();
  });
  after(async () => {
    unwatchReadingChildren();
    await new Promise(resolve => server.close(resolve));
    await closeAll();
  });

  /** Brings each file in through the job and checks it was read whole, in a reading child, saying what it holds. */
  async function readsWithNothingOpened(cases: Array<[string, Buffer, string, Record<string, number>]>) {
    const childrenBefore = children.length;
    for (const [name, bytes, text, leftOut] of cases) {
      const { result } = await bringIn(one, name, bytes);
      assert.ok(result, name);
      assert.deepEqual(result.reading, { state: 'read', reason: null }, `${name}: read whole, so nothing nested was opened (opening it would fail the file)`);
      const d = await detail(one.c, result.sourceId);
      assert.equal(d.currentRevision.contentText, text, `${name}: only its own text`);
      assert.ok(!d.currentRevision.contentText.includes('NeverRun'), `${name}: no macro text`);
      assert.deepEqual(d.currentRevision.reading?.leftOut, leftOut, `${name}: the file says what it holds`);
      assert.ok((await original(one.api, result.sourceId)).bytes.equals(bytes), `${name}: kept byte for byte`);
    }
    assert.equal(children.length - childrenBefore, cases.length, 'each was read in a reading child');
    assert.ok(children.every(ended), 'every reading child is gone');
    assert.equal(connections, 0, 'no address in any file was opened');
  }

  test('test 11: a macro Word file with a remote template, a linked picture and an embedded workbook, and a macro workbook linking another: nothing run, fetched or opened; each says what it holds', async () => {
    const inline = (ref: string, value: string) => xc(ref, value, 't="inlineStr"');
    const macroBook = xlsx({
      mainType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
      sheets: [{ name: 'Rota', rows: xrow(1, inline('A1', 'Watering rota')) }],
      extra: [
        { name: 'xl/vbaProject.bin', data: 'Attribute VB_Name = "NeverRun"', method: 99 },
        { name: 'xl/embeddings/oleObject1.bin', data: 'nested, never opened', method: 99 },
        { name: 'xl/externalLinks/externalLink1.xml', data: '<externalLink/>', method: 99 },
        { name: 'xl/externalLinks/_rels/externalLink1.xml.rels', data: relsXml([{ id: 'rId1', type: 'externalLinkPath', target: `${remote}/budget.xlsx`, external: true }]) },
      ],
    });
    await readsWithNothingOpened([
      ['planting-rota.docm', wordWithMacrosFixture(remote), 'Planting rota for the season.', { embedded_files: 1, macros: 1, linked_content: 2 }],
      ['rota.xlsm', macroBook, 'Watering rota', { embedded_files: 1, macros: 1, linked_content: 1 }],
    ]);
  });

  // On Windows a virus scanner may quarantine this file as soon as the upload is written to disk (a script, web links,
  // a program to launch and a compression bomb in one PDF), before POII reads it: the upload never assembles. That is
  // the machine, not POII; the reading child's own test (file-reading-pdf.test.ts) reads the same file in memory there.
  test('test 11: a PDF with a script, web links, a program to launch and an attachment that unpacks large: nothing run, followed or unpacked', {
    skip: process.platform === 'win32' && 'a Windows virus scanner quarantines the stored upload before POII reads it',
  }, async () => {
    await readsWithNothingOpened([
      ['actions.pdf', scriptsLinksAndAttachment(port, 64), 'A page with a script, links and an attachment, none of which is used.', { embedded_files: 1 }],
    ]);
  });

  test('test 4: hostile office files and a hostile workbook end as not read with their reason, the original kept, the child gone; the API answers and its memory stays under 160 MB more', async t => {
    const para = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
    const lol = `<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i ? 'b'.repeat(i) : 'a'};`.repeat(10)}">`).join('')}]>`;
    const wordParts = (document: { data: string; declaredSize?: number }) => makeZip([
      { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
      { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
      { name: 'word/document.xml', deflate: true, ...document },
    ]);
    const cases: Array<[string, Buffer, string]> = [
      ['declares-3-gb.docx', wordParts({ data: 'tiny', declaredSize: 3_000_000_000 }), 'too_large'],
      ['unpacks-large.docx', wordParts({ data: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${para('a'.repeat(8 * MB))}</w:body></w:document>`, declaredSize: 4096 }), 'damaged'],
      ['entity-bomb.docx', docx({ body: '', documentBytes: `${XML_HEAD}${lol}<w:document xmlns:w="${W_NS}"><w:body>${para('&bbbbbbbbb;')}</w:body></w:document>` }), 'damaged'],
      ['nested-tags.docx', docx({ body: '', documentBytes: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${'<w:sdt>'.repeat(1_000_000)}` }), 'damaged'],
      ['declares-500-mb.xlsx', xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: ['<t>x</t>'], entryChanges: { 'xl/sharedStrings.xml': { declaredSize: 500 * MB } } }), 'too_large'],
      ['nested-rows.xlsx', xlsx({ sheets: [{ name: 'S', rows: '' }], entryChanges: { 'xl/worksheets/sheet1.xml': { data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${'<row>'.repeat(1_000_000)}` } } }), 'damaged'],
    ];
    const rssBefore = process.memoryUsage.rss();
    let rssPeak = rssBefore;
    const sampler = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage.rss()); }, 20);
    try {
      for (const [name, bytes, reason] of cases) {
        const childrenBefore = children.length;
        const up = await uploadFile(one, name, bytes);
        const started = await one.c.post('/v1/sources/files', { uploadId: up.id });
        assert.equal(started.status, 202, JSON.stringify(started.body));
        const t0 = Date.now();
        // /health/live while the job reads the file: every answer is 200, at least one while the child was alive.
        const answers: Array<{ status: number; childAlive: boolean }> = [];
        let done = false;
        const draining = one.api.app.get(JobRunner).drain().finally(() => { done = true; });
        while (!done) {
          const alive = children.slice(childrenBefore).some(ch => !ended(ch));
          const health = await fetch(`${one.api.base}/health/live`);
          answers.push({ status: health.status, childAlive: alive });
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await draining;
        const elapsed = Date.now() - t0;
        const finished = JobView.parse((await one.c.get(`/v1/jobs/${started.body.jobId}`)).body);
        assert.equal(finished.status, 'succeeded', `${name}: ${JSON.stringify(finished)}`);
        const result = FileBroughtIn.parse(finished.result);
        assert.deepEqual(result.reading, { state: 'not_read', reason }, name);
        assert.ok(elapsed < DEFAULT_READING_LIMITS.timeMs, `${name}: ${elapsed} ms, inside the time limit`);
        assert.ok(answers.length > 0 && answers.every(a => a.status === 200), `${name}: /health/live answered every time (${answers.length})`);
        assert.ok(children.length > childrenBefore, `${name}: read in a reading child`);
        assert.ok(children.slice(childrenBefore).every(ended), `${name}: the child is gone`);
        const d = await detail(one.c, result.sourceId);
        assert.equal(d.currentRevision.contentText, '', `${name}: nothing kept as text`);
        assert.ok((await original(one.api, result.sourceId)).bytes.equals(bytes), `${name}: the original, byte for byte`);
      }
    } finally {
      clearInterval(sampler);
    }
    const grew = rssPeak - rssBefore;
    t.diagnostic(`the API's resident memory: ${Math.round(rssBefore / MB)} MB before, at most ${Math.round(rssPeak / MB)} MB while the six files were read`);
    assert.ok(grew < 160 * MB, `the API's own resident memory grew ${Math.round(grew / MB)} MB at most`);
  });
});
