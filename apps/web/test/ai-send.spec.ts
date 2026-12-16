import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { startCleanInstall, type CleanInstall } from './clean-install';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';

// "Send" of "Ask every time" on the finding-decisions page, with JavaScript and without it, on a 360 px phone, against
// a clean install of its own whose API answers the provider hosts with a MOCKED provider (clean-install.ts, `mockAi`;
// mock-ai-provider.mjs): fake keys, and no request ever reaches a real AI provider. Whether a press called the provider
// is read from the ledger (`GET /v1/ai/usage`, its `calls`).
//
// The page prepares the preview on arrival, for the passage the address names, and shows it at its own address. Without
// JavaScript the form posts and the page is drawn again at the preview's address, by which time the preview is used
// (`preview_used`): the reply (the drafts, the cost, what was sent) must still show, as it does with JavaScript, with
// the same part of the file in its links. The preview itself is no longer drawn then, so the reply shows what
// was sent in full instead of pointing at a preview above. The used preview is never sent twice: its address shows that
// it was used, with nothing to press. axe runs at the phone's width on every screen.
test.describe.configure({ mode: 'serial' });

const runId = Date.now().toString(36);
let clean: CleanInstall | undefined;

const web = (path: string) => `${clean!.webUrl}${path}`;
/** One connection per API call: a kept-alive socket the API closed while the browser worked would be reset on reuse. */
const ONE_CALL = { connection: 'close' };

/** A source, and the passage of it that holds the decision (its start and end), as the Reader passes it. */
async function newSource(request: APIRequestContext, title: string, decision: string): Promise<{ id: string; start: number; end: number }> {
  const content = `${title}.\nThe team met on Tuesday.\n${decision}\nThat was all.\n`;
  const r = await request.post(`${clean!.apiUrl}/v1/sources`, { data: { title, kind: 'paste', content }, headers: ONE_CALL });
  expect(r.status(), await r.text()).toBe(201);
  const start = content.indexOf(decision);
  return { id: ((await r.json()) as { id: string }).id, start, end: start + decision.length };
}

/** Calls counted in the ledger this month with Anthropic: a press that reached the provider adds one. */
async function providerCalls(request: APIRequestContext): Promise<number> {
  const r = await request.get(`${clean!.apiUrl}/v1/ai/usage`, { headers: ONE_CALL });
  expect(r.ok(), await r.text()).toBeTruthy();
  const usage = (await r.json()) as { providers: Array<{ provider: string; calls: number }> };
  return usage.providers.find(p => p.provider === 'anthropic')?.calls ?? 0;
}

/**
 * axe needs JavaScript in the page it checks. Without JavaScript it checks the page as drawn (its HTML as a browser
 * without JavaScript shows it, what is in <noscript> included) in a page of the same address and width that can run
 * axe. None of the page's own scripts runs there: the copy is served with a policy that allows no script at all
 * (script-src 'none'), so nothing has to be cut out of the HTML; axe itself is put in by the test, which no page policy
 * stops.
 */
async function expectNoSeriousAxeFindingsAsDrawn(browser: Browser, page: Page, javaScriptEnabled: boolean, what: string) {
  if (javaScriptEnabled) return expectNoSeriousAxeFindings(page, what);
  const drawn = (await page.content()).replace(/<\/?noscript>/gi, '');
  const context = await browser.newContext({ viewport: page.viewportSize() ?? { width: 360, height: 740 } });
  try {
    const copy = await context.newPage();
    const url = page.url();
    await copy.route(address => address.href === url, route =>
      route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'none'" },
        body: drawn,
      }),
    );
    await copy.goto(url);
    expect(await copy.evaluate(() => '__next_f' in window), 'none of the page\'s own scripts ran in the copy').toBe(false);
    await expectNoSeriousAxeFindings(copy, `${what} (as drawn without JavaScript)`);
  } finally {
    await context.close();
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to create the database of the clean install');
  clean = await startCleanInstall(databaseUrl!, `rcweb_send_${runId}`, { mockAi: true });
});

test.afterAll(async () => {
  await clean?.stop();
  clean = undefined;
});

for (const javaScriptEnabled of [true, false]) {
  const how = javaScriptEnabled ? 'with JavaScript' : 'without JavaScript';
  test(`Send ${how}, on a 360 px phone: the reply shows the drafts, the cost and what was sent; the used preview is never sent again`, async ({ browser, request }) => {
    const decision = `Decision: show the reply after Send ${how} (${runId}).`;
    const { id, start, end } = await newSource(request, `Send ${how} ${runId}`, decision);
    const context = await browser.newContext({ javaScriptEnabled, viewport: { width: 360, height: 740 } });
    const page = await context.newPage();
    try {
      // The passage the Reader passes: the page prepares its preview on arrival and shows it at the preview's address.
      await page.goto(web(`/ai/check/${id}?mode=every_request&start=${start}&end=${end}`));
      await expect(page).toHaveURL(/[?&]preview=[0-9a-f-]{36}/, { timeout: 30_000 });
      const previewUrl = page.url();
      await expect(page.getByTestId('ai-prompt')).toContainText(decision);
      await expect(page.getByTestId('ai-reuse-offer')).toHaveCount(0);
      await expect(page.getByTestId('ai-part-switch').locator('[data-part="passage"]'), 'the preview is of the picked passage').toHaveAttribute('aria-current', 'true');
      await expect(page.getByTestId('ai-part')).toContainText(`A passage of ${end - start} characters`);
      await expect(page.getByTestId('ai-preview-technical'), 'its offsets are under Technical details').toContainText(`${start}–${end}`);
      await expect(page.getByTestId('ai-send-summary')).toContainText(/^One passage to Claude [A-Za-z]+ [\d.]+, at most \$/);
      await expectNoSeriousAxeFindingsAsDrawn(browser, page, javaScriptEnabled, `the preview ${how} on a phone`);

      const before = await providerCalls(request);
      await page.getByTestId('ai-send-form').getByRole('button', { name: 'Send exactly this text to Anthropic', exact: true }).click();
      const result = page.getByTestId('ai-result');
      await expect(result).toHaveAttribute('data-outcome', 'ok', { timeout: 30_000 });
      await expect(page.getByTestId('problem'), 'no refusal in place of the reply').toHaveCount(0);
      await expect(page.getByTestId('ai-send-used')).toHaveCount(0);
      const drafted = page.getByTestId('ai-candidates').getByRole('listitem');
      await expect(drafted).toHaveCount(1);
      await expect(drafted).toContainText('Awaiting review');
      await expect(drafted).toContainText('Drafted by AI');
      await expect(page.getByTestId('ai-cost-call')).toContainText('This reply');
      await expect(page.getByTestId('ai-sent-text')).toContainText(decision);
      await expect(page.getByTestId('ai-sent-link')).toBeVisible();
      if (javaScriptEnabled) {
        await expect(page.getByTestId('ai-prompt'), 'the preview stays above the reply').toBeVisible();
        // The text sent is folded under the preview it repeats (its Technical details are a fold of their own, inside).
        const fold = page.getByTestId('ai-sent').locator('details', { has: page.getByTestId('ai-sent-text') });
        await expect(fold.locator(':scope > summary')).toContainText('The same text as the preview above');
      } else {
        await expect(page.getByTestId('ai-prompt'), 'the used preview is no longer drawn').toHaveCount(0);
        await expect(page.getByTestId('ai-sent').locator('details', { has: page.getByTestId('ai-sent-text') }), 'so what was sent is not folded').toHaveCount(0);
        await expect(page.getByTestId('ai-sent-text')).toBeVisible();
        await expect(result, 'nothing points at a preview that is not there').not.toContainText('preview above');
      }
      // The same part of the source as before the press, in the links.
      await expect(result.getByRole('link', { name: 'Find decisions again', exact: true })).toHaveAttribute('href', `/ai/check/${id}?start=${start}&end=${end}`);
      await expect(page.getByRole('link', { name: 'Add records by hand', exact: true })).toHaveAttribute('href', `/sources/${id}?start=${start}&end=${end}#span`);
      await expectNoSeriousAxeFindingsAsDrawn(browser, page, javaScriptEnabled, `the reply after Send ${how} on a phone`);
      await expectSoundLayout(page, `the reply after Send ${how} on a phone`);
      expect(await providerCalls(request), 'Send calls the provider once').toBe(before + 1);

      await page.getByTestId('ai-sent-link').click();
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('What was sent');
      await expect(page.getByTestId('ai-sent-text')).toContainText(decision);
      await expectNoSeriousAxeFindingsAsDrawn(browser, page, javaScriptEnabled, `What was sent ${how} on a phone`);
      await expectSoundLayout(page, `What was sent ${how} on a phone`);

      await page.goto(previewUrl);
      await expect(page.getByTestId('ai-send-used')).toBeVisible();
      await expect(page.getByTestId('ai-send-used').getByTestId('problem')).toHaveAttribute('data-code', 'preview_used');
      await expect(page.getByRole('button', { name: /^Send / })).toHaveCount(0);
      await expect(page.getByTestId('ai-result')).toHaveCount(0);
      expect(await providerCalls(request), 'the used preview is not sent again').toBe(before + 1);
    } finally {
      await context.close();
    }
  });
}
