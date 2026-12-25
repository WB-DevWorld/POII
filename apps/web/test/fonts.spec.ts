import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page, Response } from '@playwright/test';
import {
  FONT_BUDGET_BYTES, FONT_MANIFEST_FILE, FONT_PRELOAD_BUDGET_BYTES, chunkUrlPath, formatTable, judge, kb, parseFontManifest,
} from '../scripts/page-weight';
import { askWithoutSession, fontsReady } from './fonts-ready';
import { expect, test } from './security-guard';
import { screenSeed } from './screens';

// POII's own fonts (ADR-0023 §3 and §11; src/app/fonts.ts), in a browser against the production build:
// 1. A cold load takes its fonts from POII's static build files and from nowhere else, preloads only the two the first
//    screen needs, and stays within the font budget (scripts/page-weight.ts). Nothing is refused under the
//    Content-Security-Policy: every test here runs under security-guard.ts, which fails on a refusal.
// 2. A font that arrives late moves the page by less than the layout-shift budget: the fallback faces in globals.css
//    (section 0) are set to the fonts' measure.
// 3. After one visit, the fonts are on the device: with the network off and the browser's own cache off, the offline
//    page still shows in them, from the service worker's store.
// fonts.signin.spec.ts adds, under real sign-in: the sign-in page gets its fonts without a session.
const webDir = join(__dirname, '..');
const FONT_PATH = /^\/_next\/static\/media\/[^/]+\.woff2$/;
/**
 * ADR-0015 Targets. A late font is judged against the budget itself, on every page: what it adds depends on which
 * line of the page's own text happens to end near the edge, so no smaller figure holds for long (the table the test
 * prints is the record; src/app/globals.css section 0 says what the fallback faces are set to).
 */
const CLS_BUDGET = 0.1;
type FontResponse = { path: string; status: number; type: string; cache: string; bytes: number };

/**
 * What the browser refuses under the Content-Security-Policy, in a context a test opens itself: security-guard.ts
 * watches only the test's own context. The same two signs: a `securitypolicyviolation` event and a console error.
 */
async function refusals(context: BrowserContext): Promise<string[]> {
  const problems: string[] = [];
  await context.exposeBinding('__poiiFontRefusal', ({ page }, detail: string) => {
    problems.push(`${page.url()}: ${detail}`);
  });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      (window as unknown as { __poiiFontRefusal?: (detail: string) => void }).__poiiFontRefusal?.(`${event.effectiveDirective} refused ${event.blockedURI || '(inline)'}`);
    });
  });
  context.on('console', message => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text())) problems.push(`console: ${message.text()}`);
  });
  return problems;
}

/** Every font file a page fetches, as answered; and every address the page asks anything of. */
function watch(page: Page) {
  const fonts: Array<Promise<FontResponse>> = [];
  const origins = new Set<string>();
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') origins.add(url.origin);
  });
  const onResponse = (response: Response) => {
    if (response.request().resourceType() !== 'font') return;
    fonts.push(
      (async () => ({
        path: new URL(response.url()).pathname,
        status: response.status(),
        type: response.headers()['content-type'] ?? '',
        cache: response.headers()['cache-control'] ?? '',
        bytes: (await response.body()).length,
      }))(),
    );
  };
  page.on('response', onResponse);
  // Read once, at the end: the listening stops there, so no answer is still being read when the page closes.
  const read = () => {
    page.off('response', onResponse);
    return Promise.all(fonts);
  };
  return { fonts: read, count: () => fonts.length, origins };
}

/** The fonts a page preloads: `Link` headers of its own response, and <link rel="preload" as="font"> in its HTML. */
async function preloadedFonts(page: Page, response: Response | null): Promise<Array<{ path: string; crossOrigin: boolean }>> {
  const fromHeader = [...(response?.headers()['link'] ?? '').matchAll(/<([^>]+)>((?:\s*;\s*[^,;]+)*)/g)]
    .filter(([, , params]) => /rel="?preload"?/.test(params!) && /as="?font"?/.test(params!))
    .map(([, href, params]) => ({ path: new URL(href!, page.url()).pathname, crossOrigin: /crossorigin/.test(params!) }));
  const fromHtml = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="font"]')].map(link => ({ path: new URL(link.href).pathname, crossOrigin: link.crossOrigin !== null })),
  );
  const seen = new Map<string, { path: string; crossOrigin: boolean }>();
  for (const font of [...fromHeader, ...fromHtml]) seen.set(font.path, { path: font.path, crossOrigin: font.crossOrigin && (seen.get(font.path)?.crossOrigin ?? true) });
  return [...seen.values()];
}

/** The families the page's faces are loaded for, and what its text and its main heading ask for first. */
async function typeOf(page: Page) {
  return page.evaluate(() => {
    const first = (el: Element | null) => (el ? getComputedStyle(el).fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, '') : null);
    const heading = document.querySelector('h1');
    return {
      loaded: [...new Set([...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/^["']|["']$/g, '')))].sort(),
      body: first(document.body),
      heading: first(heading),
      headingWeight: heading ? getComputedStyle(heading).fontWeight : null,
      raw: first(document.querySelector('textarea, pre, code, .mono')),
    };
  });
}

test('a cold load takes its fonts from POII itself: static build files, Geist and Instrument Serif preloaded, within the font budget', async ({ browser, baseURL, request }) => {
  test.setTimeout(120_000);
  const seed = await screenSeed();
  // What the build says a page preloads (scripts/check-page-weight.ts weighs the same list in CI).
  const listed = [...new Set(parseFontManifest(JSON.parse(readFileSync(join(webDir, FONT_MANIFEST_FILE), 'utf8'))).flatMap(p => p.fonts))].map(chunkUrlPath).sort();
  expect(listed, 'the build preloads two font files').toHaveLength(2);

  // Pages with and without the menu, the offline page the worker keeps, the sign-in page, one with raw text, and one that does not exist.
  const sample: Array<{ path: string; raw?: true; notFound?: true }> = [
    { path: '/' },
    { path: '/files' },
    { path: `/records/${seed.decisionId}` },
    { path: `/sources/${seed.longSourceId}/read` },
    { path: '/sources/new', raw: true },
    { path: '/signin' },
    { path: '/offline' },
    { path: '/no-such-page', notFound: true },
  ];
  const rows: string[][] = [];
  const origin = new URL(baseURL!).origin;
  for (const { path, raw, notFound } of sample) {
    // A new context has an empty cache. Service workers are blocked: on a first visit none controls the page yet.
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    const refused = await refusals(context);
    const page = await context.newPage();
    const seen = watch(page);
    const response = await page.goto(path, { waitUntil: 'networkidle' });
    expect(response?.status() ?? 0, `${path} answers without a server error`).toBeLessThan(500);
    await fontsReady(page, path);
    // The words in a closed fold are laid out when the browser is next idle, which can ask for one more file just after
    // the network went quiet: wait for that, so the file is counted and its answer is read before the page closes. On a
    // busy machine the file comes later still, so this goes on until an idle moment passes with no new file and none on
    // its way (the load state "networkidle" was reached once already and would not wait again).
    let files: number;
    do {
      files = seen.count();
      await page.evaluate(async () => {
        await new Promise(done => requestIdleCallback(() => setTimeout(done, 300)));
        await document.fonts.ready;
      });
    } while (seen.count() > files);
    const fonts = await seen.fonts();
    const preloaded = await preloadedFonts(page, response);
    const type = await typeOf(page);
    await context.close();
    expect(refused, `${path}: nothing is refused under the Content-Security-Policy`).toEqual([]);

    // No font host, and no other host at all.
    expect([...seen.origins], `${path}: every request goes to POII itself`).toEqual([origin]);
    for (const font of fonts) {
      expect(font.path, `${path}: a font comes from the static build files`).toMatch(FONT_PATH);
      expect(font.status, `${path}: ${font.path}`).toBe(200);
      expect(font.type, `${path}: ${font.path}`).toBe('font/woff2');
      // Named after its content, so it may be kept for a year, by the browser and by a shared cache.
      expect(font.cache, `${path}: ${font.path}`).toBe('public, max-age=31536000, immutable');
    }
    expect(new Set(fonts.map(f => f.path)).size, `${path}: no font file is fetched twice`).toBe(fonts.length);

    // Preloaded: the two the first screen needs, each fetched once (a font preload without crossorigin is fetched twice) and used.
    // Next sends no preload with its not-found answer: there the stylesheet asks for the same two files, a moment later.
    if (!notFound) expect(preloaded.map(p => p.path).sort(), `${path}: preloads what the build lists`).toEqual(listed);
    for (const font of preloaded) expect(listed, `${path}: preloads nothing but what the build lists`).toContain(font.path);
    expect(preloaded.every(p => p.crossOrigin), `${path}: each font preload says crossorigin`).toBe(true);
    for (const font of listed) expect(fonts.map(f => f.path), `${path}: the preloaded ${font} is used`).toContain(font);
    expect(type.body, `${path}: text is set in Geist`).toBe('Geist');
    expect(type.heading, `${path}: the main heading is set in Instrument Serif`).toBe('Instrument Serif');
    expect(type.headingWeight, `${path}: at its one weight`).toBe('400');
    expect(type.loaded, `${path}: both are loaded`).toEqual(expect.arrayContaining(['Geist', 'Instrument Serif']));
    if (raw) {
      // Raw text is set in Geist Mono, which is fetched when a page has such text and never preloaded.
      expect(type.raw, `${path}: raw text is set in Geist Mono`).toBe('Geist Mono');
      expect(type.loaded, `${path}: Geist Mono is loaded`).toContain('Geist Mono');
      expect(fonts.length, `${path}: three font files`).toBe(3);
    }

    const preloadBytes = fonts.filter(f => listed.includes(f.path)).reduce((sum, f) => sum + f.bytes, 0);
    const bytes = fonts.reduce((sum, f) => sum + f.bytes, 0);
    for (const verdict of [judge(`fonts ${path}`, bytes, FONT_BUDGET_BYTES), judge(`fonts preloaded ${path}`, preloadBytes, FONT_PRELOAD_BUDGET_BYTES)]) {
      expect(verdict.ok, verdict.message).toBe(true);
    }
    rows.push([path.replace(/[0-9a-f-]{36}/, '[id]'), String(fonts.length), kb(bytes), kb(preloadBytes), kb(FONT_BUDGET_BYTES), kb(FONT_PRELOAD_BUDGET_BYTES)]);
  }
  console.log(`\nFonts of a cold load (KB as sent):\n${formatTable(['Page', 'Files', 'KB', 'Preloaded KB', 'Budget KB', 'Preload budget KB'], rows)}\n`);

  // A font file needs no session: asked for without a cookie, as the sign-in page and the service worker ask.
  for (const font of listed) {
    const answer = await askWithoutSession(request, font);
    expect(answer.status(), `${font} without a session`).toBe(200);
    expect(answer.headers()['content-type'], font).toBe('font/woff2');
  }
});

/** Layout shifts of the page, as the browser reports them (no input happens in these tests). */
async function observeShifts(context: BrowserContext) {
  await context.addInitScript(() => {
    const seen = { shifts: [] as Array<{ at: number; value: number }>, paint: 0 };
    (window as unknown as { __poiiShifts: typeof seen }).__poiiShifts = seen;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
        if (!entry.hadRecentInput) seen.shifts.push({ at: entry.startTime, value: entry.value });
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) if (entry.name === 'first-contentful-paint') seen.paint = entry.startTime;
    }).observe({ type: 'paint', buffered: true });
  });
}

async function shiftsOf(page: Page): Promise<{ cls: number; paint: number; fontsAt: number }> {
  // Two frames after the fonts settle, so the browser has reported the layout they caused.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))));
  return page.evaluate(() => {
    const seen = (window as unknown as { __poiiShifts: { shifts: Array<{ at: number; value: number }>; paint: number } }).__poiiShifts;
    const fonts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(r => /\.woff2$/.test(new URL(r.name).pathname));
    return { cls: seen.shifts.reduce((sum, s) => sum + s.value, 0), paint: seen.paint, fontsAt: Math.min(...fonts.map(f => f.responseEnd)) };
  });
}

test('a font that arrives a second after the page moves it by less than the layout-shift budget', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const seed = await screenSeed();
  const pages = ['/', `/sources/${seed.longSourceId}/read`, `/records/${seed.decisionId}`, '/picture', '/files', `/search?q=${seed.word}`, '/sources/new', '/offline'];
  // Lighthouse's phone screen (docs/lighthouse.md): the narrowest of the measured ones, where a line wraps soonest.
  const phone = { baseURL, viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true, serviceWorkers: 'block' as const };
  const rows: string[][] = [];
  const problems: string[] = [];
  for (const path of pages) {
    const measure = async (late: boolean) => {
      const context = await browser.newContext(phone);
      await observeShifts(context);
      const page = await context.newPage();
      // Late: every font file is held back a second, so the page is painted in its fallback and then changes.
      if (late) {
        await page.route(url => FONT_PATH.test(url.pathname), async route => {
          await new Promise(resolve => setTimeout(resolve, 1000));
          await route.continue();
        });
      }
      await page.goto(path);
      await fontsReady(page, path);
      const result = await shiftsOf(page);
      await context.close();
      return result;
    };
    const onTime = await measure(false);
    const late = await measure(true);
    const name = path.replace(/[0-9a-f-]{36}/, '[id]').replace(/\?.*/, '');
    // The late run is the swap seen whole: the page was painted before any font was there.
    if (!(late.paint > 0 && Number.isFinite(late.fontsAt) && late.paint < late.fontsAt)) {
      problems.push(`${name}: the page was not painted before its fonts (paint ${Math.round(late.paint)} ms, fonts ${Math.round(late.fontsAt)} ms)`);
    }
    if (late.cls > CLS_BUDGET) problems.push(`${name}: layout shift ${late.cls.toFixed(4)} with late fonts, over the budget of ${CLS_BUDGET}`);
    rows.push([name, onTime.cls.toFixed(4), late.cls.toFixed(4), Math.max(0, late.cls - onTime.cls).toFixed(4), String(CLS_BUDGET)]);
  }
  console.log(`\nLayout shift on a phone screen, fonts on time and fonts a second late:\n${formatTable(['Page', 'CLS on time', 'CLS late', 'Added', 'Budget'], rows)}\n`);
  expect(problems).toEqual([]);
});

test('after one visit the fonts are on the device: with the network off, the offline page shows in Geist and Instrument Serif', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const listed = [...new Set(parseFontManifest(JSON.parse(readFileSync(join(webDir, FONT_MANIFEST_FILE), 'utf8'))).flatMap(p => p.fonts))].map(chunkUrlPath).sort();

  // One visit. The worker installs, stores the offline page with the build files it links, and takes the page over.
  await page.goto('/start');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  });
  const stored = await page.evaluate(async () => {
    const out: string[] = [];
    for (const name of await caches.keys()) {
      if (name.startsWith('poii-shell-')) out.push(...(await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname));
    }
    return out;
  });
  for (const font of listed) expect(stored, `the worker's store holds ${font}`).toContain(font);

  // The network off, and the browser's own cache off too, so a font can only come from the worker's store.
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await context.setOffline(true);
  const fonts: string[] = [];
  page.on('response', response => {
    if (response.request().resourceType() === 'font') fonts.push(`${new URL(response.url()).pathname} ${response.status()} ${response.fromServiceWorker() ? 'from the worker' : 'not from the worker'}`);
  });
  const response = await page.goto('/picture');
  expect(response?.status()).toBe(200);
  expect(page.url(), 'the address stays the page asked for').toBe(new URL('/picture', baseURL).href);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('POII cannot be reached right now.');
  await fontsReady(page, 'the offline page, offline');
  const type = await typeOf(page);
  expect(type.body).toBe('Geist');
  expect(type.heading).toBe('Instrument Serif');
  expect(type.loaded, 'both fonts loaded with the network off').toEqual(expect.arrayContaining(['Geist', 'Instrument Serif']));
  expect(fonts.sort(), 'both came from the service worker').toEqual(listed.map(font => `${font} 200 from the worker`));
  await context.setOffline(false);
});
