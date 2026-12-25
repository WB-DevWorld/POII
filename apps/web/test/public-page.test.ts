// The public page's rules (lib/public-page.ts): what opens without a session, what a search engine may list, and that
// both are off by default. test/about.spec.ts checks the page itself in the running app.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import { showsMenu } from '../src/lib/navigation';
import { ABOUT_PATH, isPublicPath, publicPageIndexed, robotsText, sitemapXml } from '../src/lib/public-page';
import { SHARED_HEADERS } from '../src/lib/security-headers';

const base = 'http://127.0.0.1:3000';

/** Runs the proxy as a signed-out visitor meets it, and says how often it asked the API. */
async function visit(path: string, indexed: string | undefined, init: { method?: string; headers?: Record<string, string> } = {}) {
  const saved = { indexed: process.env.POII_PUBLIC_PAGE_INDEXED, fetch: globalThis.fetch };
  if (indexed === undefined) delete process.env.POII_PUBLIC_PAGE_INDEXED;
  else process.env.POII_PUBLIC_PAGE_INDEXED = indexed;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response('{}', { status: 401 });
  };
  try {
    const { proxy } = await import('../src/proxy');
    return { response: await proxy(new NextRequest(`${base}${path}`, init)), calls };
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.indexed === undefined) delete process.env.POII_PUBLIC_PAGE_INDEXED;
    else process.env.POII_PUBLIC_PAGE_INDEXED = saved.indexed;
  }
}

test('the public page and the sitemap open without a session and without asking the API; nothing near them does', async () => {
  for (const path of [ABOUT_PATH, `${ABOUT_PATH}?from=x`, '/sitemap.xml']) {
    const { response, calls } = await visit(path, undefined);
    assert.equal(response.headers.get('x-middleware-next'), '1', path);
    assert.equal(calls, 0, path);
    assert.ok(response.headers.get('content-security-policy'), path);
  }
  for (const path of ['/about/x', '/abouts', '/sitemap.xml/x', '/glossary']) {
    assert.equal(isPublicPath(path), false, path);
    assert.equal((await visit(path, 'true')).response.status, 307, path);
  }
  const elsewhere = await visit(ABOUT_PATH, undefined, { method: 'POST', headers: { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' } });
  assert.equal(elsewhere.response.status, 403);
  assert.equal(showsMenu(ABOUT_PATH), false);
});

test('every answer says noindex, and only the public page may say otherwise, only when the setting is exactly true', async () => {
  assert.equal(SHARED_HEADERS.find(h => h.key === 'X-Robots-Tag')?.value, 'noindex, nofollow');
  // Null here means the shared header stands: the proxy adds none of its own.
  for (const value of [undefined, '', 'false', 'TRUE', '1', 'yes']) {
    assert.equal(publicPageIndexed(value ?? ''), false, String(value));
    assert.equal((await visit(ABOUT_PATH, value)).response.headers.get('x-robots-tag'), null, String(value));
  }
  assert.equal((await visit(ABOUT_PATH, 'true')).response.headers.get('x-robots-tag'), 'index, follow');
  for (const path of ['/', '/signin', '/offline', '/sitemap.xml', `/invitations/poii_inv_${'a'.repeat(43)}`]) {
    assert.equal((await visit(path, 'true')).response.headers.get('x-robots-tag'), null, path);
  }
  assert.match((await visit(`/s/poii_shr_${'b'.repeat(43)}`, 'true')).response.headers.get('x-robots-tag') ?? '', /noindex, nofollow, noarchive/);
});

test('robots.txt forbids nothing, so a robot can read "noindex"; the sitemap holds the public page alone, when it may be indexed', () => {
  const origin = 'https://poii.example.test';
  assert.equal(robotsText(false, origin), 'User-agent: *\nDisallow:\n');
  assert.equal(robotsText(true, origin), `User-agent: *\nDisallow:\n\nSitemap: ${origin}/sitemap.xml\n`);
  assert.equal(sitemapXml(false, origin), null);
  assert.deepEqual([...(sitemapXml(true, origin) ?? '').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]), [`${origin}/about`]);
});
