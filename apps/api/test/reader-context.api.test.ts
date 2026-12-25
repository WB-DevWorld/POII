// `GET /v1/sources/:id/reader` (owner's page budget, 21 Dec 2026): the Reader's context in one call, through the real
// HTTP API with sign-in on a fresh, migrated database. Each part is what the Reader's own reads answered; of the current
// decisions, the open questions and the week's changes only what the Reader shows.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, CreatedTokenResponse, CurrentDecision, FolderView, LabelView, ProjectView, ReaderContextResponse, ReadingView, RecordDetail, SourceDetail, SourceView,
} from '@poii/contracts';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

describe('the Reader\'s context in one call (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Browserish;
  let agent: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    c = session(api.base);
    assert.equal((await c.signIn()).status, 200);
    const minted = await c.post('/v1/tokens', { name: 'labeller', scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    agent = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret, csrf: false, origin: null });
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const reader = async (id: string, query = '') => ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${id}/reader${query}`)));

  test('each part as the Reader\'s own reads answer it', async () => {
    const t = nonce().slice(0, 6);
    const content = `Depot ${t}\nWe decided to move the depot to the harbour.\nWho pays for the crane?\n`;
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Depot ${t}`, content }), 201));
    const other = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Other ${t}`, content: `Other ${t}\nWords.\n` }), 201));
    const p = ProjectView.parse(await ok(c.post('/v1/projects', { name: `Harbour ${t}` }), 201));
    const f = FolderView.parse(await ok(c.post('/v1/folders', { projectId: p.id, name: `Plans ${t}` }), 201));
    await ok(c.post('/v1/filing', { sourceIds: [s.id, other.id], folderId: f.id }));
    const decision = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title: `Move the depot ${t}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: s.id, ...span(content, 'We decided to move the depot to the harbour.'), role: 'primary' }],
    }), 201));
    await ok(c.post(`/v1/records/${decision.id}/confirm`, {}));
    await ok(c.post('/v1/records', {
      kind: 'question', title: `Who pays ${t}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: s.id, ...span(content, 'Who pays for the crane?'), role: 'primary' }],
    }), 201);
    const label = LabelView.parse(await ok(c.post('/v1/labels', { kind: 'tag', name: `crane ${t}` }), 201));
    await ok(agent.post('/v1/assignments', { labelId: label.id, target: { sourceId: s.id } }), 201);

    const reading = ReadingView.parse(await ok(c.get(`/v1/sources/${s.id}/reading`)));
    const mark = reading.marks.find(m => m.recordId === decision.id)!;
    const got = await reader(s.id, `?mark=${mark.evidenceId}&labels=1&find=depot&addTo=${decision.id}&details=1&pictureShown=1&nearby=5`);

    assert.deepEqual(got.filing, await ok(c.get(`/v1/sources/${s.id}/filing`)));
    await ok(c.post('/v1/links', { fromSourceId: s.id, toSourceId: other.id, kind: 'mentions' }), 201);
    const linked = await reader(s.id);
    assert.deepEqual(linked.links, await ok(c.get(`/v1/sources/${s.id}/links`)));
    assert.equal(linked.links.length, 1);
    assert.deepEqual(linked.recognition, await ok(c.get(`/v1/sources/${s.id}/recognition`)));
    const atVersion = await reader(s.id, `?revisionId=${reading.revision.id}`);
    assert.deepEqual(atVersion.recognition, await ok(c.get(`/v1/sources/${s.id}/recognition?revisionId=${reading.revision.id}`)));
    assert.deepEqual(got.nearby, await ok(c.get(`/v1/browse?folderId=${f.id}&limit=5`)));
    assert.deepEqual(got.assignments, await ok(c.get(`/v1/assignments?sourceId=${s.id}&limit=500`)));
    assert.deepEqual(got.suggestions, await ok(c.get(`/v1/suggestions?sourceId=${s.id}&limit=100`)));
    assert.equal(got.suggestions.total, 1);
    assert.ok(got.actors.some(a => a.id === got.suggestions.items[0]!.madeByActorId), 'the suggestion\'s maker is named');
    const current = CurrentDecision.array().parse(await ok(c.get('/v1/decisions/current')));
    assert.equal(got.decisions.total, current.length);
    assert.deepEqual(got.decisions.shown, current.slice(0, 1));
    assert.deepEqual(got.decisions.selected, current.find(d => d.record.id === decision.id));
    assert.deepEqual(got.decisions.replaceChoices, { total: current.length - 1, shown: current.filter(d => d.record.id !== decision.id).slice(0, 5) });
    assert.equal(got.openQuestions.total, 1);
    assert.equal(got.openQuestions.shown[0]?.title, `Who pays ${t}`);
    assert.ok(got.changed.records >= 2 && got.changed.latest.length === 1);
    assert.deepEqual(got.record, await ok(c.get(`/v1/records/${decision.id}`)), 'the open mark\'s record');
    assert.deepEqual(got.addTo, await ok(c.get(`/v1/records/${decision.id}`)));
    assert.deepEqual(got.labels, await ok(c.get('/v1/labels?limit=500')));
    assert.deepEqual(got.found, await ok(c.get('/v1/search?q=depot&limit=30')));
    assert.deepEqual(got.details?.source, await ok(c.get(`/v1/sources/${s.id}`)));
    assert.deepEqual(got.details?.quoting, await ok(c.get(`/v1/sources/${s.id}/records`)));
    assert.ok(got.details?.replaceable.some(r => r.id === decision.id));
    assert.deepEqual(got.details?.actors, await ok(c.get('/v1/actors')));
    assert.equal(got.details?.textLeftOut, false);

    // The suggested or labelled passages' words, each once, as they stand in the text.
    const passages = [...got.assignments.filter(a => a.state === 'confirmed'), ...got.suggestions.items].filter(p => p.target === 'passage');
    assert.equal(got.passageWords.length, new Set(passages.map(p => `${p.startChar}-${p.endChar}`)).size);
    for (const w of got.passageWords) assert.equal(w.text, reading.revision.contentText.slice(w.startChar, w.endChar).replace(/\s+/g, ' ').trim());

    // Without the optional parts: none of them.
    const plain = await reader(s.id);
    assert.deepEqual([plain.record, plain.labels, plain.found, plain.addTo, plain.details, plain.decisions.selected, plain.decisions.replaceChoices],
      [null, null, null, null, null, null, null]);
    // A record that cannot be read: its problem, and the rest of the page.
    const missing = await reader(s.id, `?addTo=${crypto.randomUUID()}`);
    assert.ok(missing.addTo && 'problem' in missing.addTo && missing.addTo.problem.status === 404);
  });

  test('text=0: Details\' source leaves out the newest text, whichever version is read', async () => {
    const t = nonce().slice(0, 6);
    const content = `Long ${t}\n${'A line of the first version. '.repeat(40)}\n`;
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Long ${t}`, content }), 201));
    const full = SourceDetail.parse(await ok(c.get(`/v1/sources/${s.id}`)));
    const lean = await reader(s.id, '?details=1&text=0');
    assert.equal(lean.details?.textLeftOut, true);
    assert.equal(lean.details?.source.currentRevision.contentText, '');
    assert.deepEqual({ ...lean.details!.source, currentRevision: { ...lean.details!.source.currentRevision, contentText: full.currentRevision.contentText } }, full,
      'all else as GET /v1/sources/:id answers it');
    assert.ok(JSON.stringify(lean).length < JSON.stringify(await reader(s.id, '?details=1')).length - content.length + 100, 'the text is not sent');
    // Naming the newest version is the same, and so is reading an older one.
    assert.equal((await reader(s.id, `?details=1&text=0&revisionId=${full.currentRevision.id}`)).details?.textLeftOut, true);
    const first = full.currentRevision.id;
    await ok(c.post(`/v1/sources/${s.id}/revisions`, { content: `${content}One more line.\n` }), 201);
    const old = await reader(s.id, `?details=1&text=0&revisionId=${first}`);
    assert.equal(old.details?.textLeftOut, true);
    assert.equal(old.details?.source.currentRevision.contentText, '');
    assert.equal((await reader(s.id, '?details=1')).details?.textLeftOut, false, 'the text by default');
  });

  test('a source that does not exist: 404; a strict query; no AI context', async () => {
    assert.equal((await c.get(`/v1/sources/${crypto.randomUUID()}/reader`)).status, 404);
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Q ${nonce()}`, content: 'Q\nWords.\n' }), 201));
    assert.equal((await c.get(`/v1/sources/${s.id}/reader?other=1`)).status, 400);
    assert.equal((await c.get(`/v1/sources/${s.id}/reader`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
    assert.equal((await reader(s.id)).nearby, null, 'filed nowhere');
  });
});
