import type { APIRequestContext, Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { SUNDAY } from './first-use-sample';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Home (ADR-0023 §4; Start until then), the current picture and the record's story (ADR-0015 §3), against the real
// built API and web app.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
let clean: CleanInstall | undefined;

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** Selects words of the text being read, as a person does with the pointer. */
async function selectText(page: Page, words: string) {
  await page.locator('#reading-text').evaluate((root, text) => {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
      const node = el.firstChild;
      const at = (node?.textContent ?? '').indexOf(text);
      if (node && at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
    }
    throw new Error(`not found: ${text}`);
  }, words);
}

test('first use on an empty install: try the backup sample, confirm its decision, mark the open question, see the current picture', async ({ page }) => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the empty database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `start_${runId}`);

  await page.goto(`${clean.webUrl}/`);
  await expect(page).toHaveTitle(/^Home\b/);
  await expect(page.getByRole('heading', { level: 1, name: /^POII keeps what you said/ })).toBeVisible();
  await expect(page.getByTestId('start-bring')).toBeVisible();
  await expect(page.getByTestId('start-first')).toBeVisible();
  await expect(page.getByTestId('start-decided')).toContainText('Nothing is confirmed as decided yet.');
  // Home says what POII is for, and says honestly that this is a first visit: there is nothing to compare with.
  await expect(page.getByTestId('home-purpose')).toHaveText(
    'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.',
  );
  await expect(page.getByTestId('start-changed').getByRole('heading', { level: 2 })).toHaveText('Since your last visit');
  await expect(page.getByTestId('home-first-visit')).toHaveText(
    'This is your first visit, so there is no earlier one to compare with. Nothing changed in the last seven days.',
  );
  await expect(page.getByTestId('start-since')).toHaveCount(0);
  // With nothing in POII yet, bringing something in is the page's one main action.
  await expect(page.getByTestId('start-bring').getByRole('link', { name: 'Paste a chat' })).toHaveClass('button');
  await expect(page.getByTestId('start-ask-form').getByRole('button', { name: 'Send', exact: true })).toHaveClass(/secondary/);

  // The two first steps: side by side on a computer; on a phone under each other, both above the docked message box, its
  // controls saying their whole words.
  const bring = page.getByTestId('start-bring');
  const sample = page.getByTestId('start-try');
  await expect(bring.getByRole('heading', { level: 2 })).toHaveText('Bring in a conversation');
  await expect(bring.getByRole('link')).toHaveText(['Paste a chat', 'Upload a file', 'Open an export']);
  await expect(sample.getByRole('heading', { level: 2 })).toHaveText('Try a sample first');
  await page.setViewportSize({ width: 1440, height: 900 });
  const [bringWide, sampleWide] = [(await bring.boundingBox())!, (await sample.boundingBox())!];
  expect(sampleWide.y, 'side by side on a computer').toBe(bringWide.y);
  expect(sampleWide.x).toBeGreaterThanOrEqual(bringWide.x + bringWide.width);
  expect(sampleWide.y + sampleWide.height, 'on the first screen of a computer').toBeLessThanOrEqual(900);
  await expectSoundLayout(page, 'Home with nothing in POII, on a computer');
  await page.setViewportSize({ width: 390, height: 844 });
  const box = page.getByTestId('start-ask-poii');
  await expect(box).toHaveCSS('position', 'fixed');
  const chipsTop = (await page.getByTestId('ask-chips').boundingBox())!.y;
  for (const [name, control] of [
    ['Open an export', bring.getByRole('link', { name: 'Open an export' })],
    ['the sample', sample.getByRole('button', { name: 'Try a sample conversation' })],
  ] as const) {
    const at = (await control.boundingBox())!;
    expect(at.y + at.height, `${name} is above the docked box on the first screen of a phone`).toBeLessThanOrEqual(chipsTop);
  }
  expect(await page.getByTestId('ask-menu-button').locator('[data-how="without_ai"] > span').evaluate(el => el.scrollWidth - el.clientWidth), 'its words are not cut').toBeLessThanOrEqual(0);
  expect(
    await page.getByTestId('home-look-in').evaluate((el: HTMLSelectElement) => {
      const style = getComputedStyle(el);
      const pen = document.createElement('canvas').getContext('2d')!;
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - pen.measureText(el.selectedOptions[0]!.text).width;
    }),
    '"All of my workspace" is not cut',
  ).toBeGreaterThanOrEqual(-0.5);
  await expectSoundLayout(page, 'Home with nothing in POII, on a phone');
  await expectNoSeriousAxeFindings(page, 'Home with nothing in POII, on a phone');
  await page.setViewportSize({ width: 1280, height: 720 });

  // The second sample, the backup time, from its own, quieter button.
  await page.getByRole('button', { name: 'Another sample: choosing a backup time' }).click();
  await expect(page).toHaveURL(/\/read\?notice=sample/);
  await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
  await expect(page.getByTestId('message')).toHaveCount(3);
  await expect(page.getByTestId('mark-tag')).toHaveCount(1);

  // Confirm the one suggestion.
  await page.getByRole('link', { name: /^Decision, awaiting review: Run the nightly backup at 02:30 UTC$/ }).click();
  await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/notice=confirmed/);
  await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');

  // Mark the open question by selecting it.
  const question = 'Open question: who checks that the backup actually worked?';
  await page.getByTestId('mark-close').click();
  await expect(page).not.toHaveURL(/mark=/);
  await expect(page.getByTestId('reader')).toBeVisible();
  await selectText(page, question);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Open question' }).click();
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);

  // Home now says what is decided and what waits.
  await page.goto(`${clean.webUrl}/`);
  await expect(page.getByTestId('start-continue')).toBeVisible();
  // What is decided now is one line (owner decision 22): how many; the decision itself is under "Since your last
  // visit" (below) and in the picture it leads to.
  await expect(page.getByTestId('start-decided')).toContainText('One decision is current.');
  await expect(page.getByTestId('start-waiting')).toContainText('1 suggestion is waiting for your review');
  await expect(page.getByTestId('start-changed')).toContainText('Run the nightly backup at 02:30 UTC');

  // The current picture: decided now, still open, waiting; and the way back to where it was said.
  await page.getByTestId('start-decided').getByRole('link', { name: 'See the whole picture' }).click();
  await expect(page).toHaveURL(/\/picture$/);
  await expect(page.getByTestId('picture-decided')).toContainText('Run the nightly backup at 02:30 UTC');
  await expect(page.getByTestId('picture-open')).toContainText(question);
  await expect(page.getByTestId('picture-waiting')).toContainText(question);
  await expect(page.getByTestId('picture-changed')).toContainText('Confirmed');
  await page.getByTestId('picture-decided').getByRole('link', { name: 'Read it where it was said' }).click();
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText('Run the nightly backup at 02:30 UTC');

  // Trying the sample again changes nothing: still one decision, no second suggestion.
  await page.goto(`${clean.webUrl}/sources`);
  // Counted in the page itself: the menu's "Recent" names the same source once more.
  await expect(page.getByRole('main').getByRole('link', { name: 'Sample: choosing a backup time', exact: true })).toHaveCount(1);
});

test('the sample offered first is the plant sale: one suggestion, the Saturday date, and Sunday then replaces it; asked again, nothing is added', async ({ browser }) => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the empty database of the clean install');
  await clean?.stop();
  clean = await startCleanInstall(databaseUrl!, `sample_${runId}`);
  // Without JavaScript: a plain form, whose button sends no name.
  const plain = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const first = await plain.newPage();
  await first.goto(`${clean.webUrl}/`);
  await first.getByRole('button', { name: 'Try a sample conversation' }).click();
  await expect(first).toHaveURL(/\/read\?notice=sample-replaced/);
  const reading = first.url().replace(/\?.*$/, '');
  await expect(first.getByTestId('notice')).toHaveText(
    'This is a made-up sample conversation. One suggestion is already marked: open its label and confirm it. Then read on: a later message changes the day. Mark that decision too, and say that it replaces the first.',
  );
  await plain.close();

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(reading);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sample: planning a plant sale');
  await expect(page.getByTestId('mark-tag')).toHaveCount(1);
  await page.getByRole('link', { name: /^Decision, awaiting review: Hold the plant sale on Saturday 14 June$/ }).click();
  await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page).toHaveURL(/notice=confirmed/);

  // The next step the chat asks for: the later decision, which replaces the one just confirmed.
  await page.getByTestId('mark-close').click();
  await expect(page).not.toHaveURL(/mark=/);
  for (const fold of await page.getByTestId('fold').all()) await fold.locator('summary').click();
  await selectText(page, SUNDAY);
  await page.getByTestId('select-to-mark').getByRole('link', { name: 'Decision' }).click();
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(/notice=marked/);
  await page.getByTestId('mark-replace-form').getByRole('radio', { name: /Saturday 14 June/ }).check();
  await page.getByTestId('mark-replace-form').getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
  await expect(page).toHaveURL(/notice=confirmed-replacing/);

  // From "New here?": the same sample again adds nothing and says so; the other sample is there too, with its own chat.
  await page.goto(`${clean.webUrl}/`);
  const newHere = page.getByTestId('start-new-here');
  await newHere.getByRole('button', { name: 'Try the two-minute sample conversation' }).click();
  await expect(page).toHaveURL(`${reading}?notice=deduplicated`);
  await expect(page.getByTestId('mark-tag')).toHaveCount(2);
  await page.goto(`${clean.webUrl}/`);
  await newHere.getByRole('button', { name: 'Another sample: choosing a backup time' }).click();
  await expect(page).toHaveURL(/\/read\?notice=sample/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sample: choosing a backup time');
  await expect(page.getByTestId('mark-tag')).toHaveCount(1);
  await context.close();
});

test('a record tells its story: where it came from, what happened, and the way back to the passage', async ({ page, request }) => {
  const content = `Story probe ${runId}\nWe pay invoices within 14 days.\nLate fees are waived for the first month.\n`;
  const source = await post(request, '/v1/sources', { title: `Story ${runId}`, kind: 'paste', content });
  const needle = 'We pay invoices within 14 days.';
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: `Invoices within 14 days (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }],
  });
  const fees = 'Late fees are waived for the first month.';
  await post(request, '/v1/records', {
    kind: 'fact', title: `Fees waived (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: content.indexOf(fees), endChar: content.indexOf(fees) + fees.length }],
  });
  await post(request, `/v1/records/${record.id}/confirm`, { note: 'Agreed with finance.' }, 200);

  await page.goto(`/records/${record.id}`);
  const story = page.getByTestId('record-story');
  await expect(story.getByTestId('story-now')).toContainText('Confirmed');
  await expect(story.locator('blockquote')).toHaveText(needle);
  await expect(story.getByTestId('story-timeline').getByRole('listitem')).toHaveCount(2);
  await expect(story.getByTestId('story-timeline')).toContainText('Confirmed by');
  await expect(story.getByTestId('story-timeline')).toContainText('Agreed with finance.');
  await expect(story.getByTestId('story-related')).toContainText(`Fees waived (${runId})`);
  await story.getByTestId('story-read').click();
  await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText(`Invoices within 14 days (${runId})`);
});

test('what changed since a date: only changes from that day on', async ({ page, request }) => {
  const content = `Changes probe ${runId}\nThe office closes at six.\n`;
  const source = await post(request, '/v1/sources', { title: `Changes ${runId}`, kind: 'paste', content });
  const needle = 'The office closes at six.';
  await post(request, '/v1/records', {
    kind: 'fact', title: `Office closes at six (${runId})`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar: content.indexOf(needle), endChar: content.indexOf(needle) + needle.length }],
  });
  const today = new Date().toISOString().slice(0, 10);
  await page.goto(`/picture?since=${today}`);
  // The day in words, as everywhere else ("Thu 3 Dec"), not as the address has it.
  await expect(page.getByTestId('picture-changed').getByRole('heading')).toHaveText(/^What changed since \w{3} \d{1,2} \w{3}$/);
  await expect(page.getByTestId('picture-changed')).toContainText(`Office closes at six (${runId})`);
  await page.goto('/picture?since=2999-01-01');
  await expect(page.getByTestId('picture-changed')).toContainText('Nothing changed since 1 Jan 2999.');
});
