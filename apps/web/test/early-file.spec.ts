import type { Page } from '@playwright/test';
import { expect, test } from './security-guard';

// On a slow connection a page can be read and used before its script has arrived. A file chosen then stays chosen in
// the browser, but no change event reaches the script, so a picker that only listens for the event ignores the file.
// These tests hold every script back, choose a file, and only then let the scripts through.

const runId = Date.now().toString(36);
const conversations = [
  {
    conversation_id: `early-${runId}`,
    title: `Early choice ${runId}`,
    create_time: 1760000000,
    update_time: 1760000060,
    current_node: 'm1',
    mapping: {
      root: { id: 'root', message: null, parent: null, children: ['m1'] },
      m1: {
        id: 'm1', parent: 'root', children: [],
        message: { id: 'm1', author: { role: 'user' }, create_time: 1760000000, content: { content_type: 'text', parts: ['Keep one region.'] }, metadata: {} },
      },
    },
  },
];
const file = { name: 'conversations.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(conversations)) };

async function openWithScriptsHeld(page: Page, path: string): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/_next\/static\/.*\.js/, async route => {
    await held;
    await route.continue();
  });
  await page.goto(path, { waitUntil: 'commit' });
  return release;
}

test('the export uploader keeps a file chosen before its script arrived', async ({ page }) => {
  const letScriptsIn = await openWithScriptsHeld(page, '/imports/library/new');
  const picker = page.getByLabel('Choose the export, or the files');
  await picker.setInputFiles(file);
  await expect(page.getByTestId('upload-start')).toBeDisabled();
  letScriptsIn();
  await expect(page.getByTestId('upload-files')).toContainText('conversations.json');
  await expect(page.getByTestId('upload-start')).toBeEnabled();
});

test('the conversation import lists a file chosen before its script arrived', async ({ page }) => {
  const letScriptsIn = await openWithScriptsHeld(page, '/imports');
  await page.getByTestId('import-file').setInputFiles(file);
  letScriptsIn();
  await expect(page.getByTestId('import-conversation')).toHaveCount(1);
  await expect(page.getByTestId('import-list')).toContainText(`Early choice ${runId}`);
});

test('the restore form still has a file chosen before its script arrived', async ({ page }) => {
  const letScriptsIn = await openWithScriptsHeld(page, '/backup');
  // An encrypted backup is refused by its name before anything is sent, so this shows the form saw the file.
  await page.locator('#restore-file').setInputFiles({ name: 'early.ndjson.gz.age', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
  letScriptsIn();
  await page.waitForLoadState('load');
  await expect(async () => {
    await page.getByTestId('restore-form').getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByTestId('restore-form')).toContainText('This backup is encrypted.', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
});

test('a source is saved from a file chosen before the script arrived', async ({ page }) => {
  const letScriptsIn = await openWithScriptsHeld(page, '/sources/new');
  await page.locator('#src-file').setInputFiles({ name: `early-${runId}.md`, mimeType: 'text/markdown', buffer: Buffer.from(`# Early ${runId}\n\nWe keep one region.\n`) });
  letScriptsIn();
  await page.waitForLoadState('load');
  await page.getByRole('button', { name: 'Save source', exact: true }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read/, { timeout: 45_000 });
  await expect(page.getByTestId('reading-text')).toContainText('We keep one region.');
});
