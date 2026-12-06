// ADR-0015 §8, search at size: one search ranks at most POII_SEARCH_RANK_LIMIT matching passages, and separately as
// many records; the answer says when the list was cut (`truncated`, `rankLimit`). Through the real HTTP API on a fresh,
// migrated database, with the limit set to 5 so a handful of passages crosses it. Never-send material is left out
// before the limit in AI context, so it is neither returned nor counted. The MCP tool poii_search says so too, with a
// note to narrow the query, both as the connector answers it in-process and as the stdio server gets it over HTTP.
// Fictional texts only.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AI_CONTEXT_HEADER, SearchResponse, SourceView, WITHHELD_HEADER } from '@poii/contracts';
import { createPoiiServer, searchCutNote, type ApiGet } from '@poii/mcp-tools';
import { newId } from '../src/common/util.js';
import type { RequestContext } from '../src/common/request-context.js';
import { config, DEFAULT_SEARCH_RANK_LIMIT } from '../src/config.js';
import { actor } from '../src/db/schema/index.js';
import { connectorReads } from '../src/modules/connector/connector-reads.js';
import { ExportsService } from '../src/modules/exports/exports.service.js';
import { RecordsService } from '../src/modules/records/records.service.js';
import { SearchService } from '../src/modules/search/search.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { ViewsService } from '../src/modules/views/views.service.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
const LIMIT = 5;

test('the rank limit is 5,000 unless POII_SEARCH_RANK_LIMIT sets another whole number', () => {
  const env = { DATABASE_URL: 'postgres://127.0.0.1:1/unused', GIT_SHA: 'test', POII_STORAGE_LOCAL_DIR: '.poii-storage-unused' };
  assert.equal(DEFAULT_SEARCH_RANK_LIMIT, 5_000);
  assert.equal(config(env).search.rankLimit, 5_000);
  assert.equal(config({ ...env, POII_SEARCH_RANK_LIMIT: '500' }).search.rankLimit, 500);
  for (const bad of ['0', '-3', '2.5', 'many', '20000000']) {
    assert.throws(() => config({ ...env, POII_SEARCH_RANK_LIMIT: bad }), /Invalid POII_SEARCH_RANK_LIMIT/, bad);
  }
});

describe('search rank limit (integration, fresh database, limit 5)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;
  const run = nonce();

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url, { POII_SEARCH_RANK_LIMIT: String(LIMIT) });
    c = client(api.base);
    await api.ports.identity.resolve({ headers: {} });
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  /** A pasted document: a first line without the search words, then one paragraph (one passage) per entry. */
  async function post(title: string, paragraphs: string[], aiAllowed = true) {
    const content = `Notes ${run}\n\n${paragraphs.join('\n\n')}\n`;
    const r = await c.post('/v1/sources', { kind: 'paste', title, content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 400));
    return { source: SourceView.parse(r.body), content };
  }
  async function search(q: string, headers: Record<string, string> = {}) {
    const r = await c.get(`/v1/search?q=${encodeURIComponent(q)}&limit=50`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
    return { body: SearchResponse.parse(r.body), headers: r.headers };
  }
  const sourceCounts = (body: SearchResponse) =>
    Object.fromEntries(body.hits.filter(h => h.type === 'source').map(h => [h.id, h.matchingPassages]));

  test('past the limit the first passages in storage order are ranked and the answer says so; never-send is left out first', async () => {
    // Stored in this order: three passages of `first`, three of the never-send `private`, two of `later`.
    const { source: first } = await post('Quillfern first', [
      'The quillfern report lists the north shelf.', 'A second quillfern note about watering.', 'Third: quillfern cuttings root in water.',
    ]);
    const { source: never } = await post('Quillfern private', [
      'Private quillfern costs for the shelf.', 'Private quillfern supplier terms.', 'Private quillfern order dates.',
    ], false);
    const { source: later } = await post('Quillfern later', [
      'Later quillfern lanternwick trial.', 'Later quillfern lanternwick results.',
    ]);

    // Eight passages match; the first five stored (three of `first`, two of `private`) are ranked.
    const plain = (await search('quillfern')).body;
    assert.equal(plain.truncated, true);
    assert.equal(plain.rankLimit, LIMIT);
    assert.deepEqual(sourceCounts(plain), { [first.id]: 3, [never.id]: 2 }, 'matchingPassages counts among the passages ranked');
    assert.deepEqual((await search('quillfern')).body, plain, 'the same database gives the same answer');

    // In AI context the never-send source is left out before the limit: five passages remain, all ranked, not cut.
    const { body: forAi, headers } = await search('quillfern', AI);
    assert.equal(forAi.truncated, false, 'never-send passages never count towards the limit');
    assert.equal(forAi.rankLimit, LIMIT);
    assert.deepEqual(sourceCounts(forAi), { [first.id]: 3, [later.id]: 2 });
    assert.ok(!forAi.hits.some(h => h.id === never.id));
    assert.doesNotMatch(JSON.stringify(forAi), /private/i, 'no never-send title or text in the AI-context answer');
    assert.equal(headers.get(WITHHELD_HEADER), null, 'no count of what was left out');

    // Fewer matches than the limit: nothing cut, every match counted.
    const narrow = (await search('quillfern lanternwick')).body;
    assert.equal(narrow.truncated, false);
    assert.deepEqual(sourceCounts(narrow), { [later.id]: 2 });
    const none = (await search(`nomatch${run.replace(/[^a-z]/g, '')}zz`)).body;
    assert.deepEqual([none.hits, none.truncated, none.rankLimit], [[], false, LIMIT]);
  });

  test('for a phrase the limit counts the passages holding all its words; the phrase is checked among them', async () => {
    // Six passages hold both words; only the first and the last have them side by side.
    const { source, content } = await post('Ambergate probe', [
      'The ambergate stonewick bridge opens at dawn.',
      'Ambergate lies far from stonewick.', 'Stonewick trades with ambergate.', 'Ambergate, then stonewick.',
      'From stonewick to ambergate.', 'The ambergate stonewick ferry runs hourly.',
    ]);
    const phrase = (await search('"ambergate stonewick"')).body;
    assert.equal(phrase.truncated, true, 'more than five passages hold both words');
    assert.deepEqual(sourceCounts(phrase), { [source.id]: 1 }, 'of the first five holding both words, one has the phrase');
    const best = phrase.hits[0]!.passage!;
    assert.equal(content.slice(best.startChar, best.endChar), 'The ambergate stonewick bridge opens at dawn.');
    const words = (await search('ambergate stonewick')).body;
    assert.equal(words.truncated, true);
    assert.deepEqual(sourceCounts(words), { [source.id]: LIMIT });
    // A negated phrase stays a phrase (read as "both words" it would leave real matches out).
    const without = (await search('stonewick -"ambergate stonewick"')).body;
    assert.equal(without.truncated, false);
    assert.deepEqual(sourceCounts(without), { [source.id]: 4 });

    // No kept passage has the phrase, but more hold its words: nothing found, and the answer still says it was cut.
    await post('Bracken probe', [
      'Brackenmoor lies past vellumhill.', 'Vellumhill sells to brackenmoor.', 'Brackenmoor, then vellumhill.',
      'From vellumhill to brackenmoor.', 'Brackenmoor and the vellumhill road.', 'The brackenmoor vellumhill fair.',
    ]);
    const cutEmpty = (await search('"brackenmoor vellumhill"')).body;
    assert.deepEqual([cutEmpty.hits, cutEmpty.truncated, cutEmpty.rankLimit], [[], true, LIMIT]);
  });

  test('records are limited the same way, and records citing never-send sources are left out first in AI context', async () => {
    const { source: open, content: openText } = await post('Marrow notes', ['The greenhouse vents open at noon.']);
    const { source: closed, content: closedText } = await post('Marrow private notes', ['The greenhouse alarm code changes monthly.'], false);
    const cite = async (sourceId: string, text: string, needle: string, n: number) => {
      const startChar = text.indexOf(needle);
      const r = await c.post('/v1/records', {
        kind: 'fact', title: `Marrowlight finding ${n}`, statementMode: 'quoted', statedRole: 'owner',
        evidence: [{ sourceId, startChar, endChar: startChar + needle.length }],
      });
      assert.equal(r.status, 201, JSON.stringify(r.body).slice(0, 400));
      return r.body.id as string;
    };
    const allowed: string[] = [];
    for (let n = 1; n <= 3; n++) allowed.push(await cite(open.id, openText, 'vents open at noon', n));
    const derived: string[] = [];
    for (let n = 4; n <= 6; n++) derived.push(await cite(closed.id, closedText, 'alarm code changes', n));

    // Six records match: five are ranked, the answer says the list was cut. No passage contains the word.
    const plain = (await search('marrowlight')).body;
    const recordIds = plain.hits.filter(h => h.type === 'record').map(h => h.id);
    assert.equal(plain.truncated, true);
    assert.equal(recordIds.length, LIMIT);
    assert.ok(recordIds.every(id => [...allowed, ...derived].includes(id)));
    assert.equal(plain.hits.filter(h => h.type === 'source').length, 0);

    // In AI context the three records quoting the never-send source are left out before the limit.
    const forAi = (await search('marrowlight', AI)).body;
    assert.equal(forAi.truncated, false);
    assert.deepEqual(forAi.hits.map(h => h.id).sort(), [...allowed].sort());
  });
  test('the MCP tool poii_search says when the list was cut and to narrow the query; never-send never makes it say so', async () => {
    // The two ways the tool reaches the API: the connector answers it in-process for an assistant actor (as
    // connector.controller.ts builds it; the OAuth flow is connector.api.test.ts's), and the stdio server calls
    // GET /v1/search over HTTP with X-POII-AI-Context: 1 (apps/mcp/src/api.ts; the local owner here, no token).
    const identity = await api!.ports.identity.resolve({ headers: {} });
    const assistant = (await api!.db.orm.insert(actor).values({
      id: newId(), workspaceId: identity.workspace.id, kind: 'ai_assistant', displayName: `Search cut assistant ${run}`, authority: null,
      details: { via: 'connector', model: null, modelStatus: 'not_stated' },
    }).returning())[0]!;
    const ctx: RequestContext = {
      actor: { ...assistant, connector: { scopes: ['read'] } }, workspace: identity.workspace, requestId: `search-cut-${run}`,
    };
    const app = api!.app;
    const inProcess = connectorReads({
      views: app.get(ViewsService), search: app.get(SearchService), records: app.get(RecordsService),
      sources: app.get(SourcesService), exports: app.get(ExportsService),
    }, ctx);
    const overHttp: ApiGet = async (path, query = {}) => {
      const url = new URL(`${api!.base}${path}`);
      for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
      const response = await fetch(url, { headers: { accept: 'application/json', [AI_CONTEXT_HEADER]: '1' } });
      const body = await response.json();
      return response.ok
        ? { ok: true, status: response.status, body, withheld: null }
        : { ok: false, status: response.status, error: body.error, message: body.message, requestId: body.requestId ?? null };
    };
    const noPost = async () => ({ ok: false as const, status: 404, error: 'not_found', message: 'Not offered here', requestId: null });
    const tools: Array<{ way: string; mcp: McpClient; close: () => Promise<void> }> = [];
    for (const [way, get] of [['connector', inProcess], ['stdio server over HTTP', overHttp]] as const) {
      const server = createPoiiServer({ get, post: noPost });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.connect(serverSide);
      const mcp = new McpClient({ name: 'poii-search-cut-test', version: '0.0.0' });
      await mcp.connect(clientSide);
      tools.push({ way, mcp, close: async () => { await mcp.close(); await server.close(); } });
    }
    const call = async (mcp: McpClient, query: string) => {
      const r = await mcp.callTool({ name: 'poii_search', arguments: { query, limit: 50 } }) as { isError?: boolean; content: Array<{ text: string }> };
      assert.notEqual(r.isError, true, r.content[0]!.text.slice(0, 400));
      return { text: r.content[0]!.text, json: JSON.parse(r.content[0]!.text) as Record<string, unknown> & { hits: Array<{ id: string }> } };
    };

    try {
      // Stored in this order: four allowed passages, three never-send ones.
      const { source: open } = await post('Wicklebarrow open', [
        'The wicklebarrow gate opens at six.', 'A wicklebarrow lamp is lit.', 'Wicklebarrow keys hang by the door.', 'Wicklebarrow rota for May.',
      ]);
      const { source: never } = await post('Wicklebarrow private', [
        'Private wicklebarrow payroll.', 'Private wicklebarrow lease terms.', 'Private wicklebarrow alarm notes.',
      ], false);

      for (const { way, mcp } of tools) {
        const { tools: listed } = await mcp.listTools();
        const description = listed.find(t => t.name === 'poii_search')!.description ?? '';
        assert.match(description, /no more than rankLimit passages holding all the words/, way);
        assert.match(description, /truncated: true and a note/, way);
        assert.match(description, /add another word to narrow the query/, way);

        // Seven passages hold the word, but in AI context the three never-send ones are left out before the limit:
        // four remain, all looked at, so the tool does not say the list was cut, and says nothing of what was left out.
        const four = await call(mcp, 'wicklebarrow');
        assert.deepEqual(Object.keys(four.json), ['query', 'hits', 'truncated', 'rankLimit'], way);
        assert.equal(four.json.truncated, false, way);
        assert.deepEqual(four.json.hits.map(h => h.id), [open.id], way);
        assert.ok(!four.text.includes(never.id) && !/private/i.test(four.text), `${way}: nothing never-send`);
      }

      // Two more allowed passages: six in AI context, more than five, so the answer is cut and the tool says so, with
      // the note before the hits. Nothing else is added: no count of what was not looked at or left out.
      const { source: later } = await post('Wicklebarrow later', ['Later wicklebarrow fennoweir trial.', 'Later wicklebarrow fennoweir results.']);
      // Two passages hold both words of a phrase only in the last of six: none of the first five has it.
      await post('Dunmarrow probe', [
        'Dunmarrow lies past quenwick.', 'Quenwick sells to dunmarrow.', 'Dunmarrow, then quenwick.',
        'From quenwick to dunmarrow.', 'Dunmarrow and the quenwick road.', 'The dunmarrow quenwick fair.',
      ]);
      for (const { way, mcp } of tools) {
        const cut = await call(mcp, 'wicklebarrow');
        assert.deepEqual(Object.keys(cut.json), ['query', 'truncated', 'rankLimit', 'note', 'hits'], way);
        assert.equal(cut.json.truncated, true, way);
        assert.equal(cut.json.rankLimit, LIMIT, way);
        assert.equal(cut.json.note, searchCutNote(LIMIT, true), way);
        assert.equal(
          cut.json.note,
          'More than 5 passages contain these words, so these are the best matches among the first 5 found (mostly the earliest added); add another word to narrow the search.',
          way,
        );
        assert.deepEqual(cut.json.hits.map(h => h.id).sort(), [open.id, later.id].sort(), `${way}: the first five allowed passages`);
        assert.ok(!cut.text.includes(never.id) && !/private/i.test(cut.text), `${way}: nothing never-send`);

        // Narrower: two passages hold both words, nothing cut, no note.
        const narrow = await call(mcp, 'wicklebarrow fennoweir');
        assert.equal(narrow.json.truncated, false, way);
        assert.equal(narrow.json.note, undefined, way);
        assert.deepEqual(narrow.json.hits.map(h => h.id), [later.id], way);

        // A phrase found only past the limit: no hits, and the note says none of the first five matches.
        const none = await call(mcp, '"dunmarrow quenwick"');
        assert.deepEqual([none.json.hits, none.json.truncated, none.json.note], [[], true, searchCutNote(LIMIT, false)], way);
        assert.equal(
          none.json.note,
          'More than 5 passages contain these words and none of the first 5 found (mostly the earliest added) matches; add another word to narrow the search.',
        );
      }
      assert.equal(searchCutNote(5_000, true).includes('More than 5,000 passages'), true, 'the limit is written as the search page writes it');
    } finally {
      for (const tool of tools) await tool.close();
    }
  });
});
