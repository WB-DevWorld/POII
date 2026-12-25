import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { makePdf } from '../../../packages/contracts/test/files/pdf-fixtures';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { bringInFile } from './files-api';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { WORDS } from './menu';
import { expect, test } from './security-guard';

// Ask POII (ADR-0020 §9): /ask, a chat, a question's preview and "What was sent", with the real built API and web app.
// AI is on in a clean install of its own whose API answers the provider hosts with a MOCKED provider (clean-install.ts,
// `mockAi`; mock-ai-provider.mjs): fake keys, and no request ever reaches a real AI provider. The mock answers an Ask
// POII request with one statement for each item it was sent, citing it, and a proposal for each passage holding a
// "Decision:" sentence; a question that says "nothing covers" gets "Nothing covers this".
//
// The tests run in order on the one install, each from what the one before left. Every page is checked with axe at
// desktop width and at 360 px, with and without JavaScript. The API's own rules: apps/api/test/chats*.api.test.ts.
// The pages as SCREEN_PAGES (AI off): a11y.spec.ts, no-script.spec.ts, screens.spec.ts.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
const DECISION = `Decision: the weekly delivery leaves the depot on Thursdays (${runId}).`;
const PROPOSAL_TITLE = `the weekly delivery leaves the depot on Thursdays (${runId})`;
const QUESTION = 'When does the weekly delivery leave the depot?';
const FOLLOW_UP = 'Which day does the weekly delivery leave, and who decided it?';
const CHAT_URL = /\/ask\/([0-9a-f-]{36})(\?[^#]*)?#turn-(\d+)$/;
let clean: CleanInstall | undefined;
let sourceId = '';
let sourceTitle = '';
let chatId = '';

const web = (path: string) => `${clean!.webUrl}${path}`;
const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function call(request: APIRequestContext, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) {
  const r = await request.fetch(`${clean!.apiUrl}${path}`, { method, ...(body === undefined ? {} : { data: body }) });
  expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.json();
}

/** A source about the weekly delivery, in paragraphs (each its own passage), with its decision confirmed as a record. */
async function newSource(request: APIRequestContext, title: string): Promise<string> {
  const content = [
    `Depot planning, ${title}`,
    '',
    'The team met on Tuesday to plan the weekly delivery from the depot.',
    '',
    DECISION,
    '',
    'Lunch is at noon, after the planning.',
    '',
  ].join('\n');
  const id = (await call(request, 'POST', '/v1/sources', { title, kind: 'paste', content })).id as string;
  const at = content.indexOf(DECISION);
  const record = await call(request, 'POST', '/v1/records', {
    kind: 'decision', title: `Weekly delivery on Thursdays, ${title}`, lifecycleStatus: 'decided', statedRole: 'owner', statementMode: 'quoted',
    evidence: [{ sourceId: id, startChar: at, endChar: at + DECISION.length }],
  });
  await call(request, 'POST', `/v1/records/${record.id}/confirm`, {});
  return id;
}

/**
 * Opens what is behind the message box's button (components/ai/MessageBox: the models and "How POII answers"), a native
 * popover; nothing to open where the page draws it open. Returns whether it was opened, so it can be closed again.
 */
async function openMenu(form: Locator): Promise<boolean> {
  const menu = form.getByTestId('ask-menu');
  if (!(await menu.evaluate(el => el.hasAttribute('popover') && !el.matches(':popover-open')))) return false;
  await form.getByTestId('ask-menu-button').click();
  await expect.poll(() => menu.evaluate(el => el.matches(':popover-open'))).toBe(true);
  return true;
}

/** Closes the message box's menu with its Done button. */
async function closeMenu(form: Locator) {
  const menu = form.getByTestId('ask-menu');
  await menu.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => menu.evaluate(el => el.matches(':popover-open'))).toBe(false);
}

/** Writes a question into a form and chooses how POII answers it, behind the message box's button. */
async function write(form: Locator, message: string, how?: 'consent' | 'approve' | 'every_request' | 'without_ai') {
  await form.getByTestId('ask-message-field').fill(message);
  if (!how) return;
  const opened = await openMenu(form);
  await form.locator(`[data-testid="ask-how-choice"][data-how="${how}"]`).check();
  if (opened) await closeMenu(form);
}

const send = (form: Locator) => form.getByRole('button', { name: 'Send', exact: true }).click();

/** The chat opened at the question just sent (`#turn-<n>`): the chat's id. */
async function chatOpened(page: Page, turnNo: number): Promise<string> {
  await expect(page, `the chat opens at question ${turnNo}`).toHaveURL(new RegExp(`/ask/[0-9a-f-]{36}(\\?[^#]*)?#turn-${turnNo}$`), { timeout: 30_000 });
  return CHAT_URL.exec(page.url())![1]!;
}

/** Every control of the page's own content is at least 44 px high (and the buttons 44 px wide). */
async function expectTouchTargets(page: Page, what: string) {
  const small = await page.evaluate(() => {
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const controls = Array.from(document.querySelectorAll(
      'main button, main select, main textarea, main summary, main label:has(> input[type="radio"]), main input:not([type="hidden"]):not([type="radio"])',
    ));
    return controls.filter(shown).map(el => {
      const r = el.getBoundingClientRect();
      return { name: (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60), width: r.width, height: r.height, button: el.tagName === 'BUTTON' };
    }).filter(c => c.height < 43.5 || (c.button && c.width < 43.5));
  });
  expect(small, `${what}: controls smaller than 44 px`).toEqual([]);
}

/**
 * axe on a page as a browser without JavaScript shows it. axe is a script, so it cannot run in that browser: the page's
 * HTML as it arrived there, what <noscript> holds shown, goes into a page of the same address and width that can run
 * axe. None of the page's own scripts runs there: the copy is served with a policy that allows no script at all
 * (script-src 'none'), so nothing has to be cut out of the HTML; axe itself is put in by the test, which no page policy
 * stops. Its styles come from the web app.
 */
async function expectNoSeriousAxeFindingsWithoutScript(page: Page, browser: Browser, what: string) {
  const drawn = (await page.content()).replace(/<\/?noscript>/gi, '');
  const url = page.url().replace(/#.*$/, '');
  const context = await browser.newContext({ viewport: page.viewportSize()!, hasTouch: true });
  try {
    const copy = await context.newPage();
    await copy.route(address => address.href === url, route =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'none'" },
        body: drawn,
      }),
    );
    await copy.goto(url);
    expect(await copy.evaluate(() => '__next_f' in window), "none of the page's own scripts ran in the copy").toBe(false);
    await expectNoSeriousAxeFindings(copy, `${what}, as without JavaScript`);
  } finally {
    await context.close();
  }
}

/** A context at a phone's width, with or without JavaScript. */
async function phone(browser: Browser, javaScriptEnabled: boolean) {
  return browser.newContext({ javaScriptEnabled, viewport: { width: 360, height: 740 }, hasTouch: true });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `ask_${runId}`, { mockAi: true });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('Ask once from /ask: Enter sends, the chat opens at the answer with labels, citations, Cost and What was sent', async ({ page, request }) => {
  sourceTitle = `Ask journey ${runId}`;
  sourceId = await newSource(request, sourceTitle);
  const start = page.getByTestId('ask-start-form');

  await test.step('/ask about one source: the question box, and the mode line at Ask once with what is approved', async () => {
    await page.goto(web(`/ask?source=${sourceId}`));
    await expect(page.getByRole('heading', { level: 1, name: 'Ask POII' })).toBeVisible();
    await expect(page.getByTestId('ask-scope')).toHaveAttribute('data-code', 'source');
    await expect(page.getByTestId('ask-scope')).toContainText(sourceTitle);
    await expect(start.getByTestId('ask-how')).toHaveAttribute('data-checked', 'approve');
    await expect(start.getByTestId('ask-message-field')).toHaveAttribute('maxlength', '4000');
    await expect(start.getByTestId('ask-message-field')).toHaveAttribute('placeholder', 'What do you need back?');
    // The box's button names the model chosen, the recommended one (the settings' provider at Ask POII's tier); the
    // line under the box says what the way chosen does.
    await expect(start.getByTestId('ask-menu-button')).toContainText('Recommended');
    await expect(start.getByTestId('ask-line')).toHaveText(/^You approve sending to AI once for this chat\./, { useInnerText: true });
    // Behind it: the models, only those that can be used, as radio buttons, and "How POII answers" with the approval.
    await openMenu(start);
    await expect(start.getByRole('radio', { name: 'Ask once: approve for this chat' })).toBeChecked();
    await expect(start.getByTestId('ask-approval')).toBeVisible();
    await expect(start.getByTestId('ask-approval-material')).toContainText(sourceTitle);
    await expect(start.getByTestId('ask-model').locator('input:checked')).toHaveValue(/^anthropic:/);
    await expect(start.getByTestId('ask-model-choice').and(start.locator(':disabled'))).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, '/ask about one source, the menu open');
    // "Ask every time" hides the approval; "Find only, no AI" hides the model too, and the button says so. Back to Ask once.
    await start.getByRole('radio', { name: 'Ask every time' }).check();
    await expect(start.getByTestId('ask-approval')).toBeHidden();
    await start.getByRole('radio', { name: 'Find only, no AI' }).check();
    await expect(start.getByTestId('ask-model')).toBeHidden();
    // What the button shows, and what a screen reader hears: its words for what it opens, then what is chosen.
    const button = start.getByTestId('ask-menu-button');
    await expect(button.locator('[data-how="without_ai"]')).toBeVisible();
    await expect(button.locator('[data-model]').filter({ visible: true }), 'no model is shown').toHaveCount(0);
    await expect(button).toHaveAccessibleName('How POII answers and the model: Find only, no AI');
    await start.getByRole('radio', { name: 'Ask once: approve for this chat' }).check();
    await expect(start.getByTestId('ask-approval')).toBeVisible();
    await closeMenu(start);
    await expectNoSeriousAxeFindings(page, '/ask about one source');
  });

  await test.step('the box’s menu fits the window it opens in, Done in view, on a desktop, a tablet, a phone and at 200% text', async () => {
    const menu = start.getByTestId('ask-menu');
    const done = menu.getByRole('button', { name: 'Done', exact: true });
    for (const shape of [
      { name: 'a 1280×720 desktop', width: 1280, height: 720, text: '' },
      { name: 'a 768×1024 tablet', width: 768, height: 1024, text: '' },
      { name: 'a 390×844 phone', width: 390, height: 844, text: '' },
      { name: 'a 1280×720 desktop at 200% text', width: 1280, height: 720, text: '200%' },
      { name: 'a 390×844 phone at 200% text', width: 390, height: 844, text: '200%' },
    ]) {
      await page.setViewportSize({ width: shape.width, height: shape.height });
      await page.goto(web(`/ask?source=${sourceId}`));
      if (shape.text) await page.evaluate(size => document.documentElement.style.setProperty('font-size', size), shape.text);
      await openMenu(start);
      // Ask once is chosen: the menu at its tallest, with the approval's fields under the ways.
      await expect(start.getByTestId('ask-approval')).toBeVisible();
      const box = (await menu.boundingBox())!;
      expect(box.y, `${shape.name}: the menu starts inside the window`).toBeGreaterThanOrEqual(-0.5);
      expect(box.y + box.height, `${shape.name}: the menu ends inside the window`).toBeLessThanOrEqual(shape.height + 0.5);
      await expect(done, `${shape.name}: Done is in view`).toBeInViewport({ ratio: 1 });
      // What does not fit scrolls inside the menu, clear of Done: its last control can be scrolled to, above Done.
      const last = menu.locator(':scope > div').locator('input, select, textarea, a[href], button').filter({ visible: true }).last();
      await last.scrollIntoViewIfNeeded();
      const at = (await last.boundingBox())!;
      expect(at.y, `${shape.name}: the last control scrolls into the menu`).toBeGreaterThanOrEqual(box.y - 0.5);
      expect(at.y + at.height, `${shape.name}: the last control scrolls clear of Done`).toBeLessThanOrEqual((await done.boundingBox())!.y + 0.5);
      await closeMenu(start);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(web(`/ask?source=${sourceId}`));
  });

  await test.step('Shift+Enter starts a new line, Enter sends; the chat opens at the first question, and the live region says the answer is here', async () => {
    const field = start.getByTestId('ask-message-field');
    // Owner decision 35: the line under the box says so, while the field's script runs.
    await expect(start.getByTestId('ask-line-enter')).toHaveText('Enter sends; Shift+Enter starts a new line.', { useInnerText: true });
    await field.fill(QUESTION);
    await field.press('Shift+Enter');
    await expect(field, 'Shift+Enter starts a new line and sends nothing').toHaveValue(`${QUESTION}\n`);
    await expect(page).toHaveURL(/\/ask\?/);
    await field.press('Backspace');
    await field.press('Enter');
    chatId = await chatOpened(page, 1);
    await expect(page.getByTestId('ask-live')).toHaveText(/^The answer to question 1 is here, with \d+ statements?\.$/);
  });

  const turn = page.locator('#turn-1');
  await test.step('the head: Ask POII › the chat’s title, and Saved in POII, which opens the chat in the reading view', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('ask-reading-link')).toHaveAccessibleName(/^Saved in POII ?: open it in the reading view$/);
    await expect(page.getByTestId('ask-reading-link')).toHaveAttribute('href', `/sources/${chatId}/read`);
  });

  await test.step('the answer: the question as a bubble, POII and the model, statements with labels, the words they quote, numbered chips', async () => {
    await expect(turn).toHaveAttribute('data-state', 'answered');
    await expect(turn.getByRole('heading', { level: 2 })).toContainText('Your question');
    await expect(turn.getByTestId('ask-question')).toContainText(QUESTION);
    await expect(turn.getByTestId('ask-answer-head')).toHaveText(/^POII answered with Anthropic \S.*, (\d{1,2} \w{3} \d{4}, )?\d\d:\d\d UTC$/);
    await expect(turn.getByTestId('ask-answer-technical')).toContainText('Technical details');
    await expect(turn.getByTestId('ask-coverage')).toHaveAttribute('data-code', 'answered');
    await expect(turn.getByTestId('ask-statement')).not.toHaveCount(0);
    await expect(turn.locator('[data-testid="ask-citation"][data-code="confirmed"]')).not.toHaveCount(0);
    // The words a statement quotes are shown, with the chip of the place they are from at their end.
    const quoted = turn.locator('blockquote').filter({ has: page.getByTestId('ask-quote').filter({ hasText: DECISION }) }).first();
    await expect(quoted).toBeVisible();
    // In the serif, as the New look draws quoted words (owner decision 12): 27 px, with no rule beside them; the chip
    // at their end keeps the sans.
    expect(await quoteStyle(quoted), 'quoted words are in the serif at 27 px').toEqual({ family: 'Instrument Serif', size: '27px', rule: 'none', chip: 'Geist' });
    const chip = quoted.getByTestId('ask-citation');
    await expect(chip).toHaveAttribute('data-code', 'source');
    await expect(chip).toHaveAccessibleName(new RegExp(`^Source \\d+: ${escaped(sourceTitle)}, revision 1$`));
    await expect(chip).toHaveAttribute('href', new RegExp(`^/ask/${chatId}\\?evidence=where&turn=1&cite=\\d+#ask-evidence$`));
    const target = (await chip.boundingBox())!;
    expect(target.height, 'a chip is a 44 px target').toBeGreaterThanOrEqual(44);
    expect(target.width, 'a chip is a 44 px target').toBeGreaterThanOrEqual(44);
    await expect(turn.getByTestId('ask-label').first()).not.toHaveText('');
    // The mocked model writes the code of an item ("POII found this in M1"): people read the item's name instead.
    await expect(turn.getByTestId('ask-statements')).toContainText(`POII found this in ${sourceTitle}, revision 1:`);
    await expect(turn.getByTestId('ask-statements')).not.toContainText(/\bM\d+\b/);
  });

  await test.step('under the answer: Copy, Review what it suggests, its sources and its cost in one line', async () => {
    const actions = turn.getByTestId('ask-answer-actions');
    await expect(actions.getByTestId('ask-review-link')).toHaveAttribute('href', '#turn-1-proposals');
    await expect(actions.getByTestId('ask-evidence-link')).toHaveText(/^\d+ sources? of the answer to question 1$/);
    await expect(actions.getByTestId('ask-cost-line')).toHaveText(/^This reply \$[\d.]+\. Left today \$[\d.,]+ of \$[\d.,]+\.$/);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(web('/')).origin });
    await actions.getByRole('button', { name: 'Copy the answer' }).click();
    await expect(actions.getByTestId('ask-copied')).toHaveText('Copied');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied, 'the answer as text: its statements, the words they quote, the places by number').toContain(DECISION);
    expect(copied).toMatch(/\[1\] /);
  });

  await test.step('Where POII looked and Cost open; the approval for this chat shows under the chat', async () => {
    const looked = turn.getByTestId('ask-looked');
    await looked.locator('summary').click();
    await expect(looked).toContainText(/\S/);
    const cost = turn.getByTestId('ask-cost');
    await expect(cost.locator('summary')).toHaveText('Cost details');
    await cost.locator('summary').click();
    await expect(cost).toContainText('$');
    await expect(cost).toContainText('This chat so far');
    await expect(page.getByTestId('ask-consent-line')).toHaveAttribute('data-mode', 'once');
    // The approval's quiet line sits under the message box (C16), also now that the box stays at the column's foot.
    const boxAt = await page.getByTestId('ask-message').boundingBox();
    const lineAt = await page.getByTestId('ask-consent-line').boundingBox();
    expect(boxAt && lineAt && lineAt.y >= boxAt.y + boxAt.height - 1, 'the approval line is under the message box').toBe(true);
    await expect(page.getByTestId('ask-message-form').getByTestId('ask-how')).toHaveAttribute('data-checked', 'consent');
    // "How POII answers" is behind the box's button, which names the chat's model; the line under the box says what is
    // chosen, here the approval (ADR-0023 §2).
    const next = page.getByTestId('ask-message-form');
    expect(await next.getByTestId('ask-menu').evaluate(el => el.hasAttribute('popover') && !el.matches(':popover-open'))).toBe(true);
    await expect(next.getByTestId('ask-line')).toHaveText(/^Sending to AI is approved for this chat\./, { useInnerText: true });
    await expect(next.getByTestId('ask-menu-button')).not.toHaveText('', { useInnerText: true });
    await expect(next.getByTestId('ask-message-field')).toHaveAttribute('placeholder', 'Ask a follow-up');
    await expectNoSeriousAxeFindings(page, 'an answered chat');
  });

  await test.step('What was sent: the whole request, the system part and the message with the question', async () => {
    await turn.getByTestId('ask-sent-link').click();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/turns/1/sent$`));
    await expect(page.getByRole('heading', { level: 1, name: 'What was sent' })).toBeVisible();
    await expect(page.getByTestId('ask-sent-mode')).toHaveAttribute('data-code', 'once');
    await expect(page.getByTestId('ask-sent-model')).toContainText('Anthropic');
    await expect(page.getByTestId('ask-sent-proof'), 'the sha256, under Technical details').toHaveText(/^[0-9a-f]{64}$/);
    await expect(page.getByTestId('ask-request-system')).toHaveCount(1);
    await expect(page.getByTestId('ask-request-message').last()).toContainText(QUESTION);
    await expect(page.getByTestId('ask-request-message').last()).toContainText(DECISION);
    await expectNoSeriousAxeFindings(page, 'What was sent for a question');
  });
});

test('Propose as candidate: the proposal becomes one candidate awaiting review, never confirmed', async ({ page, request }) => {
  await page.goto(web(`/ask/${chatId}`));
  const proposal = page.locator('#turn-1').getByTestId('ask-proposal').filter({ hasText: PROPOSAL_TITLE });
  await expect(proposal).toHaveCount(1);
  // Its kind is the app's one kind tag (owner decision 7: a plain word tag, as everywhere else).
  const kind = proposal.getByTestId('record-kind');
  await expect(kind).toHaveClass('tag kind');
  await expect(kind).toHaveAttribute('data-code', 'decision');
  await expect(kind).toContainText('Decision');
  await proposal.getByRole('button', { name: 'Propose as candidate', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?notice=ask-proposed#proposal-1-\\d$`));
  const proposed = page.locator('#turn-1').getByTestId('ask-proposal').filter({ hasText: PROPOSAL_TITLE }).getByTestId('ask-proposed');
  await expect(proposed).toBeVisible();
  await expect(page.locator('#turn-1').getByTestId('ask-proposal').filter({ hasText: PROPOSAL_TITLE }).getByTestId('ask-propose-form')).toHaveCount(0);
  const recordId = (await proposed.getByRole('link').getAttribute('href'))!.split('/').pop()!;
  const record = await call(request, 'GET', `/v1/records/${recordId}`);
  expect(record.reviewState, 'a proposal becomes a candidate, never a confirmed record').toBe('candidate');
  expect(record.approvals).toEqual([]);
  await expectNoSeriousAxeFindings(page, 'a proposal proposed');
});

test('Ask every time: a follow-up opens Check before it is sent as a short sheet over the chat, the full page one link away; it sends nothing until Send, which answers it at #turn-2', async ({ page, request }) => {
  await page.goto(web(`/ask/${chatId}`));
  const box = page.getByTestId('ask-message-form');
  const sheet = page.getByTestId('ask-check');
  await expect(page.getByRole('heading', { level: 2, name: 'Ask a follow-up question' })).toBeVisible();
  await write(box, FOLLOW_UP, 'every_request');
  await send(box);

  await test.step('owner decision 34: with JavaScript, Send opens the check as a short sheet over the chat, at the question', async () => {
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?check=2#turn-2$`), { timeout: 30_000 });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { level: 2 })).toHaveText('Check before it is sent');
    await expect(sheet, 'the sheet takes focus: the next Tab reaches Send').toBeFocused();
    // One line: what goes (the question and the chat before it), to which model, at most what it costs, what is left today.
    await expect(sheet.getByTestId('ask-check-summary')).toHaveText(/^Your question(,| and) the chat so far\b.* to \S.*, at most \$[\d.]+\. Left today \$[\d.,]+\.$/);
    await expect(sheet.getByTestId('ask-check-all')).toHaveAttribute('href', `/ask/${chatId}/turns/2/preview`);
    await expect(sheet.getByTestId('ask-check-send').getByRole('button', { name: 'Send', exact: true })).toBeVisible();
    await expect(sheet.getByTestId('ask-check-cancel')).toHaveAttribute('href', `/ask/${chatId}#turn-2`);
    // The message box under it is hidden until the sheet closes, and the question is in the chat, not sent.
    await expect(page.locator('#ask-message')).toBeHidden();
    await expect(page.locator('#turn-2')).toHaveAttribute('data-state', 'unsent');
    const unsent = await call(request, 'GET', `/v1/chats/${chatId}/turns/2`);
    expect(unsent.state, 'opening the sheet sends nothing').toBe('unsent');
    await expectNoSeriousAxeFindings(page, 'Check before it is sent as a sheet over the chat');
  });

  await test.step('See everything that will be sent: the full page, every word of the request', async () => {
    await sheet.getByTestId('ask-check-all').click();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/turns/2/preview$`), { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1, name: 'Check before it is sent' })).toBeVisible();
    await expect(page.getByTestId('ask-preview-estimate')).toContainText('$');
    await expect(page.getByTestId('ask-preview-model')).toContainText('Anthropic');
    // Send is docked at the foot with what it sends: the question, the model by name, the most it may cost.
    await expect(page.getByTestId('ask-preview-summary')).toContainText(/^Question 2 to Claude [A-Za-z]+ [\d.]+, at most \$/);
    await expect(page.getByTestId('ask-request-message').last()).toContainText(FOLLOW_UP);
    // The question's earlier answer goes with it: the history is part of the request.
    await expect(page.getByTestId('ask-request-message')).not.toHaveCount(1);
    const unsent = await call(request, 'GET', `/v1/chats/${chatId}/turns/2`);
    expect(unsent.state, 'opening the preview sends nothing').toBe('unsent');
    await expectNoSeriousAxeFindings(page, 'a question’s preview');
  });

  await test.step('Cancel: the question stays in the chat, not sent, and the message box is back', async () => {
    // The sheet's own address opens it again, with a preview of its own.
    await page.goto(web(`/ask/${chatId}?check=2#turn-2`));
    await expect(sheet).toBeVisible();
    await sheet.getByTestId('ask-check-cancel').click();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}#turn-2$`));
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('#ask-message')).toBeVisible();
    await expect(page.locator('#turn-2')).toHaveAttribute('data-state', 'unsent');
  });

  await test.step('the address of the check for a question that is not waiting to be sent opens the chat alone', async () => {
    for (const other of [1, 9]) {
      await page.goto(web(`/ask/${chatId}?check=${other}`));
      await expect(page.locator('#ask-message')).toBeVisible();
      await expect(sheet, `question ${other}`).toHaveCount(0);
    }
    await page.goto(web(`/ask/${chatId}#turn-2`));
  });

  await test.step('the question’s own Send opens the sheet again; its Send sends the preview the sheet showed and answers at #turn-2', async () => {
    const own = page.locator('#turn-2').getByTestId('ask-send-turn-form');
    await own.locator('[data-testid="ask-how-choice"][data-how="every_request"]').check();
    await own.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?check=2#turn-2$`), { timeout: 30_000 });
    const previewId = await sheet.getAttribute('data-preview');
    expect(previewId).toMatch(/^[0-9a-f-]{36}$/);
    await sheet.getByTestId('ask-check-send').getByRole('button', { name: 'Send', exact: true }).click();
    expect(await chatOpened(page, 2)).toBe(chatId);
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('#turn-2')).toHaveAttribute('data-state', 'answered');
    await expect(page.getByTestId('ask-live')).toHaveText(/^The answer to question 2 is here/);
    const answered = await call(request, 'GET', `/v1/chats/${chatId}/turns/2`);
    expect(answered.previewId, 'Send sends the preview the sheet showed').toBe(previewId);
    await page.locator('#turn-2').getByTestId('ask-sent-link').click();
    await expect(page.getByTestId('ask-sent-mode')).toHaveAttribute('data-code', 'every_request');
    await expect(page.getByTestId('ask-request-message').last()).toContainText(FOLLOW_UP);
  });
});

test('Ask every time: a first question from /ask and from Home opens the new chat with the short check sheet; Cancel leaves it unsent', async ({ page, request }) => {
  // Owner decision 34: every send in "Ask every time" opens the sheet, the first question of a new chat too.
  const sheet = page.getByTestId('ask-check');
  for (const [what, path, formId] of [
    ['/ask', `/ask?source=${sourceId}`, 'ask-start-form'],
    ['Home', '/home', 'start-ask-form'],
  ] as const) {
    await test.step(`${what}: Send opens the new chat at its first question with the sheet over it`, async () => {
      await page.goto(web(path));
      const form = page.getByTestId(formId);
      await write(form, `${QUESTION} (${what})`, 'every_request');
      await send(form);
      await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}\?check=1#turn-1$/, { timeout: 30_000 });
      const id = CHAT_URL.exec(page.url())![1]!;
      await expect(sheet).toBeVisible();
      await expect(sheet, 'the sheet takes focus').toBeFocused();
      await expect(sheet).toHaveAttribute('data-turn', '1');
      await expect(sheet.getByTestId('ask-check-summary')).toHaveText(/^Your question\b.* to \S.*, at most \$[\d.]+\. Left today \$[\d.,]+\.$/);
      await expect(sheet.getByTestId('ask-check-all')).toHaveAttribute('href', `/ask/${id}/turns/1/preview`);
      await expect(page.locator('#ask-message'), 'the message box is hidden under the sheet').toBeHidden();
      await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'unsent');
      expect((await call(request, 'GET', `/v1/chats/${id}/turns/1`)).state, 'opening the sheet sends nothing').toBe('unsent');

      await sheet.getByTestId('ask-check-cancel').click();
      await expect(page).toHaveURL(new RegExp(`/ask/${id}#turn-1$`));
      await expect(sheet).toHaveCount(0);
      await expect(page.locator('#ask-message')).toBeVisible();
      await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'unsent');
      expect((await call(request, 'GET', `/v1/chats/${id}/turns/1`)).state, 'Cancel sends nothing').toBe('unsent');
    });
  }
});

test('This did not help: the chat moves to the most capable model, asks for approval again, and the question is back in the box', async ({ page, request }) => {
  await page.goto(web(`/ask/${chatId}`));
  await expect(page.locator('#turn-1').getByTestId('ask-did-not-help')).toHaveCount(0);
  await page.locator('#turn-2').getByTestId('ask-did-not-help').getByRole('button', { name: 'This did not help' }).click();
  await expect(page).toHaveURL(/[?&]notice=ask-top/);
  await expect(page).toHaveURL(/[?&]again=2[&#]/);
  await expect(page).toHaveURL(/#ask-message$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Ask again' })).toBeVisible();
  const box = page.getByTestId('ask-message-form');
  await expect(box.getByTestId('ask-message-field')).toHaveValue(FOLLOW_UP);
  // The approval for this chat covered Standard: the most capable model asks again (ADR-0020 §7).
  await expect(box.getByTestId('ask-how-choice')).not.toHaveCount(0);
  await expect(box.locator('[data-testid="ask-how-choice"][data-how="consent"]')).toHaveCount(0);
  await expect(box.locator('[data-testid="ask-how-choice"][data-how="approve"]')).toHaveCount(1);
  await expect(box.getByTestId('ask-approval-model')).toContainText('Most capable');
  const chat = await call(request, 'GET', `/v1/chats/${chatId}?limit=1`);
  expect(chat.tier).toBe('top');
  expect(chat.turnCount, 'nothing was sent or saved').toBe(2);
  await expectNoSeriousAxeFindings(page, 'Ask again');
});

test('Find only, no AI, and Nothing covers this, with and without AI', async ({ page }) => {
  await test.step('Find only, no AI: POII lists what it finds, labelled; nothing was sent', async () => {
    await page.goto(web(`/ask?source=${sourceId}`));
    const start = page.getByTestId('ask-start-form');
    await write(start, QUESTION, 'without_ai');
    await expect(start.getByTestId('ask-approval')).toBeHidden();
    await expect(start.getByTestId('ask-model')).toBeHidden();
    await send(start);
    await chatOpened(page, 1);
    const turn = page.locator('#turn-1');
    await expect(turn).toHaveAttribute('data-state', 'answered_without_ai');
    await expect(turn.locator('[data-testid="ask-found-item"][data-code="confirmed"]')).not.toHaveCount(0);
    await expect(turn.locator('[data-testid="ask-found-item"][data-code="source"]')).not.toHaveCount(0);
    await expect(turn.getByTestId('ask-sent-link')).toHaveCount(0);
    await expect(turn.getByTestId('ask-cost')).toHaveCount(0);
    await expect(turn.getByTestId('ask-proposals')).toHaveCount(0);
  });

  await test.step('a follow-up nothing covers, without AI', async () => {
    const box = page.getByTestId('ask-message-form');
    await write(box, 'What did we choose for the canteen menu and the coffee machine?', 'without_ai');
    await send(box);
    await chatOpened(page, 2);
    const turn = page.locator('#turn-2');
    await expect(turn.getByTestId('ask-coverage')).toHaveAttribute('data-code', 'not_covered');
    await expect(turn.getByTestId('ask-not-covered')).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'Find only, no AI and Nothing covers this');
  });

  await test.step('with AI: the provider says nothing covers the question', async () => {
    await page.goto(web(`/ask?source=${sourceId}`));
    const start = page.getByTestId('ask-start-form');
    await write(start, 'I think nothing covers when the weekly delivery leaves the depot in winter. Does it?', 'approve');
    await send(start);
    await chatOpened(page, 1);
    const turn = page.locator('#turn-1');
    await expect(turn).toHaveAttribute('data-state', 'answered');
    await expect(turn.getByTestId('ask-coverage')).toHaveAttribute('data-code', 'not_covered');
    await expect(turn.getByTestId('ask-not-covered')).toBeVisible();
    await expect(turn.getByTestId('ask-statement')).toHaveCount(0);
    await expect(turn.getByTestId('ask-sent-link')).toBeVisible();
    // POII saved the reply as its own, but the provider was called: the cost shows (ADR-0019 §6-7, ADR-0020 §7).
    await turn.getByTestId('ask-cost').locator('summary').click();
    await expect(turn.getByTestId('ask-cost-call')).toContainText('$');
    await expect(turn.getByTestId('ask-cost-day')).toContainText('Anthropic');
  });
});

test('at 360 px with JavaScript: /ask, a chat, a preview and What was sent in one column, the chat’s message box docked', async ({ browser, request }) => {
  // An unsent third question, so its preview has something to show.
  await call(request, 'POST', `/v1/chats/${chatId}/turns`, { message: 'Does the depot open early on Thursdays for the weekly delivery?' });
  const context = await phone(browser, true);
  const page = await context.newPage();
  try {
    for (const [what, path] of [
      ['/ask', `/ask?source=${sourceId}`],
      ['a chat', `/ask/${chatId}`],
      ['a question’s preview', `/ask/${chatId}/turns/3/preview`],
      ['a question’s preview as a sheet over the chat', `/ask/${chatId}?check=3#turn-3`],
      ['What was sent', `/ask/${chatId}/turns/1/sent`],
    ] as const) {
      await page.goto(web(path));
      await expectSoundLayout(page, `${what} at 360 px`);
      await expectTouchTargets(page, `${what} at 360 px`);
      await expectNoSeriousAxeFindings(page, `${what} at 360 px`);
      if (path === `/ask/${chatId}`) {
        expect(await quoteStyle(page.locator('#turn-1 blockquote').first()), 'quoted words on a phone: the serif at 22 px').toEqual({ family: 'Instrument Serif', size: '22px', rule: 'none', chip: 'Geist' });
      }
    }
    // The message box of /ask and of a chat is docked at the foot of the screen (ADR-0023 §2, amending ADR-0020 §9), and
    // nothing at the end of the page stays under it: the page keeps room for it.
    await page.goto(web(`/ask?source=${sourceId}`));
    await expect(page.getByTestId('ask-start-form').getByTestId('ask-message-field')).toBeVisible();
    const first = page.getByTestId('ask-start-form').locator('[data-dock="ask"]');
    expect(await first.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
    const firstAt = (await first.boundingBox())!;
    expect(Math.round(firstAt.y + firstAt.height), "/ask's box sits on the foot of the screen").toBe(740);
    expect(firstAt.height, "/ask's box leaves most of the screen to the page").toBeLessThan(740 / 3);
    await expect(first.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = (await page.locator('#main').boundingBox())!;
    expect(last.y + last.height, "the end of /ask clears its box").toBeLessThanOrEqual(firstAt.y + 0.5);
    await page.goto(web(`/ask/${chatId}`));
    const box = page.locator('#ask-message');
    expect(await box.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
    const docked = (await box.boundingBox())!;
    expect(Math.round(docked.y + docked.height), 'the box sits on the foot of the screen').toBe(740);
    expect(docked.height, 'the box leaves most of the screen to the chat').toBeLessThan(740 / 3);
    await expect(box.getByTestId('ask-message-field')).toBeVisible();
    await expect(box.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const end = (await page.locator('#main').boundingBox())!;
    expect(end.y + end.height, 'the end of the page scrolls clear of the box').toBeLessThanOrEqual(docked.y + 1);
    // Its button opens "How POII answers" as a sheet from the foot of the screen, over the box, all of it on the screen.
    const next = page.getByTestId('ask-message-form');
    await next.getByTestId('ask-menu-button').click();
    const sheet = next.getByTestId('ask-menu');
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(true);
    await expect(next.getByTestId('ask-how')).toBeVisible();
    const open = (await sheet.boundingBox())!;
    expect(open.y).toBeGreaterThanOrEqual(0);
    expect(Math.round(open.y + open.height)).toBeLessThanOrEqual(740);
    await sheet.getByRole('button', { name: 'Done', exact: true }).click();
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(false);
  } finally {
    await context.close();
  }
});

/** The shapes ADR-0023 §11 checks every new screen in: a phone and a desktop, each in the light and the dark theme. */
/** A quote's first font, size and left rule, and its chip's first font, as the browser draws them. */
const quoteStyle = (quote: Locator) =>
  quote.evaluate(el => {
    const first = (node: Element | null) => (node ? getComputedStyle(node).fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, '') : null);
    const cs = getComputedStyle(el);
    return { family: first(el), size: cs.fontSize, rule: cs.borderLeftStyle, chip: first(el.querySelector('[data-testid="ask-citation"] > span')) };
  });

const SHAPES = [
  { name: 'phone, light', viewport: { width: 390, height: 844 }, colorScheme: 'light' as const },
  { name: 'phone, dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const },
  { name: 'desktop, light', viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const },
  { name: 'desktop, dark', viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const },
];

/** Opens `path` in every shape and checks it with axe and the layout check. */
async function expectSoundInEveryShape(page: Page, path: string, what: string) {
  for (const shape of SHAPES) {
    await page.setViewportSize(shape.viewport);
    await page.emulateMedia({ colorScheme: shape.colorScheme });
    await page.goto(web(path));
    await expectNoSeriousAxeFindings(page, `${what} (${shape.name})`);
    await expectSoundLayout(page, `${what} (${shape.name})`);
  }
  await page.emulateMedia({ colorScheme: null });
}

test('ADR-0023 §2 and §4: the chat beside its evidence, where it was said, the marks and what was sent, on a desktop, a tablet and a phone', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const panel = page.getByTestId('ask-evidence');
  const now = { timeout: 10_000 };

  await test.step('a desktop: the evidence beside the chat, for the newest answer, with nothing to open or close', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(web(`/ask/${chatId}`));
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-view', 'where');
    await expect(panel).toHaveAttribute('data-turn', '2');
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Evidence for question 2');
    await expect(page.getByTestId('ask-evidence-open')).toBeHidden();
    await expect(panel.getByTestId('ask-evidence-close')).toBeHidden();
    const question = (await page.locator('#turn-1').boundingBox())!;
    const beside = (await panel.boundingBox())!;
    expect(beside.x, 'the evidence is beside the chat').toBeGreaterThanOrEqual(question.x + question.width);
    await expect(panel.getByTestId('ask-where-item')).not.toHaveCount(0);
    await expect(panel).toContainText('A chat can suggest records, never confirm them');
  });

  await test.step('Where it was said for question 1: the place a chip names, its quoted words in the marker, a link to it, and every place by number', async () => {
    await page.locator('#turn-1').getByTestId('ask-evidence-link').click(now);
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?evidence=where&turn=1#ask-evidence$`));
    await expect(panel).toHaveAttribute('data-turn', '1');
    await expect(page.locator('#turn-1').getByTestId('ask-evidence-link')).toHaveAttribute('aria-current', 'true');
    await expect(panel.getByTestId('ask-where-place')).toHaveAttribute('data-cite', '1');
    const chip = page.locator('#turn-1 blockquote').filter({ hasText: DECISION }).first().getByTestId('ask-citation');
    const no = (await chip.getAttribute('data-cite'))!;
    await chip.click(now);
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?evidence=where&turn=1&cite=${no}#ask-evidence$`));
    const place = panel.getByTestId('ask-where-place');
    await expect(place).toHaveAttribute('data-cite', no);
    await expect(place).toHaveAttribute('data-code', 'source');
    await expect(place.getByRole('heading', { level: 3 })).toHaveText(`${sourceTitle}, revision 1`);
    await expect(place.getByTestId('ask-where-passage').locator('mark')).toContainText(DECISION);
    await expect(place.getByTestId('ask-where-open')).toHaveAttribute('href', new RegExp(`^/sources/${sourceId}/read\\?`));
    await expect(place).toContainText(/Cited by statements? [\d, ]+/);
    await expect(panel.locator(`[data-testid="ask-where-item"][data-cite="${no}"] a`)).toHaveAttribute('aria-current', 'true');
    await expect(panel.locator('[data-testid="ask-where-item"][data-code="confirmed"]')).not.toHaveCount(0);
  });

  await test.step('Marks: every mark of the chat, here the proposed candidate, each opening in the reading view', async () => {
    await panel.locator('[data-testid="ask-evidence-view"][data-view="marks"]').click(now);
    await expect(page).toHaveURL(new RegExp(`evidence=marks&turn=1#ask-evidence$`));
    const tab = panel.locator('[data-testid="ask-evidence-view"][data-view="marks"]');
    await expect(tab).toHaveAttribute('aria-current', 'page');
    const count = Number((await tab.textContent())!.match(/^Marks \((\d+)\)$/)![1]);
    await expect(panel.getByTestId('ask-marks-item')).toHaveCount(count);
    const proposed = panel.getByTestId('ask-marks-item').filter({ hasText: PROPOSAL_TITLE }).first();
    await expect(proposed).toContainText(/awaiting review/i);
    await expect(proposed.getByRole('link', { name: /, open in the reading view$/ })).toHaveAttribute('href', new RegExp(`^/sources/${chatId}/read\\?mark=`));
  });

  await test.step('What was sent for question 1: the request as its own page shows it, and the way there', async () => {
    await panel.locator('[data-testid="ask-evidence-view"][data-view="sent"]').click(now);
    await expect(page).toHaveURL(new RegExp(`evidence=sent&turn=1#ask-evidence$`));
    const sent = panel.getByTestId('ask-evidence-sent');
    await expect(sent).toContainText('Ask once');
    await expect(sent.getByTestId('ask-request-message').last()).toContainText(QUESTION);
    await expect(sent.getByRole('link', { name: 'What was sent, on its own page' })).toHaveAttribute('href', `/ask/${chatId}/turns/1/sent`);
    // Question 3 was never sent: nothing to show.
    await page.goto(web(`/ask/${chatId}?evidence=sent&turn=3#ask-evidence`));
    await expect(panel.getByTestId('ask-evidence-nothing-sent')).toContainText('Nothing was sent');
  });

  await test.step('a tablet: "Show the evidence" opens it at the side over a dimmed page, the head row clear; the dimmed page and Close close it', async () => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(web(`/ask/${chatId}`));
    await expect(panel).toBeHidden();
    await page.getByTestId('ask-evidence-open').click(now);
    await expect(page).toHaveURL(/[?&]evidence=where/);
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
    const over = (await panel.boundingBox())!;
    expect(Math.round(over.x + over.width), 'it slides over from the side').toBe(1024);
    expect(Math.round(over.height), 'it is as tall as the screen').toBe(768);
    await expect(page.getByTestId('ask-evidence-scrim')).toHaveAttribute('href', `/ask/${chatId}#turn-2`);
    await expect(panel.getByTestId('ask-evidence-close')).toHaveAccessibleName('Close the evidence');
    // The page makes room for it: the head row (Ask POII › the title · Saved in POII) stays beside it, in view.
    const head = (await page.getByTestId('ask-reading-link').boundingBox())!;
    expect(head.x + head.width, 'Saved in POII stays beside the panel').toBeLessThanOrEqual(over.x + 0.5);
    await expectSoundLayout(page, 'the evidence over a tablet');
    // A press on the dimmed page closes it, as Close does.
    await page.getByTestId('ask-evidence-scrim').click({ ...now, position: { x: 40, y: 300 } });
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}#turn-2$`));
    await page.getByTestId('ask-evidence-open').click(now);
    await expect(panel).toBeVisible();
    await panel.getByTestId('ask-evidence-close').click(now);
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}#turn-2$`));
  });

  await test.step('a phone, without JavaScript: a sheet from the foot of the screen, opened and closed by links', async () => {
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      const plain = await context.newPage();
      await plain.goto(web(`/ask/${chatId}`));
      const sheet = plain.getByTestId('ask-evidence');
      await expect(sheet).toBeHidden();
      await plain.getByTestId('ask-evidence-open').click(now);
      await expect(sheet).toBeVisible();
      expect(await sheet.evaluate(el => getComputedStyle(el).position)).toBe('fixed');
      const box = (await sheet.boundingBox())!;
      expect(Math.round(box.y + box.height), 'the sheet sits on the foot of the screen').toBe(844);
      expect(box.width).toBe(390);
      expect(Math.round(box.height), 'it takes 84% of the screen, less what keeps the top bar and the head row in view').toBe(Math.min(Math.round(844 * 0.84), 844 - 132));
      const title = (await plain.getByRole('heading', { level: 1 }).boundingBox())!;
      expect(title.y + title.height, 'it never reaches the page\'s title').toBeLessThanOrEqual(box.y);
      // At 200% text the head row grows taller than the room above a sheet that still holds its close button and a few
      // lines, so the sheet may lie over it there, as a mark's card and an item's details may: text-size.spec.ts allows
      // it ("One allowance, on the phone"); the page scrolls above the sheet, and the sheet closes.
      await sheet.locator('[data-testid="ask-evidence-view"][data-view="sent"]').click(now);
      await expect(sheet).toBeVisible();
      await expect(sheet).toHaveAttribute('data-view', 'sent');
      await expectSoundLayout(plain, 'the evidence as a sheet on a phone without JavaScript');
      await expectTouchTargets(plain, 'the evidence as a sheet on a phone without JavaScript');
      await sheet.getByTestId('ask-evidence-close').click(now);
      await expect(sheet).toBeHidden();
    } finally {
      await context.close();
    }
  });
});

test('ADR-0023 §11: the chat, each evidence view, and a question’s Check before it is sent and What was sent pass axe and the layout check in both themes on a phone and a desktop', async ({ page }) => {
  test.setTimeout(300_000);
  for (const [path, what] of [
    [`/ask/${chatId}`, 'a chat beside its evidence'],
    [`/ask/${chatId}?evidence=where&turn=1#ask-evidence`, 'Where it was said'],
    [`/ask/${chatId}?evidence=marks&turn=1#ask-evidence`, 'Marks'],
    [`/ask/${chatId}?evidence=sent&turn=1#ask-evidence`, 'What was sent in the evidence'],
    [`/ask/${chatId}/turns/3/preview`, 'Check before it is sent for a question'],
    [`/ask/${chatId}?check=3#turn-3`, 'Check before it is sent as a sheet over the chat'],
    [`/ask/${chatId}/turns/1/sent`, 'What was sent for a question'],
  ] as const) {
    await test.step(what, () => expectSoundInEveryShape(page, path, what));
  }
});

test('without JavaScript on a 360 px phone: ask once, the answer, What was sent, Propose as candidate, Ask every time, Find only, no AI', async ({ browser, request }) => {
  const title = `Ask no script ${runId}`;
  const id = await newSource(request, title);
  const context = await phone(browser, false);
  const page = await context.newPage();
  try {
    await page.goto(web(`/ask?source=${id}`));
    await expectSoundLayout(page, '/ask without JavaScript');
    await expectTouchTargets(page, '/ask without JavaScript');
    await expectNoSeriousAxeFindingsWithoutScript(page, browser, '/ask without JavaScript');
    const start = page.getByTestId('ask-start-form');
    // Without a script the box's button still opens its menu (a native popover), with Ask once and its approval.
    await openMenu(start);
    await expect(start.getByTestId('ask-approval')).toBeVisible();
    await closeMenu(start);
    // Without the field's script Enter starts a new line, as in any text box, and the line under the box does not
    // claim that Enter sends: Send sends.
    await expect(start.getByTestId('ask-line-enter')).toBeHidden();
    await start.getByTestId('ask-message-field').fill('First line');
    await start.getByTestId('ask-message-field').press('Enter');
    await expect(start.getByTestId('ask-message-field')).toHaveValue('First line\n');
    await expect(page).toHaveURL(/\/ask\?/);
    await write(start, QUESTION);
    await send(start);
    const chat = await chatOpened(page, 1);
    const turn = page.locator('#turn-1');
    await expect(turn).toHaveAttribute('data-state', 'answered');
    await expect(turn.getByTestId('ask-statement')).not.toHaveCount(0);
    await expect(page.getByTestId('ask-live')).toHaveText(/^The answer to question 1 is here/);
    await expectSoundLayout(page, 'a chat without JavaScript');
    await expectTouchTargets(page, 'a chat without JavaScript');
    await expectNoSeriousAxeFindingsWithoutScript(page, browser, 'a chat without JavaScript');

    await turn.getByTestId('ask-sent-link').click();
    await expect(page.getByTestId('ask-request-message').last()).toContainText(QUESTION);
    await expectSoundLayout(page, 'What was sent without JavaScript');
    await expectNoSeriousAxeFindingsWithoutScript(page, browser, 'What was sent without JavaScript');

    await page.goto(web(`/ask/${chat}`));
    // Without JavaScript the chat's message box is not docked: it sits at the end of the chat (ADR-0023 §2).
    expect(await page.locator('#ask-message').evaluate(el => getComputedStyle(el).position)).toBe('static');
    const proposal = page.locator('#turn-1').getByTestId('ask-proposal').filter({ hasText: PROPOSAL_TITLE });
    await proposal.getByRole('button', { name: 'Propose as candidate', exact: true }).click();
    await expect(page).toHaveURL(/notice=ask-proposed/);
    await expect(page.locator('#turn-1').getByTestId('ask-proposal').filter({ hasText: PROPOSAL_TITLE }).getByTestId('ask-proposed')).toBeVisible();

    const box = page.getByTestId('ask-message-form');
    await write(box, FOLLOW_UP, 'every_request');
    await send(box);
    // Without JavaScript the browser keeps the #part of the address it posted from when the redirect names none.
    await expect(page).toHaveURL(new RegExp(`/ask/${chat}/turns/2/preview(#.*)?$`), { timeout: 30_000 });
    await expectSoundLayout(page, 'a preview without JavaScript');
    await expectTouchTargets(page, 'a preview without JavaScript');
    await expectNoSeriousAxeFindingsWithoutScript(page, browser, 'a preview without JavaScript');
    await page.getByTestId('ask-preview-send').getByRole('button', { name: 'Send', exact: true }).click();
    await chatOpened(page, 2);
    await expect(page.locator('#turn-2')).toHaveAttribute('data-state', 'answered');

    await write(page.getByTestId('ask-message-form'), QUESTION, 'without_ai');
    await send(page.getByTestId('ask-message-form'));
    await chatOpened(page, 3);
    await expect(page.locator('#turn-3')).toHaveAttribute('data-state', 'answered_without_ai');
    await expect(page.locator('#turn-3').getByTestId('ask-found-item')).not.toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the ways in: the menu, Home’s message box, Ask POII about this source and Ask about this passage', async ({ page, request }) => {
  await test.step('the menu: "New chat" (the menu’s words for Ask POII, ADR-0023 §4), marked as the current page on /ask', async () => {
    await page.goto(web('/ask'));
    const link = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: WORDS.newChat, exact: true });
    await expect(link).toHaveAttribute('href', '/ask');
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('ask-chats').getByTestId('ask-chat')).not.toHaveCount(0);
  });

  await test.step('Home: the message box with Ask every time and the no-AI choice; it starts a chat', async () => {
    // A file brought in just now, so it is among the newest that "Look in" lists. Its words are about something else,
    // so no answer in this file finds it.
    const lookInTitle = `Seed order ${runId}`;
    const lookInId = (await call(request, 'POST', '/v1/sources', { title: lookInTitle, kind: 'paste', content: `Tulips and crocuses for the east bed (${runId}).` })).id as string;
    await page.goto(web('/home'));
    const form = page.getByTestId('start-ask-form');
    await expect(form.getByTestId('ask-how-choice')).toHaveCount(2);
    // With AI on, Home asks every time unless the person chooses otherwise, and offers the models /ask offers.
    await expect(form.locator('[data-testid="ask-how-choice"][data-how="every_request"]')).toBeChecked();
    await expect(form.getByTestId('ask-model').locator('input:checked')).toHaveValue(/^anthropic:/);
    // Under the box: the starters and "Find only, no AI".
    await expect(page.getByTestId('ask-chips').getByRole('button', { name: 'Find only, no AI', exact: true })).toBeVisible();
    // "Look in": the whole workspace unless one file is chosen; a file just brought in is offered.
    await expect(form.getByTestId('home-look-in')).toHaveValue('');
    await expect(form.getByTestId('home-look-in').locator(`option[value="${lookInId}"]`)).toHaveText(lookInTitle);
    await write(form, QUESTION, 'without_ai');
    await expect(form.getByTestId('ask-model')).toBeHidden();
    await send(form);
    await chatOpened(page, 1);
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai');

    // "Find only, no AI" under the box sends the question without AI, whatever is chosen behind the button.
    await page.goto(web('/home'));
    await form.getByTestId('ask-message-field').fill(QUESTION);
    await expect(form.locator('[data-testid="ask-how-choice"][data-how="every_request"]')).toBeChecked();
    await page.getByTestId('ask-chips').getByRole('button', { name: 'Find only, no AI', exact: true }).click();
    await chatOpened(page, 1);
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai');
  });

  await test.step('the reading view: Ask POII about this source, and Ask about this passage in the selection bar', async () => {
    await page.goto(web(`/sources/${sourceId}/read`));
    await expect(page.getByTestId('reader-ask')).toHaveAttribute('href', new RegExp(`^/ask\\?source=${sourceId}`));
    await page.locator('#reading-text').evaluate((root, text) => {
      for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-o]'))) {
        const node = el.firstChild;
        const at = (node?.textContent ?? '').indexOf(text);
        if (node && at >= 0) {
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + text.length);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          return;
        }
      }
      throw new Error(`not found: ${text}`);
    }, DECISION);
    await page.getByTestId('select-to-mark').getByRole('link', { name: 'Ask about this passage' }).click();
    await expect(page).toHaveURL(new RegExp(`/ask\\?source=${sourceId}&revision=[0-9a-f-]{36}&select=\\d+-\\d+$`));
    await expect(page.getByTestId('ask-pinned')).toHaveText(DECISION);
    await expect(page.getByTestId('ask-scope')).toHaveAttribute('data-code', 'source');
    const form = page.getByTestId('ask-start-form');
    await write(form, 'Who decided this, and is it confirmed?', 'without_ai');
    await send(form);
    await chatOpened(page, 1);
    await expect(page.locator('#turn-1').getByTestId('ask-found-item').first()).toContainText(sourceTitle);
  });
});

test('a withheld answer: marking the source never send to AI withholds the answer that drew on it; people still read it', async ({ page, request }) => {
  const title = `Ask withheld ${runId}`;
  const id = await newSource(request, title);
  await page.goto(web(`/ask?source=${id}`));
  const start = page.getByTestId('ask-start-form');
  await write(start, QUESTION, 'approve');
  await send(start);
  const chat = await chatOpened(page, 1);
  await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered');
  await expect(page.locator('#turn-1').getByTestId('ask-propose-form')).not.toHaveCount(0);

  await call(request, 'PATCH', `/v1/sources/${id}`, { aiAllowed: false });
  await page.goto(web(`/ask/${chat}`));
  const turn = page.locator('#turn-1');
  await expect(turn.getByTestId('ask-withheld')).toBeVisible();
  await expect(turn.getByTestId('ask-statement')).not.toHaveCount(0);
  await expect(turn.getByTestId('ask-propose-form')).toHaveCount(0);
  await expectNoSeriousAxeFindings(page, 'a withheld answer');

  await turn.getByTestId('ask-sent-link').click();
  await expect(page.getByTestId('ask-sent-unavailable')).toHaveAttribute('data-code', 'never_send');
  await expect(page.getByTestId('ask-request-message')).toHaveCount(0);
  await expectNoSeriousAxeFindings(page, 'What was sent for a withheld answer');
});

test('Earlier questions: the last turn of an earlier page lists only its own answer’s marks, never a later turn’s', async ({ page, browser, request }) => {
  // Eleven turns answered without AI (nothing is sent, nothing is spent): the newest page holds turns 2 to 11, the
  // earlier page turn 1 alone, whose next question is not on that page.
  // Turn 1 is answered with AI (the mocked provider) under an approval for this chat, so it has a proposal and a request.
  const ask = (n: number) => `Question ${n} of a long chat: when does the weekly delivery leave the depot?`;
  const chat = (await call(request, 'POST', '/v1/chats', {
    message: ask(1), scope: { kind: 'source', sourceId }, provider: 'anthropic', tier: 'mid',
  })).chatId as string;
  const approval = await call(request, 'POST', '/v1/ai/consents', {
    mode: 'once', subject: { kind: 'chat', id: chat }, provider: 'anthropic', tasks: [{ task: 'ask', tier: 'mid' }], ceilingUsd: 1,
  });
  await call(request, 'POST', `/v1/chats/${chat}/turns/1/send`, { consentId: approval.id });
  await expect.poll(async () => (await call(request, 'GET', `/v1/chats/${chat}/turns/1`)).state, { timeout: 30_000 }).toBe('answered');
  for (let n = 2; n <= 11; n++) {
    await call(request, 'POST', `/v1/chats/${chat}/turns`, { message: ask(n) });
    await call(request, 'POST', `/v1/chats/${chat}/turns/${n}/send`, { withoutAi: true });
  }

  // Nothing is marked yet: the evidence panel's Marks says so and leads to the reading view (ADR-0023 §4).
  await page.goto(web(`/ask/${chat}?evidence=marks#ask-evidence`));
  await expect(page.getByTestId('ask-evidence').locator('[data-testid="ask-evidence-view"][data-view="marks"]')).toHaveText('Marks (0)');
  await expect(page.getByTestId('ask-marks-none').getByRole('link', { name: 'reading view' })).toHaveAttribute('href', `/sources/${chat}/read`);

  // A mark on the answers of turns 1, 2 and 11: the first line of POII's answer after each question.
  const reading = await call(request, 'GET', `/v1/sources/${chat}/reading`);
  const detail = await call(request, 'GET', `/v1/chats/${chat}?limit=50`);
  type Block = { type: string; role?: string; start: number; ranges: Array<[number, number]> };
  type Turn = { turnNo: number; message: { endChar: number } };
  const turnOf = (n: number) => (detail.turns as Turn[]).find(t => t.turnNo === n)!;
  const answerLine = (n: number) => {
    const answer = (reading.layout.blocks as Block[]).find(b => b.type === 'message' && b.role === 'assistant' && b.start >= turnOf(n).message.endChar)!;
    const [startChar, endChar] = answer.ranges.find(([a, b]) => b > a)!;
    return { sourceId: chat, startChar, endChar };
  };
  const title = (n: number) => `On the answer to question ${n} (${runId})`;
  for (const n of [1, 2, 11]) {
    await call(request, 'POST', '/v1/records', { kind: 'fact', title: title(n), statementMode: 'quoted', statedRole: 'unknown', evidence: [answerLine(n)] });
  }

  const listed = (p: Page, n: number) => p.locator(`#turn-${n}`).getByTestId('ask-answer-mark');
  await page.goto(web(`/ask/${chat}`));
  await expect(page.getByTestId('ask-turn')).toHaveCount(10);
  await expect(listed(page, 2)).toHaveCount(1);
  await expect(listed(page, 2)).toContainText(title(2));
  await expect(listed(page, 11)).toHaveCount(1);
  await expect(listed(page, 11)).toContainText(title(11));

  await page.getByTestId('ask-earlier').click();
  await expect(page).toHaveURL(new RegExp(`/ask/${chat}[?]before=2$`));
  await expect(page.getByTestId('ask-turn')).toHaveCount(1);
  await expect(listed(page, 1), 'its own mark only, not those of turns 2 and 11').toHaveCount(1);
  await expect(listed(page, 1)).toContainText(title(1));
  // The evidence panel stays on the earlier page: its links keep `before`; its Marks are the chat's, all three.
  const views = page.getByTestId('ask-evidence').getByTestId('ask-evidence-view');
  await expect(views.and(page.locator('[data-view="marks"]'))).toHaveAttribute('href', `/ask/${chat}?before=2&evidence=marks&turn=1#ask-evidence`);
  await expect(views.and(page.locator('[data-view="marks"]'))).toHaveText('Marks (3)');

  const context = await browser.newContext({ javaScriptEnabled: false });
  try {
    const plain = await context.newPage();
    await plain.goto(web(`/ask/${chat}?before=2`));
    await expect(listed(plain, 1)).toHaveCount(1);
    await expect(listed(plain, 1)).toContainText(title(1));
  } finally {
    await context.close();
  }

  // Proposing on the earlier page comes back to it, and so does "Back to the chat" from What was sent and the preview.
  const proposal = page.locator('#turn-1').getByTestId('ask-proposal').first();
  await proposal.getByRole('button', { name: 'Propose as candidate', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/ask/${chat}[?]before=2&notice=ask-proposed#proposal-1-[0-9]$`));
  await expect(page.locator('#turn-1').getByTestId('ask-proposed').first()).toBeVisible();
  await page.locator('#turn-1').getByTestId('ask-sent-link').click();
  await expect(page.getByRole('link', { name: 'Back to the chat' })).toHaveAttribute('href', `/ask/${chat}?before=2#turn-1`);
  await page.goto(web(`/ask/${chat}/turns/11/sent`));
  await expect(page.getByRole('link', { name: 'Back to the chat' })).toHaveAttribute('href', `/ask/${chat}#turn-11`);
});

test('a call that gave no usable answer still shows its cost and What was sent, and never says nothing was spent', async ({ page }) => {
  // The mocked provider answers "broken format" with text that is not the answer format: the call is made and counted,
  // and the API fails the turn as malformed.
  await page.goto(web(`/ask?source=${sourceId}`));
  const start = page.getByTestId('ask-start-form');
  await write(start, 'Please answer in a broken format: when does the weekly delivery leave the depot?', 'approve');
  await send(start);
  await chatOpened(page, 1);
  const turn = page.locator('#turn-1');
  await expect(turn).toHaveAttribute('data-state', 'failed');
  const failed = turn.getByTestId('ask-turn-failed');
  await expect(failed).toHaveAttribute('data-code', 'malformed');
  await expect(failed).toContainText('its cost is below');
  await expect(failed).not.toContainText('Nothing was saved');
  await expect(turn.getByTestId('ask-answer')).toHaveCount(0);
  await turn.getByTestId('ask-cost').locator('summary').click();
  await expect(turn.getByTestId('ask-cost-call')).toContainText('$');
  await expect(turn.getByTestId('ask-cost-total')).toContainText('$');
  await expectNoSeriousAxeFindings(page, 'a failed turn with its cost');
  await turn.getByTestId('ask-sent-link').click();
  await expect(page.getByTestId('ask-request-message').last()).toContainText('broken format');
});

test('/ask refuses an approval that does not cover the send before any chat is made', async ({ page, request }) => {
  // The only approval at hand is the one to ask once in the first chat: it never starts another chat. Posted as if the
  // form had offered it (the select can change the model without JavaScript; a form can be old), the action refuses it
  // in the form, and no chat is left behind.
  const consents = (await call(request, 'GET', '/v1/ai/consents')).consents as Array<{ id: string; state: string; subject: { kind: string; id: string | null } }>;
  const once = consents.find(c => c.state === 'in_force' && c.subject.kind === 'chat' && c.subject.id === chatId)!;
  expect(once, 'the first chat still has its approval to ask once').toBeTruthy();
  const chatsBefore = (await call(request, 'GET', '/v1/chats?mine=1&limit=50')).length as number;

  await page.goto(web(`/ask?source=${sourceId}`));
  const start = page.getByTestId('ask-start-form');
  await expect(start.locator('[data-testid="ask-how-choice"][data-how="consent"]'), 'no standing approval, so none is offered').toHaveCount(0);
  await write(start, QUESTION);
  await start.evaluate((form, consentId) => {
    const how = document.createElement('input');
    Object.assign(how, { type: 'radio', name: 'how', value: 'consent', checked: true });
    const named = document.createElement('input');
    Object.assign(named, { type: 'hidden', name: 'consentId', value: consentId });
    form.append(how, named);
  }, once.id);
  await send(start);
  await expect(start.getByTestId('problem')).toContainText('Your standing approval does not cover the provider and model chosen');
  await expect(page).toHaveURL(/\/ask[?]source=/);
  expect((await call(request, 'GET', '/v1/chats?mine=1&limit=50')).length, 'no chat was made').toBe(chatsBefore);
});

test('a decision an approval replaced reads Replaced in the chat, as in the reading view, with and without JavaScript', async ({ page, browser, request }) => {
  // Two decisions marked in the chat itself: the earlier on question 1 and on the start of its answer, the later on
  // question 2. The later is confirmed as replacing the earlier: the approval names it, so the earlier record itself
  // still says confirmed, and only the decisions in force say it was replaced.
  const reading = await call(request, 'GET', `/v1/sources/${chatId}/reading`);
  const detail = await call(request, 'GET', `/v1/chats/${chatId}?limit=10`);
  type Turn = { turnNo: number; message: { startChar: number; endChar: number } };
  const turnOf = (n: number) => (detail.turns as Turn[]).find(t => t.turnNo === n)!;
  const [one, two] = [turnOf(1), turnOf(2)];
  const answer = (reading.layout.blocks as Array<{ type: string; start: number; ranges: Array<[number, number]> }>)
    .find(b => b.type === 'message' && b.start >= one.message.endChar)!;
  const [answerStart, answerEnd] = answer.ranges[0]!;
  expect(answerStart, 'the answer to question 1 comes before question 2').toBeLessThan(two.message.startChar);
  const decision = async (title: string, evidence: Array<{ startChar: number; endChar: number }>) =>
    (await call(request, 'POST', '/v1/records', {
      kind: 'decision', title, lifecycleStatus: 'decided', statedRole: 'owner', statementMode: 'quoted',
      evidence: evidence.map(span => ({ sourceId: chatId, ...span })),
    })).id as string;
  const earlierTitle = `Deliveries leave on Tuesdays (${runId})`;
  const laterTitle = `Deliveries leave on Thursdays (${runId})`;
  const earlier = await decision(earlierTitle, [
    { startChar: one.message.startChar, endChar: one.message.endChar },
    { startChar: answerStart, endChar: answerEnd },
  ]);
  const later = await decision(laterTitle, [{ startChar: two.message.startChar, endChar: two.message.endChar }]);
  await call(request, 'POST', `/v1/records/${earlier}/confirm`, {});

  const turn1 = page.locator('#turn-1');
  const questionTag = (title: string, state: string) =>
    page.getByTestId('ask-question').getByRole('link', { name: `Decision, ${state}: ${title}, open in the reading view` });
  const answerMark = turn1.getByTestId('ask-answer-mark').filter({ hasText: earlierTitle });

  await test.step('confirmed, it reads Confirmed on its question and under the answer', async () => {
    await page.goto(web(`/ask/${chatId}`));
    await expect(questionTag(earlierTitle, 'confirmed')).toBeVisible();
    await expect(answerMark.locator('[data-code]')).toHaveAttribute('data-code', 'confirmed');
  });

  await call(request, 'POST', `/v1/records/${later}/confirm`, { antecedentRecordId: earlier, note: 'The depot changed its days.' });
  const record = await call(request, 'GET', `/v1/records/${earlier}`);
  expect(record.reviewState, 'the earlier record itself still says confirmed').toBe('confirmed');
  expect(record.supersededByReviewState ?? null, 'it names no successor: the approval of the later one names it').toBeNull();

  await test.step('replaced by the approval, it reads Replaced there; the decision in force reads Confirmed', async () => {
    await page.goto(web(`/ask/${chatId}`));
    await expect(questionTag(earlierTitle, 'replaced')).toBeVisible();
    await expect(questionTag(earlierTitle, 'replaced')).toHaveAttribute('data-state', 'replaced');
    // The New look puts a mark's tag after its words, not inside the mark (ADR-0023, steps 3 to 5).
    await expect(turn1.locator(`[data-testid="mark-tag"][aria-label^="Decision, replaced: ${earlierTitle}"]`)).toHaveAttribute('data-state', 'replaced');
    await expect(answerMark.locator('[data-code]')).toHaveAttribute('data-code', 'replaced');
    await expect(answerMark).toContainText('Decision, replaced');
    await expect(questionTag(laterTitle, 'confirmed')).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'a chat with a replaced decision');
  });

  await test.step('the evidence panel’s Marks lists every mark of the chat with the same states (ADR-0023 §4)', async () => {
    await page.goto(web(`/ask/${chatId}?evidence=marks#ask-evidence`));
    const marks = page.getByTestId('ask-evidence').getByTestId('ask-marks-item');
    await expect(marks.filter({ hasText: earlierTitle }).first()).toContainText('Decision, replaced');
    await expect(marks.filter({ hasText: laterTitle }).first()).toContainText('Decision, confirmed');
    await expect(marks.filter({ hasText: earlierTitle }).first().getByRole('link', { name: /, open in the reading view$/ }))
      .toHaveAttribute('href', new RegExp(`^/sources/${chatId}/read\\?mark=`));
    await expectNoSeriousAxeFindings(page, 'the marks of a chat with a replaced decision');
  });

  await test.step('the reading view the mark leads to says the same', async () => {
    await questionTag(earlierTitle, 'replaced').click();
    await expect(page).toHaveURL(new RegExp(`/sources/${chatId}/read[?]mark=`));
    await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveAttribute('data-code', 'replaced');
    await expect(page.getByRole('link', { name: `Decision, replaced: ${earlierTitle}` })).toHaveCount(2);
  });

  await test.step('without JavaScript, the same', async () => {
    const context = await phone(browser, false);
    try {
      const plain = await context.newPage();
      await plain.goto(web(`/ask/${chatId}`));
      await expect(plain.getByTestId('ask-question').getByRole('link', { name: `Decision, replaced: ${earlierTitle}, open in the reading view` })).toBeVisible();
      await expect(plain.locator('#turn-1').getByTestId('ask-answer-mark').filter({ hasText: earlierTitle })).toContainText('Decision, replaced');
    } finally {
      await context.close();
    }
  });
});

test('ADR-0025 §3: an answer from a PDF names the page of each passage it cites, where it was said and where POII looked, in the Reader’s words', async ({ page, request }) => {
  // Last, so that no other test finds this file. Page 2 is a picture with no text: a passage is named by the file's
  // own page number, not by its order in the text POII read.
  test.setTimeout(120_000);
  const title = `Harbour report ${runId}`;
  const job = await bringInFile(request, clean!.apiUrl, {
    title, fileName: 'harbour-report.pdf',
    bytes: makePdf({
      pages: [
        { lines: [`Invented harbour report ${runId}, the quillon berth.`, 'The quillon berth is closed for repairs until spring.'] },
        { picture: true },
        { lines: [`Invented harbour report ${runId}, the quillon crane.`, 'The quillon crane is booked for the spring repairs.'] },
      ],
    }),
  });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const pdfId = (job.result as { sourceId: string }).sourceId;
  const named = (n: number) => `${title}, revision 1, page ${n}`;

  await page.goto(web(`/ask?source=${pdfId}`));
  const start = page.getByTestId('ask-start-form');
  await write(start, 'What is planned for the quillon berth and the quillon crane?', 'approve');
  await send(start);
  const pdfChat = await chatOpened(page, 1);
  const turn = page.locator('#turn-1');
  await expect(turn).toHaveAttribute('data-state', 'answered');

  await test.step('each citation names its source, its revision and its page', async () => {
    // In the order search ranked them; one numbered chip for each page's passage, named for the place it opens in the
    // evidence panel (the New look), where the link to the Reader is (the last step).
    const chips = turn.getByTestId('ask-citation');
    await expect(chips).toHaveCount(2);
    const names = await chips.evaluateAll(els => els.map(el => (el.getAttribute('aria-label') ?? '').replace(/^Source \d+: /, '')));
    expect(names.sort()).toEqual([named(1), named(3)]);
  });

  await test.step('Where POII looked lists the passages sent with the same names', async () => {
    const looked = turn.getByTestId('ask-looked');
    await looked.locator('summary').click();
    await expect(looked.getByRole('link', { name: named(1), exact: true })).toBeVisible();
    await expect(looked.getByRole('link', { name: named(3), exact: true })).toBeVisible();
  });

  await test.step('Where it was said, in the evidence panel, names each page too and opens the Reader at the passage', async () => {
    await page.goto(web(`/ask/${pdfChat}?evidence=where&turn=1#ask-evidence`));
    const panel = page.getByTestId('ask-evidence');
    const rows = panel.getByTestId('ask-where-item');
    await expect(rows.getByText(named(1), { exact: true })).toBeVisible();
    await expect(rows.getByText(named(3), { exact: true })).toBeVisible();
    const place = panel.getByTestId('ask-where-place');
    await expect(place.getByRole('heading', { level: 3 })).toHaveText(new RegExp(`^${escaped(title)}, revision 1, page [13]$`));
    await expect(place.getByTestId('ask-where-open')).toHaveAttribute('href', new RegExp(`^/sources/${pdfId}/read\\?`));
    await expectNoSeriousAxeFindings(page, 'an answer citing a PDF');
  });
});
