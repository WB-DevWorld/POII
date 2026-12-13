import { request, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { expect, test } from './security-guard';

// The fold of Current decisions into Records (ADR-0023 §5): "Decided now" is a filter of Records, as Waiting for review
// is, and the old address /decisions leads to it with the kind Decision. One test per function of the old page, in its
// new place, and one per old link, proving the redirect keeps the query (and the browser the part after `#`).
//
// What the old page did, and where each part went (the pull request lists the same):
// - its heading and the sentence saying what the list is            → the heading "Decided now" and its purpose
// - every current decision, newest first (GET /v1/decisions/current) → the rows of /records?kind=decision&current=true
// - each decision's sentence, a link to the record                   → the row's title, the same link
// - its stage                                                         → the row's stage tag
// - seen in practice lately, or never (staleness)                     → under the row, the same tag and words
// - who confirmed it, with what authority, when                       → under the row, the same words
// - the chain of records it replaced, or none                         → under the row, the same chain
// - the passage it rests on, its link and whether it still matches    → under the row, with the quoted words now too
// - evidence unavailable when the source was deleted                  → under the row, the same tag
// - nothing awaiting review, nothing replaced, no other kind          → the filter's rule; any kind when chosen
// - plain HTML, no script needed                                      → the same, and the filter is a plain form

const apiUrl = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
const DECIDED_NOW = '/records?kind=decision&current=true';
const DAY = 24 * 60 * 60 * 1000;

type Seed = {
  runId: string;
  ownerName: string;
  sourceId: string;
  sourceTitle: string;
  earlierId: string;
  earlierTitle: string;
  laterId: string;
  laterText: string;
  seenId: string;
  staleId: string;
  factId: string;
  candidateId: string;
  goneId: string;
};

let seeded: Promise<Seed> | undefined;
const seed = () => (seeded ??= makeSeed());

async function makeSeed(): Promise<Seed> {
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const lines = {
    earlier: `We ship the first release in March (${runId}).`,
    later: `We ship the first release in April instead (${runId}).`,
    seen: 'Deliveries arrive on Tuesdays, as agreed.',
    stale: 'The depot opens at seven.',
    fact: 'The price list is in euros.',
    candidate: 'Maybe we hire a second driver.',
  };
  const content = ['# Release planning', '', ...Object.values(lines).map(line => `Owner: ${line}`), ''].join('\n');
  const api = await request.newContext({ baseURL: apiUrl });
  try {
    const call = async (method: 'post' | 'delete', path: string, data: unknown) => {
      const response = await api[method](path, { data });
      expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
      return response.status() === 204 ? {} : ((await response.json()) as { id: string });
    };
    const post = (path: string, data: unknown) => call('post', path, data) as Promise<{ id: string }>;
    const quote = (text: string, body = content, sourceId = source.id) => {
      const startChar = body.indexOf(text);
      return [{ sourceId, startChar, endChar: startChar + text.length }];
    };
    const sourceTitle = `Release planning ${runId}`;
    const source = await post('/v1/sources', { title: sourceTitle, kind: 'paste', content });
    const record = (kind: string, title: string, text: string, extra: Record<string, unknown> = {}) =>
      post('/v1/records', { kind, title, statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided', evidence: quote(text), ...extra });
    const confirm = (id: string) => post(`/v1/records/${id}/confirm`, {});

    const earlierTitle = `First release in March (${runId})`;
    const earlier = await record('decision', earlierTitle, lines.earlier);
    await confirm(earlier.id);
    const later = await post(`/v1/records/${earlier.id}/supersede`, {
      kind: 'decision', title: `First release in April (${runId})`, statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      evidence: quote(lines.later),
    });
    await confirm(later.id);
    const seen = await record('decision', `Deliveries on Tuesdays (${runId})`, lines.seen);
    await confirm(seen.id);
    await post(`/v1/records/${seen.id}/status`, { lifecycleStatus: 'observed', observedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(), observedAtStatus: 'known' });
    const stale = await record('decision', `Depot opens at seven (${runId})`, lines.stale);
    await confirm(stale.id);
    await post(`/v1/records/${stale.id}/status`, { lifecycleStatus: 'observed', observedAt: new Date(Date.now() - 90 * DAY).toISOString(), observedAtStatus: 'known' });
    const fact = await record('fact', `Prices in euros (${runId})`, lines.fact, { lifecycleStatus: 'unknown' });
    await confirm(fact.id);
    const candidate = await record('decision', `A second driver (${runId})`, lines.candidate);

    // A decision whose source is deleted afterwards: it still counts, and its evidence is unavailable.
    // Its text names this run: the API answers a paste of text it already holds with the source it holds.
    const goneText = `The van is leased, not bought (${runId}).`;
    const goneBody = `Owner: ${goneText}\n`;
    const goneSource = await post('/v1/sources', { title: `Van notes ${runId}`, kind: 'paste', content: goneBody });
    const gone = await post('/v1/records', {
      kind: 'decision', title: `The van is leased (${runId})`, statementMode: 'quoted', statedRole: 'owner', lifecycleStatus: 'decided',
      evidence: quote(goneText, goneBody, goneSource.id),
    });
    await confirm(gone.id);
    await call('delete', `/v1/sources/${goneSource.id}`, { reason: 'test: the evidence of a current decision becomes unavailable' });

    const me = (await (await api.get('/v1/me')).json()) as { actor: { displayName: string } };
    return {
      runId, ownerName: me.actor.displayName, sourceId: source.id, sourceTitle, earlierId: earlier.id, earlierTitle, laterId: later.id,
      laterText: lines.later, seenId: seen.id, staleId: stale.id, factId: fact.id, candidateId: candidate.id, goneId: gone.id,
    };
  } finally {
    await api.dispose();
  }
}

const list = (page: Page) => page.getByTestId('records-list');
const row = (page: Page, id: string): Locator => list(page).locator(`li[data-record-id="${id}"]`);

async function currentDecisionIds(api: APIRequestContext): Promise<string[]> {
  const response = await api.get(`${apiUrl}/v1/decisions/current`);
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as Array<{ record: { id: string } }>).map(d => d.record.id);
}

test('the old address leads to Decided now: Records, decisions only, with its heading, its purpose and the filter shown', async ({ page }) => {
  await seed();
  await page.goto('/decisions');
  await expect(page).toHaveURL(/\/records\?kind=decision&current=true$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Decided now');
  await expect(page).toHaveTitle(/^Decided now/);
  const purpose = page.locator('main .lede');
  await expect(purpose).toContainText('no confirmed record has replaced');
  await expect(purpose).toContainText('Records awaiting review are not listed.');
  // The filters say what the list is: the kind Decision and "Decided now", with its code.
  await expect(page.locator('#f-kind')).toHaveValue('decision');
  await expect(page.getByRole('checkbox', { name: 'Decided now' })).toBeChecked();
  await expect(page.locator('label[for="f-current"]')).toHaveAttribute('data-code', 'true');
  await expect(page.locator('label[for="f-current"]')).toHaveAttribute('title', /no confirmed record has replaced\..*\(code: true\)$/);
});

test('it lists exactly the current decisions, newest first, as GET /v1/decisions/current does', async ({ page, request }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const shown = await list(page).locator('li[data-record-id]').evaluateAll(els => els.map(el => el.getAttribute('data-record-id')));
  const current = await currentDecisionIds(request);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown).toEqual(current.slice(0, shown.length));
  expect(shown.length === 50 || shown.length === current.length, 'a full page, or every one of them').toBe(true);
  // What does not count now is not there: the replaced decision, one awaiting review, a fact.
  for (const id of [s.laterId, s.seenId, s.staleId, s.goneId]) await expect(row(page, id), id).toHaveCount(1);
  for (const id of [s.earlierId, s.candidateId, s.factId]) await expect(row(page, id), id).toHaveCount(0);
});

test('each row leads with its sentence, which opens the record, and shows its stage', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const later = row(page, s.laterId);
  await expect(later.getByTestId('lifecycle-status')).toHaveAttribute('data-code', 'decided');
  await expect(row(page, s.seenId).getByTestId('lifecycle-status')).toHaveAttribute('data-code', 'observed');
  await later.getByRole('link', { name: `First release in April (${s.runId})`, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/records/${s.laterId}$`));
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`First release in April (${s.runId})`);
});

test('each row says whether it was seen in practice lately: recently, a while ago, or never', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const seen = row(page, s.seenId);
  await expect(seen.getByTestId('staleness')).toHaveAttribute('data-code', 'observed');
  await expect(seen.getByTestId('staleness')).toHaveText('Recently seen');
  await expect(seen.getByTestId('current-facts')).toContainText(/last seen in practice \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
  const stale = row(page, s.staleId);
  await expect(stale.getByTestId('staleness')).toHaveAttribute('data-code', 'stale');
  await expect(stale.getByTestId('staleness')).toHaveText('Not seen lately');
  await expect(stale.getByTestId('staleness')).toHaveAttribute('title', /\(code: stale\)$/);
  const never = row(page, s.laterId);
  await expect(never.getByTestId('staleness')).toHaveAttribute('data-code', 'unknown');
  await expect(never.getByTestId('current-facts')).toContainText('never recorded as seen in practice');
});

test('each row says who confirmed it, with what authority and when', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const approval = row(page, s.laterId).getByTestId('current-approval');
  await expect(approval).toContainText(new RegExp(`Confirmed by ${s.ownerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(\\s*owner authority\\) at \\d{4}-\\d{2}-\\d{2}`));
  await expect(approval.locator('[data-code="owner"]')).toHaveText('owner');
  await expect(approval.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
});

test('each row shows the chain of records it replaced, each a link, or that it replaced none', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const chain = row(page, s.laterId).getByTestId('current-replaced');
  await expect(chain).toContainText('Replaced earlier records:');
  await expect(chain.locator('ol.chain li')).toHaveCount(1);
  await expect(chain.locator('ol.chain li')).toContainText(/\(confirmed \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\)/);
  await expect(row(page, s.seenId).getByTestId('current-replaced')).toHaveText('Replaced no earlier record.');
  await chain.getByRole('link', { name: s.earlierTitle, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/records/${s.earlierId}$`));
});

test('each row quotes the passage it rests on and leads to it in the source, with whether it still matches', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const evidence = row(page, s.laterId).getByTestId('current-evidence');
  await expect(evidence.getByTestId('current-quote')).toHaveText(s.laterText);
  await expect(evidence.getByTestId('anchor-result')).toHaveAttribute('data-code', 'exact');
  const link = evidence.getByRole('link', { name: /^Main evidence: / });
  await expect(link).toHaveText(`Main evidence: ${s.sourceTitle}, line 4`);
  await link.click();
  await page.waitForURL(new RegExp(`/sources/${s.sourceId}\\?.*start=\\d+&end=\\d+`));
  await expect(page.locator('mark#span')).toHaveText(s.laterText);
});

test('a row whose source was deleted still counts, and says its evidence is unavailable', async ({ page }) => {
  const s = await seed();
  await page.goto(DECIDED_NOW);
  const evidence = row(page, s.goneId).getByTestId('current-evidence');
  await expect(evidence.locator('.tag[data-code="unavailable"]')).toHaveText('evidence unavailable');
  await expect(evidence).toContainText('the quoted source was deleted.');
  await expect(evidence.getByRole('link')).toHaveCount(0);
});

test('every old link keeps its query through the redirect, and the browser keeps the part after #', async ({ page, request }) => {
  await seed();
  // The server's answer: a temporary redirect to the new address, with the rest of the query and nothing else.
  for (const [old, now] of [
    ['/decisions', DECIDED_NOW],
    ['/decisions?from=start', `${DECIDED_NOW}&from=start`],
    ['/decisions?kind=fact&x=1&x=2', `${DECIDED_NOW}&x=1&x=2`],
  ] as const) {
    const answer = await request.get(old, { maxRedirects: 0 });
    expect(answer.status(), old).toBe(307);
    const location = new URL(answer.headers().location ?? '', 'http://any.invalid');
    expect(`${location.pathname}${location.search}`, old).toBe(now);
  }
  // In the browser, with a part after `#`.
  await page.goto('/decisions?from=start#top');
  await expect(page).toHaveURL(/\/records\?kind=decision&current=true&from=start#top$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Decided now');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the old link redirects, and "Decided now" is a plain filter beside the others, for any kind', async ({ page }) => {
    const s = await seed();
    await page.goto('/decisions#list');
    await expect(page).toHaveURL(/\/records\?kind=decision&current=true#list$/);
    await expect(row(page, s.laterId)).toHaveCount(1);
    await expect(row(page, s.laterId).getByTestId('current-facts')).toBeVisible();

    // From the whole list: tick "Decided now" and apply. Every kind that counts now, the fact among them.
    await page.goto('/records');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
    await expect(row(page, s.candidateId)).toHaveCount(1);
    await page.getByRole('checkbox', { name: 'Decided now' }).check();
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page).toHaveURL(/\/records\?(.*&)?current=true(&|$)/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Decided now');
    for (const id of [s.factId, s.laterId]) await expect(row(page, id), id).toHaveCount(1);
    for (const id of [s.candidateId, s.earlierId]) await expect(row(page, id), id).toHaveCount(0);
    await expect(row(page, s.factId).getByTestId('current-approval')).toContainText('Confirmed by');

    // Narrowed to decisions: the fact goes; untick it again: the whole list is back.
    await page.locator('#f-kind').selectOption('decision');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page).toHaveURL(/kind=decision/);
    await expect(row(page, s.factId)).toHaveCount(0);
    await expect(row(page, s.laterId)).toHaveCount(1);
    await page.getByRole('checkbox', { name: 'Decided now' }).uncheck();
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Records');
    await expect(row(page, s.candidateId)).toHaveCount(1);
    await expect(row(page, s.laterId).getByTestId('current-facts')).toHaveCount(0);
  });
});
