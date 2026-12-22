import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expectNoSeriousAxeFindings } from './screens';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// AI spending (ADR-0015 §11) under local-signin, with the real built API and web app: the owner changes a limit with
// the password entered again; a wrong password and too many tries are refused in plain words, and the password is never
// put back into the page; an approver reads the figures and gets no form. Selected by POII_E2E_IDENTITY=local-signin
// with signin.spec.ts (playwright.config.ts: files ending signin.spec.ts). The API's own rules: apps/api/test/ai.caps.api.test.ts.
//
// One test on purpose: the steps share the owner's session. It makes one sign-in attempt (the owner's); joining signs
// the new person in without one. The API allows three sign-in attempts from one address until 10 s pass without one,
// and the other sign-in specs make three together, so this test ends at least 10.5 s after its own sign-in.
// Wrong passwords for a limit count in fixed windows of 10 s from the first one (apps/api/src/modules/ai/ai-caps.service.ts),
// so the step that runs into the limit first waits until the earlier wrong passwords' window has ended.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const approver = { name: `Ada Approver ${runId}`, login: `ada_${runId}`, password: randomBytes(18).toString('base64url') };
const SIGN_IN_QUIET_MS = 10_500;
const ATTEMPT_WINDOW_MS = 10_500;

const limitRow = (page: Page, provider: string, period: string) =>
  page.locator(`[data-testid="ai-caps-provider"][data-provider="${provider}"] tr[data-period="${period}"]`);

/**
 * Fills the change form, sends it and waits for the answer: the password field is emptied after every answer (with
 * JavaScript by the form, without it by the page drawn again), so an empty field means the answer is on the page.
 */
async function change(page: Page, amount: string, secret: string) {
  const form = page.getByTestId('cap-change-form');
  await form.getByLabel('Provider').selectOption('anthropic');
  await form.getByRole('radio', { name: 'For each day (UTC)' }).check();
  await form.getByLabel('New limit in US dollars').fill(amount);
  await form.getByLabel('Your password').fill(secret);
  await form.getByRole('button', { name: 'Change the limit', exact: true }).click();
  await expect(page.getByTestId('cap-change-form').getByLabel('Your password')).toHaveValue('');
  await expect(page.getByTestId('cap-change-form')).not.toHaveAttribute('aria-busy', 'true');
}

test('AI spending: the owner changes a limit with the password; refusals in plain words; an approver reads without a form', async ({ page, browser }) => {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  const wrong = `not the owner password ${runId}`;
  let signedInAt = 0;
  let lastWrongAt = 0;

  await test.step('the owner signs in and opens AI spending from the menu: the form is there', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/signin');
    await page.locator('#signin-login').fill(login);
    await page.locator('#signin-password').fill(password);
    signedInAt = Date.now();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
    await (await openPersonMenu(page)).getByRole('link', { name: 'AI spending', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/ai$/);
    await expect(page.getByTestId('cap-change-form')).toBeVisible();
    await expect(page.getByTestId('caps-need-signin')).toHaveCount(0);
    await expect(limitRow(page, 'anthropic', 'daily').getByTestId('cap-limit').locator('[data-code]')).toHaveAttribute('data-code', 'setting');
    await expectNoSeriousAxeFindings(page, 'AI spending with the owner’s form');
  });

  await test.step('the right password changes the limit, and the page shows who set it', async () => {
    await change(page, '5', password);
    await expect(page.getByTestId('action-message')).toHaveText('The Anthropic daily limit is now $5.00.');
    await expect(page.getByLabel('Your password')).toHaveValue('');
    const limit = limitRow(page, 'anthropic', 'daily').getByTestId('cap-limit');
    await expect(limit).toContainText('$5.00');
    await expect(limit.locator('[data-code]')).toHaveAttribute('data-code', 'stored');
    await expect(limit).toContainText('set by');
  });

  await test.step('a wrong password is refused in plain words, nothing changes, and the field is emptied', async () => {
    await change(page, '7', wrong);
    lastWrongAt = Date.now();
    const problem = page.getByTestId('cap-change').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'wrong_password');
    await expect(problem).toContainText('That is not your password, so the limit was not changed.');
    await expect(page.getByLabel('Your password')).toHaveValue('');
    await expect(page.getByLabel('New limit in US dollars')).toHaveValue('7');
    await expect(limitRow(page, 'anthropic', 'daily').getByTestId('cap-limit')).toContainText('$5.00');
    expect(await page.content()).not.toContain(wrong);
  });

  await test.step('without JavaScript the form works the same, and the answer never carries the password back', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    await context.addCookies(await page.context().cookies());
    const plain = await context.newPage();
    await plain.goto(new URL('/settings/ai', page.url()).href);
    await change(plain, '7', wrong);
    lastWrongAt = Date.now();
    await expect(plain.getByTestId('cap-change').getByTestId('problem')).toHaveAttribute('data-code', 'wrong_password');
    await expect(plain.getByLabel('Your password')).toHaveValue('');
    expect(await plain.content(), 'the page sent back holds no trace of the password').not.toContain(wrong);
    await context.close();
  });

  await test.step('after three wrong passwords even the right one waits, and the page says how long', async () => {
    const quiet = lastWrongAt + ATTEMPT_WINDOW_MS - Date.now();
    if (quiet > 0) await page.waitForTimeout(quiet);
    const problem = page.getByTestId('cap-change').getByTestId('problem');
    for (let i = 1; i <= 3; i++) {
      await change(page, '7', `${wrong} ${i}`);
      await expect(problem).toHaveAttribute('data-code', 'wrong_password');
      await expect(page.getByLabel('Your password')).toHaveValue('');
    }
    await change(page, '7', password);
    await expect(problem).toHaveAttribute('data-code', 'rate_limited');
    await expect(problem).toContainText(/Too many wrong passwords in a short time, so the limit was not changed\. Wait \d+ seconds?, then try again\./);
    await expect(limitRow(page, 'anthropic', 'daily').getByTestId('cap-limit')).toContainText('$5.00');
  });

  await test.step('an approver reads the limits and what was spent, with no form and no menu item', async () => {
    await page.goto('/settings/people');
    await page.getByTestId('invite-form').getByRole('radio', { name: /^Approver/ }).check();
    await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
    const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.setViewportSize({ width: 1440, height: 900 });
    await other.goto(link);
    await other.locator('#join-name').fill(approver.name);
    await other.locator('#join-login').fill(approver.login);
    await other.locator('#join-password').fill(approver.password);
    await other.locator('#join-again').fill(approver.password);
    await other.getByRole('button', { name: 'Join POII', exact: true }).click();
    await expect(other).toHaveURL(/\/home\?notice=joined$/);
    await expect(other.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'AI spending', exact: true })).toHaveCount(0);
    await other.goto(new URL('/settings/ai', link).href);
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('AI spending');
    await expect(limitRow(other, 'anthropic', 'daily').getByTestId('cap-limit')).toContainText('$5.00');
    await expect(limitRow(other, 'openai', 'monthly').getByTestId('cap-left')).toContainText('$');
    await expect(other.getByTestId('caps-owner-only')).toHaveText('Only the owner changes the limits.');
    await expect(other.getByTestId('cap-change-form')).toHaveCount(0);
    await expect(other.locator('input[type="password"]')).toHaveCount(0);
    await context.close();
  });

  // Leave the sign-in limiter quiet for the next spec (see the top of this file).
  const quiet = signedInAt + SIGN_IN_QUIET_MS - Date.now();
  if (quiet > 0) await page.waitForTimeout(quiet);
});
