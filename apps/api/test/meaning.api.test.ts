// ADR-0028 search by meaning through the real HTTP API on a fresh, migrated database. The model is a stand-in made here (a
// few groups of words that mean the same), so what is tested is POII's part: what is read and what is not, that the search by words
// never changes, never-send, deletion, new versions, and that a backup leaves the vectors out and a restore works without.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { AI_CONTEXT_HEADER, RecordDetail, SearchPageResponse, SearchResponse, SourceView } from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { configureHttpApp, createApp, createPorts } from '../src/app.module.js';
import { config } from '../src/config.js';
import { createDb, type Db } from '../src/db/client.js';
import { MeaningIndexer } from '../src/modules/search/meaning-indexer.service.js';
import { EMBEDDING_DIMENSIONS, EmbeddingUnavailable, type EmbeddingPort } from '../src/ports/embedding.js';
import { client, createFreshDatabase, skipIntegration, span, type Client } from './helpers.js';

const GROUPS = [['host', 'server', 'rent', 'machine'], ['soup', 'lunch', 'canteen', 'menu'], ['deliver', 'courier', 'parcel', 'van']];

/** Words of one group point the same way; every other word a little its own way. */
class StandIn implements EmbeddingPort {
  model = 'stand-in/1';
  read: string[] = [];
  down = false;
  during: (() => Promise<void>) | null = null;
  start = async () => undefined;
  close = async () => undefined;

  private vector(text: string): Float32Array {
    const out = new Float32Array(EMBEDDING_DIMENSIONS);
    for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
      const group = GROUPS.findIndex(g => g.some(w => word.startsWith(w)));
      const name = group >= 0 ? `group ${group}` : word;
      const weight = group >= 0 ? 1 : 0.1;
      for (let block = 0; block * 32 < out.length; block++) {
        createHash('sha256').update(`${name} ${block}`).digest().forEach((byte, i) => { out[block * 32 + i]! += weight * (byte - 127.5); });
      }
    }
    return out;
  }

  async embed(texts: readonly string[]): Promise<Float32Array[][]> {
    this.read.push(...texts);
    await this.during?.();
    return texts.map(t => [this.vector(t)]);
  }

  async embedQuery(text: string): Promise<Float32Array> {
    if (this.down) throw new EmbeddingUnavailable('test');
    return this.vector(text);
  }
}

interface MeaningApi {
  c: Client;
  db: Db;
  indexer: MeaningIndexer;
  close: () => Promise<void>;
}

async function start(databaseUrl: string, embedding: EmbeddingPort | null): Promise<MeaningApi> {
  const storageDir = mkdtempSync(join(tmpdir(), 'poii-test-storage-'));
  const settings = config({ DATABASE_URL: databaseUrl, GIT_SHA: 'test', PORT: '0', POII_STORAGE_LOCAL_DIR: storageDir });
  const db = createDb(databaseUrl, 4);
  const ports = { ...createPorts(settings, db), embedding };
  const app = await NestFactory.create(createApp(settings, db, ports).module, { logger: false, bodyParser: false });
  configureHttpApp(app, ports);
  await app.listen(0, '127.0.0.1');
  return {
    c: client((await app.getUrl()).replace('[::1]', '127.0.0.1')), db, indexer: app.get(MeaningIndexer),
    close: async () => {
      await app.close();
      await db.close();
      rmSync(storageDir, { recursive: true, force: true });
    },
  };
}

describe('search by meaning (integration, fresh database)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> } | undefined;
  let api: MeaningApi | undefined;
  let c: Client;
  const model = new StandIn();
  const HOSTING = 'Owner: We will rent the machine in Falkenstein from January.\n\nOk.\n';
  const ids: Record<'hosting' | 'lunch' | 'secret' | 'record' | 'secretRecord', string> = { hosting: '', lunch: '', secret: '', record: '', secretRecord: '' };

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  }
  const newSource = async (title: string, content: string, aiAllowed = true) =>
    SourceView.parse(await ok(c.post('/v1/sources', { kind: 'paste', title, content, aiAllowed }), 201)).id;
  const search = async (q: string, extra = '&meaning=1', headers = {}) => SearchResponse.parse(await ok(c.get(`/v1/search?q=${encodeURIComponent(q)}${extra}`, headers)));
  const near = async (q: string) => (await search(q)).byMeaning!.hits.map(h => h.id);
  const count = async (table: string) => Number((await api!.db.orm.execute<{ n: string }>(sql`SELECT count(*) AS n FROM ${sql.identifier(table)}`)).rows[0]!.n);

  before(async () => {
    database = await createFreshDatabase();
    api = await start(database.url, model);
    c = api.c;
    ids.hosting = await newSource('Winter plans', HOSTING);
    ids.lunch = await newSource('Food', 'The canteen has a new menu with three kinds of soup.');
    const secretText = 'The server of the client is rented under another name.';
    ids.secret = await newSource('Private', secretText, false);
    const record = async (sourceId: string, title: string, text: string, quote: string) => RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId, ...span(text, quote), role: 'primary' }],
    }), 201)).id;
    ids.record = await record(ids.hosting, 'Rent the machine in Falkenstein', HOSTING, 'rent the machine');
    ids.secretRecord = await record(ids.secret, 'The client server is rented', secretText, 'The server of the client');
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('until something is read a search says so, and its hits by words are there', async () => {
    const before = await search('machine');
    assert.equal(before.byMeaning!.state, 'reading');
    assert.deepEqual(before.byMeaning!.hits, []);
    assert.deepEqual(before.hits.map(h => h.id).sort(), [ids.hosting, ids.record].sort());
  });

  test('other words with the same meaning find a source at its passage and a record; the words’ hits do not change', async () => {
    await api!.indexer.drain();
    const plain = await search('where do we host', '');
    assert.equal(plain.byMeaning, undefined, 'only when asked for');
    const answer = await search('where do we host');
    assert.deepEqual({ ...answer, byMeaning: undefined }, { ...plain, byMeaning: undefined });
    assert.equal(answer.byMeaning!.state, 'ready');
    assert.deepEqual(answer.byMeaning!.hits.map(h => h.id).sort(), [ids.hosting, ids.record].sort());
    const hit = answer.byMeaning!.hits.find(h => h.id === ids.hosting)!;
    assert.equal(hit.type, 'source');
    assert.equal(HOSTING.slice(hit.passage!.startChar, hit.passage!.endChar), 'Owner: We will rent the machine in Falkenstein from January.');
    assert.equal(hit.headline, 'Owner: We will rent the machine in Falkenstein from January.');
    assert.equal(answer.byMeaning!.hits.find(h => h.id === ids.record)!.kind, 'decision');

    // What the words find is not said twice, and a query for exact words has no part by meaning.
    assert.deepEqual(await near('machine'), []);
    assert.equal((await search('"where do we host"')).byMeaning, undefined);
  });

  test('the search page gives what each row by meaning shows, in the same answer', async () => {
    const page = SearchPageResponse.parse(await ok(c.get('/v1/search/page?q=host&meaning=1')));
    assert.deepEqual(page.search.hits, []);
    assert.deepEqual(page.sources.map(s => s.id), [ids.hosting]);
    assert.deepEqual(page.records.map(r => r.id), [ids.record]);
    assert.equal(page.records[0]!.primaryEvidence!.sourceId, ids.hosting);
    assert.ok(page.filings.length <= 1);
  });

  test('never send to AI: neither the source nor its record is given to the model, kept, or found by meaning; words still find both', async () => {
    assert.ok(model.read.length > 0);
    assert.ok(model.read.every(t => !t.includes('client')), JSON.stringify(model.read));
    const answer = await search('client machine');
    assert.ok(!answer.byMeaning!.hits.some(h => h.id === ids.secret || h.id === ids.secretRecord));
    assert.deepEqual((await search('client')).hits.map(h => h.id).sort(), [ids.secret, ids.secretRecord].sort());
    const ai = await search('host', '&meaning=1', { [AI_CONTEXT_HEADER]: '1' });
    assert.deepEqual(ai.byMeaning!.hits.map(h => h.id).sort(), [ids.hosting, ids.record].sort());
  });

  test('a source marked never-send later is left out at once, with its record, and its vectors go at the next step', async () => {
    const text = 'The courier brings the parcel with a small van.';
    const id = await newSource('Post', text);
    const record = RecordDetail.parse(await ok(c.post('/v1/records', {
      kind: 'fact', title: 'A courier brings it', statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: id, ...span(text, 'The courier'), role: 'primary' }],
    }), 201)).id;
    await api!.indexer.drain();
    assert.deepEqual((await near('how do we deliver')).sort(), [id, record].sort());
    const kept = await count('meaning_vector');
    await ok(c.patch(`/v1/sources/${id}`, { aiAllowed: false }));
    assert.deepEqual(await near('how do we deliver'), []);
    await api!.indexer.step();
    assert.equal(await count('meaning_vector'), kept - 2);

    // Allowed again by a person: read again.
    await ok(c.patch(`/v1/sources/${id}`, { aiAllowed: true }));
    await api!.indexer.drain();
    assert.ok((await near('how do we deliver')).includes(id));
    await ok(c.del(`/v1/sources/${id}`, {}), 204);
    assert.ok(!(await near('how do we deliver')).includes(id), 'deleted with its vectors');
  });

  test('a source marked never-send while the model reads it is not kept', async () => {
    const id = await newSource('Post again', 'Another courier with another parcel in a van.');
    const kept = await count('meaning_vector');
    model.during = async () => {
      model.during = null;
      await ok(c.patch(`/v1/sources/${id}`, { aiAllowed: false }));
    };
    await api!.indexer.drain();
    assert.equal(await count('meaning_vector'), kept);
  });

  test('a new version replaces what was read of the old one', async () => {
    const id = await newSource('Weekly plan', 'The parcel leaves with the courier on Monday.');
    await api!.indexer.drain();
    assert.ok((await near('deliver')).includes(id));
    await ok(c.post(`/v1/sources/${id}/revisions`, { content: 'Lunch is soup from the canteen on Monday.' }), 201);
    assert.ok(!(await near('deliver')).includes(id), 'the old version is no longer found');
    await api!.indexer.drain();
    assert.ok(!(await near('deliver')).includes(id));
    assert.ok((await near('menu')).includes(id));
  });

  test('a model that does not answer leaves the words’ hits as they are', async () => {
    model.down = true;
    const answer = await search('machine');
    model.down = false;
    assert.equal(answer.byMeaning!.state, 'unavailable');
    assert.deepEqual(answer.hits, (await search('machine', '')).hits);
  });

  test('a text the model cannot read is passed over after two tries and holds nothing up', async () => {
    const bad = await newSource('Bad', 'A courier whose parcel cannot be read.');
    const good = await newSource('Later', 'A van with a parcel for the canteen.');
    const failing = async () => {
      if (model.read.at(-1)!.includes('cannot be read')) throw new Error('unreadable');
    };
    model.during = failing;
    let failures = 0;
    for (let steps = 0; steps < 20; steps++) {
      const more = await api!.indexer.step().catch(() => {
        failures++;
        return true;
      });
      if (!more) break;
    }
    model.during = null;
    assert.equal(failures, 2);
    const found = await search('deliver');
    assert.ok(found.byMeaning!.hits.some(h => h.id === good) && !found.byMeaning!.hits.some(h => h.id === bad));
    assert.equal(found.byMeaning!.state, 'reading');
  });

  test('another model’s vectors are never compared: they are removed and everything is read again', async () => {
    const total = await count('meaning_item');
    model.model = 'stand-in/2';
    assert.deepEqual(await near('where do we host'), []);
    await api!.indexer.drain();
    assert.ok((await near('where do we host')).includes(ids.hosting));
    // The one passed over above stays so: failures are counted by source.
    assert.equal(await count('meaning_item'), total);
  });

  test('while it is off nothing is read or answered, whatever a request asks', async () => {
    const off = await start(database!.url, null);
    try {
      assert.equal(await off.indexer.step(), false);
      const asked = await ok(off.c.get('/v1/search?q=machine&meaning=1'));
      assert.deepEqual(asked, await ok(off.c.get('/v1/search?q=machine')));
      assert.ok(!('byMeaning' in asked));
    } finally {
      await off.close();
    }
  });

  test('a backup leaves it out; a restore into a clean install works and reads everything again', async () => {
    const backup = await c.post('/v1/backup');
    assert.ok(backup.status < 300, JSON.stringify(backup.body).slice(0, 300));
    assert.ok(!JSON.stringify(backup.body).includes('meaning_'), 'no table of it in the backup');
    const other = await createFreshDatabase();
    const restored = await start(other.url, model);
    try {
      const reply = await restored.c.post('/v1/restore', { backup: backup.body.backup ?? backup.body });
      assert.ok(reply.status < 300, JSON.stringify(reply.body).slice(0, 300));
      const answer = async () => SearchResponse.parse(await ok(restored.c.get('/v1/search?q=host&meaning=1'))).byMeaning!;
      assert.deepEqual(await answer(), { state: 'reading', hits: [] });
      await restored.indexer.drain();
      assert.deepEqual((await answer()).hits.map(h => h.id).sort(), [ids.hosting, ids.record].sort());
    } finally {
      await restored.close();
      await other.drop();
    }
  });
});
