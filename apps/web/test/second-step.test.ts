// The second step at password sign-in on the web side (ADR-0009 Amendment 1): its cookie, the code as typed, the key and
// the words for each refusal. The pages in a browser: second-step.signin.spec.ts; the API's rules:
// apps/api/test/auth.second-step.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyOf } from '../src/app/account/second-step/key';
import { isAppCode, secondStepFailure, secondStepProblem, typedCode } from '../src/app/signin/second-step/messages';
import {
  API_SECOND_STEP_COOKIE, API_SECOND_STEP_COOKIE_SECURE, parseSecondStepSetCookie, parseSessionSetCookie, SECOND_STEP_COOKIE_PATH, SECOND_STEP_PATH,
  secondStepCookieHeader,
} from '../src/lib/session';

const held = '2fa-testtesttesttesttest.testsignaturetestsignaturetestsigna%2Bure%2Btest%3D';

test('the waiting sign-in has a cookie of its own: never read as a session, sent under both API names', async () => {
  const contracts = await import('@poii/contracts');
  assert.equal(API_SECOND_STEP_COOKIE, contracts.AUTH_SECOND_STEP_COOKIE);
  assert.equal(API_SECOND_STEP_COOKIE_SECURE, contracts.AUTH_SECOND_STEP_COOKIE_SECURE);
  assert.ok(SECOND_STEP_PATH.startsWith(`${SECOND_STEP_COOKIE_PATH}/`));
  const lines = ['poii.session_token=; Max-Age=0; Path=/', `poii.two_factor=${held}; Max-Age=600; Path=/; HttpOnly; SameSite=Lax`];
  assert.deepEqual(parseSecondStepSetCookie(lines), { value: held, maxAge: 600 });
  assert.equal(parseSessionSetCookie(lines), null);
  assert.equal(parseSecondStepSetCookie([`poii.session_token=${held}; Path=/`]), null, 'an ordinary sign-in waits for nothing');
  assert.equal(secondStepCookieHeader(held), `poii.two_factor=${held}; __Secure-poii.two_factor=${held}`);
  for (const bad of [undefined, '', 'a b', 'x; poii.session_token=y', 'x'.repeat(600)]) assert.equal(secondStepCookieHeader(bad), null, String(bad));
});

test('a code is taken as typed or pasted; six digits are the app\'s, anything else a recovery code', () => {
  assert.equal(typedCode(' 123 456 '), '123456');
  assert.equal(typedCode(null), '');
  assert.equal(isAppCode('123456'), true);
  for (const other of ['12345', '1234567', 'aBcDe-12345', '']) assert.equal(isAppCode(other), false, other);
});

test('the key is read from an otpauth address only', () => {
  assert.equal(keyOf('otpauth://totp/POII:owner?secret=ABCDEFGHIJKLMNOP2345&issuer=POII&digits=6&period=30'), 'ABCD EFGH IJKL MNOP 2345');
  for (const bad of ['', 'https://example.test/?secret=ABCDEFGHIJKLMNOP', 'otpauth://totp/POII:owner?secret=<b>', 'otpauth://totp/POII:owner']) assert.equal(keyOf(bad), null, bad);
});

test('each refusal has words; an unknown one stays general', async () => {
  const reply = (status: number, code: string) => new Response(JSON.stringify({ code, message: 'x' }), { status });
  assert.match((await secondStepFailure(reply(401, 'CODE_ALREADY_USED'))).message, /already used/);
  assert.match((await secondStepFailure(reply(429, ''))).message, /Too many attempts/);
  const locked = await secondStepFailure(reply(429, 'ACCOUNT_TEMPORARILY_LOCKED'));
  assert.match(locked.message, /15 minutes/);
  assert.match(secondStepProblem('something_new').message, /did not work/);
});
