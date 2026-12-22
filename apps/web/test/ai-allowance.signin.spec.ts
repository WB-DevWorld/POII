import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expectNoSeriousAxeFindings } from './screens';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// The approver's own AI allowance (ADR-0022) under local-signin, with the real built API and web app: the owner allows
// an approver AI on People, with the password entered again (with JavaScript and without it), the approver finds their
// own daily limits on AI spending, and the owner takes AI away. Selected by POII_E2E_IDENTITY=local-signin with
// signin.spec.ts (playwright.config.ts: files ending signin.spec.ts). The API's own rules:
// apps/api/test/ai.allowance.api.test.ts. Nothing here sends anything to an AI provider.
//
// One test on purpose: the steps share the owner's session. It makes one sign-in attempt (the owner's); joining signs
// the new person in without one. The API allows three sign-in attempts from one address until 10 s pass without one,
// and the other sign-in specs make three together, so this test ends at least 10.5 s after its own sign-in. One wrong
// password is entered, which counts with the caps page's attempts; the caps spec waits out its own window first.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const approver = { name: `Ava Allowed ${runId}`, login: `ava_${runId}`, password: randomBytes(18).toString('base64url') };
const SIGN_IN_QUIET_MS = 10_500;

const row = (page: Page) => page.getByTestId('member-list').locator('tr[data-actor-id]').filter({ hasText: approver.name });
const fold = (page: Page) => row(page).getByTestId('member-ai-allowance');

/** Opens the fold (a native <details>, also without JavaScript) unless it is open already. */
async function openFold(page: Page) {
  if ((await fold(page).getAttribute('open')) === null) await fold(page).locator('summary').click();
  await expect(fold(page)).toHaveAttribute('open', '');
}

/** Fills the allowance form and sends it; an empty password field means the answer is on the page. */
async function setAllowance(page: Page, limits: { anthropic: string; openai: string }, top: boolean, secret: string, button: string) {
  await openFold(page);
  const form = fold(page).getByTestId('ai-allowance-form');
  await form.getByLabel('Daily limit with Anthropic, in US dollars').fill(limits.anthropic);
  await form.getByLabel('Daily limit with OpenAI, in US dollars').fill(limits.openai);
  await form.getByRole('checkbox', { name: 'May choose Most capable' }).setChecked(top);
  await form.getByLabel('Your password').fill(secret);
  await form.getByRole('button', { name: button, exact: true }).click();
  await expect(fold(page)).toHaveAttribute('open', '');
  await expect(fold(page).getByTestId('ai-allowance-form').getByLabel('Your password')).toHaveValue('');
  await expect(fold(page).getByTestId('ai-allowance-form')).not.toHaveAttribute('aria-busy', 'true');
}

test('AI allowance: the owner allows an approver AI with the password, with and without JavaScript; the approver sees their limits; the owner takes it away', async ({ page, browser }) => {
  // Three browser contexts, three password checks and the quiet wait at the end: more than the default minute on a
  // busy machine.
  test.setTimeout(120_000);
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  const wrong = `not the owner password ${runId}`;
  let signedInAt = 0;

  await test.step('the owner signs in and invites an approver, who joins', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/signin');
    await page.locator('#signin-login').fill(login);
    await page.locator('#signin-password').fill(password);
    signedInAt = Date.now();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
    await page.goto('/settings/people');
    await page.getByTestId('invite-form').getByRole('radio', { name: /^Approver/ }).check();
    await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
    const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();
    const context = await browser.newContext();
    const other = await context.newPage();
    await other.goto(link);
    await other.locator('#join-name').fill(approver.name);
    await other.locator('#join-login').fill(approver.login);
    await other.locator('#join-password').fill(approver.password);
    await other.locator('#join-again').fill(approver.password);
    await other.getByRole('button', { name: 'Join POII', exact: true }).click();
    await expect(other).toHaveURL(/\/home\?notice=joined$/);
    await expect(other.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'AI spending', exact: true })).toHaveCount(0);
    await context.storageState({ path: test.info().outputPath('approver.json') });
    await context.close();
  });

  await test.step('People shows the approver with "No AI"; the form fills in USD 1.00 a day for each provider', async () => {
    await page.goto('/settings/people');
    const line = row(page).getByTestId('member-ai');
    await expect(line).toHaveText('No AI');
    await expect(line).toHaveAttribute('data-code', 'off');
    await openFold(page);
    const form = fold(page).getByTestId('ai-allowance-form');
    await expect(form.getByLabel('Daily limit with Anthropic, in US dollars')).toHaveValue('1.00');
    await expect(form.getByLabel('Daily limit with OpenAI, in US dollars')).toHaveValue('1.00');
    await expect(form.getByRole('checkbox', { name: 'May choose Most capable' })).not.toBeChecked();
    await expect(form.getByRole('button', { name: 'Allow AI', exact: true })).toBeVisible();
    await expect(fold(page).getByTestId('ai-allowance-remove')).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'People with the AI allowance form open');
  });

  await test.step('a wrong password is refused in plain words and nothing changes', async () => {
    await setAllowance(page, { anthropic: '2.50', openai: '1' }, true, wrong, 'Allow AI');
    const problem = fold(page).getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'wrong_password');
    await expect(problem).toContainText('That is not your password, so nothing was changed.');
    // ADR-0023 §6: the code is not in the sentence; it sits under "Technical details", closed until opened.
    const technical = problem.getByTestId('problem-details');
    await expect(technical.locator('summary')).toHaveText('Technical details');
    await expect(technical).not.toHaveAttribute('open', /.*/);
    await expect(technical.locator('dd').first()).toBeHidden();
    await expect(technical.locator('dd').first()).toHaveText('wrong_password');
    await expect(fold(page).getByLabel('Daily limit with Anthropic, in US dollars')).toHaveValue('2.50');
    await expect(row(page).getByTestId('member-ai')).toHaveText('No AI');
    expect(await page.content()).not.toContain(wrong);
  });

  await test.step('the right password allows AI: the row shows the limits and Most capable', async () => {
    await setAllowance(page, { anthropic: '2.50', openai: '1' }, true, password, 'Allow AI');
    await expect(fold(page).getByTestId('action-message')).toHaveText(
      'AI is allowed: Anthropic $2.50 a day, OpenAI $1.00 a day; Most capable allowed. It applies from their next AI call.',
    );
    const line = row(page).getByTestId('member-ai');
    await expect(line).toHaveAttribute('data-code', 'on');
    await expect(line).toContainText('AI allowed: Anthropic $2.50 a day');
    await expect(line).toContainText('Most capable allowed');
    await expect(fold(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
    await expect(fold(page).getByTestId('ai-allowance-remove')).toBeVisible();
    expect(await page.content()).not.toContain(password);
  });

  await test.step('without JavaScript the owner changes it the same way, and the answer is shown in the fold', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    await context.addCookies(await page.context().cookies());
    const plain = await context.newPage();
    await plain.goto(new URL('/settings/people', page.url()).href);
    await expect(fold(plain)).not.toHaveAttribute('open', '');
    await setAllowance(plain, { anthropic: '2.50', openai: '0.50' }, false, password, 'Save');
    await expect(fold(plain).getByTestId('action-message')).toContainText('OpenAI $0.50 a day; Most capable not allowed');
    await expect(row(plain).getByTestId('member-ai')).toContainText('OpenAI $0.50 a day');
    expect(await plain.content(), 'the page sent back holds no trace of the password').not.toContain(password);
    await context.close();
  });

  await test.step('the approver finds AI spending in the menu, with their own daily limits', async () => {
    const context = await browser.newContext({ storageState: test.info().outputPath('approver.json') });
    const other = await context.newPage();
    await other.setViewportSize({ width: 1440, height: 900 });
    await other.goto(new URL('/home', page.url()).href);
    await (await openPersonMenu(other)).getByRole('link', { name: 'AI spending', exact: true }).click();
    await expect(other).toHaveURL(/\/settings\/ai$/);
    const mine = other.getByTestId('my-ai-allowance');
    await expect(mine).toHaveAttribute('data-code', 'on');
    await expect(mine).toContainText('AI allowed');
    await expect(mine).toContainText('Most capable is not allowed');
    await expect(mine.locator('tr[data-provider="anthropic"]').getByTestId('my-ai-limit')).toHaveText('$2.50');
    await expect(mine.locator('tr[data-provider="openai"]').getByTestId('my-ai-limit')).toHaveText('$0.50');
    await expect(mine.locator('tr[data-provider="anthropic"]').getByTestId('my-ai-left')).toHaveText('$2.50');
    await expect(other.getByTestId('cap-change-form')).toHaveCount(0);
    await expect(other.locator('input[type="password"]')).toHaveCount(0);
    await expectNoSeriousAxeFindings(other, 'AI spending with the approver’s own allowance');
    await context.close();
  });

  await test.step('the owner takes AI away without a password; the approver sees "No AI" and loses the menu item', async () => {
    await page.goto('/settings/people');
    await openFold(page);
    await fold(page).getByTestId('ai-allowance-remove').getByRole('button', { name: 'Take AI away', exact: true }).click();
    await expect(fold(page).getByTestId('action-message')).toContainText('AI taken away.');
    await expect(row(page).getByTestId('member-ai')).toHaveText('No AI');
    await expect(fold(page).getByRole('button', { name: 'Allow AI', exact: true })).toBeVisible();
    // The limits are kept for the next time.
    await expect(fold(page).getByLabel('Daily limit with OpenAI, in US dollars')).toHaveValue('0.50');

    const context = await browser.newContext({ storageState: test.info().outputPath('approver.json') });
    const other = await context.newPage();
    await other.goto(new URL('/settings/ai', page.url()).href);
    await expect(other.getByTestId('my-ai-allowance')).toHaveAttribute('data-code', 'off');
    await expect(other.getByTestId('my-ai-allowance')).toContainText('The owner has not allowed you to use AI');
    await expect(other.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'AI spending', exact: true })).toHaveCount(0);
    await context.close();
  });

  // Leave the sign-in limiter quiet for the next spec (see the top of this file).
  const quiet = signedInAt + SIGN_IN_QUIET_MS - Date.now();
  if (quiet > 0) await page.waitForTimeout(quiet);
});
