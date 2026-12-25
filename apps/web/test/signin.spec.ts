import type { BrowserContext } from '@playwright/test';
import { expectFocus, tabTo } from './focus';
import { expect, test } from './security-guard';

// Sign-in journey in a browser (ADR-0009), against the real built API and web app under local-signin, the
// adapter staging runs. Selected by POII_E2E_IDENTITY=local-signin (playwright.config.ts); the smoke and AI
// specs keep running under local-owner. The API-level rules are covered by apps/api/test/auth.signin.test.ts.
//
// One test on purpose: the steps share one browser session, and the API allows three sign-in attempts per
// 10 s from one address. This test makes exactly two (one wrong, one right).
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = `${Date.now().toString(36)}`;
const sourceTitle = `Sign-in journey ${runId}`;
const SESSION_COOKIE = 'poii_session';
const SIGNIN_WITH_NEXT = /\/signin\?next=%2Fdecisions$/;

/** The session cookie's flags. The value is never returned, so no assertion message can contain it. */
async function sessionCookie(context: BrowserContext): Promise<{ httpOnly: boolean; sameSite: string } | null> {
  const cookie = (await context.cookies()).find(c => c.name === SESSION_COOKIE);
  return cookie ? { httpOnly: cookie.httpOnly, sameSite: cookie.sameSite } : null;
}

test('sign-in journey: redirect → wrong password → sign in → write → sign out', async ({ page, context }) => {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);

  await test.step('signed out, a protected page redirects to /signin and keeps the target', async () => {
    await page.goto('/decisions');
    await expect(page).toHaveURL(SIGNIN_WITH_NEXT);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
    await expect(page.locator('input[name="next"]')).toHaveValue('/decisions');
    await expect(page.getByTestId('sign-out')).toHaveCount(0);
    expect(await sessionCookie(context)).toBeNull();
    // The redirect depends on who asks: no shared cache (Cloudflare's) may keep it (ADR-0015 §8; caching.spec.ts).
    const redirect = await context.request.get('/decisions', { maxRedirects: 0 });
    expect(redirect.status()).toBe(307);
    expect(redirect.headers()['cache-control']).toBe('private, no-store, max-age=0');
  });

  // Both attempts by keyboard alone (ADR-0015 Targets: the whole journey works by keyboard alone; the rest of the
  // journey is keyboard-journey.spec.ts): Tab to each field, type, Enter sends the form.
  await test.step('a wrong password, typed and sent by keyboard, shows the error and stays signed out', async () => {
    await tabTo(page, '#signin-login', { max: 10 });
    await expectFocus(page, '#signin-login', 'Login');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(login);
    await page.keyboard.press('Tab');
    await expectFocus(page, '#signin-password', 'Password');
    await page.keyboard.type(`not-the-password-${runId}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('problem')).toContainText('That login and password do not match. Check both, and Caps Lock, then try again.');
    await expect(page).toHaveURL(SIGNIN_WITH_NEXT);
    expect(await sessionCookie(context)).toBeNull();
    // Focus stays in the password field, ready for another try.
    await expectFocus(page, '#signin-password', 'Password, after the error');
  });

  await test.step('the right password, typed over the wrong one, signs in by keyboard and lands on the requested page', async () => {
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(password);
    await page.keyboard.press('Enter');
    // /decisions folded into Records (ADR-0023 §5): the requested page leads on to its new place.
    await expect(page).toHaveURL(/\/records\?kind=decision&current=true$/);
    // The page itself, not only the address: the redirect must render the requested page, signed in.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Current decisions');
    await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
    // The header comes back with the menu: the sign-in page showed only the POII mark.
    await expect(page.getByTestId('ai-pill')).toBeVisible();
  });

  await test.step('the session cookie is HttpOnly and out of reach of page scripts', async () => {
    expect(await sessionCookie(context)).toEqual({ httpOnly: true, sameSite: 'Lax' });
    expect(await page.evaluate(name => document.cookie.includes(name), SESSION_COOKIE)).toBe(false);
  });

  await test.step('the session carries a write: a pasted source is saved and listed', async () => {
    await page.goto('/sources/new');
    await page.locator('#src-title').fill(sourceTitle);
    await page.locator('#src-content').fill(`Sign-in journey ${runId}.\nDecision: sign-in is covered by a browser test.\n`);
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=created-read/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(sourceTitle);
    await page.goto('/files');
    await expect(page.getByTestId('files-list').getByRole('link', { name: sourceTitle, exact: true })).toBeVisible();
  });

  await test.step('sign-out, by keyboard, returns to /signin and protected pages redirect again', async () => {
    // Sign out is under the person's name: Enter on it folds the list open.
    await tabTo(page, '[data-testid="menu-person"] > summary');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('menu-person')).toHaveAttribute('open', '');
    await tabTo(page, '[data-testid="sign-out"]');
    await expectFocus(page, '[data-testid="sign-out"]', 'Sign out');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/signin\?signedOut=1$/);
    await expect(page.getByTestId('notice')).toHaveText('Signed out.');
    await expect(page.getByTestId('ai-pill')).toHaveCount(0);
    expect(await sessionCookie(context)).toBeNull();
    // No menu here, so a small theme switch ends the page (owner decision 19). Dark keeps the address and the notice,
    // signs no one in, and "As the device" forgets it.
    const theme = page.getByTestId('page-theme');
    await theme.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page).toHaveURL(/\/signin\?signedOut=1$/);
    await expect(page.getByTestId('notice')).toHaveText('Signed out.');
    await theme.getByRole('button', { name: 'As the device', exact: true }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    expect(await sessionCookie(context)).toBeNull();
    await page.goto('/decisions');
    await expect(page).toHaveURL(SIGNIN_WITH_NEXT);
    await expect(page.getByTestId('sign-out')).toHaveCount(0);
  });
});
