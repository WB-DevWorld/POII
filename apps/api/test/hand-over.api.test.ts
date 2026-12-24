// The hand-over outline of a context pack (ADR-0008, ADR-0027): the records of the pack under five headings. Off by default.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ContextPackResponse, HandOver, MeResponse, RecordDetail, SourceView } from '@poii/contracts';
import { config } from '../src/config.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

test('the switch: off unless true', () => {
  const read = (env: Record<string, string>) => config({ DATABASE_URL: 'postgres://x', ...env }).handOverEnabled;
  assert.deepEqual([read({}), read({ POII_HAND_OVER_ENABLED: 'false' }), read({ POII_HAND_OVER_ENABLED: 'true' })], [false, false, true]);
});

describe('hand-over outline (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let made = 0;

  before(async () => {
    fresh = await createFreshDatabase();
    on = await startApi(fresh.url, { POII_HAND_OVER_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(on.base);
  });
  after(async () => {
    await on?.close();
    await off?.close();
    await fresh?.drop();
  });

  const ok = async (reply: Promise<{ status: number; body: unknown }>) => {
    const r = await reply;
    assert.ok(r.status < 300, JSON.stringify(r.body));
    return r.body;
  };
  async function body(kind: string, title: string, extra: object = {}, source: object = {}) {
    const content = `Line number ${++made} of the test.\n`;
    const s = SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title: `Source ${made}`, content, ...source })));
    return { kind, title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: s.id, ...span(content, content.trim()) }], ...extra };
  }
  const create = async (kind: string, title: string, extra: object = {}, source: object = {}) =>
    RecordDetail.parse(await ok(c.post('/v1/records', await body(kind, title, extra, source))));
  async function confirmed(kind: string, title: string, extra: object = {}, source: object = {}) {
    const r = await create(kind, title, extra, source);
    await ok(c.post(`/v1/records/${r.id}/confirm`, {}));
    return r.id;
  }
  const pack = async (request: object) => ContextPackResponse.parse(await ok(c.post('/v1/exports/context-pack', { outline: 'hand_over', reviewStates: [], ...request })));
  const outline = (p: ContextPackResponse) => HandOver.parse(p.json.handOver);

  test('off: asking for it is refused, and a pack without it is as before', async () => {
    const plain = client(off!.base);
    const refused = await plain.post('/v1/exports/context-pack', { outline: 'hand_over' });
    assert.deepEqual([refused.status, refused.body.error], [400, 'not_switched_on']);
    assert.equal('handOver' in ((await plain.get('/v1/me')).body as object), false);
    assert.equal(MeResponse.parse((await c.get('/v1/me')).body).handOver, true);
    const without = ContextPackResponse.parse(await ok(c.post('/v1/exports/context-pack', {})));
    assert.equal('handOver' in without.json, false);
    assert.ok(!without.markdown.includes('## Hand-over'));
    assert.equal('outline' in without.manifest.selection, false);
  });

  test('every record stands under the headings that fit it', async () => {
    const seen = { lifecycleStatus: 'observed', observedAt: '2026-11-02T09:00:00.000Z', observedAtStatus: 'known' };
    const need = await confirmed('requirement', 'The gate must close by itself');
    const built = await confirmed('decision', 'Fit a spring', { lifecycleStatus: 'implemented' });
    const working = await confirmed('decision', 'Fit a lamp', seen);
    const fact = await confirmed('fact', 'The post is oak');
    const old = await confirmed('decision', 'Paint it green', { lifecycleStatus: 'decided' });
    const next = RecordDetail.parse(await ok(c.post(`/v1/records/${old}/supersede`, await body('decision', 'Paint it blue', { lifecycleStatus: 'decided' })))).id;
    await ok(c.post(`/v1/records/${next}/confirm`, {}));
    const turned = (await create('decision', 'Buy a new gate')).id;
    await ok(c.post(`/v1/records/${turned}/reject`, { reason: 'Too dear.' }));
    const waiting = (await create('decision', 'Move the post')).id;
    const question = await confirmed('question', 'Who holds the key?');

    const p = await pack({});
    const h = outline(p);
    const sorted = (ids: string[]) => [...ids].sort();
    assert.deepEqual(h.meant, [need]);
    assert.deepEqual(sorted(h.decided), sorted([built, working, next]));
    assert.deepEqual(h.replaced, [{ recordId: old, byRecordId: next }]);
    assert.deepEqual(h.turnedDown, [turned]);
    assert.deepEqual(sorted(h.exists), sorted([built, working, fact]));
    assert.deepEqual(h.checked, [{ recordId: working, observedAt: seen.observedAt }]);
    const why = new Map(h.missing.map(m => [m.recordId, m.reasons]));
    assert.deepEqual(why.get(built), ['not_seen_working']);
    assert.deepEqual(why.get(next), ['not_built']);
    assert.deepEqual(why.get(waiting), ['awaiting_review']);
    assert.deepEqual(why.get(question), ['open_question']);
    assert.equal(why.has(working) || why.has(fact) || why.has(old) || why.has(turned), false);

    const at = ['## Hand-over', '### 1. What was meant', '### 2. What was decided and replaced', '### 3. What exists', '### 4. What was checked', '### 5. What is missing', '## Sources', '## Records ('].map(x => p.markdown.indexOf(x));
    assert.ok(at.every((x, i) => x > (at[i - 1] ?? -1)), 'the outline comes first, in order, and the full records follow');
    assert.ok(p.markdown.includes(`- Paint it green — record \`${old}\` — replaced by \`${next}\``));
    assert.deepEqual((await ok(c.get(`/v1/exports/${p.exportRunId}`))), p, 'the stored pack opens as it was made');
  });

  test('a pack of nothing says so under every heading', async () => {
    const p = await pack({ recordIds: [] });
    assert.equal(outline(p).missing.length, 0);
    for (const line of ['No requirement in this pack.', 'No decision in this pack.', 'Nobody recorded seeing any of this in practice.']) assert.ok(p.markdown.includes(line));
  });

  test('a pack for an AI counts what was withheld and never names it', async () => {
    const id = await confirmed('requirement', 'The private need', {}, { aiAllowed: false });
    const p = await pack({ destination: 'ai', recordIds: [id] });
    assert.deepEqual([outline(p).meant, outline(p).leftOut.records], [[], 1]);
    assert.ok(!JSON.stringify(p).includes('The private need'));
    assert.ok(p.markdown.includes('- Records withheld from this pack: 1'));
  });

  test('a deleted source is named as a missing passage', async () => {
    const r = await create('requirement', 'The need with a lost source');
    await ok(c.post(`/v1/records/${r.id}/confirm`, {}));
    assert.ok((await c.del(`/v1/sources/${r.evidence[0]!.sourceId}`)).status < 300);
    const h = outline(await pack({ recordIds: [r.id] }));
    assert.ok(h.missing[0]!.reasons.includes('evidence_missing'));
    assert.equal(h.leftOut.sourcesUnavailable, 1);
  });
});
