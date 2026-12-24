// Checking a record again (owner request 2026-12-23): outcomes, review dates and the list of records due for a check.
// Through HTTP against a fresh database with AI and peers off. Off by default: without POII_REVIEWS_ENABLED=true the
// routes do not exist. A check never changes the record, its approval or what counts now.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { CreatedTokenResponse, DueReviewsResponse, RecordDetail, RecordReviewView, RecordReviewsResponse, SourceView } from '@poii/contracts';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;
const CONTENT = [
  'Review fixture (fictional).',
  'We decided to ship the export button in March.',
  'We decided to keep the nightly backup at 03:15.',
  'We decided to use one database per workspace.',
  'Maybe we move the queue later.',
].join('\n');

describe('checking records again (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let source: SourceView;

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url, { POII_REVIEWS_ENABLED: 'true' });
    off = await startApi(fresh.url);
    c = client(api.base);
    const pasted = await c.post('/v1/sources', { title: 'Review fixture', kind: 'paste', content: CONTENT });
    assert.equal(pasted.status, 201, JSON.stringify(pasted.body));
    source = SourceView.parse(pasted.body);
  });

  after(async () => {
    await off?.close();
    await api?.close();
    await fresh?.drop();
  });

  async function decision(needle: string, confirm = true): Promise<RecordDetail> {
    const r = await c.post('/v1/records', {
      kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      evidence: [{ sourceId: source.id, ...span(CONTENT, needle) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    if (!confirm) return RecordDetail.parse(r.body);
    const confirmed = await c.post(`/v1/records/${r.body.id}/confirm`, {});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    return RecordDetail.parse(confirmed.body);
  }

  /** Moves a record's approvals (and checks) back in time, as if it had been confirmed `days` ago. */
  async function age(recordId: string, days: number) {
    await api!.db.pool.query(`UPDATE approval SET approved_at = now() - make_interval(days => $2) WHERE record_id = $1`, [recordId, days]);
    await api!.db.pool.query(`UPDATE record_review SET reviewed_at = now() - make_interval(days => $2) WHERE record_id = $1`, [recordId, days]);
  }

  async function due(query = ''): Promise<DueReviewsResponse> {
    const r = await c.get(`/v1/reviews/due${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return DueReviewsResponse.parse(r.body);
  }

  test('off by default: without POII_REVIEWS_ENABLED=true the routes do not exist', async () => {
    const o = client(off!.base);
    assert.equal((await o.get('/v1/reviews/due')).status, 404);
    const d = await decision('We decided to use one database per workspace.');
    assert.equal((await o.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds' })).status, 404);
  });

  test('a record unchecked for the stale period is due; a check makes it not due, and keeps the record as it was', async () => {
    const d = await decision('We decided to ship the export button in March.');
    assert.ok(!(await due()).items.some(i => i.record.id === d.id), 'just confirmed: not due');
    await age(d.id, 200);
    const before = await due();
    const item = before.items.find(i => i.record.id === d.id);
    assert.ok(item, 'unchecked for 200 days: due at the default 180');
    assert.equal(item.reason, 'unchecked');
    assert.equal(item.lastReviewedAt, null);
    assert.equal(before.staleDays, 180);
    assert.ok(!(await due('?staleDays=365')).items.some(i => i.record.id === d.id), 'not due at a 365-day period');

    const reviewed = await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds', note: 'Checked with the export logs.' });
    assert.equal(reviewed.status, 201, JSON.stringify(reviewed.body));
    const view = RecordReviewView.parse(reviewed.body);
    assert.equal(view.outcome, 'still_holds');
    assert.equal(view.authority, 'owner');
    assert.equal(view.nextReviewAt, null);
    assert.ok(!(await due()).items.some(i => i.record.id === d.id), 'checked now: not due');

    const after = RecordDetail.parse((await c.get(`/v1/records/${d.id}`)).body);
    assert.equal(after.versionNo, d.versionNo, 'a check never changes the record');
    assert.equal(after.reviewState, 'confirmed');
    assert.equal(after.approvals.length, d.approvals.length, 'a check is not an approval');
  });

  test('a date to check again: due once it has come, with the latest outcome; history is newest first and paged', async () => {
    const d = await decision('We decided to keep the nightly backup at 03:15.');
    const soon = new Date(Date.now() + 2 * DAY).toISOString();
    const first = await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'partly_holds', note: 'Runs at 03:20 now.', nextReviewAt: soon });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.ok(!(await due()).items.some(i => i.record.id === d.id), 'the date has not come');
    await api!.db.pool.query(`UPDATE record_review SET next_review_at = now() - interval '1 hour' WHERE record_id = $1`, [d.id]);
    const item = (await due()).items.find(i => i.record.id === d.id);
    assert.ok(item);
    assert.equal(item.reason, 'review_date');
    assert.equal(item.lastOutcome, 'partly_holds');

    // A date alone plans the next check and keeps the latest outcome.
    const later = new Date(Date.now() + 30 * DAY).toISOString();
    const planned = await c.post(`/v1/records/${d.id}/reviews`, { nextReviewAt: later });
    assert.equal(planned.status, 201, JSON.stringify(planned.body));
    assert.equal(RecordReviewView.parse(planned.body).outcome, null);
    assert.ok(!(await due()).items.some(i => i.record.id === d.id), 'planned for later: not due');

    const history = RecordReviewsResponse.parse((await c.get(`/v1/records/${d.id}/reviews?limit=1`)).body);
    assert.equal(history.total, 2);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0]!.id, RecordReviewView.parse(planned.body).id, 'newest first');
  });

  test('refusals: nothing to say, a past date, a record that does not count now, a too-large page', async () => {
    const d = await decision('Maybe we move the queue later.', false);
    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds' })).body.error, 'record_not_current', 'a candidate cannot be checked');
    const e = await decision('We decided to use one database per workspace.');
    assert.equal((await c.post(`/v1/records/${e.id}/reviews`, {})).status, 400);
    const past = await c.post(`/v1/records/${e.id}/reviews`, { outcome: 'still_holds', nextReviewAt: new Date(Date.now() - DAY).toISOString() });
    assert.equal(past.body.error, 'review_date_past');
    assert.equal((await c.get('/v1/reviews/due?limit=101')).status, 400, 'pages are capped at 100');
    assert.equal((await c.get('/v1/reviews/due?staleDays=5')).status, 400, 'the stale period is 30 to 730 days');
  });

  test('a token can read what is due but never check a record', async () => {
    const d = await decision('We decided to ship the export button in March.');
    const minted = CreatedTokenResponse.parse((await c.post('/v1/tokens', {
      name: 'reviews', scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    })).body);
    const t = { authorization: `Bearer ${minted.secret}` };
    assert.equal((await c.get('/v1/reviews/due', t)).status, 200);
    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds' }, t)).status, 403);
  });

  test('the list of what is due is one query, whatever its length', async () => {
    for (let i = 0; i < 5; i++) {
      const d = await decision('We decided to use one database per workspace.');
      await age(d.id, 400);
    }
    const page = await due('?limit=2');
    assert.equal(page.items.length, 2);
    assert.ok(page.total >= 5);
    const sorted = [...page.items].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
    assert.deepEqual(page.items, sorted, 'the longest overdue first');
    const beyond = await due(`?offset=${page.total + 10}`);
    assert.equal(beyond.items.length, 0);
    assert.equal(beyond.total, page.total, 'the total is known past the end');
  });

  test('what a check was against: a passage, a link and what was seen; "could not tell" leaves it due', async () => {
    const d = await decision('We decided to keep the nightly backup at 03:15.');
    await age(d.id, 200);
    const needle = 'We decided to keep the nightly backup at 03:15.';
    const checked = await c.post(`/v1/records/${d.id}/reviews`, {
      outcome: 'could_not_tell', note: 'The job log was empty.',
      checkedAgainst: { sourceId: source.id, ...span(CONTENT, needle), url: 'https://status.example.com/backups', seen: 'production, build 2eb1984' },
    });
    assert.equal(checked.status, 201, JSON.stringify(checked.body));
    const view = RecordReviewView.parse(checked.body);
    assert.equal(view.checkedAgainst?.sourceId, source.id);
    assert.equal(view.checkedAgainst?.revisionNo, 1, 'the latest revision when none is named');
    assert.equal(view.checkedAgainst?.url, 'https://status.example.com/backups');
    assert.equal(view.checkedAgainst?.seen, 'production, build 2eb1984');
    const item = (await due()).items.find(i => i.record.id === d.id);
    assert.ok(item, '"could not tell" is not a verdict: still due');
    assert.equal(item.lastOutcome, 'could_not_tell');

    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds', checkedAgainst: { url: 'javascript:alert(1)' } })).status, 400, 'only http and https links');
    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds', checkedAgainst: { sourceId: source.id, startChar: 0, endChar: 999999 } })).body.error, 'checked_passage_outside');
    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds', checkedAgainst: { sourceId: '01a2a4f6-9f11-70c2-994b-67955c8bef2c' } })).body.error, 'checked_source_unknown');

    const privateText = 'Private fictional note.\nThe backup copy is in the partner vault.\n';
    const priv = await c.post('/v1/sources', { title: 'Private vault note', kind: 'paste', content: privateText, aiAllowed: false });
    assert.equal(priv.status, 201, JSON.stringify(priv.body));
    assert.equal((await c.post(`/v1/records/${d.id}/reviews`, { outcome: 'still_holds', note: 'Vault checked.', checkedAgainst: { sourceId: priv.body.id } })).status, 201);
    const people = RecordReviewsResponse.parse((await c.get(`/v1/records/${d.id}/reviews`)).body);
    assert.ok(people.items.some(r => r.note === 'Vault checked.'));
    const forAi = RecordReviewsResponse.parse((await c.get(`/v1/records/${d.id}/reviews`, { 'x-poii-ai-context': '1' })).body);
    assert.ok(!forAi.items.some(r => r.note === 'Vault checked.'), 'a check against a never-send source stays away from AI');
    assert.equal(forAi.total, people.total - 1);
  });
});
