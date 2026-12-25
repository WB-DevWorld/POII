// The name of who said it, as written in the source (`statedName`, migration 0030): through the real HTTP API on fresh,
// migrated databases. It is text beside the attribution and never an identity: it names no actor, nothing fills it in,
// and it goes wherever the record's attribution goes (reads, history, context packs, backups) under the same never-send
// rules. Also the migration itself, applied on a database of the previous release that holds records. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { AI_CONTEXT_HEADER, ContextPackResponse, RecordDetail, RecordSummary, SearchPageResponse } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { newId } from '../src/common/util.js';
import { auditEvent } from '../src/db/schema/index.js';
import { runMigrations } from '../src/migrate.js';
import { sharedRecord } from '../src/modules/sharing/shared-item.js';
import { download, lines, makeBackup, runJob, sha256, uploadFile } from './backup-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, span, startApi, TEST_DATABASE_URL, type Client, type TestApi } from './helpers.js';

const AI = { [AI_CONTEXT_HEADER]: '1' };
const NAME = 'Mira';
const SAID = 'The plant sale moves to Sunday 15 June.';
const text = (tag: string) => `### Message 1 · user · ${NAME} · 2026-03-17T19:40:00.000Z\n\n> ${SAID}\n\nNote ${tag}\n`;

describe('the name as written in the source (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Array<{ drop: () => Promise<void> }> = [];
  const apis: TestApi[] = [];
  let api: TestApi;
  let c: Client;

  async function install(): Promise<{ api: TestApi; c: Client }> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const made = await startApi(db.url);
    apis.push(made);
    return { api: made, c: client(made.base) };
  }

  before(async () => {
    ({ api, c } = await install());
  });

  after(async () => {
    for (const a of apis) await a.close();
    for (const d of dbs) await d.drop();
  });

  async function chat(aiAllowed = true) {
    const content = text(nonce());
    const r = await c.post('/v1/sources', { kind: 'paste', title: `Plant sale ${nonce()}`, content, aiAllowed });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { sourceId: r.body.id as string, ...span(content, SAID), role: 'primary' };
  }
  const bodyOf = (evidence: object, extra: Record<string, unknown> = {}) => ({
    kind: 'decision', title: `Plant sale on Sunday ${nonce()}`, statementMode: 'quoted', evidence: [evidence], ...extra,
  });
  async function mark(extra: Record<string, unknown> = {}, aiAllowed = true): Promise<RecordDetail> {
    const r = await c.post('/v1/records', bodyOf(await chat(aiAllowed), extra));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return RecordDetail.parse(r.body);
  }
  const packOf = async (id: string, destination: 'person' | 'ai') => {
    const r = await c.post('/v1/exports/context-pack', { destination, recordIds: [id], reviewStates: ['candidate', 'confirmed'] });
    assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
    return ContextPackResponse.parse(r.body);
  };

  test('a mark keeps the name exactly as written, claims no actor or role by it, and nothing fills it in', async () => {
    const r = await mark({ statedName: NAME });
    assert.deepEqual([r.statedName, r.statedByActorId, r.statedByDisplayName, r.statedRole], [NAME, null, null, 'unknown']);
    assert.equal(r.versions[0]!.snapshot.statedName, NAME);
    // Exactly as given, spaces and all; beside a role it changes nothing.
    const other = await mark({ statedName: ' Mira  (site) ', statedRole: 'third_party' });
    assert.deepEqual([other.statedName, other.statedByActorId, other.statedRole], [' Mira  (site) ', null, 'third_party']);
    // The passage's message names Mira, and the server says nothing of it on its own.
    const without = await mark();
    assert.equal(without.statedName, null);

    const list = (await c.get('/v1/records?limit=100')).body as unknown[];
    const inList = list.map(x => RecordSummary.parse(x));
    assert.equal(inList.find(x => x.id === r.id)!.statedName, NAME);
    assert.equal(inList.find(x => x.id === without.id)!.statedName, null);
    const page = SearchPageResponse.parse((await c.get(`/v1/search/page?q=${encodeURIComponent(r.title)}`)).body);
    assert.equal(page.records.find(x => x.id === r.id)!.statedName, NAME);

    const audited = await api.db.orm.select().from(auditEvent).where(eq(auditEvent.targetId, r.id));
    assert.equal(JSON.stringify(audited).includes(NAME), false, 'the audit trail holds no text of the record');
    // A shared page's record keeps its shape: the written name is not in it.
    assert.equal('statedName' in sharedRecord(r), false);
  });

  test('a blank, too long or many-line name is refused', async () => {
    const evidence = await chat();
    for (const statedName of ['', '  ', 'x'.repeat(201), 'Mira\nTobin', 'Mira\u0000', 7]) {
      const r = await c.post('/v1/records', bodyOf(evidence, { statedName }));
      assert.deepEqual([r.status, r.body.error], [400, 'validation_failed'], JSON.stringify(statedName));
    }
    assert.equal((await c.post('/v1/records', bodyOf(evidence, { statedName: 'x'.repeat(200) }))).status, 201);
    assert.equal((await c.post('/v1/records', bodyOf(evidence, { statedName: null }))).status, 201);
  });

  test('an edit adds, keeps and takes away the name, each with its version; a confirmed record’s name cannot change', async () => {
    const r = await mark();
    const patch = async (body: object) => {
      const x = await c.patch(`/v1/records/${r.id}`, body);
      assert.equal(x.status, 200, JSON.stringify(x.body));
      return RecordDetail.parse(x.body);
    };
    const named = await patch({ statedName: NAME });
    assert.deepEqual([named.statedName, named.versionNo, named.versions[1]!.changeKind, named.statedByActorId], [NAME, 2, 'edit', null]);
    assert.deepEqual([named.versions[0]!.snapshot.statedName, named.versions[1]!.snapshot.statedName], [null, NAME]);
    assert.equal((await patch({ statedName: NAME })).versionNo, 2, 'the same name is no change');
    const role = await patch({ statedRole: 'third_party' });
    assert.deepEqual([role.statedName, role.statedRole], [NAME, 'third_party'], 'another change keeps it');
    const cleared = await patch({ statedName: null });
    assert.equal(cleared.statedName, null);
    assert.equal(cleared.statedRole, 'third_party');
    await patch({ statedName: NAME });

    const confirmed = await c.post(`/v1/records/${r.id}/confirm`, {});
    assert.equal(confirmed.body.statedName, NAME);
    for (const statedName of ['Tobin', null]) {
      const refused = await c.patch(`/v1/records/${r.id}`, { statedName });
      assert.deepEqual([refused.status, refused.body.error], [409, 'confirmed_record_immutable']);
    }
    // A replacement takes the name it is given, and none when it is given none.
    const evidence = await chat();
    const next = await c.post(`/v1/records/${r.id}/supersede`, bodyOf(evidence, { statedName: 'Tobin' }));
    assert.equal(next.body.statedName, 'Tobin', JSON.stringify(next.body));
    const bare = await c.post(`/v1/records/${r.id}/supersede`, bodyOf(evidence));
    assert.equal(bare.status, 201);
    assert.equal(bare.body.statedName, null);
  });

  test('a context pack carries it as the source’s wording, beside who said it', async () => {
    const pack = await packOf((await mark({ statedName: NAME })).id, 'person');
    const attribution = (pack.json as any).records[0].attribution;
    assert.deepEqual([attribution.statedName, attribution.statedByDisplayName, (pack.json as any).formatVersion], [NAME, null, 1]);
    assert.match(pack.markdown, /- Stated by: unknown .*\n- Name as written in the source: "Mira" \(not a checked identity\)\n/);
    const stored = await c.get(`/v1/exports/${pack.exportRunId}`);
    assert.equal(stored.body.json.records[0].attribution.statedName, NAME);
    const none = await packOf((await mark()).id, 'person');
    assert.equal(JSON.stringify(none.json).includes('statedName'), false);
    assert.equal(none.markdown.includes('Name as written'), false);
  });

  test('never send to AI covers it: withheld from AI reads and packs, and shown there otherwise', async () => {
    const secret = await mark({ statedName: 'Ilse P.' }, false);
    const open = await mark({ statedName: NAME });
    const withheld = await c.get(`/v1/records/${secret.id}`, AI);
    assert.equal(withheld.body.contentWithheld, true);
    const everything = [withheld.body, (await c.get('/v1/records?limit=100', AI)).body, await packOf(secret.id, 'ai')];
    assert.equal(JSON.stringify(everything).includes('Ilse P.'), false);
    assert.equal((await c.get(`/v1/records/${open.id}`, AI)).body.statedName, NAME);
    assert.equal((await packOf(open.id, 'ai')).markdown.includes(`"${NAME}"`), true);
    // Marked never send later: withheld from then on.
    assert.equal((await c.patch(`/v1/sources/${open.evidence[0]!.sourceId}`, { aiAllowed: false })).status, 200);
    assert.equal(JSON.stringify((await c.get(`/v1/records/${open.id}`, AI)).body).includes(NAME), false);
  });

  test('it is the record’s text: it stays when the source is deleted and goes with the record', async () => {
    const r = await mark({ statedName: NAME });
    assert.equal((await c.del(`/v1/sources/${r.evidence[0]!.sourceId}`, { reason: 'test' })).status, 204);
    const after = RecordDetail.parse((await c.get(`/v1/records/${r.id}`)).body);
    assert.deepEqual([after.statedName, after.title, after.evidence[0]!.available], [NAME, r.title, false]);
    assert.equal((await c.del(`/v1/records/${r.id}`)).status, 204);
    const left = await api.db.pool.query('SELECT (SELECT count(*) FROM record WHERE id = $1) + (SELECT count(*) FROM record_version WHERE record_id = $1) AS n', [r.id]);
    assert.equal(Number(left.rows[0].n), 0);
  });

  test('backups of both formats carry it, and a backup made before it existed restores', async () => {
    const r = await mark({ statedName: NAME });
    const { backupId } = await makeBackup(api, c);
    const { bytes } = await download(api, backupId);
    const rows = lines(bytes);
    const records = rows.filter(l => l.t === 'record');
    assert.equal(records.find(l => l.r.id === r.id)!.r.statedName, NAME);

    const restoreFile = async (file: Buffer<ArrayBuffer>) => {
      const to = await install();
      const upload = await uploadFile(to.api, to.c, file);
      const job = await runJob(to.api, to.c, (await to.c.post('/v1/restore', { uploadId: upload.id })).body.id);
      assert.equal(job.status, 'succeeded', JSON.stringify(job));
      return RecordDetail.parse((await to.c.get(`/v1/records/${r.id}`)).body);
    };
    const same = await restoreFile(bytes);
    assert.equal(same.statedName, NAME);
    assert.equal(same.versions[0]!.snapshot.statedName, NAME);

    // The file as the previous release wrote it: no such column on a record.
    for (const l of records) delete l.r.statedName;
    const content = `${rows.slice(0, -1).map(l => JSON.stringify(l)).join('\n')}\n`;
    const trailer = rows[rows.length - 1]!;
    trailer.trailer.sha256 = sha256(content);
    const old = await restoreFile(gzipSync(`${content}${JSON.stringify(trailer)}\n`));
    assert.equal(old.statedName, null);
    assert.equal(old.title, r.title);

    const v1 = (await c.post('/v1/backup', {})).body;
    const restoreDocument = async (backup: unknown) => {
      const to = await install();
      const x = await to.c.post('/v1/restore', { backup });
      assert.equal(x.status, 200, JSON.stringify(x.body));
      return RecordDetail.parse((await to.c.get(`/v1/records/${r.id}`)).body);
    };
    assert.equal((await restoreDocument(v1)).statedName, NAME);
    for (const row of v1.records) delete row.statedName;
    assert.equal((await restoreDocument(v1)).statedName, null);
  });
});

describe('migration 0030 on a database of the previous release (integration)', { skip: skipIntegration }, () => {
  test('existing records keep their row with no written name; the check and the three indexes are there', async () => {
    const name = `poii_test_${nonce().replace(/[^a-z0-9]/g, '')}written`;
    const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const all = fileURLToPath(new URL('../drizzle/', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'poii-test-previous-'));
    const db = new pg.Client({ connectionString: url.toString() });
    try {
      for (const file of readdirSync(all).filter(f => f.endsWith('.sql') && f < '0030')) copyFileSync(join(all, file), join(dir, file));
      await runMigrations(url.toString(), dir, () => undefined);
      await db.connect();
      const [ws, owner, id] = [newId(), newId(), newId()];
      await db.query(`INSERT INTO workspace (id, name) VALUES ($1, 'W')`, [ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name) VALUES ($1, $2, 'person', 'Owner')`, [owner, ws]);
      await db.query(`INSERT INTO record (id, workspace_id, kind, title, statement_mode, created_by_actor_id) VALUES ($1, $2, 'fact', 'Kept', 'quoted', $3)`, [id, ws, owner]);
      const before = (await db.query('SELECT * FROM record')).rows[0];

      copyFileSync(join(all, '0030_written_name_and_indexes.sql'), join(dir, '0030_written_name_and_indexes.sql'));
      assert.equal((await runMigrations(url.toString(), dir, () => undefined)).applied, 1);
      assert.deepEqual((await db.query('SELECT * FROM record')).rows[0], { ...before, stated_name: null });
      for (const bad of ['', 'x'.repeat(201)]) {
        await assert.rejects(db.query('UPDATE record SET stated_name = $1', [bad]), /record_stated_name/);
      }
      const indexes = (await db.query(`SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN
        ('approval_antecedent_idx', 'record_evidence_revision_idx', 'source_arrival_revision_idx') ORDER BY indexname`)).rows;
      assert.deepEqual(indexes.map(i => [i.indexname, /UNIQUE/.test(i.indexdef), /\((\w+)\)$/.exec(i.indexdef)?.[1]]), [
        ['approval_antecedent_idx', false, 'antecedent_record_id'],
        ['record_evidence_revision_idx', false, 'revision_id'],
        ['source_arrival_revision_idx', false, 'revision_id'],
      ]);
    } finally {
      await db.end().catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});
