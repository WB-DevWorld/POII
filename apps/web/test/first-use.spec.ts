import type { Page, TestInfo } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { PLANT_SALE_CHAT, PLANT_SALE_FILE, SATURDAY, SUNDAY } from './first-use-sample';
import { menuLink, WORDS } from './menu';
import { expect, test } from './security-guard';

// The first-use test's five tasks (ADR-0015 step 9, the kit in docs/first-use-test.md), done the way the kit says a
// participant can do them, on a fresh install with the kit's own conversation: at a computer's size and at 360 px on a
// touch screen. This is the acceptance evidence for the first-use fixes; each task's time is attached to the result.
// A person's pass mark is all five within 10 minutes; a script is far quicker, so the limit here only catches a hang.
//   1. Bring in a conversation (Upload a file, the kit's file "Plant sale chat.md").
//   2. Find it again by browsing folders (Files and folders, not search).
//   3. Find a decision in it and confirm it (the Saturday decision in message 3).
//   4. Replace an earlier decision with a later one (the Sunday decision in message 7 replaces it).
//   5. Find the current picture: one decision, the Sunday one, with the line that it replaced the Saturday one.
const runId = Date.now().toString(36);
const PASS_MARK_MS = 10 * 60 * 1000;
/** A send goes to the API and back; a fresh install's first pages, on a busy machine, take longer than five seconds. */
const AFTER_SEND = { timeout: 45_000 };

// Stopped after each test, also when one fails or runs out of time: its servers and its database go with it.
let clean: CleanInstall | undefined;
test.afterEach(async () => {
  await clean?.stop();
  clean = undefined;
});

async function selectText(page: Page, needle: string) {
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
  }, needle);
}

async function noSidewaysScroll(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${where}: no sideways scroll`).toBe(true);
}

async function fiveTasks(page: Page, testInfo: TestInfo, size: string) {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the empty database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `firstuse_${size}_${runId}`);
  const webUrl = clean.webUrl;
  const times: Record<string, number> = {};
  let started = Date.now();
  const done = (task: string) => {
    times[task] = Date.now() - started;
    started = Date.now();
  };
  // A link of the menu, by its words. On the phone the menu is behind its button: the drawer is opened first.
  const follow = async (name: string) => (await menuLink(page, name)).click();
  await page.goto(`${webUrl}/`);
  await expect(page.getByTestId('start-first')).toBeVisible();
  started = Date.now();

  // 1. Bring in the conversation: Start, "Upload a file", the file, "Save source". It opens to be read.
  await page.getByTestId('start-bring').getByRole('link', { name: 'Upload a file' }).click();
  await page.locator('#src-file').setInputFiles({ name: PLANT_SALE_FILE, mimeType: 'text/markdown', buffer: Buffer.from(PLANT_SALE_CHAT) });
  await page.getByRole('button', { name: 'Save source', exact: true }).click();
  // Pressed before the page's scripts have loaded, the form is sent by the browser itself, which keeps the place in the
  // page (#src-file, where "Upload a file" led) through the redirect. The same page opens either way.
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=created-read(#src-file)?$/, AFTER_SEND);
  await expect(page.getByTestId('notice')).toHaveText('Saved. Select a passage to mark a decision.');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PLANT_SALE_FILE);
  await noSidewaysScroll(page, 'after saving');
  done('1 bring in');

  // 2. Find it again through Files and folders, starting from Home.
  await follow(WORDS.home);
  await expect(page).toHaveURL(/\/home$/, AFTER_SEND);
  await follow(WORDS.files);
  await expect(page).toHaveURL(/\/files$/, AFTER_SEND);
  await page.getByTestId('files-list').getByRole('link', { name: PLANT_SALE_FILE, exact: true }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read$/, AFTER_SEND);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(PLANT_SALE_FILE);
  done('2 find again');

  // 3. Mark the Saturday decision and confirm it. With nothing marked yet, every message shows, and so does the hint.
  await expect(page.getByTestId('mark-hint')).toHaveText('To mark a decision, select its words and choose Decision.');
  await expect(page.getByTestId('fold')).toHaveCount(0);
  await noSidewaysScroll(page, 'reading, nothing marked');
  await selectText(page, SATURDAY);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Decision' }).click();
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/, AFTER_SEND);
  await expect(page.getByTestId('mark-hint')).toHaveCount(0);
  // Nothing else counts yet, so there is nothing to replace and no question about it.
  await expect(page.getByTestId('mark-replace')).toHaveCount(0);
  await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/notice=confirmed(&|#|$)/, AFTER_SEND);
  await expect(page.getByTestId('notice')).toHaveText('Confirmed. Your name and the time were recorded with it.');
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
  done('3 confirm');

  // 4. Mark the Sunday decision; the question "Does it replace an earlier decision?" is in its card, before Confirm.
  await page.getByTestId('mark-close').click();
  await expect(page).not.toHaveURL(/mark=/);
  // Messages without marks fold once something is marked; the Sunday message is in one of them.
  for (const fold of await page.getByTestId('fold').all()) await fold.locator('summary').click();
  await selectText(page, SUNDAY);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Decision' }).click();
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/, AFTER_SEND);
  const choice = page.getByTestId('mark-replace');
  await expect(choice.getByRole('heading', { name: 'Does it replace an earlier decision?' })).toBeVisible();
  await noSidewaysScroll(page, 'the replace choice');
  await page.getByTestId('mark-replace-form').getByRole('radio', { name: /Saturday 14 June/ }).check();
  await page.getByTestId('mark-replace-form').getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
  await expect(page).toHaveURL(/notice=confirmed-replacing/, AFTER_SEND);
  await expect(page.getByTestId('mark-card').getByTestId('mark-replaces')).toContainText('Saturday 14 June');
  done('4 replace');

  // 5. The current picture: one decision, the Sunday one, saying it replaced the Saturday one. The mark's card is
  // closed first: on a phone it is a sheet over the lower part of the screen.
  await page.getByTestId('mark-close').click();
  await expect(page).not.toHaveURL(/mark=/);
  await follow('The current picture');
  await expect(page).toHaveURL(/\/picture$/, AFTER_SEND);
  const decided = page.getByTestId('picture-decided').locator('li');
  await expect(decided).toHaveCount(1);
  await expect(decided).toContainText('Sunday 15 June');
  await expect(decided.getByTestId('picture-replaced')).toContainText('Saturday 14 June');
  await noSidewaysScroll(page, 'the current picture');
  done('5 picture');

  const total = Object.values(times).reduce((a, b) => a + b, 0);
  const line = `${size}: ${Object.entries(times).map(([task, ms]) => `${task} ${(ms / 1000).toFixed(1)} s`).join(', ')}; all five ${(total / 1000).toFixed(1)} s`;
  console.log(`FIRST-USE ${line}`);
  await testInfo.attach(`first-use times, ${size}`, { body: JSON.stringify({ size, times, total }, null, 2), contentType: 'application/json' });
  expect(total, 'all five tasks within the pass mark').toBeLessThan(PASS_MARK_MS);
}

test.describe('the first-use test, at a computer', () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  test('the five tasks on a fresh install, with the kit conversation', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await fiveTasks(page, testInfo, 'desktop');
  });
});

test.describe('the first-use test, on a phone', () => {
  test.use({ viewport: { width: 360, height: 760 }, hasTouch: true });
  test('the five tasks on a fresh install, with the kit conversation, at 360 px', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await fiveTasks(page, testInfo, 'phone');
  });
});
