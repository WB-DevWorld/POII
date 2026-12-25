import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApiError, ApiTimeoutError, apiBase, apiJson, apiRaw, apiUrl, issueLines, query, signInPath, toProblem } from '../src/lib/api';
import { forwardToApi } from '../src/lib/forward';
import { explainCode } from '../src/lib/format';
import { API_LONG_TIMEOUT_MS, API_TIMEOUT_MS } from '../src/lib/timeouts';

test('API base comes from the internal URL and never from the browser', () => {
  const previous = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = 'http://api:3001';
  assert.equal(apiBase(), 'http://api:3001');
  delete process.env.API_INTERNAL_URL;
  assert.equal(apiBase(), 'http://localhost:3001');
  if (previous) process.env.API_INTERNAL_URL = previous;
});

test('API errors become readable problems with code, message and validation issues', () => {
  const problem = toProblem(
    new ApiError(400, {
      error: 'validation_failed',
      message: 'The request did not match the contract',
      requestId: 'req-1',
      details: [{ path: ['evidence', 0, 'endChar'], message: 'Too small' }, { message: 'Bad' }, 'noise'],
    }),
  );
  assert.deepEqual(problem, {
    code: 'validation_failed',
    message: 'The request did not match the contract',
    status: 400,
    requestId: 'req-1',
    issues: ['evidence.0.endChar: Too small', 'Bad'],
  });
  assert.deepEqual(toProblem(new ApiError(502, null)), { code: 'http_502', message: 'The API answered with status 502.', status: 502, requestId: undefined });
  assert.equal(toProblem(new TypeError('fetch failed')).code, 'api_unreachable');
  assert.deepEqual(issueLines('x'), []);
});

test('query drops empty values', () => {
  assert.equal(query({ a: 'x', b: undefined, c: '', d: 0, e: null }), '?a=x&d=0');
  assert.equal(query({}), '');
});

// --- time limits -------------------------------------------------------------------------------------------

type Seen = { url: string; requestId: string | undefined };

/** A stand-in API: `/v1/slow` never answers, `/v1/stall` sends headers and half a body, everything else answers at once. */
async function startApi(): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    const id = req.headers['x-request-id'];
    seen.push({ url: req.url ?? '', requestId: Array.isArray(id) ? id[0] : id });
    if (req.url === '/v1/slow') return;
    if (req.url === '/v1/stall') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"ok":');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function withApi(run: (api: Awaited<ReturnType<typeof startApi>>) => Promise<void>): Promise<void> {
  const previous = process.env.API_INTERNAL_URL;
  const api = await startApi();
  process.env.API_INTERNAL_URL = api.url;
  try {
    await run(api);
  } finally {
    if (previous) process.env.API_INTERNAL_URL = previous;
    else delete process.env.API_INTERNAL_URL;
    await api.close();
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('every call sends its own request id and an answer in time passes through', async () => {
  await withApi(async api => {
    assert.deepEqual(await apiJson('/v1/fine'), { ok: true });
    assert.deepEqual(await apiJson('/v1/fine'), { ok: true });
    assert.equal((await apiRaw('/v1/fine')).status, 200);
    const ids = api.seen.map(call => call.requestId ?? '');
    assert.equal(ids.length, 3);
    for (const id of ids) assert.match(id, UUID);
    assert.equal(new Set(ids).size, 3);
  });
});

test('a call the API never answers ends in api_timeout with the request id that was sent', async () => {
  await withApi(async api => {
    const started = Date.now();
    const error = await apiJson('/v1/slow', { timeoutMs: 150 }).then(
      () => null,
      (caught: unknown) => caught,
    );
    assert.ok(Date.now() - started < 5_000, 'the limit ended the call');
    assert.ok(error instanceof ApiTimeoutError);
    assert.equal(error.timeoutMs, 150);
    assert.equal(error.requestId, api.seen[0]?.requestId);
    assert.deepEqual(toProblem(error), { code: 'api_timeout', message: 'The API did not answer within 0 seconds.', requestId: error.requestId });
    assert.match(explainCode('api_timeout') ?? '', /did not answer in time/);

    await assert.rejects(apiRaw('/v1/slow', { timeoutMs: 150 }), ApiTimeoutError);
  });
});

test('the limit also ends an answer whose body stops arriving', async () => {
  await withApi(async () => {
    await assert.rejects(apiJson('/v1/stall', { timeoutMs: 150 }), ApiTimeoutError);
  });
});

test('a timeout reads as whole seconds, and a refused connection stays api_unreachable', async () => {
  assert.equal(toProblem(new ApiTimeoutError(API_TIMEOUT_MS, 'req-2')).message, 'The API did not answer within 15 seconds.');
  assert.equal(toProblem(new ApiTimeoutError(API_LONG_TIMEOUT_MS, 'req-3')).message, 'The API did not answer within 80 seconds.');
  const previous = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = 'http://127.0.0.1:9';
  try {
    const error = await apiJson('/v1/fine', { timeoutMs: 5_000 }).then(
      () => null,
      (caught: unknown) => caught,
    );
    assert.equal(toProblem(error).code, 'api_unreachable');
  } finally {
    if (previous) process.env.API_INTERNAL_URL = previous;
    else delete process.env.API_INTERNAL_URL;
  }
});

// --- what the web app may reach (ADR-0015 §8: GET /metrics is for the monitoring agent only) ----------------

test('the web app reaches only /v1 and /health on the API, whatever a path segment holds', () => {
  const previous = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = 'http://api.internal:3001';
  try {
    assert.equal(apiUrl('/v1/sources/abc?limit=5'), 'http://api.internal:3001/v1/sources/abc?limit=5');
    assert.equal(apiUrl('/v1'), 'http://api.internal:3001/v1');
    assert.equal(apiUrl('/health/ready'), 'http://api.internal:3001/health/ready');
    for (const path of [
      '/metrics', '/METRICS', '/metrics/', '/v1/../metrics', '/v1/labels/../../metrics', '/v1/%2e%2e/metrics', '/v1/%2E%2E/%2e%2e/metrics',
      '/health/../metrics', '/healthz', '/v1x/sources', '/', '',
    ]) assert.equal(apiUrl(path), null, path);
  } finally {
    if (previous) process.env.API_INTERNAL_URL = previous;
    else delete process.env.API_INTERNAL_URL;
  }
});

test('a refused path never leaves the web app: apiJson, apiRaw and forwardToApi answer 404', async () => {
  await withApi(async api => {
    const refused = await apiJson('/v1/labels/../../metrics').then(
      () => null,
      (caught: unknown) => caught,
    );
    assert.ok(refused instanceof ApiError);
    assert.equal(refused.status, 404);
    assert.equal(refused.code, 'not_found');
    await assert.rejects(apiRaw('/v1/%2e%2e/metrics'), (error: unknown) => error instanceof ApiError && error.status === 404);
    const forwarded = await forwardToApi(new Request('http://web.test/api/jobs/x'), '/v1/jobs/../../metrics', 'GET');
    assert.equal(forwarded.status, 404);
    assert.equal(api.seen.length, 0, 'nothing reached the API');
    assert.equal((await forwardToApi(new Request('http://web.test/api/jobs/x'), '/v1/fine', 'GET')).status, 200);
    assert.deepEqual(api.seen.map(call => call.url), ['/v1/fine']);
  });
});

test('a 401 from a sign-in AccessLobby ended sends the browser to the AccessLobby sign-in with prompt=login (peer guide §15, rule 8)', async () => {
  assert.equal(await signInPath(), '/signin');
  assert.equal(await signInPath({ accessLobbyEnded: true }), '/signin?accesslobby=session_ended');
});

test('a list given a page at a time is read to its end, unless the caller names a limit', async () => {
  const rows = Array.from({ length: 230 }, (_, i) => i);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '', 'http://api');
    seen.push(`${url.pathname}${url.search}`);
    const from = Number(url.searchParams.get('cursor') ?? 0);
    const to = from + Number(url.searchParams.get('limit') ?? 50);
    res.writeHead(200, { 'content-type': 'application/json', ...(to < rows.length ? { 'x-poii-next-cursor': String(to) } : {}) });
    res.end(JSON.stringify(rows.slice(from, to)));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const previous = process.env.API_INTERNAL_URL;
  process.env.API_INTERNAL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.deepEqual(await apiJson('/v1/list?projectId=p'), rows);
    assert.deepEqual(seen.splice(0), ['/v1/list?projectId=p', '/v1/list?projectId=p&limit=100&cursor=50', '/v1/list?projectId=p&limit=100&cursor=150']);
    assert.deepEqual(await apiJson('/v1/list?cursor=200'), rows.slice(200));
    assert.deepEqual(await apiJson('/v1/list?limit=2'), [0, 1]);
    assert.equal(seen.length, 2, 'a named limit is one call');
  } finally {
    if (previous) process.env.API_INTERNAL_URL = previous;
    else delete process.env.API_INTERNAL_URL;
    await new Promise(resolve => server.close(resolve));
  }
});
