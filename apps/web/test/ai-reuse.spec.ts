import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// Reused AI results (ADR-0018 §6, step 7) on the finding-decisions page, with the real built API and web app. AI is on
// in a clean install of its own whose API answers the provider hosts with a MOCKED provider (clean-install.ts, `mockAi`;
// mock-ai-provider.mjs): fake keys, and no request ever reaches a real AI provider. Whether a press called the provider
// is read from the ledger (`GET /v1/ai/usage`, its `calls`): a reuse adds no row there.
//
// "Ask every time": the same material twice shows the offer ("Already done on …"), "Use it" sends nothing and spends
// nothing, "Run again" sends at the estimate; a stored answer that goes while the offer is on screen is refused in
// plain words with "Run again"; suggestions rejected before are left out and counted. Under an approval a stored answer
// is used by default, said before the press, with "Run again instead". Without JavaScript on a 360 px phone too.
//
// The tests run in order on the one install and one source: each starts from what the one before left.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
const FIRST = `Decision: keep stored AI answers for ninety days (${runId}).`;
const FIRST_TITLE = `keep stored AI answers for ninety days (${runId})`;
const SECOND = `Decision: say what a stored answer cost then (${runId}).`;
const SECOND_TITLE = `say what a stored answer cost then (${runId})`;
const OFFER_WORDS = /^Already done on \d{1,2} [A-Z][a-z]{2} \d{4} with Anthropic \S+\. It cost (at most )?\$\d+\.\d+ then; using it again costs nothing\.$/;
let clean: CleanInstall | undefined;
let sourceId = '';
let firstPreviewId = '';

const web = (path: string) => `${clean!.webUrl}${path}`;
/** One connection per API call: a kept-alive socket the API closed while the browser worked would be reset on reuse. */
const ONE_CALL = { connection: 'close' };

async function newSource(request: APIRequestContext, title: string, lines: string[]): Promise<string> {
  const content = `${title}.\nThe team met on Tuesday.\n${lines.join('\nLunch is at noon.\n')}\nThat was all.\n`;
  const r = await request.post(`${clean!.apiUrl}/v1/sources`, { data: { title, kind: 'paste', content }, headers: ONE_CALL });
  expect(r.status(), await r.text()).toBe(201);
  return ((await r.json()) as { id: string }).id;
}

/** Calls counted in the ledger this month with Anthropic: a press that reached the provider adds one, a reuse none. */
async function providerCalls(request: APIRequestContext): Promise<number> {
  const r = await request.get(`${clean!.apiUrl}/v1/ai/usage`, { headers: ONE_CALL });
  expect(r.ok(), await r.text()).toBeTruthy();
  const usage = (await r.json()) as { providers: Array<{ provider: string; calls: number }> };
  return usage.providers.find(p => p.provider === 'anthropic')?.calls ?? 0;
}

/** Step 1 of "Ask every time" for the whole source: Prepare preview, then the preview's own address. */
async function preparePreview(page: Page, id = sourceId): Promise<string> {
  await page.goto(web(`/sources/${id}/ai?mode=every_request`));
  await page.getByRole('button', { name: 'Prepare preview', exact: true }).click();
  await expect(page).toHaveURL(/[?&]preview=[0-9a-f-]{36}/, { timeout: 30_000 });
  await expect(page.getByTestId('ai-prompt')).toContainText(FIRST);
  return new URL(page.url()).searchParams.get('preview') ?? '';
}

const sendForm = (page: Page) => page.getByTestId('ai-send-form');

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `rcweb_reuse_${runId}`, { mockAi: true });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('Ask every time, the same text twice: the offer says when and what it cost then; Use it sends nothing and spends nothing; What was sent works', async ({ page, request }) => {
  sourceId = await newSource(request, `Reuse journey ${runId}`, [FIRST, SECOND]);

  await test.step('the first preview has no offer, and Send asks the provider', async () => {
    firstPreviewId = await preparePreview(page);
    await expect(page.getByTestId('ai-reuse-offer')).toHaveCount(0);
    await expect(sendForm(page).getByRole('button', { name: 'Use it', exact: true })).toHaveCount(0);
    const before = await providerCalls(request);
    await sendForm(page).getByRole('button', { name: 'Send exactly this text to Anthropic', exact: true }).click();
    const result = page.getByTestId('ai-result');
    await expect(result).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(result).not.toHaveAttribute('data-reused', /.*/);
    await expect(page.getByTestId('ai-candidates').getByRole('listitem')).toHaveCount(2);
    await expect(page.getByTestId('ai-cost-call')).toContainText('This reply');
    expect(await providerCalls(request)).toBe(before + 1);
  });

  await test.step('the same text again: already done, on which day, with which model, what it cost then; Use it or Run again', async () => {
    await preparePreview(page);
    const offer = page.getByTestId('ai-reuse-offer');
    await expect(offer.locator('strong')).toHaveText(OFFER_WORDS);
    await expect(offer).toContainText('Nothing is sent.');
    await expect(sendForm(page).getByRole('button', { name: 'Use it', exact: true })).toBeVisible();
    await expect(sendForm(page).getByRole('button', { name: 'Run again', exact: true })).toBeVisible();
    await expect(sendForm(page).getByRole('button', { name: /^Send exactly/ })).toHaveCount(0);
    // "Run again" shows the usual estimate, the preview's own.
    const estimate = ((await page.getByTestId('ai-estimate').textContent()) ?? '').split(' · ')[0]!.trim();
    expect(estimate).toMatch(/^\$\d/);
    await expect(page.getByTestId('ai-run-again-estimate')).toContainText(`at most ${estimate} (the estimate above)`);
    await expect(page.getByTestId('ai-run-again-estimate')).toContainText('replaces the stored one');
    await expectNoSeriousAxeFindings(page, 'A preview with a stored answer');
  });

  await test.step('Use it: nothing sent, nothing spent; the drafts await review, Drafted by AI, and nothing is confirmed', async () => {
    const before = await providerCalls(request);
    await sendForm(page).getByRole('button', { name: 'Use it', exact: true }).click();
    const result = page.getByTestId('ai-result');
    await expect(result).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
    await expect(result).toHaveAttribute('data-outcome', 'ok');
    const cost = page.getByTestId('ai-cost');
    await expect(cost.locator('strong')).toHaveText(/^Nothing sent, nothing spent\. Used the answer from \d{1,2} [A-Z][a-z]{2} \d{4}\.$/);
    await expect(cost).not.toContainText('could not be read');
    await expect(page.getByTestId('ai-cost-then')).toContainText('when it was made');
    await expect(page.getByTestId('ai-cost-call')).toHaveCount(0);
    const drafted = page.getByTestId('ai-candidates').getByRole('listitem');
    await expect(drafted).toHaveCount(2);
    for (const item of await drafted.all()) {
      await expect(item).toContainText('Awaiting review');
      await expect(item).toContainText('Drafted by AI');
    }
    await expect(result).toContainText('Each is saved awaiting review and counts only once a person confirms it.');
    await expect(page.getByTestId('ai-reuse-left-out')).toHaveCount(0);
    await expect(page.getByTestId('ai-sent-reuse')).toContainText('Nothing was sent this time.');
    await expectNoSeriousAxeFindings(page, 'A reply that used a stored answer');
    expect(await providerCalls(request), 'Use it never calls the provider').toBe(before);
  });

  await test.step('the drafts are candidates, never confirmed records', async () => {
    const records = await request.get(`${clean!.apiUrl}/v1/records`, { headers: ONE_CALL });
    expect(records.ok()).toBeTruthy();
    const items = (await records.json()) as Array<{ title: string; reviewState: string }>;
    const mine = items.filter(r => r.title.includes(FIRST_TITLE) || r.title.includes(SECOND_TITLE));
    expect(mine).toHaveLength(4);
    expect(new Set(mine.map(r => r.reviewState))).toEqual(new Set(['candidate']));
  });

  await test.step('What was sent: the request that made the stored answer, on its own page', async () => {
    const link = page.getByTestId('ai-sent-link');
    await expect(link).toHaveAttribute('href', `/sources/${sourceId}/ai/sent/${firstPreviewId}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/ai/sent/${firstPreviewId}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What was sent to AI');
    await expect(page.getByTestId('ai-sent-text')).toContainText(FIRST);
    await expect(page.getByTestId('ai-sent-mode')).toHaveAttribute('data-code', 'every_request');
  });
});

test('Run again sends the same text and shows what it cost', async ({ page, request }) => {
  await preparePreview(page);
  await expect(page.getByTestId('ai-reuse-offer')).toBeVisible();
  const before = await providerCalls(request);
  await sendForm(page).getByRole('button', { name: 'Run again', exact: true }).click();
  const result = page.getByTestId('ai-result');
  await expect(result).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
  await expect(result).not.toHaveAttribute('data-reused', /.*/);
  await expect(page.getByTestId('ai-cost-call')).toContainText('This reply');
  await expect(page.getByTestId('ai-cost-day')).toBeVisible();
  await expect(page.getByTestId('ai-sent-reuse')).toHaveCount(0);
  expect(await providerCalls(request), 'Run again calls the provider once').toBe(before + 1);
});

test('suggestions rejected before are left out of a reused answer, and counted in words', async ({ page, request }) => {
  const records = await request.get(`${clean!.apiUrl}/v1/records?reviewState=candidate`, { headers: ONE_CALL });
  const rejectable = ((await records.json()) as Array<{ id: string; title: string }>).filter(r => r.title.includes(SECOND_TITLE));
  expect(rejectable.length).toBeGreaterThan(0);
  const rejected = await request.post(`${clean!.apiUrl}/v1/records/${rejectable[0]!.id}/reject`, { data: { reason: 'Not a decision.' }, headers: ONE_CALL });
  expect(rejected.ok(), await rejected.text()).toBeTruthy();

  await preparePreview(page);
  await sendForm(page).getByRole('button', { name: 'Use it', exact: true }).click();
  await expect(page.getByTestId('ai-result')).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
  const drafted = page.getByTestId('ai-candidates').getByRole('listitem');
  await expect(drafted).toHaveCount(1);
  await expect(drafted).toContainText(FIRST_TITLE);
  const leftOut = page.getByTestId('ai-reuse-left-out');
  await expect(leftOut).toHaveAttribute('data-count', '1');
  await expect(leftOut).toContainText('1 suggestion rejected before was left out.');
});

test('the stored answer goes while the offer is on screen: nothing was sent, said in plain words, and Run again sends', async ({ page, request }) => {
  await preparePreview(page);
  await expect(page.getByTestId('ai-reuse-offer')).toBeVisible();
  // Marking the source never send to AI deletes every stored answer made from it (ADR-0018 §6); allowing it again
  // does not bring the answer back.
  for (const aiAllowed of [false, true]) {
    const r = await request.patch(`${clean!.apiUrl}/v1/sources/${sourceId}`, { data: { aiAllowed }, headers: ONE_CALL });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  const before = await providerCalls(request);
  await sendForm(page).getByRole('button', { name: 'Use it', exact: true }).click();
  const problem = page.getByTestId('ai-send-problem');
  await expect(problem).toHaveAttribute('data-code', 'reuse_unavailable', { timeout: 30_000 });
  await expect(problem).toContainText('Nothing was sent.');
  await expect(page.getByTestId('ai-send-explanation')).toHaveText(
    'The stored answer is no longer held, so nothing was sent and this preview can still be used. Run again asks the provider for a new answer, at the usual price.',
  );
  await expect(page.getByTestId('ai-reuse-offer')).toHaveCount(0);
  await expect(sendForm(page).getByRole('button', { name: 'Use it', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('ai-result')).toHaveCount(0);
  expect(await providerCalls(request)).toBe(before);
  await expectNoSeriousAxeFindings(page, 'The stored answer is no longer held');

  await sendForm(page).getByRole('button', { name: 'Run again', exact: true }).click();
  await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
  await expect(page.getByTestId('ai-cost-call')).toContainText('This reply');
  expect(await providerCalls(request), 'the same preview, sent once').toBe(before + 1);
});

test('under Ask once a stored answer is used by default, said before the press; Run again instead asks the provider', async ({ page, request }) => {
  const consentsOf = async () => {
    const r = await request.get(`${clean!.apiUrl}/v1/ai/consents`, { headers: ONE_CALL });
    expect(r.ok()).toBeTruthy();
    return ((await r.json()) as { consents: Array<{ state: string; calls: number; spentUsd: number }> }).consents.filter(c => c.state === 'in_force');
  };

  await test.step('before approving: a stored answer is used when POII holds one, at no cost; or approve and run again', async () => {
    await page.goto(web(`/sources/${sourceId}/ai?mode=once`));
    const form = page.getByTestId('ai-run-form');
    await expect(form).toHaveAttribute('data-intent', 'approve');
    await expect(page.getByTestId('ai-run-reuse-note')).toContainText(
      'If POII already holds an answer for exactly this text and model, Approve and find decisions uses it: nothing is sent and it costs nothing.',
    );
    await expect(page.getByTestId('ai-run-reuse-note')).toContainText('Approve and run again asks Anthropic for a new answer, at the usual price.');
    await expect(form.getByRole('button', { name: 'Approve and run again', exact: true })).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'Ask once, with the stored answer said before the press');
  });

  await test.step('Approve and find decisions: the stored answer is used; nothing sent, nothing spent, the approval untouched', async () => {
    const before = await providerCalls(request);
    await page.getByTestId('ai-run-form').getByRole('button', { name: 'Approve and find decisions', exact: true }).click();
    const result = page.getByTestId('ai-result');
    await expect(result).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
    await expect(result).toHaveAttribute('data-mode', 'once');
    await expect(page.getByTestId('ai-cost').locator('strong')).toHaveText(/^Nothing sent, nothing spent\. Used the answer from /);
    await expect(page.getByTestId('ai-cost')).not.toContainText('could not be read');
    await expect(page.getByTestId('ai-cost-then')).toContainText('nor against your approval’s own');
    await expect(page.getByTestId('ai-result-approval-note')).toContainText('nothing counted against its limit');
    await expect(page.getByTestId('ai-result-approval-note')).toContainText('It confirms nothing');
    await expect(page.getByTestId('ai-candidates')).toContainText('Drafted by AI');
    await expect(page.getByTestId('ai-candidates')).toContainText('Awaiting review');
    await expect(page.getByTestId('ai-sent-text')).toContainText(FIRST);
    await expect(page.getByTestId('ai-consent-line')).toHaveAttribute('data-mode', 'once');
    await expectNoSeriousAxeFindings(page, 'A stored answer used under an approval');
    expect(await providerCalls(request)).toBe(before);
    const [consent] = await consentsOf();
    expect(consent?.calls, 'a reuse is not a call under the approval').toBe(0);
    expect(consent?.spentUsd).toBe(0);
  });

  await test.step('Run again instead, from the reply: the provider is asked under the approval, with its part of the cost', async () => {
    const before = await providerCalls(request);
    await page.getByTestId('ai-run-again-form').getByRole('button', { name: 'Run again instead', exact: true }).click();
    const result = page.getByTestId('ai-result');
    await expect(result).not.toHaveAttribute('data-reused', /.*/, { timeout: 30_000 });
    await expect(result).toHaveAttribute('data-outcome', 'ok');
    await expect(page.getByTestId('ai-cost-consent')).toContainText('Under your approval');
    expect(await providerCalls(request)).toBe(before + 1);
    expect((await consentsOf())[0]?.calls).toBe(1);
  });

  await test.step('with the approval in force: the same said before the press, and Run again instead straight away', async () => {
    await page.goto(web(`/sources/${sourceId}/ai`));
    const form = page.getByTestId('ai-run-form');
    await expect(form).toHaveAttribute('data-intent', 'consent');
    await expect(page.getByTestId('ai-run-reuse-note')).toContainText('Find decisions uses it: nothing is sent and it costs nothing, not even against your approval’s limit.');
    const before = await providerCalls(request);
    await form.getByRole('button', { name: 'Run again instead', exact: true }).click();
    await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('ai-result')).not.toHaveAttribute('data-reused', /.*/);
    await expect(page.getByTestId('ai-cost-consent')).toBeVisible();
    expect(await providerCalls(request)).toBe(before + 1);
  });
});

/** A context without JavaScript, at a phone's width, against the clean install. */
async function phoneWithoutScript(browser: Browser) {
  return browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
}

test('without JavaScript, on a 360 px phone: the offer, Use it, Run again, the stored answer gone, and Run again instead', async ({ browser, request }) => {
  const context = await phoneWithoutScript(browser);
  const page = await context.newPage();
  try {
    await test.step('Use it: the form posts and the page comes back with the reply', async () => {
      await preparePreview(page);
      await expect(page.getByTestId('ai-reuse-offer').locator('strong')).toHaveText(OFFER_WORDS);
      await expectSoundLayout(page, 'a preview with a stored answer on a phone');
      const before = await providerCalls(request);
      await sendForm(page).getByRole('button', { name: 'Use it', exact: true }).click();
      await expect(page.getByTestId('ai-result')).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
      await expect(page.getByTestId('ai-cost').locator('strong')).toHaveText(/^Nothing sent, nothing spent\./);
      await expect(page.getByTestId('ai-candidates')).toContainText('Drafted by AI');
      await expectSoundLayout(page, 'a reply that used a stored answer on a phone');
      expect(await providerCalls(request)).toBe(before);
      await page.getByTestId('ai-sent-link').click();
      await expect(page.getByTestId('ai-sent-text')).toContainText(FIRST);
    });

    await test.step('Run again: sends, with what it cost', async () => {
      await preparePreview(page);
      const before = await providerCalls(request);
      await sendForm(page).getByRole('button', { name: 'Run again', exact: true }).click();
      await expect(page.getByTestId('ai-cost-call')).toContainText('This reply', { timeout: 30_000 });
      await expectSoundLayout(page, 'Run again on a phone');
      expect(await providerCalls(request)).toBe(before + 1);
    });

    await test.step('under the approval: a stored answer used, then Run again instead from the reply', async () => {
      await page.goto(web(`/sources/${sourceId}/ai`));
      await expect(page.getByTestId('ai-run-form')).toHaveAttribute('data-intent', 'consent');
      await expect(page.getByTestId('ai-run-reuse-note')).toBeVisible();
      await expectSoundLayout(page, 'Find decisions under an approval on a phone');
      await page.getByTestId('ai-run-form').getByRole('button', { name: 'Find decisions', exact: true }).click();
      await expect(page.getByTestId('ai-result')).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
      await expectSoundLayout(page, 'a stored answer under an approval on a phone');
      const before = await providerCalls(request);
      await page.getByTestId('ai-run-again-form').getByRole('button', { name: 'Run again instead', exact: true }).click();
      await expect(page.getByTestId('ai-cost-consent')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('ai-result')).not.toHaveAttribute('data-reused', /.*/);
      expect(await providerCalls(request)).toBe(before + 1);
    });

    await test.step('the stored answer gone: the plain sentence, and Run again sends', async () => {
      await preparePreview(page);
      for (const aiAllowed of [false, true]) {
        const r = await request.patch(`${clean!.apiUrl}/v1/sources/${sourceId}`, { data: { aiAllowed }, headers: ONE_CALL });
        expect(r.ok(), await r.text()).toBeTruthy();
      }
      await sendForm(page).getByRole('button', { name: 'Use it', exact: true }).click();
      await expect(page.getByTestId('ai-send-problem')).toHaveAttribute('data-code', 'reuse_unavailable', { timeout: 30_000 });
      await expect(page.getByTestId('ai-send-explanation')).toContainText('The stored answer is no longer held, so nothing was sent');
      await expectSoundLayout(page, 'the stored answer no longer held on a phone');
      await sendForm(page).getByRole('button', { name: 'Run again', exact: true }).click();
      await expect(page.getByTestId('ai-cost-call')).toContainText('This reply', { timeout: 30_000 });
    });
  } finally {
    await context.close();
  }
});
