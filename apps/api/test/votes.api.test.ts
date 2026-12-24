// Group proposals and votes (owner request 2026-12-23) under local-signin, with the owner and an invited approver and
// viewer, through HTTP against a fresh database. Off by default: without POII_VOTES_ENABLED=true the routes do not
// exist. A vote never confirms or rejects the record.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AcceptInvitationResponse, CreatedInvitationResponse, PollView, PollsResponse, RecordDetail } from '@poii/contracts';
import { session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, span, startApi, type TestApi } from './helpers.js';

const PASSWORD = 'a long member password';
const DAY = 24 * 60 * 60 * 1000;

describe('group proposals and votes (integration, local-signin)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let off: TestApi;
  let owner: Browserish;
  let approver: Browserish;
  let viewer: Browserish;
  let n = 0;

  async function join(role: 'approver' | 'viewer'): Promise<Browserish> {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login: `${role}${++n}_${Date.now() % 100000}`, password: PASSWORD, displayName: `${role} ${n}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    return browser;
  }

  async function candidate(text: string): Promise<RecordDetail> {
    const content = `Vote fixture (fictional) ${++n}\n${text}\n`;
    const source = await owner.post('/v1/sources', { title: `Vote ${n}`, kind: 'paste', content });
    assert.equal(source.status, 201, JSON.stringify(source.body));
    const r = await owner.post('/v1/records', {
      kind: 'decision', title: text, statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'proposed',
      evidence: [{ sourceId: source.body.id, ...span(content, text) }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url, { POII_VOTES_ENABLED: 'true' });
    off = await startApi(database.url);
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    approver = await join('approver');
    viewer = await join('viewer');
  });

  after(async () => {
    await off?.close();
    await api?.close();
    await database?.drop();
  });

  test('off by default: without POII_VOTES_ENABLED=true the routes do not exist', async () => {
    assert.equal((await fetch(`${off.base}/v1/polls`)).status, 404);
  });

  test('a record waiting for review is put to a vote; people vote and change their vote; the record is unchanged', async () => {
    const r = await candidate('We decided to move the release to Thursday.');
    const opened = await owner.post(`/v1/records/${r.id}/polls`, { question: 'Thursday instead of Tuesday?' });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const poll = PollView.parse(opened.body);
    assert.equal(poll.open, true);
    assert.deepEqual(poll.tally, { agree: 0, disagree: 0, abstain: 0 });
    assert.equal((await owner.post(`/v1/records/${r.id}/polls`, {})).body.error, 'vote_already_open', 'one open vote per record');

    const a = await approver.post(`/v1/polls/${poll.id}/vote`, { choice: 'disagree', reason: 'Thursday clashes with the board.' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    const o = PollView.parse((await owner.post(`/v1/polls/${poll.id}/vote`, { choice: 'agree' })).body);
    assert.deepEqual(o.tally, { agree: 1, disagree: 1, abstain: 0 });
    assert.equal(o.myChoice, 'agree');
    const changed = PollView.parse((await approver.post(`/v1/polls/${poll.id}/vote`, { choice: 'agree', reason: 'Board moved.' })).body);
    assert.deepEqual(changed.tally, { agree: 2, disagree: 0, abstain: 0 }, 'voting again replaces the vote');
    assert.equal(changed.votes.find(v => v.choice === 'agree' && v.reason === 'Board moved.')?.authority, 'delegated');

    assert.equal((await viewer.post(`/v1/polls/${poll.id}/vote`, { choice: 'agree' })).status, 403, 'a viewer cannot vote');
    assert.equal((await viewer.get(`/v1/polls/${poll.id}`)).status, 200, 'a viewer can see the vote');

    const closed = await owner.post(`/v1/polls/${poll.id}/close`, {});
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(PollView.parse(closed.body).open, false);
    assert.equal((await approver.post(`/v1/polls/${poll.id}/vote`, { choice: 'abstain' })).body.error, 'vote_closed');

    const after = RecordDetail.parse((await owner.get(`/v1/records/${r.id}`)).body);
    assert.equal(after.reviewState, 'candidate', 'a vote never confirms');
    assert.equal(after.approvals.length, 0);
    assert.equal(after.versionNo, r.versionNo);
  });

  test('a vote with a closing time stops by itself; only records waiting for review can be voted on', async () => {
    const r = await candidate('We decided to drop the cache.');
    const poll = PollView.parse((await owner.post(`/v1/records/${r.id}/polls`, { closesAt: new Date(Date.now() + DAY).toISOString() })).body);
    await api.db.pool.query(`UPDATE record_poll SET closes_at = now() - interval '1 minute' WHERE id = $1`, [poll.id]);
    assert.equal((await approver.post(`/v1/polls/${poll.id}/vote`, { choice: 'agree' })).body.error, 'vote_closed');
    const again = await owner.post(`/v1/records/${r.id}/polls`, {});
    assert.equal(again.status, 201, 'a vote past its closing time no longer holds the record');

    const confirmed = await candidate('We decided to keep the queue.');
    assert.equal((await owner.post(`/v1/records/${confirmed.id}/confirm`, {})).status, 200);
    assert.equal((await owner.post(`/v1/records/${confirmed.id}/polls`, {})).body.error, 'record_not_waiting');
    assert.equal((await owner.post(`/v1/records/${r.id}/polls`, { closesAt: new Date(Date.now() - DAY).toISOString() })).body.error, 'closes_in_past');
  });

  test('the list of open and closed votes is paged and capped', async () => {
    const open = PollsResponse.parse((await owner.get('/v1/polls?limit=1')).body);
    assert.equal(open.items.length, 1);
    assert.ok(open.total >= 1);
    const closed = PollsResponse.parse((await owner.get('/v1/polls?state=closed')).body);
    assert.ok(closed.items.every(p => !p.open));
    assert.ok(closed.total >= 2);
    assert.equal((await owner.get('/v1/polls?limit=51')).status, 400);
  });
});
