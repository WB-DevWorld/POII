// GET /health/disk: free space where originals are stored, for an external uptime monitor (ADR-0015 §8, Monitoring).
// 200 `ok` below POII_DISK_ALERT_PERCENT (default 75), 503 `low` at or above it and when the free space cannot be read.
// The public body is only the status; numbers and paths go to the log.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, mock, test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { config, DEFAULT_DISK_ALERT_PERCENT } from '../src/config.js';
import { createApp } from '../src/app.module.js';
import { createDb, type Db } from '../src/db/client.js';
import { diskStatus, diskUsedPercent, HealthController } from '../src/health.controller.js';

const BASE_ENV = { DATABASE_URL: 'postgres://unused', GIT_SHA: 'test-sha' };

/** A stand-in for the Express response: records what the controller sent. */
function fakeResponse() {
  const sent: { status: number; headers: Record<string, string>; body: unknown } = { status: 200, headers: {}, body: undefined };
  const res = {
    setHeader(name: string, value: string) { sent.headers[name.toLowerCase()] = value; return res; },
    status(code: number) { sent.status = code; return res; },
    json(body: unknown) { sent.body = body; return res; },
  };
  return { res, sent };
}

async function callDisk(env: Record<string, string>) {
  const controller = new HealthController(config({ ...BASE_ENV, ...env }), {} as Db, {} as never);
  const { res, sent } = fakeResponse();
  await controller.disk(res);
  return sent;
}

test('POII_DISK_ALERT_PERCENT defaults to 75 and refuses values outside 1 to 100', () => {
  assert.equal(DEFAULT_DISK_ALERT_PERCENT, 75);
  assert.equal(config(BASE_ENV).diskAlertPercent, 75);
  assert.equal(config({ ...BASE_ENV, POII_DISK_ALERT_PERCENT: '' }).diskAlertPercent, 75);
  assert.equal(config({ ...BASE_ENV, POII_DISK_ALERT_PERCENT: '90' }).diskAlertPercent, 90);
  assert.equal(config({ ...BASE_ENV, POII_DISK_ALERT_PERCENT: '82.5' }).diskAlertPercent, 82.5);
  for (const bad of ['0', '101', 'abc', '-5']) {
    assert.throws(() => config({ ...BASE_ENV, POII_DISK_ALERT_PERCENT: bad }), /POII_DISK_ALERT_PERCENT/, bad);
  }
});

test('used percent is counted as df counts it; low starts exactly at the threshold', () => {
  // 1000 blocks, 250 free and available: 750 / (750 + 250) = 75%.
  const at75 = diskUsedPercent({ bsize: 4096, blocks: 1000, bfree: 250, bavail: 250 });
  assert.equal(at75, 75);
  assert.equal(diskStatus(at75!, 75), 'low');
  // One more available block: 749 / 1000 = 74.9%, just below.
  const below = diskUsedPercent({ bsize: 4096, blocks: 1000, bfree: 251, bavail: 251 })!;
  assert.ok(below < 75 && below > 74.8);
  assert.equal(diskStatus(below, 75), 'ok');
  assert.equal(diskStatus(75.0001, 75), 'low');
  assert.equal(diskStatus(100, 100), 'low');
  assert.equal(diskStatus(99.99, 100), 'ok');
  // Blocks reserved for root (bfree > bavail) count as neither used nor available: 700 / (700 + 250).
  const reserved = diskUsedPercent({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 })!;
  assert.ok(Math.abs(reserved - (700 / 950) * 100) < 1e-9);
  assert.equal(diskStatus(reserved, 75), 'ok');
  // Counts that describe no filesystem cannot be judged.
  assert.equal(diskUsedPercent({ bsize: 4096, blocks: 0, bfree: 0, bavail: 0 }), null);
});

describe('GET /health/disk (controller, real filesystem)', () => {
  let dir: string;
  let realPercent: number;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'poii-test-disk-'));
    realPercent = diskUsedPercent(await statfs(dir))!;
    // The cases below use thresholds 1 and 100, so they need a disk that is neither empty nor full.
    assert.ok(realPercent > 1 && realPercent < 99, `test disk must be between 1% and 99% full, is ${realPercent}`);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('below the threshold: 200 ok, no numbers or paths, not cached, nothing logged', async () => {
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const sent = await callDisk({ POII_STORAGE_LOCAL_DIR: dir, POII_DISK_ALERT_PERCENT: '100' });
      assert.equal(sent.status, 200);
      assert.deepEqual(sent.body, { status: 'ok' });
      assert.equal(sent.headers['cache-control'], 'no-store');
      assert.equal(warn.mock.callCount(), 0);
    } finally {
      warn.mock.restore();
    }
  });

  test('at or above the threshold: 503 low, the numbers only in a warn log', async () => {
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      const sent = await callDisk({ POII_STORAGE_LOCAL_DIR: dir, POII_DISK_ALERT_PERCENT: '1' });
      assert.equal(sent.status, 503);
      assert.deepEqual(sent.body, { status: 'low' });
      assert.equal(sent.headers['cache-control'], 'no-store');
      assert.equal(warn.mock.callCount(), 1);
      const line = JSON.parse(String(warn.mock.calls[0]!.arguments[0]));
      assert.equal(line.event, 'health.disk_low');
      assert.equal(line.alertPercent, 1);
      assert.equal(typeof line.usedPercent, 'number');
      assert.ok(line.usedPercent >= 1 && line.usedPercent <= 100);
      assert.ok(Number.isFinite(line.availableBytes) && Number.isFinite(line.totalBytes) && line.totalBytes > 0);
      assert.equal(typeof line.path, 'string');
    } finally {
      warn.mock.restore();
    }
  });

  test('a storage path that cannot be read: 503 low and a clear error log, no crash', async () => {
    const error = mock.method(console, 'error', () => undefined);
    try {
      const missing = join(dir, 'does-not-exist', 'storage');
      const sent = await callDisk({ POII_STORAGE_LOCAL_DIR: missing, POII_DISK_ALERT_PERCENT: '100' });
      assert.equal(sent.status, 503);
      assert.deepEqual(sent.body, { status: 'low' });
      assert.equal(error.mock.callCount(), 1);
      const line = JSON.parse(String(error.mock.calls[0]!.arguments[0]));
      assert.equal(line.event, 'health.disk_unreadable');
      assert.equal(line.code, 'ENOENT');
      assert.ok(String(line.path).endsWith('storage'));
    } finally {
      error.mock.restore();
    }
  });
});

describe('GET /health/disk over HTTP', { skip: !process.env.TEST_DATABASE_URL }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'poii-test-disk-http-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  async function get(env: Record<string, string>) {
    const settings = config({ ...BASE_ENV, DATABASE_URL: process.env.TEST_DATABASE_URL!, PORT: '0', ...env });
    const db = createDb(settings.databaseUrl, 2);
    const { module: AppModule } = createApp(settings, db);
    const app = await NestFactory.create(AppModule, { logger: false });
    await app.listen(0, '127.0.0.1');
    try {
      const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
      const response = await fetch(`${base}/health/disk`);
      const text = await response.text();
      const liveAfter = (await fetch(`${base}/health/live`)).status;
      return { status: response.status, cacheControl: response.headers.get('cache-control'), text, liveAfter };
    } finally {
      await app.close();
      await db.close();
    }
  }

  test('answers 200 {"status":"ok"} without signing in', async () => {
    const reply = await get({ POII_STORAGE_LOCAL_DIR: dir, POII_DISK_ALERT_PERCENT: '100' });
    assert.equal(reply.status, 200);
    assert.equal(reply.cacheControl, 'no-store');
    assert.deepEqual(JSON.parse(reply.text), { status: 'ok' });
  });

  test('an unreadable storage path answers 503 {"status":"low"} and the API keeps serving', async () => {
    const error = mock.method(console, 'error', () => undefined);
    try {
      const reply = await get({ POII_STORAGE_LOCAL_DIR: join(dir, 'missing'), POII_DISK_ALERT_PERCENT: '100' });
      assert.equal(reply.status, 503);
      assert.deepEqual(JSON.parse(reply.text), { status: 'low' });
      assert.ok(!reply.text.includes(dir.slice(-12)), 'the body must not name the path');
      assert.equal(reply.liveAfter, 200);
    } finally {
      error.mock.restore();
    }
  });
});
