// The details of Start, the current picture and the decision page that need the API (ADR-0015 §3), through the real
// HTTP API on a fresh, migrated database: "since your last visit" (POST /v1/me/visit), the picture "as it was on" a
// date (GET /v1/decisions/current?asOf=, GET /v1/questions/open?asOf=), the picture by area (CurrentDecision.filedIn),
// and "Do your AI tools know?" (GET /v1/records/:id/known-by). Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, CurrentDecision, PersonSettings, RecordDetail, RecordKnownBy, RecordSummary, SourceView, VisitResponse, WithheldRecord,
} from '@poii/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { personSetting } from '../src/db/schema/index.js';
import { DAY, fromNow, session, startApiWith, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

const MINUTE = 60_000;

describe('picture, visits and what AI tools know (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi;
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

  async function newSource(title: string, content: string, aiAllowed = true) {
    const r = await owner.post('/v1/sources', { kind: 'paste', title, content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  }
  async function propose(source: SourceView, content: string, needle: string, body: Record<string, unknown>) {
    const r = await owner.post('/v1/records', {
      statementMode: 'quoted', statedRole: 'owner', ...body, evidence: [{ sourceId: source.id, ...span(content, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }
  async function confirm(id: string) {
    const r = await owner.post(`/v1/records/${id}/confirm`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }
  async function decisions(query = '', headers?: Record<string, string>) {
    const r = await owner.get(`/v1/decisions/current${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as unknown[];
  }
  async function openQuestions(query = '', headers?: Record<string, string>) {
    const r = await owner.get(`/v1/questions/open${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as unknown[];
  }
  async function knownBy(id: string, who: Browserish = owner) {
    const r = await who.get(`/v1/records/${id}/known-by`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RecordKnownBy.parse(r.body);
  }
  /** The last moment a record's history holds, so `asOf` can name the instant just after a step. */
  const lastChange = (r: RecordDetail) => r.versions[r.versions.length - 1]!.changedAt;
  const asOf = (at: string) => `?asOf=${encodeURIComponent(at)}`;

  test('visits: the first has no previous visit; calls within one visit keep it; after a gap a new one remembers when the last ended', async () => {
    const first = VisitResponse.parse((await owner.post('/v1/me/visit', {})).body);
    assert.equal(first.previousVisitAt, null);
    const again = await owner.post('/v1/me/visit', {});
    assert.equal(again.status, 200);
    assert.deepEqual(VisitResponse.parse(again.body), { visitStartedAt: first.visitStartedAt, previousVisitAt: null }, 'the same visit');

    // The person was last seen two hours ago: the next call starts a new visit.
    const twoHoursAgo = new Date(Date.now() - 120 * MINUTE).toISOString();
    await api.db.orm.update(personSetting)
      .set({ value: sql`jsonb_set(${personSetting.value}, '{lastSeenAt}', to_jsonb(${twoHoursAgo}::text))` })
      .where(and(eq(personSetting.key, 'visit')));
    const next = VisitResponse.parse((await owner.post('/v1/me/visit', {})).body);
    assert.equal(next.previousVisitAt, twoHoursAgo);
    assert.ok(Date.parse(next.visitStartedAt) > Date.parse(first.visitStartedAt));
    const within = VisitResponse.parse((await owner.post('/v1/me/visit', {})).body);
    assert.deepEqual(within, next, 'later calls of the new visit give the same answer');

    // Visits are not settings.
    assert.deepEqual(PersonSettings.parse((await owner.get('/v1/me/settings')).body), { openingScreen: 'start' });
    await owner.patch('/v1/me/settings', { visit: { lastSeenAt: twoHoursAgo } });
    assert.deepEqual(VisitResponse.parse((await owner.post('/v1/me/visit', {})).body), next, 'settings cannot set a visit');
  });

  test('as it was on: a replaced decision counts until its replacement is confirmed, with its title and stage as they were then', async () => {
    const tag = nonce();
    const content = `Hosting ${tag}\nWe deploy to the Hetzner box.\nWe move to two boxes next year.\nShould staging get its own box?\n`;
    const src = await newSource(`Hosting ${tag}`, content);
    const before = new Date().toISOString();
    const a = await confirm((await propose(src, content, 'We deploy to the Hetzner box.', {
      kind: 'decision', title: `One box ${tag}`, lifecycleStatus: 'decided',
    })).id);
    const afterA = lastChange(a);
    const built = await owner.post(`/v1/records/${a.id}/status`, { lifecycleStatus: 'implemented' });
    assert.equal(built.status, 200, JSON.stringify(built.body));
    const successor = await owner.post(`/v1/records/${a.id}/supersede`, {
      kind: 'decision', title: `Two boxes ${tag}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: src.id, ...span(content, 'We move to two boxes next year.') }],
    });
    assert.equal(successor.status, 201, JSON.stringify(successor.body));
    const proposedB = RecordDetail.parse(successor.body);
    const whileProposed = lastChange(proposedB);
    const b = await confirm(proposedB.id);

    const ids = (list: unknown[]) => list.map(d => CurrentDecision.parse(d).record.id).filter(id => [a.id, b.id].includes(id));
    assert.deepEqual(ids(await decisions()), [b.id], 'now: only the replacement');
    assert.deepEqual(ids(await decisions(asOf(before))), [], 'before either existed');
    const then = (await decisions(asOf(afterA))).map(d => CurrentDecision.parse(d)).filter(d => d.record.id === a.id);
    assert.equal(then.length, 1, 'right after its confirmation, the first decision counts');
    assert.equal(then[0]!.record.lifecycleStatus, 'decided', 'its stage as it was then, not "implemented" as now');
    assert.equal(then[0]!.approval.approvedAt <= afterA, true);
    const pending = (await decisions(asOf(whileProposed))).map(d => CurrentDecision.parse(d)).find(d => d.record.id === a.id);
    assert.ok(pending, 'a replacement waiting for confirmation does not replace it yet');
    assert.equal(pending.record.lifecycleStatus, 'implemented');
    assert.equal(pending.record.supersededByRecordId, b.id);
    assert.equal(pending.record.supersededByReviewState, 'candidate', 'its successor as it stood then');
    assert.equal((await owner.get('/v1/decisions/current?asOf=yesterday')).status, 400);

    // Questions as they stood: open while suggested, gone once rejected.
    const q = await propose(src, content, 'Should staging get its own box?', { kind: 'question', title: `Own staging box ${tag}?` });
    const whileOpen = lastChange(q);
    const qIds = (list: unknown[]) => list.map(r => RecordSummary.parse(r).id);
    assert.ok(qIds(await openQuestions()).includes(q.id), 'a suggested question is open');
    assert.equal((await owner.post(`/v1/records/${q.id}/reject`, { reason: 'Answered elsewhere' })).status, 200);
    assert.ok(!qIds(await openQuestions()).includes(q.id), 'a rejected question is not open');
    assert.ok(qIds(await openQuestions(asOf(whileOpen))).includes(q.id), 'but it was open then');
    assert.ok(!qIds(await openQuestions(asOf(before))).includes(q.id), 'and did not exist before');
  });

  test('areas: each decision says where the sources it quotes are filed, home project first, with the folder path', async () => {
    const tag = nonce();
    const content = `Spending ${tag}\nThe OpenAI cap is USD 30 a month.\nIs the cap per workspace?\n`;
    const src = await newSource(`Spending ${tag}`, content);
    const d = await confirm((await propose(src, content, 'The OpenAI cap is USD 30 a month.', { kind: 'decision', title: `Cap ${tag}` })).id);
    const find = async () => (await decisions()).map(x => CurrentDecision.parse(x)).find(x => x.record.id === d.id)!;
    assert.deepEqual((await find()).filedIn, [], 'filed nowhere yet');

    const project = (await owner.post('/v1/projects', { name: `POII ${tag}` })).body as { id: string };
    const other = (await owner.post('/v1/projects', { name: `Archive ${tag}` })).body as { id: string };
    const parent = (await owner.post('/v1/folders', { projectId: project.id, name: 'AI and spending' })).body as { id: string };
    const child = (await owner.post('/v1/folders', { projectId: project.id, name: 'Caps', parentFolderId: parent.id })).body as { id: string };
    assert.equal((await owner.post('/v1/filing', { sourceIds: [src.id], folderId: child.id })).status, 200);
    assert.equal((await owner.post('/v1/filing', { sourceIds: [src.id], projectId: other.id })).status, 200);
    assert.equal((await owner.post('/v1/filing', { sourceIds: [src.id], projectId: project.id, home: true })).status, 200);

    const places = (await find()).filedIn!;
    assert.deepEqual(places.map(p => [p.projectName, p.folderPath, p.home]), [
      [`POII ${tag}`, 'AI and spending › Caps', true],
      [`Archive ${tag}`, null, false],
    ]);
    assert.equal(places[0]!.folderId, child.id);

    // An area keeps what is filed there; filing is as it is now, also for a past moment.
    const q = await propose(src, content, 'Is the cap per workspace?', { kind: 'question', title: `Cap per workspace ${tag}?` });
    const elsewhere = (await owner.post('/v1/projects', { name: `Elsewhere ${tag}` })).body as { id: string };
    const decided = async (query: string) => (await decisions(query)).map(x => CurrentDecision.parse(x).record.id);
    const asked = async (query: string) => (await openQuestions(query)).map(x => RecordSummary.parse(x).id);
    assert.ok((await decided(`?projectId=${project.id}`)).includes(d.id), 'in its home project');
    assert.ok((await decided(`?projectId=${other.id}`)).includes(d.id), 'and in every project it is filed in');
    assert.ok(!(await decided(`?projectId=${elsewhere.id}`)).includes(d.id), 'not in a project it is not filed in');
    assert.ok((await decided(`?projectId=${project.id}&asOf=${encodeURIComponent(new Date().toISOString())}`)).includes(d.id));
    assert.ok((await asked(`?projectId=${project.id}`)).includes(q.id), 'an open question in the area');
    assert.deepEqual(await asked(`?projectId=${elsewhere.id}`), [], 'none elsewhere');
    assert.equal((await owner.get('/v1/decisions/current?projectId=nope')).status, 400);
  });

  test('known by: files for coding agents, packs for AI and live tokens, up to date or not as the decision changes', async () => {
    const tag = nonce();
    const content = `Delivery ${tag}\nEvery routine change deploys to staging.\nStaging deploys only on request.\nA note.\n`;
    const src = await newSource(`Delivery ${tag}`, content);
    const d = await confirm((await propose(src, content, 'Every routine change deploys to staging.', { kind: 'decision', title: `Auto deploy ${tag}` })).id);

    const none = await knownBy(d.id);
    assert.equal(none.counts, true);
    assert.equal(none.aiAllowed, true);
    assert.equal(none.agentFiles, null);

    assert.equal((await owner.post('/v1/exports/agent-instructions', {})).status, 201);
    const pack = await owner.post('/v1/exports/context-pack', { destination: 'ai', recordIds: [d.id], title: `For ChatGPT ${tag}` });
    assert.equal(pack.status, 201, JSON.stringify(pack.body));
    const fresh = await knownBy(d.id);
    assert.equal(fresh.agentFiles?.state, 'up_to_date');
    assert.deepEqual(fresh.packs.map(p => [p.title, p.state]), [[`For ChatGPT ${tag}`, 'up_to_date']]);

    // A change after both: they no longer know it as it is.
    assert.equal((await owner.post(`/v1/records/${d.id}/status`, { lifecycleStatus: 'implemented' })).status, 200);
    const changed = await knownBy(d.id);
    assert.equal(changed.agentFiles?.state, 'out_of_date');
    assert.equal(changed.packs[0]?.state, 'out_of_date');
    assert.ok(Date.parse(changed.lastChangedAt) > Date.parse(fresh.lastChangedAt));

    // A pack that did not take it says so; packs are listed newest first.
    assert.equal((await owner.post('/v1/exports/context-pack', { destination: 'ai', kinds: ['fact'] })).status, 201);
    assert.deepEqual((await knownBy(d.id)).packs.map(p => p.state), ['not_included', 'out_of_date']);

    // Replaced: the files still present it as current until they are made again, and then leave it out.
    const succ = await owner.post(`/v1/records/${d.id}/supersede`, {
      kind: 'decision', title: `On request ${tag}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: src.id, ...span(content, 'Staging deploys only on request.') }],
    });
    assert.equal(succ.status, 201, JSON.stringify(succ.body));
    await confirm(RecordDetail.parse(succ.body).id);
    const replaced = await knownBy(d.id);
    assert.equal(replaced.counts, false);
    assert.equal(replaced.agentFiles?.state, 'out_of_date');
    assert.equal((await owner.post('/v1/exports/agent-instructions', {})).status, 201);
    assert.equal((await knownBy(d.id)).agentFiles?.state, 'up_to_date', 'new files leave the replaced decision out');

    // A fact is never in the files for coding agents.
    const fact = await confirm((await propose(src, content, 'A note.', { kind: 'fact', title: `A note ${tag}` })).id);
    assert.equal((await knownBy(fact.id)).agentFiles?.state, 'not_included');

    // Tokens that work now read POII live; only someone who may manage tokens sees their names.
    const minted = await owner.post('/v1/tokens', { name: `Claude Code ${tag}`, scopes: ['read'], expiresAt: fromNow(30 * DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const live = await knownBy(d.id);
    assert.ok(live.liveReaders.some(r => r.name === `Claude Code ${tag}`));
    assert.equal(live.liveReaderCount, live.liveReaders.length);
    const viaToken = await fetch(`${api.base}/v1/records/${d.id}/known-by`, { headers: { authorization: `Bearer ${(minted.body as { secret: string }).secret}` } });
    assert.equal(viaToken.status, 200);
    const seenByToken = RecordKnownBy.parse(await viaToken.json());
    assert.deepEqual(seenByToken.liveReaders, [], 'a token sees no token names');
    assert.equal(seenByToken.liveReaderCount, live.liveReaderCount);
    assert.equal((await owner.get('/v1/records/00000000-0000-7000-8000-000000000000/known-by')).status, 404);
  });

  test('never-send: a decision quoting a never-send source is withheld from packs for AI and shown by title only in AI context', async () => {
    const tag = nonce();
    const content = `Private ${tag}\nThe partner rate is 1000 per minute.\n`;
    const src = await newSource(`Private ${tag}`, content, false);
    const d = await confirm((await propose(src, content, 'The partner rate is 1000 per minute.', { kind: 'decision', title: `Partner rate ${tag}` })).id);
    assert.equal((await owner.post('/v1/exports/context-pack', { destination: 'ai', recordIds: [d.id] })).status, 201);
    assert.equal((await owner.post('/v1/exports/agent-instructions', {})).status, 201);
    const known = await knownBy(d.id);
    assert.equal(known.aiAllowed, false);
    assert.equal(known.packs[0]?.state, 'withheld');
    assert.equal(known.agentFiles?.state, 'withheld');

    const inAi = (await decisions('', { [AI_CONTEXT_HEADER]: '1' })) as Array<{ contentWithheld?: boolean; record: { id: string } }>;
    const shown = inAi.find(x => x.record.id === d.id);
    assert.equal(shown?.contentWithheld, true, 'title and ids only');
    assert.equal((shown as { filedIn?: unknown }).filedIn, undefined);

    const q = await propose(src, content, 'The partner rate is 1000 per minute.', { kind: 'question', title: `Which rate ${tag}?` });
    const open = (await openQuestions('', { [AI_CONTEXT_HEADER]: '1' })).find(x => (x as { id: string }).id === q.id);
    assert.ok(WithheldRecord.safeParse(open).success, 'an open question from a never-send source is withheld in AI context');
  });
});
