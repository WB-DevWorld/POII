// A record is replaced by at most one confirmed record, and replacements never form a loop (ADR-0005,
// modules/records/replacements.ts), also when the confirmations arrive at once; and the read-only check that lists the
// cases older data can hold (ops/replacements-check.ts). Through HTTP against a fresh database; nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { CreateSourceRequest, RecordDetail, SourceView, type RecordKind } from '@poii/contracts';
import { count, eq, inArray } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, approval, auditEvent, record, workspace } from '../src/db/schema/index.js';
import { RecordsService } from '../src/modules/records/records.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { exitCodeOf, main as check, replacementCases, workspaceFrom } from '../src/ops/replacements-check.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type Reply, type TestApi } from './helpers.js';

describe('the replacements check (unit)', () => {
  const link = (replaced: string, by: string) => ({ workspaceId: 'w', replaced, by });

  test('chains, and one record replacing two, are no case', () => {
    assert.deepEqual(replacementCases([link('a', 'b'), link('b', 'c'), link('x', 'c')]), { moreThanOnce: [], loops: [] });
  });

  test('finds a record replaced twice and loops of one, two and three, with nothing beside the loop in it', () => {
    const found = replacementCases([
      link('a', 'c'), link('a', 'b'), link('s', 's'), link('p', 'q'), link('q', 'p'),
      link('1', '2'), link('2', '3'), link('3', '1'), link('3', 'after'), link('before', '1'),
    ]);
    assert.deepEqual(found.moreThanOnce.map(c => [c.recordId, c.replacedBy]), [['a', ['b', 'c']], ['3', ['1', 'after']]]);
    assert.deepEqual(found.loops.map(l => l.recordIds).sort(), [['1', '2', '3'], ['p', 'q'], ['s']]);
    assert.equal(exitCodeOf(found), 2);
  });

  test('takes one workspace id or nothing', () => {
    const id = randomUUID();
    assert.equal(workspaceFrom([]), null);
    assert.equal(workspaceFrom(['--workspace', id.toUpperCase()]), id);
    for (const args of [['--workspace'], ['--workspace', 'x'], [id], ['--workspace', id, 'more']]) assert.throws(() => workspaceFrom(args), /Usage/);
  });
});

describe('a record is replaced once (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let workspaceId: string;
  let foreignId: string;
  const run = nonce();
  const content = `Notes ${run}\n\nWe use the blue bucket.\n`;
  let sourceId: string;
  let n = 0;

  const orm = () => api!.db.orm;
  const add = async (supersedes?: string, kind: RecordKind = 'decision'): Promise<string> => {
    const r = await c.post('/v1/records', {
      kind, title: `Record ${++n}`, statementMode: 'quoted', statedRole: 'owner', ...(supersedes ? { supersedesRecordId: supersedes } : {}),
      evidence: [{ sourceId, ...span(content, 'We use the blue bucket.') }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id;
  };
  const confirm = (id: string, antecedentRecordId?: string) => c.post(`/v1/records/${id}/confirm`, antecedentRecordId ? { antecedentRecordId } : {});
  const confirmed = async (id: string, antecedentRecordId?: string): Promise<RecordDetail> => {
    const r = await confirm(id, antecedentRecordId);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  };
  const detail = async (id: string) => RecordDetail.parse((await c.get(`/v1/records/${id}`)).body);
  const refused = (r: Reply, code: string) => assert.deepEqual([r.status, r.body.error], [409, code], JSON.stringify(r.body));
  /** Of confirmations sent at once: exactly `ok` succeeded and every other one was refused with `code`. */
  const outcome = (replies: Reply[], ok: number, code: string) => {
    assert.equal(replies.filter(r => r.status === 200).length, ok, JSON.stringify(replies.map(r => [r.status, r.body.error])));
    for (const r of replies) if (r.status !== 200) refused(r, code);
  };
  const cases = () => check({ DATABASE_URL: fresh!.url }, [], () => undefined);
  const noCase = async () => assert.deepEqual(await cases(), { moreThanOnce: [], loops: [] });

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url);
    c = client(api.base);
    const src = await c.post('/v1/sources', { title: 'Notes', kind: 'paste', content });
    sourceId = SourceView.parse(src.body).id;
    workspaceId = (await c.get('/v1/me')).body.workspace.id;

    const ws2 = (await orm().insert(workspace).values({ id: newId(), name: 'Second workspace' }).returning())[0]!;
    const owner2 = (await orm().insert(actor).values({
      id: newId(), workspaceId: ws2.id, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    const ctx2: RequestContext = { actor: { ...owner2, role: 'owner' }, workspace: { id: ws2.id, name: ws2.name }, requestId: `ws2-${run}` };
    const theirs = (await api.app.get(SourcesService).create(ctx2, CreateSourceRequest.parse({ title: 'Theirs', kind: 'paste', content }))).view.id;
    foreignId = (await api.app.get(RecordsService).create(ctx2, {
      kind: 'decision', title: 'Theirs', body: '', statementMode: 'quoted', statedRole: 'unknown', lifecycleStatus: 'unknown',
      evidence: [{ sourceId: theirs, ...span(content, 'We use the blue bucket.'), role: 'primary' }],
    } as Parameters<RecordsService['create']>[1])).id;
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  test('an ordinary chain works, and the second replacement of a record is refused, naming the end of the chain', async () => {
    const a = await add();
    await confirmed(a);
    const [b, late] = [await add(a), await add(a)];
    await confirmed(b);
    const next = await add(b);
    await confirmed(next);
    assert.deepEqual((await detail(a)).supersededBy.map(r => r.id), [b, next]);

    const second = await confirm(late);
    refused(second, 'already_replaced');
    const title = (await detail(next)).title;
    assert.deepEqual(second.body.details, { antecedentRecordId: a, replacedBy: { id: next, title, kind: 'decision' } });
    assert.ok(second.body.message.includes(title), 'the message alone says what to replace instead');
    refused(await confirm(late, a), 'already_replaced');
    refused(await confirm(late, b), 'already_replaced');
    const unchanged = await detail(late);
    assert.deepEqual([unchanged.reviewState, unchanged.versionNo, unchanged.approvals.length], ['candidate', 1, 0], 'nothing was written');

    // Again, naming the newer record: it replaces that one, and only that one.
    const retried = await confirmed(late, next.toUpperCase());
    assert.equal(retried.approvals[0]!.antecedentRecordId, next);
    assert.equal(retried.supersedesRecordId, next);
    assert.deepEqual((await detail(a)).supersededBy.map(r => r.id), [b, next, late]);
    const event = (await orm().select().from(auditEvent).where(eq(auditEvent.targetId, late))).find(e => e.action === 'record.confirmed')!;
    assert.equal(event.details.writtenToReplaceRecordId, a);
    await noCase();
  });

  test('two confirmations at once: one replaces the record, the other is told by which', async () => {
    for (let round = 0; round < 8; round++) {
      const a = await add();
      await confirmed(a);
      // Half through supersedes, half through the approval alone.
      const pair = round % 2 ? [await add(a), await add(a)] : [await add(), await add()];
      const replies = await Promise.all(pair.map(id => confirm(id, round % 2 ? undefined : a)));
      outcome(replies, 1, 'already_replaced');
      const winner = pair[replies.findIndex(r => r.status === 200)]!;
      assert.equal(replies.find(r => r.status === 409)!.body.details.replacedBy.id, winner);
    }
    await noCase();
  });

  test('loops of two and three are refused, one after another and at once', async () => {
    const a = await add();
    const b = await add(a);
    await confirmed(a, b);
    const two = await confirm(b);
    refused(two, 'replacement_loop');
    assert.deepEqual(two.body.details, { antecedentRecordId: a });

    const [x, y, z] = [await add(), await add(), await add()];
    await confirmed(x, y);
    await confirmed(y, z);
    refused(await confirm(z, x), 'replacement_loop');

    for (let round = 0; round < 6; round++) {
      const [p, q] = [await add(), await add()];
      outcome(await Promise.all([confirm(p, q), confirm(q, p)]), 1, 'replacement_loop');
      const [r, s, t] = [await add(), await add(), await add()];
      outcome(await Promise.all([confirm(r, s), confirm(s, t), confirm(t, r)]), 2, 'replacement_loop');
      // The last two confirmations share no record, and would close the loop together.
      const [k, l, m, o] = [await add(), await add(), await add(), await add()];
      await confirmed(k, l);
      await confirmed(m, o);
      outcome(await Promise.all([confirm(l, m), confirm(o, k)]), 1, 'replacement_loop');
    }
    await noCase();
  });

  test('a rejected antecedent, a record of another workspace and the record itself are refused', async () => {
    const old = await add();
    const written = await add(old);
    assert.equal((await c.post(`/v1/records/${old}/reject`, { reason: 'No' })).status, 200);
    refused(await confirm(written), 'cannot_supersede_rejected');
    refused(await confirm(await add(), old), 'cannot_supersede_rejected');
    // Written for a record rejected since, and naming another one: that one it replaces.
    const other = await add();
    await confirmed(other);
    assert.equal((await confirmed(written, other)).supersedesRecordId, other);

    const mine = await add();
    for (const id of [foreignId, randomUUID()]) {
      const r = await confirm(mine, id);
      assert.deepEqual([r.status, r.body.error, r.body.message], [404, 'not_found', 'Record not found']);
    }
    for (const id of [mine, mine.toUpperCase()]) assert.deepEqual([(await confirm(mine, id)).status, (await confirm(mine, id)).body.error], [400, 'invalid_antecedent']);
    await confirmed(mine);
    refused(await confirm(mine, foreignId), 'already_confirmed');
  });

  test('another kind may replace a record (a decision answers a question), and so may one still waiting be replaced', async () => {
    const question = await add(undefined, 'question');
    await confirmed(question);
    const answer = await add(question);
    await confirmed(answer);
    assert.ok(!(await c.get('/v1/questions/open')).body.some((q: { id: string }) => q.id === question));

    const suggested = await add();
    await confirmed(await add(), suggested);
    refused(await confirm(await add(), suggested), 'already_replaced');
    await confirmed(suggested);
    await noCase();
  });

  test('"Choose which": one record replaces the one it was written for and the one its approval names, each once', async () => {
    const [earlier, plain, third] = [await add(), await add(), await add()];
    for (const id of [earlier, plain, third]) await confirmed(id);
    const [first, second] = [await add(earlier), await add(earlier)];
    const both = await confirmed(first, plain);
    assert.deepEqual([both.supersedesRecordId, both.approvals[0]!.antecedentRecordId], [earlier, plain]);
    const r = await confirm(second, third);
    refused(r, 'already_replaced');
    assert.deepEqual([r.body.details.antecedentRecordId, r.body.details.replacedBy.id], [earlier, first]);
    await noCase();
  });

  test('deleting a record while it is being replaced leaves one of the two done', async () => {
    for (let round = 0; round < 5; round++) {
      const a = await add();
      const b = await add(a);
      const [gone, done] = await Promise.all([c.del(`/v1/records/${a}`), confirm(b)]);
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.ok(gone.status === 204 || gone.body.error === 'record_has_confirmed_successor', JSON.stringify(gone.body));
      assert.equal((await detail(b)).supersedesRecordId, gone.status === 204 ? null : a);
    }
  });

  test('the check lists cases that older data holds, ids only, and changes nothing', async () => {
    await noCase();
    const [a, b1, b2, p, q] = [await add(), await add(), await add(), await add(), await add()];
    const by = (await orm().select().from(approval).limit(1))[0]!.approvedByActorId;
    await orm().update(record).set({ reviewState: 'confirmed' }).where(inArray(record.id, [a, b1, b2, p, q]));
    await orm().update(record).set({ supersedesRecordId: a }).where(eq(record.id, b1));
    await orm().insert(approval).values([[b2, a], [p, q], [q, p]].map(([recordId, antecedentRecordId]) => ({
      id: newId(), recordId: recordId!, antecedentRecordId, approvedByActorId: by, authority: 'owner' as const,
    })));
    const before = (await orm().select({ n: count() }).from(auditEvent))[0]!.n;
    const lines: Array<Record<string, unknown>> = [];
    const found = await check({ DATABASE_URL: fresh!.url }, ['--workspace', workspaceId], event => lines.push(event));
    assert.equal(exitCodeOf(found), 2);
    assert.deepEqual(lines, [
      { event: 'replacements.check.more_than_once', workspaceId, recordId: a, replacedBy: [b1, b2].sort() },
      { event: 'replacements.check.loop', workspaceId, recordIds: [p, q].sort() },
      { event: 'replacements.check.finished', moreThanOnce: 1, loops: 1 },
    ]);
    assert.equal(exitCodeOf(await check({ DATABASE_URL: fresh!.url }, ['--workspace', randomUUID()], () => undefined)), 0);
    assert.equal((await orm().select({ n: count() }).from(auditEvent))[0]!.n, before);

    // Such data still reads and is still refused a further replacement, without going round the loop.
    assert.equal((await detail(p)).id, p);
    refused(await confirm(await add(), p), 'already_replaced');
    refused(await confirm(await add(), a), 'already_replaced');

    // A backup that holds such cases restores as it is, and the check finds them again in the restored workspace.
    const backup = (await c.post('/v1/backup')).body;
    const empty = await createFreshDatabase();
    const second = await startApi(empty.url);
    try {
      const restored = await client(second.base).post('/v1/restore', { backup });
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.deepEqual(await check({ DATABASE_URL: empty.url }, [], () => undefined), found);
    } finally {
      await second.close();
      await empty.drop();
    }
  });
});
