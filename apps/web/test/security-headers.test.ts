// Unit tests of the security headers (ADR-0015 §8): the page policy, HSTS only over HTTPS, the headers every
// response shares, and what the proxy puts on its responses and hands Next. The browser suite
// (test/security.spec.ts) checks the same headers on the running app and that no page breaks the policy.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import nextConfig, { PRIVATE_PATHS } from '../next.config';
import { SHARED_PAGE_HEADERS } from '../src/lib/share-links';
import {
  isHttpsBaseUrl, newNonce, pagePolicy, SERVICE_WORKER_HEADERS, SERVICE_WORKER_POLICY, SERVICE_WORKER_SOURCE, SHARED_HEADERS, STATIC_FILE_POLICY,
  STATIC_FILE_SOURCES, STRICT_TRANSPORT_SECURITY,
} from '../src/lib/security-headers';

/** The directives of a policy, by name. */
function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (!name) continue;
    assert.ok(!map.has(name), `directive ${name} appears twice`);
    map.set(name, values);
  }
  return map;
}

// Next's own pattern for the nonce it reads from the request's policy (next/dist/server/app-render/get-script-nonce-from-header).
const NEXT_NONCE = /^[A-Za-z0-9+/_-]+={0,2}$/;

test('nonces are fresh, 128-bit and in the form Next reads', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const nonce = newNonce();
    assert.match(nonce, NEXT_NONCE);
    assert.equal(Buffer.from(nonce, 'base64').length, 16);
    seen.add(nonce);
  }
  assert.equal(seen.size, 200);
});

test('the page policy allows only nonce-carrying scripts, POII-hosted styles and images, and no remote content', () => {
  const policy = directives(pagePolicy({ nonce: 'bm9uY2U=', https: false }));
  assert.deepEqual(policy.get('default-src'), ["'self'"]);
  assert.deepEqual(policy.get('script-src'), ["'self'", "'nonce-bm9uY2U='", "'strict-dynamic'"]);
  assert.deepEqual(policy.get('style-src'), ["'self'", "'nonce-bm9uY2U='"]);
  assert.deepEqual(policy.get('img-src'), ["'self'", 'data:']);
  assert.deepEqual(policy.get('font-src'), ["'self'"]);
  assert.deepEqual(policy.get('connect-src'), ["'self'"]);
  // The service worker and the manifest (ADR-0015 §10): named, so registering /sw.js never falls back to script-src.
  assert.deepEqual(policy.get('worker-src'), ["'self'"]);
  assert.deepEqual(policy.get('manifest-src'), ["'self'"]);
  assert.deepEqual(policy.get('object-src'), ["'none'"]);
  assert.deepEqual(policy.get('frame-src'), ["'none'"]);
  assert.deepEqual(policy.get('base-uri'), ["'none'"]);
  assert.deepEqual(policy.get('form-action'), ["'self'"]);
  assert.deepEqual(policy.get('frame-ancestors'), ["'none'"]);
  assert.equal(policy.has('upgrade-insecure-requests'), false);
  const text = pagePolicy({ nonce: 'bm9uY2U=', https: true });
  assert.doesNotMatch(text, /unsafe-inline|unsafe-eval|https?:|\*/);
});

test('upgrade-insecure-requests only when the site is served over HTTPS', () => {
  assert.deepEqual(directives(pagePolicy({ nonce: 'bm9uY2U=', https: true })).get('upgrade-insecure-requests'), []);
  assert.equal(directives(pagePolicy({ nonce: 'bm9uY2U=', https: false })).has('upgrade-insecure-requests'), false);
});

test('next dev gets what React development needs; a production build never does', () => {
  const dev = directives(pagePolicy({ nonce: 'bm9uY2U=', https: false, dev: true }));
  assert.ok(dev.get('script-src')?.includes("'unsafe-eval'"));
  assert.deepEqual(dev.get('style-src'), ["'self'", "'unsafe-inline'"]);
  assert.doesNotMatch(pagePolicy({ nonce: 'bm9uY2U=', https: false }), /unsafe/);
});

test('HTTPS means an https WEB_BASE_URL, nothing else', () => {
  assert.equal(isHttpsBaseUrl('https://poii.example.test'), true);
  assert.equal(isHttpsBaseUrl('https://poii.example.test/'), true);
  for (const value of [undefined, '', 'http://127.0.0.1:3000', 'http://localhost:3000', 'poii.example.test', 'not a url', 'ftp://x']) {
    assert.equal(isHttpsBaseUrl(value), false, String(value));
  }
  assert.equal(STRICT_TRANSPORT_SECURITY, 'max-age=31536000; includeSubDomains');
  assert.doesNotMatch(STRICT_TRANSPORT_SECURITY, /preload/);
});

test('every response shares nosniff, a private referrer policy, denied features and no framing', () => {
  const shared = new Map(SHARED_HEADERS.map(h => [h.key.toLowerCase(), h.value]));
  assert.equal(shared.get('x-content-type-options'), 'nosniff');
  assert.equal(shared.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(shared.get('x-frame-options'), 'DENY');
  assert.equal(shared.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(shared.get('cross-origin-resource-policy'), 'same-origin');
  const features = (shared.get('permissions-policy') ?? '').split(', ');
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'serial', 'hid', 'midi', 'display-capture']) {
    assert.ok(features.includes(`${feature}=()`), feature);
  }
  // Neither the page policy nor HSTS is shared: they depend on the request and on the runtime environment.
  assert.equal(shared.has('content-security-policy'), false);
  assert.equal(shared.has('strict-transport-security'), false);
});

test('next.config.ts sends the shared headers everywhere and the static-file policy only where the proxy does not run', async () => {
  const rules = await nextConfig.headers!();
  const everywhere = rules.find(rule => rule.source === '/:path*');
  assert.deepEqual(everywhere?.headers, SHARED_HEADERS);
  const policyRules = rules.filter(rule => rule.headers.some(h => h.key === 'Content-Security-Policy'));
  const staticRules = policyRules.filter(rule => rule.source !== SERVICE_WORKER_SOURCE);
  assert.deepEqual(staticRules.map(rule => rule.source), STATIC_FILE_SOURCES);
  for (const rule of staticRules) assert.deepEqual(rule.headers, [{ key: 'Content-Security-Policy', value: STATIC_FILE_POLICY }]);
  // The service worker's script: its own policy and no-cache, and nothing else sets either for it.
  assert.deepEqual(rules.filter(rule => rule.source === SERVICE_WORKER_SOURCE).map(rule => rule.headers), [SERVICE_WORKER_HEADERS]);
  // Caching (ADR-0015 §8, Cloudflare proxy): everything but the static files is no-store, so no shared cache keeps it.
  for (const source of ['/', PRIVATE_PATHS]) {
    const rule = rules.find(r => r.source === source);
    assert.deepEqual(rule?.headers, [{ key: 'Cache-Control', value: 'private, no-store, max-age=0' }], source);
  }
  // Matched the way Next matches a rule's source (its own path-to-regexp).
  const isPrivate = getPathMatch(PRIVATE_PATHS, { strict: true, removeUnnamedParams: true });
  for (const path of ['/', '/signin', '/offline', '/sources/x/read', '/export/x/markdown', '/api/jobs/x', '/labels/topics.ttl', '/no-such-page', '/icon.svg.map', '/sw.json', '/sw.js.map']) {
    assert.ok(isPrivate(path), `${path} is no-store`);
  }
  for (const path of ['/_next/static/chunks/app.js', '/_next/static/css/app.css', '/_next/image', '/icons/icon-192.png', ...STATIC_FILE_SOURCES.filter(s => !s.includes(':'))]) {
    assert.equal(isPrivate(path), false, `${path} may be cached`);
  }
  assert.equal(isPrivate(SERVICE_WORKER_SOURCE), false, 'the service worker says no-cache, not no-store');
});

test('the service worker gets no-cache and a policy that lets it fetch from POII only', () => {
  const headers = new Map(SERVICE_WORKER_HEADERS.map(h => [h.key.toLowerCase(), h.value]));
  assert.equal(headers.get('cache-control'), 'no-cache');
  assert.equal(headers.get('content-security-policy'), SERVICE_WORKER_POLICY);
  const policy = directives(SERVICE_WORKER_POLICY);
  // A worker's policy governs its own fetches: default-src 'none' (the static files' policy) would refuse every one.
  assert.deepEqual(policy.get('default-src'), ["'self'"]);
  assert.deepEqual(policy.get('frame-ancestors'), ["'none'"]);
  assert.doesNotMatch(SERVICE_WORKER_POLICY, /unsafe|https?:|\*|data:|blob:/);
  assert.notEqual(SERVICE_WORKER_POLICY, STATIC_FILE_POLICY);
});

test('the proxy matcher skips exactly the static files that next.config.ts gives the static-file policy', async () => {
  const { config } = await import('../src/proxy');
  const matcher = new RegExp(`^${config.matcher[0]}$`);
  for (const path of ['/_next/static/chunks/app.js', '/icon.svg', '/manifest.webmanifest', '/favicon.ico', '/icons/icon-192.png', '/icons/screenshot-wide.png', SERVICE_WORKER_SOURCE]) {
    assert.equal(matcher.test(path), false, path);
  }
  for (const path of ['/', '/signin', '/signin/accesslobby/callback', '/sources/new', '/search', '/export/x/markdown', '/backup/download', '/offline', '/sw.json', '/sources/sw.js']) {
    assert.equal(matcher.test(path), true, path);
  }
});

/** Runs the proxy for one request with the given WEB_BASE_URL; the API's session check answers `meStatus`. */
async function proxied(url: string, init: { method?: string; headers?: Record<string, string> }, webBaseUrl: string, meStatus = 200) {
  const saved = { webBaseUrl: process.env.WEB_BASE_URL, fetch: globalThis.fetch };
  process.env.WEB_BASE_URL = webBaseUrl;
  globalThis.fetch = async () => new Response('{}', { status: meStatus, headers: { 'content-type': 'application/json' } });
  try {
    const { proxy } = await import('../src/proxy');
    return await proxy(new NextRequest(url, init));
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.webBaseUrl === undefined) delete process.env.WEB_BASE_URL;
    else process.env.WEB_BASE_URL = saved.webBaseUrl;
  }
}

test('the proxy sets a fresh page policy on each response and hands Next the same policy for its nonce', async () => {
  const a = await proxied('http://127.0.0.1:3000/sources', {}, 'http://127.0.0.1:3000');
  const b = await proxied('http://127.0.0.1:3000/sources', {}, 'http://127.0.0.1:3000');
  const policyA = a.headers.get('content-security-policy');
  assert.ok(policyA);
  assert.notEqual(policyA, b.headers.get('content-security-policy'));
  // NextResponse.next({ request: { headers } }) passes request headers to Next as x-middleware-request-*.
  assert.equal(a.headers.get('x-middleware-request-content-security-policy'), policyA);
  assert.equal(a.headers.get('x-middleware-request-x-poii-path'), '/sources');
  assert.equal(a.headers.get('strict-transport-security'), null);
  assert.doesNotMatch(policyA, /upgrade-insecure-requests/);
});

test('over HTTPS the proxy adds HSTS and upgrade-insecure-requests, on every kind of response it gives', async () => {
  const base = 'https://poii.example.test';
  const page = await proxied(`${base}/records`, {}, base);
  const signin = await proxied(`${base}/signin`, {}, base);
  const signedOut = await proxied(`${base}/records`, {}, base, 401);
  const refused = await proxied(`${base}/sources/new`, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } }, base);
  assert.equal(signedOut.status, 307);
  assert.equal(signedOut.headers.get('location'), `${base}/signin?next=%2Frecords`);
  assert.equal(refused.status, 403);
  for (const response of [page, signin, signedOut, refused]) {
    assert.equal(response.headers.get('strict-transport-security'), STRICT_TRANSPORT_SECURITY);
    assert.match(response.headers.get('content-security-policy') ?? '', /upgrade-insecure-requests$/);
  }
  // The answers the proxy makes itself are never kept by a shared cache (ADR-0015 §8, Cloudflare proxy).
  for (const response of [signedOut, refused]) assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0');
});

test('the sign-in pages get the headers but keep skipping the cross-site refusal and the session check', async () => {
  // AccessLobby's back-channel logout is a cross-site POST; it must still reach its route handler.
  const response = await proxied(
    'http://127.0.0.1:3000/signin/accesslobby/backchannel-logout',
    { method: 'POST', headers: { origin: 'https://accesslobby.example', 'sec-fetch-site': 'cross-site' } },
    'http://127.0.0.1:3000',
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-middleware-next'), '1');
  assert.ok(response.headers.get('content-security-policy'));
  // Even with the API saying "not signed in", the sign-in page itself is never redirected.
  const signin = await proxied('http://127.0.0.1:3000/signin?next=%2Frecords', {}, 'http://127.0.0.1:3000', 401);
  assert.equal(signin.headers.get('x-middleware-next'), '1');
  assert.equal(signin.headers.get('location'), null);
});

test('the offline page opens without a session, gets the page headers, and posting to it keeps the cross-site refusal (ADR-0015 §10)', async () => {
  const base = 'http://127.0.0.1:3000';
  // The service worker fetches it without cookies; even with the API saying "not signed in" it is not redirected.
  for (const method of ['GET', 'HEAD']) {
    const opened = await proxied(`${base}/offline`, { method }, base, 401);
    assert.equal(opened.headers.get('x-middleware-next'), '1', method);
    assert.equal(opened.headers.get('location'), null, method);
    assert.match(opened.headers.get('content-security-policy') ?? '', /worker-src 'self'/, method);
    assert.equal(opened.headers.get('x-middleware-request-x-poii-path'), '/offline', method);
  }
  const elsewhere = await proxied(`${base}/offline`, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } }, base, 401);
  assert.equal(elsewhere.status, 403);
  // Only /offline itself: a page below it, or one that merely starts the same, still sends a signed-out visitor to sign in.
  for (const path of ['/offline/x', '/offlines']) {
    const other = await proxied(`${base}${path}`, {}, base, 401);
    assert.equal(other.status, 307, path);
  }
});

test('an invitation opens without a session, but joining keeps the cross-site refusal (ADR-0016)', async () => {
  const base = 'http://127.0.0.1:3000';
  const link = `${base}/invitations/poii_inv_${'a'.repeat(43)}`;
  // The API says "not signed in": opening the link is still not redirected to /signin.
  const opened = await proxied(link, {}, base, 401);
  assert.equal(opened.headers.get('x-middleware-next'), '1');
  assert.equal(opened.headers.get('location'), null);
  assert.ok(opened.headers.get('content-security-policy'));
  // The secret is in the address: only POII's origin goes on as a referrer, from the first byte (a header, not only
  // the page's meta tag, which comes after its stylesheets).
  assert.equal(opened.headers.get('referrer-policy'), 'strict-origin');
  // Joining is a POST: from another site it is refused like any other change; from POII itself it goes through, and
  // the page it may answer with (a refusal in words) has the same policy.
  const elsewhere = await proxied(link, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } }, base, 401);
  assert.equal(elsewhere.status, 403);
  const own = await proxied(link, { method: 'POST', headers: { origin: base, host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin' } }, base, 401);
  assert.equal(own.headers.get('x-middleware-next'), '1');
  assert.equal(own.headers.get('referrer-policy'), 'strict-origin');
  // Only /invitations/<something>: the rest of the app still sends a signed-out visitor to sign in.
  const other = await proxied(`${base}/settings/people`, {}, base, 401);
  assert.equal(other.status, 307);
  assert.match(other.headers.get('location') ?? '', /\/signin\?next=%2Fsettings%2Fpeople$/);
});

test('a password reset link opens without a session and keeps its address, but setting the password keeps the cross-site refusal (ADR-0009)', async () => {
  const base = 'http://127.0.0.1:3000';
  const link = `${base}/reset-password/poii_rst_${'a'.repeat(43)}`;
  const opened = await proxied(link, {}, base, 401);
  assert.equal(opened.headers.get('x-middleware-next'), '1');
  assert.equal(opened.headers.get('location'), null);
  assert.equal(opened.headers.get('referrer-policy'), 'strict-origin');
  const elsewhere = await proxied(link, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } }, base, 401);
  assert.equal(elsewhere.status, 403);
  const own = await proxied(link, { method: 'POST', headers: { origin: base, host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin' } }, base, 401);
  assert.equal(own.headers.get('x-middleware-next'), '1');
  assert.equal(own.headers.get('referrer-policy'), 'strict-origin');
  // Changing one's own password needs a session, like every page about the person.
  assert.equal((await proxied(`${base}/account/password`, {}, base, 401)).status, 307);
});

test('a shared page opens without a session, is never indexed and sends no referrer (ADR-0016 slice 2)', async () => {
  const base = 'http://127.0.0.1:3000';
  const link = `${base}/s/poii_shr_${'b'.repeat(43)}`;
  // The API says "not signed in": a guest reading the link is still not sent to /signin.
  const opened = await proxied(link, {}, base, 401);
  assert.equal(opened.headers.get('x-middleware-next'), '1');
  assert.equal(opened.headers.get('location'), null);
  assert.ok(opened.headers.get('content-security-policy'));
  assert.equal(opened.headers.get('x-robots-tag'), SHARED_PAGE_HEADERS['x-robots-tag']);
  assert.equal(opened.headers.get('referrer-policy'), 'strict-origin');
  // A shared page takes no changes: a POST from another site is refused like any other. One from POII itself (the
  // theme switch) goes on to the page, and whatever it answers carries the same headers.
  const elsewhere = await proxied(link, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } }, base, 401);
  assert.equal(elsewhere.status, 403);
  const own = await proxied(link, { method: 'POST', headers: { origin: base, host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin' } }, base, 401);
  assert.equal(own.headers.get('x-middleware-next'), '1');
  assert.equal(own.headers.get('referrer-policy'), 'strict-origin');
  assert.equal(own.headers.get('x-robots-tag'), SHARED_PAGE_HEADERS['x-robots-tag']);
  // Any other page keeps the shared policy of next.config.ts: the proxy adds none of its own.
  const page = await proxied(`${base}/records`, { method: 'POST', headers: { origin: base, host: '127.0.0.1:3000', 'sec-fetch-site': 'same-origin' } }, base);
  assert.equal(page.headers.get('referrer-policy'), null);
  // Only /s/<something>: the owner's Shared links pages, and every page that merely starts with "s", still need a session.
  for (const path of ['/sharing', '/sources', '/search', '/s']) {
    const other = await proxied(`${base}${path}`, {}, base, 401);
    assert.equal(other.status, 307, path);
    assert.equal(other.headers.get('x-robots-tag'), null, path);
  }
});
