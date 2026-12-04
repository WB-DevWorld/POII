// The source of a competing time value (`timeConflicts[].sourceId`, ADR-0005) must be a source of the workspace. A
// new id naming no source here (never one, deleted, or another workspace's, which are never told apart) is refused
// with 400 time_conflict_source_unknown on create, supersede and edit. Ids a record already names stay as they are,
// so a record whose source was deleted since still loads and saves. In AI context (X-POII-AI-Context, and always
// through the connector) a competing value may not name a never-send source: 409 ai_not_allowed, as for evidence.
// Through HTTP against a fresh database; nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, CreateSourceRequest, RecordDetail, SourceView } from '@poii/contracts';
import { count, eq } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, record, workspace } from '../src/db/schema/index.js';
import { connectorWrites } from '../src/modules/connector/connector-writes.js';
import { RecordsService } from '../src/modules/records/records.service.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
const UNKNOWN = 'time_conflict_source_unknown';

describe('the source of a competing time value (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  const run = nonce();
  const cited = { id: '', content: `Supplier e-mail ${run}\n\nThe Type-B widget costs EUR 12.40 from 8 July.\n` };
  let other: SourceView;
  let otherWorkspaceSourceId: string;
  let workspaceId: string;

  const paste = async (title: string, content: string, extra: Record<string, unknown> = {}): Promise<SourceView> => {
    const r = await c.post('/v1/sources', { title, kind: 'paste', content, ...extra });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  };
  /** A candidate quoting the cited source, with the given competing values for its effective time. */
  const body = (timeConflicts: unknown, extra: Record<string, unknown> = {}) => ({
    kind: 'fact', title: `Type-B widget price ${run}`, statementMode: 'quoted', effectiveAtStatus: 'conflicting', timeConflicts,
    evidence: [{ sourceId: cited.id, ...span(cited.content, 'EUR 12.40') }], ...extra,
  });
  const twoValues = (sourceId: string) => [
    { value: '2026-07-08T00:00:00.000Z', sourceId: cited.id, note: 'effective: supplier e-mail' },
    { value: null, sourceId, note: 'effective: catalogue page' },
  ];
  const created = async (timeConflicts: unknown, headers?: Record<string, string>): Promise<RecordDetail> => {
    const r = await c.post('/v1/records', body(timeConflicts), headers);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  };
  const recordCount = async () => (await api!.db.orm.select({ n: count() }).from(record))[0]!.n;
  /** The refusal without its request id, to compare two refusals. */
  const refusal = (r: { status: number; body: { error: string; message: string; details?: unknown } }) =>
    ({ status: r.status, error: r.body.error, message: r.body.message, details: r.body.details });

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url);
    c = client(api.base);
    cited.id = (await paste('Supplier e-mail', cited.content)).id;
    other = await paste('Catalogue page', `Catalogue ${run}\n\n| Type-B brass widget | EUR 11.90 |\n`);
    workspaceId = (await c.get('/v1/me')).body.workspace.id;

    // A second workspace with a source of its own, made through the service as its owner would.
    const ws2 = (await api.db.orm.insert(workspace).values({ id: newId(), name: 'Second workspace' }).returning())[0]!;
    const owner2 = (await api.db.orm.insert(actor).values({
      id: newId(), workspaceId: ws2.id, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    const ctx2: RequestContext = { actor: { ...owner2, role: 'owner' }, workspace: { id: ws2.id, name: ws2.name }, requestId: `ws2-${run}` };
    otherWorkspaceSourceId = (await api.app.get(SourcesService).create(ctx2, CreateSourceRequest.parse({
      title: 'Their catalogue', kind: 'paste', content: `Their catalogue ${run}\n\nWidgets at EUR 9.99.\n`,
    }))).view.id;
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  test('a source of the workspace is accepted on create, supersede and edit, archived ones and any letter case included', async () => {
    const price = await created(twoValues(other.id));
    assert.deepEqual(price.timeConflicts, twoValues(other.id));
    assert.deepEqual(RecordDetail.parse((await c.get(`/v1/records/${price.id}`)).body).timeConflicts, twoValues(other.id));

    const archived = await paste('Old price list', `Old price list ${run}\n\nEUR 10.00\n`);
    assert.equal((await c.patch(`/v1/sources/${archived.id}`, { archived: true })).status, 200);
    const edited = await c.patch(`/v1/records/${price.id}`, { timeConflicts: twoValues(archived.id), note: 'the old list' });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual(edited.body.timeConflicts, twoValues(archived.id), 'an archived source is still a source here, as for evidence');

    const upper = other.id.toUpperCase();
    const replaced = await c.post(`/v1/records/${price.id}/supersede`, body(twoValues(upper)));
    assert.equal(replaced.status, 201, JSON.stringify(replaced.body));
    assert.equal(replaced.body.timeConflicts[1].sourceId, upper, 'stored as sent');

    const withoutSources = await created([{ value: '2026-07-08T00:00:00.000Z' }, { value: null, note: 'no source named' }]);
    assert.equal(withoutSources.timeConflicts?.length, 2, 'a value without a source needs none');
  });

  test('an id that names no source is refused on create, supersede and edit, and nothing changes', async () => {
    const price = await created(twoValues(other.id));
    const ghost = randomUUID();
    const before = await recordCount();

    const onCreate = await c.post('/v1/records', body(twoValues(ghost)));
    assert.equal(onCreate.status, 400);
    assert.deepEqual([onCreate.body.error, onCreate.body.details], [UNKNOWN, { sourceId: ghost }]);
    assert.ok(onCreate.body.requestId, 'the API\'s error shape');
    const onSupersede = await c.post(`/v1/records/${price.id}/supersede`, body(twoValues(ghost)));
    assert.deepEqual([onSupersede.status, onSupersede.body.error], [400, UNKNOWN]);
    const viaCreate = await c.post('/v1/records', body(twoValues(ghost), { supersedesRecordId: price.id }));
    assert.deepEqual([viaCreate.status, viaCreate.body.error], [400, UNKNOWN]);
    assert.equal(await recordCount(), before, 'nothing was created');

    const onEdit = await c.patch(`/v1/records/${price.id}`, { timeConflicts: twoValues(ghost), title: 'changed' });
    assert.deepEqual([onEdit.status, onEdit.body.error, onEdit.body.details], [400, UNKNOWN, { sourceId: ghost }]);
    const now = RecordDetail.parse((await c.get(`/v1/records/${price.id}`)).body);
    assert.deepEqual([now.title, now.versionNo, now.timeConflicts], [price.title, price.versionNo, twoValues(other.id)], 'the edit changed nothing');
  });

  test('a source of another workspace is refused exactly like an id that names none', async () => {
    const ghost = randomUUID();
    const theirs = await c.post('/v1/records', body(twoValues(otherWorkspaceSourceId)));
    const nobody = await c.post('/v1/records', body(twoValues(ghost)));
    assert.deepEqual(refusal(theirs), { ...refusal(nobody), details: { sourceId: otherWorkspaceSourceId } });
    // In AI context too: never 409, which would tell that a never-send source of that id exists somewhere.
    const theirsForAi = await c.post('/v1/records', body(twoValues(otherWorkspaceSourceId)), AI);
    assert.deepEqual([theirsForAi.status, theirsForAi.body.error], [400, UNKNOWN]);
    const price = await created(twoValues(other.id));
    const edit = await c.patch(`/v1/records/${price.id}`, { timeConflicts: twoValues(otherWorkspaceSourceId) });
    assert.deepEqual([edit.status, edit.body.error], [400, UNKNOWN]);
  });

  test('a deleted source is unknown for a new value; a record that named it before still loads, saves and is replaced', async () => {
    const memo = await paste('Purchasing memo', `Purchasing memo ${run}\n\nWe pay EUR 12.40 from 15 July.\n`);
    const price = await created(twoValues(memo.id));
    const plain = await created([{ value: '2026-07-08T00:00:00.000Z', sourceId: cited.id }, { value: null }]);
    assert.equal((await c.del(`/v1/sources/${memo.id}`, { reason: 'test' })).status, 204);

    const refused = await c.post('/v1/records', body(twoValues(memo.id)));
    assert.deepEqual([refused.status, refused.body.error, refused.body.details], [400, UNKNOWN, { sourceId: memo.id }]);
    const addedLater = await c.patch(`/v1/records/${plain.id}`, { timeConflicts: twoValues(memo.id) });
    assert.deepEqual([addedLater.status, addedLater.body.error], [400, UNKNOWN], 'a record that never named it cannot start now');

    const shown = await c.get(`/v1/records/${price.id}`);
    assert.equal(shown.status, 200);
    assert.deepEqual(RecordDetail.parse(shown.body).timeConflicts, twoValues(memo.id), 'the id stays; the record page says the source is gone');
    // The edit form sends the whole list back with every save.
    const saved = await c.patch(`/v1/records/${price.id}`, { timeConflicts: twoValues(memo.id), title: `Price, checked ${run}` });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const reordered = await c.patch(`/v1/records/${price.id}`, { timeConflicts: [...twoValues(memo.id)].reverse() });
    assert.equal(reordered.status, 200, JSON.stringify(reordered.body));
    assert.equal((await c.patch(`/v1/records/${price.id}`, { lifecycleStatus: 'observed' })).status, 200, 'other fields save');
    assert.equal((await c.post(`/v1/records/${price.id}/status`, { lifecycleStatus: 'decided' })).status, 200);
    // The supersede form starts from the predecessor's values.
    const replaced = await c.post(`/v1/records/${price.id}/supersede`, body(twoValues(memo.id)));
    assert.equal(replaced.status, 201, JSON.stringify(replaced.body));
    assert.deepEqual(replaced.body.timeConflicts, twoValues(memo.id));
    const added = await c.patch(`/v1/records/${price.id}`, { timeConflicts: [...twoValues(memo.id), { value: null, sourceId: randomUUID() }] });
    assert.deepEqual([added.status, added.body.error], [400, UNKNOWN], 'a new unknown id beside a kept one is still refused');
  });

  test('a record stored before the check, naming no source of the workspace, still loads and saves', async () => {
    const price = await created(twoValues(other.id));
    const ghost = randomUUID();
    const legacy = [{ value: '2026-07-08T00:00:00.000Z', sourceId: ghost, note: 'effective: e-mail' }, { value: null, sourceId: otherWorkspaceSourceId }];
    await api!.db.orm.update(record).set({ timeConflicts: legacy }).where(eq(record.id, price.id));
    const shown = await c.get(`/v1/records/${price.id}`);
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    assert.deepEqual(RecordDetail.parse(shown.body).timeConflicts, legacy);
    const saved = await c.patch(`/v1/records/${price.id}`, { timeConflicts: legacy, note: 'kept as it was' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await c.patch(`/v1/records/${price.id}`, { timeConflicts: null, effectiveAtStatus: 'unknown' })).status, 200, 'and the list can be cleared');
  });

  test('in AI context a competing value may not name a never-send source: create, supersede, edit and the connector', async () => {
    const never = await paste('Private negotiation notes', `Negotiation ${run}\n\nThey hinted at EUR 11.00 from August.\n`, { aiAllowed: false });
    const before = await recordCount();
    const refused = await c.post('/v1/records', body(twoValues(never.id)), AI);
    assert.equal(refused.status, 409);
    assert.deepEqual([refused.body.error, refused.body.details], ['ai_not_allowed', { sourceId: never.id }]);
    assert.equal(await recordCount(), before);

    // A person may name it, as a person may cite it.
    const price = await created(twoValues(never.id));
    assert.equal(price.aiAllowed, true, 'the evidence decides aiAllowed, as before');
    const supersede = await c.post(`/v1/records/${price.id}/supersede`, body(twoValues(never.id)), AI);
    assert.deepEqual([supersede.status, supersede.body.error], [409, 'ai_not_allowed'], 'already named by the predecessor, still refused for an AI');
    const edit = await c.patch(`/v1/records/${price.id}`, { timeConflicts: twoValues(never.id), title: 'changed by AI' }, AI);
    assert.deepEqual([edit.status, edit.body.error, edit.body.details], [409, 'ai_not_allowed', { sourceId: never.id }]);
    assert.equal(RecordDetail.parse((await c.get(`/v1/records/${price.id}`)).body).title, price.title, 'the edit changed nothing');
    const otherFields = await c.patch(`/v1/records/${price.id}`, { note: 'times left alone' }, AI);
    assert.equal(otherFields.status, 200, 'an AI edit that leaves the list alone is not refused for it');
    const badHeader = await c.patch(`/v1/records/${price.id}`, { note: 'x' }, { [AI_CONTEXT_HEADER]: 'yes' });
    assert.deepEqual([badHeader.status, badHeader.body.error], [400, 'invalid_ai_context_header']);

    // An allowed source is fine for an AI.
    const allowed = await created(twoValues(other.id), AI);
    assert.deepEqual(allowed.timeConflicts, twoValues(other.id));

    // The connector's propose tool answers through RecordsService.create as an AI, always.
    const assistant = (await api!.db.orm.insert(actor).values({
      id: newId(), workspaceId, kind: 'ai_assistant', displayName: `Test assistant ${run}`, authority: null, details: {},
    }).returning())[0]!;
    const ctx: RequestContext = {
      actor: { ...assistant, connector: { scopes: ['read', 'propose'] } }, workspace: { id: workspaceId, name: 'POII' }, requestId: `conn-${run}`,
    };
    const post = connectorWrites({ db: api!.db, sources: api!.app.get(SourcesService), records: api!.app.get(RecordsService) }, ctx);
    const viaConnector = await post('/v1/records', body(twoValues(never.id)));
    assert.equal(viaConnector.ok, false);
    if (!viaConnector.ok) assert.deepEqual([viaConnector.status, viaConnector.error, viaConnector.details], [409, 'ai_not_allowed', { sourceId: never.id }]);
    const unknownViaConnector = await post('/v1/records', body(twoValues(randomUUID())));
    assert.equal(unknownViaConnector.ok, false);
    if (!unknownViaConnector.ok) assert.deepEqual([unknownViaConnector.status, unknownViaConnector.error], [400, UNKNOWN]);
    const allowedViaConnector = await post('/v1/records', body(twoValues(other.id)));
    assert.equal(allowedViaConnector.ok, true, JSON.stringify(allowedViaConnector));
    if (allowedViaConnector.ok) assert.equal(allowedViaConnector.status, 201);
  });
});
