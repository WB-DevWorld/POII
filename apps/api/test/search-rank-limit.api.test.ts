// ADR-0015 §8, search at size: one search ranks at most POII_SEARCH_RANK_LIMIT matching passages, and separately as
// many records; the answer says when the list was cut (`truncated`, `rankLimit`). Through the real HTTP API on a fresh,
// migrated database, with the limit set to 5 so a handful of passages crosses it. Never-send material is left out
// before the limit in AI context, so it is neither returned nor counted. Fictional texts only.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, SearchResponse, SourceView, WITHHELD_HEADER } from '@poii/contracts';
import { config, DEFAULT_SEARCH_RANK_LIMIT } from '../src/config.js';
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
    const allowed = [];
    for (let n = 1; n <= 3; n++) allowed.push(await cite(open.id, openText, 'vents open at noon', n));
    const derived = [];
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
});
