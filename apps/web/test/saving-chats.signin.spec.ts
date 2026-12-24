import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { ENV_FILE, TOOL_LISTS } from '../src/lib/connector-capture';
import { openPersonMenu } from './menu';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Saving chats from connected tools on the Assistants page (/settings/connector, ADR-0026 §5 and §12 test 12), in a
// browser, under local-signin with the real built API and web app (POII_E2E_IDENTITY=local-signin selects the files
// ending signin.spec.ts). With POII_CAPTURE_ENABLED=true in the environment (the API inherits it): each tool's lists
// word for word; connecting Claude Code with the never-send choice required, its capture token shown once inside the
// text to paste (the env file, `.poii/capture.json` version 2, the hook's events) and never again; the test then plays
// the hook against the capture route with that token: the chat, what waits, "Show the newest messages now", its gaps;
// keeping new chats away from AI, switching saving off and on, "Stop saving"; the same without JavaScript; axe in both
// themes on a phone and a desktop. With POII_CONNECTOR_ENABLED=true as well, a connector connection is allowed to save
// as Claude and stopped again. Throughout, the token is never in a URL, a console message, the device's storage or the
// service worker's caches, and no page holds it once it was shown. Without POII_CAPTURE_ENABLED: the page says saving
// is off and that the owner switches it on. The API's own rules: apps/api/test/capture.api.test.ts; the words and the
// text to paste: test/connector-capture.test.ts.
//
// One sign-in per test, and each test ends 10.5 s after it, as connector-settings.signin.spec.ts explains: the API
// allows three sign-in attempts from one address until 10 s pass without one. The sign-in files share one database
// and run in name order; this one is named to run after connector-settings.signin.spec.ts, which counts every
// connection on the page, and it revokes the connector connection it makes. It counts none it did not make.
const capture = process.env.POII_CAPTURE_ENABLED === 'true';
const connectorOn = process.env.POII_CONNECTOR_ENABLED === 'true';
const login = process.env.POII_OWNER_LOGIN ?? 'owner';
// Generated for this run and handed in by the environment; never written to a file or printed.
const password = process.env.POII_OWNER_BOOTSTRAP_PASSWORD ?? '';
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const LOOPBACK_CALLBACK = `http://127.0.0.1:${process.env.SMOKE_WEB_PORT ?? 3000}/callback`;
const runId = Date.now().toString(36);
const SIGN_IN_QUIET_MS = 10_500;
const CAPTURE_TOKEN = /^poii_[A-Za-z0-9_-]{43}$/;
let lastSignInAt = 0;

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

/** Everything a browser context showed or asked for: each URL it requested or went to, and each console message. */
function watch(context: BrowserContext) {
  const seen: string[] = [];
  context.on('request', r => seen.push(r.url()));
  context.on('console', m => seen.push(m.text()));
  context.on('page', p => p.on('framenavigated', f => seen.push(f.url())));
  for (const p of context.pages()) p.on('framenavigated', f => seen.push(f.url()));
  return seen;
}

/** What the device keeps for POII: the service worker's caches (each request and response), local and session storage. */
async function keptOnDevice(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const parts: string[] = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        parts.push(req.url);
        const res = await cache.match(req);
        if (res) parts.push(await res.text());
      }
    }
    return parts.join('\n');
  });
}

const hex12 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
const prompt = (turn: string, text: string) => ({ key: `${turn}/prompt`, role: 'person', text });
const answer = (turn: string, text: string) => ({ key: `${turn}/answer/${hex12(text)}`, role: 'assistant', text });

/** Plays Claude Code's hook (version 2): one request to the capture route with the capture token, as the hook sends it. */
async function hook(secret: string, chat: string, messages: object[]): Promise<{ status: number; code: string | null }> {
  const res = await fetch(`${api}/v1/captures/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ tool: 'claude_code', chat, project: 'lantern', hookVersion: 2, messages }),
  });
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return { status: res.status, code: body?.error ?? null };
}

const toolCard = (page: Page, tool: string) => page.getByTestId(`capture-tool-${tool}`);
const connectionsOf = (page: Page, tool: string) => toolCard(page, tool).getByTestId('capture-connection');
const connectForm = (page: Page) => page.getByTestId('capture-connect-form');

/** Connects Claude Code with the never-send choice given; answers the token shown and the connection it made. */
async function connectClaudeCode(page: Page, choice: 'Keep chats from this tool away from AI' | 'Chats from this tool may be sent to AI', days = '90 days') {
  const before = await connectionsOf(page, 'claude_code').count();
  await connectForm(page).getByRole('radio', { name: choice, exact: true }).check();
  await connectForm(page).getByLabel('The capture token expires after').selectOption({ label: days });
  await connectForm(page).getByRole('button', { name: 'Connect Claude Code', exact: true }).click();
  const shown = page.getByTestId('capture-connected');
  await expect(shown).toContainText('Claude Code is connected. Copy its capture token now: it will not be shown again.');
  const secret = await shown.getByRole('textbox', { name: 'Capture token' }).inputValue();
  expect(secret).toMatch(CAPTURE_TOKEN);
  await expect(connectionsOf(page, 'claude_code')).toHaveCount(before + 1);
  // Newest first: the one just made leads the list.
  const connection = connectionsOf(page, 'claude_code').first();
  return { shown, secret, connection, id: (await connection.getAttribute('data-connection-id'))! };
}

const connectionById = (page: Page, id: string): Locator => page.locator(`[data-testid="capture-connection"][data-connection-id="${id}"]`);

/** Axe and the layout on a phone and a desktop, each in the light and the dark theme. */
async function checkBothThemesBothSizes(page: Page, what: string) {
  for (const size of [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme });
      await expectNoSeriousAxeFindings(page, `${what}, ${size.name}, ${colorScheme}`);
      await expectSoundLayout(page, `${what}, ${size.name}, ${colorScheme}`);
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await page.setViewportSize({ width: 1440, height: 900 });
}

// ----- the connector's side, for "Allow saving" (as connector-settings.signin.spec.ts plays it) --------------------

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

/** Registers an assistant on the page and connects it through the real authorisation endpoint and the consent page. */
async function registerAndConnect(page: Page, name: string): Promise<void> {
  const form = page.getByTestId('register-form');
  await form.getByLabel('Name').fill(name);
  await form.getByLabel('Callback URL').fill(LOOPBACK_CALLBACK);
  await form.getByRole('button', { name: 'Register the assistant', exact: true }).click();
  const clientId = await page.getByTestId('registered').getByRole('textbox', { name: 'Client ID' }).inputValue();
  const metadata = await (await fetch(`${api}/.well-known/oauth-protected-resource`)).json() as { resource: string; authorization_servers: string[] };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: LOOPBACK_CALLBACK, scope: 'read propose offline_access',
    state: randomBytes(12).toString('base64url'), code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', resource: metadata.resource,
  });
  const issuer = new URL(metadata.authorization_servers[0]!);
  const reply = await plainGet(`${api}${issuer.pathname}/oauth2/authorize?${query}`);
  expect(reply.status, 'the authorisation endpoint sends the browser on').toBe(302);
  const consent = new URL(reply.location!);
  await page.goto(`${consent.pathname}${consent.search}`);
  await page.getByTestId('connector-decision').getByRole('button', { name: 'Allow', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/callback' && url.searchParams.has('code'));
}

// -------------------------------------------------------------------------------------------------------------------

test('saving chats off under sign-in: the page says so, and that the owner switches it on', async ({ page }) => {
  test.skip(capture, 'saving chats is on in this run: the journey below covers the page');
  await signIn(page);
  await page.goto('/settings/connector');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Assistants');
  const off = page.getByTestId('capture-off');
  await expect(off).toContainText('Saving chats from connected tools is off on this POII. Once the owner switches it on');
  await expect(page.getByTestId('capture')).toContainText('POII_CAPTURE_ENABLED');
  await expect(page.getByTestId('capture-connect-form')).toHaveCount(0);
  await expect(page.getByTestId('capture').getByTestId('problem')).toHaveCount(0);
  await quiet(page);
});

test('saving chats: connect Claude Code → the token shown once → its chats → away from AI → off and on → stop; without JavaScript; Claude through the connector', async ({ page, browser }) => {
  test.skip(!capture, 'needs POII_CAPTURE_ENABLED=true for this run');
  test.setTimeout(300_000);
  const seen = watch(page.context());
  const secrets: string[] = [];
  const session = `session-${runId}`;

  await test.step('the owner opens Assistants from the menu: three tools, each with its lists word for word, nothing connected', async () => {
    await signIn(page);
    await (await openPersonMenu(page)).getByTestId('nav-connector').click();
    await expect(page).toHaveURL(/\/settings\/connector$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Saving chats from connected tools' })).toBeVisible();
    for (const tool of ['claude_code', 'claude', 'chatgpt'] as const) {
      const card = toolCard(page, tool);
      await expect(card.getByTestId('capture-saves')).toHaveText(TOOL_LISTS[tool].saves);
      await expect(card.getByTestId('capture-left-out')).toHaveText(TOOL_LISTS[tool].leftOut);
      await expect(card.getByTestId('capture-not-given')).toHaveText(TOOL_LISTS[tool].notGiven);
      await expect(card.getByText(TOOL_LISTS[tool].notGivenBy, { exact: true })).toBeVisible();
      await expect(card.getByTestId('capture-none')).toHaveText('Not connected yet.');
    }
    await expect(toolCard(page, 'chatgpt').getByTestId('capture-also')).toHaveText(TOOL_LISTS.chatgpt.also!);
    await expect(toolCard(page, 'claude_code').locator('.tag[data-code="exact"]')).toHaveText('Saved word for word');
    await expect(toolCard(page, 'claude').locator('.tag[data-code="retold"]')).toHaveText('Retold by the assistant');
    if (!connectorOn) await expect(page.getByTestId('capture-needs-connector-claude')).toContainText('which is off on this POII');
  });

  await test.step('the never-send choice is required: without one, nothing is connected', async () => {
    const radios = connectForm(page).getByRole('radio');
    await expect(radios).toHaveCount(2);
    for (const radio of await radios.all()) await expect(radio).not.toBeChecked();
    await connectForm(page).getByRole('button', { name: 'Connect Claude Code', exact: true }).click();
    await expect(connectForm(page).locator('input[name="aiAllowed"]:invalid')).toHaveCount(2);
    await expect(page.getByTestId('capture-connected')).toHaveCount(0);
    await expect(toolCard(page, 'claude_code').getByTestId('capture-none')).toBeVisible();
  });

  let first = { secret: '', id: '' };
  await test.step('connected: the token shown once, inside the env file, with the opt-in file (version 2) and the hook to paste', async () => {
    const { shown, secret, connection, id } = await connectClaudeCode(page, 'Chats from this tool may be sent to AI', '30 days');
    first = { secret, id };
    secrets.push(secret);
    const origin = new URL(page.url()).origin;
    expect(await shown.locator('#capture-env').inputValue()).toBe(`POII_API_URL=${origin}\nPOII_TOKEN=${secret}\n`);
    await expect(shown).toContainText(ENV_FILE);
    expect(JSON.parse(await shown.locator('#capture-opt-in').inputValue())).toEqual({
      enabled: true, version: 2, events: ['UserPromptSubmit', 'Stop', 'SessionEnd'], capture: ['prompts', 'answers'], envFile: ENV_FILE,
    });
    const hooks = JSON.parse(await shown.locator('#capture-hook').inputValue()).hooks;
    expect(Object.keys(hooks)).toEqual(['UserPromptSubmit', 'Stop', 'SessionEnd']);
    expect(hooks.SessionEnd[0].hooks[0]).toMatchObject({ type: 'command', timeout: 15 });
    await expect(shown.getByRole('button', { name: 'Copy the token', exact: true })).toBeVisible();
    // The form is empty again, and the connection is listed, waiting for its first message.
    for (const radio of await connectForm(page).getByRole('radio').all()) await expect(radio).not.toBeChecked();
    await expect(connection).toHaveAttribute('data-state', 'waiting');
    await expect(connection.locator('.tag[data-code="waiting"]')).toHaveText('Waiting for the first message');
    await expect(connection.getByTestId('capture-ai-choice')).toHaveText('Chats from this tool may be sent to AI');
    await expect(connection).toContainText('its capture token expires on');
    await expect(connection.getByTestId('capture-no-chats')).toHaveText('None yet.');
    expect(new URL(page.url()).pathname).toBe('/settings/connector');
  });

  await test.step('the page with the token on it: no serious accessibility finding on a phone and a desktop', async () => {
    for (const [size, colorScheme] of [[{ width: 390, height: 844 }, 'dark'], [{ width: 1440, height: 900 }, 'light']] as const) {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme });
      await expectNoSeriousAxeFindings(page, `Assistants with a token shown, ${size.width} px, ${colorScheme}`);
      await expectSoundLayout(page, `Assistants with a token shown, ${size.width} px, ${colorScheme}`);
    }
    await page.emulateMedia({ colorScheme: null });
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await test.step('never again: after a reload the token is in no page, and nowhere on the device', async () => {
    await page.reload();
    await expect(page.getByTestId('capture-connected')).toHaveCount(0);
    await expect(connectionById(page, first.id)).toBeVisible();
    expect(await page.content(), 'the token is in no page after it was shown').not.toContain(first.secret);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; return true; });
    expect(await keptOnDevice(page)).not.toContain(first.secret);
  });

  let chatSource = '';
  await test.step('the hook saves a chat: listed with its count, what waits, and its gaps once the newest messages show', async () => {
    expect(await hook(first.secret, session, [prompt('t1', 'Which harbour do we sail from?'), answer('t1', 'From the north quay, as agreed.')])).toEqual({ status: 200, code: null });
    // A prompt that gets no answer before the next one, an answer whose prompt never came, and the newest prompt.
    expect(await hook(first.secret, session, [prompt('t2', 'And the tide table?'), answer('t3', 'An answer to nothing typed.'), prompt('t4', 'Thanks.')]))
      .toEqual({ status: 200, code: null });
    await page.reload();
    const connection = connectionById(page, first.id);
    await expect(connection).toHaveAttribute('data-state', 'saving');
    await expect(connection.locator('.tag[data-code="saving"]').first()).toHaveText('Saving');
    await expect(connection.getByTestId('capture-connection-summary')).toContainText('1 chat, ');
    const chat = connection.getByTestId('capture-chat');
    await expect(chat).toHaveCount(1);
    await expect(chat).toHaveAttribute('data-state', 'saving');
    await expect(chat.locator('.tag[data-code="exact"]')).toHaveText('Saved word for word');
    await expect(chat.locator('[data-code="ai_allowed"]')).toHaveText('May be sent to AI');
    await expect(chat.getByTestId('capture-waiting')).toContainText('3 newer messages are saved and will show by');
    await chat.getByRole('button', { name: 'Show the newest messages now', exact: true }).click();
    await expect(chat.getByTestId('capture-waiting')).toHaveCount(0);
    const gaps = chat.getByTestId('capture-gaps');
    await expect(gaps.locator('[data-code="prompt_without_answer"]')).toHaveText('1 prompt without an answer');
    await expect(gaps.locator('[data-code="alone"]')).toHaveText('Not saved: an answer without its prompt (1)');
    await expect(chat.getByTestId('capture-chat-summary')).toHaveText(/^\d+ messages saved, the last at \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d UTC\.$/);
    chatSource = (await chat.getByRole('link').first().getAttribute('href'))!;
    expect(chatSource).toMatch(/^\/sources\/[0-9a-f-]{36}\/read$/);
  });

  await test.step('the filled page: axe in both themes, on a phone and a desktop', async () => {
    await checkBothThemesBothSizes(page, 'Assistants with a saved chat');
  });

  await test.step('the chat reads in POII; what the device keeps of it holds no token', async () => {
    await page.goto(chatSource);
    await expect(page.locator('main')).toContainText('From the north quay, as agreed.');
    // The worker keeps an offline copy of the chat (it may be sent to AI, so nothing holds it back).
    await expect(page.getByTestId('offline-mark')).toHaveAttribute('data-state', 'kept', { timeout: 20_000 });
    await page.goto('/settings/connector');
    expect(await keptOnDevice(page)).not.toContain(first.secret);
  });

  await test.step('new chats kept away from AI: only tighter, nothing on the page loosens it again', async () => {
    const connection = connectionById(page, first.id);
    await connection.getByRole('button', { name: 'Keep chats from this tool away from AI', exact: true }).click();
    await expect(connection.getByTestId('capture-ai-choice')).toHaveText('Keep chats from this tool away from AI');
    await expect(connection.getByTestId('capture-ai-choice')).toHaveAttribute('data-code', 'false');
    await expect(connection.getByRole('button', { name: /AI/ })).toHaveCount(0);
  });

  await test.step('saving switched off refuses the hook; switched on again, it saves', async () => {
    const connection = connectionById(page, first.id);
    await connection.getByRole('button', { name: 'Switch saving off', exact: true }).click();
    await expect(connection).toHaveAttribute('data-state', 'stopped');
    await expect(connection.getByTestId('capture-stopped-because')).toContainText('Saving is switched off');
    expect(await hook(first.secret, session, [prompt('t5', 'Still there?')])).toEqual({ status: 403, code: 'capture_off' });
    await connection.getByRole('button', { name: 'Switch saving on', exact: true }).click();
    await expect(connection).toHaveAttribute('data-state', 'saving');
    expect((await hook(first.secret, session, [prompt('t6', 'Back again.')])).status).toBe(200);
  });

  await test.step('"Stop saving" says what it does first, then the token stops at once; what was saved stays', async () => {
    const connection = connectionById(page, first.id);
    const fold = connection.getByTestId('capture-stop');
    await expect(fold.getByRole('button', { name: 'Stop saving', exact: true })).toBeHidden();
    await fold.locator('summary').click();
    await expect(fold).toContainText('The capture token stops working at once');
    await fold.getByRole('button', { name: 'Stop saving', exact: true }).click();
    await expect(connection).toHaveAttribute('data-state', 'stopped');
    await expect(connection.getByTestId('capture-stopped-because')).toContainText('stopped for good');
    await expect(connection.getByTestId('capture-saving-form')).toHaveCount(0);
    await expect(connection.getByTestId('capture-stop')).toHaveCount(0);
    await expect(connection.getByTestId('capture-chat')).toHaveAttribute('data-state', 'stopped');
    expect(await hook(first.secret, session, [prompt('t7', 'Anyone?')])).toEqual({ status: 401, code: 'token_revoked' });
  });

  await test.step('without JavaScript: connect (the token shown once), a chat kept away from AI, its newest messages, off, stop', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const noScript = watch(context);
    await context.addCookies(await page.context().cookies());
    const p = await context.newPage();
    const address = new URL('/settings/connector', page.url()).href;
    await p.goto(address);
    await connectForm(p).getByRole('button', { name: 'Connect Claude Code', exact: true }).click();
    await expect(p.getByTestId('capture-connected')).toHaveCount(0);
    const { secret, id } = await connectClaudeCode(p, 'Keep chats from this tool away from AI');
    secrets.push(secret);
    expect(await p.locator('#capture-env').inputValue()).toContain(`POII_TOKEN=${secret}`);
    await expect(p.getByRole('button', { name: 'Copy the token' })).toHaveCount(0);
    expect(new URL(p.url()).pathname).toBe('/settings/connector');
    expect(p.url()).not.toContain(secret);
    // Never again: a new visit (a GET, not the form sent once more).
    await p.goto(address);
    await expect(p.getByTestId('capture-connected')).toHaveCount(0);
    expect(await p.content()).not.toContain(secret);

    const chatId = `session-${runId}-plain`;
    expect((await hook(secret, chatId, [prompt('t1', 'A chat with no script.'), answer('t1', 'Saved all the same.')])).status).toBe(200);
    expect((await hook(secret, chatId, [prompt('t2', 'One more.')])).status).toBe(200);
    await p.goto(address);
    const connection = connectionById(p, id);
    const chat = connection.getByTestId('capture-chat');
    await expect(chat.locator('[data-code="never_send_to_ai"]')).toHaveText('Never sent to AI');
    await expect(chat.getByTestId('capture-never-send-reason')).toHaveText('Kept away from AI by its connection');
    await expect(chat.getByTestId('capture-waiting')).toContainText('1 newer message is saved');
    await chat.getByRole('button', { name: 'Show the newest messages now', exact: true }).click();
    await expect(connectionById(p, id).getByTestId('capture-chat').getByTestId('capture-waiting')).toHaveCount(0);

    // The Reader says it too, and shows them there (ADR-0026 §2).
    expect((await hook(secret, chatId, [prompt('t3', 'Shown from the Reader.')])).status).toBe(200);
    await p.goto(address);
    await connectionById(p, id).getByTestId('capture-chat').getByRole('link').first().click();
    await expect(p.getByTestId('reader-fidelity')).toHaveText('Saved word for word');
    await expect(p.getByTestId('reader-waiting-messages')).toContainText('1 newer message is saved and will show by');
    await expect(p.getByText('Shown from the Reader.')).toHaveCount(0);
    await page.goto(new URL(p.url()).pathname);
    await expect(page.getByTestId('reader-waiting-messages')).toBeVisible();
    await checkBothThemesBothSizes(page, 'the Reader with messages waiting');
    await page.goto('/settings/connector');
    await p.getByTestId('reader-settle-form').getByRole('button').click();
    await expect(p.getByText('Shown from the Reader.').first()).toBeVisible();
    await expect(p.getByTestId('reader-waiting-messages')).toHaveCount(0);

    // The page lists a connection's five newest chats; the rest are a link away.
    for (let i = 1; i <= 5; i++) expect((await hook(secret, `${chatId}-${i}`, [prompt('t1', `Chat ${i}.`)])).status).toBe(200);
    await p.goto(address);
    await expect(connectionById(p, id).getByTestId('capture-chat')).toHaveCount(5);
    await connectionById(p, id).getByRole('link', { name: 'All 6 saved chats', exact: true }).click();
    await expect(connectionById(p, id).getByTestId('capture-chat')).toHaveCount(6);
    await connectionById(p, id).getByRole('link', { name: 'Newest chats only', exact: true }).click();
    await expect(connectionById(p, id).getByTestId('capture-chat')).toHaveCount(5);

    await connectionById(p, id).getByRole('button', { name: 'Switch saving off', exact: true }).click();
    await expect(connectionById(p, id)).toHaveAttribute('data-state', 'stopped');
    await expect(connectionById(p, id).getByTestId('capture-stopped-because')).toContainText('Saving is switched off');
    expect((await hook(secret, chatId, [prompt('t3', 'Off?')])).code).toBe('capture_off');
    const fold = connectionById(p, id).getByTestId('capture-stop');
    await fold.locator('summary').click();
    await fold.getByRole('button', { name: 'Stop saving', exact: true }).click();
    await expect(connectionById(p, id).getByTestId('capture-stopped-because')).toContainText('stopped for good');
    expect((await hook(secret, chatId, [prompt('t4', 'Stopped?')])).status).toBe(401);
    for (const value of noScript) expect(value, 'no URL or console message holds the token').not.toContain(secret);
    await context.close();
  });

  await test.step('Claude through the connector: an existing connection allowed to save, then stopped while its reads go on', async () => {
    if (!connectorOn) {
      await expect(page.getByTestId('capture-needs-connector-chatgpt')).toContainText('which is off on this POII');
      return;
    }
    const active = page.getByTestId('connector-connection-list').locator('li[data-state="active"]');
    if ((await active.count()) === 0) await expect(page.getByTestId('capture-no-grant-claude')).toContainText('No connection can be allowed to save yet.');
    // Its connection is listed under the assistant's name, so the name alone finds it everywhere on the page.
    const assistant = `Saving assistant ${runId}`;
    await registerAndConnect(page, assistant);
    await page.goto('/settings/connector');
    const allow = page.getByTestId('capture-allow-claude');
    const option = await allow.locator('option', { hasText: assistant }).getAttribute('value');
    await allow.getByLabel('The connection Claude made').selectOption(option!);
    await allow.getByRole('radio', { name: 'Keep chats from this tool away from AI', exact: true }).check();
    await allow.getByRole('button', { name: 'Allow saving', exact: true }).click();
    const connection = connectionsOf(page, 'claude').first();
    await expect(connection.getByRole('heading', { name: assistant })).toBeVisible();
    await expect(connection).toHaveAttribute('data-state', 'waiting');
    await expect(connection.getByTestId('capture-ai-choice')).toHaveAttribute('data-code', 'false');
    // The connection saves now, so it is offered to neither tool again.
    await expect(toolCard(page, 'chatgpt').locator('option', { hasText: assistant })).toHaveCount(0);
    await expect(toolCard(page, 'claude').locator('option', { hasText: assistant })).toHaveCount(0);
    const fold = connection.getByTestId('capture-stop');
    await fold.locator('summary').click();
    await expect(fold).toContainText('it can still read POII and suggest records as before');
    await fold.getByRole('button', { name: 'Stop saving', exact: true }).click();
    await expect(connectionsOf(page, 'claude').first()).toHaveAttribute('data-state', 'stopped');
    const row = active.filter({ hasText: assistant });
    await expect(row).toHaveCount(1);
    // Tidy for the files after this one: the connector connection it made is revoked.
    await row.getByTestId('connection-revoke').locator('summary').click();
    await row.getByTestId('connection-revoke').getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(active.filter({ hasText: assistant })).toHaveCount(0);
  });

  await test.step('the token was in no URL and no console message, and is in no page now', async () => {
    for (const value of seen) for (const secret of secrets) expect(value, 'no URL or console message holds a token').not.toContain(secret);
    await page.goto('/settings/connector');
    const html = await page.content();
    for (const secret of secrets) expect(html).not.toContain(secret);
  });

  await quiet(page);
});
