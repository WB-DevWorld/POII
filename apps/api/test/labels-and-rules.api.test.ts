// Labels, assignments and rules (ADR-0015 §6) through the real HTTP API on a fresh, migrated database: topics in a
// tree with synonyms and a SKOS export, tags merged and promoted, mentions; a person attaches, a token suggests, a
// rejected suggestion does not come back; rules file and label at once and on arrival, a person takes over what a
// rule did, and undoing a rule takes out exactly what it did. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AI_CONTEXT_HEADER, AssignmentView, BrowseResponse, ConversationImportResponse, CreatedTokenResponse, LabelView, ProjectView, RuleRunResponse,
  RuleUndoResponse, SourceDetail, SourceFiling, SourceView, WITHHELD_HEADER,
} from '@poii/contracts';
import { DAY, fromNow, session, startApiWith, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

const exportsDir = fileURLToPath(new URL('../../../fixtures/exports/', import.meta.url));

describe('labels, assignments and rules (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let owner: Browserish;
  let agent: Browserish;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApiWith(db.url);
    owner = session(api.base);
    const minted = await owner.post('/v1/tokens', { name: 'labeller', scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    agent = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret });
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function newSource(title: string, extra: Record<string, unknown> = {}) {
    const r = await owner.post('/v1/sources', { kind: 'paste', title, content: `${title}\nWe keep one region.\n`, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  }
  async function newLabel(body: Record<string, unknown>, as = owner) {
    const r = await as.post('/v1/labels', body);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return LabelView.parse(r.body);
  }
  async function assign(labelId: string, target: Record<string, unknown>, as = owner, status?: number) {
    const r = await as.post('/v1/assignments', { labelId, target });
    if (status) assert.equal(r.status, status, JSON.stringify(r.body));
    return { status: r.status, body: r.body, view: r.status < 300 ? AssignmentView.parse(r.body) : null };
  }
  const filingOf = async (id: string) => SourceFiling.parse((await owner.get(`/v1/sources/${id}/filing`)).body);

  test('topics form a tree with synonyms; tags are promoted; mentions say what they name; names are unique per kind', async () => {
    const tag = nonce();
    const infra = await newLabel({ kind: 'topic', name: `Infrastructure ${tag}`, synonyms: [`infra ${tag}`], description: 'Servers, "networks" and storage' });
    const db1 = await newLabel({ kind: 'topic', name: `Databases ${tag}`, parentLabelId: infra.id });
    const pg = await newLabel({ kind: 'topic', name: `PostgreSQL ${tag}`, parentLabelId: db1.id });
    assert.equal((await owner.post('/v1/labels', { kind: 'topic', name: `databases ${tag}` })).body.error, 'label_name_taken');
    const sameNameTag = await newLabel({ kind: 'tag', name: `Databases ${tag}` });
    assert.equal(sameNameTag.kind, 'tag', 'names are unique per kind');
    assert.equal((await owner.post('/v1/labels', { kind: 'mention', name: `Ada ${tag}` })).status, 400, 'a mention says what it names');
    const ada = await newLabel({ kind: 'mention', name: `Ada ${tag}`, mentionType: 'person' });
    assert.equal(ada.mentionType, 'person');
    assert.equal((await owner.post('/v1/labels', { kind: 'tag', name: `x ${tag}`, parentLabelId: infra.id })).status, 400, 'only topics nest');

    // Found by a synonym while typing.
    const found = (await owner.get(`/v1/labels?q=${encodeURIComponent(`infra ${tag}`)}`)).body as LabelView[];
    assert.deepEqual(found.map(l => l.id), [infra.id]);

    // A topic cannot move under one of its own narrower topics.
    const cycle = await owner.patch(`/v1/labels/${infra.id}`, { parentLabelId: pg.id });
    assert.equal(cycle.status, 409);
    assert.equal(cycle.body.error, 'label_cycle');

    // A tag becomes a topic, but not when a topic already has its name.
    const clash = await owner.patch(`/v1/labels/${sameNameTag.id}`, { kind: 'topic' });
    assert.equal(clash.body.error, 'label_name_taken');
    const promoted = await owner.patch(`/v1/labels/${(await newLabel({ kind: 'tag', name: `Caching ${tag}` })).id}`, { kind: 'topic', parentLabelId: infra.id });
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.deepEqual([LabelView.parse(promoted.body).kind, LabelView.parse(promoted.body).parentLabelId], ['topic', infra.id]);
    assert.equal((await owner.patch(`/v1/labels/${ada.id}`, { kind: 'topic' })).body.error, 'label_not_promotable');

    // The SKOS export of the topic tree.
    const skos = await owner.get('/v1/labels/topics.ttl');
    assert.equal(skos.status, 200);
    assert.match(skos.headers.get('content-type') ?? '', /^text\/turtle/);
    const text = (skos.body as { message: string }).message; // the test client wraps a body that is not JSON
    assert.match(text, /a skos:ConceptScheme/);
    assert.ok(text.includes(`<urn:poii:topic:${pg.id}> a skos:Concept`));
    assert.ok(text.includes(`skos:broader <urn:poii:topic:${db1.id}>`));
    assert.ok(text.includes(`skos:altLabel "infra ${tag}"`));
    assert.ok(text.includes('skos:definition "Servers, \\"networks\\" and storage"'), 'quotes are escaped');
    assert.ok(text.includes(`<urn:poii:topic:${infra.id}> a skos:Concept`) && /skos:topConceptOf/.test(text), 'the broadest topics are top concepts');
    assert.ok(!text.includes(ada.id), 'only topics');
  });

  test('a person attaches, a token suggests, a rejected suggestion does not come back, and AI context withholds never-send', async () => {
    const tag = nonce();
    const content = `Assignments ${tag}\nWe decided to keep the queue.\n`;
    const s = SourceView.parse((await owner.post('/v1/sources', { kind: 'paste', title: `Assignments ${tag}`, content })).body);
    const secret = await newSource(`Secret ${tag}`, { aiAllowed: false });
    const queue = await newLabel({ kind: 'tag', name: `queue ${tag}` });

    const first = await assign(queue.id, { sourceId: s.id }, owner, 201);
    assert.deepEqual([first.view!.state, first.view!.madeBy, first.view!.target], ['confirmed', 'person', 'source']);
    assert.equal((await assign(queue.id, { sourceId: s.id }, owner, 200)).view!.id, first.view!.id, 'attaching twice changes nothing');

    const detail = SourceDetail.parse((await owner.get(`/v1/sources/${s.id}`)).body);
    const passage = { sourceId: s.id, revisionId: detail.currentRevision.id, ...span(content, 'We decided to keep the queue.') };
    const onPassage = await assign(queue.id, passage, owner, 201);
    assert.equal(onPassage.view!.target, 'passage');
    assert.equal((await assign(queue.id, { ...passage, endChar: 10_000 })).body.error, 'passage_out_of_range');
    const record = await owner.post('/v1/records', {
      kind: 'decision', title: 'Keep the queue', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: s.id, ...span(content, 'We decided to keep the queue.') }],
    });
    assert.equal((await assign(queue.id, { recordId: record.body.id }, owner, 201)).view!.target, 'record');

    // A token suggests; the owner rejects; the same suggestion is refused; the owner can still attach it.
    const other = await newLabel({ kind: 'tag', name: `cache ${tag}` });
    const suggested = await assign(other.id, { sourceId: s.id }, agent, 201);
    assert.deepEqual([suggested.view!.state, suggested.view!.madeBy], ['suggested', 'agent']);
    assert.equal((await agent.patch(`/v1/assignments/${suggested.view!.id}`, { state: 'confirmed' })).status, 403, 'a token does not decide');
    const rejected = await owner.patch(`/v1/assignments/${suggested.view!.id}`, { state: 'rejected' });
    assert.equal(AssignmentView.parse(rejected.body).state, 'rejected');
    assert.equal((await assign(other.id, { sourceId: s.id }, agent, 409)).body.error, 'suggestion_rejected');
    const taken = await assign(other.id, { sourceId: s.id }, owner, 200);
    assert.equal(taken.view!.state, 'confirmed');

    // Browse by label; AI context leaves out what is on a never-send source.
    await assign(queue.id, { sourceId: secret.id }, owner, 201);
    const browsed = BrowseResponse.parse((await owner.get(`/v1/browse?labelId=${queue.id}`)).body);
    assert.deepEqual(browsed.items.map(i => i.source.title).sort(), [`Assignments ${tag}`, `Secret ${tag}`]);
    const forAi = await owner.get(`/v1/assignments?labelId=${queue.id}`, { [AI_CONTEXT_HEADER]: '1' });
    assert.ok((forAi.body as AssignmentView[]).every(a => a.sourceId !== secret.id));
    assert.equal(forAi.headers.get(WITHHELD_HEADER), '1');
    assert.equal(((await owner.get(`/v1/assignments?labelId=${queue.id}`)).body as AssignmentView[]).length, 4);

    // Taking a label off.
    assert.equal((await agent.del(`/v1/assignments/${first.view!.id}`)).status, 403);
    assert.equal((await owner.del(`/v1/assignments/${first.view!.id}`)).status, 204);
  });

  test('merging tags moves their assignments, keeps the old id leading to the new label, and the old name as a synonym', async () => {
    const tag = nonce();
    const a = await newSource(`Merge A ${tag}`);
    const b = await newSource(`Merge B ${tag}`);
    const from = await newLabel({ kind: 'tag', name: `postgres ${tag}` });
    const into = await newLabel({ kind: 'tag', name: `PostgreSQL ${tag}` });
    await assign(from.id, { sourceId: a.id }, owner, 201);
    await assign(from.id, { sourceId: b.id }, owner, 201);
    await assign(into.id, { sourceId: b.id }, agent, 201); // a suggestion where the other label is confirmed
    const topic = await newLabel({ kind: 'topic', name: `Topic ${tag}` });
    assert.equal((await owner.post(`/v1/labels/${from.id}/merge`, { into: topic.id })).body.error, 'label_kind_mismatch');
    assert.equal((await agent.post(`/v1/labels/${from.id}/merge`, { into: into.id })).status, 403);

    const merged = await owner.post(`/v1/labels/${from.id}/merge`, { into: into.id });
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    const view = LabelView.parse(merged.body);
    assert.deepEqual([view.assignmentCount, view.suggestionCount], [2, 0], 'the confirmed one wins where both were');
    assert.ok(view.synonyms.includes(`postgres ${tag}`));
    assert.equal(LabelView.parse((await owner.get(`/v1/labels/${from.id}`)).body).mergedIntoLabelId, into.id);
    assert.equal((await owner.post('/v1/assignments', { labelId: from.id, target: { sourceId: a.id } })).body.error, 'label_merged');
    const listed = (await owner.get(`/v1/labels?kind=tag&q=${tag}`)).body as LabelView[];
    assert.ok(!listed.some(l => l.id === from.id), 'a merged label is not listed');
    // A merged label keeps its name: a new tag with it is refused and points at the label it went into.
    const again = await owner.post('/v1/labels', { kind: 'tag', name: `POSTGRES ${tag}` });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'label_name_taken');
    assert.equal(again.body.details.labelId, into.id);
  });

  test('a rule files and labels at once and on arrival; a person takes over; undoing takes out exactly what it did', async () => {
    const tag = nonce();
    const project = ProjectView.parse((await owner.post('/v1/projects', { name: `Harbour ${tag}` })).body);
    const harbour = await newLabel({ kind: 'topic', name: `Harbour topic ${tag}` });
    const early = await newSource(`Harbour plan ${tag}`);
    const kept = await newSource(`Harbour budget ${tag}`);
    await newSource(`Unrelated ${tag}`);

    assert.equal((await agent.post('/v1/rules', {
      name: 'x', condition: { titleContains: `harbour` }, action: { projectId: project.id },
    })).status, 403, 'rules are the owner\'s');
    assert.equal((await owner.post('/v1/rules', { name: 'x', condition: {}, action: { projectId: project.id } })).status, 400);

    const made = await owner.post('/v1/rules', {
      name: `Harbour things ${tag}`, condition: { titleContains: `harbour`, sourceKind: 'paste' }, action: { projectId: project.id, labelId: harbour.id },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const run = RuleRunResponse.parse(made.body);
    assert.ok(run.matched >= 2);
    assert.deepEqual((await filingOf(early.id)).projects.map(p => [p.name, p.filedByRule]), [[`Harbour ${tag}`, true]]);

    // On arrival.
    const late = await newSource(`Harbour crane ${tag}`);
    assert.deepEqual((await filingOf(late.id)).projects.map(p => [p.name, p.filedByRule]), [[`Harbour ${tag}`, true]]);
    const labelled = (await owner.get(`/v1/assignments?sourceId=${late.id}`)).body as AssignmentView[];
    assert.deepEqual(labelled.map(a => [a.label.id, a.madeBy, a.ruleId]), [[harbour.id, 'rule', run.rule.id]]);

    // A person files one of them by hand: it is theirs now.
    await owner.post('/v1/filing', { sourceIds: [kept.id], projectId: project.id });
    assert.equal((await filingOf(kept.id)).projects[0]!.filedByRule, false);

    const undone = await owner.post(`/v1/rules/${run.rule.id}/undo`, {});
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    const result = RuleUndoResponse.parse(undone.body);
    assert.equal(result.rule.enabled, false);
    assert.ok(result.removed.projects >= 2 && result.removed.labels >= 3);
    assert.deepEqual((await filingOf(early.id)).projects, [], 'what the rule filed is out again');
    assert.deepEqual((await filingOf(kept.id)).projects.map(p => p.name), [`Harbour ${tag}`], 'what a person filed stays');
    assert.equal(((await owner.get(`/v1/assignments?sourceId=${late.id}`)).body as AssignmentView[]).length, 0);
    const after = await newSource(`Harbour after ${tag}`);
    assert.deepEqual((await filingOf(after.id)).projects, [], 'an undone rule is off');
    assert.equal((await owner.get(`/v1/sources/${early.id}`)).status, 200, 'sources stay');
  });

  test('a rule into a never-send project tightens what arrives; a rule follows the export project of imported conversations', async () => {
    const tag = nonce();
    const privateProject = ProjectView.parse((await owner.post('/v1/projects', { name: `Private ${tag}`, neverSendDefault: true })).body);
    await owner.post('/v1/rules', { name: `Private notes ${tag}`, condition: { titleContains: `private-${tag}` }, action: { projectId: privateProject.id } });
    const arrived = await newSource(`Notes private-${tag}`);
    assert.equal(arrived.aiAllowed, false, 'the answer to the create call already says never-send');

    const target = ProjectView.parse((await owner.post('/v1/projects', { name: `Lantern ${tag}` })).body);
    const made = await owner.post('/v1/rules', {
      name: `Lantern export ${tag}`, condition: { exportProject: { provider: 'claude', id: `proj-${tag}` } }, action: { projectId: target.id },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const conversations = (JSON.parse(readFileSync(`${exportsDir}claude-conversations.json`, 'utf8')) as Array<Record<string, unknown>>)
      .map(cv => ({ ...cv, uuid: `${String(cv.uuid)}-${tag}`, project_uuid: `proj-${tag}` }));
    const imported = await owner.post('/v1/imports/conversations', { file: conversations, fileName: 'conversations.json', conversationIds: [String(conversations[0]!.uuid)] });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const sourceId = ConversationImportResponse.parse(imported.body).results[0]!.sourceId!;
    const detail = SourceDetail.parse((await owner.get(`/v1/sources/${sourceId}`)).body);
    assert.equal((detail.origin as { exportProjectId?: string }).exportProjectId, `proj-${tag}`);
    assert.deepEqual((await filingOf(sourceId)).projects.map(p => [p.name, p.filedByRule]), [[`Lantern ${tag}`, true]]);
  });
});
