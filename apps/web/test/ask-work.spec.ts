import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { makePdf } from '../../../packages/contracts/test/files/pdf-fixtures';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { bringInFile } from './files-api';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// Ask POII, "Work with a model" (ADR-0024 §13): choosing the mode on /ask, "Look in", Attach, "Your own instructions",
// "Check before it is sent" with "Ask once", the steps and the reads of a question, What was sent, the round check of
// "Ask every time", the scope page, and a PDF attached (read by a job of the API's before anything is sent, the owner's
// decision of 2026-12-14); with JavaScript on a computer and without it on a phone. The real built API and
// web app, in a clean install of their own whose API answers the provider hosts with a MOCKED provider (clean-install.ts,
// `mockAi`; mock-ai-provider.mjs plays a model that lists, reads the first file listed, then answers citing it and adds
// one statement of its own): fake keys, and no request ever reaches a real AI provider.
//
// The tests run in order on the one install, each from what the one before left. The API's own rules:
// apps/api/test/chat-work-*.api.test.ts.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
const DECISION = `Decision: the price list changes on the first of May (${runId}).`;
const PROJECT = `Work journey ${runId}`;
const FOLDER = 'Pricing';
const SOURCE_TITLE = `Pricing talks, March ${runId}`;
const QUESTION = 'When does the price list change?';
const ATTACHED = `Delivery notes ${runId}\n\nDecision: the van leaves at seven.\n`;
/** A PDF to attach: one page, with a decision the mocked model quotes when the question asks about the file attached. */
const PDF_DECISION = `Decision: the waybill is signed on arrival (${runId}).`;
const waybillPdf = () => makePdf({ pages: [{ lines: [`Waybill ${runId}`, PDF_DECISION] }] });
const CHAT_URL = /\/ask\/([0-9a-f-]{36})(\?[^#]*)?#turn-(\d+)$/;
let clean: CleanInstall | undefined;
let chatId = '';

const web = (path: string) => `${clean!.webUrl}${path}`;

async function call(request: APIRequestContext, method: 'GET' | 'POST', path: string, body?: unknown) {
  const r = await request.fetch(`${clean!.apiUrl}${path}`, { method, ...(body === undefined ? {} : { data: body }) });
  expect(r.ok(), `${method} ${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return r.json();
}

/** The chat opened at a question (`#turn-<n>`): the chat's id. */
async function chatOpened(page: Page, turnNo: number): Promise<string> {
  await expect(page, `the chat opens at question ${turnNo}`).toHaveURL(new RegExp(`/ask/[0-9a-f-]{36}(\\?[^#]*)?#turn-${turnNo}$`), { timeout: 45_000 });
  return CHAT_URL.exec(page.url())![1]!;
}

/**
 * Every control of the page's own content is at least 44 px high (and the buttons 44 px wide). A radio button or a
 * check box is one control with its words: its label is measured, as ask.spec.ts measures a radio button's.
 */
async function expectTouchTargets(page: Page, what: string) {
  const small = await page.evaluate(() => {
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const controls = Array.from(document.querySelectorAll(
      'main button, main select, main textarea, main summary, main label:has(> input[type="radio"]), main label:has(> input[type="checkbox"]), '
      + 'main input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"])',
    ));
    return controls.filter(shown).map(el => {
      const r = el.getBoundingClientRect();
      return { name: (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).replace(/\s+/g, ' ').trim().slice(0, 60), width: r.width, height: r.height, button: el.tagName === 'BUTTON' };
    }).filter(c => c.height < 43.5 || (c.button && c.width < 43.5));
  });
  expect(small, `${what}: controls smaller than 44 px`).toEqual([]);
}

/** Nothing on the page is wider than the window (a phone never scrolls sideways). */
async function expectNoSidewaysScroll(page: Page, what: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide, `${what}: the page scrolls sideways`).toBeLessThanOrEqual(1);
}

/** A context at a phone's width, with or without JavaScript. */
async function phone(browser: Browser, javaScriptEnabled: boolean) {
  return browser.newContext({ javaScriptEnabled, viewport: { width: 360, height: 740 }, hasTouch: true });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `askwork_${runId}`, { mockAi: true });
});

/** A project with a folder, and in it a source holding a decision: what "Look in" offers and the model reads. */
async function projectWithAFile(request: APIRequestContext): Promise<string> {
  const project = await call(request, 'POST', '/v1/projects', { name: PROJECT });
  const folder = await call(request, 'POST', '/v1/folders', { projectId: project.id, name: FOLDER, parentFolderId: null });
  const content = [SOURCE_TITLE, '', 'The team met to talk about prices.', '', DECISION, ''].join('\n');
  const source = await call(request, 'POST', '/v1/sources', { title: SOURCE_TITLE, kind: 'paste', content });
  await call(request, 'POST', '/v1/filing', { sourceIds: [source.id], folderId: folder.id });
  return project.id as string;
}

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

test('Work with a model from /ask: Look in a folder, attach a file, Ask once on Check before it is sent, then the answer with its steps and reads', async ({ page, request }) => {
  test.setTimeout(180_000);
  const projectId = await projectWithAFile(request);
  const start = page.getByTestId('ask-start-form');

  await test.step('/ask?mode=model: the mode as two plain choices; the parts of the mode chosen show, with the stylesheet alone', async () => {
    await page.goto(web('/ask?mode=model'));
    const mode = start.getByTestId('ask-mode');
    await expect(mode.getByRole('radio', { name: 'Work with a model' })).toBeChecked();
    await expect(mode).toContainText('The model asks to read from what you allow');
    await expect(mode).toContainText('POII picks what is read; every statement is cited');
    await expect(start.getByTestId('ask-work-part')).toBeVisible();
    // The message box's own Look in, model and ways are those of "From my records" (behind its button).
    await expect(start.getByTestId('ask-menu-button')).toBeHidden();
    await mode.getByRole('radio', { name: 'From my records' }).check();
    await expect(start.getByTestId('ask-work-part')).toBeHidden();
    await expect(start.getByTestId('ask-menu-button')).toBeVisible();
    await mode.getByRole('radio', { name: 'Work with a model' }).check();
    await expect(start.getByTestId('ask-work-part')).toBeVisible();
    await expect(start.getByTestId('ask-work-part').getByTestId('ask-look-in')).toHaveValue('named');
    await expect(start.getByTestId('ask-work-model')).toHaveValue(/^anthropic:mid$/);
    await expectNoSeriousAxeFindings(page, '/ask, Work with a model');
    await expectTouchTargets(page, '/ask, Work with a model');
  });

  await test.step('?project= starts "Look in" with that project of the person’s; anything else in it is ignored', async () => {
    const workLookIn = start.getByTestId('ask-work-part').getByTestId('ask-look-in');
    await page.goto(web(`/ask?mode=model&project=${projectId}`));
    await expect(workLookIn).toHaveValue(`project:${projectId}`);
    for (const other of ['0'.repeat(8) + '-0000-7000-8000-' + '0'.repeat(12), 'not-an-id']) {
      await page.goto(web(`/ask?mode=model&project=${other}`));
      await expect(workLookIn).toHaveValue('named');
    }
    await page.goto(web('/ask?mode=model'));
  });

  await test.step('a project’s page offers "Ask in this project", which opens it so; a project kept from AI does not', async () => {
    await page.goto(web(`/projects/${projectId}`));
    await page.getByTestId('project-ask').click();
    await expect(page).toHaveURL(web(`/ask?mode=model&project=${projectId}`));
    await expect(start.getByTestId('ask-work-part').getByTestId('ask-look-in')).toHaveValue(`project:${projectId}`);
    const kept = await call(request, 'POST', '/v1/projects', { name: `${PROJECT}, kept from AI`, neverSendDefault: true });
    await page.goto(web(`/projects/${kept.id}`));
    await expect(page.getByTestId('project-never-send')).toBeVisible();
    await expect(page.getByTestId('project-ask')).toHaveCount(0);
    await page.goto(web('/ask?mode=model'));
  });

  await test.step('Look in a folder, attach a text file, set instructions of your own, choose Ask once, and send', async () => {
    await start.getByTestId('ask-work-part').getByTestId('ask-look-in').selectOption({ label: `${PROJECT} › ${FOLDER}` });
    await start.getByTestId('ask-attach').setInputFiles({ name: 'delivery-notes.txt', mimeType: 'text/plain', buffer: Buffer.from(ATTACHED) });
    await start.getByTestId('ask-own-fold').locator('summary').click();
    await start.getByTestId('ask-own-instructions').fill('Answer in one sentence.');
    await start.locator('[data-testid="ask-work-how-choice"][data-how="approve"]').check();
    await start.getByTestId('ask-message-field').fill(QUESTION);
    await start.getByRole('button', { name: 'Send', exact: true }).click();
  });

  await test.step('Check before it is sent: the scope in words, what is never sent, the limits, the first request; then approve and send', async () => {
    await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}\/turns\/1\/preview\?how=approve$/, { timeout: 45_000 });
    await expect(page.getByRole('heading', { level: 1, name: 'Check before it is sent' })).toBeVisible();
    await expect(page.getByTestId('ask-work-check-scope')).toContainText(`This folder “${FOLDER}”`);
    await expect(page.getByTestId('ask-work-check-scope')).toContainText('No earlier chats');
    await expect(page.getByTestId('ask-work-check-never')).toContainText('also when the model asks for it');
    await expect(page.getByTestId('ask-work-check-limits')).toContainText('steps');
    await expect(page.getByTestId('ask-work-check-turn-limit')).toContainText('$1.00');
    await expect(page.getByTestId('ask-work-check-attachments').getByRole('listitem')).toHaveCount(1);
    await expect(page.getByTestId('ask-work-check-sentence')).toHaveText(
      'After this page POII sends what the model asks to read from this scope without asking you each time. Every read is listed under What was sent.',
    );
    await expect(page.getByTestId('ask-work-every-time')).toHaveText('Ask every time instead');
    await expect(page.getByTestId('ask-ceiling')).toHaveValue('2.00');
    await expect(page.getByTestId('ask-work-request').first()).toContainText(QUESTION);
    await expect(page.getByTestId('ask-work-request').first()).toContainText('Answer in one sentence.');
    await expectNoSeriousAxeFindings(page, 'Check before it is sent, Work with a model');
    await expectTouchTargets(page, 'Check before it is sent, Work with a model');
    await page.getByRole('button', { name: 'Approve for this chat and send' }).click();
    chatId = await chatOpened(page, 1);
  });

  const turn = page.locator('#turn-1');
  await test.step('the answer: the coverage line, the model\'s own statement labelled, the attachment, and "N reads"', async () => {
    await expect(turn).toHaveAttribute('data-state', 'answered');
    await expect(turn.getByTestId('ask-work-coverage')).toHaveText('From your records: 1 statement. From the model: 1 statement.');
    await expect(turn.locator('[data-testid="ask-statement"][data-code="model"]')).toHaveCount(1);
    await expect(turn.locator('[data-testid="ask-statement"][data-code="model"]')).toContainText('From the model, not from your records');
    await expect(turn.getByTestId('ask-work-attached')).toContainText('Attached:');
    await expect(turn.getByTestId('ask-work-reads-link')).toHaveText('2 reads');
    const looked = turn.getByTestId('ask-work-looked');
    await looked.locator('summary').click();
    await expect(looked.getByTestId('ask-work-step')).toHaveText([
      /^Step 1 of at most 5: your question, with 1 file you attached · Asked to read$/,
      /^Step 2 of at most 5: reading the list of what it may read · Asked to read$/,
      new RegExp(`^Step 3 of at most 5: reading “${SOURCE_TITLE}” · Answered$`),
    ]);
    await expect(looked.getByTestId('ask-work-read')).toHaveCount(3);
  });

  await test.step('the scope line at the top of the chat, with change and Stop sharing with the model', async () => {
    const line = page.getByTestId('ask-work-scope-line');
    await expect(line).toContainText(`Looks in: This folder “${FOLDER}” · No earlier chats`);
    await expect(line.getByRole('link', { name: 'change what the model may read' })).toHaveAttribute('href', `/ask/${chatId}/scope`);
    await expect(line.getByRole('button', { name: 'Stop sharing with the model' })).toBeVisible();
    await expect(page.getByTestId('ask-withdraw-form')).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'an answered chat of Work with a model');
    await expectTouchTargets(page, 'an answered chat of Work with a model');
  });

  await test.step('"2 reads" opens What was sent in the evidence panel: every step and every read; its own page too', async () => {
    await turn.getByTestId('ask-work-reads-link').click();
    const panel = page.getByTestId('ask-evidence');
    await expect(panel).toHaveAttribute('data-view', 'sent');
    await expect(panel.getByTestId('ask-work-sent-step')).toHaveCount(3);
    await expect(panel.getByTestId('ask-work-sent-reads').getByTestId('ask-work-read')).toHaveCount(3);
    await expect(panel.getByTestId('ask-work-request').first()).toContainText(QUESTION);
    await page.goto(web(`/ask/${chatId}/turns/1/sent`));
    await expect(page.getByTestId('ask-sent-work')).toBeVisible();
    await expect(page.getByTestId('ask-work-sent-step')).toHaveCount(3);
    await expect(page.getByTestId('ask-work-message').filter({ hasText: DECISION })).not.toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'What was sent, Work with a model');
  });
});

/**
 * Chooses how POII answers in a chat's message box: behind the box's button (components/ai/MessageBox), a native
 * popover, opened and closed again as ask.spec.ts does; nothing to open where the page draws it open.
 */
async function chooseHow(form: Locator, how: 'every_request' | 'approve' | 'consent' | 'without_ai') {
  const menu = form.getByTestId('ask-menu');
  const closed = await menu.evaluate(el => el.hasAttribute('popover') && !el.matches(':popover-open'));
  if (closed) {
    await form.getByTestId('ask-menu-button').click();
    await expect.poll(() => menu.evaluate(el => el.matches(':popover-open'))).toBe(true);
  }
  await form.locator(`[data-testid="ask-how-choice"][data-how="${how}"]`).check();
  if (closed) await menu.getByRole('button', { name: 'Done', exact: true }).click();
}

test('Ask every time: the question waits after each step that asks to read; Send these, then Answer without them', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(web(`/ask/${chatId}`));
  const form = page.getByTestId('ask-message-form');
  await form.getByTestId('ask-message-field').fill('Which month does the price list change in?');
  await chooseHow(form, 'every_request');
  await form.getByRole('button', { name: 'Send', exact: true }).click();

  await test.step('Check before it is sent, under Ask every time: Send', async () => {
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/turns/2/preview$`), { timeout: 45_000 });
    await expect(page.getByTestId('ask-work-check-every')).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  });

  await test.step('the round check of step 1: it asks for the list; nothing is read until you choose', async () => {
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/turns/2/rounds/1$`), { timeout: 45_000 });
    await expect(page.getByRole('heading', { level: 1, name: 'What the model asks to read' })).toBeVisible();
    await expect(page.getByTestId('ask-round-asked').getByTestId('ask-work-read')).toHaveCount(1);
    await expect(page.getByTestId('ask-round-asked')).toContainText('the list of what it may read');
    // Nothing is sent yet: each read says what Send these would send, never that it was sent.
    await expect(page.getByTestId('ask-round-asked').getByTestId('ask-work-read')).toContainText(/^Listed files the list of what it may read\s*With Send these: Sent whole \(/);
    await expect(page.getByTestId('ask-round-asked')).not.toContainText('sent in step');
    await expectNoSeriousAxeFindings(page, 'the round check');
    await expectTouchTargets(page, 'the round check');
    await page.getByRole('button', { name: 'Send these' }).click();
  });

  await test.step('the round check of step 2: it asks for the file; Answer without them', async () => {
    await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/turns/2/rounds/2$`), { timeout: 45_000 });
    await expect(page.getByTestId('ask-round-asked')).toContainText(SOURCE_TITLE);
    await page.getByRole('button', { name: 'Answer without them' }).click();
    await chatOpened(page, 2);
  });

  await test.step('the answer covers nothing, and the read not sent says so', async () => {
    const turn = page.locator('#turn-2');
    await expect(turn).toHaveAttribute('data-state', 'answered');
    await expect(turn.getByTestId('ask-not-covered')).toContainText('Nothing the model read covers this.');
    await expect(turn.locator('[data-testid="ask-work-read"][data-outcome="refused"]')).toContainText('Not sent: you chose not to send it');
  });
});

test('the scope page: Everything except never-send widens what the model may read, and POII says it asks again', async ({ page }) => {
  await page.goto(web(`/ask/${chatId}`));
  await page.getByTestId('ask-work-scope-line').getByRole('link', { name: 'change what the model may read' }).click();
  await expect(page).toHaveURL(new RegExp(`/ask/${chatId}/scope$`));
  await expect(page.getByRole('heading', { level: 1, name: 'What the model may read' })).toBeVisible();
  await expect(page.getByTestId('ask-look-in')).toHaveValue(/^folder:/);
  await expect(page.getByTestId('ask-turn-limit')).toHaveValue('1.00');
  await expectNoSeriousAxeFindings(page, 'the scope page');
  await expectTouchTargets(page, 'the scope page');
  await page.getByTestId('ask-look-in').selectOption('workspace');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/ask/${chatId}\\?notice=ask-scope-widened$`));
  await expect(page.getByTestId('ask-work-scope-line')).toContainText('Looks in: Everything except never-send · No earlier chats');
});

test('without JavaScript on a phone: /ask with the mode, a file attached by a plain form post, Find without AI, and the pages of this mode', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await phone(browser, false);
  try {
    const page = await context.newPage();
    await page.goto(web('/ask?mode=model'));
    const start = page.getByTestId('ask-start-form');
    await expect(start.getByTestId('ask-work-part')).toBeVisible();
    await expectNoSidewaysScroll(page, '/ask, Work with a model, a phone without JavaScript');
    await expectTouchTargets(page, '/ask, Work with a model, a phone without JavaScript');
    await start.getByTestId('ask-attach').setInputFiles({ name: 'van.txt', mimeType: 'text/plain', buffer: Buffer.from(ATTACHED) });
    await start.locator('[data-testid="ask-work-how-choice"][data-how="without_ai"]').check();
    await start.getByTestId('ask-message-field').fill('When does the van leave?');
    await start.getByRole('button', { name: 'Send', exact: true }).click();
    const id = await chatOpened(page, 1);
    const turn = page.locator('#turn-1');
    await expect(turn).toHaveAttribute('data-state', /^answered_without_ai$|^waiting$/);
    if ((await turn.getAttribute('data-state')) === 'waiting') {
      await turn.getByRole('link', { name: 'Check again' }).click();
      await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai', { timeout: 30_000 });
    }
    await expect(page.locator('#turn-1').getByTestId('ask-work-attached')).toContainText('Attached:');
    await expect(page.getByTestId('ask-work-scope-line')).toContainText('Looks in: Only what I attach or name');
    await expectNoSidewaysScroll(page, 'a chat of Work with a model, a phone without JavaScript');
    await expectTouchTargets(page, 'a chat of Work with a model, a phone without JavaScript');

    await page.goto(web(`/ask/${id}/scope`));
    await expect(page.getByTestId('ask-scope-form')).toBeVisible();
    await expectNoSidewaysScroll(page, 'the scope page, a phone without JavaScript');
    await page.goto(web(`/ask/${chatId}/turns/1/sent`));
    await expect(page.getByTestId('ask-work-sent-step')).toHaveCount(3);
    await expectNoSidewaysScroll(page, 'What was sent, a phone without JavaScript');
  } finally {
    await context.close();
  }
});

test('with JavaScript on a phone: /ask with the mode, and the chat of this mode with its evidence as a sheet', async ({ browser }) => {
  const context = await phone(browser, true);
  try {
    const page = await context.newPage();
    await page.goto(web('/ask?mode=model'));
    await expect(page.getByTestId('ask-start-form').getByTestId('ask-work-part')).toBeVisible();
    await expectNoSidewaysScroll(page, '/ask, Work with a model, a phone');
    await expectTouchTargets(page, '/ask, Work with a model, a phone');
    await expectNoSeriousAxeFindings(page, '/ask, Work with a model, a phone');
    await page.goto(web(`/ask/${chatId}`));
    await expect(page.getByTestId('ask-work-scope-line')).toBeVisible();
    await page.locator('#turn-1').getByTestId('ask-work-reads-link').click();
    await expect(page.getByTestId('ask-evidence')).toHaveAttribute('data-view', 'sent');
    await expect(page.getByTestId('ask-evidence').getByTestId('ask-work-sent-step')).toHaveCount(3);
    await expectNoSidewaysScroll(page, 'a chat of Work with a model, a phone');
  } finally {
    await context.close();
  }
});

/**
 * A PDF attached to a question of this mode, by the message box: the action waits while POII reads it (a job of the
 * API's; "Reading the file…" in the chat when it takes longer), then Check before it is sent lists it, and the answer
 * cites it, with the page its text came from. With JavaScript on a computer, and without it on a phone.
 */
async function attachPdfAndAsk(page: Page, fileName: string) {
  await page.goto(web('/ask?mode=model'));
  const start = page.getByTestId('ask-start-form');
  await expect(start.getByTestId('ask-attach')).toHaveAttribute('accept', /\.pdf/);
  await expect(start.getByTestId('ask-work-part')).toContainText('PDFs, Word, PowerPoint and Excel files');
  await start.getByTestId('ask-attach').setInputFiles({ name: fileName, mimeType: 'application/pdf', buffer: waybillPdf() });
  await start.locator('[data-testid="ask-work-how-choice"][data-how="approve"]').check();
  await start.getByTestId('ask-message-field').fill('What does the attached file say?');
  await start.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Check before it is sent, after the PDF was read: the attachment sent whole, its text in the first request. */
async function expectPdfChecked(page: Page) {
  await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}\/turns\/1\/preview\?how=approve$/, { timeout: 60_000 });
  const attachments = page.getByTestId('ask-work-check-attachments');
  await expect(attachments.getByRole('listitem')).toHaveCount(1);
  await expect(attachments.getByRole('listitem')).toHaveAttribute('data-code', 'whole');
  const request = page.getByTestId('ask-work-request').first();
  await expect(request).toContainText('Attached file F1, whole:');
  await expect(request).toContainText(PDF_DECISION);
}

/** The answer: it quotes the PDF, the file is listed under the question, and its read says which page was sent. */
async function expectPdfAnswered(page: Page) {
  const turn = page.locator('#turn-1');
  await expect(turn.getByTestId('ask-work-attached')).toContainText('Attached: waybill');
  await expect(turn.getByTestId('ask-work-attached-reading'), 'read whole: nothing more to say').toHaveCount(0);
  await expect(turn.locator('[data-testid="ask-statement"][data-code="source"]')).toContainText(PDF_DECISION);
  const looked = turn.getByTestId('ask-work-looked');
  await looked.locator('summary').click();
  await expect(looked.getByTestId('ask-work-step')).toHaveText([/^Step 1 of at most 5: your question, with 1 file you attached · Answered$/]);
  await expect(looked.getByTestId('ask-work-read')).toHaveCount(1);
  await expect(looked.getByTestId('ask-work-read-places')).toHaveText('page 1');
}

test('a PDF attached is read before anything is sent: Check before it is sent lists it, and the answer cites its page', async ({ page }) => {
  test.setTimeout(180_000);
  await attachPdfAndAsk(page, 'waybill.pdf');
  await test.step('Check before it is sent, once the file is read', async () => {
    await expectPdfChecked(page);
    await expectNoSeriousAxeFindings(page, 'Check before it is sent, a PDF attached');
    await page.getByRole('button', { name: 'Approve for this chat and send' }).click();
  });
  await test.step('the answer, from the PDF', async () => {
    const id = await chatOpened(page, 1);
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered', { timeout: 30_000 });
    await expectPdfAnswered(page);
    await expect(page.getByTestId('ask-work-reading'), 'nothing is being read any more').toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'a chat with a PDF attached');
    await expectTouchTargets(page, 'a chat with a PDF attached');
    await page.goto(web(`/ask/${id}/turns/1/sent`));
    await expect(page.getByTestId('ask-work-read-places')).toHaveText('page 1');
    await expect(page.getByTestId('ask-work-message').filter({ hasText: PDF_DECISION })).not.toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'What was sent, a PDF attached');
  });
});

test('without JavaScript on a phone: a PDF attached by a plain form post is read, checked, sent and answered', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await phone(browser, false);
  try {
    const page = await context.newPage();
    await attachPdfAndAsk(page, 'waybill-phone.pdf');
    await expectPdfChecked(page);
    await expectNoSidewaysScroll(page, 'Check before it is sent, a PDF attached, a phone without JavaScript');
    await page.getByRole('button', { name: 'Approve for this chat and send' }).click();
    await chatOpened(page, 1);
    if ((await page.locator('#turn-1').getAttribute('data-state')) === 'waiting') {
      await page.locator('#turn-1').getByRole('link', { name: 'Check again' }).click();
    }
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered', { timeout: 30_000 });
    await expectPdfAnswered(page);
    await expectNoSidewaysScroll(page, 'a chat with a PDF attached, a phone without JavaScript');
    await expectTouchTargets(page, 'a chat with a PDF attached, a phone without JavaScript');
  } finally {
    await context.close();
  }
});

test('ADR-0025 §3: an answer from a PDF the model read names the page it quotes, in the citation and in Where it was said', async ({ page, request }) => {
  // Last, so that no other test lists this file. Page 1 is a picture with no text: the page named is the file's own.
  test.setTimeout(180_000);
  const title = `Harbour report ${runId}`;
  const job = await bringInFile(request, clean!.apiUrl, {
    title, fileName: 'harbour-report.pdf',
    bytes: makePdf({
      pages: [
        { picture: true },
        { lines: [`Invented harbour report ${runId}, the quillon berth.`, 'The quillon berth is closed for repairs until spring.'] },
      ],
    }),
  });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const pdfId = (job.result as { sourceId: string }).sourceId;
  // A chat that may read this file alone, sent under an approval for it, as "Check before it is sent" gives one (the
  // first test goes through that page). The mock model lists, reads the file, and quotes its first line.
  const chat = await call(request, 'POST', '/v1/chats', {
    mode: 'model', message: 'What does the harbour report say?', scope: { files: { kind: 'named', sourceIds: [pdfId] }, chats: { kind: 'none' } },
  });
  const consent = await call(request, 'POST', '/v1/ai/consents', {
    mode: 'once', subject: { kind: 'chat', id: chat.chatId }, provider: 'anthropic', tasks: [{ task: 'work', tier: 'mid' }],
  });
  await call(request, 'POST', `/v1/chats/${chat.chatId}/turns/1/send`, { consentId: consent.id });
  await expect.poll(async () => (await call(request, 'GET', `/v1/chats/${chat.chatId}/turns/1`)).state, { timeout: 60_000 }).toBe('answered');
  const named = `${title}, revision 1, page 2`;

  await page.goto(web(`/ask/${chat.chatId}`));
  // The answer's one numbered chip is named for the place it quotes; it opens the evidence panel there (the New look).
  const chip = page.locator('#turn-1').getByTestId('ask-citation');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAccessibleName(`Source 1: ${named}`);
  await page.goto(web(`/ask/${chat.chatId}?evidence=where&turn=1#ask-evidence`));
  const panel = page.getByTestId('ask-evidence');
  const place = panel.getByTestId('ask-where-place');
  await expect(place.getByRole('heading', { level: 3 })).toHaveText(named);
  await expect(place.getByTestId('ask-where-open')).toHaveAttribute('href', new RegExp(`^/sources/${pdfId}/read\\?`));
  await expect(panel.getByTestId('ask-where-item').getByText(named, { exact: true })).toBeVisible();
  await expectNoSeriousAxeFindings(page, 'an answer of Work with a model citing a PDF');
});
