import { randomBytes } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { sessionHeaders } from '../src/lib/session';
import { expectNoSeriousAxeFindings, openScreen } from './screens';
import { expect, test } from './security-guard';

// Changing and resetting a password (ADR-0009 Amendment 1) under local-signin with the real built API and web app,
// selected by POII_E2E_IDENTITY=local-signin like the other sign-in specs. The rules: apps/api/test/password-reset.api.test.ts.
//
// The API allows three sign-ins from one address in 10 s, so this test makes two and ends quiet (as no-script.signin.spec.ts).
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const apiUrl = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
const runId = Date.now().toString(36);
const newSecret = () => randomBytes(18).toString('base64url');
const member = { name: `Paz Password ${runId}`, login: `paz_${runId}`, password: newSecret() };
const SIGN_IN_QUIET_MS = 10_500;

async function signIn(page: Page, who: string, secret: string) {
  await page.goto('/signin');
  await page.locator('#signin-login').fill(who);
  await page.locator('#signin-password').fill(secret);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached();
}

/** A call to the API as the person signed in in `context`, with the headers the web server sends for them. */
async function api<T>(context: BrowserContext, origin: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  // The browser holds the cookie as the web app's answer encoded it; the app reads it decoded once.
  const held = (await context.cookies()).find(c => c.name === 'poii_session')?.value ?? '';
  const reply = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { ...sessionHeaders(decodeURIComponent(held), origin), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  expect(reply.ok, `${method} ${path}: ${reply.status}`).toBe(true);
  return (await reply.json()) as T;
}

test('a member changes their password, then sets a new one with an owner’s link; both work without JavaScript', async ({ page, context, browser, baseURL }, testInfo) => {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  const origin = new URL(baseURL!).origin;
  const plain = await browser.newContext({ javaScriptEnabled: false });
  let signedInAt = 0;
  try {
    await page.goto('/signin');
    await expect(page.getByTestId('forgot-password')).toBeVisible();
    await page.getByRole('link', { name: 'What is POII?', exact: true }).click();
    await expect(page).toHaveURL(/\/about$/);
    await signIn(page, login, password);
    signedInAt = Date.now();
    const invited = await api<{ path: string }>(context, origin, 'POST', '/v1/people/invitations', { role: 'viewer' });
    const p = await plain.newPage();

    await test.step('the member joins', async () => {
      await p.goto(invited.path);
      await p.locator('#join-name').fill(member.name);
      await p.locator('#join-login').fill(member.login);
      await p.locator('#join-password').fill(member.password);
      await p.locator('#join-again').fill(member.password);
      await p.getByRole('button', { name: 'Join POII', exact: true }).click();
      await expect(p.locator('[data-testid="notice"][data-notice="joined"]')).toBeVisible();
    });

    await test.step('changes the password without JavaScript: a wrong current one is refused, then it is changed', async () => {
      const next = newSecret();
      for (const current of ['not the password', member.password]) {
        await p.goto('/account/password');
        await expect(p.getByRole('checkbox', { name: 'Sign out on my other devices' })).toBeChecked();
        await p.locator('#password-current').fill(current);
        await p.locator('#password-new').fill(next);
        await p.locator('#password-again').fill(next);
        await p.getByRole('button', { name: 'Change password', exact: true }).click();
        if (current !== member.password) await expect(p.getByTestId('problem')).toContainText('The current password is not right.');
      }
      await expect(p.getByTestId('notice')).toContainText('Your password is changed.');
      member.password = next;
      await p.goto('/account/password');
      await expect(p.getByTestId('change-password-form')).toBeVisible();
    });

    let link = '';
    await test.step('the owner makes a reset link on People, with their own password; its page sends on only POII’s origin and passes the axe check', async () => {
      const { members } = await api<{ members: { actorId: string; displayName: string; canResetPassword?: boolean }[] }>(context, origin, 'GET', '/v1/people');
      const row = members.find(m => m.displayName === member.name);
      expect(row?.canResetPassword).toBe(true);
      await page.goto('/settings/people');
      const fold = page.locator(`[data-actor-id="${row!.actorId}"]`).getByTestId('member-password-reset');
      await fold.getByText('Reset password…').click();
      await fold.getByLabel('Your password').fill('not the password');
      await fold.getByRole('button', { name: 'Make a reset link', exact: true }).click();
      await expect(fold.getByTestId('problem')).toContainText('The password is not right.');
      await expect(fold.getByLabel('Your password')).toHaveValue('');
      await fold.getByLabel('Your password').fill(password);
      await fold.getByRole('button', { name: 'Make a reset link', exact: true }).click();
      await expect(fold.getByTestId('password-reset-link')).toContainText('It will not be shown again.');
      await expectNoSeriousAxeFindings(page, 'People, a reset link shown', testInfo);
      link = await fold.getByRole('textbox', { name: `Password reset link for ${member.name}` }).inputValue();
      expect(new URL(link).origin).toBe(origin);
      await page.reload();
      await expect(page.getByTestId('password-reset-link')).toHaveCount(0);
      await page.goto('/account');
      await expect(page.getByTestId('change-password-link')).toHaveAttribute('href', '/account/password');
      await expect(page.getByTestId('second-step-link').getByRole('link')).toHaveAttribute('href', '/account/second-step');
      const response = await page.goto(link);
      expect(response?.headers()['referrer-policy']).toBe('strict-origin');
      await expect(page.getByTestId('reset-password-form')).toBeVisible();
      await expectNoSeriousAxeFindings(page, 'Set a new password', testInfo);
      await openScreen(page, '/account/password', 'Change password');
      await expect(page.getByTestId('change-password-form')).toBeVisible();
      await expectNoSeriousAxeFindings(page, 'Change password', testInfo);
    });

    await test.step('the member sets a new password without JavaScript, is signed out, and signs in with it; the link is used up', async () => {
      const next = newSecret();
      await p.goto(link);
      await p.locator('#reset-new').fill(next);
      await p.locator('#reset-again').fill(`${next}x`);
      await p.getByRole('button', { name: 'Set password', exact: true }).click();
      await expect(p.getByTestId('problem')).toContainText('The two new passwords are not the same.');
      await p.locator('#reset-new').fill(next);
      await p.locator('#reset-again').fill(next);
      await p.getByRole('button', { name: 'Set password', exact: true }).click();
      await expect(p).toHaveURL(/\/reset-password\/done$/);
      await expect(p.getByTestId('reset-done')).toBeVisible();
      await p.goto('/account/password');
      await expect(p).toHaveURL(/\/signin/);
      await signIn(p, member.login, next);
      signedInAt = Date.now();
      await p.goto(link);
      await expect(p.getByTestId('reset-refused')).toBeVisible();
    });
  } finally {
    await plain.close();
    const quiet = signedInAt + SIGN_IN_QUIET_MS - Date.now();
    if (signedInAt && quiet > 0) await page.waitForTimeout(quiet);
  }
});
