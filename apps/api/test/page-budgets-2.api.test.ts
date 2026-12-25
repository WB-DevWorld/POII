// The owner's page budget, second batch (21 Dec 2026): a label's, a project's and a record's page and the current
// picture in one call each, and the small additions that let other pages drop a call (a chat names the source it is
// about, `GET /v1/folders?include=projects`, `GET /v1/suggestions?include=actors`, `GET /v1/sources?title=`, the
// Reader's "Link to another source"). Through the real HTTP API with sign-in on a fresh, migrated database; each part is
// what the separate reads answer.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, ChatCreatedResponse, ChatDetail, CreatedTokenResponse, CurrentDecision, FolderListResponse, FolderView, LabelPageResponse, LabelView,
  PicturePageResponse, PROJECT_ACTIVITY_DAYS, ProjectPageResponse, ProjectView, ReaderContextResponse, RecordDetail, RecordPageResponse, RecordSummary, SourceView, SuggestionsResponse,
} from '@poii/contracts';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

describe('page budgets, second batch (integration, fresh database)', { skip: skipIntegration }, () => {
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

  /** A project with a folder, two sources filed in it, a confirmed decision, an open question and a label suggestion. */
  async function workspace() {
    const t = nonce().slice(0, 6);
    const content = `Depot ${t}\nWe decided to move the depot to the harbour.\nWho pays for the crane?\n`;
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Depot plans ${t}`, content }), 201));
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
    const label = LabelView.parse(await ok(c.post('/v1/labels', { kind: 'topic', name: `crane ${t}` }), 201));
    await ok(c.post('/v1/assignments', { labelId: label.id, target: { sourceId: s.id } }), 201);
    await ok(agent.post('/v1/assignments', { labelId: label.id, target: { sourceId: other.id } }), 201);
    return { t, content, s, other, p, f, decision, label };
  }

  test('a label\'s page: each part as its own read', async () => {
    const { label } = await workspace();
    const got = LabelPageResponse.parse(await ok(c.get(`/v1/labels/${label.id}/page?sourcesLimit=50`)));
    assert.deepEqual(got.label, await ok(c.get(`/v1/labels/${label.id}`)));
    assert.deepEqual(got.topics, await ok(c.get('/v1/labels?kind=topic&limit=500&archived=true')));
    assert.deepEqual(got.assignments, await ok(c.get(`/v1/assignments?labelId=${label.id}&limit=500&include=targets`)));
    assert.deepEqual(got.browse, await ok(c.get(`/v1/browse?labelId=${label.id}&limit=50`)));
    const suggestions = SuggestionsResponse.parse(await ok(c.get(`/v1/suggestions?labelId=${label.id}&kind=label&limit=100`)));
    assert.deepEqual(got.suggestions, suggestions);
    assert.equal(suggestions.total, 1);
    assert.deepEqual(got.actors.map(a => a.id), [suggestions.items[0]!.madeByActorId], 'only who made the suggestion is named');
    assert.equal((await c.get(`/v1/labels/${crypto.randomUUID()}/page`)).status, 404);
    assert.equal((await c.get(`/v1/labels/${label.id}/page`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
    assert.equal((await c.get(`/v1/labels/${label.id}/page?other=1`)).status, 400);
  });

  test('a project\'s page: each section as its own reads', async () => {
    const { p, s, other, decision, t, content } = await workspace();
    await ok(c.post('/v1/links', { fromSourceId: s.id, toSourceId: other.id, kind: 'mentions' }), 201);
    const page = async (q: string) => ProjectPageResponse.parse(await ok(c.get(`/v1/projects/${p.id}/page?${q}`)));
    const projects = ProjectView.array().parse(await ok(c.get('/v1/projects?archived=true')));

    const overview = await page('section=overview');
    assert.deepEqual(overview.project, projects.find(x => x.id === p.id));
    const decisions = CurrentDecision.array().parse(await ok(c.get(`/v1/decisions/current?projectId=${p.id}`)));
    assert.deepEqual(overview.decisions, decisions.slice(0, 3));
    assert.deepEqual(overview.questions, (await ok<unknown[]>(c.get(`/v1/questions/open?projectId=${p.id}`))).slice(0, 3));
    assert.deepEqual(overview.browse, await ok(c.get(`/v1/browse?projectId=${p.id}&scope=all&limit=50`)));
    assert.equal(overview.waiting, SuggestionsResponse.parse(await ok(c.get(`/v1/suggestions?projectId=${p.id}&limit=1`))).total);
    assert.equal(overview.folders, null);
    assert.equal(overview.connections, null);
    const questions = await ok<unknown[]>(c.get(`/v1/questions/open?projectId=${p.id}`));
    assert.deepEqual(overview.counts, { chats: overview.browse.items.filter(i => ['import', 'chat'].includes(i.source.kind)).length, records: decisions.length + questions.length });
    // The days of the chart: all of them, oldest first, today last, holding what was filed and confirmed today.
    assert.ok(overview.activity);
    assert.equal(overview.activity.length, PROJECT_ACTIVITY_DAYS);
    assert.deepEqual(overview.activity.map(d => d.day), [...overview.activity.map(d => d.day)].sort());
    const sum = (key: 'chats' | 'files' | 'decisions') => overview.activity!.reduce((n, d) => n + d[key], 0);
    assert.deepEqual([sum('chats') + sum('files'), sum('decisions')], [overview.browse.total, decisions.length]);
    const lastDay = overview.activity.at(-1)!;
    const created = overview.browse.items.map(i => i.source.createdAt.slice(0, 10));
    assert.equal(lastDay.chats + lastDay.files, created.filter(d => d === lastDay.day).length);

    const files = await page('section=files');
    assert.deepEqual(files.folders, await ok(c.get(`/v1/projects/${p.id}/folders`)));
    const records = await page('section=records');
    assert.deepEqual(records.decisions, decisions);
    assert.deepEqual(records.counts, overview.counts);
    assert.equal(records.activity, null);
    assert.equal(records.browse.items.length, 1, 'Records reads only the count of the sources');

    const connections = await page('section=connections&sourcesLimit=200&linksRead=50');
    assert.ok(connections.connections);
    assert.deepEqual(connections.connections.batches, await ok(c.get('/v1/import-batches')));
    const ids = connections.browse.items.map(i => i.source.id).join(',');
    assert.deepEqual(connections.connections.links, await ok(c.get(`/v1/links?sourceIds=${ids}`)));
    assert.equal(connections.connections.links.length, 1);

    // Timeline: the chats, files and confirmed decisions by date, newest first; what waits for review is not in it.
    const timeline = (await page('section=timeline')).timeline!;
    const key = (i: (typeof timeline.items)[number]) => (i.kind === 'source' ? i.source.id : i.decision.id);
    assert.equal(timeline.total, 3);
    assert.deepEqual(timeline.items.map(key), [decision.id, other.id, s.id]);
    assert.deepEqual(timeline.items[0], { kind: 'decision', at: decisions[0]!.approval.approvedAt, decision: { id: decision.id, title: decision.title, current: true } });
    const listed = files.browse.items.map(i => i.source);
    for (const item of timeline.items) if (item.kind === 'source') assert.deepEqual(item, { kind: 'source', at: item.source.createdAt, source: listed.find(x => x.id === item.source.id) });
    // A page at a time, without a repeat or a gap; past the end there is nothing, and the total still says how many.
    const pages = await Promise.all([0, 1, 2, 3].map(offset => page(`section=timeline&sourcesLimit=1&offset=${offset}`)));
    assert.deepEqual(pages.flatMap(x => x.timeline!.items.map(key)), timeline.items.map(key));
    assert.equal(pages[3]!.timeline!.total, 3);
    // A decision replaced since stays, and says it no longer counts.
    const next = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title: `Keep the depot ${t}`, statementMode: 'quoted', statedRole: 'owner', supersedesRecordId: decision.id,
      evidence: [{ sourceId: s.id, ...span(content, 'We decided to move the depot to the harbour.'), role: 'primary' }],
    }), 201));
    assert.equal((await page('section=timeline')).timeline!.total, 3, 'not confirmed yet');
    await ok(c.post(`/v1/records/${next.id}/confirm`, {}));
    const after = (await page('section=timeline')).timeline!;
    assert.deepEqual(after.items.flatMap(i => (i.kind === 'decision' ? [[i.decision.id, i.decision.current]] : [])), [[next.id, true], [decision.id, false]]);
    assert.equal((await page('section=overview')).timeline, null);

    assert.equal((await c.get(`/v1/projects/${crypto.randomUUID()}/page`)).status, 404);
    assert.equal((await c.get(`/v1/projects/${p.id}/page`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
  });

  test('a record\'s page: the record, its story and only three things of the decisions in force', async () => {
    const { decision, s, content, t } = await workspace();
    const got = RecordPageResponse.parse(await ok(c.get(`/v1/records/${decision.id}/page`)));
    assert.deepEqual(got.record, await ok(c.get(`/v1/records/${decision.id}`)));
    assert.deepEqual(got.actors, await ok(c.get('/v1/actors')));
    assert.deepEqual(got.around, await ok(c.get(`/v1/sources/${s.id}/records`)));
    assert.deepEqual(got.knownBy, await ok(c.get(`/v1/records/${decision.id}/known-by`)));
    const current = CurrentDecision.array().parse(await ok(c.get('/v1/decisions/current')));
    assert.deepEqual(got.decisions?.selected, current.find(d => d.record.id === decision.id));
    assert.equal(got.decisions?.replacedBy, null);
    assert.deepEqual(got.decisions?.replaceChoices, { total: current.length - 1, shown: current.filter(d => d.record.id !== decision.id).slice(0, 5) });

    // A later decision that replaces it: the earlier one reads as replaced, and the later one names none to choose.
    const later = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title: `Keep the depot ${t}`, statementMode: 'quoted', statedRole: 'owner', supersedesRecordId: decision.id,
      evidence: [{ sourceId: s.id, ...span(content, 'We decided to move the depot to the harbour.'), role: 'primary' }],
    }), 201));
    await ok(c.post(`/v1/records/${later.id}/confirm`, {}));
    const earlier = RecordPageResponse.parse(await ok(c.get(`/v1/records/${decision.id}/page`)));
    assert.equal(earlier.decisions?.selected, null);
    const laterPage = RecordPageResponse.parse(await ok(c.get(`/v1/records/${later.id}/page?replace=depot`)));
    assert.equal(laterPage.decisions?.replaceChoices, null, 'it names the decision it replaces');

    // A question: no decisions part; a candidate: no "known by".
    const question = (await ok<RecordDetail[]>(c.get('/v1/records?kind=question&limit=50'))).find(r => r.title === `Who pays ${t}`)!;
    const q = RecordPageResponse.parse(await ok(c.get(`/v1/records/${question.id}/page`)));
    assert.deepEqual([q.decisions, q.knownBy], [null, null]);
    assert.equal((await c.get(`/v1/records/${crypto.randomUUID()}/page`)).status, 404);
    assert.equal((await c.get(`/v1/records/${decision.id}/page`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
  });

  test('the current picture: the first of each list with how many there are', async () => {
    const { p } = await workspace();
    const since = new Date(Date.now() - 7 * DAY).toISOString();
    const got = PicturePageResponse.parse(await ok(c.get(`/v1/picture/page?since=${since}&decisionsLimit=1&questionsLimit=1&waitingShown=2&changesLimit=3`)));
    const current = CurrentDecision.array().parse(await ok(c.get('/v1/decisions/current')));
    // The page sends each as its summary (RecordSummary), without the passage and places the lists carry.
    const open = RecordSummary.array().parse(await ok(c.get('/v1/questions/open')));
    assert.deepEqual(got.decisions, { total: current.length, items: current.slice(0, 1) });
    assert.deepEqual(got.questions, { total: open.length, items: open.slice(0, 1) });
    assert.deepEqual(got.waiting.items, RecordSummary.array().parse(await ok(c.get('/v1/records?reviewState=candidate&limit=2'))));
    assert.equal(got.waiting.total, (await ok<{ total: number }>(c.get('/v1/records/count?reviewState=candidate'))).total);
    assert.deepEqual(got.changes, await ok(c.get(`/v1/changes?since=${encodeURIComponent(since)}&limit=3`)));
    assert.deepEqual(got.projects, ProjectView.array().parse(await ok(c.get('/v1/projects'))).map(x => ({ id: x.id, name: x.name })));
    assert.equal(got.areaId, null);
    assert.ok(got.involved.every(d => !got.decisions.items.some(x => x.record.id === d.record.id)), 'today: not repeated');

    const area = PicturePageResponse.parse(await ok(c.get(`/v1/picture/page?since=${since}&projectId=${p.id}`)));
    assert.equal(area.areaId, p.id);
    assert.deepEqual(area.decisions.items, await ok(c.get(`/v1/decisions/current?projectId=${p.id}`)));
    const unknown = PicturePageResponse.parse(await ok(c.get(`/v1/picture/page?since=${since}&projectId=${crypto.randomUUID()}`)));
    assert.equal(unknown.areaId, null, 'an area not in use counts as none');
    const visit = PicturePageResponse.parse(await ok(c.get('/v1/picture/page?since=visit')));
    assert.ok(Date.parse(visit.sinceAt) <= Date.now());
    assert.equal((await c.get(`/v1/picture/page?since=${since}&decisionsLimit=101`)).status, 400, 'lists of at most 100');
    assert.equal((await c.get(`/v1/picture/page?since=${since}`, { [AI_CONTEXT_HEADER]: '1' })).status, 409);
  });

  test('the small additions: a chat names its source, folders with projects, suggestions with names, sources by title, linking', async () => {
    const { s, other, t } = await workspace();
    const created = ChatCreatedResponse.parse(await ok(c.post('/v1/chats', { message: 'Where is the depot?', scope: { kind: 'source', sourceId: s.id } }), 201));
    const chat = ChatDetail.parse(await ok(c.get(`/v1/chats/${created.chatId}`)));
    assert.deepEqual(chat.scopeSource, { id: s.id, title: s.title, aiAllowed: true });
    const whole = ChatCreatedResponse.parse(await ok(c.post('/v1/chats', { message: 'Anything new?', scope: { kind: 'workspace' } }), 201));
    assert.equal(ChatDetail.parse(await ok(c.get(`/v1/chats/${whole.chatId}`))).scopeSource, null);

    const folders = FolderListResponse.parse(await ok(c.get('/v1/folders?include=projects')));
    assert.deepEqual(folders.projects, await ok(c.get('/v1/projects')));
    const { projects: _p, ...plain } = folders;
    assert.deepEqual(plain, await ok(c.get('/v1/folders')));
    assert.equal(FolderListResponse.parse(await ok(c.get('/v1/folders'))).projects, undefined);

    const named = SuggestionsResponse.parse(await ok(c.get(`/v1/suggestions?sourceId=${other.id}&include=actors`)));
    assert.equal(named.items.length, 1);
    assert.deepEqual(named.actors?.map(a => a.id), [named.items[0]!.madeByActorId]);
    assert.equal(SuggestionsResponse.parse(await ok(c.get(`/v1/suggestions?sourceId=${other.id}`))).actors, undefined);

    const byTitle = SourceView.array().parse(await ok(c.get(`/v1/sources?archived=all&title=${encodeURIComponent(`PLANS ${t}`)}`)));
    assert.deepEqual(byTitle.map(x => x.id), [s.id], 'every word, case ignored');
    assert.deepEqual(await ok(c.get('/v1/sources?archived=all&title=%25')), [], 'LIKE\'s own characters are taken literally');

    const linking = ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${other.id}/reader?linkq=${encodeURIComponent(`depot ${t}`)}`)));
    assert.deepEqual(linking.linkFind?.byTitle.map(x => x.id), [s.id]);
    assert.deepEqual(linking.linkFind?.byText, await ok(c.get(`/v1/search?q=${encodeURIComponent(`depot ${t}`)}&limit=20`)));
    const chosen = ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${other.id}/reader?linkTo=${s.id}`)));
    assert.equal(chosen.linkFind, null);
    assert.deepEqual(chosen.linkTo, (await ok<SourceView[]>(c.get(`/v1/sources?ids=${s.id}&archived=all`)))[0]);
    const nobody = ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${other.id}/reader?linkTo=${crypto.randomUUID()}`)));
    assert.equal(nobody.linkTo, null);
  });
});
