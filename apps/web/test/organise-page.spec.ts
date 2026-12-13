import type { APIRequestContext, Browser, Locator, Page, TestInfo } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// The organising page (ADR-0021 §10, /ai/organise) and the cost per 100 conversations on AI spending (§8), with the real
// built API and web app. AI is on in a clean install of its own whose API answers the provider hosts with a MOCKED
// provider (clean-install.ts, `mockAi`; mock-ai-provider.mjs): fake keys, and no request ever reaches a real AI provider.
// The mock suggests one new tag for each sentence "Tag: <name>." of a passage, and waits a few seconds before answering
// a passage that says "Slow organising.", so a run can be stopped while it goes. One request holds at most 400
// characters of passages here (POII_AI_MAX_INPUT_CHARS), and every paragraph below about 300 with its line, so each
// paragraph is a part of its own.
//
// The tests run in order on the one install. The API's own rules: apps/api/test/ai.organise*.api.test.ts.
//
// ADR-0021 §12 test 10 for this page: a run's suggestions are dashed with their words ("Suggested by AI"), and a person
// confirms and rejects them one by one and in bulk, with JavaScript and without. axe runs on every state of the page in
// both themes, on a phone and on a desktop (ADR-0023 §11).
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
let clean: CleanInstall | undefined;

const web = (path: string) => `${clean!.webUrl}${path}`;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${clean!.apiUrl}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

async function get(request: APIRequestContext, path: string) {
  const r = await request.get(`${clean!.apiUrl}${path}`);
  expect(r.status(), `${path}: ${await r.text()}`).toBe(200);
  return r.json();
}

/**
 * A pasted source of one paragraph per tag, each a part of its own; `slow` makes every answer wait; `pair` adds a second
 * tag to each paragraph ("<tag> notes"), so each part suggests two (the list ticks and decides in bulk from two).
 */
async function newSource(request: APIRequestContext, title: string, tags: string[], { slow = false, aiAllowed = true, pair = false } = {}): Promise<string> {
  const content = tags
    .map(tag => `Tag: ${tag} ${runId}.${pair ? ` Tag: ${tag} notes ${runId}.` : ''}${slow ? ' Slow organising.' : ''} The team talked about the plan for ${tag.toLowerCase()} and who writes the notes this week.` +
      ' The notes go to everyone on the list by Friday, the room is booked for the whole afternoon, and the next meeting is on Monday at nine.')
    .join('\n\n');
  return (await post(request, '/v1/sources', { title: `${title} ${runId}`, kind: 'paste', content, aiAllowed })).id as string;
}

const modeLink = (page: Page, mode: string) => page.locator(`[data-testid="organise-ask-mode"][data-mode="${mode}"]`);
const run = (page: Page) => page.getByTestId('organise-run');
const one = (items: Locator, text: string) => items.filter({ hasText: text });

/** The four shapes of ADR-0023 §11: a desktop and a phone, each light and dark (the device's setting; no theme chosen). */
const SHAPES = [
  { name: 'desktop, light', viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const },
  { name: 'desktop, dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const },
  { name: 'phone, light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const },
  { name: 'phone, dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const },
];

/** axe on the page as it is, in each of the four shapes; the page is left at the desktop, light. */
async function axeEveryShape(page: Page, what: string, testInfo: TestInfo) {
  try {
    for (const shape of SHAPES) {
      await page.setViewportSize(shape.viewport);
      await page.emulateMedia({ colorScheme: shape.colorScheme });
      await expectNoSeriousAxeFindings(page, `${what} (${shape.name})`, testInfo);
    }
  } finally {
    await page.setViewportSize(SHAPES[0]!.viewport);
    await page.emulateMedia({ colorScheme: 'light' });
  }
}

/** Every suggestion shown is dashed and says in words that an AI suggested it: never by the dash alone. */
async function expectSuggestedByAi(items: Locator) {
  const count = await items.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    await expect(item.getByTestId('suggestion-by')).toContainText('Suggested by AI');
    expect(await item.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe('dashed');
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `organise_${runId}`, { mockAi: true, env: () => ({ POII_AI_MAX_INPUT_CHARS: '400' }) });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('Ask every time: the preview of one part, Send, the suggestions waiting for a person, the next part, then nothing new, then the stored answer used', async ({ page, request }, testInfo) => {
  test.setTimeout(240_000); // two parts, then a stored answer, with axe in four shapes on six states
  const sourceId = await newSource(request, 'Organise journey', ['Alpha', 'Beta']);

  await test.step('the page starts in Ask every time: provider, model and what to send', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Organise with AI' })).toBeVisible();
    await expect(page.getByTestId('organise-ask')).toHaveAttribute('data-mode', 'every_request');
    await expect(page.getByTestId('organise-ask-mode')).toHaveCount(2);
    await expect(modeLink(page, 'every_request')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#organise-tier')).toHaveValue('small');
    await expect(page.locator('#organise-tier option:checked')).toHaveText('Quick (the usual for organising)');
    await expect(page.locator('#organise-scope')).toHaveValue('new');
    await expect(page.locator('#organise-scope option:checked')).toHaveText('Only what is new');
    await expect(page.getByTestId('organise-usage')).toBeVisible();
    await axeEveryShape(page, 'organising, before the preview', testInfo);
  });

  await test.step('the preview shows exactly the first part, its passages, the names it may use and the estimate', async () => {
    await page.getByRole('button', { name: 'Prepare preview', exact: true }).click();
    await expect(page).toHaveURL(/[?&]preview=/, { timeout: 30_000 });
    const part = page.getByTestId('organise-preview-part');
    await expect(part).toHaveAttribute('data-part', '1');
    await expect(part).toHaveAttribute('data-parts', '2');
    await expect(part).toContainText('Only what is new · part 1 of 2');
    await expect(page.getByTestId('organise-preview-passages')).toHaveText('1 passage in this part, of 2 to send');
    await expect(page.getByTestId('organise-preview-names')).toContainText('labels');
    await expect(page.getByTestId('organise-preview-model')).toContainText('Quick');
    await expect(page.getByTestId('organise-estimate')).toHaveText(/^\$\d/);
    const prompt = page.getByTestId('organise-prompt');
    await expect(prompt).toContainText(`Tag: Alpha ${runId}.`);
    await expect(prompt).not.toContainText('Tag: Beta');
    // ADR-0023 §6: the hash, the length and the codes are under Technical details, folded.
    const technical = page.getByTestId('organise-preview-technical');
    await expect(technical).not.toHaveAttribute('open');
    await expect(technical).toContainText('sha256 of the text');
    await expect(page.getByTestId('organise-reuse-offer')).toHaveCount(0);
    await axeEveryShape(page, 'organising, the preview', testInfo);
  });

  await test.step('Send: one suggestion waits for a person; nothing is labelled; the cost and what was sent', async () => {
    await page.getByRole('button', { name: 'Send exactly this text to Anthropic', exact: true }).click();
    const result = page.getByTestId('organise-result');
    await expect(result).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('organise-result-counts')).toHaveAttribute('data-suggestions', '1');
    await expect(page.getByTestId('organise-result-counts')).toContainText('1 suggestion waits for a person to confirm or reject it; 1 passage organised');
    await expect(result).toContainText('Nothing is labelled, created or filed until a person confirms a suggestion');
    await expect(page.getByTestId('organise-cost-call')).toContainText('This reply');
    await expect(page.getByTestId('organise-cost-day')).toContainText('Left today with Anthropic');
    await expect(page.getByTestId('organise-sent').getByTestId('ai-sent-proof')).toContainText('sha256');
    await expect(page.getByTestId('organise-sent-link')).toHaveAttribute('href', new RegExp(`/sources/${sourceId}/ai/sent/`));
    await expect(page.getByTestId('organise-result-decide')).toHaveAttribute('href', `/suggestions?source=${sourceId}`);
    await axeEveryShape(page, 'organising, the reply', testInfo);
    // A candidate until a person confirms it: suggested, never applied.
    const waiting = await get(request, `/v1/suggestions?sourceId=${sourceId}`);
    expect(waiting.total).toBe(1);
    expect(waiting.items.map((s: { state: string }) => s.state)).toEqual(['suggested']);
  });

  await test.step('the next part: what is still new, its own preview and its own Send', async () => {
    await page.getByTestId('organise-next-part').getByRole('button', { name: 'Prepare the next part', exact: true }).click();
    const part = page.getByTestId('organise-preview-part');
    await expect(part).toHaveAttribute('data-parts', '1', { timeout: 15_000 });
    await expect(page.getByTestId('organise-prompt')).toContainText(`Tag: Beta ${runId}.`);
    await expect(page.getByTestId('organise-prompt')).not.toContainText('Tag: Alpha');
    await expect(page.getByTestId('organise-send-form')).toBeVisible();
    await page.getByRole('button', { name: 'Send exactly this text to Anthropic', exact: true }).click();
    await expect(page.getByTestId('organise-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('organise-next-part')).toHaveCount(0);
  });

  await test.step('then nothing is new: the preview is refused and nothing is sent', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await page.getByRole('button', { name: 'Prepare preview', exact: true }).click();
    const problem = page.getByTestId('organise-preview-form').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'nothing_new');
    await expect(problem).toContainText('Nothing new to organise');
    await axeEveryShape(page, 'organising, nothing new', testInfo);
  });

  await test.step('Everything again: the first part is the same request, so the stored answer is offered; Use it sends nothing', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await page.locator('#organise-scope').selectOption('all');
    await page.getByRole('button', { name: 'Prepare preview', exact: true }).click();
    await expect(page.getByTestId('organise-preview-part')).toContainText('Everything again · part 1 of 2');
    const offer = page.getByTestId('organise-reuse-offer');
    await expect(offer).toContainText('using it again costs nothing');
    await expect(page.getByTestId('organise-send-form').getByRole('button')).toHaveText(['Use it', 'Run again']);
    await expect(page.getByTestId('organise-run-again-estimate')).toContainText('Run again sends exactly the text above to Anthropic, at most $');
    await axeEveryShape(page, 'organising, a stored answer offered', testInfo);
    const before = await get(request, '/v1/ai/usage');
    await page.getByRole('button', { name: 'Use it', exact: true }).click();
    const result = page.getByTestId('organise-result');
    await expect(result).toHaveAttribute('data-reused', 'true', { timeout: 30_000 });
    await expect(page.getByTestId('organise-cost')).toContainText('Nothing sent, nothing spent.');
    await expect(page.getByTestId('organise-sent-reuse')).toContainText('Nothing was sent this time.');
    const after = await get(request, '/v1/ai/usage');
    expect(after, 'using a stored answer counts nothing against any limit').toEqual(before);
  });
});

test('Ask once: the run’s estimate, its approval with the limit, the end and the model, its progress and each outcome; its suggestions decided one by one', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000); // a run of two parts, then its suggestions decided
  const sourceId = await newSource(request, 'Organise run', ['Gamma', 'Delta']);
  let jobId = '';

  await test.step('Ask once shows what the run would send and its estimate, the limit filled in and the end', async () => {
    await page.goto(web(`/ai/organise?source=${sourceId}`));
    await modeLink(page, 'once').click();
    await expect(page).toHaveURL(/[?&]mode=once/);
    await expect(modeLink(page, 'once')).toHaveAttribute('aria-current', 'true');
    const scope = page.getByTestId('organise-once-scope');
    await expect(scope).toContainText(`Organise run ${runId}`);
    await expect(scope).toContainText('Organising');
    await expect(scope).toContainText('Only what is new');
    await expect(page.getByTestId('organise-once-model')).toHaveAttribute('data-tier', 'small');
    await expect(page.getByTestId('organise-once-requests')).toHaveText(/^2 \(one for each part of the source\)$/);
    await expect(page.getByTestId('organise-once-estimate')).toHaveText(/^\$\d/);
    await expect(page.getByTestId('organise-once-left')).toContainText('today');
    await expect(page.locator('#once-ceiling')).toHaveValue(/^\d+\.\d{2}$/);
    await expect(page.locator('#once-expiry')).toHaveValue('24');
    await expect(page.locator('#once-expiry option:checked')).toHaveText('after 24 hours (the usual)');
    await axeEveryShape(page, 'Ask once, the run’s approval', testInfo);
  });

  await test.step('another model: the choice shows its own estimate', async () => {
    await page.locator('#once-tier').selectOption('mid');
    await page.getByRole('button', { name: 'Show this choice', exact: true }).click();
    await expect(page).toHaveURL(/[?&]tier=mid/);
    await expect(page.getByTestId('organise-once-model')).toHaveAttribute('data-tier', 'mid');
    await expect(page.getByTestId('organise-once-model')).toContainText('Standard');
  });

  await test.step('approving starts the run, with its own limit and end; it goes through both parts', async () => {
    await page.locator('#once-ceiling').fill('0.50');
    await page.locator('#once-expiry').selectOption('1');
    await page.getByRole('button', { name: 'Approve and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    jobId = new URL(page.url()).searchParams.get('run')!;
    await expect(run(page)).toHaveAttribute('data-phase', 'ended', { timeout: 45_000 });
    await expect(run(page)).toHaveAttribute('data-stop', 'finished');
    await expect(page.getByTestId('organise-run-state')).toContainText('Finished');
    await expect(page.getByTestId('organise-run-state')).toContainText('1 of 1 source done');
    const source = page.getByTestId('organise-run-source');
    await expect(source).toHaveAttribute('data-outcome', 'sent');
    // ADR-0023 §6: the source by its title, its outcome a word in a tag; its id only under Technical details.
    await expect(source.getByRole('link').first()).toHaveText(`Organise run ${runId}`);
    await expect(source.locator('[data-code="sent"]')).toHaveText('Organised');
    await expect(source).not.toContainText(sourceId);
    await expect(page.getByTestId('organise-run-technical')).toContainText(jobId);
    await expect(page.getByTestId('organise-run-request')).toHaveCount(2);
    await expect(page.getByTestId('organise-run-request').first()).toContainText('Part 1: sent, 1 suggestion');
    await expect(page.getByTestId('organise-run-approval')).toHaveAttribute('data-run-approval', 'true');
    await expect(page.getByTestId('organise-run-totals')).toContainText('Standard');
    const suggestions = page.getByTestId('organise-run-suggestions');
    await expect(suggestions).toHaveAttribute('data-stored', '2');
    await expect(suggestions).toHaveAttribute('data-waiting', '2');
    await expect(page.getByTestId('organise-stop-form')).toHaveCount(0);
    await axeEveryShape(page, 'an organising run, ended', testInfo);
  });

  await test.step('the run’s own approval had the limit and the end chosen, and ended with the run', async () => {
    const job = await get(request, `/v1/jobs/${jobId}`);
    const consents = (await get(request, '/v1/ai/consents')).consents as Array<{ id: string; ceilingUsd: number | null; expiresAt: string; createdAt: string; state: string; tasks: Array<{ task: string; tier: string }> }>;
    const approval = consents.find(c => c.id === job.result.consentId)!;
    expect(approval.ceilingUsd).toBe(0.5);
    expect(approval.tasks).toEqual([expect.objectContaining({ task: 'organise', tier: 'mid' })]);
    const hours = (Date.parse(approval.expiresAt) - Date.parse(approval.createdAt)) / 3_600_000;
    expect(hours).toBeGreaterThan(0.9);
    expect(hours).toBeLessThan(1.1);
    expect(approval.state).not.toBe('in_force');
  });

  await test.step('"What was sent" for a request of the run', async () => {
    await page.getByTestId('organise-run-request').first().getByRole('link', { name: 'What was sent' }).click();
    await expect(page.getByTestId('ai-sent-text')).toContainText(`Tag: Gamma ${runId}.`);
    // Its breadcrumb leads back to organising, not to drafting records.
    await expect(page.getByTestId('ai-sent-task-crumb')).toHaveText('Organise with AI');
    await page.goBack();
  });

  await test.step('test 10: the run’s suggestions, dashed and said to be the AI’s; one confirmed, one rejected', async () => {
    await page.getByTestId('organise-run-decide').click();
    await expect(page).toHaveURL(new RegExp(`/suggestions\\?source=${sourceId}$`));
    const items = page.getByTestId('all-suggestions').getByTestId('suggestion');
    await expect(items).toHaveCount(2);
    await expectSuggestedByAi(items);
    // A new tag's own button says that confirming creates it.
    await one(items, `Gamma ${runId}`).getByRole('button', { name: /^Create tag and confirm/ }).click();
    await expect(items).toHaveCount(1);
    await one(items, `Delta ${runId}`).getByRole('button', { name: /^Reject/ }).click();
    await expect(items).toHaveCount(0);
    // Confirming the new tag decided its suggestion and put the tag on, as made by AI; the other was rejected.
    type Decided = { kind: string; madeBy: string; newLabel: { name: string } | null; label?: { name: string } | null };
    const confirmed = (await get(request, `/v1/suggestions?sourceId=${sourceId}&state=confirmed`)).items as Decided[];
    expect(confirmed.filter(x => x.kind === 'new_label').map(x => x.newLabel?.name)).toEqual([`Gamma ${runId}`]);
    expect(confirmed.filter(x => x.kind === 'label').map(x => [x.label?.name, x.madeBy])).toEqual([[`Gamma ${runId}`, 'ai']]);
    const rejected = (await get(request, `/v1/suggestions?sourceId=${sourceId}&state=rejected`)).items as Decided[];
    expect(rejected.map(x => x.newLabel?.name)).toEqual([`Delta ${runId}`]);
  });
});

test('Stop: a run stopped while it goes ends after the request on its way; the parts not reached are not sent', async ({ page, request }, testInfo) => {
  test.setTimeout(180_000);
  const sourceId = await newSource(request, 'Organise stop', ['One', 'Two', 'Three'], { slow: true });
  await page.goto(web(`/ai/organise?source=${sourceId}&mode=once`));
  await expect(page.getByTestId('organise-once-requests')).toHaveText(/^3 /);
  await page.getByRole('button', { name: 'Approve and start organising', exact: true }).click();
  await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
  const jobId = new URL(page.url()).searchParams.get('run')!;
  await expect.poll(async () => (await get(request, `/v1/jobs/${jobId}`)).status, { timeout: 15_000 }).toBe('running');
  await page.reload();
  await expect(run(page)).toHaveAttribute('data-phase', 'running');
  await expect(page.getByTestId('job-watcher')).toBeVisible();
  await axeEveryShape(page, 'an organising run, going', testInfo);

  await page.getByTestId('organise-stop-form').getByRole('button', { name: 'Stop the run', exact: true }).click();
  await expect(page).toHaveURL(/[?&]stopped=1/, { timeout: 30_000 });
  await expect(page.getByTestId('organise-run-stopped')).toBeVisible();
  await expect(run(page)).toHaveAttribute('data-phase', 'ended', { timeout: 45_000 });
  await expect(run(page)).toHaveAttribute('data-status', 'cancelled');
  await expect(run(page)).toHaveAttribute('data-stop', 'cancelled');
  await expect(page.getByTestId('organise-run-stop')).toContainText('cancelled the run');
  const requests = await page.getByTestId('organise-run-request').count();
  expect(requests, 'the request on its way finished; the rest were never sent').toBeGreaterThanOrEqual(1);
  expect(requests).toBeLessThan(3);
  await axeEveryShape(page, 'an organising run, stopped', testInfo);

  const job = await get(request, `/v1/jobs/${jobId}`);
  const consents = (await get(request, '/v1/ai/consents')).consents as Array<{ id: string; endReason: string | null }>;
  expect(consents.find(c => c.id === job.result.consentId)?.endReason).toBe('withdrawn');
});

test('never send to AI: the page offers nothing to send, and says why', async ({ page, request }, testInfo) => {
  const sourceId = await newSource(request, 'Organise kept', ['Kept'], { aiAllowed: false });
  await page.goto(web(`/ai/organise?source=${sourceId}`));
  await expect(page.getByTestId('organise-unavailable')).toHaveAttribute('data-reason', 'never_send');
  await expect(page.getByRole('button', { name: 'Prepare preview' })).toHaveCount(0);
  await page.goto(web(`/ai/organise?source=${sourceId}&mode=once`));
  await expect(page.getByRole('button', { name: 'Approve and start organising' })).toHaveCount(0);
  await axeEveryShape(page, 'organising a never-send source', testInfo);
});

test('AI spending: what organising cost per 100 conversations, as the ledger counts it', async ({ page, request }, testInfo) => {
  const cost = await get(request, '/v1/ai/organise/cost');
  expect(cost.sinceStart.sources).toBeGreaterThanOrEqual(3);
  await page.goto(web('/settings/ai'));
  const section = page.getByTestId('ai-organise-cost');
  await expect(section.getByRole('heading', { name: 'Organising: cost per 100 conversations' })).toBeVisible();
  const since = section.locator('[data-testid="ai-organise-cost-period"][data-period="sinceStart"]');
  await expect(since).toHaveAttribute('data-per100', String(cost.sinceStart.per100Usd));
  await expect(since).toContainText('per 100 conversations');
  await expect(since).toContainText(`${cost.sinceStart.sources} conversations organised over ${cost.sinceStart.requests} AI calls`);
  await expect(section.locator('[data-period="last30Days"]')).toContainText('Last 30 days');
  await axeEveryShape(page, 'AI spending, the cost per 100 conversations', testInfo);
});

/** A context without JavaScript, at a phone's width, against the clean install. */
async function phoneWithoutScript(browser: Browser) {
  return browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
}

test('without JavaScript, on a 360 px phone: the preview and Send, its suggestion confirmed, approving and starting a run, Check again and Stop, the rest rejected in bulk, and AI spending', async ({ browser, request }, testInfo) => {
  test.setTimeout(240_000); // two journeys and a stopped run, each decided, without JavaScript
  const quick = await newSource(request, 'Organise no script', ['Epsilon'], { pair: true });
  const slow = await newSource(request, 'Organise no script slow', ['Zeta', 'Eta', 'Theta'], { slow: true, pair: true });
  const context = await phoneWithoutScript(browser);
  const page = await context.newPage();
  let runUrl = '';
  try {
    await page.goto(web(`/ai/organise?source=${quick}`));
    await expectSoundLayout(page, 'organising on a phone');
    await page.getByRole('button', { name: 'Prepare preview', exact: true }).click();
    await expect(page.getByTestId('organise-prompt')).toContainText(`Tag: Epsilon ${runId}.`);
    await expectSoundLayout(page, 'the organising preview on a phone');
    await page.getByRole('button', { name: 'Send exactly this text to Anthropic', exact: true }).click();
    await expect(page.getByTestId('organise-result')).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
    await expect(page.getByTestId('organise-result-counts')).toHaveAttribute('data-suggestions', '2');
    // Drawn again without JavaScript the preview is gone (it was used), so what was sent shows here in full.
    await expect(page.getByTestId('organise-sent').getByTestId('ai-sent-text')).toBeVisible();
    await expectSoundLayout(page, 'the organising reply on a phone');

    // Test 10 without JavaScript: of the reply's two suggestions, one ticked and confirmed, the other rejected by its own button.
    await page.getByTestId('organise-result-decide').click();
    const items = page.getByTestId('all-suggestions').getByTestId('suggestion');
    await expect(items).toHaveCount(2);
    await expectSuggestedByAi(items);
    await one(items, `Epsilon ${runId}`).getByRole('checkbox').check();
    await page.getByTestId('all-suggestions').getByRole('button', { name: 'Confirm selected' }).click();
    // One ticked new tag: the notice says it was created and confirmed.
    await expect(page).toHaveURL(/notice=(suggestion-label-created|suggestions-confirmed)/);
    await expect(items).toHaveCount(1);
    await one(items, `Epsilon notes ${runId}`).getByRole('button', { name: /^Reject/ }).click();
    await expect(page).toHaveURL(/notice=suggestion-rejected/);
    await expect(items).toHaveCount(0);

    await page.goto(web(`/ai/organise?source=${slow}&mode=once`));
    await expectSoundLayout(page, 'Ask once for organising on a phone');
    await page.getByRole('button', { name: 'Approve and start organising', exact: true }).click();
    await expect(page).toHaveURL(/[?&]run=/, { timeout: 30_000 });
    await expect(page.getByTestId('organise-run-check')).toBeVisible();
    await expectSoundLayout(page, 'an organising run on a phone');
    runUrl = page.url();
    // Stop once the run is going, so its first request is on its way (as in the Stop test above).
    const jobId = new URL(runUrl).searchParams.get('run')!;
    await expect.poll(async () => (await get(request, `/v1/jobs/${jobId}`)).status, { timeout: 15_000 }).toBe('running');
    await page.getByTestId('organise-stop-form').getByRole('button', { name: 'Stop the run', exact: true }).click();
    await expect(page).toHaveURL(/[?&]stopped=1/, { timeout: 30_000 });
    // Without JavaScript nothing refreshes the page: "Check again" until the run has ended.
    await expect.poll(async () => {
      const check = page.getByTestId('organise-run-check');
      if (await check.count()) await check.click();
      return run(page).getAttribute('data-phase');
    }, { timeout: 45_000, intervals: [1_000] }).toBe('ended');
    await expect(run(page)).toHaveAttribute('data-status', 'cancelled');
    await expectSoundLayout(page, 'a stopped organising run on a phone');

    // Test 10 without JavaScript, in bulk: what the stopped run suggested, every one rejected at once.
    const waiting = Number(await page.getByTestId('organise-run-suggestions').getAttribute('data-waiting'));
    expect(waiting, 'the request on its way when Stop was pressed stored its two suggestions').toBeGreaterThanOrEqual(2);
    await page.getByTestId('organise-run-decide').click();
    await expect(items).toHaveCount(waiting);
    await expectSuggestedByAi(items);
    await page.getByTestId('all-suggestions').getByRole('button', { name: `Reject all ${waiting} shown` }).click();
    await expect(page).toHaveURL(/notice=suggestions-rejected/);
    await expect(items).toHaveCount(0);

    await page.goto(web('/settings/ai'));
    await expect(page.getByTestId('ai-organise-cost')).toBeVisible();
    await expectSoundLayout(page, 'AI spending with the cost of organising on a phone');
  } finally {
    await context.close();
  }

  // axe runs as a script in the page: the same pages at the same width, with JavaScript.
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const withScript = await phone.newPage();
  try {
    await withScript.goto(web(`/ai/organise?source=${slow}&mode=once&scope=all`));
    await expect(withScript.getByTestId('organise-once-scope')).toBeVisible();
    await expectNoSeriousAxeFindings(withScript, 'Ask once for organising on a phone', testInfo);
    await withScript.goto(runUrl);
    await expect(run(withScript)).toHaveAttribute('data-phase', 'ended');
    await expectNoSeriousAxeFindings(withScript, 'a stopped organising run on a phone', testInfo);
  } finally {
    await phone.close();
  }
});
