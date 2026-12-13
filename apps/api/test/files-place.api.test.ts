// ADR-0025 §3, §7 and §9: a citation of a file names its place (page, sheet and cells, slide or its notes, paragraph
// under its heading) in search hits, spans, records, context packs and the MCP read tools. A text source has no place,
// and everything it answers is byte for byte what it was before places existed: the snapshots below were taken on the
// base of this change and are compared with every UUID and time replaced by a placeholder. Real HTTP against a fresh
// database; nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER } from '@poii/contracts';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;

/** The text with every UUID numbered in order of first appearance and every time replaced: what a snapshot compares. */
function normalised(text: string): string {
  const ids = new Map<string, string>();
  return text.replace(UUID, id => {
    if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`);
    return ids.get(id)!;
  }).replace(TIME, '<time>');
}
const digest = (text: string) => createHash('sha256').update(normalised(text)).digest('hex');

describe('places: a text source answers byte for byte as before (integration, a fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const TEXT = 'Harbour notes\n\nThe invented crane order is signed.\n\nThe invented budget stays at 4.5 million.\n';
  let sourceId: string;
  let revisionId: string;
  let recordId: string;

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url);
    c = client(api.base);
    const s = await c.post('/v1/sources', { title: 'Harbour notes', kind: 'paste', content: TEXT });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    sourceId = s.body.id;
    revisionId = s.body.currentRevision.id;
    const r = await c.post('/v1/records', {
      kind: 'fact', title: 'The crane order is signed', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [{ sourceId, ...span(TEXT, 'The invented crane order is signed.'), role: 'primary' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    recordId = r.body.id;
    assert.equal((await c.post(`/v1/records/${recordId}/confirm`, {})).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('a search hit, as a person and in AI context', async () => {
    for (const headers of [{}, AI]) {
      const reply = await c.get('/v1/search?q=crane', headers);
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const hit = reply.body.hits.find((h: { type: string }) => h.type === 'source');
      assert.equal(normalised(JSON.stringify(hit)), SNAPSHOT_SEARCH_HIT);
    }
  });

  test('a span', async () => {
    const at = span(TEXT, 'crane order');
    const reply = await c.get(`/v1/sources/${sourceId}/revisions/${revisionId}/span?startChar=${at.startChar}&endChar=${at.endChar}`, AI);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(normalised(JSON.stringify(reply.body)), SNAPSHOT_SPAN);
  });

  test('a record’s evidence', async () => {
    const reply = await c.get(`/v1/records/${recordId}`, AI);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal(normalised(JSON.stringify(reply.body.evidence)), SNAPSHOT_EVIDENCE);
  });

  test('a context pack, Markdown and JSON, made and read back, for a person and for an AI', async () => {
    for (const destination of ['person', 'ai'] as const) {
      const made = await c.post('/v1/exports/context-pack', { destination });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const stored = await c.get(`/v1/exports/${made.body.exportRunId}`, destination === 'ai' ? AI : {});
      assert.equal(stored.status, 200, JSON.stringify(stored.body));
      assert.deepEqual(stored.body, made.body, 'stored as made');
      assert.equal(digest(made.body.markdown), SNAPSHOT_PACK[destination].markdown, `${destination}: Markdown`);
      assert.equal(digest(JSON.stringify(made.body.json)), SNAPSHOT_PACK[destination].json, `${destination}: JSON`);
    }
  });
});

// ----- snapshots, taken on the base of this change (before places existed) ----------------------------------------
const SNAPSHOT_SEARCH_HIT = '{"type":"source","id":"<id1>","title":"Harbour notes","headline":"invented <b>crane</b> order is signed","rank":0.0607927106320858,"span":{"revisionId":"<id2>","startChar":28,"endChar":33,"startLine":3},"reviewState":null,"kind":null,"passage":{"revisionId":"<id2>","ordinal":1,"startChar":15,"endChar":50,"startLine":3},"matchingPassages":1}';
const SNAPSHOT_SPAN = '{"sourceId":"<id1>","sourceTitle":"Harbour notes","revisionId":"<id2>","revisionNo":1,"isCurrentRevision":true,"revisionContentSha256":"4b5e02c9935356165e9d90b46184a9565e0abaa43ef6061d7772c715964cdbae","startChar":28,"endChar":39,"startLine":3,"endLine":3,"text":"crane order","textSha256":"e0448f739c046b8993f4d5b9dc1c693a0818a4ca0d35480cb27b84772c8cb378"}';
const SNAPSHOT_EVIDENCE = '[{"id":"<id1>","sourceId":"<id2>","originalSourceId":"<id2>","sourceTitle":"Harbour notes","revisionId":"<id3>","revisionNo":1,"locator":{"endChar":50,"endLine":3,"excerpt":"The invented crane order is signed.","startChar":15,"startLine":3,"revisionId":"<id3>","excerptSha256":"5b91e8a45441f1b787544df7814d37122e4e2cd5c32fbbc76dca94a803b247a3"},"role":"primary","anchorResult":"exact","available":true,"sourceAiAllowed":true}]';
const SNAPSHOT_PACK = {
  person: { markdown: 'b2398be0e60a8d9ca2f363288b9972743ca46ad5c9471814d249b40b31d2a5f2', json: 'd0a9c8970e09260edc5fd9538060e9a04d8f3cde7df8e3b5b9fb2b5b9ac5c826' },
  ai: { markdown: '4e55aca56ece26f3e952378f9f171f92a7ef18882aa45aa28b829d60701b1dc8', json: 'b97e894b01e7c00909c32180d5b153793ece3fb12331e5a58a0320d066d3db76' },
};
