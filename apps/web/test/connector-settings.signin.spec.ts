import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { Browser, Page } from '@playwright/test';
import { expectNoSeriousAxeFindings, expectSoundLayout, saveScreenshot } from './screens';
import { openPersonMenu } from './menu';
import { expect, test } from './security-guard';

// Assistants (/settings/connector, ADR-0015 §13) in a browser, under local-signin with the real built API and web app.
// Selected by POII_E2E_IDENTITY=local-signin with signin.spec.ts (playwright.config.ts: files ending signin.spec.ts).
// With POII_CONNECTOR_ENABLED=true in the environment (the API inherits it): the owner registers assistants (a refusal in
// words, a public client, one with a secret shown once, and the same without JavaScript), an assistant connects through
// the real authorisation endpoint and the consent page, the owner revokes that connection, disables an assistant (its
// connection stops with it), and a viewer is told plainly that only the owner manages assistants. Without it: the page
// says the connector is off. No real assistant is involved: the test plays the assistant's side itself. The API's own
// rules: apps/api/test/connector.api.test.ts; the page under local-owner: connector-settings.spec.ts.
//
// One sign-in per test on purpose: the API allows three sign-in attempts from one address until 10 s pass without one,
// and the other sign-in specs make three together. Joining by an invitation signs the viewer in through the same
// sign-in, server-side, and runs that limit up too when it is the last step of a test (seen in a full sign-in run). So
// each test ends at least 10.5 s after its last sign-in, the owner's or the viewer's, as the other sign-in specs do.
const on = process.env.POII_CONNECTOR_ENABLED === 'true';
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
// A client on this computer: its callback is http on a loopback address, here the web app itself (a page that does not
// exist), so the browser lands somewhere after the consent page and the test reads the code there.
const LOOPBACK_CALLBACK = `http://127.0.0.1:${process.env.SMOKE_WEB_PORT ?? 3000}/callback`;
const WEB_CALLBACK = 'https://assistant.example.test/callback';
const CLIENT_ID = /^[A-Za-z0-9_-]{8,200}$/;
const SIGN_IN_QUIET_MS = 10_500;
let lastSignInAt = 0;

/** Waits until no sign-in of this test can count against the next spec's. */
async function quiet(page: Page) {
  const wait = lastSignInAt + SIGN_IN_QUIET_MS - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
}

async function signIn(page: Page) {
  expect(password.length, 'POII_OWNER_BOOTSTRAP_PASSWORD is set for this run').toBeGreaterThanOrEqual(12);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/signin');
  await page.locator('#signin-login').fill(login);
  await page.locator('#signin-password').fill(password);
  lastSignInAt = Date.now();
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByTestId('sign-out')).toBeAttached(); // under the person's name in the menu
}

/** Fills the registration form and sends it. */
async function register(page: Page, name: string, callbacks: string[], secret = false) {
  const form = page.getByTestId('register-form');
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Callback URL').fill(callbacks.join('\n'));
  await form.getByRole('checkbox').setChecked(secret);
  await form.getByRole('button', { name: 'Register the assistant', exact: true }).click();
}

const clientRow = (page: Page, clientId: string) => page.getByTestId('connector-client-list').locator(`li[data-client-id="${clientId}"]`);

/** A GET without a browser's headers, its redirect not followed. */
function plainGet(url: string): Promise<{ status: number; location: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET' }, res => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * What an assistant does to connect: it asks POII's authorisation endpoint (with PKCE, for the MCP endpoint), which sends
 * the browser to the web app's consent page with the request signed; the signed-in owner allows it there, and the
 * browser comes back to the client's callback with a code. The connection is recorded when the owner allows. Answers
 * the assistant's name as POII shows it.
 */
async function connect(page: Page, clientId: string, name: string) {
  // The root form of the resource metadata (the same document): some workstation network filters mangle loopback
  // answers on paths containing "/mcp" (apps/api/test/connector.api.test.ts, socketTransport).
  const metadata = await (await fetch(`${api}/.well-known/oauth-protected-resource`)).json() as { resource: string; authorization_servers: string[] };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: LOOPBACK_CALLBACK, scope: 'read propose offline_access',
    state: randomBytes(12).toString('base64url'), code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', resource: metadata.resource,
  });
  const issuer = new URL(metadata.authorization_servers[0]!);
  // A plain request, as a browser navigating sends it: fetch would add Sec-Fetch-Mode: cors, to which the endpoint
  // answers JSON instead of the redirect.
  const reply = await plainGet(`${api}${issuer.pathname}/oauth2/authorize?${query}`);
  expect(reply.status, 'the authorisation endpoint sends the browser on').toBe(302);
  const consent = new URL(reply.location!);
  expect(consent.pathname).toBe('/connector/authorize');
  await page.goto(`${consent.pathname}${consent.search}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Connect ${name}?`);
  // Built from the connections drawing (owner decision 17): what it asks for, one row per scope by its one label; no
  // placeholder line.
  await expect(page.getByTestId('connector-scopes').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('connector-scopes').locator('li[data-code="read"]')).toContainText('Read');
  await expect(page.getByTestId('connector-scopes').locator('li[data-code="propose"]')).toContainText('Save and suggest');
  await expect(page.locator('main')).not.toContainText('Placeholder');
  await page.getByTestId('connector-decision').getByRole('button', { name: 'Allow', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/callback' && url.searchParams.has('code'));
  return `${name}, through the connector`;
}

/** A viewer, joined by an invitation link the owner makes on People, in a browser of their own. */
async function viewer(page: Page, browser: Browser): Promise<Page> {
  await page.goto('/settings/people');
  await page.getByTestId('invite-form').getByRole('radio', { name: /^Viewer/ }).check();
  await page.getByRole('button', { name: 'Make an invitation link', exact: true }).click();
  const link = await page.getByTestId('invitation-link').getByRole('textbox', { name: 'Invitation link' }).inputValue();
  const context = await browser.newContext();
  const p = await context.newPage();
  await p.goto(link);
  const secret = randomBytes(18).toString('base64url');
  await p.locator('#join-name').fill(`Vic Viewer ${runId}`);
  await p.locator('#join-login').fill(`vic_${runId}`);
  await p.locator('#join-password').fill(secret);
  await p.locator('#join-again').fill(secret);
  lastSignInAt = Date.now();
  await p.getByRole('button', { name: 'Join POII', exact: true }).click();
  await expect(p).toHaveURL(/\/home\?notice=joined$/);
  await p.setViewportSize({ width: 1440, height: 900 });
  return p;
}

test('the connector off under sign-in: no Assistants in the owner’s menu, and the page says it is off', async ({ page }) => {
  test.skip(on, 'the connector is on in this run: the journey below covers the page');
  await signIn(page);
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByTestId('nav-people')).toBeAttached();
  await expect(nav.getByTestId('nav-connector')).toHaveCount(0);
  await page.goto('/settings/connector');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assistants');
  await expect(page.getByTestId('connector-off')).toContainText('The connector is off on this POII');
  await expect(page.getByTestId('register-form')).toHaveCount(0);
  await quiet(page);
});

test('assistants journey: register → shown once → connect → revoke → disable; without JavaScript; a viewer is not allowed', async ({ page, browser }) => {
  test.skip(!on, 'needs POII_CONNECTOR_ENABLED=true for this run');
  test.setTimeout(180_000);
  const team = `Team assistant ${runId}`;
  const server = `Server assistant ${runId}`;
  const plain = `Plain assistant ${runId}`;
  let teamId = '';
  let serverId = '';
  let secret = '';

  await test.step('the owner signs in and opens Assistants from the menu: nothing registered, nothing connected', async () => {
    await signIn(page);
    await (await openPersonMenu(page)).getByTestId('nav-connector').click();
    await expect(page).toHaveURL(/\/settings\/connector$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assistants');
    await expect(page.getByTestId('nav-connector')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('connector-address')).toHaveText(new URL('/v1/mcp', page.url()).href);
    await expect(page.getByTestId('callback-hint')).toContainText('https://claude.ai/api/mcp/auth_callback');
    await expect(page.getByTestId('callback-hint')).toContainText('https://chatgpt.com/connector_platform_oauth_redirect');
    await expect(page.getByTestId('connector-clients')).toContainText('None yet.');
    await expect(page.getByTestId('connector-connections')).toContainText('None yet.');
    // Built from the connections drawing (owner decision 17): no placeholder line.
    await expect(page.locator('main')).not.toContainText('Placeholder');
  });

  await test.step('callback URLs that mix https and this computer are refused in words, and what was typed stays', async () => {
    await register(page, team, [WEB_CALLBACK, LOOPBACK_CALLBACK]);
    const problem = page.getByTestId('register').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'invalid_redirect_uri');
    await expect(problem).toContainText('Nothing was registered. The callback URLs must all start with https://');
    await expect(page.getByTestId('register-form').getByLabel('Name')).toHaveValue(team);
    await expect(page.getByTestId('register-form').getByLabel('Callback URL')).toHaveValue(`${WEB_CALLBACK}\n${LOOPBACK_CALLBACK}`);
    await expect(page.getByTestId('connector-clients')).toContainText('None yet.');
  });

  await test.step('a public client: its client ID shown with the words to copy it, listed, no secret', async () => {
    await register(page, team, [LOOPBACK_CALLBACK]);
    const shown = page.getByTestId('registered');
    await expect(shown).toContainText(`${team} is registered. Copy the client ID now`);
    teamId = await shown.getByRole('textbox', { name: 'Client ID' }).inputValue();
    expect(teamId).toMatch(CLIENT_ID);
    await expect(shown.getByRole('textbox', { name: 'Client secret' })).toHaveCount(0);
    await expect(shown.getByRole('button', { name: 'Copy the client ID', exact: true })).toBeVisible();
    // The form is empty again for the next one.
    await expect(page.getByTestId('register-form').getByLabel('Name')).toHaveValue('');
    const row = clientRow(page, teamId);
    await expect(row).toContainText(team);
    await expect(row).toContainText('No client secret');
    await expect(row).toContainText(LOOPBACK_CALLBACK);
    await expect(row.locator('[data-code="owner"]')).toHaveText('Registered here');
    // ADR-0023 §6: the row leads with the name; the client ID sits under "Technical details", closed until opened.
    expect((await row.innerText()).trim().split('\n')[0]).toBe(team);
    const technical = row.getByTestId('technical-fold');
    await expect(technical.locator('summary')).toHaveText('Technical details');
    await expect(technical).not.toHaveAttribute('open', /.*/);
    await expect(technical.locator('dd').first()).toBeHidden();
    await expect(technical.locator('dd').first()).toHaveText(teamId);
    expect(await row.innerText(), 'the client ID is not in the row’s words').not.toContain(teamId);
    await technical.locator('summary').click();
    await expect(technical.locator('dd').first()).toBeVisible();
    await technical.locator('summary').click();
  });

  await test.step('a client with a secret: shown this once, never again after a reload', async () => {
    await register(page, server, [WEB_CALLBACK], true);
    const shown = page.getByTestId('registered');
    await expect(shown).toContainText(`${server} is registered. Copy the client ID and the secret now: the secret will not be shown again.`);
    serverId = await shown.getByRole('textbox', { name: 'Client ID' }).inputValue();
    secret = await shown.getByRole('textbox', { name: 'Client secret' }).inputValue();
    expect(serverId).toMatch(CLIENT_ID);
    expect(secret).toMatch(/^poii_mcp_cs_/);
    await expect(clientRow(page, serverId)).toContainText('With a client secret');
    await page.reload();
    await expect(page.getByTestId('registered')).toHaveCount(0);
    expect(await page.content(), 'the secret is in no page after it was shown').not.toContain(secret);
    await expect(clientRow(page, serverId)).toBeVisible();
    await expect(clientRow(page, teamId)).toBeVisible();
  });

  await test.step('the team assistant connects: allowed on the consent page, then listed under Connections', async () => {
    const assistant = await connect(page, teamId, team);
    await page.goto('/settings/connector');
    const row = page.getByTestId('connector-connection-list').locator('li[data-state="active"]').filter({ hasText: assistant });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.tag[data-code="active"]')).toHaveText('Connected');
    await expect(row.locator('[data-code="read"]')).toHaveText('Read');
    await expect(row.locator('[data-code="propose"]')).toHaveText('Save and suggest');
    await expect(row).toContainText('last used not yet');
    await expect(clientRow(page, teamId).getByTestId('client-disable')).toContainText('its connection stops on the next request');
  });

  await test.step('the page with its lists filled: no serious accessibility finding, sound on a phone and a laptop', async () => {
    await expectNoSeriousAxeFindings(page, 'Assistants with assistants and a connection');
    for (const size of [{ width: 320, height: 568 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await expectSoundLayout(page, `Assistants at ${size.width}×${size.height}`);
      await saveScreenshot(page, `Assistants filled ${size.width}x${size.height}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await test.step('revoking the connection asks first, then marks it revoked', async () => {
    const row = page.getByTestId('connector-connection-list').locator('li[data-state="active"]').filter({ hasText: team });
    const fold = row.getByTestId('connection-revoke');
    await expect(fold.getByRole('button', { name: 'Revoke', exact: true })).toBeHidden();
    await fold.locator('summary').click();
    await expect(fold).toContainText('stops on its next request');
    await fold.getByRole('button', { name: 'Revoke', exact: true }).click();
    const revoked = page.getByTestId('connector-connection-list').locator('li[data-state="revoked"]').filter({ hasText: team });
    await expect(revoked.locator('.tag[data-code="revoked"]')).toContainText('Revoked');
    await expect(page.getByTestId('connector-connection-list').locator('li[data-state="active"]')).toHaveCount(0);
  });

  await test.step('disabling an assistant asks first, stops its connection with it, and offers it no more', async () => {
    await connect(page, teamId, team);
    await page.goto('/settings/connector');
    await expect(page.getByTestId('connector-connection-list').locator('li[data-state="active"]')).toHaveCount(1);
    const fold = clientRow(page, teamId).getByTestId('client-disable');
    await fold.locator('summary').click();
    await expect(fold).toContainText('This cannot be undone');
    await fold.getByRole('button', { name: `Disable ${team}`, exact: true }).click();
    await expect(clientRow(page, teamId).locator('.tag[data-code="disabled"]')).toHaveText('Disabled');
    await expect(clientRow(page, teamId).getByTestId('client-disable')).toHaveCount(0);
    await expect(page.getByTestId('connector-connection-list').locator('li[data-state="active"]')).toHaveCount(0);
    await expect(page.getByTestId('connector-connection-list').locator('li[data-state="revoked"]')).toHaveCount(2);
    // In use first, disabled last.
    await expect(page.getByTestId('connector-client-list').locator('li[data-client-id]').last()).toHaveAttribute('data-client-id', teamId);
  });

  await test.step('without JavaScript: a refusal keeps what was typed, a registration shows its client ID, disabling works', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    await context.addCookies(await page.context().cookies());
    const p = await context.newPage();
    await p.goto(new URL('/settings/connector', page.url()).href);
    await register(p, plain, ['not a web address']);
    await expect(p.getByTestId('problem')).toContainText('is not a web address');
    await expect(p.getByTestId('register-form').getByLabel('Name')).toHaveValue(plain);
    await expect(p.getByTestId('register-form').getByLabel('Callback URL')).toHaveValue('not a web address');
    await register(p, plain, [WEB_CALLBACK], true);
    const shown = p.getByTestId('registered');
    await expect(shown).toContainText(`${plain} is registered.`);
    const plainId = await shown.getByRole('textbox', { name: 'Client ID' }).inputValue();
    expect(await shown.getByRole('textbox', { name: 'Client secret' }).inputValue()).toMatch(/^poii_mcp_cs_/);
    await expect(clientRow(p, plainId)).toBeVisible();
    const fold = clientRow(p, plainId).getByTestId('client-disable');
    await fold.locator('summary').click();
    await fold.getByRole('button', { name: `Disable ${plain}`, exact: true }).click();
    await expect(clientRow(p, plainId).locator('.tag[data-code="disabled"]')).toHaveText('Disabled');
    await context.close();
  });

  await test.step('a viewer finds no Assistants in the menu, and the page says only the owner manages them', async () => {
    const p = await viewer(page, browser);
    await expect(p.getByRole('navigation', { name: 'Primary' }).getByTestId('nav-connector')).toHaveCount(0);
    await p.goto('/settings/connector');
    await expect(p.getByRole('heading', { level: 1 })).toHaveText('Assistants');
    await expect(p.getByTestId('connector-not-allowed')).toContainText('Only the owner registers assistants and allows them to connect.');
    await expect(p.getByTestId('problem')).toHaveCount(0);
    await expect(p.getByTestId('register-form')).toHaveCount(0);
    await expect(p.locator('main')).not.toContainText(serverId);
    await p.context().close();
  });

  await quiet(page);
});
