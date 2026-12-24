import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RETRY_WINDOW_MS, retryKey } from '../src/lib/retry-key';

const body = { kind: 'decision', title: 'Plant sale on Sunday', evidence: [{ sourceId: 's', startChar: 1, endChar: 9 }] };
const t = 1_800_000_000_000;

test('retryKey: the same person, request and window give the same key, so a retry is answered with the first record', () => {
  assert.equal(retryKey('record', 'session-a', body, t), retryKey('record', 'session-a', structuredClone(body), t + 1000));
  assert.match(retryKey('record', 'session-a', body, t), /^record:[0-9a-f]{64}$/);
});

test('retryKey: another person, another request or the next window give another key', () => {
  const key = retryKey('record', 'session-a', body, t);
  assert.notEqual(retryKey('record', 'session-b', body, t), key);
  assert.notEqual(retryKey('record', 'session-a', { ...body, title: 'Plant sale on Monday' }, t), key);
  assert.notEqual(retryKey('record', 'session-a', body, t + RETRY_WINDOW_MS), key);
  assert.notEqual(retryKey('label', 'session-a', body, t), key);
});

test('retryKey: no session value appears in the key', () => {
  assert.ok(!retryKey('record', 'secret-session-value', body, t).includes('secret-session-value'));
});
