// "Was this already ruled out, and why?" (ADR-0027) through HTTP against a fresh database, and through the tool as an
// assistant gets it. Off by default: without POII_RULED_OUT_ENABLED=true the route does not exist. Read only.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { RecordDetail, RuledOutResponse, SourceView } from '@poii/contracts';
import { createPoiiServer, ruledOutNote, TOOL_NAMES, type ApiGet } from '@poii/mcp-tools';
import { sql } from 'drizzle-orm';
import { config } from '../src/config.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const AI = { 'x-poii-ai-context': '1' };
const CONTENT = [
  'Ruled-out fixture (fictional).',
  'We could use the lighthouse queue for messages.',
  'We back up the harbour every week.',
  'We back up the harbour every night.',
  'We could paint the harbour shed blue.',
  'The ferry timetable is printed on paper.',
].join('\n');
const PRIVATE = [
  'Private fictional note.',
  'We could sell the tugboat to the partner.',
  'The ferry timetable is agreed with the partner in secret.',
].join('\n');

test('the switch: unset, empty and false are off, true is on, anything else stops the start', () => {
  const read = (value?: string) => config({ DATABASE_URL: 'postgres://x', ...(value === undefined ? {} : { POII_RULED_OUT_ENABLED: value }) }).ruledOutEnabled;
  assert.deepEqual([read(), read(''), read('false'), read('true')], [false, false, false, true]);
  assert.throws(() => read('yes'), /POII_RULED_OUT_ENABLED must be true or false/);
});

test('the tool is offered only when asked for, read-only, with an instruction to use it', async () => {
  const post = async () => { throw new Error('no post'); };
  const get: ApiGet = async () => ({ ok: true, status: 200, withheld: null, body: { query: 'x', items: [], more: false } });
  for (const ruledOut of [false, true]) {
    const server = createPoiiServer({ get, post }, { ruledOut });
    const mcp = new McpClient({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), mcp.connect(b)]);
    const { tools } = await mcp.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), [...TOOL_NAMES, ...(ruledOut ? ['poii_ruled_out'] : [])].sort());
    assert.equal((mcp.getInstructions() ?? '').includes('poii_ruled_out'), ruledOut);
    if (ruledOut) {
      assert.equal(tools.find(t => t.name === 'poii_ruled_out')!.annotations?.readOnlyHint, true);
      const answer = await mcp.callTool({ name: 'poii_ruled_out', arguments: { option: 'x' } }) as { content: Array<{ text: string }> };
      assert.equal(JSON.parse(answer.content[0]!.text).note, ruledOutNote(0, false));
      assert.match(ruledOutNote(0, false), /does not show that the option was never refused/);
    }
    await mcp.close();
  }
});

describe('was this already ruled out, and why? (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  const id = {} as Record<'queue' | 'weekly' | 'nightly' | 'shed' | 'tugboat' | 'paper' | 'secret', string>;

  async function record(source: SourceView, content: string, needle: string, title: string, supersedes?: string): Promise<string> {
    const r = await c.post(supersedes ? `/v1/records/${supersedes}/supersede` : '/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.id, ...span(content, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body).id;
  }
  const ok = async (reply: Promise<{ status: number; body: unknown }>) => {
    const r = await reply;
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  async function ask(q: string, headers?: Record<string, string>, limit?: number): Promise<RuledOutResponse> {
    const r = await c.get(`/v1/ruled-out?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RuledOutResponse.parse(r.body);
  }

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url, { POII_RULED_OUT_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(api.base);
    const open = SourceView.parse((await c.post('/v1/sources', { title: 'Open', kind: 'paste', content: CONTENT })).body);
    const closed = SourceView.parse((await c.post('/v1/sources', { title: 'Closed', kind: 'paste', content: PRIVATE, aiAllowed: false })).body);
    id.queue = await record(open, CONTENT, 'We could use the lighthouse queue for messages.', 'Use the lighthouse queue');
    await ok(c.post(`/v1/records/${id.queue}/reject`, { reason: 'It lost messages in the trial.' }));
    id.weekly = await record(open, CONTENT, 'We back up the harbour every week.', 'Weekly harbour backup');
    await ok(c.post(`/v1/records/${id.weekly}/confirm`, {}));
    id.nightly = await record(open, CONTENT, 'We back up the harbour every night.', 'Nightly harbour backup', id.weekly);
    id.shed = await record(open, CONTENT, 'We could paint the harbour shed blue.', 'Blue harbour shed');
    id.tugboat = await record(closed, PRIVATE, 'We could sell the tugboat to the partner.', 'Sell the tugboat');
    await ok(c.post(`/v1/records/${id.tugboat}/reject`, { reason: 'The partner cannot pay.' }));
    id.paper = await record(open, CONTENT, 'The ferry timetable is printed on paper.', 'Paper ferry timetable');
    await ok(c.post(`/v1/records/${id.paper}/confirm`, {}));
    id.secret = await record(closed, PRIVATE, 'The ferry timetable is agreed with the partner in secret.', 'Partner ferry timetable', id.paper);
    await ok(c.post(`/v1/records/${id.secret}/confirm`, { note: 'The partner insisted.' }));
  });

  after(async () => {
    await off?.close();
    await api?.close();
    await fresh?.drop();
  });

  test('off (the default): the route does not exist', async () => {
    assert.equal((await client(off!.base).get('/v1/ruled-out?q=lighthouse')).status, 404);
  });

  test('a rejected option comes back with its reason, who and when', async () => {
    const { items, more } = await ask('lighthouse queue', AI);
    assert.equal(more, false);
    assert.equal(items.length, 1);
    const [item] = items;
    assert.deepEqual([item!.id, item!.how, item!.reason, item!.reasonState, item!.replacedBy], [id.queue, 'rejected', 'It lost messages in the trial.', 'given', null]);
    assert.ok(item!.ruledOutAt && item!.ruledOutByDisplayName);
  });

  test('a decision counts as replaced only once the replacement is confirmed; without a note the reason is not recorded', async () => {
    assert.deepEqual((await ask('weekly harbour', AI)).items, [], 'the replacement still waits for a person');
    await ok(c.post(`/v1/records/${id.nightly}/confirm`, {}));
    const [item] = (await ask('weekly harbour', AI)).items;
    assert.deepEqual([item!.id, item!.how, item!.reason, item!.reasonState], [id.weekly, 'replaced', null, 'not_recorded']);
    assert.deepEqual(item!.replacedBy, { id: id.nightly, kind: 'decision', title: 'Nightly harbour backup' });
    assert.ok(item!.ruledOutAt);
  });

  test('what waits for review or counts now is not ruled out', async () => {
    const found = (await ask('harbour')).items.map(i => i.id);
    assert.deepEqual(found, [id.weekly], 'neither the candidate nor the current decision');
  });

  test('never-send: a rejected private option is not there for an AI, and nothing says so; a person sees it', async () => {
    assert.deepEqual(await ask('tugboat', AI), { query: 'tugboat', items: [], more: false });
    assert.equal((await ask('tugboat')).items[0]!.reason, 'The partner cannot pay.');
  });

  test('never-send: a private replacement shows its title and ids only, never its note, approver or time', async () => {
    const reply = await ask('paper ferry', AI);
    const [item] = reply.items;
    assert.deepEqual([item!.id, item!.how, item!.reason, item!.reasonState, item!.ruledOutAt, item!.ruledOutByDisplayName],
      [id.paper, 'replaced', null, 'withheld', null, null]);
    assert.deepEqual(item!.replacedBy, {
      id: id.secret, kind: 'decision', title: 'Partner ferry timetable', supersedesRecordId: id.paper, supersededByRecordId: null,
      contentWithheld: true, reason: 'never_send_to_ai',
    });
    assert.ok(!JSON.stringify(reply).includes('insisted'));
    assert.equal((await ask('paper ferry')).items[0]!.reason, 'The partner insisted.', 'a person sees the note');
  });

  test('a source marked never-send later takes its rejected option away from AI at once', async () => {
    const content = 'Later private.\nWe could rent the drydock.\n';
    const source = SourceView.parse((await c.post('/v1/sources', { title: 'Later', kind: 'paste', content })).body);
    const drydock = await record(source, content, 'We could rent the drydock.', 'Rent the drydock');
    await ok(c.post(`/v1/records/${drydock}/reject`, { reason: 'Too small.' }));
    assert.equal((await ask('drydock', AI)).items.length, 1);
    await ok(c.patch(`/v1/sources/${source.id}`, { aiAllowed: false }));
    assert.deepEqual((await ask('drydock', AI)).items, []);
    // Independently of the stored flag, a live never-send source is enough (defence in depth, as in search).
    await api!.db.orm.execute(sql`UPDATE record SET ai_allowed = true WHERE id = ${drydock}`);
    assert.deepEqual((await ask('drydock', AI)).items, []);
  });

  test('paged and capped: the default is 10, at most 50, and more says that records were left out', async () => {
    const content = `Buoys.\n${Array.from({ length: 12 }, (_, i) => `Option ${i + 1} is a yellow buoy.`).join('\n')}\n`;
    const source = SourceView.parse((await c.post('/v1/sources', { title: 'Buoys', kind: 'paste', content })).body);
    for (let i = 1; i <= 12; i++) {
      const buoy = await record(source, content, `Option ${i} is a yellow buoy.`, `Yellow buoy ${i}`);
      await ok(c.post(`/v1/records/${buoy}/reject`, { reason: `Reason ${i}` }));
    }
    const first = await ask('yellow buoy', AI);
    assert.deepEqual([first.items.length, first.more], [10, true]);
    const all = await ask('yellow buoy', AI, 50);
    assert.deepEqual([all.items.length, all.more], [12, false]);
    for (const query of ['', 'q=', 'q=%20', 'q=buoy&limit=0', 'q=buoy&limit=51', `q=${'x'.repeat(501)}`]) {
      assert.equal((await c.get(`/v1/ruled-out?${query}`)).status, 400, query.slice(0, 20));
    }
  });

  test('asking changes nothing', async () => {
    const state = async () => (await api!.db.orm.execute(sql`SELECT (SELECT count(*) FROM record_version)::int AS v, (SELECT count(*) FROM audit_event)::int AS a`)).rows[0];
    const before = await state();
    await ask('harbour', AI);
    assert.deepEqual(await state(), before);
  });
});
