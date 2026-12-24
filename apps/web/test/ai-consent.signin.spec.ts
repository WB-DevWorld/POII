import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// A standing approval (ADR-0019 §4) under local-signin, with the real built API and web app: only the owner gives one, on
// AI spending, with the password entered again. A wrong password is refused in plain words and the field is emptied;
// the right one gives it, and the finding-decisions page then offers "Standing approval" and sends under it. It names
// finding decisions only, so approving it again with organising added (ADR-0021 §8) needs the password again too.
// Selected by POII_E2E_IDENTITY=local-signin (playwright.config.ts: files ending signin.spec.ts).
//
// AI is on in a clean install of its own, under local-signin, whose API answers the provider hosts with a MOCKED
// provider (clean-install.ts, `mockAi`): fake keys, and no request ever reaches a real AI provider. A fresh database,
// so the owner's password is the bootstrap password of this run. Its API counts sign-in attempts and wrong passwords on
// its own, so this test is not held up by the other sign-in specs, and makes one sign-in and one wrong password.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const DECISION = `Decision: give standing approvals with the password (${runId}).`;
let clean: CleanInstall | undefined;

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('a standing approval: the owner gives one with the password; a wrong one is refused; the AI page then offers it', async ({ page }) => {
  test.setTimeout(240_000);
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `consent_signin_${runId}`, {
    mockAi: true,
    env: ({ webUrl }) => ({ POII_IDENTITY_ADAPTER: 'local-signin', WEB_BASE_URL: webUrl }),
  });
  const web = (path: string) => `${clean!.webUrl}${path}`;
  const title = `Standing journey ${runId}`;
  let sourcePath = '';

  await test.step('the owner signs in and adds a source', async () => {
    await page.goto(web('/signin'));
    await page.locator('#signin-login').fill(login);
    await page.locator('#signin-password').fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
    await page.goto(web('/sources/new'));
    await page.locator('#src-title').fill(title);
    await page.locator('#src-content').fill(`${title}.\n${DECISION}\nThe rest is small talk.\n`);
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    // A new source opens in the reading view (#215); the AI page hangs off the source itself.
    await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=created-read$/);
    sourcePath = new URL(page.url()).pathname.replace(/\/read$/, '');
  });

  await test.step('the AI page offers no standing approval yet', async () => {
    await page.goto(web(sourcePath.replace(/^\/sources\//, '/ai/check/')));
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.locator('[data-testid="ai-ask-mode"][data-mode="standing"]')).toHaveCount(0);
  });

  const form = page.getByTestId('standing-form');
  const give = async (secret: string) => {
    await form.getByLabel('Provider').selectOption('anthropic');
    await form.getByLabel('Your password').fill(secret);
    await form.getByRole('button', { name: 'Give the standing approval', exact: true }).click();
    // The field is emptied after every answer: an empty field means the answer is on the page.
    await expect(page.getByTestId('standing-form').getByLabel('Your password')).toHaveValue('');
    await expect(page.getByTestId('standing-form')).not.toHaveAttribute('aria-busy', 'true');
  };

  await test.step('AI spending shows the owner the form to give one', async () => {
    await page.goto(web('/settings/ai'));
    await expect(page.getByTestId('standing-grant').getByRole('heading', { name: 'Give a standing approval' })).toBeVisible();
    await expect(page.getByTestId('standing-not-here')).toHaveCount(0);
    await expect(page.getByTestId('ai-approvals-none')).toBeVisible();
    await expect(form.getByRole('group', { name: 'Finding decisions with' }).getByRole('checkbox', { name: 'Standard' })).toBeChecked();
    // ADR-0021 §8: organising only when ticked; none is by default.
    const organising = form.getByRole('group', { name: 'Organising with (optional)' }).getByRole('checkbox');
    await expect(organising).toHaveCount(3);
    for (const box of await organising.all()) await expect(box).not.toBeChecked();
    await expectNoSeriousAxeFindings(page, 'AI spending with the standing approval form');
  });

  await test.step('a wrong password is refused in plain words; nothing is given and the field is emptied', async () => {
    await give(`not the owner password ${runId}`);
    const problem = page.getByTestId('standing-grant').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'wrong_password');
    await expect(problem).toContainText('No standing approval was given.');
    await expect(problem).toContainText('That is not your password, so no standing approval was given.');
    await expect(page.getByTestId('ai-approvals-none')).toBeVisible();
  });

  await test.step('the right password gives it: listed in force, with its scope and end', async () => {
    await give(password);
    await expect(page.getByTestId('action-message')).toContainText('Standing approval given for Anthropic: Finding decisions at Standard');
    const approval = page.getByTestId('ai-approvals-in-force').getByTestId('ai-approval');
    await expect(approval).toHaveCount(1);
    await expect(approval).toHaveAttribute('data-mode', 'standing');
    await expect(approval).toContainText('Whole workspace');
    expect(await page.content(), 'the password is never put back into the page').not.toContain(password);
  });

  await test.step('the AI page starts in Standing approval and sends under it without asking', async () => {
    await page.goto(web(sourcePath.replace(/^\/sources\//, '/ai/check/')));
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'standing');
    await expect(page.locator('[data-testid="ai-ask-mode"][data-mode="standing"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId('ai-consent-line')).toHaveAttribute('data-mode', 'standing');
    await expect(page.getByTestId('ai-consent-line')).toContainText('Whole workspace');
    await page.getByTestId('ai-run-form').getByRole('button', { name: 'Find decisions', exact: true }).click();
    const result = page.getByTestId('ai-result');
    await expect(result).toHaveAttribute('data-mode', 'standing', { timeout: 30_000 });
    await expect(result.getByTestId('ai-candidates')).toContainText('Drafted by AI');
    await expect(page.getByTestId('ai-cost-consent')).toContainText('no spending limit of its own');
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
  });

  await test.step('ADR-0021 §8: it does not name organising; approving again with it added needs the password, and organising then starts under it', async () => {
    await page.goto(web(`/ai/organise?source=${sourcePath.split('/')[2]}`));
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.getByTestId('organise-again-offer')).toHaveAttribute('data-mode', 'standing');
    await page.getByTestId('organise-again-offer').getByRole('link', { name: 'Approve again with organising added' }).click();
    await expect(page).toHaveURL(/\/settings\/ai\/approvals\/[0-9a-f-]{36}\?back=.+#organise-again$/);
    const again = page.getByTestId('organise-again-form');
    await expect(again.getByLabel('Your password')).toHaveValue('');
    await expectNoSeriousAxeFindings(page, 'approve a standing approval again with organising added');
    await again.getByLabel('Your password').fill(password);
    await again.getByRole('button', { name: 'Approve again with organising added', exact: true }).click();
    await expect(page).toHaveURL(/\/ai\/organise\?source=[0-9a-f-]{36}&approved=again#approved-again$/);
    await expect(page.getByTestId('organise-approved-again')).toBeVisible();
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'standing');
    const line = page.getByTestId('organise-consent-line');
    await expect(line).toHaveAttribute('data-mode', 'standing');
    await expect(line).toContainText('Organising');
    await expect(line).toContainText('Finding decisions');
    expect(await page.content(), 'the password is never put back into the page').not.toContain(password);
  });
});
