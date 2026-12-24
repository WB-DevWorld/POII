import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endLines, endTag } from '../src/lib/record-end';

const now = new Date('2026-12-24T12:00:00Z');
const at = (day: string) => `${day}T00:00:00.000Z`;

test('nothing said, nothing shown', () => {
  assert.deepEqual([endLines({}, now), endTag({}, now)], [[], null]);
});

test('a passed date is called passed and never "ended"; the day itself still holds', () => {
  assert.deepEqual(endLines({ trueUntil: at('2026-12-23') }, now), ['Was meant to hold until 2026-12-23. That day has passed.']);
  assert.equal(endTag({ trueUntil: at('2026-12-23') }, now), 'Meant until 2026-12-23');
  assert.deepEqual([endLines({ trueUntil: at('2026-12-24') }, now), endTag({ trueUntil: at('2026-12-24') }, now)], [['Meant to hold until 2026-12-24'], null]);
});

test('what a person said ended comes first', () => {
  assert.deepEqual(endLines({ endedAt: at('2026-11-02'), trueUntil: at('2027-01-01') }, now), ['Ended on 2026-11-02', 'Meant to hold until 2027-01-01']);
  assert.equal(endTag({ endedAt: at('2026-11-02'), trueUntil: at('2026-11-01') }, now), 'Ended 2026-11-02');
});
