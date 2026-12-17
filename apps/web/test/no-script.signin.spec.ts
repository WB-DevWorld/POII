import { randomBytes } from 'node:crypto';
import type { BrowserContext, Page, Request } from '@playwright/test';
import { expect, test } from './security-guard';

// Without JavaScript, under local-signin with the real built API and web app: what needs a sign-in or an invitation.
// Selected by POII_E2E_IDENTITY=local-signin (playwright.config.ts: files ending signin.spec.ts). The pages without
// either: no-script.spec.ts. Joining with JavaScript: people.signin.spec.ts.
//
// One sign-in (the owner's) on purpose: the API allows three sign-in attempts from one address until 10 s pass
// without one, and joining signs the new person in without one. The other sign-in specs make three together, so this
// test ends at least 10.5 s after its own sign-in.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const joiner = { name: `Nico Noscript ${runId}`, login: `nico_${runId}`, password: randomBytes(18).toString('base64url') };
const SESSION_COOKIE = 'poii_session';
const SIGN_IN_QUIET_MS = 10_500;
const LINK = /^http:\/\/127\.0\.0\.1:\d+\/invitations\/poii_inv_[A-Za-z0-9_-]{43}$/;

/** Every request the context makes from now on, to read afterwards what each sent as its Referer. */
function requestsOf(context: BrowserContext): Request[] {
  const seen: Request[] = [];
  context.on('request', request => seen.push(request));
  return seen;
}

/**
 * How many of `seen` sent a Referer at all, and how many sent one holding `path` (an invitation's address holds its secret). Counts only: a failure
 * never prints an address, which would quote the secret.
 */
async function referersHolding(seen: Request[], path: string): Promise<{ sent: number; holding: number }> {
  let sent = 0;
  let holding = 0;
  for (const headers of await Promise.all(seen.map(headersOf))) {
    if (!headers.referer) continue;
    sent += 1;
    if (headers.referer.includes(path)) holding += 1;
  }
  return { sent, holding };
}

/**
 * A request's headers as sent. The raw headers can stay unknown for a request the browser redirected or served from
 * its cache, so after a moment it takes those the browser reported when it sent the request (Referer and Origin are
 * among them).
 */
function headersOf(request: Request): Promise<Record<string, string>> {
  return Promise.race([request.allHeaders(), new Promise<Record<string, string>>(done => setTimeout(() => done(request.headers()), 2000))]);
}

/** Withdraws every open link of `role` on People, so a link a failed step left open does not count in a later spec. */
async function withdrawOpen(page: Page, role: 'viewer') {
  await page.goto('/settings/people');
  const rows = page.getByTestId('invitation-list').locator('tr').filter({ has: page.locator(`td[data-code="${role}"]`) });
  while ((await rows.count()) > 0) {
    const row = rows.first();
    await row.getByText('Withdraw…', { exact: true }).click();
    await row.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await page.waitForLoadState();
  }
}

test('joining from an invitation works without JavaScript, and the page sends on only POII’s origin', async ({ page, browser }) => {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  let link = '';
  let joined = false;
  let signedInAt = 0;

  await test.step('the owner makes a viewer link on People', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/signin');
    await page.locator('#signin-login').fill(login);
    await page.locator('#signin-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('sign-out')).toBeAttached();
    signedInAt = Date.now();
    await page.goto('/settings/people');
    await page.getByTestId('invite-form').getByRole('radio', { name: /^Viewer/ }).check();
    await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
    link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();
    expect(link).toMatch(LINK);
  });
  const origin = new URL(link).origin;

  try {
    await test.step('opened with JavaScript, the page sends on only POII’s origin', async () => {
      const context = await browser.newContext();
      try {
        const requests = requestsOf(context);
        const p = await context.newPage();
        const response = await p.goto(link);
        expect(response?.headers()['referrer-policy']).toBe('strict-origin');
        await expect(p.getByRole('heading', { level: 1 })).toHaveText('Join POII');
        await p.waitForLoadState('load');
        const referers = await referersHolding(requests, '/invitations/');
        expect(referers.sent, 'requests from the invitation that sent a Referer').toBeGreaterThan(0);
        expect(referers.holding, 'requests that sent the invitation’s address as a Referer').toBe(0);
      } finally {
        await context.close();
      }
    });

    await test.step('with JavaScript off, a refusal comes back as the page, then the person joins and lands signed in', async () => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      try {
        const requests = requestsOf(context);
        const p = await context.newPage();
        await p.goto(link);
        await expect(p.getByRole('heading', { level: 1 })).toHaveText('Join POII');
        // Only POII's origin goes on as a referrer: the secret is in the address.
        await expect(p.locator('meta[name="referrer"]')).toHaveAttribute('content', 'strict-origin');
        await p.locator('#join-name').fill(joiner.name);
        await p.locator('#join-login').fill(joiner.login);
        await p.locator('#join-password').fill(joiner.password);
        await p.locator('#join-again').fill(`${joiner.password}x`);
        await p.getByRole('button', { name: 'Join POII', exact: true }).click();
        await expect(p.getByTestId('problem')).toContainText('The two passwords are not the same.');
        expect((await context.cookies()).some(c => c.name === SESSION_COOKIE)).toBe(false);

        // Without JavaScript the refusal is a new page, so every field is empty again (ActionForm keeps them only
        // with JavaScript); name and login are required, so the browser sends nothing until they are filled.
        await p.locator('#join-name').fill(joiner.name);
        await p.locator('#join-login').fill(joiner.login);
        await p.locator('#join-password').fill(joiner.password);
        await p.locator('#join-again').fill(joiner.password);
        const sent = p.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname.startsWith('/invitations/'));
        await p.getByRole('button', { name: 'Join POII', exact: true }).click();
        // The post names POII as its origin, so the proxy and Next's own check on server actions both take it. (Under
        // no-referrer a browser says Origin "null" here, and both refuse it.)
        const headers = await headersOf(await sent);
        expect(headers.origin).toBe(origin);
        expect(headers.referer).toBe(`${origin}/`);
        await expect(p).toHaveURL(/\/home\?notice=joined$/);
        await expect(p.locator('[data-testid="notice"][data-notice="joined"]')).toContainText('You have joined POII');
        expect((await context.cookies()).some(c => c.name === SESSION_COOKIE)).toBe(true);
        joined = true;
        // Nothing the invitation, the refusal or the join sent carried the address (the secret) as a Referer.
        const referers = await referersHolding(requests, '/invitations/');
        expect(referers.sent, 'requests that sent a Referer').toBeGreaterThan(0);
        expect(referers.holding, 'requests that sent the invitation’s address as a Referer').toBe(0);
      } finally {
        await context.close();
      }
    });
  } finally {
    // A link a failed step left open would count as one more in people.signin.spec.ts, which runs next.
    if (!joined) await withdrawOpen(page, 'viewer');
    // Leave the sign-in limiter quiet for the next spec (see the top of this file).
    const quiet = signedInAt + SIGN_IN_QUIET_MS - Date.now();
    if (quiet > 0) await page.waitForTimeout(quiet);
  }
});
