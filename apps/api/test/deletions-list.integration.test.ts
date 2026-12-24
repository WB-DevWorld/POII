// The list of deletions kept outside the database (docs/runbooks/deletions-list.md), against real databases, a real
// backup and a real restore into a second, empty database: what was deleted or marked never-send after the backup comes
// back with the restore, the list knows it, and the command does it again. The first database is never read for it.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { JobView, ProjectView, RecordDetail, SourceView } from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { config } from '../src/config.js';
import { main as redoCli } from '../src/deletions-cli.js';
import type { BackupTarget } from '../src/ops/backup-target.js';
import { LocalDirTarget } from '../src/ops/backup-target.js';
import { decodePart, DeletionsList, DeletionsListWriter, firstIdAt, readList } from '../src/ops/deletions-list.js';
import { selectForDeletion } from '../src/ops/backup-runner.js';
import { download, makeBackup, runJob, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

const quiet = () => undefined;

test('the switch, and a list that cannot be read never looks empty', () => {
  const read = (value?: string) => config({ DATABASE_URL: 'postgres://x', ...(value === undefined ? {} : { POII_DELETIONS_LIST_ENABLED: value }) }).deletionsListEnabled;
  assert.deepEqual([read(), read('false'), read('true')], [false, false, true]);
  assert.throws(() => read('1'), /must be true or false/);
  const ws = '01890000-0000-7000-8000-000000000001';
  const part = (...lines: unknown[]) => Buffer.from(lines.map(l => `${JSON.stringify(l)}\n`).join(''));
  const header = { format: 'poii.deletions-list', formatVersion: 1, workspaceId: ws };
  assert.deepEqual(decodePart('k', ws, part(header)), []);
  assert.throws(() => decodePart('k', ws, part()), /unknown format/);
  assert.throws(() => decodePart('k', ws, part({ ...header, formatVersion: 2 })), /unknown format/);
  assert.throws(() => decodePart('k', ws.replace('1890', '1891'), part(header)), /another workspace/);
  assert.throws(() => decodePart('k', ws, part(header, { id: ws, at: 'x', what: 'something_new', target: ws })), /not a change/);
  assert.throws(() => decodePart('k', ws, Buffer.from('{"format":')), /cannot be read/);
  assert.equal(firstIdAt(0x0189_0000_0000), '01890000-0000-0000-0000-000000000000');
});

describe('deletions and never-send marks survive a restore (integration)', { skip: skipIntegration }, () => {
  let first: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let second: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let restored: TestApi | undefined;
  let c: Client;
  let dir = '';
  let storage = '';
  const id = {} as Record<'gone' | 'marked' | 'kept' | 'looser' | 'filed' | 'project' | 'old' | 'older' | 'newer' | 'chat', string>;
  let backupFile = '';

  const env = (url: string) => ({
    DATABASE_URL: url, POII_STORAGE_LOCAL_DIR: storage, POII_BACKUP_TARGET: 'local', POII_BACKUP_LOCAL_DIR: dir, POII_DELETIONS_LIST_ENABLED: 'true',
  });
  const ok = async (reply: Promise<{ status: number; body: any }>, status = 200) => {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  };
  const paste = async (title: string, extra: Record<string, unknown> = {}) => SourceView.parse(await ok(
    c.post('/v1/sources', { title, kind: 'paste', content: `${title} text.\nWe decided about ${title}.\n`, ...extra }), 201));
  const decide = async (source: SourceView, title: string, supersedes?: string) => RecordDetail.parse(await ok(
    c.post(supersedes ? `/v1/records/${supersedes}/supersede` : '/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, ...span(`${source.title} text.\nWe decided about ${source.title}.\n`, 'We decided') }],
    }), 201)).id;
  async function command(url: string, ...args: string[]) {
    const lines: string[] = [];
    const code = await redoCli(args, { ...process.env, ...env(url) }, text => { lines.push(text); });
    return { code, lines, text: lines.join('\n') };
  }

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'poii-deletions-'));
    storage = mkdtempSync(join(tmpdir(), 'poii-deletions-storage-'));
    first = await createFreshDatabase();
    second = await createFreshDatabase();
    api = await startApi(first.url, { POII_DELETIONS_LIST_ENABLED: 'true' });
    c = client(api.base);
  });

  after(async () => {
    await restored?.close();
    await api?.close();
    await first?.drop();
    await second?.drop();
    for (const path of [dir, storage]) if (path) rmSync(path, { recursive: true, force: true });
  });

  test('written within a sweep, ids only; the backup before the changes does not know them', async () => {
    const [gone, marked, kept, looser, filed] = [await paste('Alder'), await paste('Birch'), await paste('Cedar'), await paste('Dogwood'), await paste('Elm')];
    Object.assign(id, { gone: gone.id, marked: marked.id, kept: kept.id, looser: looser.id, filed: filed.id });
    id.older = await decide(kept, 'Fir');
    id.newer = await decide(kept, 'Fir again', id.older);
    id.old = await decide(kept, 'Gorse');
    id.project = ProjectView.parse(await ok(c.post('/v1/projects', { name: 'Hazel' }), 201)).id;
    await ok(c.post('/v1/filing', { sourceIds: [filed.id], projectId: id.project }));

    const { backupId } = await makeBackup(api!, c);
    backupFile = join(storage, 'before.ndjson.gz');
    writeFileSync(backupFile, (await download(api!, backupId)).bytes);

    // After the backup.
    await ok(c.del(`/v1/sources/${gone.id}`, { reason: 'Mentions Alder by name' }), 204);
    await ok(c.patch(`/v1/sources/${marked.id}`, { aiAllowed: false }));
    await ok(c.patch(`/v1/sources/${looser.id}`, { aiAllowed: false }));
    await ok(c.patch(`/v1/sources/${looser.id}`, { aiAllowed: true }));
    await ok(c.patch(`/v1/projects/${id.project}`, { neverSendDefault: true }));
    // The replacement goes first, or the older one could not be deleted by hand either way.
    await ok(c.del(`/v1/records/${id.newer}`), 204);
    await ok(c.del(`/v1/records/${id.older}`), 204);
    await ok(c.patch(`/v1/sources/${kept.id}`, { title: 'Cedar, renamed' }));

    const service = api!.app.get(DeletionsList);
    assert.equal(service.state, 'on');
    service.start({ ...process.env, ...env(first!.url) }, quiet);
    await service.sweep(quiet);
    const [{ id: ws }] = (await api!.db.orm.execute<{ id: string }>(sql`SELECT id FROM workspace`)).rows as [{ id: string }];
    const list = await readList(new LocalDirTarget(dir), ws);
    assert.deepEqual(list.map(e => [e.what, e.target]), [
      ['source_deleted', gone.id], ['source_never_send', marked.id], ['source_never_send', looser.id], ['source_allowed', looser.id],
      ['source_never_send', filed.id], ['project_never_send', id.project], ['record_deleted', id.newer], ['record_deleted', id.older],
    ]);
    for (const name of readdirSync(dir).filter(n => n.startsWith('deletions-'))) {
      assert.doesNotMatch(readFileSync(join(dir, name), 'utf8'), /Alder|Birch|Dogwood|Elm|Fir|Hazel|name/, 'no title, text, reason or name');
    }
    assert.equal(await service.sweep(quiet), 0, 'nothing is written twice');
  });

  test('a restart, a slow transaction and a target out of reach lose nothing, and an earlier part is never replaced', async () => {
    const target = new LocalDirTarget(dir);
    const [{ id: ws }] = (await api!.db.orm.execute<{ id: string }>(sql`SELECT id FROM workspace`)).rows as [{ id: string }];
    const before = await readList(target, ws);
    // An old change, far behind the look-back, is only in the first part.
    const longAgo = '01890000-0000-7000-8000-000000000001';
    const other = await mkdtempTarget();
    try {
      await api!.db.orm.execute(sql`INSERT INTO audit_event (id, workspace_id, action, target_type, target_id, details, at)
        VALUES (${longAgo}, ${ws}, 'record.deleted', 'record', ${longAgo}, '{}', '2023-06-27T00:00:00Z')`);
      await new DeletionsListWriter(api!.db, other.target).sweep();
      assert.equal((await readList(other.target, ws)).length, before.length + 1, 'the first run reads the whole audit log');
      await new DeletionsListWriter(api!.db, other.target).sweep(); // a restart: writes the look-back again
      assert.equal((await readList(other.target, ws))[0]!.id, longAgo, 'still there after the restart');

      // A change that commits behind newer ones: its id is older than the position.
      const writer = new DeletionsListWriter(api!.db, other.target);
      await writer.sweep();
      const lateId = firstIdAt(Date.now() - 60_000);
      await api!.db.orm.execute(sql`INSERT INTO audit_event (id, workspace_id, action, target_type, target_id, details)
        VALUES (${lateId}, ${ws}, 'record.deleted', 'record', ${lateId}, '{}')`);
      assert.equal(await writer.sweep(), 1);

      // Out of reach: the sweep fails, the position stays, and the next one writes it.
      let down = true;
      const flaky: BackupTarget = {
        name: 'local', location: 'x', get: key => other.target.get(key), list: () => other.target.list(), delete: key => other.target.delete(key),
        putStream: (key, source) => other.target.putStream(key, source),
        put: (key, bytes) => (down ? Promise.reject(new Error('unreachable')) : other.target.put(key, bytes)),
      };
      const again = new DeletionsListWriter(api!.db, flaky);
      await assert.rejects(again.sweep(), /unreachable/);
      down = false;
      assert.ok(await again.sweep() > 0);
      assert.equal((await readList(other.target, ws)).length, before.length + 2);
      await api!.db.orm.execute(sql`DELETE FROM audit_event WHERE id IN (${longAgo}, ${lateId})`);
    } finally {
      other.remove();
    }
  });

  test('a wrong backup setting is told by one word on the public page; the API keeps running', async () => {
    const lone = await startApi(first!.url, { POII_DELETIONS_LIST_ENABLED: 'true' });
    try {
      const events: Array<Record<string, unknown>> = [];
      lone.app.get(DeletionsList).start({ POII_BACKUP_TARGET: 'local' }, e => { events.push(e); });
      assert.equal((await client(lone.base).get('/health/version')).body.deletionsList, 'failing');
      assert.equal(events[0]!.event, 'deletions_list.failed');
      assert.equal((await client(lone.base).get('/health/ready')).status, 200);
    } finally {
      await lone.close();
    }
    const off = await startApi(first!.url);
    try {
      off.app.get(DeletionsList).start(process.env, quiet);
      assert.equal((await client(off.base).get('/health/version')).body.deletionsList, 'off');
      assert.equal(await off.app.get(DeletionsList).sweep(quiet), null, 'off writes nothing');
    } finally {
      await off.close();
    }
  });

  test('backup retention leaves the list alone', async () => {
    const objects = readdirSync(dir).map(key => ({ key, size: 1, lastModified: null }));
    assert.ok(objects.some(o => o.key.startsWith('deletions-')));
    assert.deepEqual(selectForDeletion(objects, 1), []);
  });

  test('on the database that was never lost there is nothing to do', async () => {
    const r = await command(first!.url);
    assert.match(r.text, /Still to do: 0$/);
    assert.equal(r.code, 0);
  });

  test('after a real restore: shown, refused without the right number, done as new audited changes, then nothing left', async () => {
    restored = await startApi(second!.url);
    c = client(restored.base);
    const upload = await uploadFile(restored, c, backupFile);
    const job = await runJob(restored, c, JobView.parse(await ok(c.post('/v1/restore', { uploadId: upload.id }), 202)).id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    // The problem: everything is back.
    assert.equal((await c.get(`/v1/sources/${id.gone}`)).status, 200);
    assert.equal((await c.get(`/v1/sources/${id.marked}`)).body.aiAllowed, true);
    assert.equal((await c.get(`/v1/records/${id.older}`)).status, 200);

    const shown = await command(second!.url);
    assert.equal(shown.code, 1);
    assert.match(shown.text, /Still to do: 6$/);
    for (const target of [id.gone, id.marked, id.filed, id.project, id.newer, id.older]) assert.ok(shown.text.includes(target));
    assert.ok(!shown.text.includes(id.looser), 'allowed again before the loss: left alone');
    assert.equal((await c.get(`/v1/sources/${id.gone}`)).status, 200, 'showing changes nothing');

    const wrong = await command(second!.url, '--do', '5');
    assert.equal(wrong.code, 1);
    assert.match(wrong.text, /Nothing was changed/);
    assert.equal((await c.get(`/v1/sources/${id.gone}`)).status, 200);
    await assert.rejects(command(second!.url, '--do', 'all'), /takes the number/);

    const done = await command(second!.url, '--do', '6');
    assert.equal(done.code, 0, done.text);
    assert.match(done.text, /Done: 6\. Still to do: 0$/);
    assert.equal((await c.get(`/v1/sources/${id.gone}`)).status, 404);
    assert.deepEqual((await c.get('/v1/search?q=alder')).body.hits, []);
    assert.equal((await c.get(`/v1/sources/${id.marked}`)).body.aiAllowed, false);
    assert.equal((await c.get(`/v1/sources/${id.filed}`)).body.aiAllowed, false);
    assert.equal((await c.get(`/v1/sources/${id.looser}`)).body.aiAllowed, true);
    assert.equal((await c.get(`/v1/sources/${id.kept}`)).body.aiAllowed, true);
    assert.equal((await c.get(`/v1/records/${id.older}`)).status, 404);
    assert.equal((await c.get(`/v1/records/${id.old}`)).status, 200, 'what was not deleted stays');
    const audited = (await restored.db.orm.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM audit_event WHERE request_id LIKE 'deletions-redo-%' AND actor_id IS NOT NULL`)).rows[0]!;
    assert.ok(audited.n >= 6);
    assert.match((await command(second!.url)).text, /Still to do: 0$/);
  });

  test('a deletion that is refused now is left for a person, and an empty list is not taken for "nothing to do"', async () => {
    const source = await paste('Ivy');
    const old = await decide(source, 'Juniper');
    await ok(c.post(`/v1/records/${old}/confirm`, {}));
    const [{ id: ws }] = (await restored!.db.orm.execute<{ id: string }>(sql`SELECT id FROM workspace`)).rows as [{ id: string }];
    const next = await decide(source, 'Juniper again', old);
    await ok(c.post(`/v1/records/${next}/confirm`, {}));
    const other = await mkdtempTarget();
    try {
      const line = { id: '01890000-0000-7000-8000-000000000002', at: '2026-01-01T00:00:00.000Z', what: 'record_deleted', target: old };
      await other.target.put(`deletions-${ws}-x.ndjson`, Buffer.from(`${JSON.stringify({ format: 'poii.deletions-list', formatVersion: 1, workspaceId: ws })}\n${JSON.stringify(line)}\n`));
      const lines: string[] = [];
      const code = await redoCli(['--do', '1'], { ...process.env, ...env(second!.url), POII_BACKUP_LOCAL_DIR: other.dir }, t => { lines.push(t); });
      assert.equal(code, 1);
      assert.match(lines.join('\n'), /needs a person: Delete record .*record_has_confirmed_successor/);
      assert.match(lines.at(-1)!, /Done: 0\. Still to do: 1/);
    } finally {
      other.remove();
    }
    const empty = await mkdtempTarget();
    try {
      const lines: string[] = [];
      assert.equal(await redoCli([], { ...process.env, ...env(second!.url), POII_BACKUP_LOCAL_DIR: empty.dir }, t => { lines.push(t); }), 1);
      assert.match(lines[0]!, /The list is empty/);
    } finally {
      empty.remove();
    }
  });

  async function mkdtempTarget() {
    const path = mkdtempSync(join(tmpdir(), 'poii-deletions-other-'));
    return { dir: path, target: new LocalDirTarget(path), remove: () => rmSync(path, { recursive: true, force: true }) };
  }
});
