import type { Locator } from '@playwright/test';
import { expect, test } from './security-guard';
import { untracedAgent } from './untraced-agent';

// ADR-0023 §6 on the pages under gated paths that the main suite reaches under local-owner: Tokens, Account and the
// sign-in page. A row leads with its words; ids, codes and how a secret starts sit only under "Technical details",
// closed until opened; each page says in one sentence what it is for. The same rules with sign-in on (Assistants,
// approvals, People) are checked in connector-settings.signin.spec.ts, ai-consent.spec.ts and
// ai-allowance.signin.spec.ts.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

/** "Technical details" is there, closed, and what it holds cannot be seen until it is opened. */
async function closedFold(fold: Locator) {
  await expect(fold.locator('summary')).toContainText('Technical details');
  await expect(fold).not.toHaveAttribute('open', /.*/);
  await expect(fold.locator('dd').first()).toBeHidden();
}

test('Tokens: a row leads with the name; how the secret starts and the codes sit under Technical details', async ({ page }) => {
  const name = `Wording check ${runId}`;
  // Made outside the trace: the reply holds the secret (untraced-agent.ts).
  const agent = await untracedAgent(api, { name, scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  await agent.dispose();

  await page.goto('/tokens');
  await expect(page.getByTestId('page-purpose')).toContainText('A token is a key');
  // Rows, not a table (owner decision 16): the name first, then what it may do, when it expires and was last used.
  const row = page.getByTestId('token-list').locator('li').filter({ hasText: name });
  await expect(row).toHaveCount(1);
  expect((await row.innerText()).trim().split('\n')[0], 'the row leads with the name').toBe(name);
  await expect(row.getByTestId('token-name')).toHaveText(name);
  await expect(row.locator('[data-code="read"]')).toHaveText('read only');
  await expect(row.locator('[data-code="active"]')).toHaveText('Active');
  await expect(row.getByTestId('token-last-used'), 'never used: said, not left empty').toHaveText('not yet');

  const fold = row.getByTestId('technical-fold');
  await closedFold(fold);
  await expect(fold.locator('dd').nth(0)).toHaveText(/^poii_\S+…$/);
  await expect(fold.locator('dd').nth(1)).toHaveText('read');
  await expect(fold.locator('dd').nth(2)).toHaveText('active');
  // Nothing that starts like a secret is readable while the fold is closed.
  expect(await page.locator('main').innerText()).not.toMatch(/poii_[A-Za-z0-9_-]{4}/);
  await fold.locator('summary').click();
  await expect(fold.locator('dd').first()).toBeVisible();
});

test('Account under local-owner: one sentence for the page; the setting’s code sits under Technical details', async ({ page }) => {
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Account');
  await expect(page.getByTestId('page-purpose')).toContainText('How you sign in to POII');
  await expect(page.getByTestId('account-no-signin')).toContainText('there is no sign-in to manage here');
  await expect(page.getByTestId('account-no-signin')).not.toContainText('local-owner');
  const fold = page.getByTestId('technical-details');
  await closedFold(fold);
  await expect(fold.locator('dd')).toHaveText('local-owner');
});

test('An AccessLobby failure: said in words on Account and on the sign-in page, its code under Technical details', async ({ page }) => {
  for (const path of ['/account?accesslobby=no_link', '/signin?accesslobby=invalid_flow']) {
    const code = path.split('=')[1]!;
    await page.goto(path);
    const problem = page.getByTestId('accesslobby-problem');
    await expect(problem, path).toHaveAttribute('data-code', code);
    await expect(problem, path).toHaveAttribute('role', 'alert');
    expect(await problem.innerText(), `${path}: the code is not in the words`).not.toContain(code);
    const fold = problem.getByTestId('problem-details');
    await closedFold(fold);
    await expect(fold.locator('dd'), path).toHaveText(code);
    await expect(page.getByTestId('page-purpose'), path).toBeVisible();
  }
});
