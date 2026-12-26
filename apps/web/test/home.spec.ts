import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { changeKindTerms, lifecycleStatusTerms, markStateTerms, recordKindTerms, reviewStateTerms, sourceKindTerms } from '../src/lib/labels';
import { expectNoSeriousAxeFindings, expectSoundLayout } from './screens';
import { expect, test } from './security-guard';
import { untracedAgent } from './untraced-agent';

// Home (ADR-0023 §4), which replaced Start, against the real built API and web app (local-owner, AI off):
// - its address: /start leads to /home with its query (a temporary redirect), /home never leads away;
// - the order of the page, the message box with "Look in", and bringing something in;
// - every row leads with its words: none starts with a code, an id or a kind (ADR-0023 §6);
// - without JavaScript: the message box and "Bring in" work, and the box sits in the page's flow;
// - on a phone: the message box docked at the foot of the window (ADR-0023 §2) covers nothing at the end of the page
//   and stays above the on-screen keyboard.
// With AI on (two ways to answer and the model picker): ask.spec.ts, "the ways in". The first visit and the empty
// workspace: start-picture.spec.ts. A person who may not ask sees no message box: people.signin.spec.ts.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const DAY = 24 * 60 * 60 * 1000;
const PURPOSE = 'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.';
const QUESTION = `What did we agree about the standup (${runId})?`;
let made = 0;

async function post(request: APIRequestContext, path: string, body: unknown, status = 201) {
  const r = await request.post(`${api}${path}`, { data: body });
  expect(r.status(), `${path}: ${await r.text()}`).toBe(status);
  return r.json();
}

/** A pasted source with text no other test uses, so it is never taken for a copy of another. */
async function source(request: APIRequestContext, title: string, extra: Record<string, unknown> = {}): Promise<{ id: string; title: string; content: string }> {
  made += 1;
  const full = `${title} ${runId}-${made}`;
  const content = `Notes\n\nWe agreed to move the standup to ten (${runId}-${made}).`;
  const created = await post(request, '/v1/sources', { title: full, kind: 'paste', content, ...extra });
  return { id: created.id as string, title: full, content };
}

/** A record quoting a source, left awaiting review. */
async function candidate(request: APIRequestContext, from: { id: string; content: string }, title: string) {
  const passage = 'We agreed to move the standup to ten';
  const startChar = from.content.indexOf(passage);
  return post(request, '/v1/records', {
    kind: 'decision', title: `${title} ${runId}`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: from.id, startChar, endChar: startChar + passage.length }],
  });
}

/** A confirmed decision quoting a new source of its own; `confirm` is the confirmation's body (say, what it replaces). */
async function decision(request: APIRequestContext, title: string, extra: Record<string, unknown> = {}, confirm: Record<string, unknown> = {}) {
  const needle = `${title} ${runId}`;
  const content = `Plan\n\n${needle}.`;
  const from = await post(request, '/v1/sources', { title: `Plan for ${needle}`, kind: 'paste', content });
  const startChar = content.indexOf(needle);
  const record = await post(request, '/v1/records', {
    kind: 'decision', title: needle, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: from.id, startChar, endChar: startChar + needle.length }], ...extra,
  });
  await post(request, `/v1/records/${record.id}/confirm`, confirm, 200);
  return { record: record as { id: string; title: string }, sourceId: from.id as string };
}

type PgClient = { connect(): Promise<void>; query(sql: string, values?: unknown[]): Promise<unknown>; end(): Promise<void> };

/** Ends the current visit as if it had ended `ago` ms ago, so the next page starts a new one (the API's 30-minute gap). */
async function endVisitAgo(ago: number): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  test.skip(!databaseUrl, 'needs DATABASE_URL (as the API under test does) to move the last visit back');
  // pg is the API's dependency, not the web app's: load it from there instead of adding a dependency for one test.
  const pg = createRequire(join(__dirname, '..', '..', 'api', 'package.json'))('pg') as { Client: new (config: { connectionString: string }) => PgClient };
  const client = new pg.Client({ connectionString: databaseUrl! });
  await client.connect();
  try {
    await client.query(`UPDATE person_setting SET value = jsonb_set(value, '{lastSeenAt}', to_jsonb($1::text)) WHERE key = 'visit'`, [new Date(Date.now() - ago).toISOString()]);
  } finally {
    await client.end();
  }
}

const send = (form: Locator) => form.getByRole('button', { name: 'Send', exact: true }).click();
const CHAT_AT_TURN = /\/ask\/[0-9a-f-]{36}(\?[^#]*)?#turn-1$/;

type Rect = { top: number; bottom: number; left: number; right: number; height: number };
const rect = (target: Locator): Promise<Rect> =>
  target.evaluate(el => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
  });

test.describe('the address', () => {
  test('/start leads to /home, temporarily, and keeps its query; the invitation notice arrives', async ({ page, request, baseURL }) => {
    const where = (location: string | undefined) => {
      const url = new URL(location ?? '', baseURL);
      return `${url.origin === new URL(baseURL!).origin ? '' : url.origin}${url.pathname}${url.search}`;
    };
    const plain = await request.get('/start', { maxRedirects: 0 });
    // Temporary until the owner's look-through: every New look redirect stays reversible, so no browser remembers it.
    expect(plain.status(), '/start: a temporary redirect that keeps the method').toBe(307);
    expect(where(plain.headers().location)).toBe('/home');

    // Every value of every name, in order; a value that looks like an address stays a value.
    const query = '?notice=joined&x=1&x=2&next=%2F%2Fevil.example%2Fpath';
    const kept = await request.get(`/start${query}`, { maxRedirects: 0 });
    expect(kept.status()).toBe(307);
    expect(where(kept.headers().location)).toBe(`/home${query}`);

    // In a browser: the notice of the invitation flow, which still sends people to /start, shows on Home; the part
    // after # comes along too.
    await page.goto('/start?notice=joined#way-bring');
    await expect(page).toHaveURL(/\/home\?notice=joined#way-bring$/);
    await expect(page.locator('[data-testid="notice"][data-notice="joined"]')).toContainText('You have joined POII');
    await expect(page.getByTestId('home')).toBeVisible();
    await expect(page).toHaveTitle('Home · POII');
  });

  test('/home never leads away, whatever the opening screen; "/" follows the opening screen', async ({ request }) => {
    const setting = (openingScreen: string) => request.patch(`${api}/v1/me/settings`, { data: { openingScreen } });
    try {
      for (const [screen, opens] of [['files', '/files'], ['ask', '/ask']] as const) {
        expect((await setting(screen)).ok(), `the opening screen set to ${screen}`).toBe(true);
        const home = await request.get('/home', { maxRedirects: 0 });
        expect(home.status(), `/home with the opening screen ${screen}`).toBe(200);
        expect(await home.text()).toContain('data-testid="home"');
        const root = await request.get('/', { maxRedirects: 0 });
        expect([307, 308], `/ with the opening screen ${screen}`).toContain(root.status());
        expect(new URL(root.headers().location ?? '', api).pathname).toBe(opens);
        // The old address still leads to Home, not to the opening screen.
        const old = await request.get('/start', { maxRedirects: 0 });
        expect(new URL(old.headers().location ?? '', api).pathname).toBe('/home');
      }
    } finally {
      await setting('start');
    }
    // Home is the default: "/" shows it in place.
    const root = await request.get('/', { maxRedirects: 0 });
    expect(root.status()).toBe(200);
    expect(await root.text()).toContain('data-testid="home"');
  });
});

test.describe('on a computer', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('in order: what POII is for, the message box with "Look in", where you stopped, since your last visit, then bringing in', async ({ page, request }) => {
    const hidden = await source(request, 'Salaries', { aiAllowed: false });
    const file = await source(request, 'Standup notes', { origin: { platform: 'Slack' } });
    await candidate(request, file, 'Move the standup to ten');
    // Opened, so it is where the person stopped (GET /v1/me/recent).
    await page.goto(`/sources/${file.id}/read`);
    await page.goto('/home');

    // What POII is for is the page's one large title (owner decision 21); the window's title stays "Home".
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(PURPOSE);
    await expect(page.getByTestId('home-purpose')).toHaveText(PURPOSE);
    await expect(page).toHaveTitle(/^Home\b/);
    const order = await page.evaluate(() => {
      const ids = ['home-purpose', 'start-ask-poii', 'start-continue', 'start-changed', 'start-waiting', 'start-bring', 'start-decided', 'start-other-ways', 'api-status'];
      const found = ids.map(id => ({ id, el: document.querySelector(`[data-testid="${id}"]`) }));
      const missing = found.filter(x => !x.el).map(x => x.id);
      const sorted = found.filter(x => x.el).sort((a, b) => (a.el!.compareDocumentPosition(b.el!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(x => x.id);
      return { missing, sorted, tops: found.filter(x => x.el).map(x => ({ id: x.id, top: x.el!.getBoundingClientRect().top + window.scrollY })) };
    });
    expect(order.missing).toEqual([]);
    expect(order.sorted, 'the order in the page, as it is read out').toEqual([
      'home-purpose', 'start-ask-poii', 'start-continue', 'start-changed', 'start-waiting', 'start-bring', 'start-decided', 'start-other-ways', 'api-status',
    ]);
    const top = (id: string) => order.tops.find(t => t.id === id)!.top;
    // As drawn: the purpose line, then the message box, then the two lists, then bringing in and what waits (the New
    // look: on a phone, "Where you stopped" is on the first screen).
    expect(top('home-purpose')).toBeLessThan(top('start-ask-poii'));
    expect(top('start-ask-poii')).toBeLessThan(top('start-continue'));
    expect(top('start-continue')).toBeLessThan(top('start-changed'));
    expect(top('start-changed')).toBeLessThan(top('start-bring'));
    expect(top('start-bring')).toBeLessThan(top('start-decided'));

    // The message box (components/ai/MessageBox): 26 px corners and the deeper shadow (ADR-0023 §3), in the page, not
    // fixed; a placeholder that says what to write, its label for screen readers only.
    const box = page.getByTestId('start-ask-poii');
    const frame = box.locator('[data-part="composer"]');
    await expect(frame).toHaveCSS('border-top-left-radius', '26px');
    await expect(box).toHaveCSS('position', 'static');
    expect(await frame.evaluate(el => getComputedStyle(el).boxShadow)).not.toBe('none');
    await expect(box.getByRole('heading', { level: 2 })).toHaveText('Ask POII');
    await expect(box.getByLabel('Your question')).toHaveAttribute('placeholder', 'What do you need back?');

    // "Look in": all of the workspace, or one file. A file marked never send to AI is not offered; a project cannot be chosen yet.
    const form = page.getByTestId('start-ask-form');
    const lookIn = form.getByLabel('Look in', { exact: true });
    await expect(lookIn).toBeVisible();
    await expect(lookIn).toHaveValue('');
    await expect(lookIn.locator('option').first()).toHaveText('All of my workspace');
    await expect(lookIn.locator(`option[value="${file.id}"]`)).toHaveText(file.title);
    await expect(lookIn.locator(`option[value="${hidden.id}"]`)).toHaveCount(0);
    await expect(form.getByTestId('home-look-in-hint')).toContainText('A project or a folder cannot be chosen yet.');
    await expect(form.getByTestId('home-look-in-hint')).toContainText('Nothing marked never send to AI is ever sent.');
    // How POII answers: AI is off in this run, so the one way is the no-AI one; the box's button says so, and behind it
    // the page says why. "Find only, no AI" is then no chip of its own: Send already finds only.
    const button = form.getByTestId('ask-menu-button');
    // What the button shows, and what a screen reader hears: its words for what it opens, then what is chosen.
    await expect(button.locator('[data-how="without_ai"]')).toBeVisible();
    await expect(button.locator('[data-model]').filter({ visible: true }), 'no model is shown').toHaveCount(0);
    await expect(button).toHaveAccessibleName('How POII answers and the model: Find only, no AI');
    await expect(form.getByTestId('ask-line')).toHaveText(/^Find only, no AI: POII lists what it finds/, { useInnerText: true });
    await expect(form.getByTestId('ask-how-choice')).toHaveCount(1);
    await expect(form.locator('[data-testid="ask-how-choice"][data-how="without_ai"]')).toBeChecked();
    const menu = form.getByTestId('ask-menu');
    await expect(form.getByTestId('home-ai-off')).toBeHidden();
    await button.click();
    expect(await menu.evaluate(el => el.matches(':popover-open'))).toBe(true);
    await expect(form.getByTestId('home-ai-off')).toBeVisible();
    await expect(form.getByRole('link', { name: 'More ways to ask, and your chats' })).toHaveAttribute('href', '/ask');
    await expectNoSeriousAxeFindings(page, 'Home, the message box menu open');
    await menu.getByRole('button', { name: 'Done', exact: true }).click();
    expect(await menu.evaluate(el => el.matches(':popover-open'))).toBe(false);
    // Under the box: the starters (plain links), and no "Find only, no AI" with AI off.
    const chips = form.getByTestId('ask-chips');
    await expect(chips.getByRole('link', { name: 'What is decided in POII?' })).toHaveAttribute('href', '/home?q=What%20is%20decided%20in%20POII%3F#start-ask-message');
    await expect(chips.getByRole('link', { name: 'Carry on where I stopped' })).toHaveAttribute('href', /^\/(sources|ask|imports)\//);
    await expect(chips.getByRole('button', { name: 'Find only, no AI' })).toHaveCount(0);

    // Bringing in, once there is something to read: one quiet line, its name and the three ways (owner decision 22).
    const bring = page.getByTestId('start-bring');
    await expect(bring.getByRole('heading', { level: 2 })).toHaveText('Bring in');
    await expect(bring.getByRole('link')).toHaveText(['Paste a chat', 'Upload a file', 'Open an export']);
    expect((await rect(bring)).height, 'one line').toBeLessThanOrEqual(50);
    // What is decided now: one quiet line too, with the way to the picture.
    const decidedLine = page.getByTestId('start-decided');
    await expect(decidedLine.getByRole('heading', { level: 2 })).toHaveText("What's decided now");
    await expect(decidedLine.getByRole('link', { name: 'See the whole picture' })).toHaveAttribute('href', '/picture');
    expect((await rect(decidedLine)).height, 'one line').toBeLessThanOrEqual(50);
    // One main action on the page: sending the question. Bringing in is beside it, not competing.
    expect(await page.getByTestId('home').locator('a.button:not(.secondary), button[type="submit"]:not(.secondary)').allTextContents()).toEqual(['Send']);

    // What waits, with the way to it: the first row of "Since your last visit" (owner decision 23), not a card of its own.
    const waiting = page.getByTestId('start-waiting');
    await expect(page.getByTestId('start-changed').locator('ul > li').first()).toHaveAttribute('data-testid', 'start-waiting');
    await expect(waiting.locator('[data-code="candidate"]')).toHaveText('Awaiting review');
    await expect(waiting).toContainText(/\d+\+? suggestions? (is|are) waiting for your review\./);
    await expect(waiting.getByRole('link', { name: 'Start reviewing' })).toHaveAttribute('href', '/records?reviewState=candidate');

    // "Where you stopped": each row a card, the title first, then where and when it was opened, then how many wait; the
    // tile with the picture of its kind is drawn, not read out.
    const stopped = page.getByTestId('start-continue');
    await expect(stopped.getByRole('heading', { level: 2 })).toHaveText('Where you stopped');
    const row = stopped.getByRole('link', { name: new RegExp(file.title) });
    await expect(row).toHaveAttribute('href', `/sources/${file.id}/read`);
    await expect(row.locator('> span').first()).toHaveText(file.title);
    await expect(row.getByTestId('start-row-meta')).toHaveText(/^Not in a folder yet · opened today \d\d:\d\d UTC$/);
    await expect(row.getByTestId('home-row-origin')).toHaveText('Slack');
    await expect(row.getByTestId('home-row-waiting')).toHaveText('1 awaiting review');
    await expect(row.getByTestId('home-row-waiting')).toHaveAttribute('data-code', 'candidate');
    await expect(row).toHaveCSS('border-top-left-radius', '18px');
    await expect(row.locator('[aria-hidden="true"] svg')).toHaveCount(1);
    // The menu's words for every file and folder, one label for one place (ADR-0014).
    await expect(stopped.getByRole('link', { name: 'All files and folders' })).toHaveAttribute('href', '/files');

    // What Start had at its foot stays, one quiet line each: the sample, the way to folders, the status line.
    await expect(page.getByTestId('start-new-here').getByRole('button', { name: 'Try the two-minute sample conversation' })).toBeVisible();
    await expect(page.getByTestId('start-new-here').getByRole('button', { name: 'Another sample: choosing a backup time' })).toBeVisible();
    for (const id of ['start-new-here', 'start-other-ways']) expect((await rect(page.getByTestId(id))).height, `${id} is one line`).toBeLessThanOrEqual(50);
    const other = page.getByTestId('start-other-ways');
    await expect(other).toContainText('Prefer folders?');
    await expect(other.getByRole('link', { name: 'All files and folders' })).toHaveAttribute('href', '/files');
    await expect(other.getByRole('link', { name: 'your account' })).toHaveAttribute('href', '/account');
    await expect(page.getByTestId('api-status')).toContainText('ready');
    await expect(page.getByTestId('home').getByText(/AI assistance (on|off)/)).toBeVisible();
    await expect(page.getByTestId('home').getByRole('link', { name: 'What the words mean' })).toHaveAttribute('href', '/glossary');

    await expectSoundLayout(page, 'Home on a computer');
    await expectNoSeriousAxeFindings(page, 'Home on a computer');

    // One file chosen under "Look in": the chat that opens is about that file.
    await form.getByLabel('Your question').fill(QUESTION);
    await lookIn.selectOption(file.id);
    await send(form);
    await expect(page).toHaveURL(CHAT_AT_TURN, { timeout: 30_000 });
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai');
    await expect(page.locator('main [data-code="source"]').filter({ hasText: file.title }).first()).toBeVisible();
  });

  test('no row on Home starts with a code, an id or a kind: the words lead, the tags follow', async ({ page, request }) => {
    await page.goto('/home'); // a visit is under way
    // Enough of every kind of row, all newer than anything another test made.
    const stale = await decision(request, 'Rotate the backup credentials every quarter', {
      lifecycleStatus: 'observed', observedAtStatus: 'known', observedAt: new Date(Date.now() - 60 * DAY).toISOString(),
    });
    const old = await decision(request, 'Keep the backups on the server');
    const replacing = await decision(request, 'Send the backups to object storage', {}, { antecedentRecordId: old.record.id, note: 'Off the server.' });
    await decision(request, 'Deploy routine changes on merge');
    await decision(request, 'Review gated changes by hand');
    const file = await source(request, 'ChatGPT · Plant sale plan', { origin: { provider: 'chatgpt' } });
    await candidate(request, file, 'Hold the plant sale in May');
    await page.goto(`/sources/${file.id}/read`); // opened, so it is where the person stopped
    await endVisitAgo(2 * 60 * 60 * 1000);
    await page.goto('/home');

    const changed = page.getByTestId('start-changed');
    await expect(changed).toHaveAttribute('data-since', 'visit');
    await expect(changed.getByRole('heading', { level: 2 })).toHaveText('Since your last visit');
    // Exports read since then are counted between the sources and the checks (home-lists.spec.ts).
    await expect(changed.getByTestId('home-since-count')).toHaveText(
      /^\d+\+? records? changed, \d+\+? sources? (was|were) brought in(, \d+ exports? (was|were) read)?(, \d+ exports? could not be read)? and \d decisions? (is|are) worth a check\.$/,
    );
    await expect(changed.getByTestId('replaced-by').filter({ hasText: replacing.record.title })).toBeVisible();
    await expect(changed.getByTestId('start-brought-in')).toBeVisible();
    // A record made since the last visit that still waits: what happened to it, and that it awaits review, as tags.
    const waits = changed.getByTestId('home-row').filter({ hasText: `Hold the plant sale in May ${runId}` });
    await expect(waits.locator('[data-code="create"]')).toHaveText('Created');
    await expect(waits.locator('[data-code="candidate"]')).toHaveText('Awaiting review');
    await expect(changed.getByTestId('start-check').first()).toBeVisible();
    // The origin is no longer in front of the title: it is a tag after it.
    const row = page.getByTestId('start-continue').getByRole('link', { name: /Plant sale plan/ });
    await expect(row.locator('> span').first()).toHaveText(new RegExp(`^Plant sale plan ${runId}-\\d+$`));
    await expect(row.getByTestId('home-row-origin')).toHaveText('ChatGPT');

    // Every word a row could wrongly lead with: each code and each label of a kind or a state, and the tags' own words.
    const leads = [recordKindTerms, reviewStateTerms, lifecycleStatusTerms, sourceKindTerms, changeKindTerms, markStateTerms]
      .flatMap(terms => Object.entries(terms).flatMap(([code, term]) => [code, term.label]))
      .concat(['New', 'Check', 'ChatGPT', 'Claude', 'Slack', 'Sample', 'awaiting review']);
    const rows = await page.evaluate(() => {
      // "What's decided now" is one line with no rows (owner decision 22): the rows are in these two lists.
      const lists = ['start-continue', 'start-changed'].map(id => document.querySelector(`[data-testid="${id}"]`)!);
      return lists.flatMap(list => Array.from(list.querySelectorAll('ul > li'))).map(li => {
        // The row's own box: the link that is the whole row (a card, a decision), or else the row itself, whose words
        // come first and whose one link ("Open the record", "Check it") follows them at the right.
        const inner = li.querySelector(':scope > a:first-child') ?? li;
        const lead = inner.firstElementChild as HTMLElement | null;
        const tags = Array.from(inner.querySelectorAll<HTMLElement>('[data-code]'));
        return {
          list: li.closest('section')!.getAttribute('data-testid'),
          text: (inner as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
          lead: (lead?.innerText ?? '').replace(/\s+/g, ' ').trim(),
          leadHasCode: !lead || lead.hasAttribute('data-code') || lead.querySelector('[data-code]') !== null,
          // A tag before the row's words, in the order the page is read.
          tagBeforeLead: tags.some(tag => !lead || !(lead.compareDocumentPosition(tag) & Node.DOCUMENT_POSITION_FOLLOWING)),
          tags: tags.map(tag => ({ code: tag.getAttribute('data-code'), words: tag.innerText.trim() })),
          leadWeight: lead ? Number(getComputedStyle(lead).fontWeight) : 0,
        };
      });
    });
    expect(rows.length, 'rows in the three lists').toBeGreaterThanOrEqual(8);
    expect(new Set(rows.map(r => r.list))).toEqual(new Set(['start-continue', 'start-changed']));
    const faults: string[] = [];
    for (const r of rows) {
      const say = (what: string) => faults.push(`${r.list}: "${r.text.slice(0, 80)}" ${what}`);
      if (!r.lead) say('has no words to lead with');
      if (r.leadHasCode || r.tagBeforeLead) say('leads with a tag or a code');
      if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(r.text)) say('shows an id');
      if (/^[“"']?[0-9a-f]{8}\b/i.test(r.lead)) say('leads with an id');
      for (const word of leads) {
        if (new RegExp(`^${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*[·:|—–-]\\s|$)`, 'i').test(r.lead)) say(`leads with "${word}"`);
      }
      // A tag is a plain word, never the code itself (codes are lower case, some with an underscore).
      for (const tag of r.tags) if (!tag.words || /^[a-z]+(_[a-z]+)*$/.test(tag.words)) say(`shows the code "${tag.code}" where a word belongs`);
      if (r.leadWeight < 600) say('does not set its words apart from what follows');
    }
    expect(faults).toEqual([]);
    // A stale decision is among them, its words first and "Check" after.
    const check = changed.getByTestId('start-check').filter({ hasText: stale.record.title });
    await expect(check.locator('> span').first()).toContainText(stale.record.title);
    await expect(check.locator('[data-code="check"]')).toHaveText('Check');
  });
});

/** axe on a page as it is drawn without JavaScript: axe is a script, so it runs on a copy of the page that runs no other. */
async function expectNoSeriousAxeFindingsWithoutScript(page: Page, browser: Browser, what: string) {
  const drawn = (await page.content()).replace(/<\/?noscript>/gi, '');
  const url = page.url().replace(/#.*$/, '');
  const context = await browser.newContext({ viewport: page.viewportSize()!, hasTouch: true });
  try {
    const copy = await context.newPage();
    await copy.route(address => address.href === url, route =>
      route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "script-src 'none'" }, body: drawn }));
    await copy.goto(url);
    expect(await copy.evaluate(() => '__next_f' in window), "none of the page's own scripts ran in the copy").toBe(false);
    const results = await new AxeBuilder({ page: copy }).options({ rules: { 'target-size': { enabled: true } } }).analyze();
    const serious = results.violations
      .filter(v => v.impact === 'serious' || v.impact === 'critical')
      .map(v => `${v.id}: ${v.help} → ${v.nodes.slice(0, 5).map(n => n.target.join(' ')).join(' | ')}`);
    expect(serious, `${what}: serious or critical accessibility findings`).toEqual([]);
  } finally {
    await context.close();
  }
}

test('without JavaScript on a phone: the message box sits at the end of the page and sends, and "Bring in" leads to its three ways', async ({ browser, request, baseURL }) => {
  const file = await source(request, 'Rota notes');
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  try {
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(PURPOSE);
    await expect(page.getByTestId('home-purpose')).toHaveText(PURPOSE);

    // The box is part of the page, not fixed: without a script it is not docked, so it sits at the end of the page
    // (ADR-0023 §2), after "Bring in" and the lists, and it scrolls with the page.
    const box = page.getByTestId('start-ask-poii');
    await expect(box).toHaveCSS('position', 'static');
    const [purposeAt, boxAt, bringAt, decidedAt, statusAt] = await Promise.all(
      [rect(page.getByTestId('home-purpose')), rect(box), rect(page.getByTestId('start-bring')), rect(page.getByTestId('start-decided')), rect(page.getByTestId('api-status'))],
    );
    expect(purposeAt.bottom).toBeLessThanOrEqual(bringAt.top);
    // "Where you stopped" comes right after the purpose line, on the first screen (the New look).
    const stoppedAt = await rect(page.getByTestId('start-continue'));
    expect(purposeAt.bottom).toBeLessThanOrEqual(stoppedAt.top);
    expect(stoppedAt.top, '"Where you stopped" starts on the first screen').toBeLessThan(844);
    expect(stoppedAt.bottom).toBeLessThanOrEqual(bringAt.top);
    expect(decidedAt.bottom).toBeLessThanOrEqual(boxAt.top);
    expect(statusAt.bottom).toBeLessThanOrEqual(boxAt.top);
    await page.mouse.wheel(0, 300);
    await expect.poll(async () => (await rect(box)).top).toBeLessThan(boxAt.top);
    await page.mouse.wheel(0, -20000);

    // Without a script: "Look in" is in the box, and its button opens how POII answers (a native popover, no script).
    const form = page.getByTestId('start-ask-form');
    const lookIn = form.getByLabel('Look in', { exact: true });
    await expect(lookIn).toBeVisible();
    const menu = form.getByTestId('ask-menu');
    await form.getByTestId('ask-menu-button').click();
    expect(await menu.evaluate(el => el.matches(':popover-open'))).toBe(true);
    await expect(form.locator('[data-testid="ask-how-choice"][data-how="without_ai"]')).toBeVisible();
    await expect(form.locator('[data-testid="ask-how-choice"][data-how="without_ai"]')).toBeChecked();
    await menu.getByRole('button', { name: 'Done', exact: true }).click();
    expect(await menu.evaluate(el => el.matches(':popover-open'))).toBe(false);
    // The box's heading names it for headings navigation; it is not drawn (the prototype's composer has none).
    await expect(box.getByRole('heading', { level: 2, name: 'Ask POII' })).toHaveCount(1);
    for (const control of [form.getByLabel('Your question'), lookIn, form.getByRole('button', { name: 'Send', exact: true })]) {
      expect((await rect(control)).height, 'a control of the message box is at least 44 px high').toBeGreaterThanOrEqual(44);
    }
    await expectSoundLayout(page, 'Home without JavaScript');
    await expectNoSeriousAxeFindingsWithoutScript(page, browser, 'Home without JavaScript');

    // "Bring in": each of the three ways is a plain link.
    const bring = page.getByTestId('start-bring');
    await bring.getByRole('link', { name: 'Paste a chat' }).click();
    await expect(page).toHaveURL(/\/sources\/new#src-content$/);
    await expect(page.locator('#src-content')).toBeVisible();
    await page.goto('/home');
    await bring.getByRole('link', { name: 'Upload a file' }).click();
    await expect(page).toHaveURL(/\/sources\/new#src-file$/);
    await expect(page.locator('#src-file')).toBeVisible();
    await page.goto('/home');
    await bring.getByRole('link', { name: 'Open an export' }).click();
    await expect(page).toHaveURL(/\/imports$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Import conversations');

    // A starter under the box is a plain link: Home opens with its question in the box.
    await page.goto('/home');
    await form.getByTestId('ask-chips').getByRole('link', { name: 'What is decided in POII?' }).click();
    await expect(page).toHaveURL(/\/home\?q=What%20is%20decided%20in%20POII%3F#start-ask-message$/);
    await expect(form.getByLabel('Your question')).toHaveValue('What is decided in POII?');

    // The box sends as a plain form: a question about one file opens the chat, answered without AI.
    await page.goto('/home');
    await form.getByLabel('Your question').fill(QUESTION);
    await lookIn.selectOption(file.id);
    await send(form);
    await expect(page).toHaveURL(CHAT_AT_TURN, { timeout: 30_000 });
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai');
    await expect(page.locator('main [data-code="source"]').filter({ hasText: file.title }).first()).toBeVisible();
  } finally {
    await context.close();
  }
});

test.describe('on a phone, the message box is docked at the foot of the window', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  /** The window's own height and the bar of the menu at its foot, if one is drawn there. */
  const windowFoot = (page: Page) =>
    page.evaluate(() => {
      const height = window.innerHeight;
      const bars = Array.from(document.querySelectorAll<HTMLElement>('nav[aria-label="Primary"], nav[aria-label="Primary"] *')).filter(el => {
        const style = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return style.position === 'fixed' && style.display !== 'none' && r.width >= window.innerWidth * 0.9 && Math.abs(r.bottom - height) <= 1 && r.height < height / 3;
      });
      return { height, barTop: bars.length ? Math.min(...bars.map(el => el.getBoundingClientRect().top)) : height };
    });

  test('it sits above the menu, covers nothing at the end of the page, and no control stays under it', async ({ page, request }) => {
    await source(request, 'A long title for a phone, to see that a row wraps and the docked box still leaves the page readable');
    await page.goto('/home');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(PURPOSE);
    const box = page.getByTestId('start-ask-poii');
    await expect(box).toHaveCSS('position', 'fixed');

    // Across the foot of the window, on top of the menu's bar, never more than 216 px high (13.5rem), nothing cut inside it.
    const foot = await windowFoot(page);
    const at = await rect(box);
    expect(Math.abs(at.bottom - foot.barTop), 'the box ends where the menu bar begins').toBeLessThanOrEqual(1);
    expect(at.left).toBeLessThanOrEqual(0.5);
    expect(at.right).toBeGreaterThanOrEqual(390 - 0.5);
    expect(at.height).toBeLessThanOrEqual(216.5);
    expect(await box.evaluate(el => el.scrollHeight - el.clientHeight), 'nothing in the box needs scrolling').toBeLessThanOrEqual(1);
    // Most of the window is still the page.
    expect(at.top).toBeGreaterThan(foot.height * 0.6);
    // On the first screen, above the box: "Where you stopped", right after the purpose line (the New look).
    const stoppedAt = await rect(page.getByTestId('start-continue'));
    expect(stoppedAt.top).toBeGreaterThanOrEqual((await rect(page.getByTestId('home-purpose'))).bottom);
    expect(stoppedAt.top, '"Where you stopped" starts above the docked box').toBeLessThan(at.top);

    // Its controls: the question, "Look in", the button with the model, and Send, each at least 44 px; the chips above.
    const form = page.getByTestId('start-ask-form');
    const question = form.getByLabel('Your question');
    const lookIn = form.getByLabel('Look in', { exact: true });
    const options = form.getByTestId('ask-menu-button');
    const sendButton = form.getByRole('button', { name: 'Send', exact: true });
    for (const control of [question, lookIn, options, sendButton]) {
      await expect(control).toBeVisible();
      const c = await rect(control);
      expect(c.height).toBeGreaterThanOrEqual(44);
      expect(c.top).toBeGreaterThanOrEqual(at.top);
      expect(c.bottom).toBeLessThanOrEqual(at.bottom + 0.5);
    }
    // "Look in" keeps its name for a screen reader, though on the docked box only what is chosen is drawn.
    await expect(lookIn).toHaveValue('');
    const chipsAt = await rect(form.getByTestId('ask-chips'));
    expect(chipsAt.bottom, 'the chips sit above the box').toBeLessThanOrEqual((await rect(form.locator('[data-part="composer"]'))).top + 0.5);
    expect((await rect(form.getByTestId('ask-line'))).height, 'the line under the box is read out with the field, not drawn, when docked').toBeLessThanOrEqual(1);
    // The box still has its name for a screen reader, though the heading is not drawn.
    await expect(page.getByRole('region', { name: 'Ask POII' })).toBeVisible();

    // The end of the page: the last lines (the status line and the end of the page itself) scroll clear of the box.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const boxNow = await rect(box);
    const last = await page.evaluate(() => {
      const ends = [document.querySelector('[data-testid="api-status"]')!, document.querySelector('[data-testid="start-other-ways"]')!, document.querySelector('main')!];
      return Math.max(...ends.map(el => el.getBoundingClientRect().bottom));
    });
    expect(last, 'the last lines of the page end above the docked box').toBeLessThanOrEqual(boxNow.top + 0.5);

    // Every control of the page, when it takes focus, is scrolled clear of the box (2.4.11 Focus Not Obscured).
    const under = await page.evaluate(() => {
      const dock = document.querySelector<HTMLElement>('[data-testid="start-ask-poii"]')!;
      const found: string[] = [];
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('main a[href], main button, main select, main textarea, main input:not([type="hidden"])'))) {
        if (dock.contains(el) || getComputedStyle(el).display === 'none' || !el.getClientRects().length) continue;
        el.focus();
        if (document.activeElement !== el) continue;
        const r = el.getBoundingClientRect();
        const top = dock.getBoundingClientRect().top;
        if (r.bottom > top + 1 && r.top < top + dock.offsetHeight) found.push((el.textContent ?? el.getAttribute('aria-label') ?? el.tagName).trim().slice(0, 50));
      }
      return found;
    });
    expect(under, 'controls left under the docked box when they take focus').toEqual([]);

    await page.evaluate(() => window.scrollTo(0, 0));
    await expectSoundLayout(page, 'Home on a phone, the box docked');
    await expectNoSeriousAxeFindings(page, 'Home on a phone, the box docked');
  });

  test('"Look in" is chosen in the box, how POII answers opens as a sheet from it, and the question is sent from it', async ({ page, request }) => {
    const file = await source(request, 'Depot rota');
    const long = await source(request, 'A title much too long for the docked box to hold on one line of a phone');
    await page.goto('/home');
    const form = page.getByTestId('start-ask-form');
    const options = form.getByTestId('ask-menu-button');
    const sheet = page.getByTestId('ask-menu');
    const lookIn = form.getByLabel('Look in', { exact: true });
    await expect(lookIn).toBeVisible();
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(false);

    // A long title is cut short in the box (the whole of it is in the list), so the box never has to scroll.
    await lookIn.selectOption(long.id);
    expect(await page.getByTestId('start-ask-poii').evaluate(el => el.scrollHeight - el.clientHeight), 'nothing in the box needs scrolling').toBeLessThanOrEqual(1);
    await expect(form.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
    await lookIn.selectOption(file.id);

    await options.tap();
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(true);
    await expect(page.getByRole('group', { name: 'How POII answers and the model' })).toBeVisible();
    await expect(sheet.locator('[data-testid="ask-how-choice"][data-how="without_ai"]')).toBeChecked();
    const sheetAt = await rect(sheet);
    const foot = await page.evaluate(() => window.innerHeight);
    expect(sheetAt.top).toBeGreaterThanOrEqual(0);
    expect(sheetAt.bottom).toBeLessThanOrEqual(foot + 0.5);
    await expectNoSeriousAxeFindings(page, 'Home on a phone, the menu open');
    const done = sheet.getByRole('button', { name: 'Done', exact: true });
    expect((await rect(done)).height).toBeGreaterThanOrEqual(44);
    await done.tap();
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(false);
    // Escape closes it too, and what was chosen stays chosen.
    await options.tap();
    await page.keyboard.press('Escape');
    expect(await sheet.evaluate(el => el.matches(':popover-open'))).toBe(false);
    await expect(lookIn).toHaveValue(file.id);

    await form.getByLabel('Your question').fill(QUESTION);
    await send(form);
    await expect(page).toHaveURL(CHAT_AT_TURN, { timeout: 30_000 });
    await expect(page.locator('#turn-1')).toHaveAttribute('data-state', 'answered_without_ai');
    await expect(page.locator('main [data-code="source"]').filter({ hasText: file.title }).first()).toBeVisible();
  });

  test('with the on-screen keyboard open (the visual viewport made smaller), the box sits on top of the keyboard', async ({ page }) => {
    await page.goto('/home');
    const box = page.getByTestId('start-ask-poii');
    await expect(box).toHaveCSS('position', 'fixed');
    const form = page.getByTestId('start-ask-form');
    const windowHeight = await page.evaluate(() => window.innerHeight);

    /** What a browser does for a keyboard: only the visual viewport gets smaller, and it says so. */
    const keyboard = (height: number, scale = 1) =>
      page.evaluate(([h, s]) => {
        const viewport = window.visualViewport!;
        Object.defineProperty(viewport, 'height', { configurable: true, get: () => window.innerHeight - h! });
        Object.defineProperty(viewport, 'scale', { configurable: true, get: () => s! });
        viewport.dispatchEvent(new Event('resize'));
      }, [height, scale]);
    const inset = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--home-keyboard'));

    await form.getByLabel('Your question').focus();
    await keyboard(336);
    await expect.poll(inset).toBe('336px');
    const visible = windowHeight - 336;
    const at = await rect(box);
    expect(Math.abs(at.bottom - visible), 'the box ends where the keyboard begins').toBeLessThanOrEqual(1);
    expect(at.top, 'the whole box is on the screen').toBeGreaterThanOrEqual(0);
    for (const control of [form.getByLabel('Your question'), form.getByTestId('ask-menu-button'), form.getByRole('button', { name: 'Send', exact: true })]) {
      const c = await rect(control);
      expect(c.top).toBeGreaterThanOrEqual(0);
      expect(c.bottom, 'no control of the box is under the keyboard').toBeLessThanOrEqual(visible + 0.5);
    }

    // A taller keyboard on the same screen: the box gives way in height before it leaves the screen.
    await keyboard(windowHeight - 180);
    await expect.poll(inset).toBe(`${windowHeight - 180}px`);
    const squeezed = await rect(box);
    expect(squeezed.top).toBeGreaterThanOrEqual(0);
    expect(Math.abs(squeezed.bottom - 180)).toBeLessThanOrEqual(1);

    // Pinch-zoomed: the visual viewport is smaller for another reason, and the box stays at the foot.
    await keyboard(336, 2);
    await expect.poll(inset).toBe('');
    // A browser bar sliding in is not a keyboard.
    await keyboard(60);
    await expect.poll(inset).toBe('');

    // The keyboard closes: the box is back on the menu's bar, and nothing is left on the document element.
    await keyboard(0);
    await expect.poll(inset).toBe('');
    expect(await page.evaluate(() => document.documentElement.hasAttribute('style'))).toBe(false);
    const foot = await windowFoot(page);
    expect(Math.abs((await rect(box)).bottom - foot.barTop)).toBeLessThanOrEqual(1);
    // No element of the page itself carries a style attribute (the Content-Security-Policy would refuse it).
    await expect(page.locator('header [style], main [style], footer [style]')).toHaveCount(0);
  });

  test('a small phone, and a phone on its side: docked on the first, in the page on the second', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/home');
    const box = page.getByTestId('start-ask-poii');
    await expect(box).toHaveCSS('position', 'fixed');
    const small = await rect(box);
    expect(small.height).toBeLessThanOrEqual(216.5);
    expect(await box.evaluate(el => el.scrollHeight - el.clientHeight), 'nothing in the box needs scrolling at 320 px').toBeLessThanOrEqual(1);
    expect(small.top, 'the page keeps more than half of a small phone').toBeGreaterThan(568 * 0.5);
    await expectSoundLayout(page, 'Home on a 320 px phone, the box docked');

    // On its side the window is too low for a docked box: it stays in the page, with every choice in view.
    await page.setViewportSize({ width: 568, height: 320 });
    await expect(box).toHaveCSS('position', 'static');
    await expect(page.getByTestId('start-ask-form').getByLabel('Look in', { exact: true })).toBeVisible();
    await expect(page.getByTestId('ask-menu-button')).toBeVisible();
    await expect(page.getByTestId('ask-line')).toBeVisible();
    await expectSoundLayout(page, 'Home on a phone on its side');
  });
});

test('organising suggestions that wait: their own line apart from "Waiting for review", dashed and in words, leading to All suggestions', async ({ page, browser, request, baseURL }) => {
  // An agent suggests a tag on a source (an owner token suggests, never decides): one suggestion for labels and folders.
  const file = await source(request, 'Garden plan');
  const tag = await post(request, '/v1/labels', { kind: 'tag', name: `home-organising-${runId}` });
  await candidate(request, file, 'Plant the beans in April');
  const agent = await untracedAgent(api, { name: `home agent ${runId}`, scopes: ['read', 'propose'], expiresAt: new Date(Date.now() + DAY).toISOString() });
  const made = await agent.post('/v1/assignments', { data: { labelId: tag.id, target: { sourceId: file.id } } });
  expect(made.status(), 'the agent’s suggestion').toBe(201);
  // The count All suggestions shows: every suggestion waiting, whoever made it.
  const total = ((await (await request.get(`${api}/v1/suggestions?state=suggested&limit=1`)).json()) as { total: number }).total;
  expect(total).toBeGreaterThan(0);
  const words = total === 1
    ? '1 suggestion for labels and folders waits for a person to confirm or reject it.'
    : `${total} suggestions for labels and folders wait for a person to confirm or reject them.`;

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/home');
  const line = page.getByTestId('home-organising');
  await expect(line).toHaveAttribute('data-count', String(total));
  await expect(line.locator('strong')).toHaveText(words);
  await expect(line).toContainText('Nothing is labelled or filed until a person confirms it.');
  await expect(line).toHaveCSS('border-top-style', 'dashed');
  // Apart from "Waiting for review" (records), which keeps its own words and count, and after it.
  const waiting = page.getByTestId('start-waiting');
  await expect(waiting).toContainText(/\d+\+? suggestions? (is|are) waiting for your review\./);
  await expect(waiting).not.toContainText('labels and folders');
  expect(await line.evaluate(el => !!el.closest('[data-testid="start-waiting"]')), 'not inside "Waiting for review"').toBe(false);
  expect(await waiting.evaluate((w, l) => !!(w.compareDocumentPosition(l!) & Node.DOCUMENT_POSITION_FOLLOWING), await line.elementHandle())).toBe(true);
  // Still one main action on the page.
  expect(await page.getByTestId('home').locator('a.button:not(.secondary), button[type="submit"]:not(.secondary)').allTextContents()).toEqual(['Send']);
  await expectSoundLayout(page, 'Home with organising suggestions waiting');
  await expectNoSeriousAxeFindings(page, 'Home with organising suggestions waiting');
  // It leads to All suggestions, which shows the same count.
  await line.getByRole('link', { name: 'See all suggestions' }).click();
  await expect(page).toHaveURL(/\/suggestions$/);
  await expect(page.getByTestId('suggestions-list').getByRole('heading', { level: 2 })).toHaveText(`Suggested · ${total}`);

  // Without JavaScript on a phone: drawn by the server, a plain link.
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 }, hasTouch: true });
  const phone = await context.newPage();
  try {
    await phone.goto('/home');
    const plain = phone.getByTestId('home-organising');
    await expect(plain.locator('strong')).toHaveText(words);
    const link = plain.getByRole('link', { name: 'See all suggestions' });
    expect((await rect(link)).height, 'its link is at least 44 px high').toBeGreaterThanOrEqual(44);
    await expectSoundLayout(phone, 'Home with organising suggestions waiting, without JavaScript on a phone');
    await link.click();
    await expect(phone).toHaveURL(/\/suggestions$/);
  } finally {
    await context.close();
  }
});
