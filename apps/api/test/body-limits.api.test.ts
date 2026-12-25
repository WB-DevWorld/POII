// Request bodies by route through real HTTP: a small route refuses a large body with 413, the routes that carry a whole
// text or export still take one, and a large body is read only once the caller is known. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { fromNow, DAY, session, startSigninApi, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, skipIntegration, type TestApi } from './helpers.js';

const MB = 1024 * 1024;

describe('body limits by route (integration, fresh database, password sign-in)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let owner: Browserish;
  let anonymous: Browserish;

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninApi(database.url);
    owner = session(api.base);
    anonymous = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
  });
  after(async () => {
    await api?.close();
    await database?.drop();
  });

  const assertTooLarge = (r: { status: number; body: any }) => {
    assert.equal(r.status, 413, JSON.stringify(r.body));
    assert.equal(r.body.error, 'payload_too_large');
    assert.deepEqual(Object.keys(r.body).sort(), ['error', 'message', 'requestId']);
  };

  test('a small route refuses more than 2 MB with 413, and takes the largest record body', async () => {
    const record = { kind: 'decision', title: 'A long one', statementMode: 'paraphrased', statedRole: 'owner' };
    assertTooLarge(await owner.post('/v1/records', { ...record, body: 'x'.repeat(2 * MB) }));
    assertTooLarge(await owner.patch('/v1/me/settings', { pad: 'x'.repeat(2 * MB) }));
    const largest = await owner.post('/v1/records', { ...record, body: '\u0001'.repeat(100_000) });
    assert.notEqual(largest.status, 413, JSON.stringify(largest.body));
    const raw = await fetch(`${api!.base}/v1/records`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream', cookie: owner.cookie!, 'x-poii-csrf': '1' }, body: new Uint8Array(3 * MB),
    });
    assertTooLarge({ status: raw.status, body: await raw.json() });
  });

  test('a source of 5 MB, its next revision and an export of 5 MB in one request are still taken', async () => {
    const text = 'A line about the harbour timetable.\n'.repeat(Math.ceil((5 * MB) / 36));
    const made = await owner.post('/v1/sources', { title: 'Large', kind: 'paste', content: text });
    assert.equal(made.status, 201, JSON.stringify(made.body).slice(0, 300));
    const revision = await owner.post(`/v1/sources/${made.body.id}/revisions`, { content: `${text}One more line.\n` });
    assert.equal(revision.status, 201, JSON.stringify(revision.body).slice(0, 300));
    const preview = await owner.post('/v1/imports/conversations/preview', { provider: 'chatgpt', data: [], pad: 'x'.repeat(5 * MB) });
    assert.notEqual(preview.status, 413);
    assert.notEqual(preview.status, 401);
    const restore = await owner.post('/v1/restore', { pad: 'x'.repeat(5 * MB) });
    assert.equal(restore.status, 400, JSON.stringify(restore.body).slice(0, 300));
  });

  test('without a session a large body is refused with the same 401 before it is read, whatever it holds', async () => {
    const small = await anonymous.post('/v1/sources', { title: 'x' });
    assert.equal(small.status, 401);
    const send = async (method: string, path: string, body: Uint8Array<ArrayBuffer> | ReadableStream, headers: Record<string, string>) => {
      const r = await fetch(`${api!.base}${path}`, {
        method, body, headers: { 'x-poii-csrf': '1', ...headers }, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
      } as RequestInit);
      return { status: r.status, body: await r.json() as { error: string } };
    };
    // Not JSON: a body that had been read would answer 400.
    const broken = new Uint8Array(Buffer.from(`{"content": ${'x'.repeat(3 * MB)}`));
    const json = { 'content-type': 'application/json' };
    const attempts = [
      await send('POST', '/v1/sources', broken, json),
      await send('POST', '/v1/sources', new Blob([broken]).stream(), json),
      await send('POST', '/v1/restore', new Uint8Array(gzipSync(broken)), { ...json, 'content-encoding': 'gzip' }),
      await send('POST', '/v1/imports/conversations', broken, { ...json, authorization: 'Bearer poii_not-a-token' }),
      await send('PUT', '/v1/uploads/0193a000-0000-7000-8000-000000000000/parts/0', broken, { 'content-type': 'application/octet-stream' }),
    ];
    assert.deepEqual(attempts.map(a => a.status), [401, 401, 401, 401, 401]);
    assert.equal(attempts[0]!.body.error, small.body.error);
    // Someone known gets the answer about the body itself.
    const known = await send('POST', '/v1/sources', broken, { ...json, cookie: owner.cookie! });
    assert.equal(known.status, 400);
  });

  test('an owner token still brings in a large source, and sign-in still reads its own body', async () => {
    const token = await owner.post('/v1/tokens', { name: 'Large text', scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(token.status, 201);
    const made = await session(api!.base, { bearer: token.body.secret }).post('/v1/sources', { title: 'By token', kind: 'paste', content: 'Token line.\n'.repeat(300_000) });
    assert.equal(made.status, 201, JSON.stringify(made.body).slice(0, 300));
  });
});
