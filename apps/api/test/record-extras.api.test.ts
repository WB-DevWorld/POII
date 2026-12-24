// Two optional fields of a record (ADR-0027), through HTTP against a fresh database: what would reopen a rejected
// record (POII_REOPEN_WHEN_ENABLED) and how exact a time is (POII_DATE_PRECISION_ENABLED). Both off by default: then
// they are refused, never silently dropped, and no answer changes. What was stored stays readable after switching off.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ContextPackResponse, MeResponse, RecordDetail, RuledOutResponse, SourceView } from '@poii/contracts';
import { config } from '../src/config.js';
import { DEFAULT_TIMES, mergeTimes } from '../src/domain/times.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const CONTENT = 'Extras fixture (fictional).\nThe wharf was built in 1984.\nWe could rent the crane.\nWe could buy the crane.\n';
const BUILT = '1984-01-01T00:00:00.000Z';

test('the switches: off unless true', () => {
  const read = (env: Record<string, string>) => config({ DATABASE_URL: 'postgres://x', ...env });
  assert.deepEqual([read({}).reopenWhenEnabled, read({}).datePrecisionEnabled], [false, false]);
  assert.equal(read({ POII_REOPEN_WHEN_ENABLED: 'true' }).reopenWhenEnabled, true);
  assert.equal(read({ POII_DATE_PRECISION_ENABLED: 'true' }).datePrecisionEnabled, true);
  assert.throws(() => read({ POII_DATE_PRECISION_ENABLED: 'day' }), /must be true or false/);
});

test('how exact a time is belongs to that time: a new time does not inherit it, and only a known one has it', () => {
  const year = mergeTimes(DEFAULT_TIMES, { effectiveAt: BUILT, effectiveAtPrecision: 'year' }, true);
  assert.equal(year.effectiveAtPrecision, 'year');
  assert.equal(year.observedAtPrecision, null);
  assert.equal(mergeTimes(year, {}).effectiveAtPrecision, 'year', 'left alone');
  assert.equal(mergeTimes(year, { effectiveAt: BUILT }).effectiveAtPrecision, 'year', 'the same time sent again');
  assert.equal(mergeTimes(year, { effectiveAt: '1985-06-01T00:00:00.000Z' }).effectiveAtPrecision, null, 'another time');
  assert.equal(mergeTimes(year, { effectiveAtPrecision: null }).effectiveAtPrecision, null, 'taken away');
  assert.equal(mergeTimes(year, { effectiveAt: null, effectiveAtStatus: 'unknown' }).effectiveAtPrecision, null);
  assert.throws(() => mergeTimes(DEFAULT_TIMES, { effectiveAtPrecision: 'day' }, true), /needs effectiveAtStatus known/);
});

describe('what would reopen a record, and how exact a time is (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let o: Client;
  let source: SourceView;

  before(async () => {
    fresh = await createFreshDatabase();
    on = await startApi(fresh.url, { POII_REOPEN_WHEN_ENABLED: 'true', POII_DATE_PRECISION_ENABLED: 'true', POII_RULED_OUT_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(on.base);
    o = client(off.base);
    source = SourceView.parse((await c.post('/v1/sources', { kind: 'paste', title: 'Wharf', content: CONTENT })).body);
  });
  after(async () => {
    await on?.close();
    await off?.close();
    await fresh?.drop();
  });

  const body = (needle: string, title: string, extra: object = {}) => ({
    kind: 'fact', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.id, ...span(CONTENT, needle) }], ...extra,
  });
  async function make(needle: string, title: string, extra: object = {}): Promise<RecordDetail> {
    const r = await c.post('/v1/records', body(needle, title, extra));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }

  test('the web app learns from GET /v1/me what to ask for; while off nothing is added', async () => {
    assert.deepEqual(MeResponse.parse((await c.get('/v1/me')).body).recordExtras, ['reopen_when', 'date_precision']);
    assert.ok(!('recordExtras' in (await o.get('/v1/me')).body));
  });

  test('while off both are refused by name, and a record without them looks as it always did', async () => {
    const refused = await o.post('/v1/records', body('built in 1984', 'Built', { effectiveAt: BUILT, effectiveAtPrecision: 'year' }));
    assert.deepEqual([refused.status, refused.body.error], [400, 'not_switched_on']);
    const plain = RecordDetail.parse((await o.post('/v1/records', body('built in 1984', 'Built in 1984', { effectiveAt: BUILT }))).body);
    const reject = await o.post(`/v1/records/${plain.id}/reject`, { reason: 'No.', reopenWhen: 'Later' });
    assert.deepEqual([reject.status, reject.body.error], [400, 'not_switched_on']);
    const raw = (await o.get(`/v1/records/${plain.id}`)).body as Record<string, unknown> & { versions: Array<{ snapshot: object }> };
    assert.equal(raw.reviewState, 'candidate', 'the refused rejection did nothing');
    for (const key of ['reopenWhen', 'effectiveAtPrecision', 'observedAtPrecision']) {
      assert.ok(!(key in raw) && !(key in raw.versions[0]!.snapshot), key);
    }
  });

  test('a rejection keeps what would reopen it: on the record, in its history, and in "already ruled out?"', async () => {
    const rent = await make('rent the crane', 'Rent the crane');
    const when = 'The owner of the crane lowers the weekly rate';
    const r = RecordDetail.parse((await c.post(`/v1/records/${rent.id}/reject`, { reason: 'Too dear.', reopenWhen: `  ${when} ` })).body);
    assert.deepEqual([r.rejectionReason, r.reopenWhen], ['Too dear.', when]);
    assert.equal(r.versions.at(-1)!.snapshot.reopenWhen, when);
    const buy = await make('buy the crane', 'Buy the crane');
    await c.post(`/v1/records/${buy.id}/reject`, { reason: 'No room.' });
    const items = RuledOutResponse.parse((await c.get('/v1/ruled-out?q=crane')).body).items;
    assert.deepEqual(new Map(items.map(i => [i.id, i.reopenWhen])), new Map([[rent.id, when], [buy.id, undefined]]));
    assert.equal((await c.post(`/v1/records/${buy.id}/reject`, { reason: 'x', reopenWhen: '   ' })).status, 400);
    assert.equal(RecordDetail.parse((await o.get(`/v1/records/${rent.id}`)).body).reopenWhen, when, 'still shown after switching off');
  });

  test('how exact a time is travels to the record, a pack and a replacement, and a new time starts without it', async () => {
    const wharf = await make('built in 1984', 'The wharf is from 1984', { effectiveAt: BUILT, effectiveAtPrecision: 'year' });
    assert.equal(wharf.effectiveAtPrecision, 'year');
    assert.equal((await c.post(`/v1/records/${wharf.id}/confirm`, {})).status < 300, true);
    const pack = ContextPackResponse.parse((await c.post('/v1/exports/context-pack', { recordIds: [wharf.id] })).body);
    assert.ok(pack.markdown.includes(`effective: ${BUILT} (known, exact to the year); observed: — (not_applicable)`), pack.markdown);

    // Switched off afterwards: what is there can be kept, repeated in a replacement and taken away, but not added.
    const same = await o.patch(`/v1/records/${wharf.id}`, { effectiveAt: BUILT, effectiveAtStatus: 'known', effectiveAtPrecision: 'year' });
    assert.deepEqual([same.status, same.body.effectiveAtPrecision], [200, 'year']);
    assert.equal((await o.patch(`/v1/records/${wharf.id}`, { effectiveAtPrecision: 'day' })).body.error, 'not_switched_on');
    const next = await o.post(`/v1/records/${wharf.id}/supersede`, body('built in 1984', 'The wharf is from 1984, rebuilt', { effectiveAt: BUILT, effectiveAtPrecision: 'year' }));
    assert.deepEqual([next.status, next.body.effectiveAtPrecision], [201, 'year'], JSON.stringify(next.body));

    const seen = RecordDetail.parse((await c.post(`/v1/records/${wharf.id}/status`, {
      lifecycleStatus: 'observed', observedAt: '2026-03-04T00:00:00.000Z', observedAtStatus: 'known', observedAtPrecision: 'day',
    })).body);
    assert.deepEqual([seen.observedAtPrecision, seen.effectiveAtPrecision], ['day', 'year']);
    const moved = RecordDetail.parse((await c.patch(`/v1/records/${wharf.id}`, { effectiveAt: '1985-02-01T00:00:00.000Z' })).body);
    assert.equal(moved.effectiveAtPrecision, undefined);
    assert.equal((await c.patch(`/v1/records/${wharf.id}`, { effectiveAtPrecision: 'week' })).status, 400);
  });
});
