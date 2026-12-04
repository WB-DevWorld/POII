// Unit tests of the header grade (test/header-grade.ts): POII's own headers as the app sends them over HTTPS, and
// what each criterion and warning catches. The browser suite grades the running app (test/security.spec.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  pagePolicy, SERVICE_WORKER_POLICY, SHARED_HEADERS, STATIC_FILE_POLICY, STRICT_TRANSPORT_SECURITY,
} from '../src/lib/security-headers';
import { gradeHeaders } from './header-grade';

const shared = Object.fromEntries(SHARED_HEADERS.map(h => [h.key.toLowerCase(), h.value]));
/** A page of POII served over HTTPS, as the proxy and next.config.ts put it together. */
const page = (): Record<string, string> => ({
  ...shared,
  'content-security-policy': pagePolicy({ nonce: 'bm9uY2U=', https: true }),
  'strict-transport-security': STRICT_TRANSPORT_SECURITY,
});

test("POII's pages over HTTPS grade A+; static files miss only HSTS, which the proxy sends with every page", () => {
  assert.deepEqual(gradeHeaders(page()), { grade: 'A+', missing: [], warnings: [] });
  // next.config.ts gives static files the shared headers and their own policy; the proxy, which adds HSTS, skips them.
  const staticFile = { ...shared, 'content-security-policy': STATIC_FILE_POLICY };
  assert.deepEqual(gradeHeaders(staticFile), { grade: 'B', missing: ['Strict-Transport-Security'], warnings: [] });
  // The service worker's policy governs its own fetches (default-src 'self'), so plugins are not switched off.
  const worker = { ...shared, 'content-security-policy': SERVICE_WORKER_POLICY };
  assert.deepEqual(gradeHeaders(worker), { grade: 'B', missing: ['Strict-Transport-Security'], warnings: ["plugins are not switched off (object-src 'none')"] });
});

test('over plain HTTP the app sends no HSTS, and that alone costs a grade', () => {
  const { 'strict-transport-security': _hsts, ...overHttp } = page();
  assert.deepEqual(gradeHeaders(overHttp), { grade: 'B', missing: ['Strict-Transport-Security'], warnings: [] });
});

test('each missing header costs a grade; none at all is F', () => {
  const headers = page();
  const names = ['content-security-policy', 'strict-transport-security', 'x-content-type-options', 'referrer-policy', 'permissions-policy'];
  const grades = names.map((_, n) => gradeHeaders(Object.fromEntries(Object.entries(headers).filter(([name]) => !names.slice(0, n + 1).includes(name)))).grade);
  // Without its policy, the page still has X-Frame-Options, so framing holds until the end.
  assert.deepEqual(grades, ['B', 'C', 'D', 'E', 'F']);
  assert.equal(gradeHeaders({}).grade, 'F');
  assert.equal(gradeHeaders({}).missing.length, 6);
});

test('scripts: inline scripts only with a nonce or a hash, and no script from anywhere unless strict-dynamic overrides it', () => {
  const withPolicy = (policy: string) => gradeHeaders({ ...page(), 'content-security-policy': policy });
  const failing = 'Content-Security-Policy that keeps out inline scripts and scripts from anywhere';
  assert.deepEqual(withPolicy("default-src 'self'; script-src 'self' 'unsafe-inline'; object-src 'none'").missing, [failing]);
  assert.deepEqual(withPolicy("default-src 'self'; script-src 'self' 'unsafe-inline' 'nonce-abc'; object-src 'none'").missing, []);
  assert.deepEqual(withPolicy("default-src 'self'; script-src 'self' 'unsafe-inline' 'sha256-abc='; object-src 'none'").missing, []);
  assert.deepEqual(withPolicy("default-src 'self'; script-src https:; object-src 'none'").missing, [failing]);
  assert.deepEqual(withPolicy("default-src 'self'; script-src *; object-src 'none'").missing, [failing]);
  assert.deepEqual(withPolicy("script-src 'nonce-abc' 'strict-dynamic' https: 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'").missing, []);
  // No script-src: default-src decides; neither: anything goes.
  assert.deepEqual(withPolicy("default-src 'none'").missing, []);
  assert.deepEqual(withPolicy("default-src * 'unsafe-inline'").missing, [failing]);
  assert.deepEqual(withPolicy("img-src 'self'; object-src 'none'").missing, [failing]);
  // Report-Only enforces nothing.
  const reportOnly = { ...page(), 'content-security-policy-report-only': page()['content-security-policy']! };
  delete (reportOnly as Record<string, string | undefined>)['content-security-policy'];
  assert.deepEqual(gradeHeaders(reportOnly).missing, ['Content-Security-Policy']);
  // Several policies: one that restricts scripts is enough, since a response must satisfy all of them.
  assert.deepEqual(withPolicy("img-src 'self', default-src 'self'; object-src 'none'").missing, []);
});

test('warnings keep A from A+: eval, plugins, HSTS under a year', () => {
  const nonce = "'nonce-abc' 'strict-dynamic'";
  assert.deepEqual(gradeHeaders({ ...page(), 'content-security-policy': `default-src 'self'; script-src ${nonce} 'unsafe-eval'; object-src 'none'` }),
    { grade: 'A', missing: [], warnings: ["scripts may use eval ('unsafe-eval')"] });
  assert.deepEqual(gradeHeaders({ ...page(), 'content-security-policy': `default-src 'self'; script-src ${nonce}` }).warnings,
    ["plugins are not switched off (object-src 'none')"]);
  assert.deepEqual(gradeHeaders({ ...page(), 'strict-transport-security': 'max-age=15552000' }), {
    grade: 'A', missing: [], warnings: ['Strict-Transport-Security max-age under a year'],
  });
  assert.deepEqual(gradeHeaders({ ...page(), 'strict-transport-security': 'max-age=86400; includeSubDomains' }).missing,
    ['Strict-Transport-Security with a max-age of at least 180 days']);
});

test('framing, sniffing, referrer and features', () => {
  const without = (name: string) => Object.fromEntries(Object.entries(page()).filter(([key]) => key !== name));
  // frame-ancestors in the policy is enough without X-Frame-Options, and the other way round.
  assert.deepEqual(gradeHeaders(without('x-frame-options')).missing, []);
  assert.deepEqual(gradeHeaders({ ...without('x-frame-options'), 'content-security-policy': "default-src 'none'" }).missing, ['frame-ancestors or X-Frame-Options']);
  assert.deepEqual(gradeHeaders({ ...page(), 'content-security-policy': "default-src 'none'", 'x-frame-options': 'SAMEORIGIN' }).missing, []);
  assert.deepEqual(gradeHeaders({ ...without('x-frame-options'), 'content-security-policy': "default-src 'none'", 'x-frame-options': 'ALLOW-FROM https://x.example' }).missing,
    ['frame-ancestors or X-Frame-Options']);
  assert.deepEqual(gradeHeaders({ ...page(), 'x-content-type-options': 'sniff' }).missing, ['X-Content-Type-Options: nosniff']);
  for (const value of ['unsafe-url', 'no-referrer-when-downgrade', 'origin']) {
    assert.deepEqual(gradeHeaders({ ...page(), 'referrer-policy': value }).missing, [`Referrer-Policy that keeps the address private (not ${value})`]);
  }
  // The last policy a browser knows wins; an unknown one is skipped.
  assert.deepEqual(gradeHeaders({ ...page(), 'referrer-policy': 'unsafe-url, strict-origin-when-cross-origin, no-such-policy' }).missing, []);
  assert.deepEqual(gradeHeaders({ ...page(), 'referrer-policy': 'no-such-policy' }).missing, ['Referrer-Policy']);
  assert.deepEqual(gradeHeaders({ ...page(), 'permissions-policy': '' }).missing, ['Permissions-Policy']);
  assert.deepEqual(gradeHeaders({ ...page(), 'permissions-policy': 'camera=()' }).missing, []);
});
