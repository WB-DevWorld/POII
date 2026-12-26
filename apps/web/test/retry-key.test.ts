import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RETRY_CHAIN_LIMIT, RETRY_WINDOW_MS, retryKey, sendOnce, type SendReply } from '../src/lib/retry-key';

const body = { kind: 'decision', title: 'Plant sale on Sunday', evidence: [{ sourceId: 's', startChar: 1, endChar: 9 }] };
const minute = 60 * 1000;
/** 23:09:59.5 UTC: half a second before a 10-minute mark, as in CI run 51680360545. */
const beforeMark = Date.UTC(2026, 11, 24, 23, 9, 59, 500);

test('retryKey: the same person and request give the same key whenever they are sent, so a retry is answered with the first record', () => {
  assert.equal(retryKey('record', 'session-a', body), retryKey('record', 'session-a', structuredClone(body)));
  assert.match(retryKey('record', 'session-a', body), /^record:[0-9a-f]{64}$/);
});

test('retryKey: another person, another request or another kind give another key', () => {
  const key = retryKey('record', 'session-a', body);
  assert.notEqual(retryKey('record', 'session-b', body), key);
  assert.notEqual(retryKey('record', 'session-a', { ...body, title: 'Plant sale on Monday' }), key);
  assert.notEqual(retryKey('record', 'session-a', { after: 'record-1', body }), key);
  assert.notEqual(retryKey('label', 'session-a', body), key);
});

test('retryKey: no session value appears in the key', () => {
  assert.ok(!retryKey('record', 'secret-session-value', body).includes('secret-session-value'));
});

type Made = { id: string; recordedAt: string };

/**
 * POII as the web sees it, on a fixed clock: POST /v1/records stores its answer under the Idempotency-Key and gives it
 * again, marked as a replay, for the same key (apps/api/src/common/context.interceptor.ts); a record can be rejected
 * or deleted.
 */
function fakePoii() {
  let clock = beforeMark;
  const answers = new Map<string, Made>();
  const gone = new Set<string>();
  const made: Made[] = [];
  const sends: string[] = [];
  const send = async (key: string): Promise<SendReply<Made>> => {
    sends.push(key);
    const stored = answers.get(key);
    if (stored) return { body: structuredClone(stored), replayed: true };
    const record = { id: `record-${made.length + 1}`, recordedAt: new Date(clock).toISOString() };
    made.push(record);
    answers.set(key, record);
    return { body: structuredClone(record), replayed: false };
  };
  const mark = (session = 'session-a', request: unknown = body) =>
    sendOnce<Made>({ kind: 'record', session, body: request, send, counts: async r => !gone.has(r.id), now: () => clock });
  return {
    mark,
    made,
    sends,
    at: (time: number) => { clock = time; },
    undo: (id: string) => { gone.add(id); },
  };
}

test('sendOnce: a retry half a second before a 10-minute mark and one just after it get the first record (CI run 51680360545)', async () => {
  const afterMark = Date.UTC(2026, 11, 24, 23, 10, 3, 400);
  // The two sends fall in different 10-minute windows of the clock: a key with the window in it split them.
  assert.notEqual(Math.floor(beforeMark / RETRY_WINDOW_MS), Math.floor(afterMark / RETRY_WINDOW_MS));
  const poii = fakePoii();
  const first = await poii.mark();
  poii.at(afterMark);
  assert.deepEqual(await poii.mark(), first);
  assert.equal(poii.made.length, 1);
});

test('sendOnce: a retry up to 10 minutes after the first send gets the first record, wherever the clock stands', async () => {
  for (const firstAt of [beforeMark, beforeMark + 501, Date.UTC(2026, 11, 24, 23, 5), Date.UTC(2026, 11, 24, 23, 0)]) {
    for (const later of [1, 5 * minute, RETRY_WINDOW_MS - 1]) {
      const poii = fakePoii();
      poii.at(firstAt);
      const first = await poii.mark();
      poii.at(firstAt + later);
      assert.deepEqual(await poii.mark(), first, `first at ${new Date(firstAt).toISOString()}, again ${later} ms later`);
      assert.equal(poii.made.length, 1);
    }
  }
});

test('sendOnce: the same mark 10 minutes or more after the first makes a new record, and a retry of that one gets it', async () => {
  const poii = fakePoii();
  const first = await poii.mark();
  poii.at(beforeMark + RETRY_WINDOW_MS);
  const second = await poii.mark();
  assert.notEqual(second.id, first.id);
  // A retry of the second send, across the next 10-minute mark, gets the second record.
  poii.at(beforeMark + RETRY_WINDOW_MS + 4 * minute);
  assert.deepEqual(await poii.mark(), second);
  poii.at(beforeMark + 3 * RETRY_WINDOW_MS);
  const third = await poii.mark();
  assert.deepEqual(poii.made.map(r => r.id), [first.id, second.id, third.id]);
});

test('sendOnce: a record rejected or deleted since is not the answer, however recent: the mark again makes a new record (#405)', async () => {
  const poii = fakePoii();
  const first = await poii.mark();
  poii.undo(first.id);
  poii.at(beforeMark + 2000);
  const second = await poii.mark();
  assert.notEqual(second.id, first.id);
  poii.at(beforeMark + 5000);
  assert.deepEqual(await poii.mark(), second);
  assert.equal(poii.made.length, 2);
});

test('sendOnce: another person, or another request, never gets the first record', async () => {
  const poii = fakePoii();
  const first = await poii.mark();
  assert.notEqual((await poii.mark('session-b')).id, first.id);
  assert.notEqual((await poii.mark('session-a', { ...body, title: 'Plant sale on Monday' })).id, first.id);
  assert.equal(poii.made.length, 3);
});

test('sendOnce: a record whose time cannot be read counts as recent, so a retry makes nothing twice', async () => {
  const record = { id: 'record-1', recordedAt: 'not a time' };
  const sends: string[] = [];
  const answer = await sendOnce({
    kind: 'record',
    session: 'session-a',
    body,
    send: async key => { sends.push(key); return { body: record, replayed: true }; },
    counts: async () => true,
  });
  assert.equal(answer, record);
  assert.equal(sends.length, 1);
});

test(`sendOnce: after looking past ${RETRY_CHAIN_LIMIT} replayed records it opens the next one and makes none`, async () => {
  const poii = fakePoii();
  for (let i = 0; i <= RETRY_CHAIN_LIMIT; i++) {
    poii.at(beforeMark + i * RETRY_WINDOW_MS);
    await poii.mark();
  }
  assert.equal(poii.made.length, RETRY_CHAIN_LIMIT + 1);
  poii.sends.length = 0;
  poii.at(beforeMark + (RETRY_CHAIN_LIMIT + 1) * RETRY_WINDOW_MS);
  const answer = await poii.mark();
  assert.equal(poii.made.length, RETRY_CHAIN_LIMIT + 1);
  assert.equal(poii.sends.length, RETRY_CHAIN_LIMIT + 1);
  assert.deepEqual(answer, poii.made.at(-1));
});
