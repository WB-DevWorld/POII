import { readFile } from 'node:fs/promises';
import { openPersonMenu } from './menu';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// The audit log (ADR-0016 §4) in a browser with POII_AUDIT_LOG_ENABLED=true: found in the menu, narrowed without
// script, downloaded, and the download noted. The API's own rules: apps/api/test/audit-log.api.test.ts.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';

test('the owner reads, narrows and downloads the audit log', async ({ page }, info) => {
  test.skip(process.env.POII_AUDIT_LOG_ENABLED !== 'true', 'needs POII_AUDIT_LOG_ENABLED=true for this run');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/signin');
  await page.locator('#signin-login').fill(login);
  await page.locator('#signin-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached();
  await (await openPersonMenu(page)).getByTestId('nav-audit').click();
  await expect(page).toHaveURL(/\/settings\/audit$/);
  await expect(page.getByTestId('audit-list').locator('td[data-code="auth.signed_in"]').first()).toHaveText('Signed in');
  await expectNoSeriousAxeFindings(page, 'The audit log', info);

  await page.getByLabel('About').selectOption('access');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page).toHaveURL(/area=access/);
  await expect(page.getByTestId('audit-list').locator('td[data-code="auth.signed_in"]').first()).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'for a spreadsheet (CSV)' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^poii-audit-log-\d{4}-\d\d-\d\d\.csv$/);
  const csv = await readFile(await download.path(), 'utf8');
  expect(csv).toContain('"auth.signed_in"');
  await page.goto('/settings/audit?area=out');
  await expect(page.getByTestId('audit-list').locator('td[data-code="audit.exported"]').first()).toHaveText('Audit log exported');

  await page.setViewportSize({ width: 320, height: 568 });
  await expectSoundLayout(page, 'The audit log at 320 px');
});
