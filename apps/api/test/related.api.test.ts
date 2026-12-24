// How records relate (owner request 2026-12-23) through HTTP against a fresh database. Off by default: without
// POII_RELATED_RECORDS_ENABLED=true the route does not exist. Read only: looking never changes a record.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { RecordDetail, RelatedRecordsResponse, SourceView } from '@poii/contracts';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const CONTENT = [
  'Related fixture (fictional).',
  'We decided to ship the export button in March.',
  'We decided to ship the export button in April.',
  'We decided to keep the nightly backup at 03:15.',
  'Exports are kept for one year.',
].join('\n');
const OTHER = 'Another fictional note.\nWe decided to use one database per workspace.\n';
const PRIVATE = 'Private fictional note.\nExports to the partner are encrypted.\n';

describe('how records relate (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let source: SourceView;

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url, { POII_RELATED_RECORDS_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(api.base);
    const pasted = await c.post('/v1/sources', { title: 'Related fixture', kind: 'paste', content: CONTENT });
    assert.equal(pasted.status, 201, JSON.stringify(pasted.body));
    source = SourceView.parse(pasted.body);
  });

  after(async () => {
    await off?.close();
    await api?.close();
    await fresh?.drop();
  });

  async function quote(sourceId: string, content: string, needle: string, supersedes?: string): Promise<RecordDetail> {
    const r = await c.post(supersedes ? `/v1/records/${supersedes}/supersede` : '/v1/records', {
      kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(content, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }

  async function related(id: string, query = '', headers?: Record<string, string>): Promise<RelatedRecordsResponse> {
    const r = await c.get(`/v1/records/${id}/related${query}`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RelatedRecordsResponse.parse(r.body);
  }

  test('off by default: without POII_RELATED_RECORDS_ENABLED=true the route does not exist', async () => {
    const r = await quote(source.id, CONTENT, 'Exports are kept for one year.');
    assert.equal((await client(off!.base).get(`/v1/records/${r.id}/related`)).status, 404);
  });

  test('replacements come first, then shared sources and labels; looking changes nothing', async () => {
    const march = await quote(source.id, CONTENT, 'We decided to ship the export button in March.');
    assert.equal((await c.post(`/v1/records/${march.id}/confirm`, {})).status, 200);
    const april = await quote(source.id, CONTENT, 'We decided to ship the export button in April.', march.id);
    const backup = await quote(source.id, CONTENT, 'We decided to keep the nightly backup at 03:15.');
    const other = await quote((await c.post('/v1/sources', { title: 'Other', kind: 'paste', content: OTHER })).body.id, OTHER,
      'We decided to use one database per workspace.');
    const label = await c.post('/v1/labels', { kind: 'topic', name: `export plan ${Date.now()}` });
    assert.equal(label.status, 201, JSON.stringify(label.body));
    for (const id of [march.id, other.id]) {
      assert.equal((await c.post('/v1/assignments', { labelId: label.body.id, target: { recordId: id } })).status, 201);
    }

    const before = (await c.get(`/v1/records/${march.id}`)).body;
    const view = await related(march.id);
    assert.equal(view.record.id, march.id);
    assert.equal(view.record.countsNow, true);
    assert.equal(view.items[0]!.record.id, april.id, 'the replacement first');
    assert.deepEqual(view.items[0]!.relations, ['replaced_by', 'same_source']);
    assert.equal(view.items[0]!.record.reviewState, 'candidate');
    const ids = view.items.map(i => i.record.id);
    assert.ok(ids.includes(backup.id), 'cites the same source');
    const viaLabel = view.items.find(i => i.record.id === other.id);
    assert.deepEqual(viaLabel?.relations, ['same_label']);
    assert.equal(viaLabel?.sharedLabels, 1);
    assert.equal(viaLabel?.sharedSources, 0);
    assert.ok(!ids.includes(march.id), 'never itself');
    assert.deepEqual((await c.get(`/v1/records/${march.id}`)).body, before, 'looking changes nothing');

    const back = await related(april.id);
    assert.deepEqual(back.items.find(i => i.record.id === march.id)?.relations, ['replaces', 'same_source']);
  });

  test('paged and capped; a never-send record stays out for an AI; unknown records are 404', async () => {
    const first = await quote(source.id, CONTENT, 'Related fixture (fictional).');
    const page = await related(first.id, '?limit=1');
    assert.equal(page.items.length, 1);
    assert.ok(page.total >= 3);
    const past = await related(first.id, '?offset=500');
    assert.equal(past.items.length, 0);
    assert.equal(past.total, page.total, 'the total is right past the end');
    assert.equal((await c.get(`/v1/records/${first.id}/related?limit=51`)).status, 400);
    assert.equal((await c.get('/v1/records/01a2a4f6-9f11-70c2-994b-67955c8bef2c/related')).status, 404);

    const priv = await c.post('/v1/sources', { title: 'Private', kind: 'paste', content: PRIVATE, aiAllowed: false });
    const label = await c.post('/v1/labels', { kind: 'topic', name: `private link ${Date.now()}` });
    const secret = await quote(priv.body.id, PRIVATE, 'Exports to the partner are encrypted.');
    for (const id of [first.id, secret.id]) await c.post('/v1/assignments', { labelId: label.body.id, target: { recordId: id } });
    assert.ok((await related(first.id, '?limit=50')).items.some(i => i.record.id === secret.id), 'a person sees it');
    const forAi = await related(first.id, '?limit=50', { 'x-poii-ai-context': '1' });
    assert.ok(!forAi.items.some(i => i.record.id === secret.id), 'never sent to an AI');
    assert.equal((await c.get(`/v1/records/${secret.id}/related`, { 'x-poii-ai-context': '1' })).status, 404);
  });
});
