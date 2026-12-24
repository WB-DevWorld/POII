// ADR-0025 §11 PR 4: bringing in a file that is not text, through the real HTTP API on fresh, migrated databases, with
// real jobs, the real reading child (file-reading/run-child.ts) and a real storage directory. Nothing is mocked; every
// file is invented by test/file-reading/pdf-fixtures.ts or written here. Covers §12 tests 1 (the original byte for byte,
// also after a backup and a restore), 3 (a scan, and pages with no text), 4 (hostile files, as far as the job goes; the
// child's own limits are PR 2's and PR 3's tests), 6 (a new version of a file as a revision; "read again" is PR 8),
// 8 (the download is fenced and audited), 9 (deletion of every copy), 10 (duplicates) and 12 (name against content).
// Test 7 (never-send) is files-never-send.api.test.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { BRING_IN_FILE_JOB, FileBroughtIn, JobView, ORIGINAL_SHA256_HEADER, RecordDetail, SearchResponse, SourceDetail } from '@poii/contracts';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, importBatch, job, recordEvidence, source, sourceArrival, sourceRevision, sourceRevisionPart, upload } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { OriginalsService, originalStorageKey } from '../src/modules/sources/originals.service.js';
import { originalKey as uploadStorageKey } from '../src/modules/uploads/uploads.service.js';
import { download, makeBackup, runJob, uploadFile as uploadBackup } from './backup-helpers.js';
import { makePdf, NOT_READ, READABLE, sharedPageTree } from './file-reading/pdf-fixtures.js';
import { bringIn, original, sha, uploadFile, type Install } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const CHUNK = 64 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1024, 7)]);

type Fresh = { url: string; drop: () => Promise<void> };
interface Installed extends Install { runner: JobRunner; url: string }

const dbs: Fresh[] = [];
const apis: TestApi[] = [];
/** A fresh, migrated database and an API on it. Each install has its own database: two APIs on one would share jobs. */
async function install(env: Record<string, string> = {}): Promise<Installed> {
  const fresh = await createFreshDatabase();
  dbs.push(fresh);
  const api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK), ...env });
  apis.push(api);
  return { api, c: client(api.base), runner: api.app.get(JobRunner), url: fresh.url };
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

const stored = (api: TestApi, key: string) => existsSync(join(api.storageDir, ...key.split('/')));
const partsOf = (api: TestApi, revisionId: string) => api.db.orm.select().from(sourceRevisionPart)
  .where(eq(sourceRevisionPart.revisionId, revisionId)).orderBy(asc(sourceRevisionPart.ordinal));
/** The ids of the sources a search finds. */
const searchHits = async (c: Client, q: string) => {
  const r = await c.get(`/v1/search?q=${encodeURIComponent(q)}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return SearchResponse.parse(r.body).hits.filter(h => h.type === 'source').map(h => h.id);
};

describe('bringing in a file that is not text (integration, fresh databases)', { skip: skipIntegration }, () => {
  let one: Installed;
  before(async () => {
    one = await install();
  });
  after(closeAll);

  test('a PDF named .txt is a PDF: read in the reading child page by page; its original downloads byte for byte (§12 tests 1, 12)', async () => {
    const bytes = READABLE['three-pages']!();
    const { upload: up, result } = await bringIn(one, 'report.txt', bytes);
    assert.ok(result, 'the job succeeded');
    assert.deepEqual(
      [result.outcome, result.deduplicated, result.mediaType, result.reading, result.nameDisagrees],
      ['created', false, 'application/pdf', { state: 'read', reason: null }, true],
    );
    const d = await detail(one.c, result.sourceId);
    assert.deepEqual([d.kind, d.mediaType, d.title], ['upload', 'application/pdf', 'report.txt'], 'the title is the file\'s name, not what the file states');
    const rev = d.currentRevision;
    assert.deepEqual(rev.original, { sha256: up.sha256, byteLength: bytes.length, mediaType: 'application/pdf', fileName: 'report.txt' });
    assert.deepEqual(rev.textMadeBy, { name: 'poii.pdf-text', version: 1 });
    assert.deepEqual(rev.reading, { state: 'read', reason: null, limit: null, libraries: { 'pdfjs-dist': '6.5.438' }, leftOut: {} });
    assert.ok(rev.contentText.startsWith('A short invented report'), rev.contentText.slice(0, 80));
    assert.ok(rev.contentText.endsWith('The end of the report.'));
    assert.ok(!rev.contentText.includes('%PDF'), 'never stored as text');
    assert.equal(rev.contentSha256, sha(rev.contentText), 'the revision hash is the text layer\'s');
    assert.deepEqual(d.rawExport, { state: 'not_applicable' });
    // What the file states about itself is data in the origin, never the title by itself.
    assert.deepEqual((d.origin as { fileStated?: Record<string, string> }).fileStated?.title, 'An invented report');
    assert.equal(d.origin.fileName, 'report.txt');
    // The map: three pages, in order, inside the text.
    const parts = await partsOf(one.api, rev.id);
    assert.deepEqual(parts.map(p => [p.kind, p.number, p.state]), [['page', 1, 'read'], ['page', 2, 'read'], ['page', 3, 'read']]);
    assert.equal(rev.contentText.slice(parts[2]!.startChar, parts[2]!.endChar), 'The end of the report.');
    // The original sits in the source's own folder, and downloads as the upload's exact bytes.
    assert.ok(stored(one.api, originalStorageKey(d.id, up.sha256)));
    const got = await original(one.api, d.id);
    assert.equal(got.status, 200, got.error ?? '');
    assert.ok(got.bytes.equals(bytes), 'byte for byte');
    assert.equal(got.headers.get(ORIGINAL_SHA256_HEADER), up.sha256);
    assert.equal(got.headers.get('content-type'), 'application/pdf');
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(got.headers.get('content-disposition'), `attachment; filename="original-${up.sha256.slice(0, 16)}.pdf"; filename*=UTF-8''report.txt`);
    // Every download is audited, with the hash and the size, never the file's name.
    const events = await one.api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.original_downloaded'), eq(auditEvent.targetId, d.id)));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.details, { revisionId: rev.id, sha256: up.sha256, byteLength: bytes.length, mediaType: 'application/pdf' });
    // Searchable by its words.
    assert.ok((await searchHits(one.c, 'invented report')).includes(d.id));
    // No audit event of the job carries the file's name or its text.
    const all = JSON.stringify((await one.api.db.orm.select({ details: auditEvent.details }).from(auditEvent)).map(e => e.details));
    assert.ok(!all.includes('report.txt') && !all.includes('three pages'), 'no file name or text in the audit');
  });

  test('a scan is kept and not read; a PDF with two picture pages of ten is read in part (§12 test 3)', async () => {
    const scan = NOT_READ['scanned']!.make();
    const { upload: up, result } = await bringIn(one, 'scan.pdf', scan);
    assert.deepEqual(result?.reading, { state: 'not_read', reason: 'no_text' });
    const d = await detail(one.c, result!.sourceId);
    assert.equal(d.currentRevision.contentText, '');
    assert.deepEqual([d.currentRevision.reading?.state, d.currentRevision.reading?.reason], ['not_read', 'no_text']);
    assert.ok((await original(one.api, d.id)).bytes.equals(scan), 'the original is still downloadable');
    assert.equal(up.sha256, d.currentRevision.original?.sha256);

    const ten = READABLE['two-picture-pages-of-ten']!();
    const partly = await bringIn(one, 'ten.pdf', ten);
    assert.deepEqual(partly.result?.reading, { state: 'read_in_part', reason: null });
    const parts = await partsOf(one.api, partly.result!.revisionId!);
    assert.deepEqual(parts.filter(p => p.state === 'no_text').map(p => p.number), [3, 7]);
    assert.ok(parts.filter(p => p.state === 'no_text').every(p => p.startChar === p.endChar));
  });

  test('kept, not read: a picture and an old or locked Office file; a password PDF is locked; nothing of them is text', async () => {
    const picture = await bringIn(one, 'photo.png', PNG);
    assert.deepEqual([picture.result?.mediaType, picture.result?.reading], ['image/png', { state: 'not_read', reason: 'type_not_read' }]);
    const pd = await detail(one.c, picture.result!.sourceId);
    assert.deepEqual(pd.currentRevision.textMadeBy, { name: 'poii.file-kind', version: 1 });
    assert.deepEqual(pd.currentRevision.reading?.libraries, {});
    assert.ok((await original(one.api, pd.id)).bytes.equals(PNG));

    const old = await bringIn(one, 'minutes.doc', OLE);
    assert.deepEqual([old.result?.mediaType, old.result?.reading], ['application/msword', { state: 'not_read', reason: 'locked' }]);
    const locked = await bringIn(one, 'locked.pdf', NOT_READ['locked-file']!.make());
    assert.deepEqual(locked.result?.reading, { state: 'not_read', reason: 'locked' });
    const cut = await bringIn(one, 'cut.pdf', NOT_READ['cut-off']!.make());
    assert.deepEqual(cut.result?.reading, { state: 'not_read', reason: 'damaged' });
  });

  test('refused kinds keep nothing; a text file becomes a source of text; a file too large is refused before any job', async () => {
    const sourcesBefore = Number((await one.api.db.orm.select({ n: count() }).from(source))[0]!.n);
    const zip = makeZip([{ name: 'holiday/a.jpg', data: Buffer.from('not really a picture') }]);
    const refused = await bringIn(one, 'archive.docx', zip);
    assert.equal(refused.job.status, 'failed');
    assert.equal(refused.job.error?.code, 'file_kind_refused');
    const sound = await bringIn(one, 'song.mp3', Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xfb]));
    assert.equal(sound.job.error?.code, 'file_kind_refused');
    assert.equal(Number((await one.api.db.orm.select({ n: count() }).from(source))[0]!.n), sourcesBefore, 'no source made');
    assert.equal(sound.job.attempts, 1, 'a refusal is never retried');

    const text = '# Notes\n\nThe Larkspur supplier visit moved to Thursday.\n';
    const asText = await bringIn(one, 'notes.pdf', Buffer.from(text));
    assert.deepEqual([asText.result?.outcome, asText.result?.reading, asText.result?.mediaType, asText.result?.nameDisagrees], ['created', null, 'text/plain', true]);
    const td = await detail(one.c, asText.result!.sourceId);
    assert.deepEqual([td.currentRevision.contentText, td.currentRevision.original, td.currentRevision.reading], [text, null, null]);

    const small = await install({ POII_FILE_MAX_BYTES: '1000' });
    const bigBytes = READABLE['three-pages']!();
    assert.ok(bigBytes.length > 1000);
    const big = await uploadFile(small, 'big.pdf', bigBytes);
    const tooLarge = await small.c.post('/v1/sources/files', { uploadId: big.id });
    assert.deepEqual([tooLarge.status, tooLarge.body.error], [413, 'file_too_large']);
    assert.equal((await small.c.post('/v1/sources/files', { uploadId: newId() })).status, 404);
  });

  test('hostile PDFs end as not read with their reason, the original kept, and the API answers throughout (§12 test 4)', async () => {
    const huge = sharedPageTree(7);
    const up = await uploadFile(one, 'pages.pdf', huge);
    const started = await one.c.post('/v1/sources/files', { uploadId: up.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const draining = one.runner.drain();
    const health = await fetch(`${one.api.base}/health/live`);
    assert.equal(health.status, 200, 'the API answers while a file is read');
    await draining;
    const reading = JobView.parse((await one.c.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.equal(reading.status, 'succeeded', JSON.stringify(reading));
    const result = FileBroughtIn.parse(reading.result);
    assert.deepEqual(result.reading, { state: 'not_read', reason: 'too_large' });
    const d = await detail(one.c, result.sourceId);
    assert.deepEqual(d.currentRevision.reading?.limit, { name: 'maxPdfPages', allowed: 2000, found: 10_000_000 }, 'the limit and the file\'s own figure');
    assert.equal(d.currentRevision.contentText, '', 'nothing of a file over a limit is kept as text');
    assert.ok((await original(one.api, d.id)).bytes.equals(huge));
    const loop = await bringIn(one, 'loop.pdf', NOT_READ['page-tree-loop']!.make());
    assert.deepEqual(loop.result?.reading, { state: 'not_read', reason: 'damaged' });

    // The limits are settings (POII_FILE_READ_*): lowered, a file over them is too large, with the limit it passed.
    const lowered = await install({ POII_FILE_READ_MAX_PDF_PAGES: '5', POII_FILE_READ_MAX_TEXT_CHARS: '100' });
    const ten = await bringIn(lowered, 'ten.pdf', READABLE['two-picture-pages-of-ten']!());
    assert.deepEqual(ten.result?.reading, { state: 'not_read', reason: 'too_large' });
    assert.deepEqual((await detail(lowered.c, ten.result!.sourceId)).currentRevision.reading?.limit, { name: 'maxPdfPages', allowed: 5, found: 10 });
    const words = await bringIn(lowered, 'words.pdf', READABLE['three-pages']!());
    const wd = await detail(lowered.c, words.result!.sourceId);
    assert.deepEqual([wd.currentRevision.reading?.reason, wd.currentRevision.reading?.limit], ['too_large', { name: 'maxTextChars', allowed: 100, found: null }]);
    assert.equal(wd.currentRevision.contentText, '');
  });

  test('the same bytes twice are one source and two arrivals; a never-send arrival tightens; two unread files are two (§12 test 10)', async () => {
    const pdf = makePdf({ pages: [{ lines: ['An invented note about the Brindlecombe archive.'] }] });
    const first = await bringIn(one, 'note.pdf', pdf);
    const again = await bringIn(one, 'copy of note.pdf', pdf);
    assert.deepEqual([again.result?.outcome, again.result?.deduplicated, again.result?.sourceId], ['same_content', true, first.result!.sourceId]);
    // It says how much of the file it already is was read, as the first time did.
    assert.deepEqual([first.result?.reading, again.result?.reading], [{ state: 'read', reason: null }, { state: 'read', reason: null }]);
    assert.notEqual(again.upload.id, first.upload.id);
    const arrivals = await one.api.db.orm.select().from(sourceArrival).where(eq(sourceArrival.sourceId, first.result!.sourceId)).orderBy(asc(sourceArrival.arrivedAt));
    assert.deepEqual(arrivals.map(a => [a.outcome, a.contentSha256, a.fileName]), [['created', sha(pdf), 'note.pdf'], ['same_content', sha(pdf), 'copy of note.pdf']]);
    const never = await bringIn(one, 'note.pdf', pdf, { aiAllowed: false });
    assert.deepEqual([never.result?.deduplicated, never.result?.neverSendTightened], [true, true]);
    assert.equal((await detail(one.c, first.result!.sourceId)).aiAllowed, false, 'the strictest setting wins');
    const allowed = await bringIn(one, 'note.pdf', pdf, { aiAllowed: true });
    assert.equal(allowed.result?.neverSendTightened, false);
    assert.equal((await detail(one.c, first.result!.sourceId)).aiAllowed, false, 'an allowed arrival never loosens');
    // Two pictures: both empty of text, never taken for the same file. The same picture again says it was not read.
    const a = await bringIn(one, 'a.png', Buffer.concat([PNG, Buffer.from('a')]));
    const b = await bringIn(one, 'b.png', Buffer.concat([PNG, Buffer.from('b')]));
    assert.notEqual(a.result!.sourceId, b.result!.sourceId);
    const aAgain = await bringIn(one, 'a again.png', Buffer.concat([PNG, Buffer.from('a')]));
    assert.deepEqual([aAgain.result?.sourceId, aAgain.result?.deduplicated], [a.result!.sourceId, true]);
    assert.deepEqual([a.result?.reading, aAgain.result?.reading], [{ state: 'not_read', reason: 'type_not_read' }, { state: 'not_read', reason: 'type_not_read' }]);
    // Text and a PDF of the same words are two sources too (the PDF is identified by its bytes).
    const words = (await detail(one.c, first.result!.sourceId)).currentRevision.contentText;
    const pasted = await one.c.post('/v1/sources', { title: 'Pasted', kind: 'paste', content: words });
    assert.equal(pasted.status, 201, 'a paste of the same text is not the file (ADR-0025 §6)');
    assert.notEqual(pasted.body.id, first.result!.sourceId);
  });

  test('a new version of a file is a new revision: evidence re-anchored, the old revision still opens; the same bytes add nothing (§12 test 6, in part)', async () => {
    const v1 = makePdf({ pages: [{ lines: ['Decision: the Quillmoor depot opens in May.'] }, { lines: ['Appendix: an invented note that will go.'] }] });
    const v2 = makePdf({ pages: [{ lines: ['Preface added in the second version.'] }, { lines: ['Decision: the Quillmoor depot opens in May.'] }] });
    const first = await bringIn(one, 'plan.pdf', v1);
    const id = first.result!.sourceId;
    const text1 = (await detail(one.c, id)).currentRevision.contentText;
    const quote = (needle: string) => ({ sourceId: id, startChar: text1.indexOf(needle), endChar: text1.indexOf(needle) + needle.length });
    const made = await one.c.post('/v1/records', {
      kind: 'decision', title: 'Quillmoor in May', body: '', statementMode: 'quoted', statedRole: 'owner',
      evidence: [quote('the Quillmoor depot opens in May.'), quote('an invented note that will go.')],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const second = await bringIn(one, 'plan v2.pdf', v2, { note: 'second version' }, `/v1/sources/${id}/files`);
    assert.deepEqual([second.result?.outcome, second.result?.sourceId], ['revision_added', id]);
    assert.deepEqual(second.result?.reanchored, { exact: 0, moved: 1, lost: 1 });
    const d = await detail(one.c, id);
    assert.equal(d.revisions.length, 2);
    assert.deepEqual(d.revisions.map(r => r.original?.sha256), [sha(v1), sha(v2)]);
    const evidence = RecordDetail.parse((await one.c.get(`/v1/records/${made.body.id}`)).body).evidence;
    assert.deepEqual(evidence.map(e => e.anchorResult).sort(), ['lost', 'moved']);
    // The old revision still opens, and its original is the first file's bytes.
    assert.ok((await original(one.api, id, `?revisionId=${d.revisions[0]!.id}`)).bytes.equals(v1));
    assert.ok((await original(one.api, id)).bytes.equals(v2));
    // The same bytes again: nothing is created.
    const same = await bringIn(one, 'plan v2 again.pdf', v2, {}, `/v1/sources/${id}/files`);
    assert.deepEqual([same.result?.outcome, same.result?.deduplicated, same.result?.reading], ['same_content', true, { state: 'read', reason: null }]);
    assert.equal((await detail(one.c, id)).revisions.length, 2);
    // Other bytes with the very same text: one source cannot hold two revisions of the same text until the old
    // uniqueness rule is narrowed (ADR-0025 §6, a later contract migration). The job says so once, and is not retried.
    const sameText = makePdf({ pages: [{ lines: ['Preface added in the second version.'] }, { lines: ['Decision: the Quillmoor depot opens in May.'] }], info: { Title: 'Other bytes' } });
    const twin = await bringIn(one, 'plan v2 resaved.pdf', sameText, {}, `/v1/sources/${id}/files`);
    assert.deepEqual([twin.job.status, twin.job.error?.code, twin.job.attempts], ['failed', 'revision_content_exists', 1]);
    assert.ok(!stored(one.api, originalStorageKey(id, sha(sameText))), 'the copy nothing names is gone');
    // A text file is not a new version of a file, and neither is text sent as a revision; a text source takes no file.
    const text = await bringIn(one, 'plan.txt', Buffer.from('Plain words.\n'), {}, `/v1/sources/${id}/files`);
    assert.equal(text.job.error?.code, 'file_kind_refused');
    const typed = await one.c.post(`/v1/sources/${id}/revisions`, { content: 'Plain words typed as the next version.\n', note: 'typed up' });
    assert.deepEqual([typed.status, typed.body.error], [409, 'source_is_a_file']);
    const after = await detail(one.c, id);
    assert.deepEqual([after.revisions.length, after.currentRevision.original?.sha256], [2, sha(v2)], 'the file is as it was');
    const paste = await one.c.post('/v1/sources', { title: 'A paste', kind: 'paste', content: 'Some pasted words.\n' });
    const up = await uploadFile(one, 'plan.pdf', v1);
    const refused = await one.c.post(`/v1/sources/${paste.body.id}/files`, { uploadId: up.id });
    assert.deepEqual([refused.status, refused.body.error], [409, 'source_not_a_file']);
  });

  test('the download is fenced: AI context, tokens, the connector and share links never get an original; a viewer does, audited (§12 test 8)', async () => {
    const pdf = makePdf({ pages: [{ lines: ['An invented page for the fence.'] }] });
    const { result } = await bringIn(one, 'fence.pdf', pdf);
    const id = result!.sourceId;
    const ai = await original(one.api, id, '', { 'x-poii-ai-context': '1' });
    assert.deepEqual([ai.status, ai.error], [409, 'original_not_for_ai']);
    const token = await one.c.post('/v1/tokens', { name: 'reader', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(token.status, 201, JSON.stringify(token.body));
    const byToken = await original(one.api, id, '', { authorization: `Bearer ${token.body.secret}` });
    assert.deepEqual([byToken.status, byToken.error], [403, 'forbidden']);
    // A share link shows the text layer like any source (ADR-0025 §7): nothing of the original, not even its hash.
    const link = await one.c.post('/v1/share-links', { kind: 'conversation', targetId: id });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const secret = String(link.body.path).slice('/s/'.length);
    const shared = await fetch(`${one.api.base}/v1/shared/${secret}`, { headers: { accept: 'application/json' } });
    assert.equal(shared.status, 200);
    const sharedText = await shared.text();
    assert.ok(sharedText.includes('An invented page for the fence.'), 'the shared view is the text layer');
    for (const absent of [sha(pdf), '%PDF', 'originalSha256', 'original']) assert.ok(!sharedText.includes(absent), `no ${absent} through a link`);
    // Its secret opens no original either: this route reads a person's session, or a token that is refused.
    const bySecret = await original(one.api, id, '', { authorization: `Bearer ${secret}` });
    assert.ok(bySecret.status === 401 || bySecret.status === 403, String(bySecret.status));

    // The service itself, for actors this install's sign-in cannot make: a connector's assistant and a viewer.
    const originals = one.api.app.get(OriginalsService);
    const owner = (await one.api.db.orm.select().from(actor).where(eq(actor.kind, 'person')).limit(1))[0]!;
    const ws = { id: owner.workspaceId, name: 'test' };
    const make = async (kind: 'person' | 'ai_assistant') => (await one.api.db.orm.insert(actor).values({
      id: newId(), workspaceId: owner.workspaceId, kind, displayName: `${kind} for the fence`, details: {},
    }).returning())[0]!;
    const assistant = { actor: { ...(await make('ai_assistant')), connector: { scopes: ['read'] } }, workspace: ws, requestId: 'fence-1' } as unknown as RequestContext;
    await assert.rejects(originals.open(assistant, id, undefined, false), (e: { code?: string }) => e.code === 'forbidden');
    const viewer = { actor: { ...(await make('person')), role: 'viewer' }, workspace: ws, requestId: 'fence-2' } as unknown as RequestContext;
    const opened = await originals.open(viewer, id, undefined, false);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    assert.ok(Buffer.concat(chunks).equals(pdf));
    const audited = await one.api.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.original_downloaded'), eq(auditEvent.targetId, id), eq(auditEvent.actorId, viewer.actor.id)));
    assert.equal(audited.length, 1, 'the viewer\'s download is audited');
  });

  test('deleting a file source removes every copy of its bytes: its own, and the upload once nothing else uses it (§12 test 9)', async () => {
    const words = 'Decision: the invented Hollowmere route is closed.';
    const pdf = makePdf({ pages: [{ lines: [words] }] });
    const first = await bringIn(one, 'route.pdf', pdf);
    const again = await bringIn(one, 'route copy.pdf', pdf);
    const id = first.result!.sourceId;
    const text = (await detail(one.c, id)).currentRevision.contentText;
    const made = await one.c.post('/v1/records', {
      kind: 'decision', title: 'Hollowmere closed', body: '', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: id, startChar: text.indexOf('the invented'), endChar: text.indexOf('the invented') + 'the invented Hollowmere route'.length }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    // PR 9 works a citation's place out of the map; here it is written as PR 9 would, to prove deletion keeps it.
    const place = { kind: 'page', from: 1, to: 1 };
    await one.api.db.orm.update(recordEvidence).set({ locator: sql`${recordEvidence.locator} || ${JSON.stringify({ place })}::jsonb` })
      .where(eq(recordEvidence.sourceId, id));
    const key = originalStorageKey(id, sha(pdf));
    assert.ok(stored(one.api, key) && stored(one.api, uploadStorageKey(sha(pdf))));

    const deleted = await one.c.del(`/v1/sources/${id}`, { reason: 'test' });
    assert.equal(deleted.status, 204, JSON.stringify(deleted.body));
    assert.ok(!stored(one.api, key), 'the source\'s own copy is gone');
    assert.ok(!stored(one.api, uploadStorageKey(sha(pdf))), 'the upload\'s copy is gone');
    const left = await one.api.db.orm.select({ id: upload.id }).from(upload).where(eq(upload.sha256, sha(pdf)));
    assert.deepEqual(left, [], 'both uploads it arrived from are gone');
    assert.ok(!(await one.api.db.orm.select({ id: sourceRevision.id }).from(sourceRevision).where(eq(sourceRevision.sourceId, id))).length);
    assert.equal((await searchHits(one.c, 'Hollowmere')).filter(h => h === id).length, 0, 'search finds nothing');
    const evidence = RecordDetail.parse((await one.c.get(`/v1/records/${made.body.id}`)).body).evidence[0]!;
    assert.equal(evidence.sourceId, null, 'the evidence reads unavailable');
    assert.deepEqual((evidence.locator as { place?: unknown }).place, place, 'and keeps its place');
    assert.ok(again.upload.id);

    // Bytes another item still uses stay: an upload of the same bytes not brought in, and an import batch listing them.
    const shared = makePdf({ pages: [{ lines: ['An invented page that two people uploaded.'] }] });
    const kept = await bringIn(one, 'shared.pdf', shared);
    const other = await uploadFile(one, 'shared again.pdf', shared);
    assert.equal((await one.c.del(`/v1/sources/${kept.result!.sourceId}`, {})).status, 204);
    assert.ok(stored(one.api, uploadStorageKey(sha(shared))), 'another upload still uses the bytes');
    assert.deepEqual((await one.api.db.orm.select({ id: upload.id }).from(upload).where(eq(upload.sha256, sha(shared)))).map(u => u.id), [other.id]);
    const listed = makePdf({ pages: [{ lines: ['An invented page listed in an import batch.'] }] });
    const inBatch = await bringIn(one, 'listed.pdf', listed);
    const owner = (await one.api.db.orm.select().from(actor).where(eq(actor.kind, 'person')).limit(1))[0]!;
    await one.api.db.orm.insert(importBatch).values({
      id: newId(), workspaceId: owner.workspaceId, createdByActorId: owner.id, uploads: [{ uploadId: inBatch.upload.id, fileName: 'listed.pdf', sha256: sha(listed), byteLength: listed.length }],
    });
    assert.equal((await one.c.del(`/v1/sources/${inBatch.result!.sourceId}`, {})).status, 204);
    assert.ok(stored(one.api, uploadStorageKey(sha(listed))), 'an import batch still reads the bytes');
    assert.ok(!stored(one.api, originalStorageKey(inBatch.result!.sourceId, sha(listed))), 'the source\'s own copy goes all the same');
  });

  test('a backup carries the file, its map and its original; a restore into an empty install reads nothing again (§12 test 1); v1 refuses', async () => {
    const two = await install();
    const pdf = READABLE['two-picture-pages-of-ten']!();
    const { result } = await bringIn(two, 'ten.pdf', pdf);
    const before = await detail(two.c, result!.sourceId);
    const partsBefore = await partsOf(two.api, before.currentRevision.id);
    const v1 = await two.c.post('/v1/backup', {});
    assert.deepEqual([v1.status, v1.body.error], [409, 'backup_v1_holds_files']);

    const { backupId } = await makeBackup(two.api, two.c);
    const { bytes: file } = await download(two.api, backupId);
    const three = await install();
    const up = await uploadBackup(three.api, three.c, file);
    const restoring = await runJob(three.api, three.c, (await three.c.post('/v1/restore', { uploadId: up.id })).body.id);
    assert.equal(restoring.status, 'succeeded', JSON.stringify(restoring));
    const after = await detail(three.c, result!.sourceId);
    assert.deepEqual(after.currentRevision, before.currentRevision, 'the same text, original, extractor and reading');
    const partsAfter = await partsOf(three.api, after.currentRevision.id);
    const shape = (rows: typeof partsBefore) => rows.map(({ createdAt: _c, ...rest }) => rest);
    assert.deepEqual(shape(partsAfter), shape(partsBefore), 'the same map');
    const got = await original(three.api, after.id);
    assert.ok(got.bytes.equals(pdf), 'the original, byte for byte, after a restore');
    assert.equal(got.headers.get(ORIGINAL_SHA256_HEADER), sha(pdf));
    const jobs = await three.api.db.orm.select({ kind: job.kind }).from(job).where(eq(job.kind, BRING_IN_FILE_JOB));
    assert.deepEqual(jobs, [], 'nothing was read again');
  });

});
