// Files and folders (ADR-0015 §5) through the real HTTP API on a fresh, migrated database: projects, nested folders,
// the refusal to move a folder into itself, filing a source in several places with one home, filing never changing
// the source, a never-send project tightening what is filed in it, browsing by folder, project and saved view, and a
// person's settings. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, BrowseResponse, CreatedTokenResponse, FolderView, PersonSettings, ProjectView, RecordDetail, SourceDetail,
  SourceFiling, SourceView, WITHHELD_HEADER,
} from '@poii/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { newId } from '../src/common/util.js';
import { aiConsent, auditEvent, sourceRevision } from '../src/db/schema/index.js';
import { DAY, fromNow, session, startApiWith, type Browserish } from './auth-helpers.js';
import { answeredChat, withholdAnswer } from './chat-fixtures.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

describe('files and folders (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let owner: Browserish;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApiWith(db.url);
    owner = session(api.base);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function newSource(title: string, content = `${title}\nWe keep one region.\n`, aiAllowed = true) {
    const r = await owner.post('/v1/sources', { kind: 'paste', title, content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  }
  async function newProject(name: string, extra: Record<string, unknown> = {}) {
    const r = await owner.post('/v1/projects', { name, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return ProjectView.parse(r.body);
  }
  async function newFolder(projectId: string, name: string, parentFolderId: string | null = null) {
    const r = await owner.post('/v1/folders', { projectId, name, parentFolderId });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return FolderView.parse(r.body);
  }
  async function file(body: Record<string, unknown>) {
    const r = await owner.post('/v1/filing', body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as { filed: number; tightened: number };
  }
  async function browse(query: string, headers?: Record<string, string>) {
    const r = await owner.get(`/v1/browse?${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { view: BrowseResponse.parse(r.body), headers: r.headers };
  }
  const titles = (b: BrowseResponse) => b.items.map(i => i.source.title).sort();
  const filingOf = async (sourceId: string) => SourceFiling.parse((await owner.get(`/v1/sources/${sourceId}/filing`)).body);

  test('projects: created, listed, names unique (ignoring case) among the ones in use, archived and listed apart', async () => {
    const tag = nonce();
    const p = await newProject(`Harbour ${tag}`, { description: 'The harbour build', externalRefs: [{ provider: 'chatgpt', id: `g-p-${tag}` }] });
    assert.equal(p.neverSendDefault, false);
    assert.deepEqual(p.externalRefs, [{ provider: 'chatgpt', id: `g-p-${tag}` }]);
    const clash = await owner.post('/v1/projects', { name: `harbour ${tag}` });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error, 'project_name_taken');

    const archived = await owner.patch(`/v1/projects/${p.id}`, { archived: true });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.ok(ProjectView.parse(archived.body).archivedAt);
    const open = (await owner.get('/v1/projects')).body as ProjectView[];
    assert.ok(!open.some(x => x.id === p.id), 'archived projects are not listed by default');
    const all = (await owner.get('/v1/projects?archived=true')).body as ProjectView[];
    assert.ok(all.some(x => x.id === p.id));
    // The name is free again once the project is archived.
    const again = await newProject(`Harbour ${tag}`);
    // archived=true lists the projects in use as well: Files and folders reads its whole tree from it.
    const both = (await owner.get('/v1/projects?archived=true')).body as ProjectView[];
    assert.deepEqual(both.filter(x => x.id === p.id || x.id === again.id).map(x => !!x.archivedAt).sort(), [false, true]);
  });

  test('folders nest; a folder cannot move into itself or one of its own folders, nor into another project', async () => {
    const tag = nonce();
    const p = await newProject(`Nesting ${tag}`);
    const other = await newProject(`Elsewhere ${tag}`);
    const a = await newFolder(p.id, 'A');
    const b = await newFolder(p.id, 'B', a.id);
    const c = await newFolder(p.id, 'C', b.id);
    const elsewhere = await newFolder(other.id, 'X');

    const intoItself = await owner.patch(`/v1/folders/${a.id}`, { parentFolderId: a.id });
    assert.equal(intoItself.status, 409);
    assert.equal(intoItself.body.error, 'folder_cycle');
    const intoGrandchild = await owner.patch(`/v1/folders/${a.id}`, { parentFolderId: c.id });
    assert.equal(intoGrandchild.status, 409);
    assert.equal(intoGrandchild.body.error, 'folder_cycle');
    const acrossProjects = await owner.patch(`/v1/folders/${c.id}`, { parentFolderId: elsewhere.id });
    assert.equal(acrossProjects.status, 400);
    assert.equal(acrossProjects.body.error, 'folder_other_project');
    const parentElsewhere = await owner.post('/v1/folders', { projectId: p.id, parentFolderId: elsewhere.id, name: 'Y' });
    assert.equal(parentElsewhere.status, 400);

    // A real move and a rename.
    const moved = await owner.patch(`/v1/folders/${c.id}`, { parentFolderId: null, name: 'C at the top' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(FolderView.parse(moved.body).parentFolderId, null);
    const list = ((await owner.get(`/v1/projects/${p.id}/folders`)).body as FolderView[]).map(f => [f.name, f.parentFolderId]);
    assert.deepEqual(list, [['A', null], ['B', a.id], ['C at the top', null]]);

    const events = await api!.db.orm.select().from(auditEvent).where(and(eq(auditEvent.targetType, 'folder'), eq(auditEvent.targetId, c.id)));
    assert.deepEqual(events.map(e => e.action).sort(), ['folder.created', 'folder.updated']);
  });

  test('a source filed in several folders and projects keeps one home, and filing never changes the source', async () => {
    const tag = nonce();
    const content = `Filing probe ${tag}\nWe decided to keep the queue.\n`;
    const s = await newSource(`Filing ${tag}`, content);
    const record = await owner.post('/v1/records', {
      kind: 'decision', title: 'Keep the queue', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: s.id, ...span(content, 'We decided to keep the queue.') }],
    });
    assert.equal(record.status, 201);
    const before = SourceDetail.parse((await owner.get(`/v1/sources/${s.id}`)).body);
    const revisionsBefore = await api!.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, s.id));

    const p1 = await newProject(`First ${tag}`);
    const p2 = await newProject(`Second ${tag}`);
    const f1 = await newFolder(p1.id, 'Notes');
    const f2 = await newFolder(p1.id, 'Drafts', f1.id);
    assert.deepEqual(await file({ sourceIds: [s.id], folderId: f1.id }), { filed: 1, tightened: 0 });
    assert.deepEqual(await file({ sourceIds: [s.id], folderId: f2.id }), { filed: 1, tightened: 0 });
    assert.deepEqual(await file({ sourceIds: [s.id], folderId: f2.id }), { filed: 0, tightened: 0 }, 'filing twice changes nothing');
    await file({ sourceIds: [s.id], projectId: p2.id });

    let filing = await filingOf(s.id);
    assert.deepEqual(filing.projects.map(p => [p.name, p.isHome]), [[`First ${tag}`, true], [`Second ${tag}`, false]], 'the first project is home');
    assert.deepEqual(filing.folders.map(f => f.path).sort(), [[`First ${tag}`, 'Notes'], [`First ${tag}`, 'Notes', 'Drafts']]);

    await file({ sourceIds: [s.id], projectId: p2.id, home: true });
    filing = await filingOf(s.id);
    assert.deepEqual(filing.projects.filter(p => p.isHome).map(p => p.name), [`Second ${tag}`], 'exactly one home');

    // Nothing about the source changed: not its text, revisions, setting or records.
    const after = SourceDetail.parse((await owner.get(`/v1/sources/${s.id}`)).body);
    assert.deepEqual({ ...after, updatedAt: undefined }, { ...before, updatedAt: undefined });
    const revisionsAfter = await api!.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, s.id));
    assert.deepEqual(revisionsAfter, revisionsBefore);
    assert.equal(RecordDetail.parse((await owner.get(`/v1/records/${record.body.id}`)).body).reviewState, 'candidate');

    // Out of one folder; then out of the first project, which takes it out of that project's folders too.
    assert.equal((await owner.post('/v1/filing/remove', { sourceIds: [s.id], folderId: f2.id })).body.removed, 1);
    assert.deepEqual((await filingOf(s.id)).folders.map(f => f.name), ['Notes']);
    assert.equal((await owner.post('/v1/filing/remove', { sourceIds: [s.id], projectId: p1.id })).body.removed, 1);
    filing = await filingOf(s.id);
    assert.deepEqual(filing.projects.map(p => p.name), [`Second ${tag}`]);
    assert.deepEqual(filing.folders, []);
    assert.equal((await owner.get(`/v1/sources/${s.id}`)).status, 200, 'the source stays');

    // Removing a folder keeps its sources, and keeps them in the project.
    await file({ sourceIds: [s.id], folderId: f1.id });
    assert.equal((await owner.del(`/v1/folders/${f1.id}`)).status, 204);
    filing = await filingOf(s.id);
    assert.deepEqual(filing.projects.map(p => p.name).sort(), [`First ${tag}`, `Second ${tag}`]);
    assert.deepEqual(filing.folders, []);

    const bad = await owner.post('/v1/filing', { sourceIds: [s.id], projectId: p1.id, folderId: f2.id });
    assert.equal(bad.status, 400, 'either a project or a folder');
  });

  test('a never-send project tightens what is filed in it, now and later; turning it off loosens nothing', async () => {
    const tag = nonce();
    const early = await newSource(`Early ${tag}`);
    const late = await newSource(`Late ${tag}`);
    const p = await newProject(`Private ${tag}`);
    await file({ sourceIds: [early.id], projectId: p.id });
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${early.id}`)).body).aiAllowed, true);

    const marked = await owner.patch(`/v1/projects/${p.id}`, { neverSendDefault: true });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${early.id}`)).body).aiAllowed, false, 'already filed: tightened');
    assert.deepEqual(await file({ sourceIds: [late.id], projectId: p.id }), { filed: 1, tightened: 1 });
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${late.id}`)).body).aiAllowed, false, 'filed later: tightened');

    const off = await owner.patch(`/v1/projects/${p.id}`, { neverSendDefault: false });
    assert.equal(off.status, 200);
    for (const id of [early.id, late.id]) {
      assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${id}`)).body).aiAllowed, false, 'nothing loosens');
    }
    const tightenings = await api!.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.updated'), inArray(auditEvent.targetId, [early.id, late.id])));
    assert.equal(tightenings.length, 2);
    assert.ok(tightenings.every(e => (e.details as { cause?: string }).cause === 'project_never_send'));
  });

  test('a token may organise and tighten, but only a person turns a never-send default off', async () => {
    const tag = nonce();
    const minted = await owner.post('/v1/tokens', { name: `organiser ${tag}`, scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const agent = session(api!.base, { bearer: CreatedTokenResponse.parse(minted.body).secret });
    const made = await agent.post('/v1/projects', { name: `Agent made ${tag}`, neverSendDefault: true });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = (made.body as ProjectView).id;
    const off = await agent.patch(`/v1/projects/${id}`, { neverSendDefault: false });
    assert.equal(off.status, 403);
    assert.equal(off.body.error, 'authority_required');

    const reader = await owner.post('/v1/tokens', { name: `reader ${tag}`, scopes: ['read'], expiresAt: fromNow(DAY) });
    const readOnly = session(api!.base, { bearer: CreatedTokenResponse.parse(reader.body).secret });
    assert.equal((await readOnly.get('/v1/projects')).status, 200);
    assert.equal((await readOnly.post('/v1/projects', { name: `Nope ${tag}` })).status, 403);
  });

  test('browsing: a folder, a project at the top or all of it, the saved views, and AI context', async () => {
    const tag = nonce();
    const p = await newProject(`Browse ${tag}`);
    const f = await newFolder(p.id, 'Inside');
    const sub = await newFolder(p.id, 'Deeper', f.id);
    const top = await newSource(`Top ${tag}`);
    const inside = await newSource(`Inside ${tag}`);
    const deeper = await newSource(`Deeper ${tag}`, undefined, false);
    await newSource(`Loose ${tag}`); // in no project: the "unfiled" view finds it
    await file({ sourceIds: [top.id], projectId: p.id });
    await file({ sourceIds: [inside.id], folderId: f.id });
    await file({ sourceIds: [deeper.id], folderId: sub.id });

    assert.deepEqual(titles((await browse(`folderId=${f.id}`)).view), [`Inside ${tag}`], 'direct contents only');
    assert.deepEqual(titles((await browse(`projectId=${p.id}`)).view), [`Top ${tag}`], 'top: in none of its folders');
    const all = (await browse(`projectId=${p.id}&scope=all`)).view;
    assert.deepEqual(titles(all), [`Deeper ${tag}`, `Inside ${tag}`, `Top ${tag}`]);
    assert.equal(all.total, 3);
    const deeperItem = all.items.find(i => i.source.id === deeper.id)!;
    assert.deepEqual(deeperItem.filing.folders[0]!.path, [`Browse ${tag}`, 'Inside', 'Deeper']);

    const unfiled = titles((await browse(`view=unfiled&q=${tag}`)).view);
    assert.deepEqual(unfiled, [`Loose ${tag}`]);
    assert.deepEqual(titles((await browse(`view=never_sent&q=${tag}`)).view), [`Deeper ${tag}`]);
    assert.deepEqual(titles((await browse(`projectId=${p.id}&scope=all&q=insi`)).view), [`Inside ${tag}`]);

    // #18: in AI context the never-send source is left out and counted.
    const ai = await browse(`projectId=${p.id}&scope=all`, { [AI_CONTEXT_HEADER]: '1' });
    assert.deepEqual(titles(ai.view), [`Inside ${tag}`, `Top ${tag}`]);
    assert.equal(ai.headers.get(WITHHELD_HEADER), '1');

    // Decided now, waiting, replaced: from the records that quote each source.
    const quote = async (s: SourceView, text: string, needle: string, supersedes?: string) => {
      const r = await owner.post(supersedes ? `/v1/records/${supersedes}/supersede` : '/v1/records', {
        kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: s.id, ...span(text, needle) }],
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return RecordDetail.parse(r.body);
    };
    const oldText = `Old ${tag}\nWe use the blue bucket.\n`;
    const newText = `New ${tag}\nWe use the green bucket.\n`;
    const waitText = `Wait ${tag}\nMaybe a red bucket.\n`;
    const oldS = await newSource(`Old ${tag}`, oldText);
    const newS = await newSource(`New ${tag}`, newText);
    const waitS = await newSource(`Wait ${tag}`, waitText);
    const first = await quote(oldS, oldText, 'We use the blue bucket.');
    assert.equal((await owner.post(`/v1/records/${first.id}/confirm`, {})).status, 200);
    const second = await quote(newS, newText, 'We use the green bucket.', first.id);
    assert.equal((await owner.post(`/v1/records/${second.id}/confirm`, {})).status, 200);
    await quote(waitS, waitText, 'Maybe a red bucket.');

    assert.deepEqual(titles((await browse(`view=decided_now&q=${tag}`)).view), [`New ${tag}`]);
    assert.deepEqual(titles((await browse(`view=replaced&q=${tag}`)).view), [`Old ${tag}`]);
    assert.deepEqual(titles((await browse(`view=waiting&q=${tag}`)).view), [`Wait ${tag}`]);

    // Decision 30 (2026-12-15), "N decided" on a file's row: the decisions that count now resting on it. The replaced
    // one and the one waiting for review do not count; a second passage of the same decision counts it once.
    const decided = (await browse(`q=${tag}`)).view;
    const decidedOf = (s: SourceView) => decided.items.find(i => i.source.id === s.id)!.source.decidedCount;
    assert.equal(decidedOf(newS), 1);
    assert.equal(decidedOf(oldS), 0, 'replaced');
    assert.equal(decidedOf(waitS), 0, 'waiting for review');
    const bothText = `Both ${tag}\nWe use the yellow bucket.\nThe yellow one is the big one.\n`;
    const bothS = await newSource(`Both ${tag}`, bothText);
    const twice = await owner.post('/v1/records', {
      kind: 'decision', title: 'We use the yellow bucket.', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: bothS.id, ...span(bothText, 'We use the yellow bucket.') }, { sourceId: bothS.id, ...span(bothText, 'The yellow one is the big one.'), role: 'supporting' }],
    });
    assert.equal(twice.status, 201, JSON.stringify(twice.body));
    assert.equal((await owner.post(`/v1/records/${RecordDetail.parse(twice.body).id}/confirm`, {})).status, 200);
    const again = await owner.get(`/v1/sources/${bothS.id}`);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(SourceView.parse(again.body).decidedCount, 1, 'one decision, two passages: counted once');
  });

  test('browsing by archived or not (ADR-0023 §5): Active, Archived and All in every place and saved view, with totals; left out is All, as before', async () => {
    const tag = nonce();
    const p = await newProject(`Shelf ${tag}`);
    const f = await newFolder(p.id, 'Box');
    const waitText = `Put away ${tag}\nMaybe a red crate.\n`;
    const inUse = await newSource(`In use ${tag}`);
    const boxed = await newSource(`Boxed ${tag}`);
    const putAway = await newSource(`Put away ${tag}`, waitText);
    const boxedAway = await newSource(`Boxed away ${tag}`, undefined, false);
    const looseAway = await newSource(`Loose away ${tag}`);
    await file({ sourceIds: [inUse.id, putAway.id], projectId: p.id });
    await file({ sourceIds: [boxed.id, boxedAway.id], folderId: f.id });
    // A suggestion quoting a source that is archived afterwards: the "waiting" view still knows it.
    const waiting = await owner.post('/v1/records', {
      kind: 'decision', title: 'Maybe a red crate.', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: putAway.id, ...span(waitText, 'Maybe a red crate.') }],
    });
    assert.equal(waiting.status, 201, JSON.stringify(waiting.body));

    const everything = `projectId=${p.id}&scope=all`;
    const before = (await browse(everything)).view;
    const archivedAt = new Map<string, string>();
    for (const s of [putAway, boxedAway, looseAway]) {
      const r = await owner.patch(`/v1/sources/${s.id}`, { archived: true });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      archivedAt.set(s.id, SourceView.parse(r.body).archivedAt!);
    }

    // Left out: exactly what it gave before the filter existed, archived sources mixed in. `all` says the same.
    const leftOut = (await browse(everything)).view;
    assert.deepEqual(leftOut.items.map(i => i.source.id), before.items.map(i => i.source.id), 'the same sources in the same order');
    assert.equal(leftOut.total, 4);
    assert.deepEqual((await browse(`${everything}&archived=all`)).view, leftOut);
    // Every item says whether it is archived, and since when.
    for (const item of leftOut.items) assert.equal(item.source.archivedAt, archivedAt.get(item.source.id) ?? null, item.source.title);

    const active = (await browse(`${everything}&archived=active`)).view;
    assert.deepEqual(titles(active), [`Boxed ${tag}`, `In use ${tag}`]);
    assert.equal(active.total, 2);
    assert.ok(active.items.every(i => i.source.archivedAt === null));
    const archived = (await browse(`${everything}&archived=archived`)).view;
    assert.deepEqual(titles(archived), [`Boxed away ${tag}`, `Put away ${tag}`]);
    assert.equal(archived.total, 2);
    assert.ok(archived.items.every(i => i.source.archivedAt !== null));
    assert.equal(active.total + archived.total, leftOut.total, 'Active and Archived split All');
    // Decision 30 (2026-12-15), "All N" on the chips: the same split whatever the filter asked.
    for (const b of [leftOut, active, archived]) assert.deepEqual(b.byArchived, { active: 2, archived: 2 });
    assert.deepEqual((await browse(`folderId=${f.id}&archived=active`)).view.byArchived, { active: 1, archived: 1 });
    assert.deepEqual((await browse(`view=unfiled&q=${tag}&archived=active`)).view.byArchived, { active: 0, archived: 1 });

    // Every place: a folder, the top of a project.
    assert.deepEqual(titles((await browse(`folderId=${f.id}&archived=active`)).view), [`Boxed ${tag}`]);
    assert.deepEqual(titles((await browse(`folderId=${f.id}&archived=archived`)).view), [`Boxed away ${tag}`]);
    assert.deepEqual(titles((await browse(`projectId=${p.id}&archived=active`)).view), [`In use ${tag}`]);
    assert.deepEqual(titles((await browse(`projectId=${p.id}&archived=archived`)).view), [`Put away ${tag}`]);

    // Every saved view, and its count (the page asks each view with limit=1 and shows `total`).
    for (const [view, activeTitles, archivedTitles] of [
      ['waiting', [], [`Put away ${tag}`]],
      ['never_sent', [], [`Boxed away ${tag}`]],
      ['unfiled', [], [`Loose away ${tag}`]],
    ] as Array<[string, string[], string[]]>) {
      const all = (await browse(`view=${view}&q=${tag}`)).view;
      const on = (await browse(`view=${view}&q=${tag}&archived=active`)).view;
      const off = (await browse(`view=${view}&q=${tag}&archived=archived`)).view;
      assert.deepEqual(titles(on), activeTitles, `${view}, active`);
      assert.deepEqual(titles(off), archivedTitles, `${view}, archived`);
      assert.equal(on.total + off.total, all.total, `${view}: the two counts add up to the whole view`);
      assert.equal((await browse(`view=${view}&q=${tag}&archived=archived&limit=1`)).view.total, off.total, `${view}: the count does not depend on the page size`);
    }

    // Paging follows the filter: one a page, two pages, no archived source on either.
    const pageOne = (await browse(`${everything}&archived=active&limit=1`)).view;
    const pageTwo = (await browse(`${everything}&archived=active&limit=1&offset=1`)).view;
    assert.equal(pageOne.total, 2);
    assert.deepEqual([...titles(pageOne), ...titles(pageTwo)].sort(), [`Boxed ${tag}`, `In use ${tag}`]);

    // #18, AI context: the never-send source is left out and counted, within the filter only.
    const aiArchived = await browse(`${everything}&archived=archived`, { [AI_CONTEXT_HEADER]: '1' });
    assert.deepEqual(titles(aiArchived.view), [`Put away ${tag}`]);
    assert.equal(aiArchived.headers.get(WITHHELD_HEADER), '1');
    const aiActive = await browse(`${everything}&archived=active`, { [AI_CONTEXT_HEADER]: '1' });
    assert.deepEqual(titles(aiActive.view), [`Boxed ${tag}`, `In use ${tag}`]);
    assert.equal(aiActive.headers.get(WITHHELD_HEADER), '0');
    // In AI context the split leaves the never-send source out too, as `total` does.
    assert.deepEqual(aiActive.view.byArchived, { active: 2, archived: 1 });

    // Unarchiving brings it back among the active ones; any other value is refused.
    assert.equal((await owner.patch(`/v1/sources/${putAway.id}`, { archived: false })).status, 200);
    assert.deepEqual(titles((await browse(`${everything}&archived=active`)).view), [`Boxed ${tag}`, `In use ${tag}`, `Put away ${tag}`]);
    const bad = await owner.get(`/v1/browse?${everything}&archived=true`);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'validation_failed');
  });

  test('Ask POII chats: browsing in AI context leaves out one holding a withheld answer; a never-send project writes a chat\'s own flag', async () => {
    // ADR-0020 §8: organising reads source.ai_allowed (a chat's kept flag), and every path that marks a chat never send to
    // AI writes the person's own flag: so does a never-send project, for a chat already withheld too, ending its consents.
    const p = await newProject(`Chats ${nonce()}`);
    const plain = await answeredChat(owner, nonce());
    const withheld = await answeredChat(owner, nonce());
    await file({ sourceIds: [plain.chatId, withheld.chatId], projectId: p.id });
    const aiIds = async () => (await browse(`projectId=${p.id}&scope=all`, { [AI_CONTEXT_HEADER]: '1' }));
    assert.deepEqual((await aiIds()).view.items.map(i => i.source.id).sort(), [plain.chatId, withheld.chatId].sort());
    await withholdAnswer(owner, withheld);
    const ai = await aiIds();
    assert.deepEqual(ai.view.items.map(i => i.source.id), [plain.chatId], 'left out in AI context');
    assert.equal(ai.headers.get(WITHHELD_HEADER), '1', 'and counted');
    assert.equal(titles((await browse(`projectId=${p.id}&scope=all`)).view).length, 2, 'people still see both');

    const me = (await owner.get('/v1/me')).body as { actor: { id: string }; workspace: { id: string } };
    const consent = (await api!.db.orm.insert(aiConsent).values({
      id: newId(), workspaceId: me.workspace.id, grantedByActorId: me.actor.id, mode: 'once', subjectKind: 'chat', subjectId: plain.chatId,
      provider: 'anthropic', tasks: [{ task: 'ask', tier: 'mid', model: 'test-model' }], priceVersion: '2026-12-03', expiresAt: new Date(Date.now() + 86_400_000),
    }).returning({ id: aiConsent.id }))[0]!.id;

    const marked = await owner.patch(`/v1/projects/${p.id}`, { neverSendDefault: true });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    for (const f of [plain, withheld]) {
      const chat = (await owner.get(`/v1/chats/${f.chatId}`)).body as { aiAllowed: boolean; aiAllowedRequested: boolean };
      assert.deepEqual([chat.aiAllowedRequested, chat.aiAllowed], [false, false], 'the person\'s own flag is written');
    }
    const tightened = await api!.db.orm.select().from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.updated'), inArray(auditEvent.targetId, [plain.chatId, withheld.chatId])));
    assert.equal(tightened.filter(e => (e.details as { cause?: string }).cause === 'project_never_send').length, 2, 'the withheld chat too');
    const ended = (await api!.db.orm.select().from(aiConsent).where(eq(aiConsent.id, consent)))[0]!;
    assert.equal(ended.endReason, 'never_send');
    // Filed later: the same.
    const late = await answeredChat(owner, nonce());
    assert.deepEqual(await file({ sourceIds: [late.chatId], projectId: p.id }), { filed: 1, tightened: 1 });
    assert.equal(((await owner.get(`/v1/chats/${late.chatId}`)).body as { aiAllowedRequested: boolean }).aiAllowedRequested, false);
    const turn = await owner.post(`/v1/chats/${late.chatId}/turns`, { message: 'And next spring?' });
    assert.equal(turn.status, 201, JSON.stringify(turn.body));
    const preview = await owner.post(`/v1/chats/${late.chatId}/turns/2/preview`, {});
    assert.deepEqual([preview.status, preview.body.error], [409, 'ai_not_allowed'], 'it sends nothing with AI');
  });

  test("a person's settings: the opening screen, kept per person", async () => {
    assert.deepEqual(PersonSettings.parse((await owner.get('/v1/me/settings')).body), { openingScreen: 'start' });
    const set = await owner.patch('/v1/me/settings', { openingScreen: 'files' });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(PersonSettings.parse((await owner.get('/v1/me/settings')).body), { openingScreen: 'files' });
    assert.equal((await owner.patch('/v1/me/settings', { openingScreen: 'somewhere' })).status, 400);
  });
});
