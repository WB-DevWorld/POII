// ADR-0026 §11: the data model of saving chats from connected tools, on a database migrated as it was before the capture
// migration and then upgraded. Existing owner tokens keep their scopes and pass the widened check; a capture token must
// name its connection and hold `capture` alone; the three new tables keep their shapes, checks and unique rules; and
// deleting a saved chat's source marks the chat deleted and clears every waiting message's text in the same statement
// (the hand-written trigger). The codes the database allows are the contract's. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { CaptureChatState, CaptureFidelity, CaptureMessageRole, CaptureNeverSendReason, CaptureSaves, CaptureTool, CaptureWay } from '@poii/contracts';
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

const drizzleDir = fileURLToPath(new URL('../drizzle/', import.meta.url));
const migrations = readdirSync(drizzleDir).filter(f => f.endsWith('.sql')).sort();
// Found by its name, so the tests hold when the migration is renumbered behind others.
const captureMigration = migrations.find(f => /^\d{4}_capture\.sql$/.test(f));

/** The quoted values of a check constraint's `IN (…)` list, as the capture migration creates it. */
function checkValues(name: string): string[] {
  assert.ok(captureMigration, 'the capture migration exists');
  const sqlText = readFileSync(join(drizzleDir, captureMigration), 'utf8');
  const match = new RegExp(`CONSTRAINT "${name}" CHECK \\(([^\\n]*)`).exec(sqlText);
  assert.ok(match?.[1], `${name} is created`);
  const list = /IN \(([^)]*)\)/.exec(match[1])?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map(m => m[1]!);
}

describe('saving chats from connected tools: the codes (unit)', () => {
  test('the database checks allow exactly the contract codes', () => {
    assert.deepEqual(checkValues('capture_connection_tool_check'), CaptureTool.options);
    assert.deepEqual(checkValues('capture_chat_tool_check'), CaptureTool.options);
    assert.deepEqual(checkValues('capture_chat_fidelity_check'), CaptureFidelity.options);
    assert.deepEqual(checkValues('capture_chat_state_check'), CaptureChatState.options);
    assert.deepEqual(checkValues('capture_chat_never_send_reason_check'), CaptureNeverSendReason.options);
    assert.deepEqual(checkValues('capture_message_role_check'), CaptureMessageRole.options);
    assert.deepEqual(CaptureWay.options, ['hook', 'connector']);
    const migration = readFileSync(join(drizzleDir, captureMigration!), 'utf8');
    const saves = /CONSTRAINT "capture_chat_saves_check" CHECK \(([^\n]*)/.exec(migration)?.[1] ?? '';
    assert.deepEqual([...(/ARRAY\[([^\]]*)\]/.exec(saves)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(m => m[1]), CaptureSaves.options);
    // The way check names both ways (and only those) with their tools.
    const way = readFileSync(join(drizzleDir, captureMigration!), 'utf8');
    for (const value of CaptureWay.options) assert.match(way, new RegExp(`"capture_connection"\\."way" = '${value}'`));
  });
});

describe('migration of saving chats from connected tools (integration)', { skip: skipIntegration }, () => {
  test('tokens keep their scopes; capture tokens, connections, chats and messages hold their rules; deleting the source clears the words', async () => {
    const name = `poii_test_${nonce().replace(/[^a-z0-9]/g, '')}cap`;
    const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const capture = captureMigration;
    assert.ok(capture, 'the capture migration exists');
    const before = mkdtempSync(join(tmpdir(), 'poii-test-migrations-'));
    const db = new pg.Client({ connectionString: url.toString() });
    try {
      for (const file of migrations.filter(f => f < capture)) copyFileSync(join(drizzleDir, file), join(before, file));
      await runMigrations(url.toString(), before, () => undefined);
      await db.connect();
      const ids = {
        ws: randomUUID(), owner: randomUUID(), readToken: randomUUID(), readTokenActor: randomUUID(), hookActor: randomUUID(),
        captureToken: randomUUID(), captureTokenActor: randomUUID(), connection: randomUUID(), connection2: randomUUID(),
        source: randomUUID(), revision: randomUUID(), chat: randomUUID(),
      };
      await db.query(`INSERT INTO workspace (id, name) VALUES ($1, 'Workspace')`, [ids.ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name, authority) VALUES ($1, $2, 'person', 'Owner', 'owner')`, [ids.owner, ids.ws]);
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent_token', 'Token: notes')`, [ids.readTokenActor, ids.ws]);
      const token = (id: string, actorId: string, scopes: string[], connectionId: string | null = null) => outcome(db,
        `INSERT INTO owner_token (id, workspace_id, actor_id, owner_actor_id, name, secret_prefix, secret_sha256, scopes, expires_at${connectionId ? ', capture_connection_id' : ''})
         VALUES ($1, $2, $3, $4, 'token', 'poii_abcdefg', $5, $6, now() + interval '1 day'${connectionId ? ', $7' : ''})`,
        [id, ids.ws, actorId, ids.owner, sha256Hex(id), scopes, ...(connectionId ? [connectionId] : [])]);
      await db.query('BEGIN');
      assert.equal(await token(ids.readToken, ids.readTokenActor, ['read', 'propose']), 'ok', 'a token as before the migration');
      assert.equal(await token(randomUUID(), randomUUID(), ['capture']), '23514', 'before the migration there is no scope capture');
      await db.query('COMMIT');

      await runMigrations(url.toString(), drizzleDir, () => undefined);
      await db.query('BEGIN');
      const kept = (await db.query(`SELECT scopes, capture_connection_id FROM owner_token WHERE id = $1`, [ids.readToken])).rows[0];
      assert.deepEqual(kept, { scopes: ['read', 'propose'], capture_connection_id: null }, 'an existing token keeps its scopes and names no connection');

      // Connections: a hook is Claude Code without a connector connection; the connector way needs one.
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name, details) VALUES ($1, $2, 'ai_assistant', 'Claude Code, through the POII hook', '{}')`, [ids.hookActor, ids.ws]);
      const connection = (id: string, tool: string, way: string, extra = '') => outcome(db,
        `INSERT INTO capture_connection (id, workspace_id, created_by_actor_id, tool, way, assistant_actor_id${extra ? ', saving, stopped_at' : ''})
         VALUES ($1, $2, $3, $4, $5, $6${extra})`, [id, ids.ws, ids.owner, tool, way, ids.hookActor]);
      assert.equal(await connection(randomUUID(), 'claude', 'hook'), '23514', 'only Claude Code saves by the hook');
      assert.equal(await connection(randomUUID(), 'chatgpt', 'connector'), '23514', 'the connector way names its connector connection');
      assert.equal(await connection(randomUUID(), 'codex', 'hook'), '23514', 'an unknown tool');
      assert.equal(await connection(randomUUID(), 'claude_code', 'hook', ', true, now()'), '23514', 'stopped means saving is off');
      assert.equal(await connection(ids.connection, 'claude_code', 'hook'), 'ok');
      const settings = (await db.query(`SELECT ai_allowed, saving FROM capture_connection WHERE id = $1`, [ids.connection])).rows[0];
      assert.deepEqual(settings, { ai_allowed: false, saving: true }, 'new chats are kept away from AI unless the person chose otherwise');

      // A capture token names its connection and holds `capture` alone; one per connection; no other token holds it.
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent_token', 'Capture token')`, [ids.captureTokenActor, ids.ws]);
      assert.equal(await token(randomUUID(), ids.captureTokenActor, ['capture']), '23514', 'capture without a connection');
      assert.equal(await token(randomUUID(), ids.captureTokenActor, ['capture', 'read'], ids.connection), '23514', 'capture and something else');
      assert.equal(await token(randomUUID(), ids.captureTokenActor, ['propose'], ids.connection), '23514', 'a connection token that is not capture');
      assert.equal(await token(randomUUID(), ids.captureTokenActor, ['read', 'capture']), '23514');
      assert.equal(await token(ids.captureToken, ids.captureTokenActor, ['capture'], ids.connection), 'ok');
      const another = randomUUID();
      await db.query(`INSERT INTO actor (id, workspace_id, kind, display_name) VALUES ($1, $2, 'agent_token', 'Capture token 2')`, [another, ids.ws]);
      assert.equal(await token(randomUUID(), another, ['capture'], ids.connection), '23505', 'one token per connection');

      // A saved chat: its source of kind import, unique per connection by the tool's chat id and by POII's key.
      const text = '# Claude Code session 0a1b2c3d (harbour)\n\nSaved by the POII hook from Claude Code.\n';
      await db.query(`INSERT INTO source (id, workspace_id, title, kind, origin_key, ai_allowed, created_by_actor_id) VALUES ($1, $2, 'Claude Code session', 'import', $3, false, $4)`,
        [ids.source, ids.ws, `capture:${ids.chat}`, ids.captureTokenActor]);
      await db.query(`INSERT INTO source_revision (id, source_id, revision_no, content_text, content_sha256, byte_length, line_count, created_by_actor_id)
        VALUES ($1, $2, 1, $3, $4, $5, 3, $6)`, [ids.revision, ids.source, text, sha256Hex(text), Buffer.byteLength(text), ids.captureTokenActor]);
      const chat = (id: string, values: { toolChatId?: string; key?: string; tool?: string; fidelity?: string; source?: string | null; state?: string; connection?: string } = {}) => outcome(db,
        `INSERT INTO capture_chat (id, workspace_id, connection_id, tool, fidelity, tool_chat_id, chat_key, source_id, assistant_actor_id, created_by_actor_id, state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, ids.ws, values.connection ?? ids.connection, values.tool ?? 'claude_code', values.fidelity ?? 'exact', values.toolChatId ?? 'session-1',
          values.key ?? 'C-4F2A90', values.source === undefined ? ids.source : values.source, ids.hookActor, ids.captureTokenActor, values.state ?? 'saving']);
      assert.equal(await chat(randomUUID(), { fidelity: 'retold' }), '23514', 'the hook saves word for word');
      assert.equal(await chat(randomUUID(), { tool: 'claude', fidelity: 'exact' }), '23514', 'an assistant retells');
      assert.equal(await chat(randomUUID(), { key: 'chat-1' }), '23514', 'POII\'s key has its own shape');
      assert.equal(await chat(randomUUID(), { source: null }), '23514', 'a chat without a source is a deleted one');
      assert.equal(await chat(randomUUID(), { state: 'deleted' }), '23514', 'a deleted chat has no source');
      const saves = async (list: string) => {
        const id = randomUUID();
        const other = randomUUID();
        await db.query(`INSERT INTO source (id, workspace_id, title, kind, created_by_actor_id) VALUES ($1, $2, 'Saves', 'import', $3)`, [other, ids.ws, ids.owner]);
        const result = await chat(id, { toolChatId: `saves-${id.slice(0, 8)}`, key: `C-${id.slice(0, 6).toUpperCase().replace(/[^0-9A-Z]/g, '0')}`, source: other });
        if (result !== 'ok') return result;
        return outcome(db, `UPDATE capture_chat SET saves = $2::text[] WHERE id = $1`, [id, list]);
      };
      assert.equal(await saves('{answers}'), 'ok', 'a tool may send the answers only');
      assert.equal(await saves('{}'), '23514', 'a tool sends something');
      assert.equal(await saves('{answers,thinking}'), '23514', 'only prompts and answers');
      assert.equal(await chat(ids.chat), 'ok');
      const both = (await db.query(`SELECT saves FROM capture_chat WHERE id = $1`, [ids.chat])).rows[0];
      assert.deepEqual(both, { saves: ['prompts', 'answers'] }, 'prompts and answers unless the tool says otherwise');
      assert.equal(await chat(randomUUID(), { key: 'C-0B1C2D' }), '23505', 'the same tool chat id twice in one connection');
      assert.equal(await chat(randomUUID(), { toolChatId: 'session-2' }), '23505', 'the same key twice in one connection');
      const otherSource = randomUUID();
      await db.query(`INSERT INTO source (id, workspace_id, title, kind, created_by_actor_id) VALUES ($1, $2, 'Other', 'import', $3)`, [otherSource, ids.ws, ids.owner]);
      assert.equal(await chat(randomUUID(), { connection: ids.connection2, source: otherSource }), 'ok', 'another connection may use the same ids (no foreign key)');

      // Messages: their text only while they wait; unique by key and by arrival number; a settled one says where.
      const message = (seq: number, key: string, values: { state?: string; text?: string | null; overLimit?: boolean; no?: number | null; settled?: boolean; dropped?: string | null } = {}) => outcome(db,
        `INSERT INTO capture_message (id, chat_id, workspace_id, created_by_actor_id, seq, message_key, role, state, text, text_sha256, char_count, over_limit, message_no, revision_id, start_char, end_char, settled_at, dropped_reason)
         VALUES ($1, $2, $3, $4, $5, $6, 'person', $7, $8, $9, 3, $10, $11, $12, $13, $14, $15, $16)`,
        [randomUUID(), ids.chat, ids.ws, ids.captureTokenActor, seq, key, values.state ?? 'waiting', values.text === undefined ? 'Hi.' : values.text,
          sha256Hex('Hi.'), values.overLimit ?? false, values.no ?? null, values.settled ? ids.revision : null, values.settled ? 60 : null,
          values.settled ? 120 : null, values.settled ? new Date() : null, values.dropped ?? null]);
      assert.equal(await message(1, 'p1/prompt', { state: 'settled', no: 1, settled: true }), '23514', 'a settled message holds no text');
      assert.equal(await message(1, 'p1/prompt', { overLimit: true }), '23514', 'a message over the limit holds no text');
      assert.equal(await message(1, 'p1/prompt', { state: 'settled', text: null, settled: true }), '23514', 'a settled message has its number');
      assert.equal(await message(1, 'p1/prompt', { state: 'dropped', text: null }), '23514', 'a dropped message says why');
      assert.equal(await message(1, 'p1/prompt', { state: 'dropped', text: null, dropped: 'gone' }), '23514');
      assert.equal(await message(1, 'p1/prompt', { state: 'settled', text: null, no: 1, settled: true }), 'ok');
      assert.equal(await message(2, 'p2/prompt'), 'ok');
      assert.equal(await message(3, 'p2/prompt'), '23505', 'one message per key');
      assert.equal(await message(2, 'p3/prompt'), '23505', 'one message per arrival number');
      assert.equal(await message(3, 'p3/prompt', { overLimit: true, text: null }), 'ok');
      assert.equal(await message(4, 'p4/prompt', { state: 'dropped', text: null, dropped: 'alone' }), 'ok');
      assert.equal(await outcome(db, `UPDATE capture_message SET catch_up_turn = 'transcript/2' WHERE chat_id = $1 AND message_key = 'p2/prompt'`, [ids.chat]), 'ok',
        'a held prompt remembers the catch-up turn that matched it');
      assert.equal(await outcome(db, `UPDATE capture_message SET catch_up_turn = '' WHERE chat_id = $1 AND message_key = 'p2/prompt'`, [ids.chat]), '23514');
      await db.query('COMMIT');

      // Deleting the source: the chat is marked deleted and its waiting words go in the same statement; keys stay.
      await db.query(`DELETE FROM source WHERE id = $1`, [ids.source]);
      const gone = (await db.query(`SELECT state, source_id, deleted_at IS NOT NULL AS deleted FROM capture_chat WHERE id = $1`, [ids.chat])).rows[0];
      assert.deepEqual(gone, { state: 'deleted', source_id: null, deleted: true });
      const messages = (await db.query(`SELECT message_key, state, text, dropped_reason, revision_id FROM capture_message WHERE chat_id = $1 ORDER BY seq`, [ids.chat])).rows;
      assert.deepEqual(messages, [
        { message_key: 'p1/prompt', state: 'settled', text: null, dropped_reason: null, revision_id: null },
        { message_key: 'p2/prompt', state: 'dropped', text: null, dropped_reason: 'deleted', revision_id: null },
        { message_key: 'p3/prompt', state: 'dropped', text: null, dropped_reason: 'deleted', revision_id: null },
        { message_key: 'p4/prompt', state: 'dropped', text: null, dropped_reason: 'alone', revision_id: null },
      ]);
      const words = (await db.query(`SELECT count(*)::int AS n FROM capture_message WHERE text IS NOT NULL`)).rows[0];
      assert.equal(words.n, 0, 'no text of the deleted chat is left');

      // Stopping a connection keeps its chats; deleting a connection removes its token (access data goes together).
      await db.query(`DELETE FROM capture_connection WHERE id = $1`, [ids.connection]);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM owner_token WHERE id = $1`, [ids.captureToken])).rows[0].n, 0);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM capture_chat WHERE id = $1`, [ids.chat])).rows[0].n, 1, 'the chat is workspace data');
    } finally {
      await db.end().catch(() => undefined);
      rmSync(before, { recursive: true, force: true });
      const dropper = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await dropper.connect();
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await dropper.end();
    }
  });
});
