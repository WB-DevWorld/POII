import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changePasswordProblem, isResetSecret, newPasswordProblem, passwordResetLink, RESET_REFUSED, resetPasswordProblem, retryAfterSeconds,
} from '../src/lib/password';

// Changing and resetting a password (ADR-0009 Amendment 1): the rules the pages share. In a browser, under local-signin:
// password.signin.spec.ts; the API's own rules: apps/api/test/password-reset.api.test.ts.

const SECRET = `poii_rst_${'Ab9_-'.repeat(8)}xyz`;

test('a reset secret is poii_rst_ and 43 base64url characters, nothing else', () => {
  assert.equal(isResetSecret(SECRET), true);
  for (const wrong of [undefined, '', `${SECRET}a`, SECRET.slice(0, -1), SECRET.replace('poii_rst_', 'poii_inv_'), `${SECRET.slice(0, -1)}/`]) {
    assert.equal(isResetSecret(wrong), false, String(wrong));
  }
});

test('the link to pass on is the web address and the path the API returned, and only that shape', () => {
  assert.equal(passwordResetLink(`/reset-password/${SECRET}`, 'https://poii.example.test'), `https://poii.example.test/reset-password/${SECRET}`);
  for (const path of [`/reset-password/${SECRET}?x=1`, `//elsewhere.example/reset-password/${SECRET}`, '/reset-password/done', `/invitations/${SECRET}`]) {
    assert.equal(passwordResetLink(path, 'https://poii.example.test'), null, path);
  }
  assert.equal(passwordResetLink(`/reset-password/${SECRET}`, 'not an origin'), null);
});

test('a new password: 12 to 128 characters, typed the same twice', () => {
  assert.equal(newPasswordProblem('twelve chars', 'twelve chars'), null);
  assert.match(newPasswordProblem('short', 'short') ?? '', /at least 12/);
  assert.match(newPasswordProblem('x'.repeat(129), 'x'.repeat(129)) ?? '', /at most 128/);
  assert.match(newPasswordProblem('twelve chars', 'twelve charz') ?? '', /not the same/);
});

test('refusals in words: the current password, no password, too many tries, and one answer for any link that does not work', () => {
  const words = (code: string, status = 400, wait: number | null = null) => changePasswordProblem({ code, message: 'raw', status }, wait).message;
  assert.match(words('invalid_password'), /current password is not right/);
  assert.match(words('credential_account_not_found'), /without a POII password/);
  assert.equal(words('http_429', 429, 7), 'Too many attempts; try again in 7 s.');
  assert.equal(words('something_else'), 'raw');
  assert.ok(resetPasswordProblem({ code: 'password_reset_not_valid', message: 'raw', status: 404 }, null).message.startsWith(RESET_REFUSED.title));
  assert.equal(resetPasswordProblem({ code: 'rate_limited', message: 'raw', status: 429 }, null).message, 'Too many attempts; try again in a moment.');
  assert.equal(retryAfterSeconds(new Headers({ 'x-retry-after': '4' })), 4);
  assert.equal(retryAfterSeconds(new Headers({ 'retry-after': '9' })), 9);
  assert.equal(retryAfterSeconds(new Headers()), null);
});
