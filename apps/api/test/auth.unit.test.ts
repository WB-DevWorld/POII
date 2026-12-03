// Unit tests of the identity primitives, the Better Auth configuration surface and token scopes (ADR-0009).
// Pure functions; no database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTH_SESSION_COOKIE, AUTH_SESSION_COOKIE_SECURE, CSRF_HEADER as CONTRACT_CSRF_HEADER } from '@poii/contracts';
import { AUTH_BASE_PATH, AUTH_COOKIE_PREFIX, HTTP_AUTH_PATHS } from '../src/adapters/better-auth.identity.js';
import {
  assertNotCrossSite, bearerSecret, clientAddress, CSRF_HEADER, isCloudflareAddress, isTokenSecret, newTokenSecret, sameDigest, sha256,
} from '../src/adapters/identity-secrets.js';
import { CLOUDFLARE_IPV4_RANGES, CLOUDFLARE_IPV6_RANGES } from '../src/adapters/identity-cloudflare-ranges.js';
import { can, canManageAccess, requireAccessManagement, requireCapability, type AuthorizableActor } from '../src/authorization/authorization.js';
import { AppError } from '../src/common/errors.js';
import { config } from '../src/config.js';

const code = (fn: () => void): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    assert.ok(error instanceof AppError);
    return error.code;
  }
};

test('token secrets: 32 random bytes with the poii_ prefix; digests compare in constant time', () => {
  const token = newTokenSecret();
  assert.ok(isTokenSecret(token));
  assert.equal(token.length, 5 + 43);
  assert.notEqual(newTokenSecret(), newTokenSecret());
  assert.equal(sameDigest(sha256('x'), sha256('x')), true);
  assert.equal(sameDigest(sha256('x'), sha256('y')), false);
  assert.equal(sameDigest('', ''), false);
});

test('bearer parsing', () => {
  assert.equal(bearerSecret({ headers: { authorization: 'Bearer poii_x' } }), 'poii_x');
  assert.equal(bearerSecret({ headers: {} }), undefined);
  assert.equal(code(() => bearerSecret({ headers: { authorization: 'Basic abc' } })), 'invalid_token');
});

test('CSRF check: safe methods pass; mutations need the header, a trusted Origin and no cross-site fetch metadata', () => {
  const trusted = ['https://poii.example.test'];
  const check = (method: string, headers: Record<string, string>) => code(() => assertNotCrossSite({ method, headers }, trusted));
  assert.equal(check('GET', {}), null);
  assert.equal(check('POST', {}), 'csrf_rejected');
  assert.equal(check('POST', { 'x-poii-csrf': '1' }), null);
  assert.equal(check('DELETE', { 'x-poii-csrf': '1', origin: 'https://poii.example.test' }), null);
  assert.equal(check('POST', { 'x-poii-csrf': '1', origin: 'https://evil.example' }), 'csrf_rejected');
  assert.equal(check('POST', { 'x-poii-csrf': '1', origin: 'null' }), 'csrf_rejected');
  assert.equal(check('POST', { 'x-poii-csrf': '1', 'sec-fetch-site': 'cross-site' }), 'csrf_rejected');
  assert.equal(check('POST', { 'x-poii-csrf': '1', 'sec-fetch-site': 'same-site' }), 'csrf_rejected');
  assert.equal(check('PATCH', { 'x-poii-csrf': '1', 'sec-fetch-site': 'same-origin' }), null);
});

test('client address for the rate limiter: the socket address unless a trusted proxy is configured', () => {
  const headers = { 'x-forwarded-for': '203.0.113.9, 198.51.100.7' };
  assert.equal(clientAddress(headers, '10.0.0.5', false), '10.0.0.5');
  assert.equal(clientAddress(headers, '10.0.0.5', true), '198.51.100.7', 'the right-most entry, appended by the trusted proxy');
  assert.equal(clientAddress({}, '10.0.0.5', true), '10.0.0.5');
  assert.equal(clientAddress({}, undefined, false), undefined);
});

// ADR-0015 §8, Cloudflare proxy. The edge addresses are from Cloudflare's published ranges; the clients are from the
// documentation ranges (RFC 5737, RFC 3849).
test('Cloudflare ranges: inside and outside, both families, IPv4-mapped IPv6, never a list or a name', () => {
  for (const inside of ['173.245.48.0', '173.245.63.255', '104.16.1.2', '104.27.255.255', '172.71.0.9', '::ffff:162.158.4.4', '2400:cb00::1', '2a06:98c7:ffff::1']) {
    assert.equal(isCloudflareAddress(inside), true, inside);
  }
  for (const outside of [
    '173.245.64.0', '104.28.0.1', '198.51.100.7', '10.0.0.5', '127.0.0.1', '2001:db8::1', '2a06:98c8::1', '::ffff:198.51.100.7',
    '173.245.48.1, 198.51.100.7', '173.245.48.1:443', 'cloudflare.com', '', undefined,
  ]) {
    assert.equal(isCloudflareAddress(outside), false, String(outside));
  }
  assert.ok(CLOUDFLARE_IPV4_RANGES.length >= 10 && CLOUDFLARE_IPV6_RANGES.length >= 5);
  for (const range of [...CLOUDFLARE_IPV4_RANGES, ...CLOUDFLARE_IPV6_RANGES]) assert.equal(isCloudflareAddress(range.split('/')[0]), true, range);
});

test('client address behind Cloudflare: CF-Connecting-IP counts only when the setting is on and the peer is Cloudflare', () => {
  const edge = '172.70.4.9';
  const viaCloudflare = { 'x-forwarded-for': edge, 'cf-connecting-ip': '203.0.113.50' };
  // Off (the default): the edge is the client, as before the setting existed.
  assert.equal(clientAddress(viaCloudflare, '10.0.0.5', true), edge);
  // On, through the trusted web app: the edge server's own header names the browser.
  assert.equal(clientAddress(viaCloudflare, '10.0.0.5', true, 'cf-connecting-ip'), '203.0.113.50');
  assert.equal(clientAddress({ 'x-forwarded-for': '2a06:98c0::7', 'cf-connecting-ip': '2001:db8::42' }, undefined, true, 'cf-connecting-ip'), '2001:db8::42');
  assert.equal(clientAddress({ 'x-forwarded-for': `198.51.100.1, ${edge}`, 'cf-connecting-ip': '203.0.113.50' }, undefined, true, 'cf-connecting-ip'), '203.0.113.50',
    'only the right-most entry is the peer');
  // On, straight from a Cloudflare socket (no trusted proxy in between).
  assert.equal(clientAddress({ 'cf-connecting-ip': '203.0.113.51' }, `::ffff:${edge}`, false, 'cf-connecting-ip'), '203.0.113.51');

  // Someone who reaches the origin directly cannot choose an address: the peer is not Cloudflare, so the header is ignored.
  const direct = { 'x-forwarded-for': '198.51.100.7', 'cf-connecting-ip': '203.0.113.50' };
  assert.equal(clientAddress(direct, '10.0.0.5', true, 'cf-connecting-ip'), '198.51.100.7');
  assert.equal(clientAddress({ 'x-forwarded-for': `${edge}, 198.51.100.7`, 'cf-connecting-ip': '203.0.113.50' }, undefined, true, 'cf-connecting-ip'), '198.51.100.7',
    'a Cloudflare address written earlier in the chain by the caller proves nothing');
  assert.equal(clientAddress({ 'cf-connecting-ip': '203.0.113.50' }, '198.51.100.9', false, 'cf-connecting-ip'), '198.51.100.9');
  // Without a trusted proxy, X-Forwarded-For naming Cloudflare is the caller's own claim.
  assert.equal(clientAddress({ 'x-forwarded-for': edge, 'cf-connecting-ip': '203.0.113.50' }, '198.51.100.9', false, 'cf-connecting-ip'), '198.51.100.9');

  // From Cloudflare, a header that is not exactly one address leaves the edge as the client.
  for (const bad of ['', 'unknown', '203.0.113.50, 203.0.113.51', '203.0.113.50:443', 'fe80::1%eth0', `${'1'.repeat(46)}`]) {
    assert.equal(clientAddress({ 'x-forwarded-for': edge, 'cf-connecting-ip': bad }, undefined, true, 'cf-connecting-ip'), edge, JSON.stringify(bad));
  }
  assert.equal(clientAddress({ 'x-forwarded-for': edge, 'cf-connecting-ip': ['203.0.113.50', '203.0.113.51'] }, undefined, true, 'cf-connecting-ip'), edge);
  assert.equal(clientAddress({ 'x-forwarded-for': edge }, undefined, true, 'cf-connecting-ip'), edge);
});

test('POII_CLIENT_IP_HEADER: unset by default, cf-connecting-ip in any case and with trust proxy, anything else refuses to start', () => {
  const base = { DATABASE_URL: 'postgres://unused/x', POII_TRUST_PROXY: 'true' };
  assert.equal(config(base).auth.clientIpHeader, null);
  assert.equal(config({ DATABASE_URL: 'postgres://unused/x', POII_CLIENT_IP_HEADER: '' }).auth.clientIpHeader, null);
  for (const trust of [undefined, 'false', '1']) {
    assert.throws(() => config({ DATABASE_URL: 'postgres://unused/x', POII_TRUST_PROXY: trust, POII_CLIENT_IP_HEADER: 'cf-connecting-ip' }),
      /POII_CLIENT_IP_HEADER needs POII_TRUST_PROXY=true/, String(trust));
  }
  assert.equal(config({ ...base, POII_CLIENT_IP_HEADER: '' }).auth.clientIpHeader, null);
  assert.equal(config({ ...base, POII_CLIENT_IP_HEADER: ' CF-Connecting-IP ' }).auth.clientIpHeader, 'cf-connecting-ip');
  for (const value of ['x-forwarded-for', 'x-real-ip', 'true-client-ip', 'true']) {
    assert.throws(() => config({ ...base, POII_CLIENT_IP_HEADER: value }), /POII_CLIENT_IP_HEADER must be cf-connecting-ip or unset/, value);
  }
});

test('Better Auth surface: mounted at /v1/auth, cookie names match the contract, only the endpoints POII uses', () => {
  assert.equal(AUTH_BASE_PATH, '/v1/auth');
  assert.equal(`${AUTH_COOKIE_PREFIX}.session_token`, AUTH_SESSION_COOKIE);
  assert.equal(`__Secure-${AUTH_COOKIE_PREFIX}.session_token`, AUTH_SESSION_COOKIE_SECURE);
  assert.equal(CSRF_HEADER, CONTRACT_CSRF_HEADER);
  for (const path of ['/sign-in/username', '/sign-out', '/revoke-sessions', '/change-password', '/get-session']) assert.ok(HTTP_AUTH_PATHS.has(path), path);
  for (const path of ['/sign-up/email', '/sign-in/email', '/sign-in/social', '/update-user', '/delete-user', '/request-password-reset', '/link-social']) {
    assert.equal(HTTP_AUTH_PATHS.has(path), false, path);
  }
});

test('token scopes: read reads; propose reads and proposes; neither confirms, deletes or manages access', () => {
  const reader: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null, details: { scopes: ['read'] } };
  const proposer: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null, details: { scopes: ['propose'] } };
  const forged: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null, details: { scopes: ['confirm', 'delete'] } };
  const owner: AuthorizableActor = { kind: 'person', authority: 'owner', revokedAt: null, details: {}, role: 'owner' };
  const delegated: AuthorizableActor = { kind: 'person', authority: 'delegated', revokedAt: null, details: {}, role: 'approver' };
  assert.deepEqual([can(reader, 'read'), can(reader, 'propose'), can(reader, 'confirm'), can(reader, 'delete')], [true, false, false, false]);
  assert.deepEqual([can(proposer, 'read'), can(proposer, 'propose'), can(proposer, 'confirm'), can(proposer, 'delete')], [true, true, false, false]);
  assert.deepEqual([can(forged, 'read'), can(forged, 'propose'), can(forged, 'confirm'), can(forged, 'delete')], [false, false, false, false]);
  assert.equal(code(() => requireCapability(reader, 'propose')), 'scope_required');
  assert.equal(code(() => requireCapability(proposer, 'confirm')), 'authority_required');
  assert.equal(code(() => requireCapability(forged, 'read')), 'forbidden');
  assert.equal(canManageAccess(owner), true);
  assert.equal(canManageAccess(delegated), false);
  assert.equal(code(() => requireAccessManagement(proposer)), 'owner_required');
  assert.equal(code(() => requireAccessManagement({ ...owner, revokedAt: new Date() })), 'forbidden');
  const noScopes: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null, details: {} };
  const noDetails: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null };
  for (const t of [noScopes, noDetails]) {
    assert.equal(can(t, 'read'), false, 'no scopes array means no scopes');
    assert.equal(code(() => requireCapability(t, 'read')), 'forbidden');
  }
});

test('config: local-signin needs a session secret of at least 32 characters; bootstrap password and login are validated', () => {
  const base = { DATABASE_URL: 'postgres://x@localhost/x' };
  const secret = { POII_SESSION_SECRET: 's'.repeat(32) };
  const signin = { ...base, ...secret, POII_IDENTITY_ADAPTER: 'local-signin' };
  assert.equal(config(signin).identityAdapter, 'local-signin');
  assert.equal(config(base).auth.ownerLogin, 'owner');
  assert.equal(config(base).auth.sessionTtlHours, 336);
  assert.equal(config(base).auth.apiBaseUrl, 'http://localhost:3001');
  assert.equal(config({ ...base, POII_API_BASE_URL: 'https://api.example.test/' }).auth.apiBaseUrl, 'https://api.example.test');
  assert.throws(() => config({ ...base, POII_API_BASE_URL: 'https://api.example.test/v1' }), /POII_API_BASE_URL/);
  assert.equal(config(base).auth.sessionSecret, undefined, 'local-owner does not need one');
  assert.throws(() => config({ ...base, POII_IDENTITY_ADAPTER: 'local-signin' }), /POII_SESSION_SECRET/);
  assert.throws(() => config({ ...signin, POII_SESSION_SECRET: 's'.repeat(31) }), /at least 32/);
  assert.throws(() => config({ ...signin, POII_OWNER_BOOTSTRAP_PASSWORD: 'short' }), /12 to 128/);
  assert.throws(() => config({ ...signin, POII_OWNER_BOOTSTRAP_PASSWORD: 'x'.repeat(129) }), /12 to 128/);
  assert.throws(() => config({ ...base, POII_OWNER_LOGIN: 'ow' }), /POII_OWNER_LOGIN/);
  assert.throws(() => config({ ...base, POII_OWNER_LOGIN: 'owner@example' }), /POII_OWNER_LOGIN/);
  assert.throws(() => config({ ...signin, BETTER_AUTH_TELEMETRY: '1' }), /telemetry/);
  assert.equal(config({ ...signin, BETTER_AUTH_TELEMETRY: 'false' }).identityAdapter, 'local-signin');
  assert.throws(() => config({ ...base, POII_IDENTITY_ADAPTER: 'oidc' }), /Unsupported/);
});
