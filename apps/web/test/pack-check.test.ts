import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packCheckSentence } from '../src/lib/pack-check';

test('the sentence names what changed and what is missing, and nothing else', () => {
  const say = (changedCount: number, addedCount: number, recordCount = 4) =>
    packCheckSentence({ stillCurrent: !changedCount && !addedCount, recordCount, changedCount, addedCount });
  assert.equal(say(0, 0), 'None of its records changed since it was made, and the same choices would add none.');
  assert.equal(say(1, 0), '1 of its 4 records changed since it was made.');
  assert.equal(say(1, 0, 1), 'Its one record changed since it was made.');
  assert.equal(say(0, 1), 'The same choices would now take in 1 record that it does not hold.');
  assert.equal(say(2, 3), '2 of its 4 records changed since it was made. The same choices would now take in 3 records that it does not hold.');
});
