// A restore replaces the workspace in one transaction (modules/backup). Requests under way while it commits are not
// refused because of it: the page that started a restore keeps checking on its job right through the commit
// (apps/web/src/app/backup/RestoreForm.tsx, infra/scripts/restore-drill.sh). Each probe holds one request at a fixed point
// while the restore commits, so every ordering is forced, not waited for:
//   - resolved before the commit, membership checked after it (local-owner's cached owner; a session's person read a
//     moment earlier): resolved again from the restored install, not refused as not_a_member;
//   - made right after the commit, before the restore job returns: the restore job is already in the restored workspace;
//   - membership checked before the commit, the job read after it: the job is still readable;
//   - only a restore job is read from the workspace it replaced, never another kind of job whose payload names it.
// Real PostgreSQL and real HTTP; the holds wrap the real adapter and services and change nothing else.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { JobView, MeResponse } from '@poii/contracts';
import { OwnerTokenIdentity } from '../src/adapters/owner-token.identity.js';
import { newId } from '../src/common/util.js';
import { job as jobTable } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { BackupService } from '../src/modules/backup/backup.service.js';
import { CREATE_BACKUP, RESTORE_BACKUP } from '../src/modules/backup/job-kinds.js';
import { JobsService } from '../src/modules/jobs/jobs.service.js';
import { session, startSigninApi } from './auth-helpers.js';
import { download, makeBackup, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, fixture, nonce, skipIntegration, startApi, type Reply, type TestApi } from './helpers.js';

/** A point where one request waits until the test lets it go on. */
function hold() {
  let reached!: () => void;
  let release!: () => void;
  const atPoint = new Promise<void>(resolve => (reached = resolve));
  const released = new Promise<void>(resolve => (release = resolve));
  return { reached, atPoint, release, released };
}
type Hold = ReturnType<typeof hold>;

/** Holds the next request right after the wrapped identity adapter resolved it, before its membership is checked. */
function holdAfterResolve(api: TestApi): (next: Hold) => void {
  assert.ok(api.ports.identity instanceof OwnerTokenIdentity);
  const inner = api.ports.identity.inner;
  const resolve = inner.resolve.bind(inner);
  let pending: Hold | null = null;
  inner.resolve = async request => {
    const resolved = await resolve(request);
    const h = pending;
    pending = null;
    if (h) {
      h.reached();
      await h.released;
    }
    return resolved;
  };
  return next => {
    pending = next;
  };
}

const statuses = (replies: Record<string, Reply>) => Object.fromEntries(Object.entries(replies).map(([k, r]) => [k, r.status]));

describe('requests under way while a restore commits (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Array<{ drop: () => Promise<void> }> = [];
  const apis: TestApi[] = [];
  let file: Buffer<ArrayBuffer>;
  let v1: Record<string, unknown>;
  let workspaceId: string;
  let ownerId: string;

  async function fresh(start: (url: string) => Promise<TestApi>): Promise<TestApi> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const api = await start(db.url);
    apis.push(api);
    return api;
  }

  before(async () => {
    const api = await fresh(url => startApi(url));
    const c = client(api.base);
    const me = MeResponse.parse((await c.get('/v1/me')).body);
    workspaceId = me.workspace.id;
    ownerId = me.actor.id;
    const made = await c.post('/v1/sources', { title: 'decision-chain', kind: 'paste', content: fixture('decision-chain', nonce()) });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    file = (await download(api, (await makeBackup(api, c)).backupId)).bytes;
    const doc = await c.post('/v1/backup', {});
    assert.equal(doc.status, 200, JSON.stringify(doc.body));
    v1 = doc.body;
  });

  after(async () => {
    for (const api of apis) await api.close();
    for (const db of dbs) await db.drop();
  });

  test('local owner: the restore job stays readable right through the commit, whichever side of it a request lands on', async () => {
    const api = await fresh(url => startApi(url, { POII_UPLOAD_CHUNK_BYTES: String(256 * 1024) }));
    const c = client(api.base);
    const bootstrap = MeResponse.parse((await c.get('/v1/me')).body);
    assert.notEqual(bootstrap.actor.id, ownerId, 'the empty install has its own bootstrap owner, now cached by local-owner');
    const upload = await uploadFile(api, c, file);
    const started = await c.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const jobId = JobView.parse(started.body).id;
    const poll = () => c.get(`/v1/jobs/${jobId}`);
    const holdResolved = holdAfterResolve(api);

    // Membership checked before the commit; the job read after it.
    const jobs = api.app.get(JobsService);
    const get = jobs.get.bind(jobs);
    const checked = hold();
    let readHold: Hold | null = checked;
    jobs.get = async (ctx, id) => {
      const h = readHold;
      readHold = null;
      if (h) {
        h.reached();
        await h.released;
      }
      return get(ctx, id);
    };
    const checkedBefore = poll();
    await checked.atPoint;

    // Resolved (the cached bootstrap owner) before the commit; membership checked after it.
    const resolved = hold();
    holdResolved(resolved);
    const resolvedBefore = poll();
    await resolved.atPoint;

    // Right after the restore committed, before the job returns.
    const backups = api.app.get(BackupService);
    const restoreFile = backups.restoreFile.bind(backups);
    let rightAfter: Reply | undefined;
    backups.restoreFile = async (...args: Parameters<BackupService['restoreFile']>) => {
      const result = await restoreFile(...args);
      rightAfter = await poll();
      return result;
    };

    await api.app.get(JobRunner).drain();
    checked.release();
    resolved.release();
    const replies = { resolvedBefore: await resolvedBefore, rightAfter: rightAfter!, checkedBefore: await checkedBefore };
    assert.ok(rightAfter, 'the restore ran');
    assert.deepEqual(statuses(replies), { resolvedBefore: 200, rightAfter: 200, checkedBefore: 200 }, JSON.stringify(Object.values(replies).map(r => r.body)));
    assert.equal(JobView.parse(replies.rightAfter.body).status, 'running', 'seen between the commit and the end of the job');
    for (const reply of [replies.resolvedBefore, replies.checkedBefore]) assert.equal(JobView.parse(reply.body).status, 'succeeded');

    // The job is the restored owner's, in the restored workspace, as before.
    const job = JobView.parse((await poll()).body);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal(job.createdByActorId, ownerId);
    assert.equal(job.result?.workspaceId, workspaceId);
    const me = MeResponse.parse((await c.get('/v1/me')).body);
    assert.deepEqual([me.workspace.id, me.actor.id], [workspaceId, ownerId]);

    // Only a restore job is read from the workspace it replaced: another kind of job whose payload names this workspace
    // under the same key is not. The restore-kind row beside it shows that only the kind differs.
    const elsewhere = { workspaceId: newId(), createdByActorId: ownerId, payload: { replacedWorkspaceId: workspaceId } };
    const [restoreKind, otherKind] = [newId(), newId()];
    await api.db.orm.insert(jobTable).values([
      { id: restoreKind, kind: RESTORE_BACKUP, ...elsewhere },
      { id: otherKind, kind: CREATE_BACKUP, ...elsewhere },
    ]);
    assert.equal((await c.get(`/v1/jobs/${restoreKind}`)).status, 200);
    const other = await c.get(`/v1/jobs/${otherKind}`);
    assert.equal(other.status, 404, JSON.stringify(other.body));
  });

  test('local sign-in: a request whose person was read just before a restore committed is answered as the restored owner', async () => {
    const api = await fresh(url => startSigninApi(url));
    const browser = session(api.base);
    assert.equal((await browser.signIn()).status, 200);
    const bootstrap = MeResponse.parse((await browser.get('/v1/me')).body);
    assert.notEqual(bootstrap.actor.id, ownerId);

    const resolved = hold();
    holdAfterResolve(api)(resolved);
    const probe = browser.get('/v1/me');
    await resolved.atPoint;
    const restored = await browser.post('/v1/restore', { backup: v1 });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    resolved.release();

    const reply = await probe;
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const me = MeResponse.parse(reply.body);
    assert.deepEqual([me.workspace.id, me.actor.id], [workspaceId, ownerId], 'the restored owner in the restored workspace');
  });
});
