// ADR-0025 §11 PR 8, "Read again", through the real HTTP API on fresh, migrated databases, with real jobs, the real
// reading child (file-reading/run-child.ts) and the real registry, and a real storage directory. Nothing is mocked; every
// file is invented by test/file-reading/pdf-fixtures.ts or written here.
//
// §12 test 6: a file whose revision was made by a test extractor that read it differently ("poii.test-pdf-reader", the
// text and map written as that extractor would have given them) is read again by the extractor the registry names for
// PDFs today: a new revision of the same source appears, made from the same original; its marks become exact, moved or
// lost, none silently re-pointed, each place worked out again from the new map; the old revision still opens. Read
// again once more, or a file the current extractor read, nothing is created and an audit event says it was checked and
// by which version. Also: a reading with no text never takes a revision's text away; a kind no extractor reads is
// checked by `poii.file-kind`; the original's SHA-256 is checked each time and a mismatch stops the job; a source that
// changed after the request is left as it is; the owner's run over every file, which only the owner may start.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import {
  FileReadAgain, FilesReadAgain, JobView, READ_AGAIN_JOB, READ_ALL_AGAIN_JOB, type Locator, type Place, SearchResponse, SourceArrivalView,
  SourceDetail,
} from '@poii/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { withMembership } from '../src/common/membership.js';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, recordEvidence, sourcePassage, sourceRevision, sourceRevisionPart, workspace } from '../src/db/schema/index.js';
import { NOTHING_STATED, type Extraction, type ExtractorInfo, type Part } from '../src/file-reading/extractor.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { originalStorageKey } from '../src/modules/sources/originals.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { makePdf, NOT_READ } from './file-reading/pdf-fixtures.js';
import { bringIn, sha, uploadFile, type Install } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const CHUNK = 64 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
/** The extractor that made the first revision of the seeded files: a test one, which read the PDF differently. */
const TEST_READER: ExtractorInfo = { name: 'poii.test-pdf-reader', version: 1, libraries: {} };
const TODAY = { name: 'poii.pdf-text', version: 1 };

type Fresh = { url: string; drop: () => Promise<void> };
interface Installed extends Install { runner: JobRunner }

const dbs: Fresh[] = [];
const apis: TestApi[] = [];
async function install(): Promise<Installed> {
  const fresh = await createFreshDatabase();
  dbs.push(fresh);
  const api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(CHUNK) });
  apis.push(api);
  return { api, c: client(api.base), runner: api.app.get(JobRunner) };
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
const partsOf = (api: TestApi, revisionId: string) => api.db.orm.select().from(sourceRevisionPart)
  .where(eq(sourceRevisionPart.revisionId, revisionId)).orderBy(asc(sourceRevisionPart.ordinal));
const storedPath = (api: TestApi, key: string) => join(api.storageDir, ...key.split('/'));
const events = (api: TestApi, action: string, targetId?: string) => api.db.orm.select().from(auditEvent)
  .where(and(eq(auditEvent.action, action), targetId ? eq(auditEvent.targetId, targetId) : undefined)).orderBy(asc(auditEvent.at), asc(auditEvent.id));

/** The owner, as a job or a request would act for them. */
async function ownerContext(api: TestApi): Promise<RequestContext> {
  const owner = (await api.db.orm.select().from(actor).where(eq(actor.kind, 'person')).limit(1))[0]!;
  const ws = (await api.db.orm.select().from(workspace).where(eq(workspace.id, owner.workspaceId)))[0]!;
  return { actor: await withMembership(api.db.orm, owner, ws.id), workspace: { id: ws.id, name: ws.name }, requestId: 'read-again-test' } as RequestContext;
}

/** Pages joined by a blank line, as an extractor writes them, with their map. */
function pages(texts: string[]): { text: string; parts: Part[] } {
  const parts: Part[] = [];
  let at = 0;
  for (const [i, t] of texts.entries()) {
    if (i > 0) at += 2;
    parts.push({ kind: 'page', number: i + 1, name: null, level: null, start: at, end: at + t.length, state: t ? 'read' : 'no_text', lineRuns: null, hidden: false });
    at += t.length;
  }
  return { text: texts.join('\n\n'), parts };
}

/**
 * A file brought in as the bring-in job stores it, but whose revision was made by TEST_READER: its original in the
 * source's folder, its upload named, and the text and map that test extractor gave.
 */
async function seededByTestReader(one: Installed, fileName: string, bytes: Buffer, read: { text: string; parts: Part[] }, aiAllowed = true): Promise<string> {
  const up = await uploadFile(one, fileName, bytes);
  const sourceId = newId();
  const key = originalStorageKey(sourceId, up.sha256);
  await one.api.ports.storage.put(key, bytes);
  const extraction: Extraction = {
    state: 'read', reason: null, limit: null, mediaType: 'application/pdf', text: read.text, parts: read.parts, leftOut: {}, stated: NOTHING_STATED,
  };
  const stored = await one.api.app.get(SourcesService).storeFile(await ownerContext(one.api), {
    sourceId: null, uploadId: up.id, fileName, title: null, aiAllowed, originalSha256: up.sha256, originalByteLength: bytes.length,
    newSourceId: sourceId, note: null, original: { storageKey: key, mediaType: 'application/pdf' }, extractor: TEST_READER, extraction,
  });
  assert.equal(stored.outcome, 'created');
  return sourceId;
}

/** Starts reading one file again and runs the job to its end. */
async function readAgain(one: Installed, sourceId: string) {
  const started = await one.c.post(`/v1/sources/${sourceId}/read-again`, {});
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await one.runner.drain();
  const job = JobView.parse((await one.c.get(`/v1/jobs/${started.body.jobId}`)).body);
  assert.equal(job.kind, READ_AGAIN_JOB);
  return { job, result: job.status === 'succeeded' ? FileReadAgain.parse(job.result) : null };
}

const A = 'Decision: the Quillmoor depot opens in May.';
const B = 'Appendix: the invented Larkfield road stays open.';
const MADE_UP = 'A line the test reader made up.';

describe('reading a file again (integration, fresh databases)', { skip: skipIntegration }, () => {
  let one: Installed;
  before(async () => {
    one = await install();
  });
  after(closeAll);

  test('a file the current extractor read: nothing is created, and an audit event says which version checked it (§12 test 6)', async () => {
    const pdf = makePdf({ pages: [{ lines: ['An invented page read the same way twice.'] }] });
    const brought = await bringIn(one, 'same.pdf', pdf);
    const id = brought.result!.sourceId;
    const before = await detail(one.c, id);
    const { job, result } = await readAgain(one, id);
    assert.ok(result, JSON.stringify(job.error));
    assert.deepEqual(result, {
      sourceId: id, readRevisionId: before.currentRevision.id, outcome: 'unchanged', revisionId: null, textMadeBy: TODAY,
      reading: { state: 'read', reason: null }, code: null,
    });
    const after = await detail(one.c, id);
    assert.equal(after.revisions.length, 1, 'nothing is created');
    const [event] = await events(one.api, 'source.read_again', id);
    assert.ok(event);
    assert.deepEqual(event.details, {
      outcome: 'unchanged', readRevisionId: before.currentRevision.id,
      file: {
        originalSha256: sha(pdf), originalByteLength: pdf.length, mediaType: 'application/pdf', readState: 'read', readReason: null,
        textMadeBy: 'poii.pdf-text', textMadeByVersion: 1, parts: 1, libraries: { 'pdfjs-dist': '6.5.438' },
        revisionTextMadeBy: 'poii.pdf-text', revisionTextMadeByVersion: 1, revisionReadState: 'read', revisionReadReason: null,
      },
    });
    assert.ok(!JSON.stringify(event.details).includes('same.pdf') && !JSON.stringify(event.details).includes('invented page'), 'no name or text');
  });

  test('another extractor\'s text: a new revision from the same original, marks exact, moved or lost, places worked out again; the old revision opens (§12 test 6)', async () => {
    const pdf = makePdf({ pages: [{ lines: [A] }, { lines: [B] }] });
    const old = pages([A, MADE_UP, B]);
    const id = await seededByTestReader(one, 'plan.pdf', pdf, old);
    const first = await detail(one.c, id);
    const rev1 = first.currentRevision;
    assert.deepEqual(rev1.textMadeBy, { name: TEST_READER.name, version: 1 });
    assert.equal(rev1.contentText, old.text);
    const quote = (needle: string) => ({ sourceId: id, startChar: old.text.indexOf(needle), endChar: old.text.indexOf(needle) + needle.length });
    const made = await one.c.post('/v1/records', {
      kind: 'decision', title: 'Quillmoor in May', body: '', statementMode: 'quoted', statedRole: 'owner',
      evidence: [quote('the Quillmoor depot'), quote('the invented Larkfield road'), quote('made up')],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    // The places in the test reader's map, written as PR 9 writes them when a citation is made: pages 1, 3 and 2.
    const evidenceOf = async () => {
      const rows = await one.api.db.orm.select().from(recordEvidence).where(eq(recordEvidence.recordId, made.body.id));
      const by = (excerpt: string) => rows.find(r => (r.locator as unknown as Locator).excerpt === excerpt)!;
      return { exact: by('the Quillmoor depot'), moved: by('the invented Larkfield road'), lost: by('made up') };
    };
    const placed: Array<[keyof Awaited<ReturnType<typeof evidenceOf>>, Place]> = [
      ['exact', { kind: 'page', from: 1, to: 1 }], ['moved', { kind: 'page', from: 3, to: 3 }], ['lost', { kind: 'page', from: 2, to: 2 }],
    ];
    const seeded = await evidenceOf();
    for (const [which, place] of placed) {
      await one.api.db.orm.update(recordEvidence).set({ locator: { ...(seeded[which].locator as object), place } as never }).where(eq(recordEvidence.id, seeded[which].id));
    }
    const lostBefore = (await evidenceOf()).lost;
    const arrivalsBefore = SourceArrivalView.array().parse((await one.c.get(`/v1/sources/${id}/arrivals`)).body).length;

    const { job, result } = await readAgain(one, id);
    assert.ok(result, JSON.stringify(job.error));
    assert.deepEqual([result.outcome, result.readRevisionId, result.textMadeBy, result.reading, result.reanchored, result.code], [
      'revision_added', rev1.id, TODAY, { state: 'read', reason: null }, { exact: 1, moved: 1, lost: 1 }, null,
    ]);

    // A new revision of the same source, made from the same original by today's extractor; one stored object.
    const d = await detail(one.c, id);
    assert.equal(d.revisions.length, 2);
    const rev2 = d.currentRevision;
    assert.equal(rev2.id, result.revisionId);
    assert.equal(rev2.contentText, `${A}\n\n${B}`);
    assert.deepEqual(rev2.original, rev1.original, 'the same original, byte for byte, under the same name');
    assert.deepEqual([rev2.textMadeBy, rev2.reading?.libraries], [TODAY, { 'pdfjs-dist': '6.5.438' }]);
    assert.deepEqual(d.revisions[0]!.textMadeBy, { name: TEST_READER.name, version: 1 }, 'the old revision still says what read it');
    const rows = await one.api.db.orm.select({ id: sourceRevision.id, key: sourceRevision.storageKey, from: sourceRevision.originalFrom })
      .from(sourceRevision).where(eq(sourceRevision.sourceId, id)).orderBy(asc(sourceRevision.revisionNo));
    assert.deepEqual(rows.map(r => r.key), [originalStorageKey(id, sha(pdf)), originalStorageKey(id, sha(pdf))]);
    assert.deepEqual(rows[1]!.from, rows[0]!.from, 'where the bytes came from is the same');
    const map = await partsOf(one.api, rev2.id);
    assert.deepEqual(map.map(p => [p.kind, p.number, p.startChar, p.endChar]), [['page', 1, 0, A.length], ['page', 2, A.length + 2, A.length + 2 + B.length]]);
    assert.equal(SourceArrivalView.array().parse((await one.c.get(`/v1/sources/${id}/arrivals`)).body).length, arrivalsBefore, 'nothing arrived');

    // Marks: exact and moved follow, their places worked out from the new map; the lost one is never re-pointed.
    const now = await evidenceOf();
    const loc = (row: typeof now.exact) => row.locator as unknown as Locator;
    assert.deepEqual([now.exact.anchorResult, now.exact.revisionId, loc(now.exact).startChar, loc(now.exact).place], ['exact', rev2.id, A.indexOf('the Quillmoor depot'), { kind: 'page', from: 1, to: 1 }]);
    assert.deepEqual([now.moved.anchorResult, now.moved.revisionId, loc(now.moved).startChar, loc(now.moved).place], [
      'moved', rev2.id, rev2.contentText.indexOf('the invented Larkfield road'), { kind: 'page', from: 2, to: 2 },
    ]);
    assert.equal(rev2.contentText.slice(loc(now.moved).startChar, loc(now.moved).endChar), 'the invented Larkfield road');
    assert.deepEqual([now.lost.anchorResult, now.lost.revisionId, now.lost.locator], ['lost', rev1.id, lostBefore.locator], 'kept as it was, place and all');
    // The old revision still opens, with its own text, and the lost passage still reads there.
    const opened = await one.c.get(`/v1/sources/${id}/revisions/${rev1.id}`);
    assert.equal(opened.status, 200);
    assert.equal(opened.body.contentText, old.text);
    assert.equal((opened.body.contentText as string).slice(loc(now.lost).startChar, loc(now.lost).endChar), 'made up');
    // Found by its new words.
    const hits = SearchResponse.parse((await one.c.get(`/v1/search?q=${encodeURIComponent('Larkfield road')}`)).body).hits;
    assert.ok(hits.some(h => h.id === id));

    // The audit event: the reading, what it replaced and how marks moved; never the name or the text.
    const event = (await events(one.api, 'source.read_again', id)).at(-1)!;
    assert.deepEqual(event.details, {
      outcome: 'revision_added', readRevisionId: rev1.id, revisionId: rev2.id, revisionNo: 2, contentSha256: sha(rev2.contentText),
      reanchored: { exact: 1, moved: 1, lost: 1 },
      file: {
        originalSha256: sha(pdf), originalByteLength: pdf.length, mediaType: 'application/pdf', readState: 'read', readReason: null,
        textMadeBy: 'poii.pdf-text', textMadeByVersion: 1, parts: 2, libraries: { 'pdfjs-dist': '6.5.438' },
        revisionTextMadeBy: TEST_READER.name, revisionTextMadeByVersion: 1, revisionReadState: 'read', revisionReadReason: null,
      },
    });
    assert.ok(!JSON.stringify(event.details).includes('plan.pdf') && !JSON.stringify(event.details).includes('Quillmoor'));

    // Once more: the same text and map as today's extractor gives, so nothing is created.
    const again = await readAgain(one, id);
    assert.deepEqual([again.result?.outcome, again.result?.readRevisionId], ['unchanged', rev2.id]);
    assert.equal((await detail(one.c, id)).revisions.length, 2);
  });

  test('a file read again is cut into passages by its new map, as when it was brought in: a "# " line and a line like a conversation\'s header are text (ADR-0025 §4)', async () => {
    // One line a page, so that each would be a block of its own if the text were read as Markdown or as a conversation.
    const lines = ['# Not a heading', '### Message 1 · user · Someone · time unknown'];
    const pdf = makePdf({ pages: lines.map(line => ({ lines: [line] })) });
    const id = await seededByTestReader(one, 'markup-again.pdf', pdf, pages([...lines, MADE_UP]));
    const { job, result } = await readAgain(one, id);
    assert.ok(result, JSON.stringify(job.error));
    assert.equal(result.outcome, 'revision_added');
    const text = (await detail(one.c, id)).currentRevision.contentText;
    assert.equal(text, lines.join('\n\n'));
    const passages = await one.api.db.orm.select().from(sourcePassage).where(eq(sourcePassage.revisionId, result.revisionId!)).orderBy(asc(sourcePassage.ordinal));
    assert.deepEqual(passages.map(p => [p.kind, p.contentText]), lines.map(line => ['paragraph', line]));
  });

  test('a reading with no text never takes a revision\'s text away: not stored, with its reason', async () => {
    // A scan: today's extractor finds no text in it. The test reader "read" some, and a mark quotes it.
    const scan = NOT_READ['scanned']!.make();
    const read = pages(['Words the test reader found in a picture.']);
    const id = await seededByTestReader(one, 'scan.pdf', scan, read);
    const made = await one.c.post('/v1/records', {
      kind: 'fact', title: 'From the picture', body: '', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: id, startChar: 0, endChar: 5 }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const before = await detail(one.c, id);
    const { result } = await readAgain(one, id);
    assert.deepEqual([result?.outcome, result?.code, result?.reading, result?.revisionId], ['not_stored', 'no_text', { state: 'not_read', reason: 'no_text' }, null]);
    const after = await detail(one.c, id);
    assert.equal(after.revisions.length, 1);
    assert.equal(after.currentRevision.contentText, before.currentRevision.contentText);
    const evidence = (await one.api.db.orm.select().from(recordEvidence).where(eq(recordEvidence.recordId, made.body.id)))[0]!;
    assert.deepEqual([evidence.revisionId, evidence.anchorResult], [before.currentRevision.id, 'exact'], 'the mark is untouched');
    const event = (await events(one.api, 'source.read_again', id)).at(-1)!;
    assert.deepEqual([event.details.outcome, event.details.code], ['not_stored', 'no_text']);
  });

  test('a kind no extractor reads is checked by poii.file-kind: unchanged, not read', async () => {
    const brought = await bringIn(one, 'photo.png', PNG);
    assert.deepEqual(brought.result?.reading, { state: 'not_read', reason: 'type_not_read' });
    const { result } = await readAgain(one, brought.result!.sourceId);
    assert.deepEqual([result?.outcome, result?.textMadeBy, result?.reading], [
      'unchanged', { name: 'poii.file-kind', version: 1 }, { state: 'not_read', reason: 'type_not_read' },
    ]);
  });

  test('the original is checked each time it is read: changed or gone, the job stops, nothing is stored, and the audit says so', async () => {
    const pdf = makePdf({ pages: [{ lines: ['An invented page whose bytes will be changed in storage.'] }] });
    const id = (await bringIn(one, 'changed.pdf', pdf)).result!.sourceId;
    const revisionId = (await detail(one.c, id)).currentRevision.id;
    const path = storedPath(one.api, originalStorageKey(id, sha(pdf)));
    writeFileSync(path, Buffer.concat([pdf.subarray(0, pdf.length - 1), Buffer.from('!')]));
    const changed = await readAgain(one, id);
    assert.deepEqual([changed.job.status, changed.job.error?.code, changed.job.attempts], ['failed', 'original_changed', 1], 'never retried');
    assert.ok(!changed.job.error!.message.includes('changed.pdf'));
    assert.equal((await detail(one.c, id)).revisions.length, 1);
    let event = (await events(one.api, 'source.read_again', id)).at(-1)!;
    assert.deepEqual(event.details, { outcome: 'original_changed', readRevisionId: revisionId, originalSha256: sha(pdf), originalByteLength: pdf.length });

    rmSync(path);
    const gone = await readAgain(one, id);
    assert.deepEqual([gone.job.status, gone.job.error?.code], ['failed', 'original_missing']);
    event = (await events(one.api, 'source.read_again', id)).at(-1)!;
    assert.equal(event.details.outcome, 'original_missing');
  });

  test('a source that changed after the request is left as it is; refusals at the request', async () => {
    const pdf = makePdf({ pages: [{ lines: ['An invented page that gets a new version.'] }] });
    const id = (await bringIn(one, 'then v2.pdf', pdf)).result!.sourceId;
    const readRevisionId = (await detail(one.c, id)).currentRevision.id;
    // A file takes no text as a revision (409 source_is_a_file, ADR-0025 §5): the source changes by a new version of
    // the file, asked for before the read-again and run before it.
    const v2 = await uploadFile(one, 'then v2 (2).pdf', makePdf({ pages: [{ lines: ['An invented page, the second version.'] }] }));
    const version = await one.c.post(`/v1/sources/${id}/files`, { uploadId: v2.id });
    assert.equal(version.status, 202, JSON.stringify(version.body));
    const started = await one.c.post(`/v1/sources/${id}/read-again`, {});
    assert.equal(started.status, 202);
    await one.runner.drain();
    assert.equal(JobView.parse((await one.c.get(`/v1/jobs/${version.body.jobId}`)).body).status, 'succeeded');
    const job = JobView.parse((await one.c.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.deepEqual(FileReadAgain.parse(job.result), {
      sourceId: id, readRevisionId, outcome: 'source_changed', revisionId: null, textMadeBy: null, reading: null, code: null,
    });
    assert.equal((await detail(one.c, id)).revisions.length, 2, 'only the new version');

    const paste = await one.c.post('/v1/sources', { title: 'A paste', kind: 'paste', content: 'Invented words, pasted.' });
    assert.deepEqual([(await one.c.post(`/v1/sources/${paste.body.id}/read-again`, {})).body.error], ['source_not_a_file']);
    assert.equal((await one.c.post(`/v1/sources/${newId()}/read-again`, {})).status, 404);
    assert.equal((await one.c.post('/v1/sources/not-an-id/read-again', {})).status, 400);
  });
});

describe('the owner\'s run over every file (integration, a fresh database)', { skip: skipIntegration }, () => {
  let one: Installed;
  before(async () => {
    one = await install();
  });
  after(closeAll);

  test('every file is read again, one after another; text sources and deleted files are left out; a second run changes nothing; a changed original stops the run', async () => {
    const same = await bringIn(one, 'same.pdf', makePdf({ pages: [{ lines: ['An invented page the run finds unchanged.'] }] }));
    const archived = await bringIn(one, 'archived.pdf', makePdf({ pages: [{ lines: ['An invented archived page.'] }] }));
    assert.equal((await one.c.patch(`/v1/sources/${archived.result!.sourceId}`, { archived: true })).status, 200);
    const picture = await bringIn(one, 'photo.png', PNG);
    const differs = await seededByTestReader(one, 'differs.pdf', makePdf({ pages: [{ lines: [A] }, { lines: [B] }] }), pages([A, MADE_UP, B]));
    const neverSend = await seededByTestReader(one, 'never.pdf', makePdf({ pages: [{ lines: ['Invented Brackenhurst figures, never sent.'] }] }),
      pages(['Invented Brackenhurst figures, as the test reader saw them.']), false);
    const deleted = await bringIn(one, 'deleted.pdf', makePdf({ pages: [{ lines: ['An invented page deleted before the run.'] }] }));
    assert.equal((await one.c.del(`/v1/sources/${deleted.result!.sourceId}`, {})).status, 204);
    const paste = await one.c.post('/v1/sources', { title: 'A paste', kind: 'paste', content: 'Invented words the run never reads.' });
    assert.equal(paste.status, 201);

    const started = await one.c.post('/v1/sources/read-again', {});
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const twice = await one.c.post('/v1/sources/read-again', {});
    assert.deepEqual([twice.status, twice.body.jobId], [202, started.body.jobId], 'asking again while it waits returns the same run');
    await one.runner.drain();
    const job = JobView.parse((await one.c.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.equal(job.kind, READ_ALL_AGAIN_JOB);
    assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
    const run = FilesReadAgain.parse(job.result);
    assert.deepEqual({ ...run, changed: run.changed.map(f => [f.sourceId, f.outcome]).sort() }, {
      files: 5, unchanged: 3, revisionsAdded: 2, notStored: 0, sourceChanged: 0,
      changed: [[differs, 'revision_added'], [neverSend, 'revision_added']].sort(), more: false,
    });
    assert.deepEqual(job.progress, { done: 5, total: 5, message: 'Read 5 of 5 files again' });
    // Each file has its event, naming the run; the run has one with its counts.
    const perFile = (await events(one.api, 'source.read_again')).filter(e => e.details.runJobId === job.id);
    assert.deepEqual(perFile.map(e => e.targetId).sort(), [same.result!.sourceId, archived.result!.sourceId, picture.result!.sourceId, differs, neverSend].sort());
    const [summary] = await events(one.api, 'source.read_all_again');
    assert.deepEqual(summary?.details, { runJobId: job.id, files: 5, unchanged: 3, revisionsAdded: 2, notStored: 0, sourceChanged: 0, more: false });
    // A never-send file stays never-send, and its new text is withheld from AI like the old.
    const ns = await detail(one.c, neverSend);
    assert.deepEqual([ns.aiAllowed, ns.revisions.length], [false, 2]);
    const searched = async (headers: Record<string, string> = {}) => {
      const r = await one.c.get(`/v1/search?q=${encodeURIComponent('Brackenhurst figures')}`, headers);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return SearchResponse.parse(r.body).hits.map(h => h.id);
    };
    assert.ok((await searched()).includes(neverSend), 'a person finds it by its new words');
    assert.ok(!(await searched({ 'x-poii-ai-context': '1' })).includes(neverSend), 'never-send text is not given to AI');

    // A second run finds every file as the first left it.
    const second = await one.c.post('/v1/sources/read-again', {});
    assert.notEqual(second.body.jobId, started.body.jobId);
    await one.runner.drain();
    const rerun = FilesReadAgain.parse(JobView.parse((await one.c.get(`/v1/jobs/${second.body.jobId}`)).body).result);
    assert.deepEqual([rerun.files, rerun.unchanged, rerun.changed], [5, 5, []]);

    // A file whose stored original changed stops the run there and is reported.
    const key = originalStorageKey(same.result!.sourceId, same.upload.sha256);
    writeFileSync(storedPath(one.api, key), Buffer.from('%PDF-1.7 not the bytes that were kept'));
    const third = await one.c.post('/v1/sources/read-again', {});
    await one.runner.drain();
    const stopped = JobView.parse((await one.c.get(`/v1/jobs/${third.body.jobId}`)).body);
    assert.deepEqual([stopped.status, stopped.error?.code], ['failed', 'original_changed']);
    assert.ok(stopped.error!.message.includes(same.result!.sourceId), 'it names the source by its id');
    const reported = (await events(one.api, 'source.read_again', same.result!.sourceId)).at(-1)!;
    assert.deepEqual([reported.details.outcome, reported.details.runJobId], ['original_changed', third.body.jobId]);
  });
});
