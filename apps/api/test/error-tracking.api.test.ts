// ADR-0015 §8 error tracking in the running API: a fake ingest server on localhost (node:http) stands in for GlitchTip.
// A 500 sends exactly one envelope with the allowlisted fields; a 4xx sends nothing; an API without
// POII_ERROR_TRACKING_DSN sends nothing; the title and text of a created source, which the failing request carries in
// its body, path, query and headers, appear nowhere in what arrives. The 500 is forced as in ai.process-logs.test.ts:
// a CHECK constraint added to this test's own fresh database refuses the revision, so the database error's detail
// quotes the very text that must not leave the server. No production code path is added for the test.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { ErrorReporter } from '../src/error-tracking/reporter.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

interface Arrival {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean, ms = 5_000): Promise<void> {
  const until = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await sleep(20);
  }
}

describe('error tracking from the API (integration, fake ingest server)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let ingest: Server | undefined;
  let on: TestApi | undefined;
  let off: TestApi | undefined;
  let c: Client;
  let cOff: Client;
  const arrivals: Arrival[] = [];

  before(async () => {
    database = await createFreshDatabase();
    ingest = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', chunk => chunks.push(chunk as Buffer));
      req.on('end', () => {
        arrivals.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"id":"0"}');
      });
    });
    await new Promise<void>(resolve => ingest!.listen(0, '127.0.0.1', resolve));
    const port = (ingest.address() as AddressInfo).port;
    on = await startApi(database.url, { POII_ERROR_TRACKING_DSN: `http://publickey@127.0.0.1:${port}/42`, POII_ERROR_TRACKING_ENVIRONMENT: 'test' });
    off = await startApi(database.url, { POII_ERROR_TRACKING_ENVIRONMENT: 'test' });
    c = client(on.base);
    cOff = client(off.base);
  });

  after(async () => {
    await on?.close();
    await off?.close();
    await database?.drop();
    await new Promise<void>(resolve => (ingest ? ingest.close(() => resolve()) : resolve()));
  });

  test('a 500 sends one allowlisted envelope; a 4xx or an API without the DSN sends none; the source text never arrives', async () => {
    assert.equal(on!.app.get(ErrorReporter).enabled, true);
    assert.equal(off!.app.get(ErrorReporter).enabled, false);

    const mark = `CANARY-${nonce()}`;
    const title = `Title ${mark} source text`;
    const content = `A distinctive sentence about ${mark} that must never leave the server.\n`;
    const fault = `FAULT-${nonce()}`;
    const created = await c.post('/v1/sources', { title, kind: 'paste', content });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id: string = created.body.id;
    const carried = { 'x-canary': mark, cookie: `poii_session=${encodeURIComponent(title)}`, 'user-agent': title };

    // 4xx answers, each carrying the source's words in its path, query, headers or body: nothing is sent.
    assert.equal((await c.get(`/v1/sources/${randomUUID()}?q=${encodeURIComponent(title)}`, { ...carried, 'x-request-id': mark })).status, 404);
    assert.equal((await c.post('/v1/sources', { title, kind: 'not-a-kind', content }, carried)).status, 400);
    assert.equal((await c.get(`/no-such-path-${encodeURIComponent(title)}`, carried)).status, 404);
    await sleep(300);
    assert.equal(arrivals.length, 0, 'nothing for a 4xx');

    // A 500: this database now refuses any revision containing the fault marker, so the INSERT that carries the
    // source's text as a statement parameter fails inside the request.
    await on!.db.pool.query(`ALTER TABLE source_revision ADD CONSTRAINT test_fault_injection CHECK (position('${fault}' in content_text) = 0)`);
    const requestId = randomUUID();
    const failing = await c.post(
      `/v1/sources/${id}/revisions?q=${encodeURIComponent(title)}`,
      { content: `${content}Second ${mark} paragraph. ${fault}\n` },
      { ...carried, 'x-request-id': requestId },
    );
    assert.equal(failing.status, 500, JSON.stringify(failing.body));
    assert.equal(failing.body.requestId, requestId);
    await waitFor(() => arrivals.length >= 1);
    await sleep(300);
    assert.equal(arrivals.length, 1, 'exactly one envelope');

    const arrival = arrivals[0]!;
    assert.equal(arrival.method, 'POST');
    assert.equal(arrival.url, '/api/42/envelope/');
    assert.equal(arrival.headers['content-type'], 'application/x-sentry-envelope');
    assert.match(String(arrival.headers['x-sentry-auth']), /^Sentry sentry_version=7, sentry_key=publickey, sentry_client=poii-error-reporter\/1\.0$/);
    const lines = arrival.body.trimEnd().split('\n');
    assert.equal(lines.length, 3);
    const [header, item, event] = lines.map(line => JSON.parse(line));
    assert.equal(item.type, 'event');
    assert.equal(item.length, Buffer.byteLength(lines[2]!, 'utf8'));
    assert.equal(header.event_id, event.event_id);
    assert.deepEqual(Object.keys(event).sort(), ['environment', 'event_id', 'exception', 'level', 'platform', 'release', 'server_name', 'tags', 'timestamp']);
    assert.equal(event.platform, 'node');
    assert.equal(event.level, 'error');
    assert.equal(event.server_name, 'api');
    assert.equal(event.release, 'test');
    assert.equal(event.environment, 'test');
    assert.deepEqual(event.tags, {
      request_id: requestId, method: 'POST', route: '/v1/sources/:id/revisions', status_class: '5xx', code: 'internal',
      db_code: '23514', db_constraint: 'test_fault_injection',
    });
    const exception = event.exception.values[0];
    assert.equal(event.exception.values.length, 1);
    assert.equal(exception.type, 'DrizzleQueryError');
    assert.equal(exception.value, 'Unhandled DrizzleQueryError');
    const frames = exception.stacktrace.frames as Array<Record<string, unknown>>;
    assert.ok(frames.length > 0);
    for (const frame of frames) {
      assert.deepEqual(Object.keys(frame).filter(k => !['function', 'filename', 'lineno', 'colno', 'in_app'].includes(k)), []);
      if (typeof frame.filename === 'string') assert.ok(!/^([A-Za-z]:|\/)/.test(frame.filename), `relative: ${frame.filename}`);
    }

    // Nothing of what the requests carried: not the title, the text, the marker, the source id, the query or a cookie.
    const everything = JSON.stringify(arrival);
    for (const secret of [mark, title, 'source text', 'distinctive sentence', fault, id, 'poii_session', '?q=', 'insert into']) {
      assert.ok(!everything.includes(secret), `the arrival must not contain ${JSON.stringify(secret)}`);
    }

    // The same failure on an API without POII_ERROR_TRACKING_DSN: nothing more arrives.
    const unreported = await cOff.post(`/v1/sources/${id}/revisions`, { content: `${content}Third ${mark} paragraph. ${fault}\n` }, carried);
    assert.equal(unreported.status, 500);
    await sleep(500);
    assert.equal(arrivals.length, 1, 'nothing while the DSN is unset');
  });
});
