import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greetingFor, greetingName } from '../src/lib/greeting';

test('the greeting follows the hour of the person\'s own clock', () => {
  assert.equal(greetingFor(5), 'Good morning');
  assert.equal(greetingFor(11), 'Good morning');
  assert.equal(greetingFor(12), 'Good afternoon');
  assert.equal(greetingFor(17), 'Good afternoon');
  assert.equal(greetingFor(18), 'Good evening');
  assert.equal(greetingFor(0), 'Good evening');
  assert.equal(greetingFor(4), 'Good evening');
});

test('a real name is greeted; the default "Owner" and nothing are left out', () => {
  assert.equal(greetingName('Frank'), 'Frank');
  assert.equal(greetingName('  Mara Jones '), 'Mara Jones');
  assert.equal(greetingName('Owner'), null);
  assert.equal(greetingName('owner'), null);
  assert.equal(greetingName(''), null);
  assert.equal(greetingName(null), null);
  assert.equal(greetingName(undefined), null);
});
