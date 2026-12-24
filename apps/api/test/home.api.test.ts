// `GET /v1/home` (owner's page budget, 21 Dec 2026): Home's lists in one call, through the real HTTP API with sign-in on
// a fresh, migrated database. Each part is what its own read answers; of the current decisions only the count, the
// stale ones and those of the changed records shown; the previous visit is the one the page's visit call answers,
// whether that call came first or not.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, ChangeView, ChatView, CurrentDecision, HomeResponse, SourceView, VisitResponse } from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

describe('Home in one call (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const home = async (query = '') => {
    const r = await owner.get(`/v1/home${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return HomeResponse.parse(r.body);
  };

  test('each part as its own read answers it; only the decisions Home shows', async () => {
    const tag = nonce().slice(0, 6);
    const sources: SourceView[] = [];
    const records: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await owner.post('/v1/sources', { kind: 'paste', title: `H${i} ${tag}`, content: `H${i}\nWe decided to keep one queue ${i}.\n` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      sources.push(SourceView.parse(r.body));
    }
    // Two confirmed decisions and a candidate.
    for (const [i, confirm] of [[0, true], [1, true], [2, false]] as const) {
      const s = sources[i]!;
      const text = `H${i}\nWe decided to keep one queue ${i}.\n`;
      const made = await owner.post('/v1/records', {
        kind: 'decision', title: `Decision ${i} ${tag}`, statementMode: 'quoted', statedRole: 'owner',
        evidence: [{ sourceId: s.id, ...span(text, `keep one queue ${i}`), role: 'primary' }],
      });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      if (confirm) assert.equal((await owner.post(`/v1/records/${made.body.id}/confirm`, {})).status, 200);
      records.push(made.body.id);
    }
    // The person opened a confirmed decision, the candidate and the oldest source (not among the two files listed).
    for (const opened of [{ kind: 'source', id: sources[0]!.id }, { kind: 'record', id: records[0] }, { kind: 'record', id: records[2] }]) {
      assert.equal((await owner.post('/v1/me/visit', { opened })).status, 200);
    }
    const chat = await owner.post('/v1/chats', { message: `Where is the queue ${tag}?`, scope: { kind: 'workspace' } });
    assert.equal(chat.status, 201, JSON.stringify(chat.body));

    const got = await home('?sourcesLimit=2&changesLimit=10&chatsLimit=5&staleLimit=1&changedShown=1');
    assert.deepEqual(got.browse, (await owner.get('/v1/browse?limit=2')).body);
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const changes = ChangeView.array().parse((await owner.get(`/v1/changes?since=${encodeURIComponent(weekAgo)}&limit=10`)).body);
    const seen = new Set<string>();
    const perRecord = changes.filter(c => (seen.has(c.record.id) ? false : (seen.add(c.record.id), true)));
    assert.deepEqual(got.changed.latest.map(c => [c.record.id, c.versionNo]), perRecord.slice(0, 1).map(c => [c.record.id, c.versionNo]));
    assert.equal(got.changed.records, perRecord.length);
    assert.equal(got.changed.decisions, perRecord.filter(c => c.record.kind === 'decision').length);
    assert.deepEqual(got.chats, ChatView.array().parse((await owner.get('/v1/chats?mine=1&order=last_used&limit=5')).body));
    // "Where you stopped": what was opened, with how far, and the person's own work, as their own reads answer them.
    assert.deepEqual(got.opened, (await owner.get('/v1/me/recent?limit=10&extent=true')).body);
    const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
    assert.deepEqual(got.work?.map(c => [c.record.id, c.versionNo]),
      ChangeView.array().parse((await owner.get(`/v1/changes?since=${encodeURIComponent(monthAgo)}&mine=1&limit=20`)).body).map(c => [c.record.id, c.versionNo]));
    assert.deepEqual(got.openedRecords.decided.map(d => d.record.id), [records[0]]);
    assert.deepEqual(got.openedRecords.waiting.map(r => r.id), [records[2]]);
    assert.deepEqual(got.importBatches, (await owner.get('/v1/import-batches')).body);
    assert.equal(got.aiStatus, null, 'AI is off here');
    assert.equal(got.suggestionsWaiting, (await owner.get('/v1/suggestions?limit=1')).body.total);

    const current = CurrentDecision.array().parse((await owner.get('/v1/decisions/current')).body);
    assert.equal(got.decisions.total, current.length);
    assert.ok(got.decisions.stale.length <= 1);
    assert.ok(got.decisions.forChanges.length <= 1);
    const firstChanged = got.changed.latest[0]?.record.id;
    assert.deepEqual(got.decisions.forChanges, current.filter(d => d.record.id === firstChanged));
    // A chat whose source is not among the two files listed: where it is filed comes with it.
    const listed = new Set(got.browse.items.map(i => i.source.id));
    // A chat, or a source opened, that is not among the two files listed: where it is filed comes with it.
    const expected = [...new Set([...got.chats.map(c => c.id), sources[0]!.id])].filter(id => !listed.has(id));
    assert.deepEqual(got.chatFilings.map(f => f.sourceId).sort(), expected.sort());
    assert.equal(typeof got.version, 'string');
  });

  test('the previous visit is the one this page\'s visit call answers, before or after it; no AI context; strict query', async () => {
    const before = (await home()).previousVisitAt;
    const visit = VisitResponse.parse((await owner.post('/v1/me/visit', {})).body);
    assert.equal(before, visit.previousVisitAt, 'read before the visit call: the same answer');
    assert.equal((await home()).previousVisitAt, visit.previousVisitAt, 'and after it');
    // An hour away: the next page starts a new visit, whose previous one ended when the person was last seen.
    const away = new Date(Date.now() - 60 * 60_000).toISOString();
    await api.db.orm.execute(sql`UPDATE person_setting SET value = value || jsonb_build_object('lastSeenAt', ${away}::text) WHERE key = 'visit'`);
    const early = (await home()).previousVisitAt;
    assert.equal(early, away, 'before the visit call: the new visit is foreseen');
    assert.equal(VisitResponse.parse((await owner.post('/v1/me/visit', {})).body).previousVisitAt, away, 'and the visit call agrees');
    assert.equal((await home()).previousVisitAt, away, 'and after it');

    assert.equal((await owner.get('/v1/home', { [AI_CONTEXT_HEADER]: '1' })).status, 409);
    assert.equal((await owner.get('/v1/home?other=1')).status, 400);
    assert.equal((await owner.get('/v1/home?sourcesLimit=51')).status, 400);
    assert.equal((await session(api.base).get('/v1/home')).status, 401);
  });
});
