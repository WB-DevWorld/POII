// Is this pack still current? (ADR-0027): what changed in the records since a pack was made. Off by default.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AgentInstructionsResponse, ContextPackResponse, MeResponse, PackCheckResponse, packCheckNotLookedAt, RecordDetail, SourceView } from '@poii/contracts';
import { config } from '../src/config.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const AI = { 'x-poii-ai-context': '1' };

test('the switch: off unless true', () => {
  const read = (env: Record<string, string>) => config({ DATABASE_URL: 'postgres://x', ...env }).packCheckEnabled;
  assert.deepEqual([read({}), read({ POII_PACK_CHECK_ENABLED: 'false' }), read({ POII_PACK_CHECK_ENABLED: 'true' })], [false, false, true]);
});

describe('is this pack still current (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let made = 0;

  before(async () => {
    fresh = await createFreshDatabase();
    on = await startApi(fresh.url, { POII_PACK_CHECK_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(on.base);
  });
  after(async () => {
    await on?.close();
    await off?.close();
    await fresh?.drop();
  });

  const ok = async <T>(reply: Promise<{ status: number; body: unknown }>, schema: { parse(value: unknown): T }): Promise<T> => {
    const r = await reply;
    assert.ok(r.status < 300, JSON.stringify(r.body));
    return schema.parse(r.body);
  };
  const newSource = (extra: object = {}) => {
    const content = `Line number ${++made} of the test.\n`;
    return ok(c.post('/v1/sources', { kind: 'paste', title: `Source ${made}`, content, ...extra }), SourceView).then(source => ({ source, content }));
  };
  const body = (from: { source: { id: string }; content: string }, title: string, kind = 'decision') => ({
    kind, title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: from.source.id, ...span(from.content, from.content.trim()) }],
  });
  async function confirmed(title: string, kind = 'decision') {
    const from = await newSource();
    const record = await ok(c.post('/v1/records', body(from, title, kind)), RecordDetail);
    await ok(c.post(`/v1/records/${record.id}/confirm`, {}), { parse: v => v });
    return { ...from, record };
  }
  const pack = async (request: object) => (await ok(c.post('/v1/exports/context-pack', request), ContextPackResponse)).exportRunId;
  const check = (id: string, query = '') => ok(c.get(`/v1/exports/${id}/still-current${query}`), PackCheckResponse);

  test('off: no route and no word of it in /v1/me; on: both', async () => {
    const id = await pack({});
    assert.equal((await client(off!.base).get(`/v1/exports/${id}/still-current`)).status, 404);
    assert.equal('packCheck' in ((await client(off!.base).get('/v1/me')).body as object), false);
    assert.equal((await ok(c.get('/v1/me'), MeResponse)).packCheck, true);
  });

  test('nothing changed: still current, and it says what it did not look at', async () => {
    const one = await confirmed('Stays as it is');
    const id = await pack({ recordIds: [one.record.id] });
    const answer = await check(id);
    assert.deepEqual(
      [answer.stillCurrent, answer.recordCount, answer.changedCount, answer.addedCount, answer.changed, answer.notLookedAt],
      [true, 1, 0, 0, [], [...packCheckNotLookedAt]],
    );
  });

  test('a confirmed replacement counts, one still waiting for review does not', async () => {
    const old = await confirmed('Paint the gate green');
    const id = await pack({ recordIds: [old.record.id] });
    const next = await ok(c.post(`/v1/records/${old.record.id}/supersede`, body(await newSource(), 'Paint the gate blue')), RecordDetail);
    assert.equal((await check(id)).stillCurrent, true);
    await ok(c.post(`/v1/records/${next.id}/confirm`, {}), { parse: v => v });
    const answer = await check(id);
    assert.deepEqual([answer.stillCurrent, answer.changedCount], [false, 1]);
    assert.deepEqual(answer.changed, [{ recordId: old.record.id, title: 'Paint the gate green', changes: ['replaced'], replacedByRecordId: next.id }]);
  });

  test('stage, deleted source and deleted record are named, a page at a time in the order of the pack', async () => {
    const stage = await confirmed('Stage moves', 'question');
    const source = await confirmed('Source goes', 'question');
    const gone = await confirmed('Record goes', 'question');
    const id = await pack({ recordIds: [stage.record.id, source.record.id, gone.record.id] });
    await ok(c.post(`/v1/records/${stage.record.id}/status`, { lifecycleStatus: 'implemented' }), { parse: v => v });
    assert.ok((await c.del(`/v1/sources/${source.source.id}`)).status < 300);
    assert.ok((await c.del(`/v1/records/${gone.record.id}`)).status < 300);
    const answer = await check(id);
    assert.deepEqual(answer.changed.map(r => [r.title, r.changes]), [['Stage moves', ['stage_changed']], ['Source goes', ['source_deleted']], [null, ['gone']]]);
    const second = await check(id, '?limit=1&offset=1');
    assert.deepEqual([second.changedCount, second.changed.map(r => r.recordId)], [3, [source.record.id]]);
    assert.equal((await c.get(`/v1/exports/${id}/still-current?limit=101`)).status, 400);
  });

  test('a record the same choices would take in now is counted as added', async () => {
    const id = await pack({ kinds: ['requirement'] });
    assert.equal((await check(id)).stillCurrent, true);
    await confirmed('A new requirement', 'requirement');
    await confirmed('Another kind', 'fact');
    const answer = await check(id);
    assert.deepEqual([answer.stillCurrent, answer.changedCount, answer.addedCount], [false, 0, 1]);
  });

  test('a pack for an AI: a record now never-send is named to a person and the pack is refused to an AI', async () => {
    const one = await confirmed('Goes private later');
    const id = await pack({ recordIds: [one.record.id], destination: 'ai' });
    const forPerson = await pack({ recordIds: [one.record.id] });
    assert.equal((await c.get(`/v1/exports/${id}/still-current`, AI)).status, 200);
    assert.equal((await c.get(`/v1/exports/${forPerson}/still-current`, AI)).status, 409);
    await ok(c.patch(`/v1/sources/${one.source.id}`, { aiAllowed: false }), { parse: v => v });
    assert.deepEqual((await check(id)).changed.map(r => r.changes), [['never_send_now']]);
    assert.equal((await check(forPerson)).stillCurrent, true, 'a pack for a person never said whether an AI may read it');
    assert.equal((await c.get(`/v1/exports/${id}/still-current`, AI)).status, 409);
  });

  test('files for coding agents are not a context pack, and an unknown id is not found', async () => {
    const files = await ok(c.post('/v1/exports/agent-instructions', {}), AgentInstructionsResponse);
    const refused = await c.get(`/v1/exports/${files.exportRunId}/still-current`);
    assert.deepEqual([refused.status, refused.body.error], [409, 'not_a_context_pack']);
    assert.equal((await c.get('/v1/exports/00000000-0000-4000-8000-000000000000/still-current')).status, 404);
  });
});
