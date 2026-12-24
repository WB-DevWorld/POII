// When a record ended, and until when it is meant to hold (POII_RECORD_END_ENABLED, ADR-0027). Off by default. The dates
// stand beside the record everywhere; what counts as current stays with confirmation and replacement.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ContextPackResponse, MeResponse, RecordDetail, SourceView } from '@poii/contracts';
import type { PackRecord } from '../src/domain/context-pack.js';
import { config } from '../src/config.js';
import { download, makeBackup, runJob, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const CONTENT = 'Rent the shed from March.\nPaint the shed red.\n';
const START = '2026-03-01T00:00:00.000Z';
const ENDED = '2026-11-02T00:00:00.000Z';
const UNTIL = '2027-06-30T00:00:00.000Z';

test('the switch: off unless true', () => {
  const read = (env: Record<string, string>) => config({ DATABASE_URL: 'postgres://x', ...env }).recordEndEnabled;
  assert.deepEqual([read({}), read({ POII_RECORD_END_ENABLED: 'false' }), read({ POII_RECORD_END_ENABLED: 'true' })], [false, false, true]);
});

describe('when a record ended (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let o: Client;
  let source: SourceView;

  before(async () => {
    fresh = await createFreshDatabase();
    on = await startApi(fresh.url, { POII_RECORD_END_ENABLED: 'true', POII_PACK_CHECK_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(on.base);
    o = client(off.base);
    source = SourceView.parse((await c.post('/v1/sources', { kind: 'paste', title: 'Shed', content: CONTENT })).body);
  });
  after(async () => {
    await on?.close();
    await off?.close();
    await fresh?.drop();
  });

  async function make(needle: string, title: string, confirm = true): Promise<RecordDetail> {
    const r = await c.post('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', effectiveAt: START, evidence: [{ sourceId: source.id, ...span(CONTENT, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    if (confirm) assert.ok((await c.post(`/v1/records/${r.body.id}/confirm`, {})).status < 300);
    return RecordDetail.parse(r.body);
  }

  test('off: no route, no word of it in /v1/me, and a record looks as it always did', async () => {
    const r = await make('Paint the shed red.', 'Paint it red', false);
    assert.equal((await o.post(`/v1/records/${r.id}/end`, { endedAt: ENDED })).status, 404);
    assert.ok(!('recordExtras' in (await o.get('/v1/me')).body));
    assert.deepEqual(MeResponse.parse((await c.get('/v1/me')).body).recordExtras, ['ended_on']);
    const raw = (await o.get(`/v1/records/${r.id}`)).body as Record<string, unknown> & { versions: Array<{ snapshot: object }> };
    for (const key of ['endedAt', 'trueUntil']) assert.ok(!(key in raw) && !(key in raw.versions[0]!.snapshot), key);
  });

  test('the dates go to the record, its history and packs, and it still counts as current', async () => {
    const r = await make('Rent the shed from March.', 'Rent the shed');
    const before = ContextPackResponse.parse((await c.post('/v1/exports/context-pack', { recordIds: [r.id] })).body);
    assert.ok(!before.markdown.includes('ended:') && !JSON.stringify(before.json).includes('endedAt'));

    const planned = RecordDetail.parse((await c.post(`/v1/records/${r.id}/end`, { trueUntil: UNTIL })).body);
    assert.deepEqual([planned.trueUntil, planned.endedAt], [UNTIL, undefined]);
    const ended = RecordDetail.parse((await c.post(`/v1/records/${r.id}/end`, { endedAt: ENDED, note: 'The owner sold it.' })).body);
    assert.deepEqual([ended.trueUntil, ended.endedAt, ended.reviewState], [UNTIL, ENDED, 'confirmed']);
    assert.deepEqual([ended.versions.at(-1)!.snapshot.endedAt, ended.versions.length], [ENDED, planned.versions.length + 1]);
    await c.post(`/v1/records/${r.id}/end`, { endedAt: ENDED });
    assert.equal(RecordDetail.parse((await c.get(`/v1/records/${r.id}`)).body).versions.length, ended.versions.length, 'the same date again is no new version');

    const pack = ContextPackResponse.parse((await c.post('/v1/exports/context-pack', { recordIds: [r.id] })).body);
    const packed = (pack.json.records as PackRecord[])[0]!;
    assert.deepEqual([packed.current, packed.times.endedAt, packed.times.trueUntil], [true, ENDED, UNTIL]);
    assert.ok(pack.markdown.includes(`; ended: ${ENDED} (no longer true since then); meant to be true until: ${UNTIL}`));
    assert.deepEqual((await c.get(`/v1/exports/${before.exportRunId}/still-current`)).body.changed[0].changes, ['details_changed']);

    const shown = RecordDetail.parse((await o.get(`/v1/records/${r.id}`)).body);
    assert.equal(shown.endedAt, ENDED, 'still shown after switching off');
    const taken = RecordDetail.parse((await c.post(`/v1/records/${r.id}/end`, { endedAt: null, trueUntil: null })).body);
    assert.deepEqual([taken.endedAt, taken.trueUntil], [undefined, undefined]);
  });

  test('what makes no sense is refused by name', async () => {
    const r = await make('Paint the shed red.', 'Paint it dark red', false);
    const end = async (body: object) => {
      const reply = await c.post(`/v1/records/${r.id}/end`, body);
      return [reply.status, reply.body.error];
    };
    assert.deepEqual(await end({ endedAt: new Date(Date.now() + 86_400_000).toISOString() }), [400, 'end_in_the_future']);
    assert.deepEqual(await end({ endedAt: '2026-02-01T00:00:00.000Z' }), [400, 'end_before_start']);
    assert.deepEqual(await end({ trueUntil: '2026-02-01T00:00:00.000Z' }), [400, 'end_before_start']);
    assert.equal((await end({}))[0], 400);
    assert.ok((await c.post(`/v1/records/${r.id}/reject`, { reason: 'No.' })).status < 300);
    assert.deepEqual(await end({ endedAt: ENDED }), [409, 'already_rejected']);
  });

  test('a backup restored into an empty install keeps the dates, also where the feature is off', async () => {
    const r = await make('Paint the shed red.', 'Paint it again');
    assert.equal((await c.post(`/v1/records/${r.id}/end`, { endedAt: ENDED, trueUntil: UNTIL })).status, 200);
    const { backupId } = await makeBackup(on!, c);
    const { bytes } = await download(on!, backupId);
    const empty = await createFreshDatabase();
    const other = await startApi(empty.url);
    try {
      const n = client(other.base);
      const upload = await uploadFile(other, n, bytes);
      const queued = await n.post('/v1/restore', { uploadId: upload.id });
      const job = await runJob(other, n, queued.body.id);
      assert.equal(job.status, 'succeeded', JSON.stringify(job));
      const { rows } = await other.db.pool.query('SELECT ended_at, true_until FROM record WHERE id = $1', [r.id]);
      assert.deepEqual([rows[0].ended_at.toISOString(), rows[0].true_until.toISOString()], [ENDED, UNTIL]);
    } finally {
      await other.close();
      await empty.drop();
    }
  });

  test('a backup document from before these dates existed still restores', async () => {
    const document = (await c.post('/v1/backup', {})).body as { records: Array<Record<string, unknown>> };
    for (const row of document.records) {
      delete row.endedAt;
      delete row.trueUntil;
    }
    const empty = await createFreshDatabase();
    const other = await startApi(empty.url);
    try {
      const reply = await client(other.base).post('/v1/restore', { backup: document });
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      const { rows } = await other.db.pool.query('SELECT count(*)::int AS n, count(ended_at)::int AS ended FROM record');
      assert.deepEqual(rows[0], { n: document.records.length, ended: 0 });
    } finally {
      await other.close();
      await empty.drop();
    }
  });
});
