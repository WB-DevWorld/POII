// ADR-0023 §5 and §4 through the real HTTP API on a fresh, migrated database, on the three public fixtures:
// "Decided now" as a filter of the records list (`GET /v1/records?current=true`) gives exactly the set of
// `GET /v1/decisions/current`, in the same order, each row with what that view says about it; and the exact count of
// what matches the list's filters (`GET /v1/records/count`), for the menu's "Waiting for review". Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, AiCurrentDecision, AiRecordListItem, CurrentDecision, RecordCountResponse, RecordDetail, RecordListItem, RecordSummary,
} from '@poii/contracts';
import { client, createFreshDatabase, fixture, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

describe('records that count now, and the count of a list (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let c: Client;

  const texts = { chain: fixture('decision-chain', 'current'), rate: fixture('intent-vs-observed', 'current'), price: fixture('price-conflict', 'current') };
  type Pasted = { id: string };
  let chain: Pasted;
  let rate: Pasted;
  let price: Pasted;
  const ids: Record<string, string> = {};

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const ev = (source: Pasted, text: string, needle: string, role: 'primary' | 'supporting' = 'primary') => ({ sourceId: source.id, ...span(text, needle), role });
  const create = async (body: Record<string, unknown>) => RecordDetail.parse(await ok(c.post('/v1/records', body), 201));
  const confirm = async (id: string, body: Record<string, unknown> = {}) => RecordDetail.parse(await ok(c.post(`/v1/records/${id}/confirm`, body)));

  const decisionsNow = async (headers?: Record<string, string>) => (await ok<unknown[]>(c.get('/v1/decisions/current', headers))).map(d => AiCurrentDecision.parse(d));
  const list = async (query: string, headers?: Record<string, string>) => ok<Array<Record<string, unknown>>>(c.get(`/v1/records?${query}`, headers));
  const count = async (query: string, headers?: Record<string, string>) =>
    RecordCountResponse.parse(await ok(c.get(`/v1/records/count${query ? `?${query}` : ''}`, headers))).total;

  /**
   * The proof: the filtered list and the current decisions are the same records in the same order, and each row says
   * what the decisions view says: the record, who confirmed it and with what authority, the chain it replaced, the
   * passage it rests on and whether it was seen in practice lately.
   */
  async function assertSameAsCurrentDecisions(headers?: Record<string, string>) {
    const decisions = await decisionsNow(headers);
    const rows = await list('kind=decision&current=true&limit=200', headers);
    assert.deepEqual(rows.map(r => r.id), decisions.map(d => d.record.id), 'the same decisions, in the same order');
    for (let i = 0; i < decisions.length; i++) {
      const d = decisions[i]!;
      const { current, primaryEvidence, filedIn, ...summary } = rows[i]!;
      if ('contentWithheld' in d) {
        assert.deepEqual(rows[i], d.record, 'a withheld decision: title and ids only, as in the decisions view');
        continue;
      }
      assert.deepEqual(summary, d.record, `${d.record.title}: the record`);
      // Serious gap 10: every row quotes the same passage as the decisions view, and says where it is filed.
      assert.deepEqual(primaryEvidence, d.primaryEvidence, `${d.record.title}: the passage it rests on`);
      assert.deepEqual(filedIn, d.filedIn, `${d.record.title}: where it is filed`);
      assert.deepEqual(current, { approval: d.approval, replaced: d.replaced, primaryEvidence: d.primaryEvidence, staleness: d.staleness }, `${d.record.title}: what the decisions view says about it`);
    }
    assert.equal(await count('kind=decision&current=true', headers), decisions.length, 'and the count of the filter is their number');
    return { decisions, rows };
  }

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    const paste = async (title: string, content: string) => ok<Pasted>(c.post('/v1/sources', { title, kind: 'paste', content, origin: { fixture: title } }), 201);
    chain = await paste('decision-chain', texts.chain);
    rate = await paste('intent-vs-observed', texts.rate);
    price = await paste('price-conflict', texts.price);
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  test('nothing confirmed yet: both are empty, and the count is zero', async () => {
    assert.deepEqual(await assertSameAsCurrentDecisions(), { decisions: [], rows: [] });
    assert.equal(await count('reviewState=candidate'), 0);
    assert.equal(await count(''), 0);
  });

  test('on the three fixtures the filtered list is exactly the current decisions, row by row', async () => {
    const jonas = await ok(c.post('/v1/actors', { kind: 'person', displayName: 'Jonas (head of purchasing)' }), 201);

    // decision-chain: BullMQ, replaced by NATS JetStream (a confirmed replacement), and a suggested replacement of that.
    const bull = await create({
      kind: 'decision', title: 'Lanternfish uses BullMQ', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      effectiveAt: '2026-03-04T16:02:00Z', evidence: [ev(chain, texts.chain, 'Decision: Lanternfish uses BullMQ on the existing Redis for release one.')],
    });
    await confirm(bull.id);
    const nats = RecordDetail.parse(await ok(c.post(`/v1/records/${bull.id}/supersede`, {
      kind: 'decision', title: 'Lanternfish moves to NATS JetStream from release two', statementMode: 'quoted', statedRole: 'owner',
      lifecycleStatus: 'decided', effectiveAt: '2026-05-19T11:40:00Z',
      evidence: [
        ev(chain, texts.chain, 'I recommend RabbitMQ.', 'supporting'),
        ev(chain, texts.chain, 'Decision: Lanternfish moves to NATS JetStream for order routing from release two.'),
      ],
    }), 201));
    await confirm(nats.id, { note: 'Go consumers cannot use BullMQ' });
    // A replacement that still waits for review: NATS keeps counting until someone confirms this one.
    const pending = RecordDetail.parse(await ok(c.post(`/v1/records/${nats.id}/supersede`, {
      kind: 'decision', title: 'Maybe RabbitMQ after all', statementMode: 'paraphrased', statedRole: 'owner',
      evidence: [ev(chain, texts.chain, 'You should adopt RabbitMQ for Lanternfish.')],
    }), 201));
    const rejected = await create({
      kind: 'decision', title: 'Adopt RabbitMQ', statementMode: 'paraphrased', statedRole: 'owner',
      evidence: [ev(chain, texts.chain, 'I recommend RabbitMQ.')],
    });
    await ok(c.post(`/v1/records/${rejected.id}/reject`, { reason: 'Answered by the BullMQ decision' }));

    // intent-vs-observed: the limit as decided, replaced through the approval's antecedent (not a supersede), and seen
    // in practice at a known time; a requirement and a fact that count now but are no decisions; an open question.
    const limit = await create({
      kind: 'decision', title: 'Partner tokens: 100 requests per minute', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      evidence: [ev(rate, texts.rate, 'Each partner token is limited to **100 requests per minute** on the public routing API.')],
    });
    await confirm(limit.id);
    const limitAgain = await create({
      kind: 'decision', title: 'Partner tokens stay at 100 requests per minute until the owner says otherwise', statementMode: 'paraphrased',
      statedRole: 'owner', lifecycleStatus: 'decided', evidence: [ev(rate, texts.rate, 'Which is right is unknown until the owner says so.')],
    });
    await confirm(limitAgain.id, { antecedentRecordId: limit.id });
    await ok(c.post(`/v1/records/${limitAgain.id}/status`, { lifecycleStatus: 'observed', observedAt: new Date(Date.now() - 86_400_000).toISOString(), observedAtStatus: 'known' }));
    const requirement = await create({
      kind: 'requirement', title: 'Partner tokens are rate limited', statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      evidence: [ev(rate, texts.rate, 'Each partner token is limited to **100 requests per minute** on the public routing API.')],
    });
    await confirm(requirement.id);
    const seen = await create({
      kind: 'fact', title: 'Staging gateway allows 1000 per minute', statementMode: 'quoted', statedRole: 'third_party', lifecycleStatus: 'observed',
      observedAt: '2026-06-02T14:07:00Z', evidence: [ev(rate, texts.rate, 'gateway: rate limit policy loaded: partner_token 1000 req/min, burst 200')],
    });
    await confirm(seen.id);
    const question = await create({
      kind: 'question', title: 'Which rate limit is right?', statementMode: 'paraphrased', statedRole: 'third_party',
      evidence: [ev(rate, texts.rate, 'Which is right is unknown until the owner says so.')],
    });

    // price-conflict: one confirmed decision, stated by someone else, seen in practice long ago; one that waits.
    const priceDecision = await create({
      kind: 'decision', title: 'Use EUR 12.40 per Type-B widget for Q3', statementMode: 'quoted', statedRole: 'third_party', statedByActorId: jonas.id,
      effectiveAt: '2026-07-15T00:00:00Z', lifecycleStatus: 'observed', observedAt: '2026-07-20T00:00:00Z',
      evidence: [ev(price, texts.price, 'We use **EUR 12.40** per Type-B widget for the Q3 budget and the first order of 500 units.')],
    });
    await confirm(priceDecision.id);
    const priceWaiting = await create({
      kind: 'decision', title: 'Order 500 Type-B widgets first', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [ev(price, texts.price, 'EUR 12.40')],
    });
    Object.assign(ids, {
      bull: bull.id, nats: nats.id, pending: pending.id, rejected: rejected.id, limit: limit.id, limitAgain: limitAgain.id,
      requirement: requirement.id, seen: seen.id, question: question.id, priceDecision: priceDecision.id, priceWaiting: priceWaiting.id,
    });

    const { decisions, rows } = await assertSameAsCurrentDecisions();
    // Newest first: the three that count, and none of the replaced, waiting or rejected ones.
    assert.deepEqual(rows.map(r => r.id), [priceDecision.id, limitAgain.id, nats.id]);
    const facts = new Map(rows.map(r => [r.id as string, RecordListItem.parse(r).current!]));

    // What the decisions page shows of each, now on the row. The replaced chain, either way of replacing:
    assert.deepEqual(facts.get(nats.id)!.replaced.map(r => r.id), [bull.id]);
    assert.deepEqual(facts.get(limitAgain.id)!.replaced.map(r => r.id), [limit.id]);
    assert.deepEqual(facts.get(priceDecision.id)!.replaced, []);
    // Who confirmed it, with what authority, and the note given:
    assert.equal(facts.get(nats.id)!.approval.authority, 'owner');
    assert.equal(facts.get(nats.id)!.approval.note, 'Go consumers cannot use BullMQ');
    assert.equal(facts.get(nats.id)!.approval.antecedentRecordId, bull.id);
    // The main evidence (the primary passage, not the first one), with the source's title, the lines and the anchor state:
    const main = facts.get(nats.id)!.primaryEvidence!;
    assert.equal(main.role, 'primary');
    assert.equal(main.sourceTitle, 'decision-chain');
    assert.equal(main.anchorResult, 'exact');
    assert.equal(main.available, true);
    assert.equal(texts.chain.slice(main.locator.startChar, main.locator.endChar), 'Decision: Lanternfish moves to NATS JetStream for order routing from release two.');
    assert.ok(main.locator.startLine >= 1 && main.locator.endLine >= main.locator.startLine);
    // Seen in practice lately, long ago, or never:
    assert.equal(facts.get(limitAgain.id)!.staleness.label, 'observed');
    assert.deepEqual(facts.get(priceDecision.id)!.staleness, { lastObservedAt: '2026-07-20T00:00:00.000Z', label: 'stale' });
    assert.deepEqual(facts.get(nats.id)!.staleness, { lastObservedAt: null, label: 'unknown' });
    // A replacement that waits does not replace: the row says so, as before.
    assert.equal(rows.find(r => r.id === nats.id)!.supersededByReviewState, 'candidate');
    assert.equal(decisions.length, 3);
  });

  test('the filter says what no other filter could; without it the list and its rows are as they were', async () => {
    // Confirmed decisions include the replaced ones: the reason the filter exists.
    const confirmed = await list('kind=decision&reviewState=confirmed&limit=200');
    assert.deepEqual(new Set(confirmed.map(r => r.id)), new Set([ids.priceDecision, ids.limitAgain, ids.limit, ids.nats, ids.bull]));
    // Rows asked for without the filter carry no `current`: the fields of a RecordSummary, with the passage each rests
    // on and where it is filed (serious gap 10), on every list, the waiting one included.
    // How exact a time is, and when a record ended (ADR-0027), are there only where someone said so, and nobody did here.
    const whenSaid = new Set(['effectiveAtPrecision', 'observedAtPrecision', 'endedAt', 'trueUntil']);
    const fields = [...Object.keys(RecordSummary.shape).filter(key => !whenSaid.has(key)), 'primaryEvidence', 'filedIn'].sort();
    for (const query of ['limit=200', 'kind=decision&reviewState=confirmed', 'current=false&limit=200', 'reviewState=candidate']) {
      for (const row of await list(query)) assert.deepEqual(Object.keys(row).sort(), fields, `${query}: ${String(row.title)}`);
    }
    const waiting = (await list('reviewState=candidate&limit=200')).map(r => RecordListItem.parse(r));
    assert.ok(waiting.length > 0);
    for (const row of waiting) {
      const detail = RecordDetail.parse(await ok(c.get(`/v1/records/${row.id}`)));
      const main = detail.evidence.find(e => e.role === 'primary') ?? detail.evidence[0] ?? null;
      assert.deepEqual(row.primaryEvidence, main, `${row.title}: the main passage of its evidence`);
      assert.ok(row.primaryEvidence?.locator.excerpt, `${row.title}: its words, to quote`);
      assert.deepEqual(row.filedIn, [], `${row.title}: its source is filed nowhere`);
    }
    assert.deepEqual(await list('current=false&limit=200'), await list('limit=200'), 'current=false is the same as leaving it out');

    // Every kind: what counts now, of any kind, each with its facts.
    const all = (await list('current=true&limit=200')).map(r => RecordListItem.parse(r));
    assert.deepEqual(all.map(r => r.id), [ids.priceDecision, ids.seen, ids.requirement, ids.limitAgain, ids.nats]);
    assert.ok(all.every(r => r.current && r.reviewState === 'confirmed' && r.supersededByReviewState !== 'confirmed'));
    assert.deepEqual((await list('kind=requirement&current=true')).map(r => r.id), [ids.requirement]);
    assert.deepEqual(await list('kind=question&current=true'), [], 'the question was never confirmed');

    // It combines with the other filters, as they combine with each other.
    assert.deepEqual((await list('current=true&lifecycleStatus=observed')).map(r => r.id), [ids.priceDecision, ids.seen, ids.limitAgain]);
    assert.deepEqual(await list('current=true&reviewState=candidate'), []);
    assert.deepEqual((await list(`current=true&sourceId=${price.id}`)).map(r => r.id), [ids.priceDecision]);

    // Paged like the list: one row a page walks the same order, and stops.
    const walked: unknown[] = [];
    for (let offset = 0; ; offset++) {
      const page = await list(`kind=decision&current=true&limit=1&offset=${offset}`);
      if (!page.length) break;
      assert.equal(page.length, 1);
      walked.push(page[0]!.id);
    }
    assert.deepEqual(walked, [ids.priceDecision, ids.limitAgain, ids.nats]);

    // Anything but true or false is refused.
    const bad = await c.get('/v1/records?current=yes');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'validation_failed');
  });

  test('the count of a list: exact past the largest page, for every filter, and "count" is never read as an id', async () => {
    assert.equal(await count('reviewState=candidate'), 3, 'the suggested replacement, the open question and the widget order');
    assert.equal(await count('reviewState=candidate&kind=decision'), 2);
    assert.equal(await count('reviewState=rejected'), 1);
    assert.equal(await count('current=true'), 5);
    assert.equal(await count(`sourceId=${price.id}`), 2);
    assert.equal(await count(`sourceId=${price.id}&reviewState=candidate`), 1);
    assert.equal(await count('sourceId=00000000-0000-4000-8000-000000000000'), 0, 'a source nothing quotes');
    assert.equal(await count(''), (await list('limit=200')).length);

    // More than one page can hold (200): the list is cut, the count is not.
    const extra = 203;
    for (let start = 0; start < extra; start += 20) {
      await Promise.all(Array.from({ length: Math.min(20, extra - start) }, (_, i) => create({
        kind: 'fact', title: `Widget note ${start + i + 1}`, statementMode: 'paraphrased', statedRole: 'third_party',
        evidence: [ev(price, texts.price, 'EUR 12.40')],
      })));
    }
    assert.equal((await list('reviewState=candidate&limit=200')).length, 200);
    assert.equal(await count('reviewState=candidate'), 3 + extra);
    assert.equal(await count('reviewState=candidate&kind=fact'), extra);
    // Confirming one moves it out of the count at once: nothing is cached.
    const one = (await list('reviewState=candidate&kind=fact&limit=1'))[0]!;
    await confirm(one.id as string);
    assert.equal(await count('reviewState=candidate'), 2 + extra);
    assert.equal(await count('current=true'), 6);
    // The same in AI context: the list shows a never-send record in place, so it counts there too.
    assert.equal(await count('reviewState=candidate', { [AI_CONTEXT_HEADER]: '1' }), 2 + extra);

    const refused = await c.get('/v1/records/count?reviewState=waiting');
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'validation_failed');
    assert.equal((await c.get('/v1/records/count?limit=1')).status, 200, 'paging means nothing to a count and is ignored');
  });

  test('AI context, then a deleted source: the two stay the same, a withheld row says nothing more, and lost evidence is said', async () => {
    // Never send the price source to AI: its decision is withheld in both views, in place.
    await ok(c.patch(`/v1/sources/${price.id}`, { aiAllowed: false }));
    const ai = await assertSameAsCurrentDecisions({ [AI_CONTEXT_HEADER]: '1' });
    const withheld = ai.rows.find(r => r.id === ids.priceDecision)!;
    assert.deepEqual(Object.keys(withheld).sort(), ['contentWithheld', 'id', 'kind', 'reason', 'supersededByRecordId', 'supersedesRecordId', 'title']);
    assert.ok(ai.rows.filter(r => r.id !== ids.priceDecision).every(r => AiRecordListItem.parse(r) && 'current' in r));
    // A withheld row says nothing more in a plain list either: no passage, no place.
    const plainAi = await list('limit=200', { [AI_CONTEXT_HEADER]: '1' });
    const withheldThere = plainAi.filter(r => 'contentWithheld' in r);
    assert.ok(withheldThere.length > 0);
    for (const r of withheldThere) assert.ok(!('primaryEvidence' in r) && !('filedIn' in r), String(r.title));
    assert.ok(plainAi.filter(r => !('contentWithheld' in r)).every(r => AiRecordListItem.parse(r) && 'primaryEvidence' in r));
    // A person still sees it whole.
    await assertSameAsCurrentDecisions();

    // The source is deleted: the decision still counts, and both say its evidence is unavailable.
    await ok(c.del(`/v1/sources/${price.id}`, { reason: 'test: evidence unavailable' }), 204);
    const { decisions, rows } = await assertSameAsCurrentDecisions();
    const gone = RecordListItem.parse(rows.find(r => r.id === ids.priceDecision)!).current!.primaryEvidence!;
    assert.equal(gone.available, false);
    assert.equal(gone.sourceId, null);
    assert.equal(gone.sourceTitle, null);
    // The plain list says the same of it: its words are no longer quoted (the web shows none), and it is filed nowhere.
    const plain = RecordListItem.parse((await list('kind=decision&limit=200')).find(r => r.id === ids.priceDecision)!);
    assert.equal(plain.primaryEvidence?.available, false);
    assert.deepEqual(plain.filedIn, []);
    assert.ok(decisions.every(d => CurrentDecision.safeParse(d).success));
  });
});
