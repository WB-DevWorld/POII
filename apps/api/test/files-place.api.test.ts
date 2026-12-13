// ADR-0025 §3, §7 and §9: a citation of a file names its place (page, sheet and cells, slide or its notes, paragraph
// under its heading) in search hits, spans, records, context packs and the MCP read tools. A text source has no place,
// and everything it answers is byte for byte what it was before places existed: the snapshots below were taken on the
// base of this change and are compared with every UUID and time replaced by a placeholder. Real HTTP against a fresh
// database; nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AI_CONTEXT_HEADER, Locator, Place, SearchResponse, SourceSpanView } from '@poii/contracts';
import { createPoiiServer, type ApiGet, type ApiPost, type ApiResult } from '@poii/mcp-tools';
import { newId, sha256Hex } from '../src/common/util.js';
import { source, sourceRevision, sourceRevisionPart } from '../src/db/schema/index.js';
import { countLines } from '../src/domain/text.js';
import { writePassages } from '../src/modules/sources/passages.js';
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

describe('places: a citation of a file names its place everywhere it travels (integration, a fresh database)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  let workspaceId: string;
  let ownerId: string;
  const files = {} as Record<'pdf' | 'workbook' | 'slides' | 'word', { sourceId: string; revisionId: string; text: string }>;
  let text: { sourceId: string; revisionId: string; text: string };
  let mcp: McpClient;
  let closeMcp: () => Promise<void>;

  /**
   * A source holding one file revision and its map, written as the bring-in job will write them (ADR-0025 PR 4), with
   * its passages cut as for any revision. The bytes are invented and never read: only the text layer and the map are.
   */
  async function file(input: {
    title: string; mediaType: string; text: string; madeBy: string; parts: Array<Partial<typeof sourceRevisionPart.$inferInsert>>;
  }) {
    const sourceId = newId();
    const revisionId = newId();
    const bytes = Buffer.from(`invented ${input.mediaType} ${newId()}`);
    const sha256 = sha256Hex(bytes);
    const key = `sources/${sourceId}/originals/${sha256}`;
    await api.ports.storage.put(key, bytes);
    await api.db.orm.transaction(async tx => {
      await tx.insert(source).values({ id: sourceId, workspaceId, title: input.title, kind: 'upload', mediaType: input.mediaType, createdByActorId: ownerId });
      await tx.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: input.text, contentSha256: sha256Hex(input.text),
        byteLength: Buffer.byteLength(input.text), lineCount: countLines(input.text), storageKey: key, createdByActorId: ownerId,
        originalSha256: sha256, originalByteLength: bytes.byteLength, originalMediaType: input.mediaType, originalFrom: { uploadSha256: sha256 },
        textMadeBy: input.madeBy, textMadeByVersion: 1, textMadeWith: { 'invented-lib': '1.0.0' }, readState: 'read', originalFileName: input.title,
      });
      for (const [ordinal, part] of input.parts.entries()) {
        await tx.insert(sourceRevisionPart).values({
          id: newId(), workspaceId, revisionId, ordinal, kind: 'page', number: ordinal + 1, startChar: 0, endChar: 0, state: 'no_text',
          createdByActorId: ownerId, ...part,
        });
      }
      await writePassages(tx, { id: revisionId, sourceId, workspaceId, contentText: input.text, origin: {}, title: input.title, createdByActorId: ownerId });
    });
    return { sourceId, revisionId, text: input.text };
  }

  /** The stdio server's way to the API (apps/mcp): plain HTTP, always in AI context. */
  async function call(method: 'GET' | 'POST', path: string, query: Record<string, string | number | undefined>, body?: unknown, key?: string): Promise<ApiResult> {
    const url = new URL(`${api.base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(name, String(value));
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/json', [AI_CONTEXT_HEADER]: '1',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const parsed = await response.json();
    return response.ok
      ? { ok: true, status: response.status, body: parsed, withheld: null, ...(response.headers.get('idempotent-replay') === 'true' ? { replayed: true } : {}) }
      : { ok: false, status: response.status, error: parsed.error, message: parsed.message, requestId: parsed.requestId ?? null, details: parsed.details };
  }
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
    assert.notEqual(r.isError, true, r.content[0]!.text.slice(0, 400));
    return JSON.parse(r.content[0]!.text);
  };

  const one = 'Page one: the invented harbour budget is 4.5 million.';
  const three = 'Page three: the invented quillon order is signed.';
  const prices = 'Item\tPrice\nCrane\t4.5\nSprocket\t0.2';
  const old = 'Crane\t5.0';
  const slide1 = 'Crane order';
  const notes1 = 'Say the invented quayside order is signed.';
  const word = 'Intro words.\n\nPricing\n\nThe invented gantry costs 4.5.\n\nDelivery\n\nIn May.';
  const at = (t: string, needle: string) => span(t, needle);
  const range = (s: { startChar: number; endChar: number }) => ({ startChar: s.startChar, endChar: s.endChar });

  before(async () => {
    database = await createFreshDatabase();
    api = await startApi(database.url);
    c = client(api.base);
    const me = (await c.get('/v1/me')).body;
    workspaceId = me.workspace.id;
    ownerId = me.actor.id;
    files.pdf = await file({
      title: 'Harbour report', mediaType: 'application/pdf', text: `${one}\n\n${three}`, madeBy: 'poii.pdf-text',
      parts: [
        { startChar: 0, endChar: one.length, state: 'read' },
        { startChar: one.length, endChar: one.length },
        { startChar: one.length + 2, endChar: one.length + 2 + three.length, state: 'read' },
      ],
    });
    files.workbook = await file({
      title: 'Prices', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', text: `${prices}\n\n${old}`, madeBy: 'poii.xlsx-text',
      parts: [
        { kind: 'sheet', number: 1, name: 'Prices', startChar: 0, endChar: prices.length, state: 'read', lineRuns: [[1, 2, 3]] },
        { kind: 'sheet', number: 2, name: 'Old prices', startChar: prices.length + 2, endChar: prices.length + 2 + old.length, state: 'read', lineRuns: [[4, 1, 1]] },
      ],
    });
    const n1 = slide1.length + 2;
    files.slides = await file({
      title: 'Crane deck', mediaType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', text: `${slide1}\n\n${notes1}`,
      madeBy: 'poii.pptx-text',
      parts: [
        { kind: 'slide', number: 1, startChar: 0, endChar: slide1.length, state: 'read' },
        { kind: 'notes', number: 1, startChar: n1, endChar: n1 + notes1.length, state: 'read' },
      ],
    });
    files.word = await file({
      title: 'Price note', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: word, madeBy: 'poii.docx-text',
      parts: [
        { kind: 'heading', number: 2, name: 'Pricing', level: 1, ...range(at(word, 'Pricing')), state: 'read' },
        { kind: 'heading', number: 4, name: 'Delivery', level: 1, ...range(at(word, 'Delivery')), state: 'read' },
      ],
    });
    const pasted = 'Plain notes: the invented quillon, sprocket, quayside and gantry are all text here.';
    const t = await c.post('/v1/sources', { title: 'Plain notes', kind: 'paste', content: pasted });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    text = { sourceId: t.body.id, revisionId: t.body.currentRevision.id, text: pasted };

    const get: ApiGet = (path, query = {}) => call('GET', path, query);
    const post: ApiPost = (path, body, options = {}) => call('POST', path, {}, body, options.idempotencyKey);
    const server = createPoiiServer({ get, post });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    mcp = new McpClient({ name: 'poii-place-test', version: '0.0.0' });
    await mcp.connect(clientSide);
    closeMcp = async () => { await mcp.close(); await server.close(); };
  });

  after(async () => {
    await closeMcp?.();
    await api?.close();
    await database?.drop();
  });

  test('search: a hit in a file names the place of its passage and of its word; a text source’s hit names none', async () => {
    const expected: Array<[string, keyof typeof files, Place, Place]> = [
      ['quillon', 'pdf', { kind: 'page', from: 3, to: 3 }, { kind: 'page', from: 3, to: 3 }],
      ['sprocket', 'workbook', { kind: 'sheet', sheet: 'Prices', range: 'B1:C3' }, { kind: 'sheet', sheet: 'Prices', range: 'B3' }],
      ['quayside', 'slides', { kind: 'slide', from: 1, to: 1, notes: true }, { kind: 'slide', from: 1, to: 1, notes: true }],
      ['gantry', 'word', { kind: 'paragraph', from: 3, to: 3, heading: 'Pricing' }, { kind: 'paragraph', from: 3, to: 3, heading: 'Pricing' }],
    ];
    for (const [q, name, passagePlace, spanPlace] of expected) {
      for (const [way, answer] of [
        ['person', (await c.get(`/v1/search?q=${q}`)).body],
        ['AI context', (await c.get(`/v1/search?q=${q}`, AI)).body],
        ['MCP poii_search', await tool('poii_search', { query: q })],
      ] as const) {
        const hits = SearchResponse.parse(answer).hits;
        const hit = hits.find(h => h.id === files[name].sourceId)!;
        assert.ok(hit, `${q}, ${way}: the file is found`);
        assert.deepEqual(hit.passage!.place, passagePlace, `${q}, ${way}: the passage`);
        assert.deepEqual(hit.span!.place, spanPlace, `${q}, ${way}: the word`);
        const plain = hits.find(h => h.id === text.sourceId)!;
        assert.ok(plain, `${q}, ${way}: the text source is found too`);
        assert.equal('place' in plain.passage! || 'place' in plain.span!, false, `${q}, ${way}: a text source names no place`);
      }
    }
  });

  test('a span names its place, through the route and poii_source_span', async () => {
    const w = files.workbook;
    const cells = at(w.text, 'Crane\t4.5');
    const reply = await c.get(`/v1/sources/${w.sourceId}/revisions/${w.revisionId}/span?startChar=${cells.startChar}&endChar=${cells.endChar}`, AI);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(SourceSpanView.parse(reply.body).place, { kind: 'sheet', sheet: 'Prices', range: 'B2:C2' });
    const page = at(files.pdf.text, 'quillon order');
    const viaTool = await tool('poii_source_span', { sourceId: files.pdf.sourceId, revisionId: files.pdf.revisionId, ...page });
    assert.deepEqual(viaTool.place, { kind: 'page', from: 3, to: 3 });
    // Reading a span over two sheets is reading text: allowed, with no place.
    const both = { startChar: at(w.text, 'Sprocket').startChar, endChar: at(w.text, '5.0').endChar };
    const across = await c.get(`/v1/sources/${w.sourceId}/revisions/${w.revisionId}/span?startChar=${both.startChar}&endChar=${both.endChar}`);
    assert.equal(across.status, 200);
    assert.equal('place' in across.body, false);
    const plain = await tool('poii_source_span', { sourceId: text.sourceId, revisionId: text.revisionId, ...at(text.text, 'quillon') });
    assert.equal('place' in plain, false);
  });

  test('a citation names its place when it is made, never as the caller says; it may not run from one sheet into another', async () => {
    const cite = async (sourceId: string, s: { startChar: number; endChar: number }, extra: Record<string, unknown> = {}) => {
      const r = await c.post('/v1/records', {
        kind: 'fact', title: `Cites ${sourceId.slice(-4)} ${s.startChar}`, statementMode: 'quoted', statedRole: 'third_party',
        evidence: [{ sourceId, ...s, role: 'primary', ...extra }],
      });
      return r;
    };
    const page = await cite(files.pdf.sourceId, at(files.pdf.text, 'quillon order is signed'), { place: { kind: 'page', from: 99, to: 99 } });
    assert.equal(page.status, 201, JSON.stringify(page.body));
    const detail = (await c.get(`/v1/records/${page.body.id}`)).body;
    assert.deepEqual(Locator.parse(detail.evidence[0].locator).place, { kind: 'page', from: 3, to: 3 }, 'worked out from the map, not sent');

    const w = files.workbook;
    const block = await cite(w.sourceId, { startChar: at(w.text, 'Crane').startChar, endChar: at(w.text, '0.2').endChar });
    assert.equal(block.status, 201, JSON.stringify(block.body));
    assert.deepEqual((await c.get(`/v1/records/${block.body.id}`)).body.evidence[0].locator.place, { kind: 'sheet', sheet: 'Prices', range: 'B2:C3' });

    const across = await cite(w.sourceId, { startChar: at(w.text, 'Sprocket').startChar, endChar: at(w.text, '5.0').endChar });
    assert.equal(across.status, 400, JSON.stringify(across.body));
    assert.equal(across.body.error, 'invalid_span');

    const plain = await cite(text.sourceId, at(text.text, 'quillon'));
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    assert.equal('place' in (await c.get(`/v1/records/${plain.body.id}`)).body.evidence[0].locator, false, 'a text source’s locator is unchanged');

    // Proposed by an assistant through the MCP tool: the same rule, the same place.
    const proposed = await tool('poii_propose_candidate', {
      kind: 'fact', title: 'The quayside order is signed', sourceId: files.slides.sourceId, revisionId: files.slides.revisionId,
      ...at(files.slides.text, 'quayside order'),
    });
    assert.deepEqual(proposed.record.evidence[0].locator.place, { kind: 'slide', from: 1, to: 1, notes: true });
    const refused = await mcp.callTool({
      name: 'poii_propose_candidate',
      arguments: { kind: 'fact', title: 'Across two sheets', sourceId: w.sourceId, revisionId: w.revisionId, startChar: at(w.text, 'Sprocket').startChar, endChar: at(w.text, '5.0').endChar },
    }) as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(refused.isError, true);
    assert.equal(JSON.parse(refused.content[0]!.text).error, 'invalid_span');
  });

  test('a context pack carries each citation’s place, for a person and for an AI, also through poii_context_pack', async () => {
    const quote = async (sourceId: string, needle: string, t: string) => {
      const r = await c.post('/v1/records', {
        kind: 'decision', title: `Pack: ${needle}`, statementMode: 'quoted', statedRole: 'owner',
        evidence: [{ sourceId, ...at(t, needle), role: 'primary' }],
      });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal((await c.post(`/v1/records/${r.body.id}/confirm`, {})).status, 200);
      return r.body.id as string;
    };
    const ids = [
      await quote(files.word.sourceId, 'The invented gantry costs 4.5.', files.word.text),
      await quote(files.slides.sourceId, 'Crane order', files.slides.text),
      await quote(text.sourceId, 'Plain notes', text.text),
    ];
    for (const destination of ['person', 'ai'] as const) {
      const made = await c.post('/v1/exports/context-pack', { destination, recordIds: ids });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const records = made.body.json.records as Array<{ id: string; evidence: Array<Record<string, unknown>> }>;
      const evidenceOf = (id: string) => records.find(r => r.id === id)!.evidence[0]!;
      assert.deepEqual(evidenceOf(ids[0]!).place, { kind: 'paragraph', from: 3, to: 3, heading: 'Pricing' }, destination);
      assert.deepEqual(evidenceOf(ids[1]!).place, { kind: 'slide', from: 1, to: 1, notes: false }, destination);
      assert.equal('place' in evidenceOf(ids[2]!), false, `${destination}: a text source names no place`);
      assert.equal(made.body.json.formatVersion, 1);
      const md = made.body.markdown as string;
      assert.match(md, /chars \d+–\d+ \(paragraph 3, under 'Pricing'\), lines/);
      assert.match(md, /chars 0–11 \(slide 1\), lines 1–1/);
      assert.match(md, /names its place in brackets after its characters/);
      if (destination === 'ai') {
        const viaTool = await tool('poii_context_pack', { id: made.body.exportRunId });
        assert.deepEqual(viaTool, made.body, 'the tool returns the stored pack as made');
      }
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
