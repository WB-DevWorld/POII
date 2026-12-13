// ADR-0021 §2, §3: `GET /v1/ai/organise/pending`, the count of sources with passages not organised yet that Start, the
// review queue, Files and folders and the Reader show next to "Suggest labels and folders", through the real HTTP API on
// a fresh, migrated database under local-signin: for each kind of list a run takes (`from`), for one source
// (`source:<id>`) and for the whole workspace, the same reading as a run started on that list (or of that one source); never-send sources left out and only counted; with AI off; for a token with
// only `read` and for a viewer; an unknown or another workspace's list refused like an unknown id; and a list longer
// than a run reads (10,000 sources), counted to what a run takes. Nothing is sent, created or audited.
// MOCKED: AI is on with fake keys and a stub fetch injected into the provider clients that fails the test if called; no
// live provider is called. The job runner is not started, so a run started to compare its list is never run (it is
// cancelled at once). "Organised before" is the coverage a complete answer records (organise_passage_done), written here
// directly.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, CreatedInvitationResponse, CreateSourceRequest, JobView, MeResponse, ORGANISE_FROM_MAX_SOURCES, OrganisePending,
  OrganiseRunStarted,
} from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, workspace } from '../src/db/schema/index.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import type { FetchLike } from '../src/ports/ai-execution.js';
import { startSigninAiApi } from './ai.helpers.js';
import { DAY, fromNow, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

describe('ADR-0021 the count of sources with passages not organised yet (integration, MOCKED provider, never called)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let owner: Browserish;
  let ownerId = '';
  let workspaceId = '';
  const run = nonce().replace(/[^a-z0-9]/g, '');
  let calls = 0;

  // MOCKED provider: counting only. Nothing here may call it.
  const fetch: FetchLike = async () => {
    calls++;
    return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
  };

  type Seed = {
    project: string;
    folder: string;
    inner: string;
    batch: string;
    keptTitle: string;
    ids: Record<'inF' | 'inG' | 'inBoth' | 'keptF' | 'doneF' | 'grown' | 'loose' | 'looseKept' | 'looseDone', string>;
  };
  let seed: Seed;

  const sql = (text: string, params: unknown[] = []) => api.db.pool.query(text, params);
  const count = async (text: string, params: unknown[] = []) => Number((await sql(text, params)).rows[0].n);

  async function paste(tag: string, aiAllowed = true, extra = '') {
    const content = `Notes ${tag} ${run}\n\nWe agreed the release train for ${tag} leaves on Tuesday (${run}).\n${extra}`;
    const title = `Pending ${tag} ${run}`;
    const r = await owner.post('/v1/sources', { title, kind: 'paste', content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { id: r.body.id as string, content, title };
  }
  /** What a complete organising answer records: every passage of the source's current revision covered. */
  async function cover(sourceId: string) {
    const done = await sql(`
      INSERT INTO organise_passage_done (workspace_id, source_id, passage_sha256, created_by_actor_id, ai_preview_id)
      SELECT DISTINCT p.workspace_id, p.source_id, p.normalised_sha256, $2::uuid, $3::uuid FROM source_passage p
      WHERE p.revision_id = (SELECT r.id FROM source_revision r WHERE r.source_id = $1 ORDER BY r.revision_no DESC LIMIT 1)
      ON CONFLICT DO NOTHING`, [sourceId, ownerId, randomUUID()]);
    assert.ok((done.rowCount ?? 0) > 0, 'the source has passages to cover');
  }
  async function pending(from?: string, who: Browserish = owner, status = 200) {
    const r = await who.get(`/v1/ai/organise/pending${from === undefined ? '' : `?from=${encodeURIComponent(from)}`}`);
    assert.equal(r.status, status, `${from ?? 'the workspace'}: ${JSON.stringify(r.body)}`);
    return r;
  }
  async function counts(from?: string, who: Browserish = owner): Promise<OrganisePending> {
    const r = await pending(from, who);
    assert.deepEqual(Object.keys(r.body).sort(), ['limited', 'neverSend', 'nothingNew', 'sources'], 'counts only');
    return OrganisePending.parse(r.body);
  }
  const triple = (p: OrganisePending) => [p.sources, p.neverSend, p.nothingNew];

  /**
   * What a run started on `from` now would take and leave out, as [still to do, never send, nothing new]; the run is
   * cancelled at once (the job runner is not started here, so it never sends). Nothing left is 409 nothing_new.
   */
  async function asARun(from: Record<string, unknown>): Promise<number[]> {
    return asARunOf({ from });
  }
  /** As asARun, for any list a run takes: `{ from }` or `{ sources }`. */
  async function asARunOf(list: { from: Record<string, unknown> } | { sources: string[] }): Promise<number[]> {
    const r = await owner.post('/v1/ai/organise/runs', list, { 'idempotency-key': randomUUID() });
    if (r.status === 409) {
      assert.equal(r.body.error, 'nothing_new', JSON.stringify(r.body));
      return [0, r.body.details.neverSend, r.body.details.nothingNew];
    }
    assert.equal(r.status, 202, JSON.stringify(r.body));
    const started = OrganiseRunStarted.parse(r.body);
    const cancelled = await owner.post(`/v1/jobs/${started.jobId}/cancel`);
    assert.equal(JobView.parse(cancelled.body).status, 'cancelled', 'cancelled before it ever ran');
    return [started.sourceIds.length + started.remaining, started.neverSend, started.nothingNew];
  }

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startSigninAiApi(fresh.url, (settings, db) => createAiExecution(settings, db, fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    const me = (await owner.get('/v1/me')).body as { actor: { id: string }; workspace: { id: string } };
    ownerId = me.actor.id;
    workspaceId = me.workspace.id;

    const project = await owner.post('/v1/projects', { name: `Platform ${run}`, neverSendDefault: false });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const folder = await owner.post('/v1/folders', { projectId: project.body.id, parentFolderId: null, name: `Infra ${run}` });
    const inner = await owner.post('/v1/folders', { projectId: project.body.id, parentFolderId: folder.body.id, name: `Clusters ${run}` });
    assert.equal(inner.status, 201, JSON.stringify(inner.body));

    const inF = await paste('in-folder');
    const inG = await paste('in-inner');
    const inBoth = await paste('in-both');
    const keptF = await paste('kept-in-folder', false);
    const doneF = await paste('done-in-folder');
    const grown = await paste('grown');
    const loose = await paste('loose');
    const looseKept = await paste('loose-kept', false);
    const looseDone = await paste('loose-done');
    const file = async (body: Record<string, unknown>) => assert.equal((await owner.post('/v1/filing', body)).status, 200);
    await file({ sourceIds: [inF.id, inBoth.id, keptF.id, doneF.id], folderId: folder.body.id });
    await file({ sourceIds: [inG.id, inBoth.id], folderId: inner.body.id });
    await file({ sourceIds: [grown.id], projectId: project.body.id });

    // Organised before: everything; and a conversation that grew by one message after it was organised.
    await cover(doneF.id);
    await cover(looseDone.id);
    await cover(grown.id);
    const grew = await owner.post(`/v1/sources/${grown.id}/revisions`, { content: `${grown.content}\nOne more message: the train now leaves on Wednesday (${run}).\n` });
    assert.equal(grew.status, 201, JSON.stringify(grew.body));

    // An import batch that brought in a loose source (twice), a never-send one and an organised one; one item not imported.
    const batch = randomUUID();
    await sql(`INSERT INTO import_batch (id, workspace_id, created_by_actor_id, uploads, status) VALUES ($1, $2, $3, '[]'::jsonb, 'ready')`, [batch, workspaceId, ownerId]);
    const items: Array<[string, string]> = [[loose.id, 'imported'], [looseKept.id, 'imported'], [doneF.id, 'imported'], [loose.id, 'imported'], [inF.id, 'not_imported']];
    for (const [position, [sourceId, status]] of items.entries()) {
      await sql(
        `INSERT INTO import_item (id, batch_id, workspace_id, position, kind, title, char_length, preview, storage_key, existing_state, decision,
           import_status, source_id) VALUES ($1, $2, $3, $4, 'conversation', 'An item', 10, '', $5, 'new', 'bring_in', $6, $7)`,
        [randomUUID(), batch, workspaceId, position, `organise-pending-test/${batch}/${position}`, status, sourceId],
      );
    }
    seed = {
      project: project.body.id, folder: folder.body.id, inner: inner.body.id, batch, keptTitle: keptF.title,
      ids: {
        inF: inF.id, inG: inG.id, inBoth: inBoth.id, keptF: keptF.id, doneF: doneF.id, grown: grown.id, loose: loose.id, looseKept: looseKept.id,
        looseDone: looseDone.id,
      },
    };
  });

  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  test('each kind of list and the whole workspace: what is still to do, never-send counted apart, the same as a run’s list', async () => {
    const d = seed;
    // Still to do: in the folder, in the folder inside it, in both (once), the one that grew, the loose one.
    const whole = await counts();
    assert.deepEqual(triple(whole), [5, 2, 2], 'the whole workspace');
    assert.equal(whole.limited, false, 'the whole workspace is counted whole');
    const lists: Array<[string, number[], Record<string, unknown>]> = [
      [`folder:${d.folder}`, [3, 1, 1], { kind: 'folder', id: d.folder }],
      [`folder:${d.inner}`, [2, 0, 0], { kind: 'folder', id: d.inner }],
      [`project:${d.project}`, [4, 1, 1], { kind: 'project', id: d.project }],
      ['view:unfiled', [1, 1, 1], { kind: 'view', view: 'unfiled' }],
      ['view:never_sent', [0, 2, 0], { kind: 'view', view: 'never_sent' }],
      [`import_batch:${d.batch}`, [1, 1, 1], { kind: 'import_batch', id: d.batch }],
    ];
    for (const [from, expected, body] of lists) {
      const p = await counts(from);
      assert.deepEqual(triple(p), expected, from);
      assert.equal(p.limited, false, `${from}: shorter than a run reads`);
      // A run started on the same list reads the same: what it takes (all of it, under 200), and what it leaves out.
      assert.deepEqual(await asARun(body), expected, `${from}: as a run's list`);
    }

    // One source, as the Reader counts it next to its own button (`source:<id>`): the same reading as a run of that one
    // source, which a run takes by its id (`sources`). Still to do; never send; organised before; grown since.
    const one: Array<[string, number[]]> = [
      [d.ids.inF, [1, 0, 0]], [d.ids.keptF, [0, 1, 0]], [d.ids.doneF, [0, 0, 1]], [d.ids.grown, [1, 0, 0]],
    ];
    for (const [id, expected] of one) {
      const p = await counts(`source:${id}`);
      assert.deepEqual(triple(p), expected, `source:${id}`);
      assert.equal(p.limited, false);
      assert.deepEqual(await asARunOf({ sources: [id] }), expected, `source:${id}: as a run of that one source`);
    }
    // A run's `from` does not take one source: that is `sources`.
    const asFrom = await owner.post('/v1/ai/organise/runs', { from: { kind: 'source', id: d.ids.inF } }, { 'idempotency-key': randomUUID() });
    assert.deepEqual([asFrom.status, asFrom.body.error], [400, 'validation_failed'], JSON.stringify(asFrom.body));
    assert.equal(calls, 0, 'nothing was sent');

    // Organising the loose source (coverage recorded) moves it from still to do to nothing new, everywhere it is listed.
    await cover(d.ids.loose);
    assert.deepEqual(triple(await counts()), [4, 2, 3]);
    assert.deepEqual(triple(await counts('view:unfiled')), [0, 1, 2]);
    assert.deepEqual(triple(await counts(`import_batch:${d.batch}`)), [0, 1, 2]);
    assert.deepEqual(triple(await counts(`source:${d.ids.loose}`)), [0, 0, 1]);

    // A source not indexed yet stays still to do, as a run keeps it (its passages are known when the run reaches it).
    await sql(`UPDATE source_revision SET normalised_sha256 = NULL WHERE source_id = $1`, [d.ids.looseDone]);
    await sql(`DELETE FROM source_passage WHERE source_id = $1`, [d.ids.looseDone]);
    assert.deepEqual(triple(await counts('view:unfiled')), [1, 1, 1]);
    assert.deepEqual(triple(await counts(`source:${d.ids.looseDone}`)), [1, 0, 0]);
  });

  test('nothing is sent, created or audited, and nothing names a source', async () => {
    const tables = ['job', 'ai_consent', 'ai_preview', 'ai_usage', 'audit_event', 'organise_passage_done', 'organise_suggestion', 'label_assignment'];
    const before = await Promise.all(tables.map(t => count(`SELECT count(*)::int AS n FROM ${t}`)));
    const replies = await Promise.all([
      undefined, `folder:${seed.folder}`, `project:${seed.project}`, 'view:unfiled', `import_batch:${seed.batch}`, `source:${seed.ids.keptF}`,
    ].map(from => pending(from)));
    assert.deepEqual(await Promise.all(tables.map(t => count(`SELECT count(*)::int AS n FROM ${t}`))), before, tables.join(', '));
    assert.equal(calls, 0);
    for (const r of replies) {
      const text = JSON.stringify(r.body);
      for (const id of Object.values(seed.ids)) assert.ok(!text.includes(id), 'no source id');
      assert.ok(!text.includes(seed.keptTitle) && !text.includes(run), 'no title');
    }
  });

  test('refused like an unknown id: an unknown list, another workspace’s, and a malformed one', async () => {
    for (const from of [`folder:${randomUUID()}`, `project:${randomUUID()}`, `import_batch:${randomUUID()}`, `source:${randomUUID()}`]) {
      const r = await pending(from, owner, 404);
      assert.equal(r.body.error, 'not_found', from);
    }

    // Another workspace with a project, a folder, an import batch and a source of its own.
    const other = (await api.db.orm.insert(workspace).values({ id: newId(), name: 'Second workspace' }).returning())[0]!.id;
    const theirOwner = (await api.db.orm.insert(actor).values({
      id: newId(), workspaceId: other, kind: 'person', displayName: 'Second owner', authority: 'owner', details: {},
    }).returning())[0]!;
    const person = theirOwner.id;
    const [theirProject, theirFolder, theirBatch] = [randomUUID(), randomUUID(), randomUUID()];
    await sql(`INSERT INTO project (id, workspace_id, name, created_by_actor_id) VALUES ($1, $2, 'Theirs', $3)`, [theirProject, other, person]);
    await sql(`INSERT INTO folder (id, workspace_id, project_id, name, created_by_actor_id) VALUES ($1, $2, $3, 'Their folder', $4)`, [theirFolder, other, theirProject, person]);
    await sql(`INSERT INTO import_batch (id, workspace_id, created_by_actor_id, uploads, status) VALUES ($1, $2, $3, '[]'::jsonb, 'ready')`, [theirBatch, other, person]);
    const beforeTheirs = await counts();
    // ADR-0016: a hand-made context carries the role common/membership.ts would have read for this owner.
    const ctx2: RequestContext = { actor: { ...theirOwner, role: 'owner' }, workspace: { id: other, name: 'Second workspace' }, requestId: `ws2-${run}` };
    const theirSource = await api.app.get(SourcesService).create(ctx2, CreateSourceRequest.parse({ title: `Theirs ${run}`, kind: 'paste', content: `Their note ${run}\n\nIt stays with them.\n` }));
    for (const from of [`folder:${theirFolder}`, `project:${theirProject}`, `import_batch:${theirBatch}`, `source:${theirSource.view.id}`]) {
      const r = await pending(from, owner, 404);
      assert.equal(r.body.error, 'not_found', `${from} of another workspace does not exist here`);
    }
    assert.deepEqual(await counts(), beforeTheirs, 'another workspace’s sources are never counted');

    for (const from of ['folder:not-an-id', 'source:not-an-id', 'view:nope', 'shelf:unfiled', 'unfiled', '']) {
      const r = await pending(from, owner, 400);
      assert.equal(r.body.error, 'validation_failed', from);
    }
  });

  test('a token with only `read` and a viewer get the counts, their own import batches only; without a session, nothing', async () => {
    const minted = await owner.post('/v1/tokens', { name: `pending probe ${run}`, scopes: ['read'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    const token = session(api.base, { bearer: minted.body.secret });
    assert.deepEqual(await counts(undefined, token), await counts());
    assert.deepEqual(await counts(`folder:${seed.folder}`, token), await counts(`folder:${seed.folder}`));
    assert.deepEqual(await counts('view:unfiled', token), await counts('view:unfiled'));
    assert.deepEqual(await counts(`source:${seed.ids.inF}`, token), await counts(`source:${seed.ids.inF}`));
    // The import library shows a token only its own batches (`oversee_work` sees them all), so the owner's is unknown to it.
    assert.equal((await pending(`import_batch:${seed.batch}`, token, 404)).body.error, 'not_found');
    // Reading the counts gives no right to start a run.
    const start = await token.post('/v1/ai/organise/runs', { from: { kind: 'folder', id: seed.folder } }, { 'idempotency-key': randomUUID() });
    assert.equal(start.status, 403, JSON.stringify(start.body));

    // A viewer (ADR-0016, ADR-0022: `read`, never `ai_execute`) reads the same counts, and may not start a run either.
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role: 'viewer' })).body);
    const viewer = session(api.base);
    const joined = await viewer.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login: `pendingviewer${run}`, password: 'a long member password', displayName: 'A viewer',
    });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    AcceptInvitationResponse.parse(joined.body);
    assert.deepEqual(await counts(undefined, viewer), await counts());
    assert.deepEqual(await counts(`project:${seed.project}`, viewer), await counts(`project:${seed.project}`));
    assert.equal((await pending(`import_batch:${seed.batch}`, viewer, 404)).body.error, 'not_found');
    const viewerStart = await viewer.post('/v1/ai/organise/runs', { from: { kind: 'folder', id: seed.folder } }, { 'idempotency-key': randomUUID() });
    assert.equal(viewerStart.status, 403, JSON.stringify(viewerStart.body));

    const nobody = session(api.base);
    assert.equal((await nobody.get('/v1/ai/organise/pending')).status, 401);
    assert.equal(calls, 0);
  });

  test('with AI off, the same counts', async () => {
    const off = await startSigninApi(fresh.url);
    try {
      const person = session(off.base);
      assert.equal((await person.signIn()).status, 200);
      assert.equal(MeResponse.parse((await person.get('/v1/me')).body).aiEnabled, false);
      const status = await person.get('/v1/ai/status');
      assert.deepEqual([status.status, status.body.error], [503, 'ai_disabled'], 'AI is off here');
      for (const from of [undefined, `folder:${seed.folder}`, `project:${seed.project}`, 'view:unfiled', `import_batch:${seed.batch}`, `source:${seed.ids.inF}`]) {
        assert.deepEqual(await counts(from, person), await counts(from), from ?? 'the whole workspace');
      }
    } finally {
      await off.close();
    }
  });

  test('a list longer than a run reads: its newest 10,000 sources (a batch’s first 10,000 items) counted, as a run takes them, and `limited`', async () => {
    assert.equal(ORGANISE_FROM_MAX_SOURCES, 10_000);
    // A project of 10,002 sources: one pasted now (still to do), and 10,001 older ones made here with no text (nothing new),
    // a second apart, the oldest of them never send. A run reads the newest 10,000: the pasted one and all but the two
    // oldest, so the never-send one is past the limit and not counted.
    const bulk = await owner.post('/v1/projects', { name: `Bulk ${run}`, neverSendDefault: false });
    assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
    const made = await sql(`
      INSERT INTO source (id, workspace_id, title, kind, ai_allowed, created_at, created_by_actor_id)
      SELECT gen_random_uuid(), $1::uuid, 'Bulk ' || g || ' ${run}', 'paste', g < 10001, now() - interval '1 day' - g * interval '1 second', $2::uuid
      FROM generate_series(1, 10001) g`, [workspaceId, ownerId]);
    assert.equal(made.rowCount, 10_001);
    await sql(`
      INSERT INTO source_project (workspace_id, source_id, project_id, filed_by_actor_id)
      SELECT s.workspace_id, s.id, $1::uuid, $2::uuid FROM source s WHERE s.workspace_id = $3 AND s.title LIKE 'Bulk % ${run}'`, [bulk.body.id, ownerId, workspaceId]);
    const fresh = await paste('newest');
    assert.equal((await owner.post('/v1/filing', { sourceIds: [fresh.id], projectId: bulk.body.id })).status, 200);

    const p = await counts(`project:${bulk.body.id}`);
    assert.deepEqual(triple(p), [1, 0, 9_999], 'the newest 10,000: the pasted one still to do, the never-send one past the limit');
    assert.equal(p.limited, true, 'the list goes on past what a run reads');
    assert.deepEqual(await asARun({ kind: 'project', id: bulk.body.id }), triple(p), 'a run on the same list takes the same');

    // A batch of 10,001 items, in its own order: 9,999 of the older ones, then the pasted one (the 10,000th item), then
    // the never-send one (past the limit).
    const batch = randomUUID();
    await sql(`INSERT INTO import_batch (id, workspace_id, created_by_actor_id, uploads, status) VALUES ($1, $2, $3, '[]'::jsonb, 'ready')`, [batch, workspaceId, ownerId]);
    const item = (position: string, sourceId: string) => sql(`
      INSERT INTO import_item (id, batch_id, workspace_id, position, kind, title, char_length, preview, storage_key, existing_state, decision,
        import_status, source_id)
      SELECT gen_random_uuid(), $1::uuid, $2::uuid, ${position}, 'conversation', 'An item', 10, '', 'organise-pending-test/' || $1::text || '/' || ${position},
        'new', 'bring_in', 'imported', ${sourceId}`, [batch, workspaceId]);
    const older = `(SELECT s.id, row_number() OVER (ORDER BY s.created_at DESC) - 1 AS at FROM source s WHERE s.workspace_id = $2::uuid AND s.title LIKE 'Bulk % ${run}') o`;
    await sql(`
      INSERT INTO import_item (id, batch_id, workspace_id, position, kind, title, char_length, preview, storage_key, existing_state, decision,
        import_status, source_id)
      SELECT gen_random_uuid(), $1::uuid, $2::uuid, o.at, 'conversation', 'An item', 10, '', 'organise-pending-test/' || $1::text || '/' || o.at,
        'new', 'bring_in', 'imported', o.id FROM ${older} WHERE o.at < 9999`, [batch, workspaceId]);
    await item('9999', `'${fresh.id}'::uuid`);
    await item('10000', `(SELECT s.id FROM source s WHERE s.workspace_id = $2::uuid AND s.title = 'Bulk 10001 ${run}')`);
    assert.equal(await count(`SELECT count(*)::int AS n FROM import_item WHERE batch_id = $1`, [batch]), 10_001);

    const b = await counts(`import_batch:${batch}`);
    assert.deepEqual(triple(b), [1, 0, 9_999], 'the first 10,000 items: the pasted one still to do, the never-send one past the limit');
    assert.equal(b.limited, true);
    assert.deepEqual(await asARun({ kind: 'import_batch', id: batch }), triple(b), 'a run on the same batch takes the same');

    // The whole workspace is not a run's list: every source counted, never limited.
    const whole = await counts();
    assert.equal(whole.limited, false);
    assert.ok(whole.sources + whole.neverSend + whole.nothingNew > ORGANISE_FROM_MAX_SOURCES, 'counted whole');
    assert.equal(calls, 0, 'nothing was sent');
  });
});
