import { randomBytes } from 'node:crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expectNoSeriousAxeFindings } from './screens';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// People and invitations in a browser (ADR-0016 slice 1), under local-signin with the real built API and web app.
// Selected by POII_E2E_IDENTITY=local-signin with signin.spec.ts (playwright.config.ts: files ending signin.spec.ts).
// The API's own rules: apps/api/test/people.api.test.ts.
//
// One test on purpose: the steps share the owner's session, and the API allows three sign-in attempts per 10 s from
// one address. This test makes one (the owner's); joining signs the new person in without a sign-in attempt.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const joiner = { name: `Vera Viewer ${runId}`, login: `vera_${runId}`, password: randomBytes(18).toString('base64url') };
const SESSION_COOKIE = 'poii_session';
const LINK = /^http:\/\/127\.0\.0\.1:\d+\/invitations\/poii_inv_[A-Za-z0-9_-]{43}$/;

const hasSession = async (context: BrowserContext) => (await context.cookies()).some(c => c.name === SESSION_COOKIE);

/** Makes a link for `role` on the People page and returns it, as shown that once. */
async function makeLink(page: Page, role: 'Viewer' | 'Approver'): Promise<string> {
  await page.getByTestId('invite-form').getByRole('radio', { name: new RegExp(`^${role}`) }).check();
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  const shown = page.getByTestId('invitation-link');
  await expect(shown).toContainText('It will not be shown again.');
  await expect(shown).toContainText(`join as ${role.toLowerCase()}`);
  const link = await shown.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  expect(link).toMatch(LINK);
  return link;
}

/** A browser nobody has signed in to, on `link`. */
async function stranger(browser: Browser, link: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(link);
  return { context, page };
}

test('people journey: invite → join → the link is spent → remove → signed out; withdrawn links and a signed-in visitor', async ({ page, browser }) => {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  let viewerLink = '';
  let withdrawnLink = '';
  let joined: { context: BrowserContext; page: Page } | null = null;

  await test.step('the owner signs in and opens People from the menu', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/signin');
    await page.locator('#signin-login').fill(login);
    await page.locator('#signin-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
    await (await openPersonMenu(page)).getByTestId('nav-people').click();
    await expect(page).toHaveURL(/\/settings\/people$/);
    await expect(page.getByTestId('member-list').locator('[data-testid="member-role"][data-code="owner"]')).toHaveCount(1);
    // The owner's menu has the owner's pages.
    const nav = page.getByRole('navigation', { name: 'Primary' });
    for (const name of ['Import', 'Backup', 'Tokens', 'People']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  });

  await test.step('a viewer link is shown once and listed as not used yet', async () => {
    viewerLink = await makeLink(page, 'Viewer');
    await expect(page.getByTestId('invitation-list').locator('[data-testid="invitation-role"][data-code="viewer"]')).toHaveCount(1);
    await page.reload();
    await expect(page.getByTestId('invitation-link')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(viewerLink.split('/').pop()!);
  });

  await test.step('an approver link, withdrawn, stops working', async () => {
    withdrawnLink = await makeLink(page, 'Approver');
    const row = page.getByTestId('invitation-list').locator('li').filter({ has: page.locator('[data-testid="invitation-role"][data-code="approver"]') });
    // A quiet fold first; the red button is the confirming step.
    await row.getByText('Withdraw…', { exact: true }).click();
    await row.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page.getByTestId('invitation-list').locator('[data-testid="invitation-role"][data-code="approver"]')).toHaveCount(0);
    // The link shown when it was made goes with it.
    await expect(page.getByTestId('invitation-link')).toHaveCount(0);
    const visitor = await stranger(browser, withdrawnLink);
    await expect(visitor.page.getByRole('heading', { level: 1 })).toHaveText('This link was withdrawn');
    await visitor.context.close();
  });

  await test.step('the invited person opens the link: no menu, what it gives, until when', async () => {
    joined = await stranger(browser, viewerLink);
    const p = joined.page;
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Join POII');
    await expect(p.getByTestId('invitation-role')).toHaveAttribute('data-code', 'viewer');
    await expect(p.getByTestId('invitation-role')).toContainText('join as a viewer');
    await expect(p.getByTestId('invitation-until')).toContainText('This link works once');
    await expect(p.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
    await expect(p.getByTestId('header-search')).toHaveCount(0);
    await expect(p.getByTestId('ai-pill')).toHaveCount(0);
    await expect(p.locator('meta[name="referrer"]')).toHaveAttribute('content', 'strict-origin');
    await expectNoSeriousAxeFindings(p, 'Join POII');
  });

  await test.step('two different passwords are refused before anything is sent', async () => {
    const p = joined!.page;
    await p.locator('#join-name').fill(joiner.name);
    await p.locator('#join-login').fill(joiner.login);
    await p.locator('#join-password').fill(joiner.password);
    await p.locator('#join-again').fill(`${joiner.password}x`);
    await p.getByRole('button', { name: 'Join POII', exact: true }).click();
    await expect(p.getByTestId('problem')).toContainText('The two passwords are not the same.');
    expect(await hasSession(joined!.context)).toBe(false);
  });

  await test.step('they join, land on Home signed in, and see no People page', async () => {
    const p = joined!.page;
    await p.locator('#join-password').fill(joiner.password);
    await p.locator('#join-again').fill(joiner.password);
    await p.getByRole('button', { name: 'Join POII', exact: true }).click();
    await expect(p).toHaveURL(/\/home\?notice=joined$/);
    await expect(p.locator('[data-testid="notice"][data-notice="joined"]')).toContainText('You have joined POII');
    expect(await hasSession(joined!.context)).toBe(true);
    await p.setViewportSize({ width: 1440, height: 900 });
    // Home says what POII is for to everyone. A viewer may not ask, so there is no message box at all: not a form
    // switched off (ADR-0014 §4).
    await expect(p).toHaveTitle(/^Home\b/);
    await expect(p.getByRole('heading', { level: 1 })).toHaveText(/^POII keeps what you said/);
    await expect(p.getByTestId('home-purpose')).toBeVisible();
    await expect(p.getByTestId('start-ask-poii')).toHaveCount(0);
    await expect(p.getByTestId('start-ask-form')).toHaveCount(0);
    await expect(p.locator('main :disabled')).toHaveCount(0);
    await expect(p.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    await expect(p.getByTestId('ai-pill')).toBeVisible();
    // A viewer's menu has the reading pages only: no Import, Backup, Tokens or People. They are listed under the
    // person's name, folded until their row is opened.
    const nav = await openPersonMenu(p);
    for (const name of ['Sources', 'Current decisions', 'Export', 'Glossary']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    for (const name of ['Import', 'Backup', 'Tokens', 'People']) await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
    await expect(p.getByTestId('nav-people')).toHaveCount(0);
    await p.goto('/settings/people');
    await expect(p.getByTestId('people-not-allowed')).toBeVisible();
  });

  await test.step('"Save and confirm" is offered to the owner, and never to someone who may not confirm', async () => {
    await page.goto('/sources/new');
    await page.locator('#src-title').fill(`Shared notes ${runId}`);
    await page.locator('#src-content').fill(`We lock the depot at eight (${runId}).`);
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?/);
    const read = new URL(page.url()).pathname;
    for (const [who, offered] of [[page, 1], [joined!.page, 0]] as const) {
      for (const [query, place] of [['select=0-7', 'new-mark'], ['panel=details&fold=write', 'details-write-fold']] as const) {
        await who.goto(`${read}?${query}`);
        await expect(who.getByTestId(place)).toBeVisible();
        await expect(who.getByRole('button', { name: 'Save and confirm' }), `${place}, offered: ${offered}`).toHaveCount(offered);
      }
    }
  });

  await test.step('the same link again is refused, with a way to sign in', async () => {
    const visitor = await stranger(browser, viewerLink);
    await expect(visitor.page.getByRole('heading', { level: 1 })).toHaveText('This link has been used');
    await expect(visitor.page.getByRole('link', { name: 'Sign in', exact: true })).toBeVisible();
    await visitor.context.close();
  });

  await test.step('the owner sees them, invited by the owner, and removes them; they stay listed as removed', async () => {
    await page.goto('/settings/people');
    const row = page.getByTestId('member-list').locator('li[data-actor-id]').filter({ hasText: joiner.name });
    await expect(row.locator('[data-testid="member-role"][data-code="viewer"]')).toHaveText('Viewer');
    await expect(page.getByTestId('invitations')).toContainText('None.');
    // Their role changes in place, and back; the owner's own has no such fold.
    await expect(page.locator('li[data-actor-id]').filter({ has: page.locator('[data-testid="member-role"][data-code="owner"]') }).getByTestId('member-change-role')).toHaveCount(0);
    await row.getByText('Change role…', { exact: true }).click();
    await row.getByRole('button', { name: `Make ${joiner.name} an approver`, exact: true }).click();
    await expect(row.locator('[data-testid="member-role"][data-code="approver"]')).toHaveText('Approver');
    await expect(row.getByTestId('action-message')).toContainText('They are an approver now.');
    await row.getByRole('button', { name: `Make ${joiner.name} a viewer`, exact: true }).click();
    await expect(row.locator('[data-testid="member-role"][data-code="viewer"]')).toHaveText('Viewer');
    await row.getByText('Remove…', { exact: true }).click();
    await row.getByRole('button', { name: `Remove ${joiner.name}`, exact: true }).click();
    await expect(row.locator('[data-code="removed"]')).toBeVisible();
    await expect(row.getByTestId('member-remove')).toHaveCount(0);
  });

  await test.step('their next page sends them to sign in', async () => {
    const p = joined!.page;
    await p.goto('/files');
    await expect(p).toHaveURL(/\/signin\?next=%2Ffiles$/);
    await joined!.context.close();
  });

  await test.step('the owner opening a link while signed in is asked to sign out first', async () => {
    const link = await makeLink(page, 'Viewer');
    await page.goto(link);
    await expect(page.getByTestId('invitation-signed-in')).toBeVisible();
    await expect(page.getByTestId('join-form')).toHaveCount(0);
    await page.getByRole('button', { name: 'Sign out, then join', exact: true }).click();
    await expect(page).toHaveURL(link);
    await expect(page.getByTestId('join-form')).toBeVisible();
    expect(await hasSession(page.context())).toBe(false);
  });
});
