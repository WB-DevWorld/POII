// ADR-0021 slice 2 through the real HTTP API on a fresh, migrated database, without any AI call: storing what an AI
// answer suggested (SuggestionsService.store, as the organising request will call it), listing it, deciding it one by
// one and in bulk, and the §7 rule that a decided suggestion never comes back (the same source or passage text, the
// same label by id or by name before it exists, across a merge and a promotion). Nothing is mocked: real PostgreSQL
// and real sign-in, with an approver, a viewer and an owner token beside the owner.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, AcceptInvitationResponse, CreatedInvitationResponse, CreatedTokenResponse, DecideSuggestionsResponse, MeResponse,
  SourceDetail, SuggestionView, SuggestionsResponse, WITHHELD_HEADER, type SuggestionDecision,
} from '@poii/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import {
  actor, auditEvent, folderSource, label, labelAssignment, organiseSuggestion, sourcePassage, sourceProject, sourceRevision,
} from '../src/db/schema/index.js';
import { SuggestionsService, type StoreSuggestionsResult, type SuggestionItem } from '../src/modules/labels/suggestions.service.js';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const MEMBER_PASSWORD = 'a long member password';
let counter = 0;
const unique = (prefix: string) => `${prefix} ${++counter} ${Date.now() % 100000}`;

describe('organising suggestions: store, decide, never bring back (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerId: string;
  let ctx: RequestContext;
  let suggestions: SuggestionsService;
  let assistantId: string;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const me = MeResponse.parse((await owner.get('/v1/me')).body);
    ownerId = me.actor.id;
    const row = (await api.db.orm.select().from(actor).where(eq(actor.id, ownerId)))[0]!;
    ctx = { actor: { ...row, role: 'owner' }, workspace: me.workspace, requestId: 'organise-suggestions-test' };
    suggestions = api.app.get(SuggestionsService);
    const assistant = await owner.post('/v1/actors', { kind: 'ai_assistant', displayName: 'Test assistant (organising)' });
    assert.equal(assistant.status, 201, JSON.stringify(assistant.body));
    assistantId = assistant.body.id;
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  // ----- helpers -----------------------------------------------------------------------------------

  async function newSource(paragraphs: string[], title = unique('Organise probe')) {
    const content = `${title}\n\n${paragraphs.join('\n\n')}\n`;
    const r = await owner.post('/v1/sources', { title, kind: 'paste', content });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }
  /** The passage of the source's newest revision that holds `needle`. */
  async function passageWith(sourceId: string, needle: string) {
    const newest = (await api.db.orm.select({ id: sourceRevision.id }).from(sourceRevision).where(eq(sourceRevision.sourceId, sourceId))
      .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0]!;
    const rows = await api.db.orm.select().from(sourcePassage).where(eq(sourcePassage.revisionId, newest.id));
    const found = rows.find(p => p.contentText.includes(needle));
    assert.ok(found, `a passage holds "${needle}"`);
    return found;
  }
  async function newLabel(kind: 'tag' | 'topic' | 'mention', name: string, extra: Record<string, unknown> = {}) {
    const r = await owner.post('/v1/labels', { kind, name, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }
  async function newProject(name: string, neverSendDefault = false) {
    const r = await owner.post('/v1/projects', { name, neverSendDefault });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }
  const store = (sourceId: string, items: SuggestionItem[], provider: 'anthropic' | 'openai' = 'anthropic'): Promise<StoreSuggestionsResult> =>
    suggestions.store(ctx, { sourceId, provider, model: 'test-model', suggestedByActorId: assistantId, previewId: null, resultId: null, items });
  const onSource = (passageId: string, quote: string, confidence = 0.8) => ({ on: 'source' as const, passageId, quote, confidence });
  const onPassage = (passageId: string, quote: string, confidence = 0.8) => ({ on: 'passage' as const, passageId, quote, confidence });
  const tagItem = (labelId: string): SuggestionItem['what'] => ({ kind: 'label', labelId });
  const newTag = (name: string): SuggestionItem['what'] => ({ kind: 'new_label', labelKind: 'tag', name, mentionType: null });
  async function list(query: string, headers: Record<string, string> = {}, who: Browserish = owner) {
    const r = await who.get(`/v1/suggestions?${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { ...SuggestionsResponse.parse(r.body), headers: r.headers };
  }
  async function decideAll(decisions: SuggestionDecision[], who: Browserish = owner) {
    const r = await who.post('/v1/suggestions/decide', { decisions });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return DecideSuggestionsResponse.parse(r.body).results;
  }
  const assignmentRow = async (id: string) => (await api.db.orm.select().from(labelAssignment).where(eq(labelAssignment.id, id)))[0];
  const suggestionRow = async (id: string) => (await api.db.orm.select().from(organiseSuggestion).where(eq(organiseSuggestion.id, id)))[0];
  const only = (r: StoreSuggestionsResult) => {
    assert.equal(r.stored.length, 1, JSON.stringify(r));
    return r.stored[0]!;
  };

  async function join(role: 'approver' | 'viewer') {
    const invited = await owner.post('/v1/people/invitations', { role });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    const { path } = CreatedInvitationResponse.parse(invited.body);
    const browser = session(api.base);
    const reply = await browser.post(`/v1/invitations/${path.slice('/invitations/'.length)}/accept`, {
      login: `${role}${++counter}_${Date.now() % 100000}`, password: MEMBER_PASSWORD, displayName: `Test ${role}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return { browser, actorId: AcceptInvitationResponse.parse(reply.body).actorId };
  }

  // ----- storing -----------------------------------------------------------------------------------

  test('storing keeps every suggestion waiting with who suggested, who asked and its evidence, and drops what may not be stored', async () => {
    const sourceId = await newSource(['We moved the billing queue to the new region last week.', 'The pricing page still shows the old plan.']);
    const otherSource = await newSource(['A paragraph of another source entirely.']);
    const billing = await newLabel('tag', unique('Billing'));
    const projectName = unique('Platform');
    const projectId = await newProject(projectName);
    const labelsBefore = (await api.db.orm.select({ n: sql<number>`count(*)::int` }).from(label))[0]!.n;
    const p1 = await passageWith(sourceId, 'billing queue');
    const foreign = await passageWith(otherSource, 'another source');

    const result = await store(sourceId, [
      { what: tagItem(billing), ...onPassage(p1.id, 'billing queue', 0.6) },
      { what: tagItem(billing), ...onPassage(p1.id, 'new region', 0.9) }, // the same subject and label: the higher one stays
      { what: newTag('Region moves'), ...onSource(p1.id, 'moved the billing queue', 1.7) }, // confidence is kept within 0..1
      { what: { kind: 'filing', projectId }, ...onSource(p1.id, 'billing queue') },
      { what: tagItem(newId()), ...onSource(p1.id, 'billing queue') }, // unknown_ref
      { what: tagItem('not-an-id'), ...onSource(p1.id, 'billing queue') }, // unknown_ref
      { what: { kind: 'new_label', labelKind: 'topic', name: 'Topics are not suggested new', mentionType: null }, ...onSource(p1.id, 'billing queue') },
      { what: { kind: 'new_label', labelKind: 'mention', name: 'A mention without its type', mentionType: null }, ...onSource(p1.id, 'billing queue') },
      { what: newTag('two\nlines'), ...onSource(p1.id, 'billing queue') }, // bad_new_label
      { what: { kind: 'filing', projectId }, ...onPassage(p1.id, 'billing queue') }, // a filing is for the whole source
      { what: tagItem(billing), ...onSource(foreign.id, 'another source') }, // a passage of another source
      { what: tagItem(billing), ...onSource(p1.id, 'not in this passage') },
      { what: tagItem(billing), ...onSource(p1.id, '') },
    ]);
    assert.deepEqual(result.stored.map(s => s.kind).sort(), ['filing', 'label', 'new_label']);
    assert.deepEqual(result.dropped, { duplicate: 1, unknown_ref: 2, bad_new_label: 3, not_allowed_here: 2, quote_not_found: 2 });
    // AI output is a candidate: nothing was created, filed or attached for good.
    assert.equal((await api.db.orm.select({ n: sql<number>`count(*)::int` }).from(label))[0]!.n, labelsBefore, 'no label was created');
    assert.equal((await api.db.orm.select().from(sourceProject).where(eq(sourceProject.sourceId, sourceId))).length, 0, 'the source is not filed');

    const page = await list(`sourceId=${sourceId}`);
    assert.equal(page.total, 3);
    const byKind = new Map(page.items.map(i => [i.kind, i]));
    const tag = byKind.get('label')!;
    assert.equal(tag.state, 'suggested');
    assert.equal(tag.target, 'passage');
    assert.equal(tag.label?.id, billing);
    assert.equal(tag.madeBy, 'ai');
    assert.equal(tag.madeByActorId, assistantId, 'the AI assistant actor suggested it');
    assert.equal(tag.requestedByActorId, ownerId, 'the person who asked');
    assert.equal(tag.decidedByActorId, null);
    assert.deepEqual(tag.ai, { provider: 'anthropic', model: 'test-model', previewId: null, resultId: null });
    assert.equal(tag.confidence, 0.9, 'the higher of the two stayed');
    assert.equal(tag.evidence?.quote, 'new region');
    assert.equal(tag.passageSha256, p1.normalisedSha256);
    assert.deepEqual([tag.startChar, tag.endChar, tag.revisionId], [p1.startChar, p1.endChar, p1.revisionId]);
    const fresh = byKind.get('new_label')!;
    assert.deepEqual(fresh.newLabel, { kind: 'tag', name: 'Region moves', mentionType: null });
    assert.equal(fresh.label, null);
    assert.equal(fresh.confidence, 1);
    assert.equal(fresh.target, 'source');
    assert.equal(fresh.evidence?.quote, 'moved the billing queue');
    assert.deepEqual(byKind.get('filing')!.filing, { projectId, folderId: null, path: [projectName], neverSend: false });
    assert.ok(page.items.every(i => SuggestionView.safeParse(i).success));

    // Storing the same answer again stores nothing: each one is already there.
    const again = await store(sourceId, [
      { what: tagItem(billing), ...onPassage(p1.id, 'new region', 0.9) },
      { what: newTag('region MOVES'), ...onSource(p1.id, 'billing queue') },
      { what: { kind: 'filing', projectId }, ...onSource(p1.id, 'billing queue') },
    ]);
    assert.deepEqual(again, { stored: [], dropped: { already_there: 3 } });

    // The store's own audit event; and only an AI assistant actor can be the one who suggested.
    const audited = await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, 'suggestions.stored'), eq(auditEvent.targetId, sourceId)));
    assert.equal(audited.length, 2);
    await assert.rejects(
      suggestions.store(ctx, { sourceId, provider: 'anthropic', model: 'm', suggestedByActorId: ownerId, previewId: null, resultId: null, items: [] }),
      (e: any) => e.code === 'not_an_ai_assistant',
    );
  });

  test('more than 100 items: the rest are over_limit; bulk deciding up to 200, each on its own, in order', async () => {
    const sourceId = await newSource(['Bulk deciding probe paragraph with enough words.']);
    const p = await passageWith(sourceId, 'Bulk deciding');
    const items = Array.from({ length: 101 }, (_, i) => ({ what: newTag(unique(`Bulk tag ${i}`)), ...onSource(p.id, 'Bulk deciding') }));
    const result = await store(sourceId, items);
    assert.equal(result.stored.length, 100);
    assert.deepEqual(result.dropped, { over_limit: 1 });

    const waiting = await list(`sourceId=${sourceId}&limit=500`);
    assert.equal(waiting.total, 100);
    const firstPage = await list(`sourceId=${sourceId}&limit=30&offset=90`);
    assert.equal(firstPage.items.length, 10, 'limit and offset page through them');
    assert.equal(firstPage.total, 100);

    const decisions: SuggestionDecision[] = result.stored.map((s, i) => ({ kind: 'suggestion', id: s.id, state: i < 60 ? 'confirmed' : 'rejected' }));
    decisions.splice(30, 0, { kind: 'suggestion', id: newId(), state: 'confirmed' }); // gone: not_found, the others go on
    decisions.push({ kind: 'assignment', id: newId(), state: 'rejected' });
    const results = await decideAll(decisions);
    assert.equal(results.length, 102);
    assert.deepEqual(results.map(r => r.id), decisions.map(d => d.id), 'one result per decision, in order');
    assert.deepEqual(results[30], { kind: 'suggestion', id: decisions[30]!.id, outcome: 'not_possible', reason: 'not_found', suggestion: null, tightened: 0 });
    assert.equal(results.at(-1)!.reason, 'not_found');
    assert.equal(results.filter(r => r.outcome === 'confirmed').length, 60);
    assert.equal(results.filter(r => r.outcome === 'rejected').length, 40);
    for (const r of results.filter(r => r.outcome === 'confirmed')) {
      assert.equal(r.suggestion?.state, 'confirmed');
      assert.equal(r.suggestion?.decidedByActorId, ownerId);
      assert.ok(r.suggestion?.label, 'the new tag it led to');
      assert.ok(r.suggestion?.resultAssignmentId);
    }
    assert.equal((await list(`sourceId=${sourceId}`)).total, 0, 'nothing waits');
    assert.equal((await list(`sourceId=${sourceId}&state=rejected`)).total, 40);

    // Deciding the same way again changes nothing; the other way is no longer possible for a new label.
    const replay = await decideAll([
      { kind: 'suggestion', id: result.stored[0]!.id, state: 'confirmed' },
      { kind: 'suggestion', id: result.stored[99]!.id, state: 'confirmed' },
    ]);
    assert.deepEqual(replay.map(r => [r.outcome, r.reason]), [['unchanged', null], ['not_possible', 'suggestion_decided']]);

    // At most 200 decisions in one request; at least one.
    const many = Array.from({ length: 201 }, () => ({ kind: 'suggestion', id: newId(), state: 'rejected' }));
    assert.equal((await owner.post('/v1/suggestions/decide', { decisions: many })).status, 400);
    assert.equal((await owner.post('/v1/suggestions/decide', { decisions: [] })).status, 400);
    const atMost = await decideAll(many.slice(0, 200) as SuggestionDecision[]);
    assert.equal(atMost.length, 200);
    assert.ok(atMost.every(r => r.outcome === 'not_possible' && r.reason === 'not_found'));
  });

  // ----- deciding one by one -----------------------------------------------------------------------

  test('confirming a new tag creates it as the confirming person, with the AI assistant kept as the one who suggested it', async () => {
    const sourceId = await newSource(['Latency on the checkout path doubled after the cache change.']);
    const p = await passageWith(sourceId, 'Latency');
    const name = unique('Checkout latency');
    const { id } = only(await store(sourceId, [{ what: newTag(name), ...onPassage(p.id, 'checkout path', 0.7) }]));

    const r = await owner.patch(`/v1/suggestions/${id}`, { state: 'confirmed' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const view = SuggestionView.parse(r.body);
    assert.equal(view.kind, 'new_label');
    assert.equal(view.state, 'confirmed');
    assert.equal(view.decidedByActorId, ownerId);
    assert.equal(view.madeByActorId, assistantId);
    assert.equal(view.requestedByActorId, ownerId);
    assert.equal(view.label?.name, name);
    assert.equal(view.label?.kind, 'tag');

    const created = (await api.db.orm.select().from(label).where(eq(label.id, view.label!.id)))[0]!;
    assert.equal(created.createdByActorId, ownerId, 'the person who confirmed created the label');
    const audit = (await api.db.orm.select().from(auditEvent).where(and(eq(auditEvent.action, 'label.created'), eq(auditEvent.targetId, created.id))))[0]!;
    assert.equal(audit.actorId, ownerId);
    assert.equal(audit.details.cause, 'ai_suggestion');
    assert.equal(audit.details.suggestionId, id);

    const assignment = (await assignmentRow(view.resultAssignmentId!))!;
    assert.equal(assignment.state, 'confirmed');
    assert.equal(assignment.madeBy, 'ai', 'attribution stays with the AI');
    assert.equal(assignment.madeByActorId, assistantId);
    assert.equal(assignment.requestedByActorId, ownerId);
    assert.equal(assignment.decidedByActorId, ownerId, 'approval is the person’s');
    assert.equal(assignment.target, 'passage');
    assert.equal(assignment.passageSha256, p.normalisedSha256);
    assert.equal(assignment.aiProvider, 'anthropic');
    assert.equal(assignment.confidence, 0.7);
    assert.equal(assignment.evidenceRevisionId, p.revisionId);

    // The same way again: unchanged. The other way: decided once.
    assert.equal((await owner.patch(`/v1/suggestions/${id}`, { state: 'confirmed' })).status, 200);
    const other = await owner.patch(`/v1/suggestions/${id}`, { state: 'rejected' });
    assert.equal(other.status, 409);
    assert.equal(other.body.error, 'suggestion_decided');
    assert.equal((await owner.patch(`/v1/suggestions/${newId()}`, { state: 'rejected' })).status, 404);
    assert.equal((await owner.patch(`/v1/suggestions/${id}`, { state: 'suggested' })).status, 400);

    // A new mention keeps its type; one whose name exists by the time it is confirmed uses that label.
    const mentionName = unique('Acme Corp');
    const mention = only(await store(sourceId, [{
      what: { kind: 'new_label', labelKind: 'mention', name: mentionName, mentionType: 'organisation' }, ...onSource(p.id, 'checkout'),
    }]));
    const byHand = await newLabel('mention', mentionName.toUpperCase(), { mentionType: 'organisation' });
    const confirmed = SuggestionView.parse((await owner.patch(`/v1/suggestions/${mention.id}`, { state: 'confirmed' })).body);
    assert.equal(confirmed.label?.id, byHand, 'the label that exists by then is used, not a second one');
    assert.equal((await assignmentRow(confirmed.resultAssignmentId!))!.labelId, byHand);
  });

  test('a label suggestion is decided as an assignment; a filing files the source through the one filing path', async () => {
    const sourceId = await newSource(['The search index is rebuilt every night.']);
    const p = await passageWith(sourceId, 'search index');
    const search = await newLabel('tag', unique('Search'));
    const projectId = await newProject(unique('Search work'));
    const folder = await owner.post('/v1/folders', { projectId, name: 'Nightly jobs' });
    assert.equal(folder.status, 201, JSON.stringify(folder.body));
    const stored = await store(sourceId, [
      { what: tagItem(search), ...onSource(p.id, 'search index') },
      { what: { kind: 'filing', folderId: folder.body.id }, ...onSource(p.id, 'every night') },
    ]);
    const assignmentId = stored.stored.find(s => s.kind === 'label')!.id;
    const filingId = stored.stored.find(s => s.kind === 'filing')!.id;
    const listed = await list(`sourceId=${sourceId}&kind=filing`);
    assert.deepEqual(listed.items[0]!.filing?.path.slice(1), ['Nightly jobs']);
    assert.equal((await list(`folderId=${folder.body.id}`)).total, 1, 'a filing into the folder is listed under it');
    assert.equal((await list(`labelId=${search}`)).total, 1);

    const decided = await owner.patch(`/v1/assignments/${assignmentId}`, { state: 'confirmed' });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    const row = (await assignmentRow(assignmentId))!;
    assert.deepEqual([row.state, row.madeBy, row.madeByActorId, row.decidedByActorId], ['confirmed', 'ai', assistantId, ownerId]);

    const filed = SuggestionView.parse((await owner.patch(`/v1/suggestions/${filingId}`, { state: 'confirmed' })).body);
    assert.equal(filed.state, 'confirmed');
    assert.equal((await api.db.orm.select().from(folderSource).where(eq(folderSource.sourceId, sourceId))).length, 1, 'filed in the folder');
    const homes = await api.db.orm.select().from(sourceProject).where(eq(sourceProject.sourceId, sourceId));
    assert.deepEqual(homes.map(h => [h.projectId, h.isHome]), [[projectId, true]], 'and in its project, which became its home');
    assert.equal((await list(`projectId=${projectId}&state=confirmed`)).total, 2, 'both are listed under the project now');
  });

  test('a filing into a never-send project tightens the source; in AI context its suggestions are withheld and counted', async () => {
    const sourceId = await newSource(['Customer contracts are renewed in March.']);
    const p = await passageWith(sourceId, 'contracts');
    const secret = await newProject(unique('Contracts (never send)'), true);
    const contracts = await newLabel('tag', unique('Contracts'));
    const stored = await store(sourceId, [
      { what: { kind: 'filing', projectId: secret }, ...onSource(p.id, 'renewed in March') },
      { what: tagItem(contracts), ...onSource(p.id, 'Customer contracts') },
    ]);
    const filing = stored.stored.find(s => s.kind === 'filing')!;
    const waiting = (await list(`sourceId=${sourceId}`)).items.find(i => i.kind === 'filing')!;
    assert.equal(waiting.filing?.neverSend, true, 'the screen can say confirming it marks the source never send');

    const aiBefore = await list(`sourceId=${sourceId}`, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(aiBefore.total, 2);
    assert.equal(aiBefore.headers.get(WITHHELD_HEADER), '0');

    const [result] = await decideAll([{ kind: 'suggestion', id: filing.id, state: 'confirmed' }]);
    assert.equal(result!.outcome, 'confirmed');
    assert.equal(result!.tightened, 1);
    assert.equal(SourceDetail.parse((await owner.get(`/v1/sources/${sourceId}`)).body).aiAllowed, false, 'never-send is inherited');

    const aiAfter = await list(`sourceId=${sourceId}&state=suggested`, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(aiAfter.total, 0, 'the waiting label on a never-send source is left out in AI context');
    assert.equal(aiAfter.headers.get(WITHHELD_HEADER), '1');
    assert.equal((await list(`sourceId=${sourceId}`)).total, 1, 'and still listed outside it');
  });

  test('no longer possible: a label archived since, a project archived since', async () => {
    const sourceId = await newSource(['Old reporting dashboards will be retired.']);
    const p = await passageWith(sourceId, 'dashboards');
    const old = await newLabel('tag', unique('Dashboards'));
    const projectId = await newProject(unique('Reporting'));
    const stored = await store(sourceId, [
      { what: tagItem(old), ...onSource(p.id, 'dashboards') },
      { what: { kind: 'filing', projectId }, ...onSource(p.id, 'retired') },
    ]);
    const assignmentId = stored.stored.find(s => s.kind === 'label')!.id;
    const filingId = stored.stored.find(s => s.kind === 'filing')!.id;
    assert.equal((await owner.patch(`/v1/labels/${old}`, { archived: true })).status, 200);
    assert.equal((await owner.patch(`/v1/projects/${projectId}`, { archived: true })).status, 200);
    const results = await decideAll([
      { kind: 'assignment', id: assignmentId, state: 'confirmed' },
      { kind: 'suggestion', id: filingId, state: 'confirmed' },
    ]);
    assert.deepEqual(results.map(r => [r.outcome, r.reason]), [['not_possible', 'label_archived'], ['not_possible', 'project_archived']]);
    assert.equal((await owner.patch(`/v1/suggestions/${filingId}`, { state: 'confirmed' })).body.error, 'project_archived');
    // Rejecting stays possible.
    const rejected = await decideAll([
      { kind: 'assignment', id: assignmentId, state: 'rejected' },
      { kind: 'suggestion', id: filingId, state: 'rejected' },
    ]);
    assert.deepEqual(rejected.map(r => r.outcome), ['rejected', 'rejected']);
    // And an archived label or project is never suggested.
    const later = await store(sourceId, [
      { what: tagItem(old), ...onPassage(p.id, 'dashboards') },
      { what: { kind: 'filing', projectId }, ...onSource(p.id, 'retired') },
    ]);
    assert.deepEqual(later.dropped, { unknown_ref: 2 });
  });

  // ----- never coming back -------------------------------------------------------------------------

  test('a rejected label never comes back: the same source, the same passage text in a new revision', async () => {
    const paragraphs = ['The queue workers restart every hour.', 'Nobody owns the alert routing.'];
    const sourceId = await newSource(paragraphs, unique('No return'));
    const queue = await newLabel('tag', unique('Queues'));
    const p = await passageWith(sourceId, 'queue workers');
    const first = await store(sourceId, [
      { what: tagItem(queue), ...onSource(p.id, 'queue workers') },
      { what: tagItem(queue), ...onPassage(p.id, 'restart every hour') },
    ]);
    assert.equal(first.stored.length, 2);
    await decideAll(first.stored.map(s => ({ kind: 'assignment', id: s.id, state: 'rejected' })));

    // The same answer again (a rerun): nothing comes back.
    const rerun = await store(sourceId, [
      { what: tagItem(queue), ...onSource(p.id, 'queue workers', 0.99) },
      { what: tagItem(queue), ...onPassage(p.id, 'every hour', 0.99) },
    ]);
    assert.deepEqual(rerun, { stored: [], dropped: { rejected_before: 2 } });

    // A new revision moves the passage (other offsets, other revision) but keeps its text: still never.
    const content = `${unique('No return v2')}\n\nA new opening paragraph pushes everything down.\n\n${paragraphs.join('\n\n')}\n`;
    const revised = await owner.post(`/v1/sources/${sourceId}/revisions`, { content });
    assert.equal(revised.status, 201, JSON.stringify(revised.body));
    const moved = await passageWith(sourceId, 'queue workers');
    assert.notEqual(moved.revisionId, p.revisionId);
    assert.notEqual(moved.startChar, p.startChar);
    assert.equal(moved.normalisedSha256, p.normalisedSha256);
    const afterRevision = await store(sourceId, [{ what: tagItem(queue), ...onPassage(moved.id, 'queue workers') }]);
    assert.deepEqual(afterRevision.dropped, { rejected_before: 1 });
    // Another passage of the source, or the same label elsewhere, is a different suggestion.
    const other = await passageWith(sourceId, 'alert routing');
    assert.equal((await store(sourceId, [{ what: tagItem(queue), ...onPassage(other.id, 'alert routing') }])).stored.length, 1);
    // A person can still attach it by hand.
    const byHand = await owner.post('/v1/assignments', { labelId: queue, target: { sourceId } });
    assert.ok(byHand.status === 200 || byHand.status === 201, JSON.stringify(byHand.body));
  });

  test('a rejected new label never comes back: by name before it exists, by a synonym, and once it exists', async () => {
    const sourceId = await newSource(['The latency budget for search is 200 ms.']);
    const p = await passageWith(sourceId, 'latency budget');
    const name = unique('Latency budget');
    const { id } = only(await store(sourceId, [{ what: newTag(name), ...onSource(p.id, 'latency budget') }]));
    assert.equal((await owner.patch(`/v1/suggestions/${id}`, { state: 'rejected' })).status, 200);
    assert.equal((await suggestionRow(id))!.decidedByActorId, ownerId);
    assert.equal((await api.db.orm.select().from(label).where(sql`lower(${label.name}) = lower(${name})`)).length, 0, 'nothing was created');

    // The same name, any case: never again.
    assert.deepEqual((await store(sourceId, [{ what: newTag(name.toUpperCase()), ...onSource(p.id, 'search') }])).dropped, { rejected_before: 1 });
    // A person creates the tag by hand later: AI does not suggest it there, by id or by name.
    const made = await newLabel('tag', name.toLowerCase());
    const later = await store(sourceId, [
      { what: tagItem(made), ...onSource(p.id, 'latency budget') },
      { what: newTag(name), ...onSource(p.id, 'search') },
    ]);
    assert.deepEqual(later, { stored: [], dropped: { rejected_before: 1, duplicate: 1 } });
    // On a passage it is a different subject.
    assert.equal((await store(sourceId, [{ what: tagItem(made), ...onPassage(p.id, 'search') }])).stored.length, 1);

    // A name that is a synonym of an existing tag is a suggestion of that tag; rejected, it does not return by its name.
    const throughput = await newLabel('tag', unique('Throughput'), { synonyms: ['Requests per second'] });
    const viaSynonym = only(await store(sourceId, [{ what: newTag('requests PER second'), ...onSource(p.id, '200 ms') }]));
    assert.equal(viaSynonym.kind, 'label');
    assert.equal((await assignmentRow(viaSynonym.id))!.labelId, throughput);
    await decideAll([{ kind: 'assignment', id: viaSynonym.id, state: 'rejected' }]);
    assert.deepEqual((await store(sourceId, [{ what: newTag('Requests per second'), ...onSource(p.id, '200 ms') }])).dropped, { rejected_before: 1 });
  });

  test('across a merge and a promotion; on a merge, rejected beats suggested', async () => {
    const sourceId = await newSource(['Cloud spend went up by a third this quarter.']);
    const p = await passageWith(sourceId, 'Cloud spend');

    // Rejected on A; A merged into B: neither A's id nor B is suggested there again.
    const a = await newLabel('tag', unique('Infra cost'));
    const b = await newLabel('tag', unique('Cloud spend'));
    const onA = only(await store(sourceId, [{ what: tagItem(a), ...onSource(p.id, 'Cloud spend') }]));
    await decideAll([{ kind: 'assignment', id: onA.id, state: 'rejected' }]);
    assert.equal((await owner.post(`/v1/labels/${a}/merge`, { into: b })).status, 200);
    assert.deepEqual((await store(sourceId, [{ what: tagItem(a), ...onSource(p.id, 'Cloud spend') }])).dropped, { rejected_before: 1 });
    assert.deepEqual((await store(sourceId, [{ what: tagItem(b), ...onSource(p.id, 'Cloud spend') }])).dropped, { rejected_before: 1 });

    // Rejected on X, waiting on Y; X merged into Y: the rejection stays, the waiting one goes.
    const x = await newLabel('tag', unique('Spend'));
    const y = await newLabel('tag', unique('Costs'));
    const onX = only(await store(sourceId, [{ what: tagItem(x), ...onSource(p.id, 'went up') }]));
    await decideAll([{ kind: 'assignment', id: onX.id, state: 'rejected' }]);
    const onY = only(await store(sourceId, [{ what: tagItem(y), ...onSource(p.id, 'went up') }]));
    assert.equal((await owner.post(`/v1/labels/${x}/merge`, { into: y })).status, 200);
    const left = await api.db.orm.select().from(labelAssignment).where(and(eq(labelAssignment.labelId, y), eq(labelAssignment.sourceId, sourceId)));
    assert.deepEqual(left.map(r => [r.id, r.state]), [[onX.id, 'rejected']], 'rejected beats suggested');
    assert.equal(await assignmentRow(onY.id), undefined);
    assert.deepEqual((await store(sourceId, [{ what: tagItem(y), ...onSource(p.id, 'went up') }])).dropped, { rejected_before: 1 });
    // The other way round (waiting on the label merged away, rejected on the one kept) keeps the rejection too.
    const u = await newLabel('tag', unique('Quarterly'));
    const v = await newLabel('tag', unique('Per quarter'));
    const onV = only(await store(sourceId, [{ what: tagItem(v), ...onSource(p.id, 'this quarter') }]));
    await decideAll([{ kind: 'assignment', id: onV.id, state: 'rejected' }]);
    only(await store(sourceId, [{ what: tagItem(u), ...onSource(p.id, 'this quarter') }]));
    assert.equal((await owner.post(`/v1/labels/${u}/merge`, { into: v })).status, 200);
    const kept = await api.db.orm.select().from(labelAssignment).where(and(eq(labelAssignment.labelId, v), eq(labelAssignment.sourceId, sourceId)));
    assert.deepEqual(kept.map(r => [r.id, r.state]), [[onV.id, 'rejected']]);

    // A new tag rejected by name; a person then makes that tag and promotes it to a topic: still never suggested there.
    const name = unique('Data residency');
    const fresh = only(await store(sourceId, [{ what: newTag(name), ...onSource(p.id, 'this quarter') }]));
    await decideAll([{ kind: 'suggestion', id: fresh.id, state: 'rejected' }]);
    const tag = await newLabel('tag', name);
    assert.equal((await owner.patch(`/v1/labels/${tag}`, { kind: 'topic' })).status, 200);
    assert.deepEqual((await store(sourceId, [
      { what: tagItem(tag), ...onSource(p.id, 'Cloud spend') },
      { what: newTag(name.toLowerCase()), ...onPassage(p.id, 'Cloud spend') },
    ])).dropped, { rejected_before: 1 }, 'the topic, by id; on the passage it is another subject');
    // And a rejected tag promoted afterwards: the same id, never again.
    const promoted = await newLabel('tag', unique('Budget'));
    const onPromoted = only(await store(sourceId, [{ what: tagItem(promoted), ...onSource(p.id, 'a third') }]));
    await decideAll([{ kind: 'assignment', id: onPromoted.id, state: 'rejected' }]);
    assert.equal((await owner.patch(`/v1/labels/${promoted}`, { kind: 'topic' })).status, 200);
    assert.deepEqual((await store(sourceId, [{ what: tagItem(promoted), ...onSource(p.id, 'a third') }])).dropped, { rejected_before: 1 });
  });

  test('taking off a confirmed AI label marks it rejected; taking off that rejection lets it be suggested again', async () => {
    const sourceId = await newSource(['The mobile app ships every two weeks.']);
    const p = await passageWith(sourceId, 'mobile app');
    const mobile = await newLabel('tag', unique('Mobile'));
    const { id } = only(await store(sourceId, [{ what: tagItem(mobile), ...onSource(p.id, 'mobile app') }]));
    assert.equal((await owner.patch(`/v1/assignments/${id}`, { state: 'confirmed' })).status, 200);

    assert.equal((await owner.del(`/v1/assignments/${id}`)).status, 204);
    const row = (await assignmentRow(id))!;
    assert.equal(row.state, 'rejected', 'kept as a rejection');
    assert.equal(row.decidedByActorId, ownerId);
    assert.equal(row.madeByActorId, assistantId);
    assert.deepEqual((await store(sourceId, [{ what: tagItem(mobile), ...onSource(p.id, 'mobile app') }])).dropped, { rejected_before: 1 });

    assert.equal((await owner.del(`/v1/assignments/${id}`)).status, 204);
    assert.equal(await assignmentRow(id), undefined, 'a rejection taken off is removed');
    assert.equal((await store(sourceId, [{ what: tagItem(mobile), ...onSource(p.id, 'mobile app') }])).stored.length, 1);

    // A label a person attached is taken off as before.
    const manual = await newLabel('tag', unique('Manual'));
    const attached = await owner.post('/v1/assignments', { labelId: manual, target: { sourceId } });
    assert.equal(attached.status, 201, JSON.stringify(attached.body));
    assert.equal((await owner.del(`/v1/assignments/${attached.body.id}`)).status, 204);
    assert.equal(await assignmentRow(attached.body.id), undefined);
  });

  // ----- who may decide ----------------------------------------------------------------------------

  test('who may decide: an approver may (and creates the label as themself); a viewer and an owner token may only read', async () => {
    const sourceId = await newSource(['The design review happens on Thursdays.']);
    const p = await passageWith(sourceId, 'design review');
    const reviews = await newLabel('tag', unique('Reviews'));
    const name = unique('Design review');
    const stored = await store(sourceId, [
      { what: tagItem(reviews), ...onSource(p.id, 'design review') },
      { what: newTag(name), ...onSource(p.id, 'Thursdays') },
    ]);
    const assignmentId = stored.stored.find(s => s.kind === 'label')!.id;
    const suggestionId = stored.stored.find(s => s.kind === 'new_label')!.id;

    const viewer = await join('viewer');
    const minted = await owner.post('/v1/tokens', { name: unique('Organise token'), scopes: ['propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret });
    for (const [who, code] of [[viewer.browser, 'role_not_allowed'], [token, 'authority_required']] as const) {
      assert.equal((await list(`sourceId=${sourceId}`, {}, who)).total, 2, 'reading is allowed');
      const bulk = await who.post('/v1/suggestions/decide', { decisions: [{ kind: 'assignment', id: assignmentId, state: 'confirmed' }] });
      assert.equal(bulk.status, 403);
      assert.equal(bulk.body.error, code);
      const one = await who.patch(`/v1/suggestions/${suggestionId}`, { state: 'confirmed' });
      assert.equal(one.status, 403);
      assert.equal(one.body.error, code);
      assert.equal((await who.patch(`/v1/assignments/${assignmentId}`, { state: 'confirmed' })).status, 403);
    }
    assert.equal((await assignmentRow(assignmentId))!.state, 'suggested');
    assert.equal((await suggestionRow(suggestionId))!.state, 'suggested');

    const approver = await join('approver');
    const results = await decideAll([
      { kind: 'assignment', id: assignmentId, state: 'confirmed' },
      { kind: 'suggestion', id: suggestionId, state: 'confirmed' },
    ], approver.browser);
    assert.deepEqual(results.map(r => r.outcome), ['confirmed', 'confirmed']);
    assert.equal(results[0]!.suggestion?.decidedByActorId, approver.actorId);
    const created = (await api.db.orm.select().from(label).where(eq(label.id, results[1]!.suggestion!.label!.id)))[0]!;
    assert.equal(created.createdByActorId, approver.actorId, 'the confirming approver created it');
    assert.equal((await assignmentRow(results[1]!.suggestion!.resultAssignmentId!))!.madeByActorId, assistantId);
  });

  // ----- deletion ----------------------------------------------------------------------------------

  test('deleting a source removes its suggestions; deleting a folder removes the filings into it', async () => {
    const sourceId = await newSource(['Everything about this source goes when it is deleted.']);
    const p = await passageWith(sourceId, 'Everything');
    const tag = await newLabel('tag', unique('Doomed'));
    const projectId = await newProject(unique('Doomed project'));
    const stored = await store(sourceId, [
      { what: tagItem(tag), ...onPassage(p.id, 'Everything') },
      { what: newTag(unique('Doomed new')), ...onSource(p.id, 'deleted') },
      { what: { kind: 'filing', projectId }, ...onSource(p.id, 'source') },
    ]);
    assert.equal(stored.stored.length, 3);
    assert.equal((await owner.del(`/v1/sources/${sourceId}`, {})).status, 204);
    assert.equal((await api.db.orm.select().from(organiseSuggestion).where(eq(organiseSuggestion.sourceId, sourceId))).length, 0);
    assert.equal((await api.db.orm.select().from(labelAssignment).where(eq(labelAssignment.sourceId, sourceId))).length, 0);
    const results = await decideAll(stored.stored.map(s => ({ kind: s.kind === 'label' ? 'assignment' : 'suggestion', id: s.id, state: 'confirmed' })));
    assert.ok(results.every(r => r.outcome === 'not_possible' && r.reason === 'not_found'));

    const kept = await newSource(['This source stays; only its folder goes.']);
    const keptPassage = await passageWith(kept, 'This source stays');
    const folder = await owner.post('/v1/folders', { projectId, name: 'Short-lived' });
    assert.equal(folder.status, 201, JSON.stringify(folder.body));
    const filing = only(await store(kept, [{ what: { kind: 'filing', folderId: folder.body.id }, ...onSource(keptPassage.id, 'stays') }]));
    assert.equal((await owner.del(`/v1/folders/${folder.body.id}`)).status, 204);
    assert.equal(await suggestionRow(filing.id), undefined);
    assert.equal((await owner.patch(`/v1/suggestions/${filing.id}`, { state: 'confirmed' })).status, 404);
  });
});
