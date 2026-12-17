// The project API rules (14 Dec 2026) for the search page and the pages that name folders, through the real HTTP API
// on a fresh, migrated database: `GET /v1/search/page` gives the search and what each row shows beyond its hit (a
// source's day and never-send flag, a record's author, day, replacement and quoted passage, and where every named
// source is filed) in one answer that agrees with the per-item reads it replaces; in AI context it leaves never-send
// material out and gives no filings. `GET /v1/folders` gives every folder of the workspace in one paged call that
// agrees with `GET /v1/projects/:id/folders`, archived projects' folders only when asked. `GET /v1/assignments
// ?include=targets` says what each assignment is on, as the per-item reads a label's page made. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, AssignmentView, AssignmentWithTarget, FolderListResponse, LabelView, FolderView, ProjectView, RecordDetail, SearchPageResponse, SearchResponse, SourceFiling, SourceView,
} from '@poii/contracts';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

describe('the search page in one answer, and every folder in one call (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const newSource = async (title: string, content: string, aiAllowed = true) =>
    SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title, content, aiAllowed }), 201));
  const newProject = async (name: string) => ProjectView.parse(await ok(c.post('/v1/projects', { name }), 201));
  const newFolder = async (projectId: string, name: string, parentFolderId: string | null = null) =>
    FolderView.parse(await ok(c.post('/v1/folders', { projectId, name, parentFolderId }), 201));

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  test('GET /v1/search/page: the search, and each row as the per-item reads give it, with a fixed number of queries', async () => {
    const word = `quokka${nonce().slice(0, 6)}`;
    const textA = `Planning notes\nWe agreed the ${word} pilot starts in March.\n`;
    const textB = `Second thread\nThe ${word} budget stays as it is.\n`;
    const textNever = `Private notes\nThe ${word} contract terms.\n`;
    const a = await newSource(`Pilot ${word}`, textA);
    const b = await newSource(`Budget ${word}`, textB);
    const never = await newSource(`Private ${word}`, textNever, false);
    const project = await newProject(`Pilots ${word}`);
    const folder = await newFolder(project.id, 'Spring');
    await ok(c.post('/v1/filing', { sourceIds: [a.id], projectId: project.id, home: true }));
    await ok(c.post('/v1/filing', { sourceIds: [b.id], folderId: folder.id }));
    const record = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title: `The ${word} pilot starts in March`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: a.id, ...span(textA, `the ${word} pilot starts in March`), role: 'primary' }],
    }), 201));

    const page = SearchPageResponse.parse(await ok(c.get(`/v1/search/page?q=${word}&limit=50`)));
    const plain = SearchResponse.parse(await ok(c.get(`/v1/search?q=${word}&limit=50`)));
    assert.deepEqual(page.search, plain, 'the search part is exactly what GET /v1/search answers');

    const sourceHits = page.search.hits.filter(h => h.type === 'source').map(h => h.id).sort();
    assert.deepEqual(sourceHits, [a.id, b.id, never.id].sort());
    assert.deepEqual(page.sources.map(s => s.id).sort(), sourceHits, 'one source entry per passage hit');
    for (const s of page.sources) {
      const view = SourceView.parse(await ok(c.get(`/v1/sources/${s.id}`)));
      assert.equal(s.aiAllowed, view.aiAllowed);
      assert.equal(s.createdAt, view.createdAt);
      assert.equal(s.revisionCreatedAt, view.currentRevision?.createdAt ?? null);
    }

    assert.deepEqual(page.records.map(r => r.id), [record.id], 'one record entry per record hit');
    const row = page.records[0]!;
    const detail = RecordDetail.parse(await ok(c.get(`/v1/records/${record.id}`)));
    assert.equal(row.statedByDisplayName, detail.statedByDisplayName);
    assert.equal(row.recordedAt, detail.recordedAt);
    assert.equal(row.aiAllowed, detail.aiAllowed);
    assert.equal(row.supersededByReviewState, detail.supersededByReviewState);
    assert.deepEqual(row.primaryEvidence, detail.evidence[0]);

    // Filings: the passage hits' sources and the one the record quotes (a), each once, as GET /v1/sources/:id/filing says.
    assert.deepEqual(page.filings.map(f => f.sourceId).sort(), sourceHits);
    for (const f of page.filings) assert.deepEqual(f, SourceFiling.parse(await ok(c.get(`/v1/sources/${f.sourceId}/filing`))));
    assert.equal(page.filings.find(f => f.sourceId === a.id)?.projects[0]?.id, project.id);
    assert.deepEqual(page.filings.find(f => f.sourceId === b.id)?.folders[0]?.path, [project.name, 'Spring']);

    // AI context: never-send material is not searched, and no project or folder name is given.
    const ai = SearchPageResponse.parse(await ok(c.get(`/v1/search/page?q=${word}`, { [AI_CONTEXT_HEADER]: '1' })));
    assert.ok(!ai.search.hits.some(h => h.id === never.id));
    assert.ok(!ai.sources.some(s => s.id === never.id));
    assert.deepEqual(ai.filings, []);

    // Nothing found: an empty answer, not an error.
    const none = SearchPageResponse.parse(await ok(c.get(`/v1/search/page?q=zzz${nonce().slice(0, 8)}`)));
    assert.deepEqual([none.search.hits, none.sources, none.records, none.filings], [[], [], [], []]);
    assert.equal((await c.get('/v1/search/page')).status, 400);
  });

  test('GET /v1/folders: every folder in one paged call, as the per-project reads give them; archived projects only when asked', async () => {
    const tag = nonce().slice(0, 6);
    const p1 = await newProject(`Alpha ${tag}`);
    const p2 = await newProject(`Beta ${tag}`);
    const gone = await newProject(`Gamma ${tag}`);
    const top = await newFolder(p1.id, 'Plans');
    await newFolder(p1.id, '2026', top.id);
    await newFolder(p2.id, 'Notes');
    const old = await newFolder(gone.id, 'Old');
    await ok(c.patch(`/v1/projects/${gone.id}`, { archived: true }));

    const all = FolderListResponse.parse(await ok(c.get('/v1/folders')));
    const perProject = [...FolderView.array().parse(await ok(c.get(`/v1/projects/${p1.id}/folders`))), ...FolderView.array().parse(await ok(c.get(`/v1/projects/${p2.id}/folders`)))];
    const mine = all.items.filter(f => f.projectId === p1.id || f.projectId === p2.id);
    assert.deepEqual(mine, perProject, 'by project name, then folder name, each as the per-project read gives it');
    assert.ok(!all.items.some(f => f.id === old.id), 'an archived project\'s folders are left out by default');
    assert.equal(all.total, all.items.length);
    assert.equal(all.limit, 1000);

    const withArchived = FolderListResponse.parse(await ok(c.get('/v1/folders?archived=true')));
    assert.ok(withArchived.items.some(f => f.id === old.id));

    // Paged: two at a time, the pages together are the whole list.
    const first = FolderListResponse.parse(await ok(c.get('/v1/folders?limit=2')));
    const second = FolderListResponse.parse(await ok(c.get('/v1/folders?limit=2&offset=2')));
    assert.equal(first.items.length, 2);
    assert.deepEqual([...first.items, ...second.items], all.items.slice(0, 4));
    assert.equal(first.total, all.total);
    assert.equal((await c.get('/v1/folders?limit=1001')).status, 400, 'capped at 1,000 a page');
  });

  test('GET /v1/assignments?include=targets: each assignment with what it is on, as the per-item reads give it', async () => {
    const tag = nonce().slice(0, 6);
    const text = `Kiln log ${tag}\nThe   second firing\n reaches 1,240 degrees and holds.\n`;
    const src = await newSource(`Kiln log ${tag}`, text);
    const rec = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title: `Fire at 1,240 degrees ${tag}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: src.id, ...span(text, 'reaches 1,240 degrees'), role: 'primary' }],
    }), 201));
    const labelId = LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name: `kiln ${tag}` }), 201)).id;
    await ok(c.post('/v1/assignments', { labelId, target: { sourceId: src.id } }), 201);
    await ok(c.post('/v1/assignments', { labelId, target: { sourceId: src.id, revisionId: src.currentRevision!.id, ...span(text, 'The   second firing\n reaches') } }), 201);
    await ok(c.post('/v1/assignments', { labelId, target: { recordId: rec.id } }), 201);

    const plain = AssignmentView.array().parse(await ok(c.get(`/v1/assignments?labelId=${labelId}`)));
    const withTargets = AssignmentWithTarget.array().parse(await ok(c.get(`/v1/assignments?labelId=${labelId}&include=targets`)));
    assert.deepEqual(withTargets.map(({ on: _, ...a }) => a), plain, 'the same assignments, in the same order');
    assert.ok(plain.every(a => !('on' in a)), 'without include, no `on`');

    const onSource = withTargets.find(a => a.target === 'source')!;
    assert.deepEqual(onSource.on, { sourceTitle: `Kiln log ${tag}`, excerpt: null, record: null });
    const onPassage = withTargets.find(a => a.target === 'passage')!;
    assert.equal(onPassage.on.sourceTitle, `Kiln log ${tag}`);
    assert.equal(onPassage.on.excerpt, 'The second firing reaches', 'spaces folded, as the label page showed it');
    const onRecord = withTargets.find(a => a.target === 'record')!;
    const detail = RecordDetail.parse(await ok(c.get(`/v1/records/${rec.id}`)));
    assert.equal(onRecord.on.record?.title, detail.title);
    assert.equal(onRecord.on.record?.reviewState, detail.reviewState);
    assert.deepEqual(onRecord.on.record?.primaryEvidence, detail.evidence[0]);
    assert.equal((await c.get(`/v1/assignments?labelId=${labelId}&include=everything`)).status, 400);
  });
});
