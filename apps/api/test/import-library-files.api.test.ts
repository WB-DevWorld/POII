// ADR-0025 §9 and §11 PR 9: the import library reads PDFs and office files. Through the real HTTP API on a fresh,
// migrated database, with real jobs, the real reading child and a real storage directory; every file is invented by
// test/file-reading/pdf-fixtures.ts or written here. A PDF in an export ZIP, or uploaded on its own, is a document item
// recognised by its content (a PDF named .txt is a PDF), read in the reading child before it is brought in, and listed
// with how much of it was read; a kind no extractor reads yet is listed as not read. Bringing it in keeps its original,
// identifies it by its bytes (§6), and gives it the same text and map as the preview showed; its citations name their
// page in search hits, records and context packs (§12 test 2, with a PDF read for real).
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ImportBatchView, ImportItemList, ImportItemPreview, JobView, Locator, SearchResponse, SourceDetail } from '@poii/contracts';
import { asc, eq } from 'drizzle-orm';
import { sourceArrival, sourceRevision, sourceRevisionPart } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { originalStorageKey } from '../src/modules/sources/originals.service.js';
import { makePdf, NOT_READ, READABLE } from './file-reading/pdf-fixtures.js';
import { original, sha, uploadFile } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, span, type Client, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const CHUNK = 64 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1024, 7)]);
/** A Word package as far as its first bytes go: recognised as Word by its content; the Word extractor finds no document in it. */
const DOCX = makeZip([{ name: 'word/document.xml', data: '<w:document/>' }, { name: '[Content_Types].xml', data: '<Types/>' }]);

describe('the import library reads PDFs and office files (integration, a fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi;
  let c: Client;
  let runner: JobRunner;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK) });
    c = client(api.base);
    runner = api.app.get(JobRunner);
  });
  after(async () => {
    await api?.close();
    await db?.drop();
  });

  const upload = (fileName: string, bytes: Buffer) => uploadFile({ api, c }, fileName, bytes);
  async function readBatch(uploadIds: string[]): Promise<ImportBatchView> {
    const r = await c.post('/v1/import-batches', { uploadIds });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const started = ImportBatchView.parse(r.body);
    await runner.drain();
    const job = JobView.parse((await c.get(`/v1/jobs/${started.readJobId}`)).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    return ImportBatchView.parse((await c.get(`/v1/import-batches/${started.id}`)).body);
  }
  const items = async (batchId: string) => ImportItemList.parse((await c.get(`/v1/import-batches/${batchId}/items?limit=200`)).body).items;
  const preview = async (batchId: string, itemId: string) => {
    const r = await c.get(`/v1/import-batches/${batchId}/items/${itemId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return ImportItemPreview.parse(r.body);
  };
  async function importItems(batchId: string, itemIds: string[], aiAllowed = true) {
    const r = await c.post(`/v1/import-batches/${batchId}/import`, { itemIds, aiAllowed });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await runner.drain();
    const job = JobView.parse((await c.get(`/v1/jobs/${r.body.jobId}`)).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    return items(batchId);
  }
  const detail = async (id: string) => {
    const r = await c.get(`/v1/sources/${id}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return SourceDetail.parse(r.body);
  };
  const stored = (key: string) => existsSync(join(api.storageDir, ...key.split('/')));

  const report = READABLE['three-pages']!();
  const scan = NOT_READ['scanned']!.make();
  const escapes = READABLE['escapes']!();
  let reportSourceId = '';

  test('an export ZIP: PDFs are document items, read in the reading child by content, whatever their name; the rest is said plainly', async () => {
    const zip = makeZip([
      { name: 'conversations.json', data: '[]' },
      { name: 'docs/report.pdf', data: report, deflate: true },
      { name: 'scans/scan.pdf', data: scan },
      { name: 'minutes.txt', data: escapes },
      { name: 'notes.md', data: PNG },
      { name: 'data.csv', data: 'name,amount\ncrane,4.5\n' },
      { name: 'plan.docx', data: DOCX },
      { name: 'old.doc', data: OLE },
    ]);
    const { id: zipUpload, sha256: zipSha } = await upload('export.zip', zip);
    const batch = await readBatch([zipUpload]);
    assert.deepEqual(batch.counts, { conversations: 0, documents: 5, unreadable: 0 });
    assert.deepEqual(batch.notRead.map(g => [g.kind, g.count, g.examples]).sort(), [
      ['images', 1, ['notes.md']],
      ['old or password-protected office files', 1, ['old.doc']],
    ], 'by content: a picture named .md is a picture, never text');

    const list = await items(batch.id);
    const byName = new Map(list.map(i => [i.fileName, i]));
    assert.deepEqual([...byName.keys()].sort(), ['data.csv', 'docs/report.pdf', 'minutes.txt', 'plan.docx', 'scans/scan.pdf']);
    const pdf = byName.get('docs/report.pdf')!;
    assert.deepEqual([pdf.kind, pdf.title, pdf.existingState, pdf.existingSourceId], ['document', 'report.pdf', 'new', null]);
    assert.deepEqual(pdf.file, { mediaType: 'application/pdf', sha256: sha(report), byteLength: report.length, reading: { state: 'read', reason: null } });
    assert.match(pdf.preview, /^A short invented report/);
    const scanned = byName.get('scans/scan.pdf')!;
    assert.deepEqual(scanned.file?.reading, { state: 'not_read', reason: 'no_text' }, 'a scan is listed, and says it was not read');
    assert.deepEqual([scanned.charLength, scanned.preview], [0, '']);
    const named = byName.get('minutes.txt')!;
    assert.equal(named.file?.mediaType, 'application/pdf', 'a PDF named .txt is a PDF');
    assert.ok(!named.preview.includes('%PDF'), 'never read as text');
    assert.equal(byName.get('data.csv')!.file, null, 'a .csv is a text document (ADR-0025 §1)');
    // Word is read in the reading child (ADR-0025 PR 6): a package with no document in it is listed, and says why it was not read.
    const word = byName.get('plan.docx')!;
    assert.deepEqual([word.file?.mediaType, word.file?.reading], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', { state: 'not_read', reason: 'damaged' }]);

    // Readable before it is brought in: the text layer and the map, page by page.
    const seen = await preview(batch.id, pdf.id);
    assert.ok(seen.text.startsWith('A short invented report') && seen.text.endsWith('The end of the report.'));
    assert.deepEqual(seen.parts?.map(p => [p.kind, p.number, p.state]), [['page', 1, 'read'], ['page', 2, 'read'], ['page', 3, 'read']]);
    assert.equal(seen.text.slice(seen.parts![2]!.startChar, seen.parts![2]!.endChar), 'The end of the report.');
    assert.equal((await preview(batch.id, byName.get('data.csv')!.id)).parts, undefined);

    // Brought in: a file source with its original, the same text and map as the preview, identified by its bytes.
    const done = await importItems(batch.id, [pdf.id, scanned.id, named.id, byName.get('data.csv')!.id]);
    const after = new Map(done.map(i => [i.fileName, i]));
    for (const name of ['docs/report.pdf', 'scans/scan.pdf', 'minutes.txt', 'data.csv']) {
      assert.deepEqual([after.get(name)!.importStatus, after.get(name)!.importOutcome], ['imported', 'created'], name);
    }
    reportSourceId = after.get('docs/report.pdf')!.sourceId!;
    const d = await detail(reportSourceId);
    assert.deepEqual([d.kind, d.mediaType, d.title, d.aiAllowed], ['upload', 'application/pdf', 'report.pdf', true]);
    assert.deepEqual(d.currentRevision.original, { sha256: sha(report), byteLength: report.length, mediaType: 'application/pdf', fileName: 'report.pdf' });
    assert.deepEqual(d.currentRevision.textMadeBy, { name: 'poii.pdf-text', version: 1 });
    assert.equal(d.currentRevision.reading?.state, 'read');
    assert.equal(d.currentRevision.contentText, seen.text, 'the text the preview showed');
    const parts = await api.db.orm.select().from(sourceRevisionPart).where(eq(sourceRevisionPart.revisionId, d.currentRevision.id)).orderBy(asc(sourceRevisionPart.ordinal));
    assert.deepEqual(parts.map(p => [p.kind, p.number, p.startChar, p.endChar, p.state]), seen.parts!.map(p => [p.kind, p.number, p.startChar, p.endChar, p.state]));
    assert.ok(stored(originalStorageKey(d.id, sha(report))), 'the original sits in the source\'s own folder');
    const got = await original(api, d.id);
    assert.equal(got.status, 200, got.error ?? '');
    assert.ok(got.bytes.equals(report), 'byte for byte');
    // Where it came from: the batch and item, and the archive member; an archive is not a copy of the file, so the
    // arrival does not name the upload (deleting the source never removes the whole export).
    const revision = (await api.db.orm.select().from(sourceRevision).where(eq(sourceRevision.id, d.currentRevision.id)))[0]!;
    assert.deepEqual(revision.originalFrom, { uploadSha256: zipSha, member: 'docs/report.pdf', importBatchId: batch.id, importItemId: pdf.id });
    const arrivals = await api.db.orm.select().from(sourceArrival).where(eq(sourceArrival.sourceId, d.id));
    assert.deepEqual(arrivals.map(a => [a.outcome, a.origin]), [['created', { importBatchId: batch.id, importItemId: pdf.id }]]);

    const s = await detail(after.get('scans/scan.pdf')!.sourceId!);
    assert.deepEqual([s.currentRevision.reading?.state, s.currentRevision.reading?.reason, s.currentRevision.contentText], ['not_read', 'no_text', '']);
    assert.ok((await original(api, s.id)).bytes.equals(scan), 'kept, not read');
    const m = await detail(after.get('minutes.txt')!.sourceId!);
    assert.deepEqual([m.mediaType, m.currentRevision.reading?.state], ['application/pdf', 'read']);
    assert.ok(!m.currentRevision.contentText.includes('%PDF'));
    const csv = await detail(after.get('data.csv')!.sourceId!);
    assert.deepEqual([csv.mediaType, csv.currentRevision.original, csv.currentRevision.contentText], ['text/csv', null, 'name,amount\ncrane,4.5\n']);

    // Removing the batch removes its copies; the sources and their originals stay.
    const itemKey = `imports/${batch.id}/${pdf.id}`;
    assert.ok(stored(`${itemKey}.original`) && stored(`${itemKey}.reading.json`));
    assert.equal((await c.del(`/v1/import-batches/${batch.id}`)).status, 204);
    assert.ok(!stored(`${itemKey}.original`) && !stored(`${itemKey}.reading.json`));
    assert.ok((await original(api, d.id)).bytes.equals(report));
  });

  test('the same bytes again are the same file: listed as unchanged, brought in as a duplicate, and a never-send import tightens', async () => {
    assert.ok(reportSourceId, 'runs after the first test');
    const { id: uploadId } = await upload('report copy.pdf', report);
    const batch = await readBatch([uploadId]);
    const [item] = await items(batch.id);
    assert.deepEqual([item!.existingState, item!.existingSourceId, item!.file?.sha256], ['unchanged', reportSourceId, sha(report)]);
    const [done] = await importItems(batch.id, [item!.id], false);
    assert.deepEqual([done!.importStatus, done!.importOutcome, done!.sourceId], ['imported', 'duplicate_content', reportSourceId]);
    assert.equal((await detail(reportSourceId)).aiAllowed, false, 'the strictest setting wins');
    // The upload is the file itself here: it is named on the arrival, so deleting the source removes it too.
    const arrivals = await api.db.orm.select().from(sourceArrival).where(eq(sourceArrival.sourceId, reportSourceId)).orderBy(asc(sourceArrival.arrivedAt));
    assert.deepEqual(arrivals.map(a => [a.outcome, a.neverSendTightened, a.origin]), [
      ['created', false, arrivals[0]!.origin],
      ['same_content', true, { uploadId, importBatchId: batch.id, importItemId: item!.id }],
    ]);
  });

  test('what the batch read is checked again before it is used; when it does not pass, the file is read again', async () => {
    const bytes = READABLE['characters']!();
    const batch = await readBatch([(await upload('characters.pdf', bytes)).id]);
    const [item] = await items(batch.id);
    assert.equal(item!.file?.reading.state, 'read');
    const fresh = (await preview(batch.id, item!.id)).text;
    // Spoil what was kept: a text with a NUL character is never an answer the reading child may give.
    const key = join(api.storageDir, 'imports', batch.id, `${item!.id}.reading.json`);
    writeFileSync(key, JSON.stringify({ extractor: { name: 'poii.pdf-text', version: 1, libraries: { 'pdfjs-dist': '6.5.438' } }, extraction: { state: 'read', text: 'forged\u0000' } }));
    const refused = await c.get(`/v1/import-batches/${batch.id}/items/${item!.id}`);
    assert.deepEqual([refused.status, refused.body.error], [409, 'item_unreadable']);
    const [done] = await importItems(batch.id, [item!.id]);
    assert.equal(done!.importStatus, 'imported', JSON.stringify(done));
    const d = await detail(done!.sourceId!);
    assert.equal(d.currentRevision.contentText, fresh, 'read again in the reading child');
    assert.ok(d.currentRevision.contentText.includes('Grüße aus Köln'));
  });

  test('a citation of a PDF brought in from the library names its page in search hits, records and context packs (§12 test 2)', async () => {
    const d = await detail(reportSourceId);
    const text = d.currentRevision.contentText;
    const found = await c.get(`/v1/search?q=${encodeURIComponent('quarterly figures')}`);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    const hit = SearchResponse.parse(found.body).hits.find(h => h.type === 'source' && h.id === reportSourceId);
    assert.ok(hit?.passage && hit.span, JSON.stringify(found.body));
    assert.deepEqual(hit.passage.place, { kind: 'page', from: 2, to: 2 });
    assert.deepEqual(hit.span.place, { kind: 'page', from: 2, to: 2 });

    const quoted = span(text, 'the quarterly figures were checked twice', 1);
    const made = await c.post('/v1/records', {
      kind: 'fact', title: 'The figures were checked', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [{ sourceId: reportSourceId, ...quoted, role: 'primary' }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const record = (await c.get(`/v1/records/${made.body.id}`)).body;
    assert.deepEqual(Locator.parse(record.evidence[0].locator).place, { kind: 'page', from: 2, to: 2 });
    // Across the break between pages 2 and 3: "pages 2 to 3".
    const across = { startChar: span(text, 'checked twice.', 2).startChar, endChar: span(text, 'The end').endChar };
    const wide = await c.post('/v1/records', {
      kind: 'fact', title: 'Across two pages', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [{ sourceId: reportSourceId, ...across, role: 'primary' }],
    });
    assert.equal(wide.status, 201, JSON.stringify(wide.body));
    assert.equal((await c.post(`/v1/records/${made.body.id}/confirm`, {})).status, 200);
    assert.equal((await c.post(`/v1/records/${wide.body.id}/confirm`, {})).status, 200);

    const pack = await c.post('/v1/exports/context-pack', { destination: 'person', recordIds: [made.body.id, wide.body.id] });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));
    const records = pack.body.json.records as Array<{ id: string; evidence: Array<Record<string, unknown>> }>;
    assert.deepEqual(records.find(r => r.id === made.body.id)!.evidence[0]!.place, { kind: 'page', from: 2, to: 2 });
    assert.deepEqual(records.find(r => r.id === wide.body.id)!.evidence[0]!.place, { kind: 'page', from: 2, to: 3 });
    assert.equal(pack.body.json.formatVersion, 1);
    assert.match(pack.body.markdown as string, /chars \d+–\d+ \(page 2\), lines/);
    assert.match(pack.body.markdown as string, /chars \d+–\d+ \(pages 2 to 3\), lines/);
  });

  test('a PDF whose text has "# " lines and lines like a conversation\'s is previewed as its Reader shows it: laid out from its map (ADR-0025 §4)', async () => {
    // One line a page: read as Markdown, the first would be a heading, and the last two would make it a conversation.
    const lines = [
      '# Not a heading', 'The first invented page of a report.', '### Message 1 · user · Someone · time unknown', '### Message 2 · assistant · Else · time unknown',
    ];
    const { id: uploadId } = await upload('markup.pdf', makePdf({ pages: lines.map(line => ({ lines: [line] })) }));
    const batch = await readBatch([uploadId]);
    const [item] = await items(batch.id);
    const seen = await preview(batch.id, item!.id);
    assert.equal(seen.text, lines.join('\n\n'), 'the text layer is the lines, a page each');
    assert.deepEqual([seen.layout.kind, seen.layout.format], ['document', 'plain']);
    assert.deepEqual(seen.layout.blocks.map(b => [b.type, b.ranges.map(([a, z]) => seen.text.slice(a, z)).join('\n')]), lines.map(line => ['paragraph', line]));
    assert.deepEqual(seen.parts?.map(p => [p.kind, p.number, p.state]), lines.map((_, i) => ['page', i + 1, 'read']));
  });
});
