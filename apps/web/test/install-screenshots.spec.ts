// Makes the install screenshots that the manifest lists (ADR-0015 §10), from POII's own made-up sample conversation
// (lib/sample.ts) on a clean install, never from real data. Skipped unless POII_INSTALL_SCREENSHOTS=1. Run it like
// any browser spec (it needs the builds and DATABASE_URL) after a change that alters these screens, and commit what
// it writes:
//
//   POII_INSTALL_SCREENSHOTS=1 pnpm exec playwright test test/install-screenshots.spec.ts
//
// public/icons/screenshot-wide.png    1280 × 800: reading the sample, its decision confirmed and its open question marked.
// public/icons/screenshot-narrow.png   412 × 915: the same conversation on a phone, with the decision's card open.
//
// The clean install's owner is "Sample owner" whatever POII_OWNER_DISPLAY_NAME says, and the run fails if the
// configured name shows on either page. Files under public/icons/ are outside the request proxy (src/proxy.ts),
// so the browser loads them without a session.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { decodePng, encodePng } from '../scripts/png';
import { SAMPLE_QUESTION } from '../src/lib/sample';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expect, test } from './security-guard';

const SAMPLE_OWNER = 'Sample owner';
const iconsDir = join(__dirname, '..', 'public', 'icons');
let clean: CleanInstall | undefined;

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

/** Opens `url` in a fresh page of that size (no pointer has moved, so nothing shows a hover) and saves the screen. */
async function shoot(browser: Browser, url: string, size: { width: number; height: number }, file: string, ready: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await ready(page);
    const configured = process.env.POII_OWNER_DISPLAY_NAME?.trim();
    if (configured && configured !== 'Owner' && configured !== SAMPLE_OWNER) {
      // A boolean, so a failure never prints the name.
      expect((await page.content()).includes(configured), `${file}: the configured owner name must not be on the page`).toBe(false);
    }
    const shot = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    writeFileSync(join(iconsDir, file), encodePng(decodePng(shot)));
  } finally {
    await context.close();
  }
}

test('install screenshots from the sample conversation on a clean install', async ({ browser }) => {
  test.skip(process.env.POII_INSTALL_SCREENSHOTS !== '1', 'makes the committed install screenshots; set POII_INSTALL_SCREENSHOTS=1 to run');
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  expect(Boolean(databaseUrl), 'needs DATABASE_URL (as the API under test does) to create the clean install').toBe(true);

  const configured = process.env.POII_OWNER_DISPLAY_NAME;
  process.env.POII_OWNER_DISPLAY_NAME = SAMPLE_OWNER;
  try {
    clean = await startCleanInstall(databaseUrl!, `install_shots_${Date.now().toString(36)}`);
  } finally {
    if (configured === undefined) delete process.env.POII_OWNER_DISPLAY_NAME;
    else process.env.POII_OWNER_DISPLAY_NAME = configured;
  }

  // Try the sample, confirm its decision and mark its open question, as a first-time owner would (start-picture.spec.ts).
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${clean.webUrl}/`);
  // The backup sample, from its own button: the pictures show it.
  await page.getByRole('button', { name: 'Another sample: choosing a backup time' }).click();
  await expect(page).toHaveURL(/\/read\?notice=sample/);
  const reading = new URL(page.url());
  reading.search = '';
  await page.getByRole('link', { name: /^Decision, awaiting review: Run the nightly backup at 02:30 UTC$/ }).click();
  await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/notice=confirmed/);
  const mark = new URL(page.url()).searchParams.get('mark');
  expect(mark, 'the decision card names its mark').toBeTruthy();
  await page.getByTestId('mark-close').click();
  await expect(page.getByTestId('reader')).toBeVisible();
  await page.locator('#reading-text').evaluate((root, text) => {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = el.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, SAMPLE_QUESTION);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Open question' }).click();
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);
  await context.close();

  await shoot(browser, reading.toString(), { width: 1280, height: 800 }, 'screenshot-wide.png', async shot => {
    await expect(shot.getByTestId('reader')).toBeVisible();
    await expect(shot.getByTestId('mark-tag')).toHaveCount(2);
  });
  const withCard = new URL(reading);
  withCard.searchParams.set('mark', mark!);
  await shoot(browser, withCard.toString(), { width: 412, height: 915 }, 'screenshot-narrow.png', async shot => {
    await expect(shot.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText('Run the nightly backup at 02:30 UTC');
    await expect(shot.getByTestId('mark-card')).toContainText(SAMPLE_OWNER);
  });
});
