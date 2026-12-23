import { randomBytes } from 'node:crypto';
import { openPersonMenu } from './menu';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Team admin (ADR-0016 Amendment 1, part B) in a browser with POII_TEAM_ADMIN_ENABLED=true: the owner makes a person an
// admin, the admin finds the page and cannot touch admins, and the owner signs them out. The API's own rules:
// apps/api/test/team-admin.api.test.ts.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const joiner = { name: `Ada Admin ${runId}`, login: `ada_${runId}`, password: randomBytes(18).toString('base64url') };

test('the owner makes an admin, who runs the team, and signs them out', async ({ page, browser }, info) => {
  test.skip(process.env.POII_TEAM_ADMIN_ENABLED !== 'true', 'needs POII_TEAM_ADMIN_ENABLED=true for this run');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/signin');
  await page.locator('#signin-login').fill(login);
  await page.locator('#signin-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached();
  await page.goto('/settings/people');
  await page.getByTestId('invite-form').getByRole('radio', { name: /^Approver/ }).check();
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const other = await context.newPage();
  await other.goto(link);
  await other.locator('#join-name').fill(joiner.name);
  await other.locator('#join-login').fill(joiner.login);
  await other.locator('#join-password').fill(joiner.password);
  await other.locator('#join-again').fill(joiner.password);
  await other.getByRole('button', { name: 'Join POII', exact: true }).click();
  await expect(other.getByTestId('sign-out')).toBeAttached();

  await (await openPersonMenu(page)).getByTestId('nav-team').click();
  await expect(page).toHaveURL(/\/settings\/team$/);
  const row = page.getByTestId('team-list').locator('tr').filter({ hasText: joiner.name });
  await expect(row).toContainText('Signed in on 1 browser');
  await row.getByText('Change…').click();
  await row.getByLabel('New role').selectOption('admin');
  await expectNoSeriousAxeFindings(page, 'Team admin', info);
  await row.getByRole('button', { name: 'Change the role' }).click();
  await expect(row.locator('td[data-code="admin"]')).toHaveText('Admin');

  await other.goto('/settings/team');
  await expect(other.getByTestId('team-list')).toBeVisible();
  await expect(other.getByTestId('team-change'), 'an admin changes neither the owner nor an admin').toHaveCount(0);
  await (await openPersonMenu(other)).getByTestId('nav-audit').click();
  await expect(other.getByTestId('audit-list')).toBeVisible();

  await page.reload();
  await row.getByText('Change…').click();
  await row.getByRole('button', { name: 'Sign out everywhere' }).click();
  await expect(row).toContainText('Not signed in');
  await other.goto('/home');
  await expect(other).toHaveURL(/\/signin/);
  await context.close();

  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/settings/team');
  await expectSoundLayout(page, 'Team admin at 320 px');
});
