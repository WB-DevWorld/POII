// Tests for scripts/poii-past-chats.mjs (ADR-0029, docs/past-chats.md) that need no POII: its settings, its ZIP reader and
// what it does when POII fails. The API here is MOCKED (an HTTP stub); apps/api/test/past-chats.api.test.ts runs the same
// script against the real one. Fictional fixtures only.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { readConfig, runOnce, zipConversationFiles } from '../../scripts/poii-past-chats.mjs';

const chatgpt = readFileSync(new URL('../../fixtures/exports/chatgpt-conversations.json', import.meta.url), 'utf8');
const total = JSON.parse(chatgpt).length;
const LATER = Date.now() + 3_600_000;
let home;
before(() => { home = mkdtempSync(join(tmpdir(), 'poii-past-chats-')); });
after(() => rmSync(home, { recursive: true, force: true }));

/** A ZIP with the given files, each deflated or stored. CRCs are left at 0: the reader does not check them. */
function zip(files) {
  const parts = [];
  const directory = [];
  let at = 0;
  for (const { name, text, stored } of files) {
    const data = stored ? Buffer.from(text) : deflateRawSync(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

let made = 0;
function setUp(settings = {}) {
  const dir = join(home, `case-${made++}`);
  const exportsFolder = join(dir, 'exports');
  mkdirSync(exportsFolder, { recursive: true });
  const configFile = join(dir, 'past-chats.json');
  writeFileSync(configFile, JSON.stringify({ enabled: true, exportsFolder, ...settings }));
  const lines = [];
  const run = options => runOnce({ configFile, claudeDir: join(dir, 'none'), env: {}, now: LATER, log: line => lines.push(line), ...options });
  return { dir, exportsFolder, configFile, lines, run };
}

async function mockApi(answer) {
  const calls = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ url: request.url, authorization: request.headers.authorization, body });
    const { status = 200, reply } = answer(body, calls.length);
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { calls, env: { POII_API_URL: `http://127.0.0.1:${server.address().port}`, POII_TOKEN: `poii_${'T'.repeat(43)}` }, close: () => new Promise(done => server.close(done)) };
}
const created = body => ({ reply: { results: body.conversations.map(() => ({ outcome: 'created', sourceId: null })) } });

test('without the settings file, or without enabled: true, it does nothing', async () => {
  const { configFile, run } = setUp({ enabled: 'yes' });
  assert.equal(await run(), null);
  assert.equal(readConfig(join(home, 'missing.json')), null);
  writeFileSync(configFile, JSON.stringify({ enabled: true, exportsFolder: 'exports' }));
  assert.throws(() => readConfig(configFile), /full path/);
});

test('conversations are found inside a ZIP, other files are not opened, a broken ZIP is refused', () => {
  const file = join(home, 'export.zip');
  writeFileSync(file, zip([
    { name: 'chat.html', text: '<html>' }, { name: 'conversations-000.json', text: '[1]' }, { name: 'data/conversations-001.json', text: '[2]', stored: true },
  ]));
  assert.deepEqual([...zipConversationFiles(file)], ['[1]', '[2]']);
  writeFileSync(file, 'not a zip');
  assert.throws(() => [...zipConversationFiles(file)], /not a ZIP/);
});

test('a dry run counts, sends nothing and remembers nothing', async () => {
  const { dir, exportsFolder, lines, run } = setUp();
  writeFileSync(join(exportsFolder, 'export.zip'), zip([{ name: 'conversations.json', text: chatgpt }]));
  await run({ dryRun: true });
  assert.deepEqual(lines, [`Would send ${total} chats.`]);
  assert.equal(existsSync(join(dir, 'past-chats-state.json')), false);
});

test('a file that cannot be read is left out and named; the others are sent, with the token and never-send', async () => {
  const api = await mockApi(created);
  try {
    const { exportsFolder, lines, run } = setUp();
    writeFileSync(join(exportsFolder, 'broken.zip'), 'x'.repeat(100));
    writeFileSync(join(exportsFolder, 'conversations.json'), chatgpt);
    assert.deepEqual(await run({ env: api.env }), { created: total });
    assert.match(lines[0], /^broken\.zip was left out/);
    assert.equal(api.calls[0].url, '/v1/past-chats');
    assert.equal(api.calls[0].authorization, `Bearer ${api.env.POII_TOKEN}`);
    assert.equal(api.calls[0].body.aiAllowed, false);
    assert.ok(!lines.join().includes(api.env.POII_TOKEN));
  } finally { await api.close(); }
});

test('when POII fails the run stops, and the next one sends only what was not taken', async () => {
  const many = JSON.stringify(Array.from({ length: 45 }, (_, i) => ({ ...JSON.parse(chatgpt)[0], conversation_id: `c-${i}`, id: `c-${i}` })));
  let failing = true;
  const api = await mockApi((body, call) => (failing && call === 2 ? { status: 503, reply: { error: 'down' } } : created(body)));
  try {
    const { exportsFolder, run } = setUp();
    writeFileSync(join(exportsFolder, 'conversations.json'), many);
    await assert.rejects(run({ env: api.env }), /503/);
    failing = false;
    assert.deepEqual(await run({ env: api.env }), { created: 25 });
    assert.deepEqual(await run({ env: api.env }), {});
    assert.deepEqual(api.calls.map(c => c.body.conversations.length), [20, 20, 20, 5]);
  } finally { await api.close(); }
});

test('it refuses half a pair of settings and a plain http address elsewhere', async () => {
  const { run } = setUp();
  await assert.rejects(run({ env: { POII_TOKEN: 'poii_x' } }), /together/);
  await assert.rejects(run({ env: { POII_API_URL: 'http://poii.example', POII_TOKEN: 'poii_x' } }), /https/);
});
