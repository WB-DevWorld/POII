import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// A new readable copy of an imported conversation from the raw export POII holds, when a person asks (ADR-0023 §8):
// the Reader's raw export bar offers it only when an older version of the conversation importer made the copy; its
// button opens a page that says what happens before anything does; that page's button asks the API, follows the job
// and says what came of it. With JavaScript and without it, on a 360 px phone.
//
// Against a clean install of its own whose API runs the next version of the importer (clean-install.ts `preload`,
// newer-importer.mjs): what it imports is made by the version the code names, so every imported conversation is one
// version behind, and the next version makes other text from the same raw export, so asking makes a new version.
test.describe.configure({ mode: 'serial' });

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
let clean: CleanInstall | undefined;

const web = (path: string) => `${clean!.webUrl}${path}`;
/** One connection per API call: a kept-alive socket the API closed while the browser worked would be reset on reuse. */
const ONE_CALL = { connection: 'close' };
/** Words only the next version of the importer writes (newer-importer.mjs). */
const NEWER_WORDS = 'read again by a newer importer';
const MOVED = 'Run it at 02:00 UTC, when order volume is lowest.';
const LOST = 'What about 03:00 UTC instead?';

const fixture = (JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>)[0]!;

type Detail = { revisionCount: number; currentRevision: { contentText: string; textMadeBy: unknown } };

async function detail(request: APIRequestContext, sourceId: string): Promise<Detail> {
  const r = await request.get(`${clean!.apiUrl}/v1/sources/${sourceId}`, { headers: ONE_CALL });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as Detail;
}

/** Imports the fixture's first ChatGPT conversation under an id and title of its own; `held`: as the file's exact text. */
async function importOne(request: APIRequestContext, title: string, held = true): Promise<string> {
  const id = randomUUID();
  const file = [{ ...fixture, id, conversation_id: id, title }];
  const body = held ? { fileText: JSON.stringify(file, null, 2) } : { file };
  const r = await request.post(`${clean!.apiUrl}/v1/imports/conversations`, {
    data: { ...body, fileName: 'conversations.json', conversationIds: [id] },
    headers: ONE_CALL,
    timeout: 120_000,
  });
  expect(r.status(), await r.text()).toBe(200);
  const [result] = (await r.json()).results as Array<{ outcome: string; sourceId: string; rawExport: string }>;
  expect(result!.outcome).toBe('created');
  expect(result!.rawExport).toBe(held ? 'held' : 'not_held');
  return result!.sourceId;
}

/** A decision awaiting review quoting `needle` in the source's current text: a mark. */
async function mark(request: APIRequestContext, sourceId: string, needle: string) {
  const text = (await detail(request, sourceId)).currentRevision.contentText;
  const startChar = text.indexOf(needle);
  expect(startChar, `"${needle}" is in the readable copy`).toBeGreaterThanOrEqual(0);
  const r = await request.post(`${clean!.apiUrl}/v1/records`, {
    data: {
      kind: 'decision', title: needle.slice(0, 60), statementMode: 'quoted', statedRole: 'unknown',
      evidence: [{ sourceId, startChar, endChar: startChar + needle.length }],
    },
    headers: ONE_CALL,
  });
  expect(r.status(), await r.text()).toBe(201);
}

/** Without JavaScript the page says the job is under way with a "Check again" link: follow it until it is done. */
async function untilDone(page: Page, javaScriptEnabled: boolean) {
  const done = page.getByTestId('readable-copy-done');
  if (javaScriptEnabled) {
    await expect(done, 'the page refreshes itself when the job is done').toBeVisible({ timeout: 30_000 });
    return;
  }
  await expect(async () => {
    if (!(await done.count())) await page.getByRole('link', { name: 'Check again' }).click();
    await expect(done).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `rcweb_readable_${runId}`, { preload: ['newer-importer.mjs'] });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

for (const javaScriptEnabled of [true, false]) {
  const how = javaScriptEnabled ? 'with JavaScript' : 'without JavaScript';
  // Without JavaScript from the Raw view: the view goes to the page and back.
  const view = javaScriptEnabled ? null : 'raw';
  const suffix = view ? `?view=${view}` : '';

  test(`${how}, on a 360 px phone: the Reader offers a new readable copy, a page says what happens, and asking makes version 2 with the marks moved`, async ({ browser, request }) => {
    const sourceId = await importOne(request, `Readable again ${how} ${runId}`);
    await mark(request, sourceId, MOVED);
    await mark(request, sourceId, LOST);
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 360, height: 740 } });
    const page = await context.newPage();
    try {
      // The Reader: the offer under the views, with the two versions in words.
      await page.goto(web(`/sources/${sourceId}/read${suffix}`));
      const offer = page.getByTestId('readable-again-offer');
      await expect(offer).toContainText('This readable copy was made by version 1 of the conversation importer; POII now runs version 2.');
      const ask = offer.getByRole('button', { name: 'Make a new readable copy with the current importer', exact: true });
      expect((await ask.boundingBox())!.height, 'the button is at least 44 px tall').toBeGreaterThanOrEqual(44);
      if (javaScriptEnabled) {
        await expectNoSeriousAxeFindings(page, 'the Reader with the offer on a phone');
        await expectSoundLayout(page, 'the Reader with the offer on a phone');
      }

      // The page that asks first: nothing happens until its own button is pressed.
      await ask.click();
      await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/readable-copy\\??${view ? `view=${view}` : ''}$`));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Make a new readable copy');
      const confirm = page.getByTestId('readable-copy-confirm');
      await expect(confirm).toContainText('made by version 1 of the conversation importer. POII now runs version 2');
      await expect(confirm).toContainText('they become a new version of this source, version 2. Version 1 stays as it is');
      await expect(confirm).toContainText('Your marks move with it where the words are the same.');
      await expect(confirm).toContainText('Nothing is confirmed, deleted or sent anywhere.');
      await expect(confirm.getByRole('link', { name: 'Cancel', exact: true })).toHaveAttribute('href', `/sources/${sourceId}/read${suffix}`);
      expect((await detail(request, sourceId)).revisionCount, 'opening the page changed nothing').toBe(1);
      if (javaScriptEnabled) {
        await expectNoSeriousAxeFindings(page, 'the page that asks first on a phone');
        await expectSoundLayout(page, 'the page that asks first on a phone');
      }

      // Asking: the job, then what came of it.
      await confirm.getByRole('button', { name: 'Make the new readable copy', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/readable-copy\\?job=[0-9a-f-]{36}${view ? `&view=${view}` : ''}$`), { timeout: 30_000 });
      await untilDone(page, javaScriptEnabled);
      const done = page.getByTestId('readable-copy-done');
      await expect(done).toHaveAttribute('data-code', 'revision_added');
      await expect(done).toContainText('New version made.');
      await expect(done).toContainText('Version 2 is the new readable copy, made by version 2 of the importer. Version 1 stays as it was');
      const rows = page.getByTestId('readable-copy-reanchored').getByRole('listitem');
      await expect(rows).toHaveText(['Passage moved: 1 mark', 'Passage not found: 1 mark']);
      await expect(rows.first()).toHaveAttribute('data-code', 'moved');
      await expect(rows.last()).toHaveAttribute('data-code', 'lost');
      await expect(page.getByTestId('readable-copy-form'), 'nothing more to ask for').toHaveCount(0);
      if (javaScriptEnabled) {
        await expectNoSeriousAxeFindings(page, 'what came of it on a phone');
        await expectSoundLayout(page, 'what came of it on a phone');
      }
      const now = await detail(request, sourceId);
      expect(now.revisionCount).toBe(2);
      expect(now.currentRevision.contentText).toContain(NEWER_WORDS);
      expect(now.currentRevision.textMadeBy).toEqual({ name: 'poii.conversation-import', version: 2, currentVersion: 2 });

      // Back in the Reader, on the new version, in the same view: nothing more is offered.
      await done.getByRole('link', { name: 'Read the new copy', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/read${view ? `\\?view=${view}` : ''}$`));
      await expect(page.getByTestId('raw-export-state')).toHaveAttribute('data-code', 'held');
      await expect(page.getByTestId('readable-again-offer')).toHaveCount(0);
      if (javaScriptEnabled) await expect(page.getByTestId('reading-text')).toContainText(NEWER_WORDS);

      // Asking again from the page itself: nothing to make.
      await page.goto(web(`/sources/${sourceId}/readable-copy`));
      await expect(page.getByTestId('readable-copy-not-offered')).toHaveAttribute('data-code', 'readable_copy_current');
      await expect(page.getByRole('button', { name: 'Make the new readable copy' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test('nothing is offered without a raw export: the Reader shows no offer, and the page says why with no button', async ({ page, request }) => {
  const sourceId = await importOne(request, `Readable again, not held ${runId}`, false);
  await page.goto(web(`/sources/${sourceId}/read`));
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Readable again, not held ${runId}`);
  await expect(page.getByTestId('readable-again-offer')).toHaveCount(0);
  await page.goto(web(`/sources/${sourceId}/readable-copy`));
  const why = page.getByTestId('readable-copy-not-offered');
  await expect(why).toHaveAttribute('data-code', 'not_held');
  await expect(why).toContainText('Raw export not held.');
  await expect(page.getByRole('button', { name: 'Make the new readable copy' })).toHaveCount(0);
  expect((await detail(request, sourceId)).revisionCount).toBe(1);
});
