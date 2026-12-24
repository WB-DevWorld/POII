// What a deletion could not reach (KI-12, ADR-0027): the list names earlier exports that still open and counts chat
// answers, says what it did not look at, never repeats what was deleted, and removes nothing. Off by default.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AgentInstructionsResponse, ContextPackResponse, DeletionReachResponse, deletionReachNotLookedAt, RecordDetail, SourceView } from '@poii/contracts';
import { config } from '../src/config.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const TEXT = 'The orchard key hangs in the shed.\n';
const OTHER = 'The pump is serviced in May.\n';

test('the switch: off unless true', () => {
  const read = (env: Record<string, string>) => config({ DATABASE_URL: 'postgres://x', ...env }).deletionReachEnabled;
  assert.deepEqual([read({}), read({ POII_DELETION_REACH_ENABLED: 'false' }), read({ POII_DELETION_REACH_ENABLED: 'true' })], [false, false, true]);
});

describe('what a deletion could not reach (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;

  before(async () => {
    fresh = await createFreshDatabase();
    on = await startApi(fresh.url, { POII_DELETION_REACH_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(on.base);
  });
  after(async () => {
    await on?.close();
    await off?.close();
    await fresh?.drop();
  });

  const reach = async (query = '') => {
    const r = await c.get(`/v1/deletions/reach${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return DeletionReachResponse.parse(r.body);
  };
  async function confirmed(title: string, content: string) {
    const source = SourceView.parse((await c.post('/v1/sources', { kind: 'paste', title, content })).body);
    const record = RecordDetail.parse((await c.post('/v1/records', {
      kind: 'decision', title: `Record of ${title}`, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.id, ...span(content, content.trim()) }],
    })).body);
    assert.ok((await c.post(`/v1/records/${record.id}/confirm`, {})).status < 300);
    return { source, record };
  }
  const pack = async (body: object) => ContextPackResponse.parse((await c.post('/v1/exports/context-pack', body)).body).exportRunId;

  test('off: the route does not exist; on: an empty list still says what it did not look at', async () => {
    assert.equal((await client(off!.base).get('/v1/deletions/reach')).status, 404);
    assert.deepEqual(await reach(), { items: [], total: 0, notLookedAt: [...deletionReachNotLookedAt] });
  });

  test('exports from before the deletion are listed, those of other sources and from after are not', async () => {
    const orchard = await confirmed('Orchard', TEXT);
    const pump = await confirmed('Pump', OTHER);
    const quotes = await pack({ recordIds: [orchard.record.id] });
    const title = await pack({ recordIds: [orchard.record.id], includeExcerpts: false });
    await pack({ recordIds: [pump.record.id] });
    const files = AgentInstructionsResponse.parse((await c.post('/v1/exports/agent-instructions')).body).exportRunId;
    assert.equal((await c.del(`/v1/sources/${orchard.source.id}`, { reason: 'Asked to' })).status, 204);
    await pack({ recordIds: [orchard.record.id] });

    const raw = await c.get('/v1/deletions/reach');
    const list = DeletionReachResponse.parse(raw.body);
    assert.equal(list.total, 1);
    const [item] = list.items;
    assert.deepEqual([item!.sourceId, item!.reason, item!.exportCount, item!.chatAnswerCount], [orchard.source.id, 'Asked to', 3, 0]);
    assert.deepEqual(item!.exports.map(x => [x.exportRunId, x.kind, x.holds]), [
      [files, 'agent_files', 'quotes'], [title, 'context_pack', 'title'], [quotes, 'context_pack', 'quotes'],
    ]);
    // The list is right: the old pack still opens with the words, and the one made without passages does not hold them.
    assert.ok(JSON.stringify((await c.get(`/v1/exports/${quotes}`)).body).includes('orchard key'));
    assert.ok(!JSON.stringify((await c.get(`/v1/exports/${title}`)).body).includes('orchard key'));
    assert.ok(!/orchard/i.test(JSON.stringify(raw.body)), 'nothing of what was deleted is repeated');
  });

  test('Ask POII answers that were given a passage of it are counted', async () => {
    const source = SourceView.parse((await c.post('/v1/sources', { kind: 'paste', title: 'Well', content: 'The quillwort well is nine metres deep.\n' })).body);
    const chat = await c.post('/v1/chats', { message: 'How deep is the quillwort well?', scope: { kind: 'workspace' } });
    assert.equal(chat.status, 201, JSON.stringify(chat.body));
    const chatId = (chat.body as { chatId: string }).chatId;
    const sent = await c.post(`/v1/chats/${chatId}/turns/1/send`, { withoutAi: true });
    assert.ok(sent.status < 300, JSON.stringify(sent.body));
    await c.del(`/v1/sources/${source.id}`);
    const item = (await reach()).items.find(i => i.sourceId === source.id);
    assert.deepEqual([item!.chatAnswerCount, item!.exportCount], [1, 0]);
    await c.del(`/v1/sources/${chatId}`);
    assert.equal((await reach()).items.find(i => i.sourceId === source.id)!.chatAnswerCount, 0, 'the chat was deleted too');
  });

  test('at most five exports are shown with how many there are; the list is paged; only who may delete sees it', async () => {
    const gate = await confirmed('Gate', 'The gate squeaks.\n');
    for (let i = 0; i < 12; i++) await pack({ recordIds: [gate.record.id] });
    await c.del(`/v1/sources/${gate.source.id}`);
    const first = await reach('?limit=1');
    assert.deepEqual([first.total, first.items.length, first.items[0]!.sourceId, first.items[0]!.exports.length, first.items[0]!.exportCount], [4, 1, gate.source.id, 5, 12]);
    assert.equal((await reach('?limit=1&offset=1')).items.length, 1);
    assert.deepEqual([(await reach('?offset=9')).items.length, (await reach('?offset=9')).total], [0, 4]);
    assert.equal((await c.get('/v1/deletions/reach?limit=101')).status, 400);

    const token = await c.post('/v1/tokens', { name: 'reader', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal((await c.get('/v1/deletions/reach', { authorization: `Bearer ${(token.body as { secret: string }).secret}` })).status, 403);
  });
});
