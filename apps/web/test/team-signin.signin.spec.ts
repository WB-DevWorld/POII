import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// Team sign-in (ADR-0016 Amendment 1, part C) in a browser. It needs an API with POII_TEAM_SIGNIN_ENABLED=true and an
// AccessLobby that signs the browser in at once: run it with the MOCKED one (apps/api/test/accesslobby-mock.ts), whose
// first sign-in is refused entry and whose next ones are admitted. CI has none, so it is skipped there; the rules are
// tested over HTTP in apps/api/test/team-signin.api.test.ts.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';

test('an invited person joins with AccessLobby: refused entry first, then in, with no password to manage', async ({ page, browser }, info) => {
  test.skip(process.env.POII_TEAM_SIGNIN_ENABLED !== 'true' || !process.env.POII_ACCESSLOBBY_ISSUER, 'needs team sign-in and the mocked AccessLobby');
  await page.goto('/signin');
  await page.locator('#signin-login').fill(login);
  await page.locator('#signin-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached();
  await page.goto('/settings/people');
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const joiner = await context.newPage();
  await joiner.goto(link);
  await expectNoSeriousAxeFindings(joiner, 'Join with AccessLobby', info);
  const form = joiner.getByTestId('join-accesslobby-form');
  await form.getByLabel('Your name').fill('Lobby Joiner');
  await form.getByRole('button', { name: 'Join with AccessLobby' }).click();
  await expect(joiner.getByTestId('accesslobby-problem')).toHaveAttribute('data-code', 'no_access');
  await expect(joiner.getByTestId('accesslobby-join-again')).toBeVisible();

  await joiner.setViewportSize({ width: 320, height: 568 });
  await joiner.goto(link);
  // No menu here (nobody is signed in), so only the width is checked.
  expect(await joiner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'nothing wider than 320 px').toBeLessThanOrEqual(0);
  await form.getByLabel('Your name').fill('Lobby Joiner');
  await form.getByRole('button', { name: 'Join with AccessLobby' }).click();
  await expect(joiner).toHaveURL(/\?notice=joined$/);
  await joiner.goto('/account');
  await expect(joiner.getByText('You joined with AccessLobby and have no POII password')).toBeVisible();
  await expect(joiner.getByTestId('accesslobby-card')).toContainText('Connected to your AccessLobby account');
  await expect(joiner.getByTestId('accesslobby-disconnect')).toHaveCount(0);
  await context.close();
});
