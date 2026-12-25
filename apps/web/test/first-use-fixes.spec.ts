import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { PLANT_SALE_CHAT, PLANT_SALE_FILE, SATURDAY } from './first-use-sample';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// The four first-use findings (ADR-0015 step 9), each against the real built API and web app, with JavaScript and
// without, and with axe on the screens they changed:
// A. replacing an earlier decision is in sight when confirming, and a plain Confirm while others count asks "Does
//    this replace an earlier decision? Choose which";
// B. saving a source opens its reading view, saying what to do next;
// C. "Open an export" says which files it takes, and another kind of file gets a plain answer and the way in;
// D. a source with no marks says how to mark a decision, on every screen size, until something is marked.
// Each test sends several forms, with and without JavaScript; on a busy machine that takes longer than a minute.
test.describe.configure({ timeout: 150_000 });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);
const ID = '[0-9a-f-]{36}';
/** A send goes to the API and back; on a busy machine that takes longer than the default five seconds. */
const AFTER_SEND = { timeout: 45_000 };
/** The kit's conversation, made distinct per use: the same text saved twice is one source (deduplicated). */
const chat = (tag: string) => PLANT_SALE_CHAT.replace('# Plant sale planning', `# Plant sale planning (${tag} ${runId})`);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

type Pair = {
  sourceId: string;
  earlier: { id: string; title: string };
  later: { id: string; title: string; evidenceId: string };
};

/** A source with two decisions: the earlier one confirmed (it counts), the later one awaiting review. */
async function twoDecisions(request: APIRequestContext, tag: string): Promise<Pair> {
  const before = `Deliveries go out on Mondays (${tag}).`;
  const after = `From now on deliveries go out on Wednesdays (${tag}).`;
  const content = `Delivery plan ${tag} ${runId}\n${before}\n${after}\n`;
  const source = await post(request, '/v1/sources', { title: `Delivery plan ${tag} ${runId}`, kind: 'paste', content });
  const decision = (needle: string, title: string) =>
    post(request, '/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: source.id, startChar: content.indexOf(needle), endChar: content.indexOf(needle) + needle.length }],
    });
  const earlier = await decision(before, `Deliveries on Mondays ${tag} (${runId})`);
  await post(request, `/v1/records/${earlier.id}/confirm`, {}, 200);
  const later = await decision(after, `Deliveries on Wednesdays ${tag} (${runId})`);
  return {
    sourceId: source.id,
    earlier: { id: earlier.id, title: earlier.title },
    later: { id: later.id, title: later.title, evidenceId: later.evidence[0].id },
  };
}

/** Picks the earlier decision in a "Does it replace an earlier decision?" box, narrowing by words when there are many. */
async function pickEarlier(page: Page, box: string, pair: Pair, tag: string) {
  const find = page.getByTestId(box).getByRole('searchbox', { name: 'Find the earlier decision' });
  // The shared test database holds many decisions in force; past a few, the list is narrowed by words.
  if (await find.count()) {
    await find.fill(`Mondays ${tag} ${runId}`);
    await page.getByTestId(box).getByRole('button', { name: 'Find' }).click();
  }
  await page.getByTestId(`${box}-form`).getByRole('radio', { name: new RegExp(`^${escapeRegExp(pair.earlier.title)}`) }).check();
}

/** A title as a literal in a regular expression: every special character escaped, the backslash included. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function currentIds(request: APIRequestContext): Promise<Array<{ id: string; title: string }>> {
  const r = await request.get(`${api}/v1/decisions/current`);
  expect(r.status()).toBe(200);
  return ((await r.json()) as Array<{ record: { id: string; title: string } }>).map(d => d.record);
}

async function selectText(page: Page, needle: string) {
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
  }, needle);
}

const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function withoutScripts(browser: Browser, baseURL: string | undefined, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

test.describe('A. replacing an earlier decision', () => {
  test('the question is in sight before the plain Confirm; choosing replaces the earlier decision, and only the new one counts', async ({ page, request }, testInfo) => {
    const pair = await twoDecisions(request, 'a1');
    await page.goto(`/sources/${pair.sourceId}/read?mark=${pair.later.evidenceId}`);
    const card = page.getByTestId('mark-card');
    const choice = card.getByTestId('mark-replace');
    await expect(choice.getByRole('heading', { name: 'Does it replace an earlier decision?' })).toBeVisible();
    // Not a fold any more: nothing to open, and it comes before the plain Confirm, which says what it is.
    await expect(choice.locator('details')).toHaveCount(0);
    await expect(card.getByText('If it replaces nothing:')).toBeVisible();
    const top = (l: Locator) => l.evaluate(el => el.getBoundingClientRect().top);
    // The button itself: the form around it lays its parts out beside Reject and has no box of its own.
    expect(await top(choice)).toBeLessThan(await top(card.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true })));
    await expectNoSeriousAxeFindings(page, 'the replace choice in the mark card', testInfo);

    await pickEarlier(page, 'mark-replace', pair, 'a1');
    const form = page.getByTestId('mark-replace-form');
    // The reason is optional, as the API has it, and nothing is filled in for the person.
    await expect(form.getByLabel('Why it replaces it (optional)')).toHaveValue('');
    expect(await form.getByLabel('Why it replaces it (optional)').getAttribute('required')).toBeNull();
    await form.getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
    await expect(page).toHaveURL(/notice=confirmed-replacing/, AFTER_SEND);
    await expect(page.getByTestId('notice')).toContainText('no longer counts as current');
    await expect(card.getByTestId('mark-state')).toHaveText('Confirmed');
    await expect(card.getByTestId('mark-replaces')).toHaveText(pair.earlier.title);

    const current = await currentIds(request);
    expect(current.map(d => d.id)).toContain(pair.later.id);
    expect(current.map(d => d.id)).not.toContain(pair.earlier.id);
    // Decided now lists the new decision once, saying what it replaced; the earlier one is not listed as current.
    await page.goto('/picture');
    const rows = page.getByTestId('picture-decided').locator('li').filter({ hasText: `a1 (${runId})` });
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(pair.later.title);
    await expect(rows.getByTestId('picture-replaced')).toContainText(pair.earlier.title);

    // The earlier decision's mark says it was replaced, and by what.
    await page.goto(`/sources/${pair.sourceId}/read`);
    await expect(page.getByRole('link', { name: `Decision, replaced: ${pair.earlier.title}` })).toBeVisible();
  });

  test('a plain Confirm while others count asks "Does this replace an earlier decision? Choose which", and choosing fixes it', async ({ page, request }, testInfo) => {
    const pair = await twoDecisions(request, 'a2');
    await page.goto(`/sources/${pair.sourceId}/read?mark=${pair.later.evidenceId}`);
    await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page).toHaveURL(/notice=confirmed-others/, AFTER_SEND);
    const notice = page.getByTestId('notice');
    await expect(notice).toHaveText('Confirmed. Your name and the time were recorded with it. Does this replace an earlier decision? Choose which');
    // Both count until the person says otherwise.
    expect((await currentIds(request)).map(d => d.id)).toEqual(expect.arrayContaining([pair.earlier.id, pair.later.id]));

    await notice.getByRole('link', { name: 'Choose which' }).click();
    await expect(page).toHaveURL(new RegExp(`mark=${pair.later.evidenceId}&replace=#replace-earlier$`), AFTER_SEND);
    const chooser = page.getByTestId('mark-earlier');
    await expect(chooser.getByRole('heading', { name: 'Does it replace an earlier decision?' })).toBeVisible();
    await expectNoSeriousAxeFindings(page, 'choose which, after a plain Confirm', testInfo);
    await pickEarlier(page, 'mark-earlier', pair, 'a2');
    await page.getByTestId('mark-earlier-form').getByLabel('Why it replaces it (optional)').fill('The depot changed its days.');
    await page.getByTestId('mark-earlier-form').getByRole('button', { name: 'Confirm as replacing it' }).click();
    await expect(page).toHaveURL(/notice=confirmed-replacing/, AFTER_SEND);
    await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveText('Confirmed');
    await expect(page.getByTestId('mark-card')).toContainText(pair.earlier.title);

    // Only the replacement counts: neither the earlier decision nor the one confirmed on its own.
    const current = await currentIds(request);
    expect(current.map(d => d.id)).not.toContain(pair.earlier.id);
    expect(current.map(d => d.id)).not.toContain(pair.later.id);
    expect(current.filter(d => d.title === pair.later.title)).toHaveLength(1);
    await page.goto('/picture');
    const rows = page.getByTestId('picture-decided').locator('li').filter({ hasText: `a2 (${runId})` });
    await expect(rows).toHaveCount(1);
    await expect(rows.getByTestId('picture-replaced')).toContainText(pair.earlier.title);

    // The decision confirmed on its own is kept, with its history, and says what counts instead.
    await page.goto(`/records/${pair.later.id}`);
    await expect(page.getByTestId('record-replaced-now')).toContainText(pair.later.title);
    await page.goto(`/sources/${pair.sourceId}/read?mark=${pair.later.evidenceId}`);
    await expect(page.getByTestId('mark-card').getByTestId('mark-state')).toHaveAttribute('data-code', 'replaced');
    await expect(page.getByTestId('mark-card').getByTestId('mark-current')).toHaveText(pair.later.title);
  });

  test('the record page asks the same before its Confirm, and after a plain Confirm links to the choice', async ({ page, request }, testInfo) => {
    const pair = await twoDecisions(request, 'a3');
    await page.goto(`/records/${pair.later.id}`);
    const review = page.getByTestId('review-now');
    await expect(review.getByTestId('record-replace').getByRole('heading', { name: 'Does it replace an earlier decision?' })).toBeVisible();
    await expect(review.getByTestId('antecedent-preview')).toHaveText(/If it does replace one, choose it first\./);
    await expectNoSeriousAxeFindings(page, 'the replace choice on a record page', testInfo);
    await review.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/records/${pair.later.id}\\?notice=confirmed-others$`), AFTER_SEND);
    await expect(page.getByTestId('notice-link')).toHaveAttribute('href', `/records/${pair.later.id}?replace=#replace-earlier`);
    await page.getByTestId('notice-link').click();
    await expect(page.getByTestId('record-earlier')).toBeVisible();
    await pickEarlier(page, 'record-earlier', pair, 'a3');
    await page.getByTestId('record-earlier-form').getByRole('button', { name: 'Confirm as replacing it' }).click();
    await expect(page).toHaveURL(new RegExp(`/records/${ID}\\?notice=confirmed-replacing$`), AFTER_SEND);
    expect((await currentIds(request)).map(d => d.id)).not.toContain(pair.earlier.id);
  });

  test('without JavaScript, both ways of replacing are plain forms that work', async ({ browser, baseURL, request }) => {
    const first = await twoDecisions(request, 'a4');
    const second = await twoDecisions(request, 'a5');
    await withoutScripts(browser, baseURL, async page => {
      await page.goto(`/sources/${first.sourceId}/read?mark=${first.later.evidenceId}`);
      await pickEarlier(page, 'mark-replace', first, 'a4');
      await page.getByTestId('mark-replace-form').getByRole('button', { name: 'Confirm, and it replaces an earlier decision' }).click();
      await expect(page).toHaveURL(/notice=confirmed-replacing/, AFTER_SEND);

      await page.goto(`/sources/${second.sourceId}/read?mark=${second.later.evidenceId}`);
      await page.getByTestId('mark-confirm').getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page).toHaveURL(/notice=confirmed-others/, AFTER_SEND);
      await page.getByTestId('notice-link').click();
      await pickEarlier(page, 'mark-earlier', second, 'a5');
      await page.getByTestId('mark-earlier-form').getByRole('button', { name: 'Confirm as replacing it' }).click();
      await expect(page).toHaveURL(/notice=confirmed-replacing/, AFTER_SEND);
    });
    const ids = (await currentIds(request)).map(d => d.id);
    for (const gone of [first.earlier.id, second.earlier.id, second.later.id]) expect(ids).not.toContain(gone);
    expect(ids).toContain(first.later.id);
  });
});

test.describe('B. after saving a source', () => {
  test('saving opens the reading view, saying what to do next, with and without JavaScript', async ({ page, browser, baseURL }, testInfo) => {
    await page.goto('/sources/new#src-file');
    await page.locator('#src-file').setInputFiles({ name: PLANT_SALE_FILE, mimeType: 'text/markdown', buffer: Buffer.from(chat('b1')) });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`), AFTER_SEND);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(PLANT_SALE_FILE);
    await expect(page.getByTestId('notice')).toHaveText('Saved. Select a passage to mark a decision.');
    await expect(page.getByTestId('reading-text')).toHaveAttribute('data-kind', 'conversation');
    await expectNoSeriousAxeFindings(page, 'the reading view after saving', testInfo);

    await withoutScripts(browser, baseURL, async plain => {
      await plain.goto('/sources/new');
      await plain.getByLabel('Title').fill(`Saved without JavaScript ${runId}`);
      await plain.getByLabel('Paste text or Markdown').fill(chat('b2'));
      await plain.getByRole('button', { name: 'Save source', exact: true }).click();
      await expect(plain).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`), AFTER_SEND);
      await expect(plain.getByTestId('notice')).toHaveText('Saved. Select a passage to mark a decision.');
    });
  });
});

test.describe('C. which files an export takes', () => {
  test('the page says which files it takes; another kind of file gets a plain answer and the way it does come in', async ({ page }, testInfo) => {
    // Home's "Bring in" is one quiet line once there is something to read (owner decision 22): "Open an export" leads
    // to the page that says which files it takes.
    await page.goto('/home');
    await page.getByTestId('start-bring').getByRole('link', { name: 'Open an export' }).click();
    const takes = page.getByTestId('imports-takes');
    await expect(takes).toContainText('the ZIP file they send you, or the conversations.json inside it');
    await expect(takes.getByRole('link', { name: 'Bring in a conversation or document' })).toHaveAttribute('href', '/sources/new');

    const file = page.getByTestId('import-file');
    const answer = page.getByTestId('import-not-export');
    // A Markdown file: the kit's own conversation.
    await file.setInputFiles({ name: PLANT_SALE_FILE, mimeType: 'text/markdown', buffer: Buffer.from(PLANT_SALE_CHAT) });
    await expect(answer).toContainText('This is not a ChatGPT or Claude export, so this page cannot take it.');
    await expect(page.getByTestId('problem')).toHaveCount(0);
    await expectNoSeriousAxeFindings(page, 'not an export', testInfo);
    // JSON that is not an export: the API says so, and the page says it plainly too.
    await file.setInputFiles({ name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from('{"theme":"dark"}') });
    await expect(page.getByText('Working…')).toHaveCount(0, AFTER_SEND);
    await expect(answer).toContainText('This is not a ChatGPT or Claude export');
    await expect(page.getByTestId('problem')).toHaveCount(0);
    // The whole export as a ZIP: the import library takes it.
    await file.setInputFiles({ name: 'export.zip', mimeType: 'application/zip', buffer: Buffer.from('PK\u0003\u0004') });
    await expect(answer).toContainText('This is a ZIP file: the whole export.');
    await expect(answer.getByRole('link', { name: 'Bring in an export or files' })).toHaveAttribute('href', '/imports/library/new');

    await file.setInputFiles({ name: PLANT_SALE_FILE, mimeType: 'text/markdown', buffer: Buffer.from(PLANT_SALE_CHAT) });
    await answer.getByRole('link', { name: 'Bring in a conversation or document' }).click();
    await expect(page).toHaveURL(/\/sources\/new$/, AFTER_SEND);
    await expect(page.getByLabel('Paste text or Markdown')).toBeVisible();
  });

  test('without JavaScript the page still says which files it takes, and the way in for others', async ({ browser, baseURL }) => {
    await withoutScripts(browser, baseURL, async page => {
      await page.goto('/imports');
      await expect(page.getByTestId('imports-takes')).toContainText('the ZIP file they send you');
      await page.getByTestId('imports-takes').getByRole('link', { name: 'Bring in a conversation or document' }).click();
      await expect(page).toHaveURL(/\/sources\/new$/, AFTER_SEND);
    });
  });
});

test.describe('D. how to mark, before anything is marked', () => {
  test('a source with no marks shows every message and the hint, on a computer and at 360 px, until something is marked', async ({ page, request, browser, baseURL }, testInfo) => {
    const source = await post(request, '/v1/sources', { title: `Hint ${runId}`, kind: 'paste', content: chat('d') });
    const hint = page.getByTestId('mark-hint');
    for (const size of [{ width: 1280, height: 800 }, { width: 360, height: 760 }]) {
      await page.setViewportSize(size);
      await page.goto(`/sources/${source.id}/read`);
      await expect(hint).toHaveText('To mark a decision, select its words and choose Decision.');
      // In the first screen, before any scrolling.
      expect(await hint.evaluate(el => el.getBoundingClientRect().bottom <= window.innerHeight), `${size.width} px: in view`).toBe(true);
      // Nothing is folded away while nothing is marked: all eight messages are there to read.
      await expect(page.getByTestId('fold')).toHaveCount(0);
      await expect(page.getByTestId('message')).toHaveCount(8);
      expect(await noSideways(page), `${size.width} px: no sideways scroll`).toBe(true);
      await expectNoSeriousAxeFindings(page, `the marking hint at ${size.width} px`, testInfo);
    }

    await withoutScripts(browser, baseURL, async plain => {
      await plain.goto(`/sources/${source.id}/read`);
      await expect(plain.getByTestId('mark-hint')).toBeVisible();
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await selectText(page, SATURDAY);
    await page.getByTestId('select-to-mark').getByRole('link', { name: 'Decision' }).click();
    await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
    await expect(page).toHaveURL(/notice=marked/, AFTER_SEND);
    await expect(hint).toHaveCount(0);
  });
});
