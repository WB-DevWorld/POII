// ADR-0015 §8 error tracking, without a database: the DSN setting, the allowlisted event (a canary placed in every
// part of a request and of a database error appears nowhere in the envelope), the limits, the sending side and the
// process handler. The API integration test is error-tracking.api.test.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import { aiDisabled } from '../src/adapters/off.ai-execution.js';
import { ApiExceptionFilter } from '../src/common/exception.filter.js';
import { AppError } from '../src/common/errors.js';
import { config } from '../src/config.js';
import type { Db } from '../src/db/client.js';
import {
  APP_ROOT, buildEvent, envelope, errorTrackingSettings, FIXED_APP_ERROR_MESSAGES, fingerprint, framePath, MAX_REPORTS_PER_MINUTE,
  parseDsn, ReportLimiter, requestTags, stackFrames, type ErrorEvent,
} from '../src/error-tracking/event.js';
import { ErrorReporter, reportProcessErrors } from '../src/error-tracking/reporter.js';
import { JobFailed, JobRunner, type JobRow } from '../src/jobs/job-runner.js';

// The middle part is not hexadecimal on purpose: request, event and trace ids are hex, and a hex canary turns up in
// them by chance (one failed CI on 2026-12-13), which would fail the test with nothing leaked. As in #295.
const CANARY = 'CANARY-7q3z source text';
/** Pieces of the canary that must not appear either (a word of it, URL-encoded or not). */
const CANARY_PARTS = ['CANARY', '7q3z', 'source text', 'source%20text'];
const DSN = 'https://publickey@errors.example.com/1';
const BASE_ENV = { DATABASE_URL: 'postgres://x', GIT_SHA: 'abc123' };

function assertNoCanary(text: string, where: string) {
  for (const part of CANARY_PARTS) assert.ok(!text.includes(part), `${where} must not contain ${JSON.stringify(part)}: ${text.slice(0, 400)}`);
}

/** The event inside an envelope, after checking the envelope's shape. */
function parseEnvelope(body: string): { header: Record<string, unknown>; item: Record<string, unknown>; event: ErrorEvent } {
  assert.ok(body.endsWith('\n'));
  const lines = body.slice(0, -1).split('\n');
  assert.equal(lines.length, 3, 'envelope header, item header, payload');
  const [header, item, payload] = lines.map(line => JSON.parse(line)) as [Record<string, unknown>, Record<string, unknown>, ErrorEvent];
  assert.equal(item.type, 'event');
  assert.equal(item.length, Buffer.byteLength(lines[2]!, 'utf8'));
  assert.equal(header.event_id, payload.event_id);
  assert.ok(!('dsn' in header), 'the envelope does not carry the DSN');
  return { header, item, event: payload };
}

const ALLOWED_EVENT_KEYS = ['environment', 'event_id', 'exception', 'level', 'platform', 'release', 'server_name', 'tags', 'timestamp'];
const ALLOWED_FRAME_KEYS = new Set(['function', 'filename', 'lineno', 'colno', 'in_app']);

function assertAllowlisted(event: ErrorEvent) {
  for (const key of Object.keys(event)) assert.ok(ALLOWED_EVENT_KEYS.includes(key), `unexpected event field ${key}`);
  assert.equal(event.exception.values.length, 1);
  for (const key of Object.keys(event.exception.values[0])) assert.ok(['type', 'value', 'stacktrace'].includes(key), `unexpected exception field ${key}`);
  for (const frame of event.exception.values[0].stacktrace?.frames ?? []) {
    for (const key of Object.keys(frame)) assert.ok(ALLOWED_FRAME_KEYS.has(key), `unexpected frame field ${key}`);
    assert.ok(!('context_line' in frame) && !('vars' in frame) && !('pre_context' in frame) && !('abs_path' in frame));
    if (frame.filename !== undefined) {
      assert.ok(!frame.filename.startsWith('/') && !/^[A-Za-z]:/.test(frame.filename) && !frame.filename.includes('\\'), `relative path: ${frame.filename}`);
    }
  }
}

/** A reporter whose fetch records each call; `respond` decides the answer. */
function recordingReporter(options: { respond?: () => Promise<Response>; now?: () => number; timeoutMs?: number; settings?: ReturnType<typeof errorTrackingSettings> } = {}) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const logs: string[] = [];
  const settings = options.settings === undefined ? errorTrackingSettings({ POII_ERROR_TRACKING_DSN: DSN, POII_ERROR_TRACKING_ENVIRONMENT: 'test' }) : options.settings;
  const reporter = new ErrorReporter(settings, 'abc123', {
    fetch: async (input, init) => {
      calls.push({ url: String(input), headers: init?.headers as Record<string, string>, body: String(init?.body) });
      return options.respond ? options.respond() : new Response('{"id":"x"}', { status: 200 });
    },
    log: line => logs.push(line),
    ...(options.now ? { now: options.now } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { reporter, calls, logs };
}

describe('POII_ERROR_TRACKING_DSN', () => {
  test('a valid DSN gives the ingest URL without the key', () => {
    assert.deepEqual(parseDsn(DSN), { envelopeUrl: 'https://errors.example.com/api/1/envelope/', publicKey: 'publickey', projectId: '1' });
    assert.deepEqual(parseDsn('https://abc123def@errors.example.com:8443/glitchtip/42'), {
      envelopeUrl: 'https://errors.example.com:8443/glitchtip/api/42/envelope/', publicKey: 'abc123def', projectId: '42',
    });
    assert.equal(parseDsn('https://publickey@errors.example.com/7/').projectId, '7');
  });

  test('plain http only to localhost (for tests)', () => {
    assert.equal(parseDsn('http://publickey@127.0.0.1:9000/3').envelopeUrl, 'http://127.0.0.1:9000/api/3/envelope/');
    assert.equal(parseDsn('http://publickey@localhost/3').envelopeUrl, 'http://localhost/api/3/envelope/');
    assert.equal(parseDsn('http://publickey@[::1]:9000/3').envelopeUrl, 'http://[::1]:9000/api/3/envelope/');
    assert.throws(() => parseDsn('http://publickey@errors.example.com/1'), /https only/);
    assert.throws(() => parseDsn('http://publickey@10.0.0.5/1'), /https only/);
    assert.throws(() => parseDsn('ftp://publickey@localhost/1'), /https only/);
  });

  test('bad values are refused, and the message never holds the key', () => {
    const key = 'SECRETKEY9f8e';
    const bad = [
      `https://errors.example.com/1`,
      `https://${key}@errors.example.com/`,
      `https://${key}@errors.example.com/project`,
      `https://${key}:${key}x@errors.example.com/1`,
      `https://${key}@errors.example.com/1?debug=${key}`,
      `https://${key}@errors.example.com/1#${key}`,
      `http://${key}@errors.example.com/1`,
      `not a url ${key}`,
      `https://${key}%20x@errors.example.com/1`,
    ];
    for (const value of bad) {
      let caught: unknown;
      try {
        parseDsn(value);
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof Error, `${value.replace(key, '<key>')} is refused`);
      assert.match(caught.message, /^POII_ERROR_TRACKING_DSN must look like https:\/\/<public key>@<host>\/<project id>/);
      assert.ok(!caught.message.includes(key) && !String(caught.stack).includes(key), 'the key is not in the message or the stack');
      assert.equal(caught.cause, undefined, 'the URL parser\'s error (which holds the input) is not attached');
      // The same through the API's settings: a bad value stops the start, without the key.
      assert.throws(() => config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: value }), e => e instanceof Error && !e.message.includes(key) && !String(e.stack).includes(key));
    }
  });

  test('unset or empty is off; the environment is optional and checked', () => {
    assert.equal(config(BASE_ENV).errorTracking, null);
    assert.equal(config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: '' }).errorTracking, null);
    assert.equal(config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: '  ' }).errorTracking, null);
    assert.equal(config({ ...BASE_ENV, POII_ERROR_TRACKING_ENVIRONMENT: 'staging' }).errorTracking, null);
    assert.deepEqual(config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: DSN, POII_ERROR_TRACKING_ENVIRONMENT: 'staging' }).errorTracking, {
      dsn: parseDsn(DSN), environment: 'staging',
    });
    assert.equal(config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: DSN }).errorTracking?.environment, null);
    assert.throws(() => config({ ...BASE_ENV, POII_ERROR_TRACKING_DSN: DSN, POII_ERROR_TRACKING_ENVIRONMENT: 'my staging' }), /POII_ERROR_TRACKING_ENVIRONMENT must be/);
  });
});

describe('the event is built from the allowlist only', () => {
  test('a request full of the canary (body, query, headers, raw path, message) leaves none of it in the envelope', async () => {
    const { reporter, calls } = recordingReporter();
    const filter = new ApiExceptionFilter(undefined, reporter);
    const res = { setHeader: () => undefined, status() { return this; }, json: () => undefined };
    const encoded = encodeURIComponent(CANARY);
    const request = (extra: Record<string, unknown>) => ({
      method: 'POST',
      url: `/v1/sources/${encoded}/revisions?q=${encoded}`,
      originalUrl: `/v1/sources/${encoded}/revisions?q=${encoded}`,
      path: `/v1/sources/${encoded}/revisions`,
      query: { q: CANARY },
      params: { id: CANARY },
      body: { title: CANARY, content: `Some ${CANARY} paragraph` },
      headers: {
        cookie: `poii_session=${encoded}`, authorization: `Bearer ${encoded}`, 'user-agent': CANARY, referer: `https://x.example/${encoded}`,
        'x-request-id': 'CANARY-7q3z', 'x-forwarded-for': '203.0.113.9',
      },
      // A client-chosen request id that passed the API's own shape check is still not a UUID: left out.
      requestId: 'CANARY-7q3z',
      socket: { remoteAddress: '203.0.113.9' },
      ...extra,
    });
    const host = (req: unknown) => ({ switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) });
    const errors = console.error;
    console.error = () => undefined;
    try {
      const error = new Error(`Could not store ${CANARY}`);
      Object.assign(error, { detail: CANARY, params: [CANARY], query: `insert into source values ('${CANARY}')` });
      filter.catch(error, host(request({})) as never);
      // The same error under its route template (set by RouteTemplateInterceptor when a controller ran).
      filter.catch(new TypeError(CANARY), host(request({ metricsRoute: '/v1/sources/:id/revisions', requestId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' })) as never);
      // A 4xx is never reported.
      filter.catch(new AppError(404, 'not_found', `${CANARY} not found`), host(request({})) as never);
    } finally {
      console.error = errors;
    }
    await reporter.flush();
    assert.equal(calls.length, 2, 'one report per 5xx, none for the 404');
    for (const call of calls) {
      assertNoCanary(JSON.stringify(call), 'the whole call (URL, headers, envelope)');
      assert.ok(!call.body.includes('203.0.113.9'), 'no client address');
      const { event } = parseEnvelope(call.body);
      assertAllowlisted(event);
      assert.equal(event.platform, 'node');
      assert.equal(event.level, 'error');
      assert.equal(event.server_name, 'api');
      assert.equal(event.release, 'abc123');
      assert.equal(event.environment, 'test');
      assert.match(event.event_id, /^[0-9a-f]{32}$/);
      assert.ok(!Number.isNaN(Date.parse(event.timestamp)));
    }
    const [first, second] = calls.map(call => parseEnvelope(call.body).event) as [ErrorEvent, ErrorEvent];
    assert.deepEqual(first.tags, { method: 'POST', route: 'unmatched', status_class: '5xx', code: 'internal' });
    assert.deepEqual(first.exception.values[0].type, 'Error');
    assert.deepEqual(first.exception.values[0].value, 'Unhandled Error');
    assert.deepEqual(second.tags, {
      request_id: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', method: 'POST', route: '/v1/sources/:id/revisions', status_class: '5xx', code: 'internal',
    });
    assert.equal(second.exception.values[0].value, 'Unhandled TypeError');
    assert.ok((second.exception.values[0].stacktrace?.frames.length ?? 0) > 0, 'frames are kept');
  });

  test('a PostgreSQL error that quotes the canary keeps only its SQLSTATE and constraint name', () => {
    const cause = new pg.DatabaseError(`new row for relation "source_revision" violates check constraint "x": ${CANARY}`, 100, 'error');
    Object.assign(cause, {
      code: '23514', constraint: 'source_revision_text_check', detail: `Failing row contains (${CANARY}).`, table: 'source_revision',
      column: 'content_text', where: CANARY, hint: CANARY, schema: 'public',
    });
    // Drizzle wraps it with the statement and its parameters in the message; a parameter can even look like a frame.
    const params = [`${CANARY}\n    at evil (${APP_ROOT}CANARY-7q3z.js:1:1)`, 'other'];
    const error = new DrizzleQueryError('insert into "source_revision" ("content_text") values ($1)', params, cause);
    const event = buildEvent(error, requestTags(error, { method: 'POST', route: '/v1/sources/:id/revisions', status: 500, code: 'internal' }), {
      release: 'abc123', environment: 'staging',
    });
    assertNoCanary(envelope(event), 'the envelope');
    assertAllowlisted(event);
    assert.equal(event.exception.values[0].type, 'DrizzleQueryError');
    assert.equal(event.exception.values[0].value, 'Unhandled DrizzleQueryError');
    assert.equal(event.tags.db_code, '23514');
    assert.equal(event.tags.db_constraint, 'source_revision_text_check');
    assert.ok(!envelope(event).includes('insert into'), 'not the statement');
    assert.ok(!(event.exception.values[0].stacktrace?.frames ?? []).some(f => f.function === 'evil'), 'a frame inside the message is not read');

    // The bare driver error the same way.
    const bare = buildEvent(cause, requestTags(cause, { status: 500, code: 'internal' }), { release: 'abc123', environment: null });
    assertNoCanary(envelope(bare), 'the envelope');
    assert.equal(bare.exception.values[0].type, 'DatabaseError');
    assert.equal(bare.tags.db_constraint, 'source_revision_text_check');
    assert.equal(bare.environment, undefined);
  });

  test('an AppError keeps its code; its message only when it is one of the fixed texts', () => {
    const fixed = aiDisabled();
    const event = buildEvent(fixed, requestTags(fixed, { method: 'GET', route: '/v1/ai/previews/:id', status: 503, code: fixed.code }), { release: 'abc123', environment: null });
    assert.equal(event.tags.code, 'ai_disabled');
    assert.equal(event.tags.status_class, '5xx');
    assert.equal(event.exception.values[0].type, 'AppError');
    assert.equal(event.exception.values[0].value, 'AI execution is off; use the manual path');
    // The fixed texts are still what the code throws.
    assert.ok(FIXED_APP_ERROR_MESSAGES.has(aiDisabled().message));
    const interpolated = new AppError(500, 'import_broken', `The uploaded file ${CANARY}.md could not be read`);
    const other = buildEvent(interpolated, requestTags(interpolated, { status: 500, code: interpolated.code }), { release: 'abc123', environment: null });
    assert.equal(other.tags.code, 'import_broken');
    assert.equal(other.exception.values[0].value, 'AppError import_broken');
    assertNoCanary(envelope(other), 'the envelope');
  });

  test('frames carry a function, a path relative to the app, a line and a column; nothing else', () => {
    const error = new RangeError('boom');
    const frames = stackFrames(error);
    assert.ok(frames.length > 0);
    const own = frames.at(-1)!;
    assert.equal(own.filename, 'apps/api/test/error-tracking.test.ts', 'the newest frame is this file, relative to the repository');
    assert.ok(own.in_app && typeof own.lineno === 'number' && typeof own.colno === 'number');
    for (const frame of frames) for (const key of Object.keys(frame)) assert.ok(ALLOWED_FRAME_KEYS.has(key), key);
    // Paths: inside the app, node_modules and node: internals are kept short; anything else is left out.
    const root = '/app/';
    assert.equal(framePath('/app/apps/api/dist/main.js', root), 'apps/api/dist/main.js');
    assert.equal(framePath('file:///app/apps/api/dist/main.js', root), 'apps/api/dist/main.js');
    assert.equal(framePath('/app/node_modules/.pnpm/pg@8.23.1/node_modules/pg/lib/client.js', root), 'node_modules/pg/lib/client.js');
    assert.equal(framePath('node:internal/process/task_queues', root), 'node:internal/process/task_queues');
    assert.equal(framePath('/home/someone/secret/x.js', root), undefined);
    assert.equal(framePath('/app/apps/api/dist/a file.js', root), undefined);
    assert.equal(framePath('C:\\dev\\poii\\apps\\api\\src\\x.ts', 'C:\\dev\\poii\\'), 'apps/api/src/x.ts');
    // A stack line outside the app keeps its function name only.
    const foreign = Object.assign(new Error('m'), { stack: 'Error: m\n    at Foo.bar (/home/someone/x.js:1:2)\n    at /home/someone/y.js:3:4\n    at async Promise.all (index 0)' });
    assert.deepEqual(stackFrames(foreign, root), [{ function: 'Foo.bar', in_app: false }]);
    // A message that cannot be found in the stack: no frames rather than a guess.
    const changed = new Error('original');
    assert.ok(changed.stack); // V8 writes the stack text on first read, with the message of that moment
    changed.message = `changed ${CANARY}`;
    assert.deepEqual(stackFrames(changed), []);
    // A thrown non-error.
    const nonError = buildEvent(CANARY, {}, { release: 'abc123', environment: null });
    assert.equal(nonError.exception.values[0].type, 'NonError');
    assertNoCanary(envelope(nonError), 'the envelope');
  });

  test('tags outside the allowlist or of the wrong shape are left out', () => {
    const event = buildEvent(new Error('x'), {
      request_id: 'not-a-uuid', method: 'PROPFIND', route: `/v1/x ${CANARY}`, status_class: '5xx', code: CANARY, job_kind: CANARY, ...{ user: CANARY } as object,
    } as never, { release: `bad release ${CANARY}`, environment: `bad env ${CANARY}` });
    assert.deepEqual(event.tags, { status_class: '5xx' });
    assert.equal(event.release, undefined);
    assert.equal(event.environment, undefined);
    assertNoCanary(envelope(event), 'the envelope');
  });
});

describe('limits', () => {
  test(`at most ${MAX_REPORTS_PER_MINUTE} a minute, counted and dropped beyond`, () => {
    let now = 1_000_000;
    const limiter = new ReportLimiter(undefined, undefined, () => now);
    const outcomes = Array.from({ length: 40 }, (_, i) => limiter.check(`f${i}`));
    assert.equal(outcomes.filter(o => o === 'send').length, 30);
    assert.equal(outcomes.filter(o => o === 'rate_limited').length, 10);
    assert.equal(limiter.dropped.rate_limited, 10);
    now += 59_000;
    assert.equal(limiter.check('later'), 'rate_limited');
    now += 1_000;
    assert.equal(limiter.check('next-minute'), 'send');
    assert.ok(limiter.remembered <= 31, `fingerprints remembered: ${limiter.remembered}`);
  });

  test('the same fingerprint is sent at most once a minute', () => {
    let now = 0;
    const limiter = new ReportLimiter(undefined, undefined, () => now);
    assert.equal(limiter.check('same'), 'send');
    now += 30_000;
    assert.equal(limiter.check('same'), 'duplicate');
    assert.equal(limiter.check('other'), 'send');
    now += 30_000;
    assert.equal(limiter.check('same'), 'send');
    assert.equal(limiter.dropped.duplicate, 1);
    // Fingerprints are forgotten after a minute, so memory stays bounded.
    now += 120_000;
    limiter.check('fresh');
    assert.equal(limiter.remembered, 1);
  });

  test('the fingerprint is type, code, route and top frame', () => {
    const error = new Error('a');
    const one = buildEvent(error, { code: 'internal', route: '/v1/a' }, { release: 'r', environment: null });
    const two = buildEvent(error, { code: 'internal', route: '/v1/a' }, { release: 'r', environment: null });
    const three = buildEvent(error, { code: 'internal', route: '/v1/b' }, { release: 'r', environment: null });
    assert.equal(fingerprint(one), fingerprint(two));
    assert.notEqual(fingerprint(one), fingerprint(three));
  });
});

describe('sending', () => {
  const facts = { method: 'GET', route: '/v1/x', status: 500, code: 'internal' };

  test('off: nothing is built or sent', async () => {
    const { reporter, calls } = recordingReporter({ settings: null });
    assert.equal(reporter.enabled, false);
    reporter.captureRequest(new Error('x'), facts);
    reporter.captureJob(new Error('x'), { kind: 'backup.create', code: 'job_error' });
    reporter.captureProcess(new Error('x'), 'uncaughtException');
    await reporter.flush();
    assert.equal(calls.length, 0);
    assert.equal(new ApiExceptionFilter().constructor, ApiExceptionFilter, 'the filter works without a reporter');
  });

  test('one envelope per report to the ingest URL, with the public key in X-Sentry-Auth only', async () => {
    const { reporter, calls } = recordingReporter();
    reporter.captureRequest(new Error('x'), facts);
    await reporter.flush();
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, 'https://errors.example.com/api/1/envelope/');
    assert.equal(call.headers['content-type'], 'application/x-sentry-envelope');
    assert.match(call.headers['x-sentry-auth']!, /^Sentry sentry_version=7, sentry_key=publickey, sentry_client=poii-error-reporter\/1\.0$/);
    assert.ok(!call.body.includes('publickey'), 'the key is not in the body');
    parseEnvelope(call.body);
  });

  test('a deliberate 5xx refusal (503 ai_disabled while AI is off) is not reported', async () => {
    const { reporter, calls } = recordingReporter();
    reporter.captureRequest(aiDisabled(), { ...facts, status: 503, code: 'ai_disabled' });
    reporter.captureJob(aiDisabled(), { kind: 'backup.create', code: 'ai_disabled' });
    await reporter.flush();
    assert.equal(calls.length, 0);
    assert.equal(reporter.sent, 0);
  });

  test('duplicates and floods are dropped; a drop is logged once per minute', async () => {
    const { reporter, calls, logs } = recordingReporter();
    const same = new Error('same place');
    for (let i = 0; i < 5; i++) reporter.captureRequest(same, facts);
    for (let i = 0; i < 40; i++) reporter.captureRequest(new Error('x'), { ...facts, code: `code_${i}` });
    await reporter.flush();
    assert.equal(calls.length, 30);
    assert.equal(logs.filter(l => l.includes('error_tracking.rate_limited')).length, 1);
  });

  test('a failing or hanging ingest never throws; the failure is logged once, without the DSN', async () => {
    let mode: 'refuse' | 'ok' | '500' = 'refuse';
    const { reporter, logs } = recordingReporter({
      timeoutMs: 50,
      respond: () => {
        if (mode === 'refuse') return Promise.reject(Object.assign(new TypeError('fetch failed to https://publickey@errors.example.com'), { cause: { code: 'ECONNREFUSED' } }));
        return Promise.resolve(new Response('{}', { status: mode === 'ok' ? 200 : 500 }));
      },
    });
    reporter.captureRequest(new Error('a'), { ...facts, code: 'a' });
    reporter.captureRequest(new Error('b'), { ...facts, code: 'b' });
    await reporter.flush();
    assert.deepEqual(logs.map(l => JSON.parse(l)), [{ event: 'error_tracking.send_failed', reason: 'ECONNREFUSED' }]);
    mode = 'ok';
    reporter.captureRequest(new Error('c'), { ...facts, code: 'c' });
    await reporter.flush();
    mode = '500';
    reporter.captureRequest(new Error('d'), { ...facts, code: 'd' });
    await reporter.flush();
    assert.deepEqual(logs.slice(1).map(l => JSON.parse(l)), [{ event: 'error_tracking.sending_again' }, { event: 'error_tracking.send_failed', reason: 'status_500' }]);
    // Neither the DSN's key nor its host may appear in a log line. The host comes from the DSN itself rather than a
    // hostname literal, which CodeQL would read as an incomplete URL check (alert 36); this is a never-leak check.
    const dsn = new URL(DSN);
    for (const line of logs) assert.ok(!line.includes(dsn.username) && !line.includes(dsn.hostname), line);
    // A hanging ingest: flush gives up after the timeout, and the request side never waited at all.
    const hanging = recordingReporter({ timeoutMs: 50, respond: () => new Promise<Response>(() => undefined) });
    const started = Date.now();
    hanging.reporter.captureRequest(new Error('e'), facts); // returns although the answer never comes
    await hanging.reporter.flush(200);
    assert.ok(Date.now() - started < 3_000, 'flush gives up');
  });

  test('a report that cannot even be built never throws into the caller', () => {
    const { reporter } = recordingReporter();
    const hostile = new Proxy(new Error('x'), { get() { throw new Error('trap'); } });
    assert.doesNotThrow(() => reporter.captureRequest(hostile, facts));
  });
});

describe('uncaught exceptions and unhandled rejections', () => {
  test('reported, printed and exit 1, as Node does; nothing installed while off', async () => {
    const { reporter, calls } = recordingReporter();
    const proc = new EventEmitter();
    const exits: number[] = [];
    const printed: unknown[] = [];
    assert.equal(reportProcessErrors(reporter, proc as never, code => exits.push(code), error => printed.push(error)), true);
    const error = new Error(CANARY);
    proc.emit('uncaughtException', error, 'unhandledRejection');
    proc.emit('uncaughtException', new Error('second'), 'uncaughtException');
    await reporter.flush();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(exits, [1]);
    assert.equal(printed.length, 2);
    assert.equal(calls.length, 1);
    const { event } = parseEnvelope(calls[0]!.body);
    assert.deepEqual(event.tags, { origin: 'unhandledRejection' });
    assertNoCanary(calls[0]!.body, 'the envelope');

    const off = recordingReporter({ settings: null });
    const quiet = new EventEmitter();
    assert.equal(reportProcessErrors(off.reporter, quiet as never, () => assert.fail('no exit')), false);
    assert.equal(quiet.listenerCount('uncaughtException'), 0);
  });
});

describe('background jobs', () => {
  test('only an unexpected final failure is reported, by kind and code', async () => {
    const reported: Array<{ error: unknown; facts: { kind: string; code: string } }> = [];
    const reporter = { captureJob: (error: unknown, facts: { kind: string; code: string }) => reported.push({ error, facts }) } as unknown as ErrorReporter;
    const db = { orm: { update: () => ({ set: () => ({ where: async () => undefined }) }) } } as unknown as Db;
    const runner = new JobRunner(db, config(BASE_ENV), reporter);
    runner.register('backup.create', 'confirm', async () => ({}));
    const row = (attempts: number, kind = 'backup.create') => ({ id: 'j1', kind, attempts, maxAttempts: 3 }) as JobRow;
    const fail = (r: JobRow, error: unknown) => (runner as unknown as { fail(r: JobRow, e: unknown): Promise<void> }).fail(r, error);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await fail(row(3), new Error(`unexpected ${CANARY}`));
      await fail(row(1), new Error('will be retried'));
      await fail(row(1), new JobFailed('bad_input', `The file ${CANARY} is not a backup`));
      await fail(row(1), new JobFailed('hash_mismatch', 'damaged'));
      await fail(row(3), new AppError(404, 'not_found', 'Upload not found'));
      await fail(row(3), new AppError(403, 'forbidden', 'no'));
      await fail(row(3), Object.assign(new Error('pg'), { code: '23505' }));
      await fail(row(3, `kind ${CANARY}`), new Error('unknown kind'));
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(reported.map(r => r.facts), [
      { kind: 'backup.create', code: 'job_error' },
      { kind: 'backup.create', code: '23505' },
      { kind: 'other', code: 'job_error' },
    ]);
  });
});
