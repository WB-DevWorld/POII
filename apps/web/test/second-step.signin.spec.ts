import { createHmac, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// The second step at password sign-in (ADR-0009 Amendment 1) in a browser, under local-signin with the real built API and
// web app (POII_E2E_IDENTITY=local-signin, like the other files ending signin.spec.ts). A viewer who joins by an invitation
// does all of it, so the owner's sign-in stays as the other specs expect it. The viewer's browser runs without JavaScript,
// but for the last sign-in and turning off. The authenticator app is played here (RFC 6238). The API's own rules:
// apps/api/test/auth.second-step.test.ts; the pages under local-owner: screens.ts.
//
// The API allows three attempts per path from one address until 10 s pass without one, so the test waits between them and
// ends quiet, as the other sign-in specs do.
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const runId = Date.now().toString(36);
const person = { login: `sam_${runId}`, password: randomBytes(18).toString('base64url') };
const QUIET_MS = 10_500;

function appCode(key: string, step: number): string {
  let bits = '';
  for (const c of key.replace(/ /g, '')) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', Buffer.from((bits.match(/.{8}/g) ?? []).map(b => parseInt(b, 2)))).update(counter).digest();
  return String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const stepNow = () => Math.floor(Date.now() / 30_000);

async function typePassword(page: Page, who = person) {
  await page.goto('/signin?next=%2Fglossary');
  await page.locator('#signin-login').fill(who.login);
  await page.locator('#signin-password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}
const sessionOf = async (page: Page) => (await page.context().cookies()).some(c => c.name === 'poii_session');

test('second step: turn on, sign in with a code and with a recovery code, turn off', async ({ page, browser }) => {
  test.setTimeout(180_000);
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  let key = '';
  let recovery: string[] = [];
  const used = new Set<string>();
  /** A code this test has not typed yet; one step back and one ahead are good too. */
  const freshCode = async () => {
    for (;;) {
      const code = [0, 1, -1].map(d => appCode(key, stepNow() + d)).find(c => !used.has(c));
      if (code && Date.now() % 30_000 < 28_000) {
        used.add(code);
        return code;
      }
      await page.waitForTimeout(500);
    }
  };

  await page.goto('/signin');
  await page.locator('#signin-login').fill(login);
  await page.locator('#signin-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached(); // the owner has no second step: signed in as ever
  await page.goto('/settings/people');
  await page.getByTestId('invite-form').getByRole('radio', { name: /^Viewer/ }).check();
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();

  const context = await browser.newContext({ javaScriptEnabled: false });
  const p = await context.newPage();
  await p.goto(link);
  await p.locator('#join-name').fill(`Sam Second ${runId}`);
  await p.locator('#join-login').fill(person.login);
  await p.locator('#join-password').fill(person.password);
  await p.locator('#join-again').fill(person.password);
  await p.getByRole('button', { name: 'Join POII', exact: true }).click();
  await expect(p).toHaveURL(/\/home\?notice=joined$/);

  await test.step('turning on, without JavaScript: the key stays on the page through a wrong code', async () => {
    await p.goto('/account/second-step');
    await expect(p.getByTestId('second-step-state')).toHaveAttribute('data-state', 'off');
    await p.locator('#second-step-password').fill('not the password');
    await p.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(p.getByTestId('problem')).toHaveAttribute('data-code', 'invalid_password');
    await p.locator('#second-step-password').fill(person.password);
    await p.getByRole('button', { name: 'Continue', exact: true }).click();
    key = await p.getByTestId('second-step-key').inputValue();
    expect(key).toMatch(/^([A-Z2-7]{4} ?)+$/);
    expect(await p.getByTestId('second-step-link').getAttribute('href')).toMatch(new RegExp(`^otpauth://totp/POII:${person.login}\\?`));
    recovery = (await p.getByTestId('second-step-recovery').inputValue()).split('\n');
    expect(recovery).toHaveLength(10);
    for (const width of [320, 768, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await expectSoundLayout(p, `The key and the recovery codes at ${width} px`);
    }
    const right = new Set([-2, -1, 0, 1, 2].map(d => appCode(key, stepNow() + d)));
    await p.locator('#second-step-first-code').fill(['000000', '111111', '222222', '333333', '444444', '555555'].find(c => !right.has(c))!);
    await p.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect(p.getByTestId('problem')).toHaveAttribute('data-code', 'invalid_code');
    expect(await p.getByTestId('second-step-key').inputValue()).toBe(key);
    await p.locator('#second-step-first-code').fill(await freshCode());
    await p.getByRole('button', { name: 'Turn on', exact: true }).click();
    await expect(p).toHaveURL(/\/account\/second-step\?done=on$/);
    await expect(p.getByTestId('second-step-state')).toHaveAttribute('data-state', 'on');
    await expect(p.getByTestId('second-step-key')).toHaveCount(0);
  });

  await test.step('signing in, without JavaScript: the password leads to the code, and only the code signs in', async () => {
    await p.waitForTimeout(QUIET_MS);
    await context.clearCookies();
    await typePassword(p);
    await expect(p).toHaveURL(/\/signin\/second-step\?next=%2Fglossary$/);
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Second step');
    expect(await sessionOf(p)).toBe(false);
    for (const width of [320, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await expectSoundLayout(p, `The code page at ${width} px`, { menu: false });
    }
    // The password alone opens no page.
    await p.goto('/files');
    await expect(p).toHaveURL(/\/signin\?next=%2Ffiles$/);
    await p.goto('/signin/second-step?next=%2Fglossary');
    await p.locator('#second-step-code').fill([...used][0]!);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(p.getByTestId('problem')).toHaveAttribute('data-code', 'code_already_used');
    expect(await sessionOf(p)).toBe(false);
    await p.locator('#second-step-code').fill(await freshCode());
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(p).toHaveURL(/\/glossary$/);
    expect(await sessionOf(p)).toBe(true);
    await p.goto('/signin/second-step');
    await expect(p.locator('#second-step-code')).toHaveCount(0);
  });

  await test.step('with JavaScript: a recovery code signs in, and turning off takes the password and a code', async () => {
    const scripted = await browser.newContext();
    const q = await scripted.newPage();
    await typePassword(q);
    await expect(q).toHaveURL(/\/signin\/second-step\?next=%2Fglossary$/);
    await expectNoSeriousAxeFindings(q, 'The code page');
    await q.locator('#second-step-code').fill(recovery[0]!);
    await q.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(q).toHaveURL(/\/glossary$/);
    await q.goto('/account/second-step');
    await expectNoSeriousAxeFindings(q, 'Second step, on');
    await expectSoundLayout(q, 'Second step, on');
    const form = q.getByTestId('second-step-off');
    await form.getByLabel('Your POII password').fill(person.password);
    await form.getByLabel('Code').fill(recovery[0]!);
    await form.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(q.getByTestId('problem')).toHaveAttribute('data-code', 'invalid_backup_code');
    await form.getByLabel('Your POII password').fill(person.password);
    await form.getByLabel('Code').fill(recovery[1]!);
    await form.getByRole('button', { name: 'Turn off', exact: true }).click();
    await expect(q).toHaveURL(/\/account\/second-step\?done=off$/);
    await expect(q.getByTestId('second-step-state')).toHaveAttribute('data-state', 'off');
    // The same first page, with JavaScript: focus goes on to what comes next.
    await q.locator('#second-step-password').fill(person.password);
    await q.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(q.getByTestId('second-step-key')).toBeVisible();
    await expect(q.locator('#second-step-first')).toBeFocused();
    await expectNoSeriousAxeFindings(q, 'The key and the recovery codes');
    await q.waitForTimeout(QUIET_MS);
    await context.clearCookies();
    await typePassword(p);
    await expect(p, 'off again: the password alone').toHaveURL(/\/glossary$/);
    await scripted.close();
  });
  await context.close();
  await page.waitForTimeout(QUIET_MS);
});
