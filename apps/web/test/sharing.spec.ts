import type { APIRequestContext, Browser, Locator, Page, Request } from '@playwright/test';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// Share links (ADR-0016 slice 2), against the real built API and web app under local-owner: the owner shares a
// record's story, a conversation, the current picture and a context pack, each from its own page; a guest in another
// browser reads them without an account, with no menu, no referrer and no indexing; the owner sees each view and
// turns a link off. A record waiting for review cannot be shared, and never-send material needs the owner's choice.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = Date.now().toString(36);

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  // The message is a step title in the report even when the call succeeds, so a share link's reply (its secret, in
  // `path`) is never quoted. Links are made with linkByApi instead, outside the trace too.
  const reply = path.startsWith('/v1/share-links') ? '(a share link’s reply is not quoted)' : await r.text();
  expect(r.status(), `${path}: ${reply}`).toBe(status);
  return r.json();
}

/**
 * A share link made through the API, as the owner (local-owner needs no credential). With Node's fetch, as
 * untraced-agent.ts makes tokens: a call of the `request` fixture is in the trace with its reply, and the reply carries
 * the link's secret. Only the link's view (no secret) is returned, and only a refusal's body is quoted.
 */
async function linkByApi(body: { kind: string; targetId: string }): Promise<{ id: string }> {
  const r = await fetch(`${api}/v1/share-links`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await r.text();
  expect(r.status, r.ok ? '/v1/share-links: made' : `/v1/share-links: ${text}`).toBe(201);
  return (JSON.parse(text) as { link: { id: string } }).link;
}

/** A source, and a record quoting `needle` in it; confirmed unless `confirm` is false. */
async function seed(request: APIRequestContext, needle: string, { confirm = true, aiAllowed = true } = {}) {
  const content = `Notes from the planning call\n\nWe agreed: ${needle}.\n\nNothing else was settled.`;
  const source = await post(request, '/v1/sources', { title: `Planning call ${needle}`, kind: 'paste', content, aiAllowed });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: source.id, startChar, endChar: startChar + needle.length }],
  });
  if (confirm) await post(request, `/v1/records/${record.id}/confirm`, {}, 200);
  return { sourceId: source.id as string, recordId: record.id as string, title: needle };
}

/** Makes a link on the Shared links page the owner is on, and returns it as shown (once). */
async function makeLink(page: Page, days = '7 days'): Promise<string> {
  await page.getByLabel('The link works for').selectOption({ label: days });
  await page.getByRole('button', { name: 'Make a link', exact: true }).click();
  const shown = page.getByTestId('share-link');
  await expect(shown).toBeVisible();
  const link = await shown.getByRole('textbox', { name: 'Share link' }).inputValue();
  expect(link).toMatch(/\/s\/poii_shr_[A-Za-z0-9_-]{43}$/);
  return link;
}

/**
 * What a guest's browser says it is. The test browser calls itself HeadlessChrome, which POII rightly counts as a
 * robot; a guest reads with an ordinary browser, and the shared page must pass on the guest's words, not its own.
 */
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

/** Every request `page` makes from now on, to read afterwards what each sent as its Referer. */
function requestsOf(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', request => seen.push(request));
  return seen;
}

/**
 * How many of `seen` sent a Referer at all, and how many sent one holding `path` (the address holds the link's secret). Counts only: a failure
 * never prints an address, which would quote the secret.
 */
async function referersHolding(seen: Request[], path: string): Promise<{ sent: number; holding: number }> {
  let sent = 0;
  let holding = 0;
  for (const headers of await Promise.all(seen.map(headersOf))) {
    if (!headers.referer) continue;
    sent += 1;
    if (headers.referer.includes(path)) holding += 1;
  }
  return { sent, holding };
}

/**
 * A request's headers as sent. The raw headers can stay unknown for a request the browser redirected or served from
 * its cache, so after a moment it takes those the browser reported when it sent the request (Referer and Origin are
 * among them).
 */
function headersOf(request: Request): Promise<Record<string, string>> {
  return Promise.race([request.allHeaders(), new Promise<Record<string, string>>(done => setTimeout(() => done(request.headers()), 2000))]);
}

/** A guest: another browser, with nothing of the owner's. */
async function asGuest<T>(browser: Browser, baseURL: string | undefined, run: (guest: Page) => Promise<T>, userAgent = DESKTOP): Promise<T> {
  const context = await browser.newContext({ baseURL, userAgent });
  try {
    return await run(await context.newPage());
  } finally {
    await context.close();
  }
}

test('a record’s story, shared by link: read by a guest, counted, turned off', async ({ page, request, browser, baseURL }, testInfo) => {
  const { recordId, title } = await seed(request, `Ship the export library first ${runId}`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/records/${recordId}`);
  await page.getByTestId('share-item').getByRole('link', { name: 'Share…' }).click();
  await expect(page).toHaveURL(new RegExp(`/sharing\\?kind=story&target=${recordId}$`));
  await expect(page.getByTestId('sharing-title')).toHaveText(`Share: ${title}`);
  // The menu offers Shared links to the owner, and marks it as the page shown.
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByTestId('nav-sharing')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('share-links-item')).toContainText('None yet.');

  const link = await makeLink(page);
  await expect(page.getByTestId('share-link')).toContainText('It will not be shown again.');
  const row = page.getByTestId('share-links-item').locator('li[data-share-link-id]');
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('share-link-state')).toHaveText('Open');
  // ADR-0023 §6: on the item's own page a row leads with when the link was made; whether it opens comes after, as a tag.
  // Rows, not a table (owner decision 16).
  expect((await row.innerText()).trim().split('\n')[0]).toMatch(/^Link made \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC$/);
  await expect(row.getByTestId('share-link-made')).toHaveText(/^\d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC$/);
  await expect(row.locator('p').first().locator('[data-code]')).toHaveCount(0);
  // Shown once: after a reload the link is gone, and only its row stays.
  await page.reload();
  await expect(page.getByTestId('share-link')).toHaveCount(0);
  await expect(row).toHaveCount(1);

  await asGuest(browser, baseURL, async guest => {
    const requests = requestsOf(guest);
    const response = await guest.goto(link);
    expect(response?.status()).toBe(200);
    const headers = response?.headers() ?? {};
    expect(headers['x-robots-tag']).toMatch(/noindex/);
    expect(headers['referrer-policy']).toBe('strict-origin');
    expect(headers['cache-control']).toMatch(/no-store/);
    await expect(guest.getByTestId('shared-page')).toHaveAttribute('data-kind', 'story');
    await expect(guest.getByTestId('shared-title')).toHaveText(title);
    await expect(guest.getByTestId('shared-banner')).toContainText('read only');
    await expect(guest.getByTestId('shared-evidence')).toContainText(title);
    await expect(guest.getByTestId('shared-approval').first()).toContainText('Confirmed by');
    // A guest gets no menu and no way into POII's pages; the address (the secret) is never sent on.
    await expect(guest.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
    // Nor Search in the header, or a word on AI: a guest is not told whether AI is set up here.
    await expect(guest.getByTestId('header-search')).toHaveCount(0);
    await expect(guest.getByTestId('ai-pill')).toHaveCount(0);
    expect(await guest.content()).not.toMatch(/menu-ai|AI-assisted extraction|AI assistance is off/);
    await expect(guest.locator('meta[name="referrer"]')).toHaveAttribute('content', 'strict-origin');
    await expect(guest.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(guest.locator('meta[property^="og:"]')).toHaveCount(0);
    expect(await guest.title()).toBe('Shared from POII');
    await expect(guest.locator(`a[href^="/records/"], a[href^="/sources/"]`)).toHaveCount(0);
    await expectNoSeriousAxeFindings(guest, 'a shared story', testInfo);
    // Nothing the page asked for (its stylesheets, fonts, scripts) was sent its address as a Referer: POII's origin at most.
    const referers = await referersHolding(requests, '/s/');
    expect(referers.sent, 'requests from the shared page that sent a Referer').toBeGreaterThan(0);
    expect(referers.holding, 'requests that sent the shared page’s address as a Referer').toBe(0);
  });
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(link);
    await expect(guest.getByTestId('shared-title')).toHaveText(title);
  }, PHONE);

  // The owner sees the view: when, and roughly what opened it.
  await row.getByTestId('share-link-views').click();
  await expect(page).toHaveURL(/\/sharing\/[0-9a-f-]{36}$/);
  // The link's page names the record as it is called now, and says what kind of item is shared.
  await expect(page.getByTestId('share-link-title')).toHaveText(`Shared link: ${title}`);
  await expect(page.getByTestId('share-link-kind')).toHaveAttribute('data-code', 'story');
  await expect(page.getByTestId('share-link-count')).toHaveText('2 times');
  // ADR-0023 §6: one sentence says what the page is for; the link's id and codes sit under "Technical details", closed
  // until opened, and nowhere else on the page.
  await expect(page.getByTestId('page-purpose')).toContainText('What this link shows');
  const linkId = page.url().split('/').pop()!;
  const technical = page.getByTestId('technical-details');
  await expect(technical.locator('summary')).toContainText('Technical details');
  await expect(technical).not.toHaveAttribute('open', /.*/);
  await expect(technical.locator('dd').first()).toBeHidden();
  await expect(technical.locator('dd').first()).toHaveText(linkId);
  expect(await page.locator('main').evaluate((main, id) => {
    const outside = main.cloneNode(true) as HTMLElement;
    outside.querySelector('[data-testid="technical-details"]')?.remove();
    return (outside.textContent ?? '').includes(id);
  }, linkId), 'the id is shown only under Technical details').toBe(false);
  await technical.locator('summary').click();
  await expect(technical.locator('dd').first()).toBeVisible();
  await technical.locator('summary').click();
  // Newest first; only when and what kind of browser, from the words the shared page passed on.
  const clients = page.getByTestId('share-view-list').getByTestId('share-view-client');
  await expect(clients).toHaveCount(2);
  await expect(clients.nth(0)).toHaveAttribute('data-code', 'browser_mobile');
  await expect(clients.nth(1)).toHaveAttribute('data-code', 'browser_desktop');
  await page.getByTestId('share-link-revoke').getByRole('button', { name: 'Turn off' }).click();
  // The page shows the link as it is now: turned off, with no way to turn it off again, and how to share anew.
  await expect(page.getByTestId('share-link-state')).toHaveText('Turned off');
  await expect(page.getByTestId('share-link-revoke')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Make a new link' })).toHaveAttribute('href', `/sharing?kind=story&target=${recordId}`);

  await asGuest(browser, baseURL, async guest => {
    await guest.goto(link);
    await expect(guest.getByTestId('shared-refused')).toHaveAttribute('data-code', 'share_link_revoked');
    await expect(guest.getByRole('heading', { level: 1 })).toHaveText('This link was turned off');
    await expect(guest.getByText(title)).toHaveCount(0);
  });
});

/** ADR-0023 §6: inside `row`, the title (its first bold words that are not a number) comes before the kind tag. */
const wordsBeforeKind = (row: Locator) =>
  row.evaluate(element => {
    const title = [...element.querySelectorAll('strong')].find(strong => !/^\d+\.$/.test(strong.textContent ?? ''));
    const kind = element.querySelector('[data-testid="record-kind"]');
    return !!title && !!kind && (title.compareDocumentPosition(kind) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });

test('a conversation, the current picture and a context pack, shared by link', async ({ page, request, browser, baseURL }, testInfo) => {
  const { sourceId, title } = await seed(request, `Keep the backups for ninety days ${runId}`);

  // A conversation, from the reading view: its text with the confirmed mark drawn and numbered.
  // "Share by link" is in the panel's Details, fold "Share and archive".
  await page.goto(`/sources/${sourceId}/read?panel=details`);
  await page.getByTestId('details-share-fold').locator('summary').click();
  await page.getByTestId('share-item').click();
  await expect(page).toHaveURL(new RegExp(`/sharing\\?kind=conversation&target=${sourceId}$`));
  const conversation = await makeLink(page);
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(conversation);
    await expect(guest.getByTestId('shared-page')).toHaveAttribute('data-kind', 'conversation');
    await expect(guest.getByTestId('shared-text')).toContainText('Nothing else was settled.');
    await expect(guest.getByTestId('shared-text').locator('mark')).toHaveText(title);
    await guest.getByTestId('mark-ref').first().click();
    await expect(guest).toHaveURL(/#mark-1$/);
    await expect(guest.getByTestId('shared-mark')).toHaveCount(1);
    await expect(guest.locator('#mark-1')).toContainText(title);
    // ADR-0023 §6: a mark leads with its words; its kind comes after, as a tag.
    expect(await wordsBeforeKind(guest.locator('#mark-1')), 'the mark leads with its title').toBe(true);
    await expectNoSeriousAxeFindings(guest, 'a shared conversation', testInfo);
  });

  // The current picture: worked out when it is read, so a decision confirmed after the link was made shows too.
  await page.goto('/picture');
  await page.getByTestId('share-item').click();
  await expect(page).toHaveURL(/\/sharing\?kind=picture$/);
  const picture = await makeLink(page, '1 day');
  const later = await seed(request, `Review the share links monthly ${runId}`);
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(picture);
    await expect(guest.getByTestId('shared-page')).toHaveAttribute('data-kind', 'picture');
    await expect(guest.getByTestId('shared-decisions')).toContainText(title);
    await expect(guest.getByTestId('shared-decisions')).toContainText(later.title);
    for (const decision of await guest.getByTestId('shared-decision').all()) {
      expect(await wordsBeforeKind(decision), 'a decision leads with its title').toBe(true);
    }
    await expectNoSeriousAxeFindings(guest, 'a shared picture', testInfo);
  });

  // A context pack, from the Export page.
  const pack = await post(request, '/v1/exports/context-pack', { destination: 'person', sourceIds: [sourceId], title: `Shared pack ${runId}` });
  await page.goto(`/export?run=${pack.exportRunId}`);
  await page.getByTestId('share-item').click();
  await expect(page).toHaveURL(new RegExp(`/sharing\\?kind=context_pack&target=${pack.exportRunId}$`));
  const packLink = await makeLink(page, '90 days');
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(packLink);
    await expect(guest.getByTestId('shared-page')).toHaveAttribute('data-kind', 'context_pack');
    await expect(guest.getByTestId('shared-pack-markdown')).toContainText(title);
    await expectNoSeriousAxeFindings(guest, 'a shared context pack', testInfo);
  });

  // Every link is listed on Shared links, open ones first, each named as its item is called now and leading to it.
  await page.goto('/sharing');
  const open = page.getByTestId('share-links-open');
  for (const kind of ['conversation', 'picture', 'context_pack']) await expect(open.locator(`a[data-code="${kind}"]`).first()).toBeVisible();
  await expect(open.locator(`a[data-code="conversation"][href="/sources/${sourceId}/read"]`)).toHaveText(`Planning call ${title}`);
  await expect(open.locator(`a[data-code="context_pack"][href="/export?run=${pack.exportRunId}"]`)).toHaveText(/^Context pack made \d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC$/);
  await expect(open.locator('a[data-code="picture"][href="/picture"]').first()).toHaveText('The current picture, every project');
  // ADR-0023 §6: in the list of every link a row leads with the item's name, then when the link was made, then the tag.
  const firstRow = open.locator('li[data-share-link-id]').first();
  const name = (await firstRow.getByTestId('share-link-name').innerText()).trim();
  expect((await firstRow.innerText()).trim().split('\n')[0]?.startsWith(name), 'the row leads with the item\'s name').toBe(true);
  await expect(firstRow.getByTestId('share-link-made')).toHaveText(/^\d{1,2} \w{3} \d{4}, \d{2}:\d{2} UTC$/);
  await expect(firstRow.getByTestId('share-link-state')).toBeVisible();
  await expect(page.getByTestId('page-purpose')).toContainText('A shared link lets someone read one item without an account');

  // A record deleted after it was shared: its link is named by its kind only, said to be gone, and offers no new link.
  const doomed = await linkByApi({ kind: 'story', targetId: later.recordId });
  const removed = await request.delete(`${api}/v1/records/${later.recordId}`);
  expect(removed.status(), await removed.text()).toBe(204);
  await page.goto('/sharing');
  const goneRow = open.locator(`[data-share-link-id="${doomed.id}"]`);
  await expect(goneRow.getByTestId('share-link-name')).toHaveText('A record');
  await expect(goneRow.getByTestId('share-link-gone')).toHaveText('no longer in POII');
  await expect(goneRow.locator('a[data-code]')).toHaveCount(0);
  await goneRow.getByTestId('share-link-views').click();
  await expect(page.getByTestId('share-link-title')).toHaveText('Shared link: A record');
  await expect(page.getByTestId('share-link-gone-note')).toBeVisible();
  await expect(page.getByTestId('share-link-item')).toHaveText('Nothing: it was deleted from POII');
  await expect(page.getByRole('link', { name: 'Make a new link' })).toHaveCount(0);
});

test('only a confirmed record is shared, and never-send material only by the owner’s choice', async ({ page, request, browser, baseURL }) => {
  // A record waiting for review: no Share on its page, and the Shared links page says why instead of offering a form.
  const waiting = await seed(request, `Move the API to another host ${runId}`, { confirm: false });
  await page.goto(`/records/${waiting.recordId}`);
  await expect(page.getByTestId('record-title')).toHaveText(waiting.title);
  await expect(page.getByTestId('share-item')).toHaveCount(0);
  await page.goto(`/sharing?kind=story&target=${waiting.recordId}`);
  await expect(page.getByTestId('sharing-refused')).toContainText('Only a confirmed record can be shared');
  await expect(page.getByTestId('share-form')).toHaveCount(0);

  // A conversation marked never send: refused without the owner's choice, shared with it.
  const secret = await seed(request, `Rotate the signing key ${runId}`, { aiAllowed: false });
  await page.goto(`/sharing?kind=conversation&target=${secret.sourceId}`);
  await expect(page.getByTestId('sharing-never-send')).toBeVisible();
  await page.getByRole('button', { name: 'Make a link', exact: true }).click();
  await expect(page.getByTestId('problem')).toContainText('This conversation is never sent outside POII.');
  await expect(page.getByTestId('share-link')).toHaveCount(0);
  await page.getByTestId('share-include-never-send').check();
  const link = await makeLink(page);
  await expect(page.getByTestId('share-link')).toContainText('It includes never-send material.');
  await expect(page.getByTestId('share-links-item').locator('[data-code="include_never_send"]')).toHaveCount(1);
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(link);
    await expect(guest.getByTestId('shared-text').locator('mark')).toHaveText(secret.title);
  });

  // An address that names nothing to share, and a link that does not exist.
  await page.goto('/sharing?kind=story&target=nope');
  await expect(page.getByTestId('sharing-unknown-item')).toBeVisible();
  await asGuest(browser, baseURL, async guest => {
    await guest.goto(`/s/poii_shr_${'Z'.repeat(43)}`);
    await expect(guest.getByTestId('shared-refused')).toHaveAttribute('data-code', 'share_link_not_found');
    await guest.goto('/s/not-a-link');
    await expect(guest.getByRole('heading', { level: 1 })).toHaveText('This link does not work');
  });
});
