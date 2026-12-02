import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientAddressHeaders } from '../src/app/signin/client-address';

// ADR-0015 §8, Cloudflare proxy: the sign-in action passes on what it saw and decides nothing; the API decides
// (apps/api/test/auth.unit.test.ts, "client address behind Cloudflare"). Addresses: RFC 5737 and Cloudflare's ranges.
const relay = (headers: Record<string, string>) => clientAddressHeaders(name => headers[name] ?? null);

test('passes on the peer Traefik appended (the right-most X-Forwarded-For entry) and nothing a caller wrote before it', () => {
  assert.deepEqual(relay({ 'x-forwarded-for': '198.51.100.7' }), { 'x-forwarded-for': '198.51.100.7' });
  assert.deepEqual(relay({ 'x-forwarded-for': '203.0.113.1, 10.0.0.2 ,172.70.4.9' }), { 'x-forwarded-for': '172.70.4.9' });
  assert.deepEqual(relay({ 'x-forwarded-for': ` ${'9'.repeat(65)}` }), {}, 'an entry too long to be an address is dropped');
  assert.deepEqual(relay({}), {});
});

test('passes on CF-Connecting-IP only when it looks like one address', () => {
  assert.deepEqual(relay({ 'x-forwarded-for': '172.70.4.9', 'cf-connecting-ip': '203.0.113.50' }), {
    'x-forwarded-for': '172.70.4.9', 'cf-connecting-ip': '203.0.113.50',
  });
  assert.deepEqual(relay({ 'cf-connecting-ip': ' 2001:db8::42 ' }), { 'cf-connecting-ip': '2001:db8::42' });
  for (const odd of ['', 'unknown', '203.0.113.50, 203.0.113.51', 'x'.repeat(10), '2001:db8::42%eth0', '1'.repeat(46)]) {
    assert.deepEqual(relay({ 'cf-connecting-ip': odd }), {}, JSON.stringify(odd));
  }
});
