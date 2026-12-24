import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// People (ADR-0016 slice 1) under local-owner, the adapter the main suite runs: the owner reaches the page from the
// menu and is listed, and an invitation is refused in words, because invitations need POII's own sign-in. The whole
// journey (invite, join, refuse a used link, remove) runs under local-signin in people.signin.spec.ts.

test('People: from the menu, the owner listed, invitations explained as needing sign-in', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/home');
  const nav = await openPersonMenu(page); // People is under the person's name
  await nav.getByTestId('nav-people').click();
  await expect(page).toHaveURL(/\/settings\/people$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('People');
  await expect(nav.getByTestId('nav-people')).toHaveAttribute('aria-current', 'page');

  const owner = page.getByTestId('member-list').locator('li[data-actor-id]').first();
  await expect(owner.locator('[data-testid="member-role"][data-code="owner"]')).toHaveText('Owner');
  // The owner cannot be removed, and nobody else can join here.
  await expect(page.getByTestId('member-remove')).toHaveCount(0);
  await expect(page.getByTestId('invitations')).toContainText('None.');

  // A viewer is the default; the owner's words say what each role may do.
  await expect(page.getByTestId('invite-form').getByRole('radio', { name: /Viewer/ })).toBeChecked();
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  await expect(page.getByTestId('problem')).toContainText('Invitations need POII’s own sign-in');
  await expect(page.getByTestId('invitation-link')).toHaveCount(0);
});

test('an invitation link under local-owner: refused in words, no menu, only POII’s origin as a referrer', async ({ page }) => {
  const response = await page.goto(`/invitations/poii_inv_${'S'.repeat(43)}`);
  expect(response?.headers()['referrer-policy']).toBe('strict-origin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This POII does not take invitations');
  await expect(page.getByTestId('invitation-refused')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'strict-origin');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  // Not even shaped like a link: refused without asking the API.
  await page.goto('/invitations/not-a-link');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This link does not work');
});
