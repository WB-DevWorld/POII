import type { APIRequestContext, Page } from '@playwright/test';
import { expectFocus, tabTo } from './focus';
import { expectNoSeriousAxeFindings, expectSoundLayout, screenSeed } from './screens';
import { expect, test } from './security-guard';
import { focusFaults, targetFaults } from './wcag';

// The Reader's panel, its part "Details" (ADR-0023 §5: the details page /sources/<id> folds into the Reader). It
// holds what the details page shows about a source, in folds, and its controls (reader-fold.spec.ts). The details
// page still answers at its address, so the two are compared fact by fact. The panel's parts are links
// (`?panel=details#reader-panel`): beside the text on a desktop, a sheet on a tablet (at the side) and on a phone (at
// the bottom), closed by a link. Against the real built API and web app.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

let seeded = 0;

/**
 * An uploaded file with two versions (the second with a note) and two records quoting it, one confirmed. A new one
 * for every call: the same text again would be answered with the source POII already holds.
 */
async function seedSource(request: APIRequestContext) {
  const tag = `${runId}-${++seeded}`;
  const first = `Van rota ${tag}\n\nThe vans leave the depot at seven.\nThe night shift hands over at six.\n`;
  const second = `Van rota ${tag}\n\nThe vans leave the depot at seven.\nThe night shift hands over at half past five.\nSundays are off.\n`;
  const title = `Van rota, with details ${tag}`;
  const fileName = `van-rota-${tag}.md`;
  const source = await post(request, '/v1/sources', {
    title, kind: 'upload', content: first, mediaType: 'text/markdown', fileName,
    origin: { platform: 'Depot notes', fileName, pages: 2, checkedBy: { desk: 'north quay' } },
  });
  const note = `Hand-over moved (${tag})`;
  const revision = await post(request, `/v1/sources/${source.id}/revisions`, { content: second, note });
  const quote = (needle: string) => ({ sourceId: source.id, startChar: second.indexOf(needle), endChar: second.indexOf(needle) + needle.length });
  const decided = await post(request, '/v1/records', {
    kind: 'decision', title: `Vans leave at seven (${runId})`, statementMode: 'quoted', statedRole: 'owner', evidence: [quote('The vans leave the depot at seven.')],
  });
  await post(request, `/v1/records/${decided.id}/confirm`, {}, 200);
  await post(request, '/v1/records', {
    kind: 'fact', title: `Sundays are off (${runId})`, statementMode: 'quoted', statedRole: 'owner', evidence: [quote('Sundays are off.')],
  });
  return { id: source.id as string, title, note, fileName, firstRevision: source.currentRevision.id as string, secondRevision: revision.id as string, second };
}

async function archive(request: APIRequestContext, sourceId: string) {
  const r = await request.patch(`${api}/v1/sources/${sourceId}`, { data: { archived: true } });
  expect(r.status(), await r.text()).toBe(200);
}

/** The facts as the details page shows them today. */
async function detailsPageFacts(page: Page, sourceId: string) {
  await page.goto(`/sources/${sourceId}`);
  const meta = Object.fromEntries(
    await page.locator('dl.meta > div').evaluateAll(divs => divs.map(d => [d.querySelector('dt')!.textContent!.trim(), d.querySelector('dd')!.textContent!.trim()])),
  ) as Record<string, string>;
  const tags = await page.locator('main p.row.tags').first().locator('.tag').allTextContents();
  const revisions = await page
    .getByRole('navigation', { name: 'Revisions' })
    .getByRole('link')
    .evaluateAll(links => links.map(a => ({ label: a.textContent!.trim(), title: a.getAttribute('title') ?? '', current: a.getAttribute('aria-current') === 'page' })));
  const technical = (await page.locator('p.hint.mono').first().textContent())!.trim();
  return { meta, tags, revisions, technical };
}

test('the Details panel shows each fact the details page shows, words first, and ids, hashes and codes only under "Technical details"', async ({ page, request }) => {
  const source = await seedSource(request);
  await archive(request, source.id);

  // What the details page says.
  const old = await detailsPageFacts(page, source.id);
  expect(old.tags[0], 'the details page shows the kind as its code').toBe('upload');
  expect(old.tags[2]).toMatch(/^archived \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC$/);
  expect(old.revisions.map(r => r.label)).toEqual(['2 (current)', '1']);
  const [, lines, bytes, sha] = /^(\d+) lines · (\d+) bytes · sha256 ([0-9a-f]{16})…/.exec(old.technical)!;

  // The Reader: nothing of it until asked for; the link turns the panel to it and leads to it.
  await page.goto(`/sources/${source.id}/read`);
  await expect(page.getByTestId('reader-details')).toHaveCount(0);
  await page.getByTestId('reader-details-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details#reader-panel$`));
  const panel = page.getByTestId('reader-details');
  await expect(panel).toBeVisible();
  await expect(panel).toBeInViewport();
  await expect(page.getByTestId('panel-parts').locator('[aria-current="true"]')).toHaveText('Details of this source');
  await expect(panel.getByRole('heading', { level: 2, name: 'Details' })).toBeVisible();
  await expect(panel).toContainText('About this source. Nothing here changes what was said in it.');

  // The kind, as a plain-word tag that keeps its code.
  const kind = panel.getByTestId('details-kind');
  await expect(kind).toHaveText('Uploaded file');
  await expect(kind).toHaveAttribute('data-code', old.tags[0]!);
  // May it go to AI: the same tag as on the details page.
  await expect(panel.locator('.tag[data-code="ai_allowed"]')).toHaveText(old.tags[1]!);
  // Archived, since when.
  await expect(panel.getByTestId('details-archived')).toHaveText(old.tags[2]!.replace(/^archived /, 'Archived since '));
  // Created, the records that quote it, the versions.
  await expect(panel.getByTestId('details-created')).toHaveText(old.meta['Created']!);
  await expect(panel.getByTestId('details-records')).toHaveText(old.meta['Records citing it']!);
  expect(old.meta['Records citing it']).toBe('2');
  await expect(panel.getByTestId('details-waiting')).toHaveText('1');
  await expect(panel.getByTestId('details-version-count')).toHaveText(old.meta['Revisions']!);
  // The media type, in words; where it came from, in words.
  await expect(panel.getByTestId('details-format')).toHaveText('Markdown text');
  await expect(panel.getByTestId('details-format')).toHaveAttribute('data-code', old.meta['Media type']!);
  await expect(panel.getByTestId('details-from')).toHaveText(`An uploaded file, from Depot notes, file “${source.fileName}”`);

  // The versions, newest first, each with its time and its note, as the details page's links carry them in their
  // titles. Their fold starts closed while the newest version is read.
  const versionsFold = panel.getByTestId('details-versions-fold');
  await expect(versionsFold).not.toHaveAttribute('open');
  await versionsFold.locator('summary').first().click();
  const versions = panel.getByTestId('details-version');
  await expect(versions).toHaveCount(old.revisions.length);
  for (const [i, revision] of old.revisions.entries()) {
    const row = versions.nth(i);
    const [when, note] = revision.title.split(' · ');
    await expect(row.getByRole('link')).toHaveText(revision.label === '2 (current)' ? 'Version 2 (newest)' : `Version ${revision.label}`);
    await expect(row).toContainText(when!);
    if (note) await expect(row).toContainText(`Note: ${note}`);
    else await expect(row).not.toContainText('Note:');
  }
  expect(old.revisions[0]!.title).toContain(source.note);
  await expect(versions.nth(0).getByRole('link')).toHaveAttribute('aria-current', 'true');
  await expect(versions.nth(0)).toContainText('the one you are reading');

  // ADR-0023 §6: with "Technical details" closed, the panel shows no id, hash, media type or origin entry.
  const technical = panel.getByTestId('details-technical');
  await expect(technical).not.toHaveAttribute('open');
  const shown = await panel.evaluate(el => (el as HTMLElement).innerText);
  for (const code of [source.id, source.secondRevision, sha!, old.meta['Media type']!, 'Origin platform', 'north quay']) {
    expect(shown, `not outside "Technical details": ${code}`).not.toContain(code);
  }

  // Open (a native disclosure): size and SHA-256 of the version being read, the media type, the ids, the origin.
  await technical.locator('summary').first().click();
  await expect(technical).toHaveAttribute('open', '');
  await expect(technical.getByTestId('details-size')).toHaveText(`${lines} lines · ${bytes} bytes`);
  expect(await technical.getByTestId('details-sha').textContent()).toMatch(new RegExp(`^${sha}[0-9a-f]{48}$`));
  await expect(technical.getByTestId('details-media-type')).toHaveText(old.meta['Media type']!);
  await expect(technical).toContainText(source.id);
  await expect(technical).toContainText(source.secondRevision);
  const origins = Object.entries(old.meta).filter(([name]) => name.startsWith('Origin '));
  expect(origins.map(([name]) => name)).toEqual(expect.arrayContaining(['Origin checkedBy', 'Origin fileName', 'Origin pages', 'Origin platform']));
  for (const [name, value] of origins) {
    const entry = technical.locator(`[data-testid="details-origin"][data-origin="${name.replace(/^Origin /, '')}"]`);
    await expect(entry.locator('dt')).toHaveText(name);
    await expect(entry.locator('dd')).toHaveText(value);
  }
  await expect(technical.getByTestId('details-origin')).toHaveCount(origins.length);

  // A version opens the Reader at that version, the panel still open; its size and hash are that version's.
  await versions.nth(1).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?revision=${source.firstRevision}&panel=details$`));
  // Reading an earlier version, the versions fold starts open.
  await expect(panel.getByTestId('details-versions-fold')).toHaveAttribute('open', '');
  await expect(page.getByTestId('reader-summary')).toContainText('Version 1 (an earlier version)');
  await expect(page.getByTestId('reading-text')).toContainText('The night shift hands over at six.');
  await expect(panel.getByTestId('details-version').nth(1).getByRole('link')).toHaveAttribute('aria-current', 'true');
  await expect(panel.getByTestId('details-version').nth(0).getByRole('link')).not.toHaveAttribute('aria-current', 'true');
  const firstVersion = await (await request.get(`${api}/v1/sources/${source.id}/revisions/${source.firstRevision}`)).json();
  await panel.getByTestId('details-technical').locator('summary').first().click();
  await expect(panel.getByTestId('details-sha')).toHaveText(firstVersion.contentSha256);
  await expect(panel.getByTestId('details-size')).toHaveText(`${firstVersion.lineCount} lines · ${firstVersion.byteLength} bytes`);
  // And the details page agrees about that version too.
  await page.goto(`/sources/${source.id}?revision=${source.firstRevision}`);
  await expect(page.locator('p.hint.mono').first()).toContainText(`${firstVersion.lineCount} lines · ${firstVersion.byteLength} bytes · sha256 ${firstVersion.contentSha256.slice(0, 16)}…`);

  // Back in the Reader: the newest version again, then the panel's "Marks"; Details leaves nothing behind.
  await page.goto(`/sources/${source.id}/read?revision=${source.firstRevision}&panel=details`);
  await panel.getByTestId('details-version').nth(0).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details$`));
  await expect(panel.getByTestId('details-manage'), 'no way out to a page of its own: everything is here').toHaveCount(0);
  await page.getByTestId('panel-parts').getByRole('link', { name: /^Marks/ }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=marks#reader-panel$`));
  await expect(page.getByTestId('reader-details')).toHaveCount(0);
  await expect(page.getByTestId('marks')).toBeVisible();
});

test('a source with one version, not archived: the panel says so without asking for more', async ({ page, request }) => {
  const content = `One version ${runId}\n\nNothing was ever changed here.\n`;
  const source = await post(request, '/v1/sources', { title: `One version ${runId}`, kind: 'paste', content });
  // `?details=1`, the address of the groundwork, still opens it.
  await page.goto(`/sources/${source.id}/read?details=1`);
  const panel = page.getByTestId('reader-details');
  await expect(panel.getByTestId('details-kind')).toHaveText('Pasted');
  await expect(panel.getByTestId('details-archived')).toHaveCount(0);
  await expect(panel.getByTestId('details-from')).toHaveText('Pasted in');
  await expect(panel.getByTestId('details-format')).toHaveText('Plain text');
  await expect(panel.getByTestId('details-records')).toHaveText('0');
  await expect(panel.getByTestId('details-waiting')).toHaveCount(0);
  await expect(panel.getByTestId('details-version')).toHaveCount(1);
  await panel.getByTestId('details-versions-fold').locator('summary').first().click();
  await expect(panel.getByTestId('details-version').getByRole('link')).toHaveText('Version 1 (newest)');
  await expect(panel.getByTestId('details-origin')).toHaveCount(0);
  // With a mark open, Details keeps the mark in the address, and "This passage" shows it again.
  const at = content.indexOf('Nothing was ever changed here.');
  const record = await post(request, '/v1/records', {
    kind: 'fact', title: `Never changed (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: at, endChar: at + 'Nothing was ever changed here.'.length }],
  });
  await page.goto(`/sources/${source.id}/read?mark=${record.evidence[0].id}`);
  await page.getByTestId('reader-details-open').click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?mark=${record.evidence[0].id}&panel=details#reader-panel$`));
  await expect(panel.getByTestId('details-records')).toHaveText('1');
  await expect(page.getByTestId('mark-card')).toHaveCount(0);
  await page.getByTestId('panel-parts').getByRole('link', { name: 'This passage' }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?mark=${record.evidence[0].id}&panel=passage#reader-panel$`));
  await expect(page.getByTestId('mark-card')).toBeVisible();
});

const SIZES = [
  { name: 'phone', viewport: { width: 390, height: 844 }, beside: false },
  { name: 'tablet', viewport: { width: 768, height: 1024 }, beside: false },
  { name: 'desktop', viewport: { width: 1440, height: 900 }, beside: true },
];

for (const size of SIZES) {
  test.describe(`${size.name}, ${size.viewport.width} px`, () => {
    test.use({ viewport: size.viewport, hasTouch: size.name !== 'desktop' });

    test(`the panel is ${size.beside ? 'beside the text' : size.name === 'phone' ? 'a sheet at the bottom' : 'a sheet at the side'}; axe, the layout, focus and targets hold with it open`, async ({ page, request }, testInfo) => {
      const source = await seedSource(request);
      await archive(request, source.id);
      await page.goto(`/sources/${source.id}/read`);
      await page.getByTestId('reader-details-open').click();
      const panel = page.getByTestId('reader-details');
      await expect(panel).toBeInViewport();
      const text = (await page.getByTestId('reading-text').boundingBox())!;
      const sheet = page.getByTestId('reader-panel');
      const box = (await sheet.boundingBox())!;
      const position = await sheet.evaluate(el => getComputedStyle(el).position);
      if (size.beside) {
        expect(position, 'part of the page').not.toBe('fixed');
        expect(box.x, 'beside the text').toBeGreaterThanOrEqual(text.x + text.width);
      } else {
        expect(position, 'a sheet over the page').toBe('fixed');
        await expect(page.getByTestId('panel-close'), 'a sheet closes by a link').toBeVisible();
        if (size.name === 'phone') {
          expect(box.width, 'as wide as the screen').toBeGreaterThan(size.viewport.width - 2);
          expect(box.y, 'in the lower part of the screen').toBeGreaterThan(size.viewport.height * 0.3);
        } else {
          expect(box.x, 'at the right').toBeGreaterThan(size.viewport.width / 2);
          expect(box.x + box.width, 'to the right edge').toBeGreaterThan(size.viewport.width - 2);
          expect(text.x + text.width, 'the text beside it, not under it').toBeLessThanOrEqual(box.x + 1);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true);
      // Nothing under 12 px; every link and summary in the panel at least 44 px tall.
      const small = await panel.evaluate(el =>
        [...el.querySelectorAll<HTMLElement>('*')].filter(n => n.childNodes.length && [...n.childNodes].some(c => c.nodeType === 3 && c.textContent!.trim()) && parseFloat(getComputedStyle(n).fontSize) < 12).map(n => n.textContent),
      );
      expect(small, 'no text under 12 px').toEqual([]);
      const short = await panel.evaluate(el =>
        [...el.querySelectorAll<HTMLElement>('a.button, summary, button')].filter(n => n.getBoundingClientRect().height > 0 && n.getBoundingClientRect().height < 44).map(n => n.textContent),
      );
      expect(short, 'every control in the panel is at least 44 px tall').toEqual([]);

      // Closed and with "Technical details" open: axe, the layout rules, the focus ring and the target sizes. Measured
      // from the top of the page, as every page is.
      for (const state of ['closed', 'open'] as const) {
        if (state === 'open') await panel.getByTestId('details-technical').locator('summary').first().click();
        await page.evaluate(() => window.scrollTo(0, 0));
        const what = `the Reader with the details panel, technical details ${state} (${size.name})`;
        await expectNoSeriousAxeFindings(page, what, testInfo);
        await expectSoundLayout(page, what);
        expect((await focusFaults(page)).faults, `${what}: focus shown and not hidden (2.4.7, 2.4.11)`).toEqual([]);
        expect((await targetFaults(page)).faults, `${what}: target size (2.5.8)`).toEqual([]);
      }
    });

    test(`the Reader at a passage: axe, the layout, focus and targets hold (${size.name})`, async ({ page }, testInfo) => {
      const seed = await screenSeed();
      const [start, end] = seed.decisionSelect.split('-');
      await page.goto(`/sources/${seed.sourceId}/read?start=${start}&end=${end}&details=1#span`);
      await expect(page.locator('#span')).toBeInViewport();
      await expect(page.getByTestId('reader-details')).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 0));
      const what = `the Reader at a passage with the details panel (${size.name})`;
      await expectNoSeriousAxeFindings(page, what, testInfo);
      await expectSoundLayout(page, what);
      expect((await focusFaults(page)).faults, `${what}: focus shown and not hidden`).toEqual([]);
      expect((await targetFaults(page)).faults, `${what}: target size`).toEqual([]);
    });
  });
}

test('dark theme: axe holds on the Reader at a passage with the panel open', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const seed = await screenSeed();
  const [start, end] = seed.decisionSelect.split('-');
  await page.goto(`/sources/${seed.sourceId}/read?start=${Number(start) - 7}&end=${Number(end) + 30}&details=1#span`);
  await expect(page.locator('#span')).toBeVisible();
  await page.getByTestId('details-technical').locator('summary').first().click();
  await expectNoSeriousAxeFindings(page, 'the Reader at a passage with the details panel, dark', testInfo);
});

for (const size of SIZES.filter(s => s.name !== 'tablet')) {
  test(`keyboard only (${size.name}): open the panel, walk its links, open "Technical details", close it`, async ({ page, request }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size.viewport);
    const source = await seedSource(request);
    await page.goto(`/sources/${source.id}/read`);
    await tabTo(page, '[data-testid="reader-details-open"]');
    await expectFocus(page, '[data-testid="reader-details-open"]', 'Details');
    await page.keyboard.press('Enter');
    await page.waitForURL(/panel=details#reader-panel$/);
    const panel = page.getByTestId('reader-details');
    await expect(panel).toBeInViewport();
    // The link's anchor is the panel: the next Tab goes into it (its parts first), not back to the top of the page.
    await page.keyboard.press('Tab');
    await expectFocus(page, '[data-testid="panel-parts"] a', 'the parts of the panel');
    await tabTo(page, '[data-testid="details-technical"] > summary', { max: 40 });
    await expectFocus(page, '[data-testid="details-technical"] > summary', 'Technical details');
    await page.keyboard.press('Enter');
    await expect(panel.getByTestId('details-technical')).toHaveAttribute('open', '');
    await expect(panel.getByTestId('details-sha')).toBeVisible();
    // Escape closes the panel: on a desktop it turns back to the marks, on a phone the sheet goes.
    await page.keyboard.press('Escape');
    await page.waitForURL(new RegExp(`/sources/${source.id}/read$`));
    await expect(page.getByTestId('reader-details')).toHaveCount(0);
  });
}

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the panel opens by its link, scrolled to; "Technical details" opens; a version is a plain link', async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const source = await seedSource(request);
    await page.goto(`/sources/${source.id}/read`);
    await page.getByTestId('reader-details-open').click();
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details#reader-panel$`));
    await expect(page.locator('[hidden][id^="S:"]'), 'nothing waits for a script').toHaveCount(0);
    const panel = page.getByTestId('reader-details');
    await expect(panel).toBeVisible();
    const box = (await panel.boundingBox())!;
    expect(box.y, 'the browser scrolled to the panel').toBeGreaterThanOrEqual(0);
    expect(box.y).toBeLessThan(844);
    await expect(panel.getByTestId('details-version')).toHaveCount(2);
    const technical = panel.getByTestId('details-technical');
    await expect(technical.getByTestId('details-sha')).toBeHidden();
    await technical.locator('summary').first().click();
    await expect(technical).toHaveAttribute('open', '');
    await expect(technical.getByTestId('details-sha')).toBeVisible();
    await panel.getByTestId('details-versions-fold').locator('summary').first().click();
    await panel.getByTestId('details-version').nth(1).getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?revision=${source.firstRevision}&panel=details$`));
    await expect(page.getByTestId('reader-summary')).toContainText('Version 1 (an earlier version)');
    await page.getByTestId('panel-close').click();
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?revision=${source.firstRevision}$`));
    await expect(page.getByTestId('reader-details')).toHaveCount(0);
  });
});
