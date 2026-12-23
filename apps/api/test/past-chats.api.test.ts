// ADR-0029 past chats: the real script (scripts/poii-past-chats.mjs) against the real API on a fresh database, with the
// fictional exports and Claude Code session of fixtures/. Nothing mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { PastChatsResponse, PastChatsRuns } from '@poii/contracts';
import { eq } from 'drizzle-orm';
import { config } from '../src/config.js';
import { record, source, sourceRevision } from '../src/db/schema/index.js';
import { client, createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

type RunOnce = (options: { configFile: string; env: NodeJS.ProcessEnv; claudeDir: string; now?: number; log: (line: string) => void }) => Promise<Record<string, number> | null>;
const { runOnce } = (await import(new URL('../../../scripts/poii-past-chats.mjs', import.meta.url).href)) as { runOnce: RunOnce };
const fixture = (path: string) => readFileSync(new URL(`../../../fixtures/${path}`, import.meta.url), 'utf8');
const LATER = Date.now() + 3_600_000;

test('the switch takes true or false; anything else stops the start', () => {
  const env = { ...process.env, DATABASE_URL: 'postgres://x@localhost/x' };
  assert.equal(config({ ...env, POII_PAST_CHATS_ENABLED: '' }).pastChatsEnabled, false);
  assert.equal(config({ ...env, POII_PAST_CHATS_ENABLED: 'true' }).pastChatsEnabled, true);
  assert.throws(() => config({ ...env, POII_MEETINGS_ENABLED: 'yes' }), /POII_MEETINGS_ENABLED/);
});

describe('past chats (integration)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let home: string;
  let project: string;
  let sessionFile: string;
  let env: NodeJS.ProcessEnv;
  const run = async () => {
    const lines: string[] = [];
    const counts = await runOnce({ configFile: join(home, 'poii', 'past-chats.json'), env, claudeDir: join(home, 'claude'), now: LATER, log: line => lines.push(line) });
    return { counts, lines };
  };

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url, { POII_PAST_CHATS_ENABLED: 'true' });
    home = mkdtempSync(join(tmpdir(), 'poii-past-chats-'));
    project = join(home, 'lantern');
    const sessions = join(home, 'claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'));
    for (const folder of [join(home, 'poii'), join(home, 'exports'), project, sessions]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(home, 'exports', 'conversations.json'), fixture('exports/chatgpt-conversations.json'));
    writeFileSync(join(home, 'exports', 'conversations-001.json'), fixture('exports/claude-conversations.json'));
    sessionFile = join(sessions, '0f1e2d3c-4b5a-4968-8776-655443322110.jsonl');
    writeFileSync(sessionFile, fixture('claude-code/session.jsonl').replaceAll('/home/dev/projects/lantern', project));
    writeFileSync(join(home, 'poii', 'past-chats.json'), JSON.stringify({ enabled: true, exportsFolder: join(home, 'exports'), claudeCodeProjects: [project] }));
    const token = (await client(api.base).post('/v1/tokens', { name: 'Past chats', scopes: ['propose'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() })).body.secret;
    env = { POII_API_URL: api.base, POII_TOKEN: token };
  });
  after(async () => {
    await api?.close();
    await fresh?.drop();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  test('every chat found becomes a source that is never sent to AI, and nothing becomes a record', async () => {
    const chats = JSON.parse(fixture('exports/chatgpt-conversations.json')).length + JSON.parse(fixture('exports/claude-conversations.json')).length;
    const { counts, lines } = await run();
    assert.deepEqual(counts, { created: chats + 1 }, lines.join('\n'));
    const sources = await api.db.orm.select().from(source);
    assert.equal(sources.length, chats + 1);
    assert.ok(sources.every(s => !s.aiAllowed));
    assert.equal((await api.db.orm.select().from(record)).length, 0);
    const session = sources.find(s => s.originKey === 'claude-code:0f1e2d3c-4b5a-4968-8776-655443322110')!;
    const [text] = await api.db.orm.select().from(sourceRevision).where(eq(sourceRevision.sourceId, session.id));
    assert.match(text!.contentText, /### Message 1 · user · /);
    assert.doesNotMatch(text!.contentText, /TOOL-OUTPUT-NOT-CAPTURED|THINKING-NOT-CAPTURED|FILE-CONTENT-NOT-CAPTURED/);
  });

  test('a second run sends nothing; a session that went on becomes a new revision; without its memory nothing is doubled', async () => {
    assert.deepEqual((await run()).counts, {});
    writeFileSync(sessionFile, `${readFileSync(sessionFile, 'utf8').trimEnd()}\n${fixture('claude-code/session-next-turn.jsonl').replaceAll('/home/dev/projects/lantern', project)}`);
    assert.deepEqual((await run()).counts, { revised: 1 });
    rmSync(join(home, 'poii', 'past-chats-state.json'));
    const { counts } = await run();
    assert.deepEqual(Object.keys(counts!), ['unchanged']);
  });

  test('a chat deleted in POII stays deleted', async () => {
    const c = client(api.base);
    const [session] = await api.db.orm.select().from(source).where(eq(source.originKey, 'claude-code:0f1e2d3c-4b5a-4968-8776-655443322110'));
    assert.equal((await c.del(`/v1/sources/${session!.id}`)).status, 204);
    rmSync(join(home, 'poii', 'past-chats-state.json'));
    assert.equal((await run()).counts!.deleted_skipped, 1);
  });

  test('a session still in use, and one of another folder, are left alone', async () => {
    const now = new Date(LATER);
    utimesSync(sessionFile, now, now);
    assert.deepEqual((await run()).counts, {});
    const other = sessionFile.replace('0f1e2d3c', '1f1e2d3c');
    writeFileSync(other, fixture('claude-code/session.jsonl'));
    assert.deepEqual((await run()).counts, {});
  });

  test('an unreadable chat is reported and the others still come in; the runs are listed', async () => {
    const c = client(api.base);
    const [good] = JSON.parse(fixture('exports/claude-conversations.json')) as [Record<string, unknown>];
    const reply = await c.post('/v1/past-chats', { tool: 'claude', conversations: [{ chat_messages: 'x' }, { ...good, uuid: 'c1a0de00-0000-4000-8000-0000000fffff' }] });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.deepEqual(PastChatsResponse.parse(reply.body).results.map(r => r.outcome), ['unreadable', 'created']);
    const { runs } = PastChatsRuns.parse((await c.get('/v1/past-chats/runs')).body);
    assert.deepEqual(runs[0], { at: runs[0]!.at, tool: 'claude', counts: { unreadable: 1, created: 1 } });
    assert.equal((await c.post('/v1/past-chats', { tool: 'claude', conversations: Array(51).fill(good) })).status, 400);
  });

  test('a read token is refused; switched off, the path does not exist and the script says so', async () => {
    const read = (await client(api.base).post('/v1/tokens', { name: 'R', scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() })).body.secret;
    const refused = await fetch(`${api.base}/v1/past-chats`, { method: 'POST', headers: { authorization: `Bearer ${read}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(refused.status, 403);
    const off = await startApi(fresh.url);
    try {
      assert.equal((await client(off.base).get('/v1/past-chats/runs')).status, 404);
      rmSync(join(home, 'poii', 'past-chats-state.json'), { force: true });
      env = { ...env, POII_API_URL: off.base };
      await assert.rejects(run(), /switched off/);
    } finally { await off.close(); }
  });
});
