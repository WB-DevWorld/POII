import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { wav, RATE } from '../src/lib/recording';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Meetings and past chats (ADR-0029) against a clean install that switches them on, with a MOCKED transcription provider
// (mock-ai-provider.mjs) and Chromium's fake microphone: nothing real is recorded or sent. The other browser tests run
// with meetings off, so the first test here checks that those installs show nothing of it.
test.describe.configure({ mode: 'serial' });
test.use({ permissions: ['microphone'], launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] } });

let clean: CleanInstall | undefined;
const web = (path: string) => `${clean!.webUrl}${path}`;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  clean = await startCleanInstall(process.env.DATABASE_URL!, 'meetings', {
    mockAi: true, env: () => ({ POII_MEETINGS_ENABLED: 'true', POII_AI_TRANSCRIPTION_PROVIDER: 'openai', POII_PAST_CHATS_ENABLED: 'true' }),
  });
});
test.afterAll(async () => clean?.stop());

test('with meetings off nothing offers them and their pages say so', async ({ page }) => {
  await page.goto('/imports');
  await expect(page.getByTestId('imports-takes')).toBeVisible();
  await expect(page.getByTestId('meetings-entry')).toHaveCount(0);
  await expect(page.getByTestId('past-chats-entry')).toHaveCount(0);
  for (const path of ['/meetings', '/meetings/record', '/imports/past-chats']) {
    await page.goto(path);
    await expect(page.getByTestId('switched-off')).toBeVisible();
    await expect(page.locator('main form')).toHaveCount(0);
  }
});

test('a transcript file becomes a source whose decisions wait for review', async ({ page }) => {
  await page.goto(web('/imports'));
  await page.getByRole('link', { name: 'Bring in a meeting' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bring in a meeting' })).toBeVisible();
  await expectNoSeriousAxeFindings(page, 'Bring in a meeting');
  await expectSoundLayout(page, 'Bring in a meeting');
  await page.getByLabel('Transcript file').setInputFiles(join(__dirname, '..', '..', '..', 'fixtures', 'meetings', 'lanternfish.vtt'));
  await page.getByRole('button', { name: 'Save meeting' }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?notice=meeting-proposed/);
  await expect(page.getByTestId('notice')).toContainText('Nobody has confirmed them');
  await page.goto(web('/records?reviewState=candidate'));
  await expect(page.locator('main')).toContainText(/decided/i);
});

test('without JavaScript a pasted transcript is saved', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(web('/meetings'));
  await page.getByLabel('…or paste the transcript').fill('Ada Marsh: Good morning.\nBo Lind: We agreed to paint the pier blue.');
  await page.getByLabel('Title').fill('Pier');
  await page.getByRole('button', { name: 'Save meeting' }).click();
  await expect(page.locator('main')).toContainText('paint the pier blue');
  await context.close();
});

test('only the recorder page may use the microphone', async ({ page }) => {
  expect((await page.goto(web('/meetings')))!.headers()['permissions-policy']).toContain('microphone=()');
  const policy = (await page.goto(web('/meetings/record')))!.headers()['permissions-policy'];
  expect(policy).toContain('microphone=(self)');
  expect(policy).toContain('camera=()');
});

test('a live recording is turned into text, kept without the sound, and its decision proposed', async ({ page }) => {
  await page.goto(web('/meetings'));
  await page.getByRole('link', { name: 'Open the recorder' }).click();
  await expect(page.getByTestId('recording-notice')).toContainText('The sound goes to OpenAI');
  await expectNoSeriousAxeFindings(page, 'Record a meeting');
  await expectSoundLayout(page, 'Record a meeting');
  await page.getByLabel('Title').fill('Festival call');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('recorder'), 'not without the tick that everyone knows').toHaveAttribute('data-phase', 'ready');
  await page.getByLabel(/Everyone in this meeting knows/).check();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('recorder-state')).toHaveText('Recording.');
  await expect(page.getByText('Length 0:02')).toBeVisible();
  await expectNoSeriousAxeFindings(page, 'Recording');
  await page.getByRole('button', { name: 'Stop and save' }).click();
  await expect(page.getByTestId('recorder-state')).toHaveText('Saved. One possible decision waits for your review.');
  await expect(page.getByTestId('recorder-text')).toContainText('lantern festival');
  await page.getByRole('link', { name: 'Read the meeting' }).click();
  await expect(page.locator('main')).toContainText('We decided to keep the lantern festival in May.');
});

test('a recording file is sent in parts, in order; a part that fails is sent again', async ({ page }) => {
  await page.goto(web('/meetings/record'));
  const sent: number[] = [];
  await page.route('**/api/meetings/parts', async route => {
    const { part } = route.request().postDataJSON() as { part: number };
    sent.push(part);
    if (sent.length === 2) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"x","message":"later"}' });
    return route.continue();
  });
  const sound = Float32Array.from({ length: RATE * 130 }, (_, i) => Math.sin(i / 8) / 3);
  await page.getByLabel('Title').fill('A longer call');
  await page.getByLabel(/A recording you already have/).setInputFiles({ name: 'call.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav(sound)) });
  await page.getByLabel(/Everyone in this meeting knows/).check();
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('recorder')).toHaveAttribute('data-phase', 'done', { timeout: 30_000 });
  expect(sent).toEqual([1, 2, 2, 3]);
});

test('the past chats page explains itself and lists what arrived', async ({ page, request }) => {
  await page.goto(web('/imports'));
  await page.getByRole('link', { name: 'See how, and what arrived' }).click();
  await expect(page.getByTestId('past-chats-none')).toBeVisible();
  const conversations = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'claude-conversations.json'), 'utf8')) as unknown[];
  const sent = await request.post(`${clean!.apiUrl}/v1/past-chats`, { data: { tool: 'claude', conversations: [...conversations, {}] }, headers: { connection: 'close' } });
  expect(sent.status(), await sent.text()).toBe(200);
  await page.reload();
  await expect(page.getByTestId('past-chats-runs')).toContainText(`Claude: ${conversations.length} new, 1 could not be read`);
  await expectNoSeriousAxeFindings(page, 'Past chats');
  await expectSoundLayout(page, 'Past chats');
});
