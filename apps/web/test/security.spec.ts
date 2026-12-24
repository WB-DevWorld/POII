import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { APIResponse, Page, Response } from '@playwright/test';
import { STRICT_TRANSPORT_SECURITY } from '../src/lib/security-headers';
import { gradeHeaders } from './header-grade';
import { expect, test } from './security-guard';

// Security headers and plain-text display of imported text (ADR-0015 §8), against the real built API and web app.
// Every test here (and in the other specs) also fails on any Content-Security-Policy violation: see security-guard.ts.
// The test server runs over http, so HSTS and upgrade-insecure-requests must be absent; test/security-headers.test.ts
// covers the https case, and the header grade at the end of this file reads it from a second server of the same build.
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const PAGES = [
  '/',
  '/sources',
  '/sources/new',
  '/records',
  '/decisions',
  '/search?q=decision',
  '/export',
  '/export/agent-instructions',
  '/backup',
  '/imports',
  '/glossary',
  '/tokens',
  '/account',
  '/signin',
  '/offline',
  '/no-such-page',
];

/** Header names Playwright gives in lower case. */
type Headers = Record<string, string>;

function expectSharedHeaders(headers: Headers, what: string) {
  expect(headers['x-content-type-options'], what).toBe('nosniff');
  expect(headers['referrer-policy'], what).toBe('strict-origin-when-cross-origin');
  expect(headers['x-frame-options'], what).toBe('DENY');
  expect(headers['cross-origin-opener-policy'], what).toBe('same-origin');
  expect(headers['cross-origin-resource-policy'], what).toBe('same-origin');
  const features = (headers['permissions-policy'] ?? '').split(', ');
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) expect(features, what).toContain(`${feature}=()`);
  expect(headers['strict-transport-security'], `${what}: no HSTS over http`).toBeUndefined();
}

/** Checks the page policy and returns its nonce. */
function expectPagePolicy(headers: Headers, what: string): string {
  const policy = headers['content-security-policy'] ?? '';
  const nonce = /script-src 'self' 'nonce-([A-Za-z0-9+/=]+)' 'strict-dynamic'(?:;|$)/.exec(policy)?.[1];
  expect(nonce, `${what}: ${policy}`).toBeTruthy();
  for (const directive of [
    "default-src 'self'",
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self'",
    // The service worker and the manifest (ADR-0015 §10).
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ]) {
    expect(policy.split('; '), what).toContain(directive);
  }
  expect(policy, what).not.toMatch(/unsafe|upgrade-insecure-requests|https?:/);
  return nonce!;
}

test('every page, route handler and static file carries the security headers; each page load has its own nonce', async ({ page, request }) => {
  test.setTimeout(120_000);
  const nonces = new Set<string>();
  for (const path of PAGES) {
    const response = (await page.goto(path)) as Response;
    const what = `${path} (${response.status()})`;
    expect(response.status(), what).toBeLessThan(500);
    const headers = await response.allHeaders();
    expectSharedHeaders(headers, what);
    const nonce = expectPagePolicy(headers, what);
    nonces.add(nonce);
    // Next put this request's nonce on every script in the HTML it sent. (Chunks loaded later carry none: the
    // nonce-carrying scripts that load them pass on their trust through 'strict-dynamic'.)
    // Case-insensitive, so a script tag in any letter case without the nonce fails the test too.
    const scripts = (await response.text()).match(/<script\b[^>]*>/gi) ?? [];
    expect(scripts.length, what).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag, what).toContain(`nonce="${nonce}"`);
    // No inline style attributes in POII's markup: the policy refuses them.
    await expect(page.locator('header [style], main [style], footer [style]'), what).toHaveCount(0);
  }
  expect(nonces.size).toBe(PAGES.length);

  // Private pages stay no-store (unchanged by this policy).
  const home = await request.get('/');
  expect(home.headers()['cache-control']).toBe('private, no-store, max-age=0');

  // A route handler (an unknown export answers 404 from the handler itself) gets the same headers.
  const download = await request.get(`/export/${crypto.randomUUID()}/markdown`);
  expect(download.status()).toBeGreaterThanOrEqual(400);
  expectSharedHeaders(download.headers(), 'export route handler');
  expectPagePolicy(download.headers(), 'export route handler');

  // Static files: the shared headers and a policy that lets them load or run nothing.
  await page.goto('/');
  const script = await page.locator('script[src^="/_next/static/"]').first().getAttribute('src');
  const statics: Array<[string, APIResponse]> = [
    ['script', await request.get(script!)],
    ['icon', await request.get('/icon.svg')],
    ['manifest', await request.get('/manifest.webmanifest')],
  ];
  for (const [what, response] of statics) {
    expect(response.ok(), what).toBeTruthy();
    expectSharedHeaders(response.headers(), what);
    expect(response.headers()['content-security-policy'], what).toBe("default-src 'none'; frame-ancestors 'none'");
  }
});

/** Raw offsets of `needle`, read from the rendered chunks (each carries its raw offset in data-o). */
async function spanOf(page: Page, needle: string): Promise<{ start: number; end: number }> {
  return page.locator('#reading-text').evaluate((pre, text) => {
    for (const chunk of Array.from(pre.querySelectorAll<HTMLElement>('[data-o]'))) {
      const at = (chunk.textContent ?? '').indexOf(text);
      if (at >= 0) {
        const start = Number(chunk.dataset.o) + at;
        return { start, end: start + text.length };
      }
    }
    throw new Error(`not found: ${text}`);
  }, needle);
}

/** Clicks a submit button and waits for the redirect; fails fast with the API's message if a notice appears. */
async function submit(page: Page, button: string, url: RegExp) {
  await page.getByRole('button', { name: button, exact: true }).click();
  const outcome = await Promise.race([
    page.waitForURL(url, { timeout: 45_000 }).then(() => 'ok' as const),
    page.getByTestId('problem').first().waitFor({ timeout: 45_000 }).then(() => 'problem' as const),
  ]);
  if (outcome === 'problem') throw new Error(`"${button}" failed: ${await page.getByTestId('problem').first().innerText()}`);
}

/** Nothing from the source ran, and nothing it names became an element. */
async function expectNothingRan(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { __pwned?: unknown }).__pwned)).toBeUndefined();
  await expect(page.locator('main script, main img, main iframe, main object, main embed')).toHaveCount(0);
  await expect(page.locator('main a[href*="example.invalid"]')).toHaveCount(0);
}

test('imported text is shown as plain text: markup, Markdown images and entities appear literally and nothing loads or runs', async ({ page }) => {
  test.setTimeout(120_000);
  const remote: string[] = [];
  page.on('request', request => {
    if (request.url().includes('example.invalid')) remote.push(request.url());
  });

  // A search term of letters and digits only, so full-text search keeps it as one word.
  const marker = `plaintext${runId}`;
  const SCRIPT = '<script>window.__pwned=1</script>';
  const IMG = '<img src="https://example.invalid/x.png">';
  const MARKDOWN_IMG = '![x](https://example.invalid/y.png)';
  const ENTITIES = `Tom & Jerry say "x < y" &amp; 3 > 2 near ${marker}.`;
  const content = [`Plain text check ${marker}.`, SCRIPT, IMG, MARKDOWN_IMG, ENTITIES, ''].join('\n');
  const title = `Plain text ${runId} <img src="https://example.invalid/t.png"> <b>bold</b>`;

  // 1. Paste it as a source, then read it back on the source page.
  await page.goto('/sources/new');
  await page.locator('#src-title').fill(title);
  await page.locator('#src-content').fill(content);
  // Saving opens the reading view (first-use findings, ADR-0015 step 9); the source page is one step back.
  await submit(page, 'Save source', /\/sources\/[0-9a-f-]{36}\/read\?notice=created-read/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expectNothingRan(page);
  const sourceUrl = page.url().split('/read?')[0]!;
  await page.goto(`${sourceUrl}/read?panel=details&fold=write`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  const text = page.locator('#reading-text');
  for (const line of [SCRIPT, IMG, MARKDOWN_IMG, ENTITIES]) await expect(text).toContainText(line);
  await expectNothingRan(page);

  // 2. A record quoting the <img> line, whose title carries a script: the record page shows both as text.
  await expect(page.getByRole('button', { name: 'Use current selection' })).toBeVisible();
  const quoted = await spanOf(page, IMG);
  const recordTitle = `Record ${marker} ${SCRIPT.replace('1', '2')}`;
  await page.getByTestId('cand-position').locator('summary').click();
  await page.locator('#cand-start').fill(String(quoted.start));
  await page.locator('#cand-end').fill(String(quoted.end));
  await page.locator('#cand-title').fill(recordTitle);
  await page.locator('#cand-kind').selectOption('decision');
  await page.locator('#cand-status').selectOption('decided');
  await page.locator('#cand-role').selectOption('owner');
  await page.locator('#cand-mode').selectOption('quoted');
  await submit(page, 'Save for review', /\/records\/[0-9a-f-]{36}\?notice=created/);
  await expect(page.getByTestId('record-title')).toHaveText(recordTitle);
  await expect(page.getByTestId('evidence-list')).toContainText(IMG);
  await expectNothingRan(page);

  // 3. Search: the snippets read like the source (no &amp; or &lt;), only the search term is highlighted, and the
  //    source's own markup never becomes an element. (PostgreSQL's snippets leave out whole tags such as <script>.)
  await page.goto(`/search?q=${marker}`);
  const sourceHit = page.getByTestId('source-hits').locator('li').filter({ hasText: runId });
  const recordHit = page.getByTestId('record-hits').locator('li').filter({ hasText: marker });
  await expect(sourceHit).toHaveCount(1);
  await expect(recordHit).toHaveCount(1);
  await expect(sourceHit.getByTestId('source-hit')).toHaveText(title);
  await expect(recordHit.getByTestId('record-hit')).toHaveText(recordTitle);
  const snippet = sourceHit.locator('.headline');
  await expect(snippet).toContainText('Tom & Jerry say "x < y" &amp; 3 > 2');
  await expect(snippet.locator('mark').first()).toHaveText(marker);
  for (const mark of await page.locator('.headline mark').allTextContents()) expect(mark.toLowerCase()).toContain(marker);
  await expect(page.locator('.headline *:not(mark):not(span)')).toHaveCount(0);
  await expectNothingRan(page);

  // 4. The hit opens the Reader at the passage; the text is still literal there too.
  await sourceHit.getByTestId('source-hit').click();
  await page.waitForURL(/start=\d+&end=\d+/);
  expect(page.url().startsWith(`${sourceUrl}/read?`)).toBe(true);
  await expect(page.locator('mark#span')).toContainText(marker);
  const reading = page.getByTestId('reading-text');
  for (const line of [SCRIPT, IMG, MARKDOWN_IMG, ENTITIES]) await expect(reading).toContainText(line);
  await expectNothingRan(page);

  expect(remote, 'requests to the host named inside the source').toEqual([]);
});

// The header grade (ADR-0015 Targets, Security: "security headers rated A"; the criteria are in header-grade.ts) of the
// built app as staging runs it. A second `next start` of the same build, on a free port, next to the API of
// playwright.config.ts, with an https WEB_BASE_URL: it then sends what staging sends, HSTS and upgrade-insecure-requests
// included. It is read with the request API over plain HTTP, never with the browser, which would follow the upgrade.
// Staging itself is graded by hand with a public scanner, if the owner wishes (docs/runbooks/security-checks.md).
const STAGING_LIKE_BASE_URL = 'https://poii.example.test';
const webDir = join(__dirname, '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
  const killer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(killer);
}

test.describe('header grade of the built app, served as on staging', () => {
  let server: ChildProcess | undefined;
  let base = '';

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(90_000);
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    let output = '';
    server = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
      cwd: webDir,
      env: {
        ...process.env,
        PORT: String(port),
        HOSTNAME: '127.0.0.1',
        API_INTERNAL_URL: `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`,
        WEB_BASE_URL: STAGING_LIKE_BASE_URL,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [server.stdout, server.stderr]) stream?.on('data', chunk => (output = `${output}${String(chunk)}`.slice(-2000)));
    try {
      await expect.poll(() => fetch(`${base}/manifest.webmanifest`).then(r => r.status, () => 0), { timeout: 60_000 }).toBe(200);
    } catch {
      throw new Error(`the second web server did not come up. Last output: ${output.replace(/postgres(ql)?:\/\/\S+/g, 'postgres://***')}`);
    }
  });

  test.afterAll(async () => {
    if (server) await stopServer(server);
  });

  test('every page and route handler grades A+; static files lack only HSTS, which comes with the pages', async ({ request }) => {
    test.setTimeout(120_000);
    const graded: Array<[string, APIResponse]> = [];
    for (const path of PAGES) graded.push([path, await request.get(`${base}${path}`, { maxRedirects: 0 })]);
    graded.push(['export route handler', await request.get(`${base}/export/${crypto.randomUUID()}/markdown`, { maxRedirects: 0 })]);
    for (const [what, response] of graded) {
      expect(response.status(), what).toBeLessThan(500);
      const headers = response.headers();
      // Served as on staging: the https-only headers are there.
      expect(headers['strict-transport-security'], what).toBe(STRICT_TRANSPORT_SECURITY);
      expect(headers['content-security-policy'], what).toMatch(/; upgrade-insecure-requests$/);
      expect(gradeHeaders(headers), what).toEqual({ grade: 'A+', missing: [], warnings: [] });
    }

    const home = await (await request.get(`${base}/`)).text();
    const script = /<script\b[^>]*\bsrc="(\/_next\/static\/[^"]+\.js)"/.exec(home)?.[1];
    expect(script, 'a script of the home page').toBeTruthy();
    // Static files skip the proxy, which is what adds HSTS (it depends on WEB_BASE_URL at run time; next.config.ts is
    // fixed at build time). A browser applies HSTS to the whole host once any response carried it, and every page
    // does; a scanner grades a page. Everything else holds on them.
    const staticGrade = { grade: 'B', missing: ['Strict-Transport-Security'], warnings: [] };
    for (const path of [script!, '/icon.svg', '/manifest.webmanifest']) {
      const response = await request.get(`${base}${path}`);
      expect(response.ok(), path).toBeTruthy();
      expect(gradeHeaders(response.headers()), path).toEqual(staticGrade);
    }
    // The service worker's policy governs its own fetches, so it is default-src 'self' (security-headers.ts), which
    // does not switch plugins off. A script loads no plugin.
    const worker = await request.get(`${base}/sw.js`);
    expect(worker.ok()).toBeTruthy();
    expect(gradeHeaders(worker.headers())).toEqual({ ...staticGrade, warnings: ["plugins are not switched off (object-src 'none')"] });
  });
});
