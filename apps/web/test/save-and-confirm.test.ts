import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RecordDetail } from '@poii/contracts';
import { ApiError, ApiTimeoutError } from '../src/lib/api';
import { noticeText, warningNotices } from '../src/lib/notices';
import { confirmSaved } from '../src/lib/save-and-confirm';

// "Save and confirm": whatever happens to the confirmation, the record that was saved is where the person ends up.
const record = (reviewState: 'candidate' | 'confirmed') => ({ id: 'r1', reviewState }) as RecordDetail;
const never = async (): Promise<RecordDetail> => assert.fail('not called');

test('a saved record is confirmed once, by its id', async () => {
  const asked: string[] = [];
  const done = await confirmSaved(record('candidate'), { confirm: async id => (asked.push(id), record('confirmed')), read: never });
  assert.deepEqual(asked, ['r1']);
  assert.equal(done.failed, null);
  assert.equal(done.record.reviewState, 'confirmed');
});

test('a record the same send already confirmed is not confirmed again', async () => {
  assert.equal((await confirmSaved(record('confirmed'), { confirm: never, read: never })).failed, null);
});

test('a confirmation that went through with only its answer lost counts as confirmed', async () => {
  for (const error of [new ApiTimeoutError(1000, 'x'), new ApiError(409, { error: 'already_confirmed' })]) {
    const done = await confirmSaved(record('candidate'), { confirm: async () => { throw error; }, read: async () => record('confirmed') });
    assert.deepEqual(done, { record: record('confirmed'), failed: null });
  }
});

test('a confirmation that failed keeps the saved record and says why, also when POII does not answer at all', async () => {
  const fail = (error: Error) => async () => { throw error; };
  const read = async () => record('candidate');
  assert.equal((await confirmSaved(record('candidate'), { confirm: fail(new ApiError(503, null)), read })).failed, 'saved-not-confirmed');
  assert.equal((await confirmSaved(record('candidate'), { confirm: fail(new ApiError(403, { error: 'authority_required' })), read })).failed, 'saved-confirm-not-allowed');
  // Signed out in between, or out of reach: nothing is thrown, so no one is sent back to save it a second time.
  const lost = await confirmSaved(record('candidate'), { confirm: fail(new TypeError('fetch failed')), read: fail(new ApiError(401, null)) });
  assert.deepEqual(lost, { record: record('candidate'), failed: 'saved-not-confirmed' });
  for (const key of ['saved-not-confirmed', 'saved-confirm-not-allowed']) {
    assert.match(noticeText(key) ?? '', /^Saved/);
    assert.ok(warningNotices.has(key));
  }
});
