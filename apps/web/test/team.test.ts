// Team admin's helpers (lib/team.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAssignableRole, rolesToOffer, sessionWords, signInWords, teamOffset } from '../src/lib/team';

test('only roles the person can be moved to are offered, and admin only by who may make one', () => {
  assert.deepEqual(rolesToOffer('viewer', false), ['approver']);
  assert.deepEqual(rolesToOffer('viewer', true), ['approver', 'admin']);
  assert.deepEqual(rolesToOffer('admin', true), ['viewer', 'approver']);
  assert.equal(isAssignableRole('owner'), false);
  assert.equal(isAssignableRole('admin'), true);
});

test('sign-ins in words, and a page starts at a whole page', () => {
  assert.equal(signInWords({ password: true, accessLobby: true }), 'Password or AccessLobby');
  assert.equal(signInWords({ password: false, accessLobby: true }), 'AccessLobby');
  assert.equal(sessionWords(0), 'Not signed in');
  assert.equal(sessionWords(2), 'Signed in on 2 browsers');
  assert.deepEqual([undefined, '50', '73', '-1', 'x', ['50']].map(teamOffset), [0, 50, 50, 0, 0, 0]);
});
