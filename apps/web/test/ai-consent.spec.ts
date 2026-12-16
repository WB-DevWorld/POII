import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// AI consent modes (ADR-0019) on the finding-decisions page, "Your AI approvals" on AI spending, and "What was sent",
// with the real built API and web app. AI is on in a clean install of its own whose API answers the provider hosts
// with a MOCKED provider (clean-install.ts, `mockAi`; mock-ai-provider.mjs): fake keys, and no request ever reaches a
// real AI provider. Under local-owner (as in CI) the owner may approve once but not give a standing approval, which
// needs the password entered again: ai-consent.signin.spec.ts gives one under local-signin.
//
// The tests run in order on the one install: each starts from what the one before left (an approval given, used,
// refused, replaced, withdrawn). The API's own rules: apps/api/test/ai.consent*.api.test.ts.
//
// ADR-0018 §6: a send under an approval uses a stored answer for exactly the same text when POII holds one, which
// sends and spends nothing. The tests below that send the same source again are about sending (a call under the
// approval, its limit, its uses), so they press "Run again instead" or "Approve and run again"; ai-reuse.spec.ts covers
// the stored answers themselves.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
const DECISION = `Decision: ship the consent screens on Friday (${runId}).`;
const DECISION_TITLE = `ship the consent screens on Friday (${runId})`;
let clean: CleanInstall | undefined;
let sourceId = '';

const web = (path: string) => `${clean!.webUrl}${path}`;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${clean!.apiUrl}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function newSource(request: APIRequestContext, title: string): Promise<string> {
  const content = `${title}.\nThe team met on Tuesday.\n${DECISION}\nLunch is at noon.\n`;
  return (await post(request, '/v1/sources', { title, kind: 'paste', content })).id as string;
}

const modeLink = (page: Page, mode: string) => page.locator(`[data-testid="ai-ask-mode"][data-mode="${mode}"]`);

/**
 * Without JavaScript the form posts and the page comes back drawn whole; with it, the form answers in place. "Approve and
 * run again" asks the provider even when POII holds a stored answer for the same text (ADR-0018 §6).
 */
async function approveOnce(page: Page, button: 'Approve and find decisions' | 'Approve and run again' = 'Approve and find decisions') {
  const form = page.getByTestId('ai-run-form');
  await expect(form).toHaveAttribute('data-intent', 'approve');
  await form.getByRole('button', { name: button, exact: true }).click();
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `consent_${runId}`, { mockAi: true });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('Ask once: the page starts in Ask every time; the once form shows the scope; approving finds decisions, with the approval’s part of the cost and what was sent', async ({ page, request }) => {
  sourceId = await newSource(request, `Consent journey ${runId}`);

  await test.step('the page starts in Ask every time, with no standing approval offered', async () => {
    await page.goto(web(`/ai/check/${sourceId}`));
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.getByTestId('ai-ask-mode')).toHaveCount(2);
    await expect(modeLink(page, 'every_request')).toHaveAttribute('aria-current', 'true');
    await expect(modeLink(page, 'every_request')).toContainText('Ask every time');
    await expect(modeLink(page, 'once')).toContainText('Ask once');
    await expect(modeLink(page, 'standing')).toHaveCount(0);
    // What will be sent comes first, prepared on arrival.
    await expect(page.getByRole('heading', { name: 'What will be sent' })).toBeVisible();
    await expect(page.getByTestId('ai-prompt')).toContainText(DECISION);
  });

  await test.step('Ask once shows the whole scope, the limit filled in and the end', async () => {
    await modeLink(page, 'once').click();
    await expect(page).toHaveURL(/[?&]mode=once/);
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'once');
    await expect(modeLink(page, 'once')).toHaveAttribute('aria-current', 'true');
    const scope = page.getByTestId('ai-once-scope-list');
    await expect(scope).toContainText(`Consent journey ${runId}`);
    await expect(scope).toContainText('Finding decisions');
    await expect(page.getByTestId('ai-once-model')).toContainText('Anthropic · Standard');
    await expect(page.getByTestId('ai-per-request-max')).toHaveText(/^\$\d/);
    await expect(page.getByTestId('ai-once-left')).toContainText('today');
    await expect(page.locator('#ai-ceiling')).toHaveValue('1.00');
    await expect(page.locator('#ai-expiry')).toHaveValue('24');
    await expect(page.locator('#ai-expiry option:checked')).toHaveText('24 hours');
    await expect(page.getByRole('button', { name: 'Approve and find decisions', exact: true })).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'Ask once, before approving');
  });

  await test.step('approving finds decisions: drafts awaiting review, the cost with the approval’s part, and what was sent', async () => {
    await approveOnce(page);
    const result = page.getByTestId('ai-result');
    await expect(result).toBeVisible({ timeout: 30_000 });
    await expect(result).toHaveAttribute('data-mode', 'once');
    await expect(result).toHaveAttribute('data-outcome', 'ok');
    const drafted = page.getByTestId('ai-candidates').getByRole('listitem');
    await expect(drafted).toHaveCount(1);
    await expect(drafted).toContainText(DECISION_TITLE);
    await expect(drafted).toContainText('Awaiting review');
    await expect(drafted).toContainText('Drafted by AI');
    await expect(page.getByTestId('ai-result-approval-note')).toContainText('It confirms nothing');
    await expect(page.getByTestId('ai-cost-call')).toContainText('This reply');
    await expect(page.getByTestId('ai-cost-consent')).toContainText('Under your approval');
    await expect(page.getByTestId('ai-cost-consent')).toContainText('left of its limit of $1.00');
    const sent = page.getByTestId('ai-sent');
    await expect(sent.getByTestId('ai-sent-text')).toBeVisible();
    await expect(sent.getByTestId('ai-sent-text')).toContainText(DECISION);
    await expect(sent.getByTestId('ai-sent-proof'), 'the sha256, under Technical details').toHaveText(/^[0-9a-f]{64}$/);
    await expect(sent).toContainText('no other text');
    // The page is drawn again with the new approval's line above the reply.
    await expect(page.getByTestId('ai-consent-line')).toHaveAttribute('data-mode', 'once');
    await expectNoSeriousAxeFindings(page, 'Ask once, after approving');
  });

  await test.step('the draft is a candidate, never a confirmed record', async () => {
    const records = await request.get(`${clean!.apiUrl}/v1/records?reviewState=candidate`);
    expect(records.ok()).toBeTruthy();
    const items = (await records.json()) as Array<{ title: string; reviewState: string }>;
    expect(items.filter(r => r.title.includes(DECISION_TITLE)).map(r => r.reviewState)).toEqual(['candidate']);
  });

  await test.step('"What was sent" on its own page', async () => {
    await page.getByTestId('ai-sent-link').click();
    await expect(page).toHaveURL(new RegExp(`/ai/sent/[0-9a-f-]{36}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What was sent');
    await expect(page.getByTestId('ai-sent-model')).toContainText('Anthropic');
    await expect(page.getByTestId('ai-sent-mode')).toHaveAttribute('data-code', 'once');
    await expect(page.getByTestId('ai-sent-mode')).toContainText('Ask once');
    await expect(page.getByTestId('ai-sent-consent')).toBeVisible();
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
    await expectNoSeriousAxeFindings(page, 'What was sent');
  });
});

test('with an approval in force the page starts in Ask once: its line, Find decisions under it, Ask every time instead, and Withdraw', async ({ page }) => {
  await page.goto(web(`/ai/check/${sourceId}`));
  await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'once');
  const line = page.getByTestId('ai-consent-line');
  await expect(line).toContainText('Ask once');
  await expect(line).toContainText('This source');
  await expect(page.getByTestId('ai-consent-spent')).toContainText('spent over 1 AI call');
  await expect(page.getByTestId('ai-consent-spent')).toContainText('left of its limit of $1.00');
  await expect(page.getByTestId('ai-run-form')).toHaveAttribute('data-intent', 'consent');

  await test.step('Run again instead sends under the approval without asking (the same text: a stored answer would be used otherwise)', async () => {
    await page.getByTestId('ai-run-form').getByRole('button', { name: 'Run again instead', exact: true }).click();
    await expect(page.getByTestId('ai-result')).toHaveAttribute('data-mode', 'once', { timeout: 30_000 });
    await expect(page.getByTestId('ai-cost-consent')).toBeVisible();
  });

  await test.step('Ask every time instead: the preview steps, for this run, with the approval kept', async () => {
    await page.getByTestId('ai-ask-every-time').click();
    await expect(page).toHaveURL(/[?&]mode=every_request/);
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.getByRole('heading', { name: 'What will be sent' })).toBeVisible();
    await expect(page.getByTestId('ai-every-time-note')).toContainText('stays in force');
    await expect(page.getByTestId('ai-prompt')).toContainText(DECISION);
  });

  await test.step('Withdraw ends it at once: the page asks every time again', async () => {
    await page.goto(web(`/ai/check/${sourceId}`));
    await page.getByTestId('ai-withdraw-form').getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page, 'back on "Check before it is sent" for the same file').toHaveURL(new RegExp(`/ai/check/${sourceId}\\?withdrawn=`));
    await expect(page.getByTestId('ai-withdrawn')).toContainText('Your approval is withdrawn');
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.getByTestId('ai-consent-line')).toHaveCount(0);
  });
});

test('a refusal in plain words: a limit too low sends nothing; approving again fills in a higher limit and replaces the approval', async ({ page }) => {
  await page.goto(web(`/ai/check/${sourceId}?mode=once`));
  await page.locator('#ai-ceiling').fill('0.01');
  // A stored answer would be used at no cost, and no limit would be passed: ask the provider.
  await approveOnce(page, 'Approve and run again');
  const problem = page.getByTestId('ai-run-problem');
  await expect(problem).toHaveAttribute('data-code', 'consent_out_of_scope', { timeout: 30_000 });
  await expect(problem).toHaveAttribute('data-reason', 'ceiling');
  await expect(problem).toContainText('Nothing was sent.');
  const words = page.getByTestId('ai-refusal-words');
  await expect(words).toContainText('This request could pass your approval’s own limit');
  await expect(words).toContainText('Approve again with a higher limit, or ask every time instead.');
  await expect(words).not.toContainText('consent_');
  await expect(page.getByTestId('ai-approval-given')).toBeVisible();
  await expect(page.getByTestId('ai-result')).toHaveCount(0);
  const again = page.getByTestId('ai-approve-again');
  await expect(again).toHaveAttribute('href', /[?&]ceiling=\d+\.\d{2}(&|#|$)/);
  await expect(again).toHaveAttribute('href', /[?&]replaces=[0-9a-f-]{36}/);
  await expectNoSeriousAxeFindings(page, 'A refusal under an approval');

  await again.click();
  await expect(page.getByTestId('ai-approve-again-note')).toContainText('This replaces your earlier approval');
  await expect(page.locator('#ai-ceiling')).not.toHaveValue('0.01');
  // A call under the new approval: AI spending lists it among its uses.
  await approveOnce(page, 'Approve and run again');
  await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
  await expect(page.getByTestId('ai-cost-consent')).toBeVisible();
});

test('Your AI approvals on AI spending: the one in force, the ended ones and why, its uses and what was sent, and Withdraw', async ({ page }) => {
  await page.goto(web('/settings/ai'));
  const approvals = page.getByTestId('ai-approvals');
  await expect(approvals.getByRole('heading', { name: 'Your AI approvals' })).toBeVisible();
  const inForce = page.getByTestId('ai-approvals-in-force').getByTestId('ai-approval');
  await expect(inForce).toHaveCount(1);
  await expect(inForce).toHaveAttribute('data-mode', 'once');
  await expect(inForce).toContainText(`Consent journey ${runId}`);
  // ADR-0023 §6: a card leads with what the approval covers; its kind comes after.
  await expect(inForce.locator('p').first().locator(':scope > :first-child')).toContainText(`Consent journey ${runId}`);
  await expect(inForce.locator('[data-code="once"]')).toHaveText('Ask once');
  const ended = page.getByTestId('ai-approvals-ended').getByTestId('ai-approval-end');
  await expect(ended.filter({ hasText: 'Withdrawn' })).toHaveCount(1);
  await expect(ended.filter({ hasText: 'Replaced' })).toHaveCount(1);
  // Under local-owner a standing approval cannot be given here: it needs the password entered again.
  await expect(page.getByTestId('standing-not-here')).toBeVisible();
  await expect(page.getByTestId('standing-form')).toHaveCount(0);
  await expectNoSeriousAxeFindings(page, 'Your AI approvals');

  await test.step('one approval: its uses, each with what was sent', async () => {
    await inForce.getByTestId('ai-approval-uses').click();
    await expect(page).toHaveURL(/\/settings\/ai\/approvals\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('An AI approval');
    const uses = page.getByTestId('ai-approval-use');
    await expect(uses).toHaveCount(1);
    await expect(uses).toContainText('Finding decisions');
    await expect(uses).toContainText('Answered');
    // ADR-0023 §6: the approval's id and codes, and each use's model name, positions and id, sit under "Technical
    // details", closed until opened, and are not in the words of the page.
    const consentId = page.url().split('/').pop()!;
    await expect(page.getByTestId('page-purpose')).toContainText('What this approval lets POII send and spend');
    const technical = page.getByTestId('technical-details');
    await expect(technical.locator('summary')).toContainText('Technical details');
    await expect(technical).not.toHaveAttribute('open', /.*/);
    await expect(technical.locator('dd').first()).toBeHidden();
    await expect(technical.locator('dd').first()).toHaveText(consentId);
    const useFold = uses.getByTestId('technical-fold');
    await expect(useFold).not.toHaveAttribute('open', /.*/);
    await expect(useFold.locator('dd').first()).toBeHidden();
    await expect(useFold.locator('dd').last()).toHaveText(/^[0-9a-f-]{36}$/);
    const words = await page.locator('main').innerText();
    expect(words, 'no id in the words of the page').not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(words, 'no position in the source in the words of the page').not.toMatch(/characters \d/);
    await expectNoSeriousAxeFindings(page, 'An AI approval');
    await uses.getByTestId('ai-approval-use-sent').click();
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
  });

  await test.step('Withdraw on AI spending, with no password; a page still open under it then sends nothing and says why', async () => {
    const other = await page.context().newPage();
    await other.goto(web(`/ai/check/${sourceId}`));
    await expect(other.getByTestId('ai-run-form')).toHaveAttribute('data-intent', 'consent');

    await page.goto(web('/settings/ai'));
    await page.getByTestId('ai-approvals-in-force').getByTestId('ai-approval-withdraw').getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/ai\?withdrawn=[0-9a-f-]{36}/);
    await expect(page.getByTestId('ai-approval-withdrawn')).toBeVisible();
    await expect(page.getByTestId('ai-approvals-none')).toBeVisible();
    await expect(page.getByTestId('ai-approvals-ended').getByTestId('ai-approval-end').filter({ hasText: 'Withdrawn' })).toHaveCount(2);

    await other.getByTestId('ai-run-form').getByRole('button', { name: 'Find decisions', exact: true }).click();
    const problem = other.getByTestId('ai-run-problem');
    await expect(problem).toHaveAttribute('data-code', 'consent_required', { timeout: 30_000 });
    await expect(problem).toHaveAttribute('data-reason', 'ended');
    await expect(other.getByTestId('ai-refusal-words')).toHaveText('Your approval was withdrawn, so nothing was sent. Approve again, or ask every time instead.');
    await expect(other.getByTestId('ai-approve-again')).toHaveAttribute('href', /[?&]mode=once/);
    await expect(other.getByTestId('ai-result')).toHaveCount(0);
    await other.close();
  });
});

test('never send to AI after approving: the refusal says so, the approval ends, and What was sent no longer shows the text', async ({ page, request }) => {
  const id = await newSource(request, `Consent never send ${runId}`);
  await page.goto(web(`/ai/check/${id}?mode=once`));
  await approveOnce(page);
  await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
  await page.getByTestId('ai-sent-link').click();
  const sentUrl = page.url();
  await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);

  // The page is open under the approval when the source is marked never send to AI: the next press sends nothing.
  await page.goto(web(`/ai/check/${id}`));
  await expect(page.getByTestId('ai-run-form')).toHaveAttribute('data-intent', 'consent');
  const marked = await request.patch(`${clean!.apiUrl}/v1/sources/${id}`, { data: { aiAllowed: false } });
  expect(marked.ok(), await marked.text()).toBeTruthy();
  await page.getByTestId('ai-run-form').getByRole('button', { name: 'Find decisions', exact: true }).click();
  await expect(page.getByTestId('ai-refusal-words')).toHaveText(
    'This source was marked never send to AI after you approved. Nothing was sent, and your approval for it has ended. Adding records by hand works as usual.',
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('ai-approve-again'), 'no approval helps a never-send source').toHaveCount(0);
  await expect(page.getByTestId('ai-manual-path')).toBeVisible();
  await expect(page.getByTestId('ai-result')).toHaveCount(0);

  await page.goto(sentUrl);
  await expect(page.getByTestId('ai-sent-unavailable')).toHaveAttribute('data-code', 'never_send');
  await expect(page.getByTestId('ai-sent-unavailable')).toContainText('It has since been marked never send to AI');
  await expect(page.getByTestId('ai-sent-text')).toHaveCount(0);
  expect(await page.content(), 'the never-send text is nowhere in the page').not.toContain(DECISION);

  await page.goto(web('/settings/ai'));
  const card = page.getByTestId('ai-approval').filter({ hasText: `Consent never send ${runId}` });
  await expect(card.getByTestId('ai-approval-end')).toBeVisible();
  await expect(card).toHaveAttribute('data-state', 'ended');
});

/** A context without JavaScript, at a phone's width, against the clean install. */
async function phoneWithoutScript(browser: Browser) {
  return browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
}

test('without JavaScript, on a 360 px phone: approve and find decisions, the approval’s line, Withdraw, the approvals and What was sent', async ({ browser, request }) => {
  const id = await newSource(request, `Consent no script ${runId}`);
  const context = await phoneWithoutScript(browser);
  const page = await context.newPage();
  try {
    await page.goto(web(`/ai/check/${id}?mode=once`));
    await expectSoundLayout(page, 'Ask once on a phone');
    await approveOnce(page);
    await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('ai-cost-consent')).toBeVisible();
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
    await expectSoundLayout(page, 'the reply under an approval on a phone');

    await page.goto(web(`/ai/check/${id}`));
    await expect(page.getByTestId('ai-consent-line')).toBeVisible();
    await expectSoundLayout(page, 'the approval’s line on a phone');

    await page.goto(web('/settings/ai'));
    await expect(page.getByTestId('ai-approvals-in-force').getByTestId('ai-approval')).toHaveCount(1);
    await expectSoundLayout(page, 'Your AI approvals on a phone');
    await page.getByTestId('ai-approvals-in-force').getByTestId('ai-approval-uses').click();
    await expect(page.getByTestId('ai-approval-use')).toHaveCount(1);
    await expectSoundLayout(page, 'An AI approval on a phone');
    await page.getByTestId('ai-approval-use-sent').click();
    // The use's link still names the old address (AI spending is not part of this change): it leads to the new one.
    await expect(page).toHaveURL(/\/ai\/sent\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
    await expectSoundLayout(page, 'What was sent on a phone');

    await page.goto(web(`/ai/check/${id}`));
    await page.getByTestId('ai-withdraw-form').getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page.getByTestId('ai-withdrawn')).toBeVisible();
    await expect(page.getByTestId('ai-ask')).toHaveAttribute('data-mode', 'every_request');
  } finally {
    await context.close();
  }
});

/** The shapes ADR-0023 §11 checks every new screen in: a phone and a desktop, each in the light and the dark theme. */
const SHAPES = [
  { name: 'phone, light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const },
  { name: 'phone, dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const },
  { name: 'desktop, light', viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const },
  { name: 'desktop, dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const },
];

async function expectSoundInEveryShape(page: Page, what: string) {
  for (const shape of SHAPES) {
    await page.setViewportSize(shape.viewport);
    await page.emulateMedia({ colorScheme: shape.colorScheme });
    await expectNoSeriousAxeFindings(page, `${what} (${shape.name})`);
    await expectSoundLayout(page, `${what} (${shape.name})`);
  }
}

test('ADR-0023 §5: from the Reader to "Check before it is sent" and "What was sent", sound in both themes on a phone and a desktop', async ({ page, request }) => {
  const id = await newSource(request, `Consent new look ${runId}`);

  await test.step('the Reader’s link leads to Check before it is sent for the same file', async () => {
    // "Find decisions in this file" is in the panel's Details, fold "AI and this source" (open from the start).
    await page.goto(web(`/sources/${id}/read?panel=details`));
    await page.getByTestId('reader-ai').click();
    await expect(page).toHaveURL(new RegExp(`/ai/check/${id}(\\?|$)`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Check before it is sent');
    await expect(page.locator('.crumbs')).toContainText('Find decisions in this file');
    // The crumbs lead to the file in the Reader and to its Details.
    await expect(page.locator('.crumbs').getByRole('link', { name: `Consent new look ${runId}` })).toHaveAttribute('href', `/sources/${id}/read`);
    await expect(page.locator('.crumbs').getByRole('link', { name: 'Details of this file' })).toHaveAttribute('href', `/sources/${id}/read?details=1#reader-details`);
  });

  await test.step('Ask every time, with the text that will be sent', async () => {
    await modeLink(page, 'every_request').click();
    await expect(page.getByTestId('ai-prompt')).toContainText(DECISION, { timeout: 30_000 });
    // What is left with the chosen provider only; AI spending has every limit, model and price.
    await expect(page.getByTestId('ai-left-rows')).toHaveAttribute('data-provider', 'anthropic');
    await expect(page.getByTestId('ai-remaining-daily')).toContainText('with Anthropic');
    await expect(page.getByRole('link', { name: 'Open AI spending: limits, models and prices' })).toHaveAttribute('href', '/settings/ai');
    await expect(page.getByTestId('ai-send-summary')).toContainText(/^The whole file to Claude [A-Za-z]+ [\d.]+, at most \$/);
    await expectSoundInEveryShape(page, 'Check before it is sent, Ask every time');
  });

  await test.step('Change: a menu of the models; Use this model prepares a new preview for the one chosen', async () => {
    const before = new URL(page.url()).searchParams.get('preview');
    await page.getByTestId('ai-model-change').click();
    const menu = page.getByTestId('ai-model-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('input[name="model"][value="anthropic:mid"]')).toBeChecked();
    await expectNoSeriousAxeFindings(page, 'Check before it is sent, the model menu open');
    await menu.getByRole('button', { name: 'Use this model', exact: true }).click();
    await expect(page).toHaveURL(/[?&]preview=[0-9a-f-]{36}/, { timeout: 30_000 });
    expect(new URL(page.url()).searchParams.get('preview'), 'a new preview').not.toBe(before);
    await expect(page.getByTestId('ai-preview-model')).toHaveAttribute('data-tier', 'mid');
    await expect(page.getByTestId('ai-prompt')).toContainText(DECISION);
  });

  await test.step('Ask once, with the scope to approve', async () => {
    await page.goto(web(`/ai/check/${id}?mode=once`));
    await expect(page.getByTestId('ai-once-scope')).toBeVisible();
    await expect(modeLink(page, 'once')).toHaveAttribute('aria-current', 'true');
    await expectSoundInEveryShape(page, 'Check before it is sent, Ask once');
  });

  await test.step('What was sent, after approving', async () => {
    await approveOnce(page);
    await expect(page.getByTestId('ai-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await page.getByTestId('ai-sent-link').click();
    await expect(page).toHaveURL(/\/ai\/sent\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('What was sent');
    await expect(page.getByRole('link', { name: 'Find decisions in this file' }).first()).toHaveAttribute('href', `/ai/check/${id}`);
    await expect(page.getByTestId('ai-sent-text')).toContainText(DECISION);
    await expectSoundInEveryShape(page, 'What was sent');
  });
});
