// ADR-0025 (files that are not text), build PR 1: the data model, with nothing that reads a file yet. The database's
// codes are the contract's; a file's revision and its map hold together by their checks; the narrowed unique rule of a
// revision is ready for its contract step (§2); and a v2 backup carries a file's columns, its map, its original byte
// for byte and a citation's place into an empty install, with no file read again (§9, §12 test 14). The rows are
// written here as an extractor will write them in later PRs; the files' bytes are invented and never parsed.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { BackupDocument, Locator, RestoreJobResult, filePartKinds, filePartStates, fileReadReasons, fileReadStates } from '@poii/contracts';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { newId, sha256Hex } from '../src/common/util.js';
import {
  filePartKind, filePartState, fileReadReason, fileReadState, recordEvidence, source, sourceRevision, sourceRevisionPart,
  type SheetLineRun,
} from '../src/db/schema/index.js';
import { countLines } from '../src/domain/text.js';
import { BACKUP_TABLES } from '../src/modules/backup/registry.js';
import { download, lines, makeBackup, runJob, uploadFile, workspaceRows } from './backup-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

type Fresh = { url: string; drop: () => Promise<void> };
const FILE_COLUMNS = ['readState', 'readReason', 'textMadeWith', 'readLeftOut', 'originalFileName'];
const originalKey = (sourceId: string, sha256: string) => `sources/${sourceId}/originals/${sha256}`;

describe('files that are not text: the codes (unit)', () => {
  test('the database enums hold exactly the contract codes', () => {
    assert.deepEqual(fileReadState.enumValues, [...fileReadStates]);
    assert.deepEqual(fileReadReason.enumValues, [...fileReadReasons]);
    assert.deepEqual(filePartKind.enumValues, [...filePartKinds]);
    assert.deepEqual(filePartState.enumValues, [...filePartStates]);
  });

  test('the map is backed up, right after the revisions it belongs to; v1 knows none of it', () => {
    const names = BACKUP_TABLES.map(t => t.name);
    assert.equal(names.indexOf('source_revision_part'), names.indexOf('source_revision') + 1);
    const entry = BACKUP_TABLES.find(t => t.name === 'source_revision_part')!;
    assert.equal(entry.v1Key, null);
    assert.ok(entry.rowBytes, 'a sheet’s cell map can be large: rows are fetched by size');
  });
});

describe('files that are not text: checks and unique rules (integration, a fresh database)', { skip: skipIntegration }, () => {
  let db: Fresh;
  let c: pg.Client;
  const ws = newId();
  const owner = newId();

  const insertSource = async (mediaType = 'application/pdf') => {
    const id = newId();
    await c.query(`INSERT INTO source (id, workspace_id, title, kind, media_type, created_by_actor_id) VALUES ($1, $2, 'A file', 'upload', $3, $4)`, [id, ws, mediaType, owner]);
    return id;
  };
  let revisionNo = 0;
  /** A revision row: a file read whole unless `columns` says otherwise. Values are SQL parameters. */
  const insertRevision = async (sourceId: string, columns: Record<string, unknown> = {}) => {
    const text = 'text' in columns ? String(columns.text) : `Page one of an invented report ${newId()}.`;
    const original = 'originalSha256' in columns ? columns.originalSha256 : sha256Hex(`bytes ${newId()}`);
    const row: Record<string, unknown> = {
      id: newId(), source_id: sourceId, revision_no: ++revisionNo, content_text: text, content_sha256: sha256Hex(text),
      byte_length: Buffer.byteLength(text), line_count: countLines(text), created_by_actor_id: owner,
      storage_key: original ? originalKey(sourceId, String(original)) : null, original_sha256: original,
      original_byte_length: original ? 2048 : null, original_media_type: original ? 'application/pdf' : null,
      text_made_by: 'poii.pdf-text', text_made_by_version: 1, read_state: 'read',
    };
    for (const [key, value] of Object.entries(columns)) {
      if (key === 'text' || key === 'originalSha256') continue;
      row[key] = value;
    }
    const keys = Object.keys(row);
    await c.query(`INSERT INTO source_revision (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    return String(row.id);
  };
  const insertPart = async (revisionId: string, columns: Record<string, unknown>) => {
    const row: Record<string, unknown> = { id: newId(), workspace_id: ws, revision_id: revisionId, created_by_actor_id: owner, ...columns };
    const keys = Object.keys(row);
    await c.query(`INSERT INTO source_revision_part (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  };
  /** The statement is refused by exactly this check or unique index. */
  const refusedBy = async (statement: Promise<unknown>, constraint: string) => {
    await assert.rejects(statement, (e: { code?: string; constraint?: string }) => {
      assert.ok(e.code === '23514' || e.code === '23505', `a check or unique violation, got ${e.code}`);
      assert.equal(e.constraint, constraint);
      return true;
    });
  };

  before(async () => {
    db = await createFreshDatabase();
    c = new pg.Client({ connectionString: db.url });
    await c.connect();
    await c.query(`INSERT INTO workspace (id, name) VALUES ($1, 'Files test')`, [ws]);
    await c.query(`INSERT INTO actor (id, workspace_id, kind, display_name, authority) VALUES ($1, $2, 'person', 'Owner', 'owner')`, [owner, ws]);
  });

  after(async () => {
    await c?.end();
    await db?.drop();
  });

  test('a file revision holds its original, names what read it, and has text exactly when it was read', async () => {
    const s = await insertSource();
    await insertRevision(s, { text_made_with: JSON.stringify({ 'pdfjs-dist': '6.5.438' }), original_file_name: 'report.pdf', read_left_out: JSON.stringify({ pictures: 3 }) });
    await insertRevision(s, { text: '', read_state: 'not_read', read_reason: 'no_text' });
    await insertRevision(s, { text: 'Read in part.', read_state: 'read_in_part' });
    // A conversation's raw export (ADR-0023 §8): an original and how the text was made, but no read state.
    await insertRevision(s, { read_state: null, original_media_type: 'application/json', text_made_by: 'poii.conversation-import' });

    await refusedBy(insertRevision(s, { originalSha256: null }), 'source_revision_file');
    await refusedBy(insertRevision(s, { text_made_by: null, text_made_by_version: null }), 'source_revision_file');
    await refusedBy(insertRevision(s, { read_state: 'not_read', read_reason: 'damaged' }), 'source_revision_file');
    await refusedBy(insertRevision(s, { text: '' }), 'source_revision_file');
    await refusedBy(insertRevision(s, { text: '', read_state: 'not_read' }), 'source_revision_read_reason');
    await refusedBy(insertRevision(s, { read_reason: 'locked' }), 'source_revision_read_reason');
    await refusedBy(insertRevision(s, { read_state: null, read_reason: 'locked' }), 'source_revision_read_reason');
    await refusedBy(insertRevision(s, { read_state: null, read_left_out: JSON.stringify({ macros: 1 }) }), 'source_revision_file_only');
    await refusedBy(insertRevision(s, { read_state: null, originalSha256: null, text_made_by: null, text_made_by_version: null, text_made_with: '{}' }), 'source_revision_text_made_with');
    await refusedBy(insertRevision(s, { read_state: null, originalSha256: null, text_made_by: null, text_made_by_version: null, original_file_name: 'a.pdf' }), 'source_revision_original_file_name');
  });

  test('the map: ranges, states, names, levels, hidden sheets and cell maps hold together', async () => {
    const s = await insertSource('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const text = 'Item\tPrice\nCrane\t4.5\n\nPricing';
    const r = await insertRevision(s, { text, text_made_by: 'poii.xlsx-text' });
    const runs: SheetLineRun[] = [[1, 2, 2]];
    await insertPart(r, { ordinal: 0, kind: 'sheet', number: 1, name: 'Prices', start_char: 0, end_char: 20, state: 'read', line_runs: JSON.stringify(runs) });
    await insertPart(r, { ordinal: 1, kind: 'sheet', number: 2, name: 'Old prices', hidden: true, start_char: 20, end_char: 20, state: 'no_text' });
    await insertPart(r, { ordinal: 2, kind: 'heading', number: 3, name: 'Pricing', level: 1, start_char: 22, end_char: 29, state: 'read' });
    await insertPart(r, { ordinal: 3, kind: 'page', number: 1, start_char: 0, end_char: 29, state: 'read' });

    const part = (ordinal: number, columns: Record<string, unknown>) => insertPart(r, { ordinal, kind: 'page', number: 1, start_char: 0, end_char: 4, state: 'read', ...columns });
    await refusedBy(part(3, {}), 'source_revision_part_ordinal_unique');
    await refusedBy(part(10, { number: 0 }), 'source_revision_part_span');
    await refusedBy(part(10, { start_char: 5, end_char: 4, state: 'no_text' }), 'source_revision_part_span');
    await refusedBy(part(10, { end_char: 0 }), 'source_revision_part_state');
    await refusedBy(part(10, { state: 'no_text' }), 'source_revision_part_state');
    await refusedBy(part(10, { name: 'Page title' }), 'source_revision_part_name');
    await refusedBy(part(10, { kind: 'sheet', line_runs: '[[1,1,1]]' }), 'source_revision_part_name');
    await refusedBy(part(10, { kind: 'heading', name: 'x'.repeat(501), level: 1 }), 'source_revision_part_name');
    await refusedBy(part(10, { kind: 'heading', name: 'Pricing' }), 'source_revision_part_heading');
    await refusedBy(part(10, { kind: 'heading', name: 'Pricing', level: 10 }), 'source_revision_part_heading');
    await refusedBy(part(10, { kind: 'heading', name: 'Pricing', level: 1, end_char: 0, state: 'no_text' }), 'source_revision_part_heading');
    await refusedBy(part(10, { level: 2 }), 'source_revision_part_heading');
    await refusedBy(part(10, { hidden: true }), 'source_revision_part_hidden');
    await refusedBy(part(10, { line_runs: '[[1,1,1]]' }), 'source_revision_part_line_runs');
    await refusedBy(part(10, { kind: 'sheet', name: 'Prices' }), 'source_revision_part_line_runs');

    // The map goes with its revision, and the revision with its source.
    await c.query(`DELETE FROM source WHERE id = $1`, [s]);
    assert.equal((await c.query(`SELECT count(*)::int AS n FROM source_revision_part WHERE revision_id = $1`, [r])).rows[0].n, 0);
  });

  test('the unique rule is narrowed by expand and contract: files by their original, everything else by its text', async () => {
    const indexes = (await c.query<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'source_revision'`)).rows;
    const def = (name: string) => indexes.find(i => i.indexname === name)?.indexdef ?? '';
    assert.match(def('source_revision_hash_unique'), /UNIQUE.*\(source_id, content_sha256\)$/, 'expand only: the old rule stays until its contract migration');
    assert.match(def('source_revision_text_unique'), /UNIQUE.*\(source_id, content_sha256\) WHERE \(read_state IS NULL\)/);
    assert.match(def('source_revision_file_unique'), /UNIQUE.*\(source_id, original_sha256, text_made_by, text_made_by_version, content_sha256\) WHERE \(read_state IS NOT NULL\)/);
    assert.match(def('source_revision_original_idx'), /\(original_sha256\) WHERE \(original_sha256 IS NOT NULL\)/);

    // The contract step, in this throwaway database only: what the narrowed rules allow and refuse once it has run.
    await c.query(`DROP INDEX source_revision_hash_unique`);
    const s = await insertSource();
    const bytes = sha256Hex(`scan ${newId()}`);
    await insertRevision(s, { text: '', read_state: 'not_read', read_reason: 'no_text', originalSha256: bytes });
    await insertRevision(s, { text: '', read_state: 'not_read', read_reason: 'no_text' });
    await refusedBy(insertRevision(s, { text: '', read_state: 'not_read', read_reason: 'no_text', originalSha256: bytes }), 'source_revision_file_unique');
    await insertRevision(s, { text: '', read_state: 'not_read', read_reason: 'no_text', originalSha256: bytes, text_made_by_version: 2 });
    await insertRevision(s, { text: 'Read once the limit was raised.', originalSha256: bytes });
    // A text, and a conversation's raw export of the same text, keep the text rule.
    const t = await insertSource('text/plain');
    const pasted = `A pasted note ${newId()}`;
    await insertRevision(t, { text: pasted, read_state: null, originalSha256: null, text_made_by: null, text_made_by_version: null });
    await refusedBy(insertRevision(t, { text: pasted, read_state: null, originalSha256: null, text_made_by: null, text_made_by_version: null }), 'source_revision_text_unique');
    await refusedBy(insertRevision(t, { text: pasted, read_state: null, original_media_type: 'application/json', text_made_by: 'poii.conversation-import' }), 'source_revision_text_unique');
  });
});

describe('files that are not text in a v2 backup (integration, fresh databases)', { skip: skipIntegration }, () => {
  const dbs: Fresh[] = [];
  const apis: TestApi[] = [];
  let api1: TestApi;
  let c1: Client;
  let workspaceId: string;
  let ownerId: string;
  const originals: Array<{ key: string; bytes: Buffer }> = [];
  let recordId: string;

  async function install(): Promise<{ api: TestApi; c: Client }> {
    const db = await createFreshDatabase();
    dbs.push(db);
    const api = await startApi(db.url, { POII_UPLOAD_CHUNK_BYTES: String(256 * 1024) });
    apis.push(api);
    return { api, c: client(api.base) };
  }

  /** A source holding one file revision, its original in storage and its map, written as an extractor will write them. */
  async function file(input: {
    title: string; mediaType: string; fileName: string; bytes: Buffer; text: string; madeBy: string;
    state: 'read' | 'read_in_part' | 'not_read'; reason?: 'no_text'; leftOut?: Record<string, number>;
    parts: Array<Partial<typeof sourceRevisionPart.$inferInsert>>;
  }): Promise<{ sourceId: string; revisionId: string }> {
    const sourceId = newId();
    const revisionId = newId();
    const sha256 = sha256Hex(input.bytes);
    const key = originalKey(sourceId, sha256);
    await api1.ports.storage.put(key, input.bytes);
    originals.push({ key, bytes: input.bytes });
    await api1.db.orm.transaction(async tx => {
      await tx.insert(source).values({ id: sourceId, workspaceId, title: input.title, kind: 'upload', mediaType: input.mediaType, createdByActorId: ownerId });
      await tx.insert(sourceRevision).values({
        id: revisionId, sourceId, revisionNo: 1, contentText: input.text, contentSha256: sha256Hex(input.text),
        byteLength: Buffer.byteLength(input.text), lineCount: countLines(input.text), storageKey: key, createdByActorId: ownerId,
        originalSha256: sha256, originalByteLength: input.bytes.byteLength, originalMediaType: input.mediaType,
        originalFrom: { uploadSha256: sha256 }, textMadeBy: input.madeBy, textMadeByVersion: 1, textMadeWith: { 'invented-lib': '1.0.0' },
        readState: input.state, readReason: input.reason ?? null, readLeftOut: input.leftOut ?? null, originalFileName: input.fileName,
      });
      for (const [ordinal, part] of input.parts.entries()) {
        await tx.insert(sourceRevisionPart).values({
          id: newId(), workspaceId, revisionId, ordinal, kind: 'page', number: ordinal + 1, startChar: 0, endChar: 0, state: 'no_text',
          createdByActorId: ownerId, ...part,
        });
      }
    });
    return { sourceId, revisionId };
  }

  before(async () => {
    ({ api: api1, c: c1 } = await install());
    const me = (await c1.get('/v1/me')).body;
    workspaceId = me.workspace.id;
    ownerId = me.actor.id;
    const one = 'Page one: the invented harbour budget is 4.5 million.';
    const three = 'Page three: the invented crane order is signed.';
    const pdf = await file({
      title: 'Harbour report', mediaType: 'application/pdf', fileName: 'harbour-report.pdf', bytes: Buffer.from(`%PDF-1.7\n% invented ${newId()}\n`),
      text: `${one}\n\n${three}`, madeBy: 'poii.pdf-text', state: 'read_in_part', leftOut: { pictures: 2 },
      parts: [
        { startChar: 0, endChar: one.length, state: 'read' },
        { startChar: one.length, endChar: one.length },
        { startChar: one.length + 2, endChar: one.length + 2 + three.length, state: 'read' },
      ],
    });
    await file({
      title: 'Scanned letter', mediaType: 'application/pdf', fileName: 'scan.pdf', bytes: Buffer.from(`%PDF-1.4\n% a scan ${newId()}\n`),
      text: '', madeBy: 'poii.pdf-text', state: 'not_read', reason: 'no_text', parts: [{}, {}],
    });
    const sheet = 'Item\tPrice\nCrane\t4.5';
    await file({
      title: 'Prices', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileName: 'prices.xlsx',
      bytes: Buffer.from(`PK\u0003\u0004 invented ${newId()}`), text: sheet, madeBy: 'poii.xlsx-text', state: 'read',
      parts: [
        { kind: 'sheet', name: 'Prices', startChar: 0, endChar: sheet.length, state: 'read', lineRuns: [[1, 2, 2]] },
        { kind: 'sheet', number: 2, name: 'Old prices', hidden: true, startChar: sheet.length, endChar: sheet.length },
      ],
    });
    // A record citing page three: the API computes the locator; its place is set here as a later PR computes it.
    const r = await c1.post('/v1/records', {
      kind: 'fact', title: 'The crane order is signed', statementMode: 'quoted', statedRole: 'third_party',
      evidence: [{ sourceId: pdf.sourceId, startChar: one.length + 2, endChar: one.length + 2 + three.length, role: 'primary' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    recordId = r.body.id;
    await api1.db.orm.update(recordEvidence)
      .set({ locator: sql`${recordEvidence.locator} || '{"place":{"kind":"page","from":3,"to":3}}'::jsonb` })
      .where(eq(recordEvidence.recordId, recordId));
  });

  after(async () => {
    for (const api of apis) await api.close();
    for (const db of dbs) await db.drop();
  });

  test('a v2 backup carries the file columns, the map, the originals and the place; a restore reproduces them without reading a file', async () => {
    const { backupId } = await makeBackup(api1, c1);
    const { bytes } = await download(api1, backupId);
    const all = lines(bytes);
    const header = all[0]!;
    assert.ok(header.tables.indexOf('source_revision_part') === header.tables.indexOf('source_revision') + 1);
    const trailer = all.at(-1)!.trailer as { counts: Record<string, number> };
    assert.equal(trailer.counts.source_revision_part, 7, 'every part of every map');
    const pdfRow = all.find(l => l.t === 'source_revision' && l.r.originalFileName === 'harbour-report.pdf')!;
    assert.equal(pdfRow.r.readState, 'read_in_part');
    assert.deepEqual(pdfRow.r.readLeftOut, { pictures: 2 });
    assert.equal(pdfRow.o, pdfRow.r.originalSha256, 'the original carried is the file, not its text layer');
    const runs = all.find(l => l.t === 'source_revision_part' && l.r.name === 'Prices')!.r.lineRuns;
    assert.deepEqual(runs, [[1, 2, 2]]);

    const { api: api2, c: c2 } = await install();
    const upload = await uploadFile(api2, c2, bytes);
    const started = await c2.post('/v1/restore', { uploadId: upload.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const job = await runJob(api2, c2, started.body.id);
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    assert.equal(RestoreJobResult.parse(job.result).workspaceId, workspaceId);

    const rows1 = await workspaceRows(api1, workspaceId);
    const rows2 = await workspaceRows(api2, workspaceId);
    for (const table of ['source', 'source_revision', 'source_revision_part', 'record_evidence']) {
      assert.deepEqual(rows2[table], rows1[table], `${table}: identical after restore`);
    }
    for (const { key, bytes: kept } of originals) {
      assert.deepEqual(readFileSync(join(api2.storageDir, ...key.split('/'))), kept, `the original at ${key}, byte for byte`);
    }
    const detail = (await c2.get(`/v1/records/${recordId}`)).body;
    const locator = Locator.parse(detail.evidence[0].locator);
    assert.deepEqual(locator.place, { kind: 'page', from: 3, to: 3 }, 'the citation still names its page');
  });

  test('a v1 document refuses a workspace that holds files, and carries none of a file’s own columns', async () => {
    // ADR-0025 §9 (default, owner to confirm, built with PR 4): a workspace that holds a file is refused, pointed at v2.
    const refused = await c1.post('/v1/backup', {});
    assert.deepEqual([refused.status, refused.body.error], [409, 'backup_v1_holds_files'], JSON.stringify(refused.body));
    assert.ok(String(refused.body.message).includes('POST /v1/backups'));
    // Its reading undone (the columns a revision may hold without being a file stay), v1 is made and still leaves out
    // every file column, the name the file arrived under and the libraries' versions included.
    await api1.db.orm.execute(sql`UPDATE source_revision SET read_state = NULL, read_reason = NULL, read_left_out = NULL, read_limit = NULL
      WHERE source_id IN (SELECT id FROM source WHERE workspace_id = ${workspaceId})`);
    const reply = await c1.post('/v1/backup', {});
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const doc = BackupDocument.parse(reply.body);
    assert.ok(doc.revisions.length >= 3);
    for (const revision of doc.revisions) {
      assert.ok('contentText' in revision && 'originalBase64' in revision, 'a v1 revision as before');
      for (const column of FILE_COLUMNS) assert.equal(column in revision, false, column);
    }
  });
});
