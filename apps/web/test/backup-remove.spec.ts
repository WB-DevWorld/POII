import { expect, test } from './security-guard';

// Backups made from the Backup page would pile up in storage (ADR-0015 §8). A person removes one file after a plain
// question; the record that the backup was made stays, saying when the file was removed. Without JavaScript too.
test('a backup file is removed after a plain question, and the record that it was made stays', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/backup');
  await page.getByRole('button', { name: 'Make a backup', exact: true }).click();
  await page.waitForURL(/\/backup\?job=[0-9a-f-]{36}$/);
  const job = page.getByTestId('backup-job');
  await expect(job).toHaveAttribute('data-status', 'succeeded', { timeout: 60_000 });
  const backupId = await job.getAttribute('data-backup-id');
  const row = page.locator(`[data-testid="backup-list"] [data-testid="backup-row"][data-backup-id="${backupId}"]`);
  await expect(row.getByTestId('download-backup')).toBeVisible();

  // The question first: nothing is removed by the link alone.
  await row.getByTestId('remove-backup').click();
  await expect(page).toHaveURL(new RegExp(`/backup\\?remove=${backupId}`));
  const confirm = page.getByTestId('remove-backup-confirm');
  await expect(confirm).toContainText('This cannot be undone');
  await confirm.getByRole('link', { name: 'Keep it' }).click();
  await expect(page.getByTestId('remove-backup-confirm')).toHaveCount(0);
  await expect(row.getByTestId('download-backup')).toBeVisible();

  await row.getByTestId('remove-backup').click();
  await page.getByTestId('remove-backup-form').getByRole('button', { name: 'Remove the file' }).click();
  await expect(page.getByTestId('backup-file-removed')).toBeVisible();
  await expect(row.getByTestId('backup-file-gone')).toContainText('File removed');
  await expect(row.getByTestId('download-backup')).toHaveCount(0);
  // The file is gone from the server, too.
  expect((await page.request.get(`/backup/files/${backupId}`)).status()).toBe(404);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('the question and the removal work without JavaScript', async ({ page, browser, baseURL }) => {
    test.setTimeout(120_000);
    // The backup is made in a browser with JavaScript (its progress is followed by a script); the removal is not.
    const withScripts = await browser.newContext({ baseURL, javaScriptEnabled: true });
    const maker = await withScripts.newPage();
    await maker.goto('/backup');
    await maker.getByRole('button', { name: 'Make a backup', exact: true }).click();
    await maker.waitForURL(/\/backup\?job=[0-9a-f-]{36}$/);
    const job = maker.getByTestId('backup-job');
    await expect(job).toHaveAttribute('data-status', 'succeeded', { timeout: 60_000 });
    const id = await job.getAttribute('data-backup-id');
    await withScripts.close();

    await page.goto('/backup');
    const row = page.locator(`[data-testid="backup-list"] [data-testid="backup-row"][data-backup-id="${id}"]`);
    await row.getByTestId('remove-backup').click();
    await page.getByTestId('remove-backup-form').getByRole('button', { name: 'Remove the file' }).click();
    await expect(page.getByTestId('backup-file-removed')).toBeVisible();
    await expect(row.getByTestId('backup-file-gone')).toBeVisible();
  });
});
