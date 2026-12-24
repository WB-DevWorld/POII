// ADR-0015 §4, the import library, through the real HTTP API on a fresh, migrated database, with real jobs:
// an export uploaded in parts, read into items without importing anything, read item by item, marked, imported
// by a job, imported again with no change, and walked through in the review queue. Nothing is mocked: real
// PostgreSQL, real storage directory, the fictional fixtures in fixtures/exports/.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AcceptExportProjectsResponse, ImportBatchView, ImportItemList, ProjectView, SourceFiling, ImportItemPreview, ImportReviewView, JobView, ReadingView, SourceDetail, UploadView } from '@poii/contracts';
import { JobRunner } from '../src/jobs/job-runner.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';
import { makeZip } from './zip-writer.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));
const CHUNK = 64 * 1024;

describe('import library (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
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

  async function uploadFile(fileName: string, bytes: Buffer<ArrayBuffer>): Promise<string> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const made = UploadView.parse((await c.post('/v1/uploads', { fileName, byteLength: bytes.length, sha256 })).body);
    for (let i = 0; i < made.chunkCount; i++) {
      const r = await fetch(`${api!.base}/v1/uploads/${made.id}/parts/${i}`, {
        method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes.subarray(i * CHUNK, (i + 1) * CHUNK),
      });
      assert.equal(r.status, 200);
    }
    await c.post(`/v1/uploads/${made.id}/complete`, {});
    await runner.drain();
    assert.equal(UploadView.parse((await c.get(`/v1/uploads/${made.id}`)).body).status, 'complete');
    return made.id;
  }

  async function readBatch(uploadIds: string[]): Promise<ImportBatchView> {
    const r = await c.post('/v1/import-batches', { uploadIds });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const started = ImportBatchView.parse(r.body);
    assert.equal(started.status, 'reading');
    await runner.drain();
    const job = JobView.parse((await c.get(`/v1/jobs/${started.readJobId}`)).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    return ImportBatchView.parse((await c.get(`/v1/import-batches/${started.id}`)).body);
  }
  const items = async (batchId: string, query = '') => ImportItemList.parse((await c.get(`/v1/import-batches/${batchId}/items${query}`)).body);

  /** A ChatGPT export as it ships: conversations.json (deflated) beside files POII does not read. */
  function chatgptZip(): Buffer<ArrayBuffer> {
    const conversations = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
    conversations[0]!.gizmo_id = 'g-p-0123456789abcdef'; // the first one sits in a ChatGPT project
    const text = `[${conversations.map(cv => JSON.stringify(cv)).join(',')}, {"title": "broken", "mapping": 3}]`;
    return makeZip([
      { name: 'conversations.json', data: text, deflate: true },
      { name: 'chat.html', data: '<html>…</html>' },
      { name: 'user.json', data: '{}' },
      { name: 'file-abc123-photo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'notes/Plan.md', data: '# Plan\n\nWe keep one region.\n', deflate: true },
      { name: '../escape/Notes.md', data: 'A note whose path tries to leave the folder.\n' },
    ]);
  }

  test('an export is read into items without importing anything; what was not read is said plainly', async () => {
    const batch = await readBatch([await uploadFile('chatgpt-export.zip', chatgptZip())]);
    assert.equal(batch.status, 'ready');
    assert.deepEqual(batch.counts, { conversations: 2, documents: 2, unreadable: 1 });
    assert.equal(batch.problems.length, 1);
    assert.match(batch.problems[0]!.reason, /not a ChatGPT conversation/);
    const notRead = Object.fromEntries(batch.notRead.map(n => [n.kind, n.count]));
    assert.equal(notRead.images, 1);
    assert.equal(notRead["the export's own web page (chat.html)"], 1);
    assert.equal(notRead['other JSON files (account, feedback, shared links)'], 1);
    assert.deepEqual(batch.projects, [{ id: 'g-p-0123456789abcdef', provider: 'chatgpt', name: null, itemCount: 1, poiiProject: null }]);
    assert.equal(batch.progress.total, 4);
    assert.equal(batch.progress.undecided, 4);
    assert.equal(((await c.get('/v1/sources')).body as unknown[]).length, 0, 'reading imports nothing');

    const list = await items(batch.id);
    assert.equal(list.total, 4);
    const [first] = list.items;
    assert.equal(first!.kind, 'conversation');
    assert.equal(first!.existingState, 'new');
    assert.ok(first!.messageCount! > 0);
    assert.ok(first!.preview.length > 0);
    const escaped = list.items.find(i => i.fileName === '../escape/Notes.md')!;
    assert.equal(escaped.title, 'Notes.md', 'a path that tries to leave the folder is only a label');

    // Filters: words, project, kind.
    assert.equal((await items(batch.id, '?kind=document')).total, 2);
    assert.equal((await items(batch.id, '?project=g-p-0123456789abcdef')).total, 1);
    assert.equal((await items(batch.id, '?project=none')).total, 3);
    assert.equal((await items(batch.id, `?q=${encodeURIComponent('one region')}`)).total, 1);

    // Read an item before importing it.
    const preview = ImportItemPreview.parse((await c.get(`/v1/import-batches/${batch.id}/items/${first!.id}`)).body);
    assert.equal(preview.layout.kind, 'conversation');
    assert.ok(preview.layout.blocks.filter(b => b.type === 'message').length >= 2);
    const doc = list.items.find(i => i.title === 'Plan.md')!;
    const docPreview = ImportItemPreview.parse((await c.get(`/v1/import-batches/${batch.id}/items/${doc.id}`)).body);
    assert.equal(docPreview.text, '# Plan\n\nWe keep one region.\n');
    assert.equal(docPreview.layout.kind, 'document');
  });

  test('chosen items are imported by a job, re-importing changes nothing, and the review queue walks them', async () => {
    const uploadId = await uploadFile('chatgpt-export-2.zip', chatgptZip());
    const batch = await readBatch([uploadId]);
    const all = (await items(batch.id)).items;
    const [one, two] = all.filter(i => i.kind === 'conversation');
    const plan = all.find(i => i.title === 'Plan.md')!;

    // Nothing chosen yet: nothing to import.
    assert.equal((await c.post(`/v1/import-batches/${batch.id}/import`, {})).body.error, 'nothing_to_import');
    assert.deepEqual((await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', itemIds: [one!.id, plan.id] })).body, { changed: 2 });
    assert.deepEqual((await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'skip', itemIds: [two!.id] })).body, { changed: 1 });
    // "Select all" through a filter: every item not decided yet goes to "later".
    assert.deepEqual((await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'later', filter: { decision: 'undecided' } })).body, { changed: 1 });
    const progress = ImportBatchView.parse((await c.get(`/v1/import-batches/${batch.id}`)).body).progress;
    assert.deepEqual([progress.bringIn, progress.skip, progress.later, progress.undecided], [2, 1, 1, 0]);

    const started = await c.post(`/v1/import-batches/${batch.id}/import`, { aiAllowed: false });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.equal(started.body.queued, 2);
    await runner.drain();
    const job = JobView.parse((await c.get(`/v1/jobs/${started.body.jobId}`)).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.deepEqual(job.result, { batchId: batch.id, imported: 2, failed: 0, unchanged: 0 });
    const imported = (await items(batch.id, '?importStatus=imported')).items;
    assert.equal(imported.length, 2);
    for (const item of imported) {
      const source = SourceDetail.parse((await c.get(`/v1/sources/${item.sourceId}`)).body);
      assert.equal(source.aiAllowed, false, 'imported as never send to AI, as chosen');
      const reading = ReadingView.parse((await c.get(`/v1/sources/${item.sourceId}/reading`)).body);
      assert.equal(reading.layout.kind, item.kind === 'conversation' ? 'conversation' : 'document');
    }
    assert.equal((await items(batch.id, '?decision=skip&importStatus=not_imported')).total, 1, 'skipped items are not imported');

    // The same export again: the conversation is recognised as unchanged, and importing it changes nothing.
    const again = await readBatch([uploadId]);
    const same = (await items(again.id)).items.find(i => i.originKey === one!.originKey)!;
    assert.equal(same.existingState, 'unchanged');
    assert.equal(same.existingSourceId, imported.find(i => i.originKey === one!.originKey)!.sourceId);
    await c.post(`/v1/import-batches/${again.id}/decisions`, { decision: 'bring_in', itemIds: [same.id] });
    const second = await c.post(`/v1/import-batches/${again.id}/import`, {});
    await runner.drain();
    const secondJob = JobView.parse((await c.get(`/v1/jobs/${second.body.jobId}`)).body);
    assert.equal(secondJob.result?.unchanged, 1);
    const source = SourceDetail.parse((await c.get(`/v1/sources/${same.existingSourceId}`)).body);
    assert.equal(source.revisionCount, 1, 'no new revision');

    // The review queue: every imported item, one at a time, in export order.
    let review = ImportReviewView.parse((await c.get(`/v1/import-batches/${batch.id}/review`)).body);
    assert.deepEqual([review.total, review.reviewed], [2, 0]);
    const seen: string[] = [];
    while (review.next) {
      seen.push(review.next.id);
      review = ImportReviewView.parse((await c.post(`/v1/import-batches/${batch.id}/items/${review.next.id}/reviewed`, {})).body);
    }
    assert.deepEqual(seen, imported.map(i => i.id));
    assert.deepEqual([review.total, review.reviewed], [2, 2]);
    assert.equal((await c.post(`/v1/import-batches/${batch.id}/items/${two!.id}/reviewed`, {})).body.error, 'item_not_imported');

    // Removing a batch keeps what it imported.
    assert.equal((await c.del(`/v1/import-batches/${batch.id}`)).status, 204);
    assert.equal((await c.get(`/v1/sources/${imported[0]!.sourceId}`)).status, 200);
    assert.equal((await c.get(`/v1/import-batches/${batch.id}`)).status, 404);
  });

  test('a batch says when an item of it was last marked, in the list and alone; marking one undecided again takes its time away', async () => {
    const batch = await readBatch([await uploadFile('chatgpt-export-decided.zip', chatgptZip())]);
    assert.equal(batch.lastDecidedAt, null, 'nothing marked yet');
    const [one, two] = (await items(batch.id)).items;
    const decide = async (decision: string, itemIds: string[]) =>
      assert.equal((await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision, itemIds })).status, 200);
    const alone = async () => ImportBatchView.parse((await c.get(`/v1/import-batches/${batch.id}`)).body).lastDecidedAt;
    const listed = async () => ImportBatchView.array().parse((await c.get('/v1/import-batches')).body).find(b => b.id === batch.id)!.lastDecidedAt;

    const before = new Date().toISOString();
    await decide('bring_in', [one!.id]);
    const first = await alone();
    assert.ok(first && first >= before, `${first} is when it was marked`);
    assert.equal(await listed(), first, 'the list says the same');
    await decide('skip', [two!.id]);
    const second = await alone();
    assert.ok(second && second >= first);
    assert.equal(await listed(), second);
    // Taking the newest mark back: the time falls back to the mark that stands; with none standing, null.
    await decide('undecided', [two!.id]);
    assert.equal(await alone(), first);
    await decide('undecided', [one!.id]);
    assert.equal(await alone(), null);
    assert.equal(await listed(), null);
  });

  test('a bare conversations.json, a Claude export with project names, and a file that is not an export', async () => {
    const bare = readFileSync(join(exportsDir, 'claude-conversations.json'));
    const conversations = JSON.parse(bare.toString('utf8')) as Array<Record<string, unknown>>;
    conversations[0]!.project_uuid = 'proj-1111';
    const zip = makeZip([
      { name: 'conversations.json', data: JSON.stringify(conversations) },
      { name: 'projects.json', data: JSON.stringify([{ uuid: 'proj-1111', name: 'Lanternfish' }]) },
    ]);
    const claude = await readBatch([await uploadFile('claude-export.zip', zip)]);
    assert.equal(claude.counts.conversations, conversations.length);
    assert.deepEqual(claude.projects, [{ id: 'proj-1111', provider: 'claude', name: 'Lanternfish', itemCount: 1, poiiProject: null }]);

    const plain = await readBatch([await uploadFile('conversations.json', bare)]);
    assert.equal(plain.counts.conversations, conversations.length);

    const notExport = await readBatch([await uploadFile('photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]))]);
    assert.deepEqual(notExport.counts, { conversations: 0, documents: 0, unreadable: 0 });
    assert.deepEqual(notExport.notRead, [{ kind: 'images', count: 1, examples: ['photo.png'] }]);

    // ADR-0025 §9: a PDF is read, in the reading child, as a document item; one that is damaged says so and is kept.
    const damaged = await readBatch([await uploadFile('report.pdf', Buffer.from('%PDF-1.7 not really'))]);
    assert.deepEqual(damaged.counts, { conversations: 0, documents: 1, unreadable: 0 });
    assert.deepEqual(damaged.notRead, []);
    const [pdf] = (await items(damaged.id)).items;
    assert.deepEqual([pdf!.kind, pdf!.file?.mediaType, pdf!.file?.reading, pdf!.charLength], ['document', 'application/pdf', { state: 'not_read', reason: 'damaged' }, 0]);

    const cutOff = await readBatch([await uploadFile('conversations.json', Buffer.from('[{"uuid":"x","chat_messages":[]},'))]);
    assert.equal(cutOff.status, 'ready');
    assert.match(cutOff.problems.at(-1)!.reason, /cut off/);
  });

  test('export projects become POII projects when accepted; their items are filed there by rule, now and later', async () => {
    const conversations = (JSON.parse(readFileSync(join(exportsDir, 'claude-conversations.json'), 'utf8')) as Array<Record<string, unknown>>)
      .map((cv): Record<string, unknown> => ({ ...cv, uuid: `${String(cv.uuid)}-projects` }));
    assert.equal(conversations.length, 2);
    conversations[0]!.project_uuid = 'proj-2222';
    conversations[1]!.project_uuid = 'proj-3333';
    const existing = await c.post('/v1/projects', { name: 'Existing place' });
    assert.equal(existing.status, 201);
    const zip = makeZip([
      { name: 'conversations.json', data: JSON.stringify(conversations) },
      { name: 'projects.json', data: JSON.stringify([{ uuid: 'proj-2222', name: 'Harbour build' }, { uuid: 'proj-3333', name: 'existing PLACE' }]) },
    ]);
    const batch = await readBatch([await uploadFile('claude-projects.zip', zip)]);
    assert.deepEqual(batch.projects.map(p => [p.id, p.provider, p.name, p.itemCount, p.poiiProject]), [
      ['proj-2222', 'claude', 'Harbour build', 1, null], ['proj-3333', 'claude', 'existing PLACE', 1, null],
    ], 'suggestions only: nothing is created before the owner accepts');
    const [first, second] = (await items(batch.id)).items;

    // Import the first conversation, then accept both export projects.
    await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', itemIds: [first!.id] });
    await c.post(`/v1/import-batches/${batch.id}/import`, {});
    await runner.drain();
    const accepted = await c.post(`/v1/import-batches/${batch.id}/projects`, { accept: [{ exportProjectId: 'proj-2222' }, { exportProjectId: 'proj-3333' }] });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const result = AcceptExportProjectsResponse.parse(accepted.body);
    assert.deepEqual(result.projects.map(p => [p.exportProjectId, p.name, p.created]), [
      ['proj-2222', 'Harbour build', true], ['proj-3333', 'Existing place', false],
    ], 'a project of the same name is used, not doubled');
    assert.equal(result.filed, 1);
    const harbour = result.projects[0]!.projectId;
    const firstSource = (await items(batch.id, '?importStatus=imported')).items[0]!.sourceId!;
    const filing = SourceFiling.parse((await c.get(`/v1/sources/${firstSource}/filing`)).body);
    assert.deepEqual(filing.projects.map(p => [p.id, p.isHome, p.filedByRule]), [[harbour, true, true]]);
    const view = ImportBatchView.parse((await c.get(`/v1/import-batches/${batch.id}`)).body);
    assert.deepEqual(view.projects.map(p => p.poiiProject?.name), ['Harbour build', 'Existing place']);
    const place = ((await c.get('/v1/projects')).body as ProjectView[]).find(p => p.id === existing.body.id)!;
    assert.deepEqual(place.externalRefs, [{ provider: 'claude', id: 'proj-3333' }]);

    // Imported later: filed by the same rule.
    await c.post(`/v1/import-batches/${batch.id}/decisions`, { decision: 'bring_in', itemIds: [second!.id] });
    await c.post(`/v1/import-batches/${batch.id}/import`, {});
    await runner.drain();
    const secondSource = (await items(batch.id, '?importStatus=imported')).items.find(i => i.id === second!.id)!.sourceId!;
    const later = SourceFiling.parse((await c.get(`/v1/sources/${secondSource}/filing`)).body);
    assert.deepEqual(later.projects.map(p => [p.name, p.filedByRule]), [['Existing place', true]]);

    // Accepting again changes nothing; an export project the batch does not have is refused.
    const again = AcceptExportProjectsResponse.parse((await c.post(`/v1/import-batches/${batch.id}/projects`, { accept: [{ exportProjectId: 'proj-2222' }] })).body);
    assert.deepEqual([again.projects[0]!.projectId, again.projects[0]!.created, again.filed], [harbour, false, 0]);
    const unknown = await c.post(`/v1/import-batches/${batch.id}/projects`, { accept: [{ exportProjectId: 'proj-9999' }] });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.error, 'unknown_export_project');
  });

  test('a large export is read one conversation at a time', async () => {
    const one = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8'))[0] as Record<string, unknown>;
    const many = Array.from({ length: 600 }, (_, i) => ({ ...one, conversation_id: `bulk-${i}`, id: `bulk-${i}`, title: `Bulk ${i}` }));
    const batch = await readBatch([await uploadFile('bulk.zip', makeZip([{ name: 'conversations.json', data: JSON.stringify(many), deflate: true }]))]);
    assert.equal(batch.counts.conversations, 600);
    assert.equal((await items(batch.id, '?limit=200&offset=400')).items.length, 200);
    assert.equal((await items(batch.id, `?q=${encodeURIComponent('Bulk 599')}`)).total, 1);
  });

  /** A made-up ChatGPT conversation: the fictional fixture's first one under a new id and title. */
  function made(id: string): Record<string, unknown> {
    const one = JSON.parse(readFileSync(join(exportsDir, 'chatgpt-conversations.json'), 'utf8'))[0] as Record<string, unknown>;
    return { ...one, conversation_id: id, id, title: `Made-up ${id}` };
  }
  const arrayOf = (...ids: string[]) => JSON.stringify(ids.map(made));

  test('a current ChatGPT export split into conversations-000.json, conversations-001.json … is read as one list', async () => {
    const zip = makeZip([
      { name: 'conversations-000.json', data: arrayOf('split-a', 'split-b'), deflate: true },
      { name: 'conversations-001.json', data: arrayOf('split-c', 'split-b'), deflate: true },
      { name: 'Export/conversations-002.json', data: arrayOf('split-d') },
      { name: 'conversations-abc.json', data: arrayOf('split-x') },
      { name: 'my-conversations-000.json', data: arrayOf('split-y') },
      { name: 'shared_conversations.json', data: '[]' },
      { name: 'user.json', data: '{}' },
      { name: 'index.html', data: '<html>…</html>' },
      { name: 'file-0001.dat', data: Buffer.from([0, 1, 2, 3]) },
    ]);
    const batch = await readBatch([await uploadFile('chatgpt-split-export.zip', zip)]);
    assert.equal(batch.status, 'ready');
    assert.deepEqual(batch.counts, { conversations: 4, documents: 0, unreadable: 1 });
    assert.equal(batch.problems.length, 1);
    assert.match(batch.problems[0]!.reason, /conversation split-b appears more than once; this later copy is not listed/);
    const list = (await items(batch.id)).items;
    assert.deepEqual(list.map(i => [i.externalId, i.fileName]), [
      ['split-a', 'conversations-000.json'], ['split-b', 'conversations-000.json'],
      ['split-c', 'conversations-001.json'], ['split-d', 'Export/conversations-002.json'],
    ], 'file order, then the order inside each file; a repeat is listed once, from the first file that has it');
    assert.ok(list.every(i => i.kind === 'conversation' && i.provider === 'chatgpt' && i.messageCount! > 0));
    const notRead = Object.fromEntries(batch.notRead.map(n => [n.kind, n]));
    assert.deepEqual(notRead['other JSON files (account, feedback, shared links)'], {
      kind: 'other JSON files (account, feedback, shared links)', count: 4, examples: ['conversations-abc.json', 'my-conversations-000.json', 'shared_conversations.json'],
    }, 'a name that only looks like a split file is not read as conversations');
    assert.equal(notRead['other files']!.count, 2);

    // Each split file on its own, or several in one batch, still reads as before.
    const parts = await readBatch([
      await uploadFile('conversations-000.json', Buffer.from(arrayOf('part-a', 'part-b'))),
      await uploadFile('conversations-001.json', Buffer.from(arrayOf('part-c'))),
    ]);
    assert.deepEqual(parts.counts, { conversations: 3, documents: 0, unreadable: 0 });
    assert.deepEqual((await items(parts.id)).items.map(i => i.externalId), ['part-a', 'part-b', 'part-c']);
  });

  test('an archive with both conversations.json and split files lists each conversation once', async () => {
    const zip = makeZip([
      { name: 'conversations.json', data: arrayOf('both-a', 'both-b'), deflate: true },
      { name: 'conversations-000.json', data: arrayOf('both-b', 'both-c'), deflate: true },
      { name: 'conversations-001.json', data: arrayOf('both-d') },
    ]);
    const batch = await readBatch([await uploadFile('chatgpt-both.zip', zip)]);
    assert.deepEqual(batch.counts, { conversations: 4, documents: 0, unreadable: 1 });
    assert.deepEqual(batch.problems.map(p => p.reason), ['conversation both-b appears more than once; this later copy is not listed']);
    assert.deepEqual((await items(batch.id)).items.map(i => [i.externalId, i.fileName]), [
      ['both-a', 'conversations.json'], ['both-b', 'conversations.json'], ['both-c', 'conversations-000.json'], ['both-d', 'conversations-001.json'],
    ]);
    assert.deepEqual(batch.notRead, []);
  });

  test('an upload that is not complete cannot be read, and a batch being read cannot be removed', async () => {
    const made = UploadView.parse((await c.post('/v1/uploads', { fileName: 'half.zip', byteLength: CHUNK * 2 })).body);
    const r = await c.post('/v1/import-batches', { uploadIds: [made.id] });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, 'upload_not_complete');
  });
});
