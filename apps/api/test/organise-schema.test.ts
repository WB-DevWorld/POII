// ADR-0021 slice 1: the data model of AI organising suggestions, on a database migrated as it was before migration 0020
// and then upgraded. Existing assignments, previews and consents keep their values and get empty new columns; the new
// checks hold for them. An AI assignment must name its provider, model, confidence, evidence and the person who asked;
// a consent may now cover one run and end with it; the two new tables keep their shapes. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import pg from 'pg';
import { sha256Hex } from '../src/common/util.js';
import { runMigrations } from '../src/migrate.js';
import { nonce, skipIntegration, TEST_DATABASE_URL } from './helpers.js';

/** The SQLSTATE of a refused statement (23514 a check, 23505 a unique index, 23503 a foreign key), or 'ok'. */
async function outcome(client: pg.Client, text: string, values: unknown[] = []): Promise<string> {
  await client.query('SAVEPOINT attempt');
  try {
    await client.query(text, values);
    await client.query('RELEASE SAVEPOINT attempt');
    return 'ok';
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    return (error as { code?: string }).code ?? String(error);
  }
}

describe('migration 0020_organise (integration)', { skip: skipIntegration }, () => {
  test('existing rows keep their values with empty new columns; the new checks, tables and consent kinds hold', async () => {
    const name = `poii_test_${nonce().replace(/[^a-z0-9]/g, '')}m20`;
    const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const drizzleDir = fileURLToPath(new URL('../drizzle/', import.meta.url));
    const before0020 = mkdtempSync(join(tmpdir(), 'poii-test-migrations-'));
    const db = new pg.Client({ connectionString: url.toString() });
    try {
      for (const file of readdirSync(drizzleDir).filter(f => f.endsWith('.sql') && f < '0020')) copyFileSync(join(drizzleDir, file), join(before0020, file));
      await runMigrations(url.toString(), before0020, () => undefined);
      await db.connect();
      const text = 'Legacy notes\nWe run Kubernetes on three nodes.\n';
      const ids = {
        ws: randomUUID(), owner: randomUUID(), token: randomUUID(), ai: randomUUID(), source: randomUUID(), revision: randomUUID(),
        tag: randomUUID(), topic: randomUUID(), project: randomUUID(), folder: randomUUID(), preview: randomUUID(),
        personRow: randomUUID(), agentRow: randomUUID(), passageRow: randomUUID(), once: randomUUID(), standing: randomUUID(),
      };
      await db.query(`INSERT INTO workspace (id, name) VALUES ($1, 'Legacy')`, [ids.ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name, authority) VALUES ($1, $2, 'person', 'Owner', 'owner')`, [ids.owner, ids.ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent_token', 'Labeller')`, [ids.token, ids.ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name, details) VALUES ($1, $2, 'ai_assistant', 'Claude claude-haiku-5-5',
        '{"aiProvider":"anthropic","aiModel":"claude-haiku-5-5"}')`, [ids.ai, ids.ws]);
      await db.query(`INSERT INTO source (id, workspace_id, title, kind, created_by_actor_id) VALUES ($1, $2, 'Legacy', 'paste', $3)`, [ids.source, ids.ws, ids.owner]);
      await db.query(`INSERT INTO source_revision (id, source_id, revision_no, content_text, content_sha256, byte_length, line_count, created_by_actor_id)
        VALUES ($1, $2, 1, $3, $4, $5, 2, $6)`, [ids.revision, ids.source, text, sha256Hex(text), Buffer.byteLength(text), ids.owner]);
      await db.query(`INSERT INTO label (id, workspace_id, kind, name, created_by_actor_id) VALUES ($1, $2, 'tag', 'kubernetes', $3), ($4, $2, 'topic', 'Infrastructure', $3)`,
        [ids.tag, ids.ws, ids.owner, ids.topic]);
      await db.query(`INSERT INTO project (id, workspace_id, name, created_by_actor_id) VALUES ($1, $2, 'Harbour', $3)`, [ids.project, ids.ws, ids.owner]);
      await db.query(`INSERT INTO folder (id, workspace_id, project_id, name, created_by_actor_id) VALUES ($1, $2, $3, 'Notes', $4)`, [ids.folder, ids.ws, ids.project, ids.owner]);
      // Assignments as #133 made them: a person's, a token's suggestion, and one on a passage.
      await db.query(`INSERT INTO label_assignment (id, workspace_id, label_id, target, source_id, target_key, made_by, made_by_actor_id, state, decided_at, decided_by_actor_id)
        VALUES ($1, $2, $3, 'source', $4, $5, 'person', $6, 'confirmed', now(), $6)`, [ids.personRow, ids.ws, ids.topic, ids.source, `source:${ids.source}`, ids.owner]);
      await db.query(`INSERT INTO label_assignment (id, workspace_id, label_id, target, source_id, target_key, made_by, made_by_actor_id, state)
        VALUES ($1, $2, $3, 'source', $4, $5, 'agent', $6, 'suggested')`, [ids.agentRow, ids.ws, ids.tag, ids.source, `source:${ids.source}`, ids.token]);
      await db.query(`INSERT INTO label_assignment (id, workspace_id, label_id, target, source_id, revision_id, start_char, end_char, target_key, made_by, made_by_actor_id, state, decided_at, decided_by_actor_id)
        VALUES ($1, $2, $3, 'passage', $4, $5, 13, 46, $6, 'person', $7, 'confirmed', now(), $7)`,
      [ids.passageRow, ids.ws, ids.tag, ids.source, ids.revision, `passage:${ids.revision}:13:46`, ids.owner]);
      // A preview of finding decisions, and two consents (one source, the workspace), one of them ended.
      await db.query(`INSERT INTO ai_preview (id, workspace_id, created_by_actor_id, provider, model, source_id, revision_id, start_char, end_char,
        prompt_sha256, prompt_chars, input_tokens_estimate, max_output_tokens, estimated_cost_micro_usd, expires_at, price_version, task, tier)
        VALUES ($1, $2, $3, 'anthropic', 'claude-sonnet-5-5', $4, $5, 0, $6, $7, 100, 100, 4000, 5000, now(), '2026-12-03', 'find_decisions', 'mid')`,
      [ids.preview, ids.ws, ids.owner, ids.source, ids.revision, text.length, sha256Hex('prompt')]);
      const tasks = JSON.stringify([{ task: 'find_decisions', tier: 'mid', model: 'claude-sonnet-5-5' }]);
      await db.query(`INSERT INTO ai_consent (id, workspace_id, granted_by_actor_id, mode, subject_kind, subject_id, provider, tasks, price_version, ceiling_micro_usd, expires_at)
        VALUES ($1, $2, $3, 'once', 'source', $4, 'anthropic', $5, '2026-12-03', 1000000, now() + interval '1 day')`, [ids.once, ids.ws, ids.owner, ids.source, tasks]);
      await db.query(`INSERT INTO ai_consent (id, workspace_id, granted_by_actor_id, mode, subject_kind, provider, tasks, price_version, expires_at, ended_at, ended_by_actor_id, end_reason)
        VALUES ($1, $2, $3, 'standing', 'workspace', 'anthropic', $4, '2026-12-03', now() + interval '90 days', now(), $3, 'withdrawn')`, [ids.standing, ids.ws, ids.owner, tasks]);
      const assignmentsBefore = (await db.query('SELECT * FROM label_assignment ORDER BY id')).rows;

      await runMigrations(url.toString(), drizzleDir, () => undefined);

      // Existing rows: every old value kept, every new column empty.
      const assignments = (await db.query('SELECT * FROM label_assignment ORDER BY id')).rows as Array<Record<string, unknown>>;
      const added = ['ai_provider', 'ai_preview_id', 'ai_result_id', 'requested_by_actor_id', 'evidence_revision_id', 'evidence_start_char', 'evidence_end_char', 'passage_sha256'];
      assert.equal(assignments.length, 3);
      for (const [i, row] of assignments.entries()) {
        for (const column of added) assert.equal(row[column], null, `${column} is empty on an existing row`);
        const old = Object.fromEntries(Object.entries(row).filter(([k]) => !added.includes(k)));
        assert.deepEqual(old, assignmentsBefore[i], 'its old values are kept');
      }
      assert.deepEqual((await db.query('SELECT task_input FROM ai_preview')).rows, [{ task_input: null }]);
      assert.deepEqual((await db.query('SELECT subject_kind, end_reason FROM ai_consent ORDER BY subject_kind')).rows,
        [{ subject_kind: 'source', end_reason: null }, { subject_kind: 'workspace', end_reason: 'withdrawn' }]);
      for (const table of ['organise_suggestion', 'organise_passage_done']) {
        assert.equal(Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count), 0, `${table} starts empty`);
      }

      await db.query('BEGIN');
      // An AI assignment names its provider, model, confidence, evidence and requester; a passage one also its hash.
      const aiRow = (overrides: Record<string, unknown>) => {
        const row: Record<string, unknown> = {
          id: randomUUID(), workspace_id: ids.ws, label_id: ids.topic, target: 'passage', source_id: ids.source, revision_id: ids.revision,
          start_char: 13, end_char: 46, target_key: `passage:${ids.revision}:13:46`, made_by: 'ai', made_by_actor_id: ids.ai, state: 'suggested',
          ai_provider: 'anthropic', ai_model: 'claude-haiku-5-5', confidence: 0.8, requested_by_actor_id: ids.owner, ai_preview_id: randomUUID(),
          evidence_revision_id: ids.revision, evidence_start_char: 20, evidence_end_char: 30, passage_sha256: 'a'.repeat(64), ...overrides,
        };
        const columns = Object.keys(row);
        return [`INSERT INTO label_assignment (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row)] as const;
      };
      for (const missing of ['ai_provider', 'ai_model', 'confidence', 'evidence_revision_id', 'requested_by_actor_id', 'passage_sha256']) {
        const blank: Record<string, unknown> = { [missing]: null };
        if (missing === 'evidence_revision_id') Object.assign(blank, { evidence_start_char: null, evidence_end_char: null });
        assert.equal(await outcome(db, ...aiRow(blank)), '23514', `an AI assignment without ${missing} is refused`);
      }
      assert.equal(await outcome(db, ...aiRow({ ai_provider: 'mistral' })), '23514', 'only the two providers');
      assert.equal(await outcome(db, ...aiRow({ evidence_end_char: 20 })), '23514', 'the evidence is a span');
      assert.equal(await outcome(db, ...aiRow({ target: 'source', revision_id: null, start_char: null, end_char: null, target_key: `source:${ids.source}` })), '23514',
        'a passage hash only on a passage');
      assert.equal(await outcome(db, ...aiRow({})), 'ok', 'a complete AI suggestion on a passage');
      assert.equal(await outcome(db, ...aiRow({ target: 'source', revision_id: null, start_char: null, end_char: null, target_key: `source:${ids.source}`, label_id: ids.tag, passage_sha256: null })),
        '23505', 'one assignment per label and target, as before');

      // A consent may cover one run (mode once, with the job's id) and end when it finishes; nothing else is new.
      const consent = (kind: string, subject: string | null, mode: string, reason: string | null) => outcome(db,
        `INSERT INTO ai_consent (id, workspace_id, granted_by_actor_id, mode, subject_kind, subject_id, provider, tasks, price_version, expires_at, ended_at, end_reason)
         VALUES ($1, $2, $3, $4, $5, $6, 'openai', $7, '2026-12-03', now() + interval '1 day', $8, $9)`,
        [randomUUID(), ids.ws, ids.owner, mode, kind, subject, tasks, reason ? new Date() : null, reason]);
      assert.equal(await consent('run', randomUUID(), 'once', null), 'ok');
      assert.equal(await consent('run', randomUUID(), 'once', 'run_finished'), 'ok');
      assert.equal(await consent('run', null, 'once', null), '23514', 'a run has an id');
      assert.equal(await consent('run', randomUUID(), 'standing', null), '23514', 'a run is approved once, not standing');
      assert.equal(await consent('batch', randomUUID(), 'once', null), '23514');
      assert.equal(await consent('source', randomUUID(), 'once', 'finished'), '23514');

      // organise_suggestion: a new label on the source or a passage, or a filing in exactly one project or folder.
      const suggestion = (overrides: Record<string, unknown>) => {
        const row: Record<string, unknown> = {
          id: randomUUID(), workspace_id: ids.ws, created_by_actor_id: ids.owner, made_by_actor_id: ids.ai, kind: 'new_label', source_id: ids.source,
          target: 'source', label_kind: 'tag', label_name: 'Kubernetes', match_key: `new:tag:kubernetes@source:${ids.source}:${randomUUID()}`,
          ai_provider: 'openai', ai_model: 'gpt-6-luna', ai_preview_id: randomUUID(), confidence: 0.6, evidence_revision_id: ids.revision,
          evidence_start_char: 20, evidence_end_char: 30, ...overrides,
        };
        const columns = Object.keys(row);
        return outcome(db, `INSERT INTO organise_suggestion (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
      };
      assert.equal(await suggestion({}), 'ok');
      assert.equal(await suggestion({ label_kind: 'mention', mention_type: 'technology' }), 'ok');
      assert.equal(await suggestion({ label_kind: 'mention' }), '23514', 'a mention has a type');
      assert.equal(await suggestion({ label_kind: 'topic' }), '23514', 'never a new topic');
      assert.equal(await suggestion({ target: 'passage', revision_id: ids.revision, start_char: 13, end_char: 46, passage_sha256: 'b'.repeat(64) }), 'ok');
      assert.equal(await suggestion({ target: 'passage', revision_id: ids.revision, start_char: 13, end_char: 46 }), '23514', 'a passage has its hash');
      assert.equal(await suggestion({ target: 'record' }), '23514');
      const filing = { kind: 'filing', label_kind: null, label_name: null };
      assert.equal(await suggestion({ ...filing, project_id: ids.project }), 'ok');
      assert.equal(await suggestion({ ...filing, folder_id: ids.folder }), 'ok');
      assert.equal(await suggestion({ ...filing, project_id: ids.project, folder_id: ids.folder }), '23514', 'exactly one of project and folder');
      assert.equal(await suggestion({ ...filing }), '23514');
      assert.equal(await suggestion({ ...filing, project_id: ids.project, target: 'passage', revision_id: ids.revision, start_char: 13, end_char: 46, passage_sha256: 'b'.repeat(64) }),
        '23514', 'a filing is for the whole source');
      assert.equal(await suggestion({ confidence: 1.5 }), '23514');
      assert.equal(await suggestion({ ai_provider: 'local' }), '23514');
      assert.equal(await suggestion({ evidence_start_char: 30 }), '23514');
      assert.equal(await suggestion({ state: 'rejected' }), '23514', 'a decided suggestion says when');
      assert.equal(await suggestion({ state: 'rejected', decided_at: new Date(), decided_by_actor_id: ids.owner }), 'ok');
      const key = `folder:${ids.folder}@source:${ids.source}`;
      assert.equal(await suggestion({ ...filing, folder_id: ids.folder, match_key: key }), 'ok');
      assert.equal(await suggestion({ ...filing, folder_id: ids.folder, match_key: key }), '23505', 'the same suggestion is stored once');

      // organise_passage_done: one row per source and passage text, made by a preview or a reused result.
      const done = (hash: string, preview: string | null, result: string | null) => outcome(db,
        `INSERT INTO organise_passage_done (workspace_id, source_id, passage_sha256, created_by_actor_id, ai_preview_id, ai_result_id) VALUES ($1, $2, $3, $4, $5, $6)`,
        [ids.ws, ids.source, hash, ids.owner, preview, result]);
      assert.equal(await done('c'.repeat(64), randomUUID(), null), 'ok');
      assert.equal(await done('d'.repeat(64), randomUUID(), randomUUID()), 'ok');
      assert.equal(await done('c'.repeat(64), randomUUID(), null), '23505');
      assert.equal(await done('e'.repeat(64), null, null), '23514');

      // Deleting the source takes its suggestions, its assignments and its coverage with it.
      await db.query('DELETE FROM source WHERE id = $1', [ids.source]);
      for (const table of ['organise_suggestion', 'organise_passage_done', 'label_assignment']) {
        assert.equal(Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count), 0, `${table} went with the source`);
      }
      await db.query('ROLLBACK');

      // A second run of the migrations changes nothing.
      assert.equal((await runMigrations(url.toString(), drizzleDir, () => undefined)).applied, 0);
    } finally {
      await db.end().catch(() => undefined);
      rmSync(before0020, { recursive: true, force: true });
      const dropper = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await dropper.connect();
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await dropper.end();
    }
  });
});
