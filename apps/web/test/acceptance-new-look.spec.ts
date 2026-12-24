import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { changeKindTerms, labelKindTerms, linkKindTerms, recordKindTerms, shareKindTerms, sourceKindTerms, suggestionKindTerms } from '../src/lib/labels';
import { expect, test } from './security-guard';
import { pathOf, SCREEN_PAGES_AI_OFF, screenSeed } from './screens';
import { makeZip } from './zip-writer';

// Release-one acceptance on the New look (ADR-0023 §10 step 8, §11), against the real built API and web app, AI and
// peers off. One test per claim, or per row of a claim's table; docs/release-one-status.md ("ADR-0023 acceptance")
// maps every claim to its evidence. Each test judges what a person gets, by roles and words (ADR-0014 §1), so it keeps
// judging the claim when the screens change.
//
// A claim whose feature is still on a branch is skipped with that branch named. It runs by itself from the moment a
// file that branch adds is in this checkout (`waitsFor`), so the feature's own pull request is the first to run it. A
// feature that is not built yet has no such file: its test stays skipped (`notBuilt`) until its pull request names
// the file here and checks the test against the build.
const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const web = join(__dirname, '..');

type Waits = { branch: string; landed: boolean };
const waitsFor = (branch: string, ...files: string[]): Waits => ({ branch, landed: files.every(file => existsSync(join(web, file))) });
const notBuilt = (branch: string): Waits => ({ branch, landed: false });
/** `POII_ACCEPTANCE_PENDING=run` runs the waiting tests too, to see where a build stands before its branch lands. */
const runPending = process.env.POII_ACCEPTANCE_PENDING === 'run';
const skipUntil = (waits: Waits) => test.skip(!waits.landed && !runPending, `waits for ${waits.branch}`);

/** ADR-0023 §10 step 2: the one menu (a drawer, a rail, a side menu) and its count. */
const MENU = waitsFor('feat/one-menu (ADR-0023 step 2, the one menu)', 'src/lib/menu.ts');
/** ADR-0023 §4: Home replaces Start. */
const HOME = waitsFor('feat/home (ADR-0023 step 2, Home)', 'src/app/home/page.tsx');
/**
 * ADR-0023 §6 across every list. On `main` on 2026-12-13 rows on nine pages still lead with a tag or a kind: Start
 * (Home replaces it), a source's details page and the reading view's list of marks (step 3, the one Reader), an Ask
 * POII chat (step 5) and a record's page (step 6). The test runs once those are in; until then a run with
 * POII_ACCEPTANCE_PENDING=run lists what is left.
 */
const LISTS = notBuilt(
  'step 6 (feat/rows-lead-with-words, feat/purpose-and-description, feat/gated-pages-wording), with Home, ' +
    'the one Reader (step 3) and the Ask POII screens (step 5)',
);
/** ADR-0023 §5: `/sources` folds into All files and folders. */
const FOLD_SOURCES = waitsFor('#314 (ADR-0023 step 4, /sources into All files and folders)', 'src/lib/folds.ts');

async function post<T = { id: string }>(request: APIRequestContext, path: string, data: unknown, status?: number): Promise<T> {
  const response = await request.post(`${api}${path}`, { data });
  if (status) expect(response.status(), `${path}: ${await response.text()}`).toBe(status);
  else expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

async function get<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(`${api}${path}`);
  expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
  return (await response.json()) as T;
}

function quoteOf(sourceId: string, content: string, needle: string) {
  const startChar = content.indexOf(needle);
  if (startChar < 0) throw new Error(`not in the text: ${needle}`);
  return { sourceId, startChar, endChar: startChar + needle.length };
}

/** What a page's main heading says (a page may hold one heading per layout and show one). */
const mainHeading = (page: Page) => page.locator('main h1').filter({ visible: true }).first();

// ----- Every old link still opens the right place (ADR-0023 §5) -------------------------------------------------------

/**
 * Opens an old address with a query of this run's own and a part after `#`, as a link kept in a note or another app
 * would carry them, and returns where the browser landed. Wherever the address leads now, the query and the part after
 * `#` arrive with it: a fold's redirect keeps them (ADR-0023 §5).
 */
async function follow(page: Page, old: string, hash = '#from-an-old-link'): Promise<URL> {
  const address = `${old}${old.includes('?') ? '&' : '?'}kept=${runId}${hash}`;
  const response = await page.goto(address);
  expect(response?.status() ?? 0, `${old}: opens without an error`).toBeLessThan(400);
  const landed = new URL(page.url());
  const sent = new URL(address, landed);
  for (const [name, value] of sent.searchParams) {
    expect(landed.searchParams.getAll(name), `${old} → ${landed.pathname}: the query's "${name}" is kept`).toContain(value);
  }
  expect(landed.hash, `${old} → ${landed.pathname}: the part after # is kept`).toBe(hash);
  await expect(page.getByTestId('loading'), `${old}: the page arrived whole`).toHaveCount(0);
  return landed;
}

/** A pasted conversation with a line of its own, a decision line and, far below, a passage an evidence link points at. */
async function pastedSource(request: APIRequestContext, title: string) {
  const own = `The harbour office keeps the spare keys (${runId}).`;
  const passage = `The night ferry stops at the north quay from April (${runId}).`;
  const filler = Array.from({ length: 160 }, (_, i) => `Line ${i + 1}: the timetable for the morning boats, nothing decided here.`).join('\n\n');
  const content = [`# ${title}`, '', `Owner: ${own}`, '', filler, '', `Owner: ${passage}`, ''].join('\n');
  const source = await post<{ id: string }>(request, '/v1/sources', { title, kind: 'paste', content });
  return { id: source.id, content, own, passage };
}

test.describe('every old link still opens the right place (ADR-0023 §5)', () => {
  test('old link / opens Home, for a person whose opening screen is Home (code start)', async ({ page, request }) => {
    skipUntil(HOME);
    const response = await request.patch(`${api}/v1/me/settings`, { data: { openingScreen: 'start' } });
    expect(response.ok(), `the opening screen: ${response.status()}`).toBeTruthy();
    const landed = await follow(page, '/');
    expect(['/', '/home'], 'Home, in place or at its own address').toContain(landed.pathname);
    // Home: its window title says so; its main heading is what POII is for (owner decision 21).
    await expect(page).toHaveTitle(/^Home\b/);
    await expect(mainHeading(page)).toHaveText(/^POII keeps what you said/);
    await expect(page.getByText('POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.')).toBeVisible();
  });

  test('old link /start opens Home at /home, with its query and the part after #', async ({ page }) => {
    skipUntil(HOME);
    const landed = await follow(page, '/start?notice=joined', '#where-you-stopped');
    expect(landed.pathname).toBe('/home');
    // Home: its window title says so; its main heading is what POII is for (owner decision 21).
    await expect(page).toHaveTitle(/^Home\b/);
    await expect(mainHeading(page)).toHaveText(/^POII keeps what you said/);
  });

  test('old link /sources opens All files and folders, with its query', async ({ page }) => {
    skipUntil(FOLD_SOURCES);
    const landed = await follow(page, '/sources');
    expect(landed.pathname).toBe('/files');
    await expect(mainHeading(page)).toBeVisible();
  });

  test('old link /sources/[id] opens that source: its title and its text', async ({ page, request }) => {
    const title = `An old link to a source ${runId}`;
    const source = await pastedSource(request, title);
    await follow(page, `/sources/${source.id}`);
    await expect(mainHeading(page)).toHaveText(title);
    await expect(page.getByRole('main').getByText(source.own).first()).toBeVisible();
  });

  test('old evidence link /sources/[id]?start=&end=#span opens that passage, drawn with the marker and in view', async ({ page, request }) => {
    const source = await pastedSource(request, `An old evidence link ${runId}`);
    const { startChar, endChar } = quoteOf(source.id, source.content, source.passage);
    await follow(page, `/sources/${source.id}?start=${startChar}&end=${endChar}`, '#span');
    const anchor = page.locator('#span');
    await expect(anchor, 'the passage is marked where the link points').toHaveCount(1);
    expect(await anchor.evaluate(el => el.tagName), 'drawn with the marker').toBe('MARK');
    await expect(anchor, 'the page opens at the passage').toBeInViewport();
    const drawn = (await anchor.textContent()) ?? '';
    expect(drawn.trim().length, 'the marker holds words of the passage').toBeGreaterThan(0);
    expect(source.passage.startsWith(drawn.trim()), `the passage starts with the marked words "${drawn.trim()}"`).toBe(true);
    await expect(page.getByRole('main')).toContainText(source.passage);
  });

  test('old link /imports/library/[batch]/items/[item] opens that item to read before importing, with Bring in, Skip and Later', async ({ page }) => {
    test.setTimeout(120_000);
    const conversations = JSON.parse(readFileSync(join(web, '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
    const fresh = conversations.map((c, i) => ({ ...c, conversation_id: `old-link-${runId}-${i}`, id: `old-link-${runId}-${i}`, title: `${String(c.title)} ${runId}` }));
    await page.goto('/imports/library/new');
    await page.getByLabel('Choose the export, or the files').setInputFiles({
      name: `old-link-${runId}.zip`, mimeType: 'application/zip', buffer: makeZip([{ name: 'conversations.json', data: JSON.stringify(fresh), deflate: true }]),
    });
    await page.getByTestId('upload-start').click();
    await expect(page).toHaveURL(/\/imports\/library\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await expect(page.getByTestId('batch-summary')).toContainText('2 conversations', { timeout: 60_000 });
    const first = `${String(fresh[0]!.title)}`;
    const href = await page.getByRole('link', { name: first, exact: true }).getAttribute('href');
    expect(href, 'the item has its own address').toMatch(/^\/imports\/library\/[0-9a-f-]{36}\/items\/[0-9a-f-]{36}$/);

    const landed = await follow(page, href!);
    expect(landed.pathname, 'the address of an item does not change (ADR-0023 §5)').toBe(href);
    await expect(mainHeading(page)).toHaveText(first);
    await expect(page.getByRole('main')).toContainText('We need a nightly backup window for Lanternfish. When should it run?');
    for (const name of [/^Bring in/, /^Skip/, /^Later/]) await expect(page.getByRole('button', { name }), String(name)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Next item' })).toBeVisible();
  });

  test('old link /decisions opens what is decided now: a current decision, never the one it replaced', async ({ page, request }) => {
    const earlierLine = `Deliveries leave the depot at seven (${runId}).`;
    const laterLine = `From May deliveries leave the depot at six (${runId}).`;
    const content = `Depot hours ${runId}\n\nOwner: ${earlierLine}\nAssistant: Noted.\nOwner: ${laterLine}\n`;
    const source = await post(request, '/v1/sources', { title: `Depot hours ${runId}`, kind: 'paste', content });
    const earlier = await post(request, '/v1/records', {
      kind: 'decision', title: `Leave at seven (${runId})`, statementMode: 'quoted', statedRole: 'owner', evidence: [quoteOf(source.id, content, earlierLine)],
    });
    await post(request, `/v1/records/${earlier.id}/confirm`, {}, 200);
    const later = await post(request, `/v1/records/${earlier.id}/supersede`, {
      kind: 'decision', title: `Leave at six from May (${runId})`, statementMode: 'quoted', statedRole: 'owner', evidence: [quoteOf(source.id, content, laterLine)],
    });
    await post(request, `/v1/records/${later.id}/confirm`, {}, 200);

    await follow(page, '/decisions');
    await expect(mainHeading(page)).toBeVisible();
    // What each item of the list is about: its first link, the title. The decision it replaced may be named inside the
    // later one's item (the chain it replaced), never as an item of its own.
    const items = await page.getByRole('main').locator('li').evaluateAll(lis =>
      lis.filter(li => !li.parentElement?.closest('li')).map(li => (li.querySelector('a')?.textContent ?? '').replace(/\s+/g, ' ').trim()),
    );
    expect(items, 'the later decision is decided now').toContain(`Leave at six from May (${runId})`);
    expect(items, 'the replaced decision is not').not.toContain(`Leave at seven (${runId})`);
  });

  test('old link /search?q= opens the results for that query', async ({ page, request }) => {
    const word = `oldlinksearch${runId}`;
    const title = `Found by an old search link ${runId}`;
    await post(request, '/v1/sources', { title, kind: 'paste', content: `${title}\n\nOwner: the word ${word} is only here.\n` });
    const landed = await follow(page, `/search?q=${word}`);
    expect(landed.searchParams.get('q')).toBe(word);
    await expect(page.getByRole('main').getByRole('link', { name: title }).first()).toBeVisible();
  });

  test('old link /sources/[id]/ai opens drafting records with AI from that source', async ({ page, request }) => {
    const title = `An old link to drafting with AI ${runId}`;
    const source = await pastedSource(request, title);
    await follow(page, `/sources/${source.id}/ai`);
    await expect(mainHeading(page)).toBeVisible();
    await expect(page.getByRole('main'), 'the page names the source it drafts from').toContainText(title);
  });
});

// ----- Every menu item is reachable on each device class, with and without JavaScript (ADR-0023 §2, §4) -------------

/** The device classes of ADR-0023 §2 (phone under 700 px, tablet to 1099, desktop from 1100), one common size each. */
const DEVICE_CLASSES = [
  { name: 'a phone', width: 390, height: 844, touch: true },
  { name: 'a tablet', width: 768, height: 1024, touch: true },
  { name: 'a desktop', width: 1440, height: 900, touch: false },
] as const;

/**
 * The menu as decided (ADR-0023 §4 and "Open points" 1 and 2): its own items, then today's lists and setup pages under
 * the person. `needs`: the capability without which the menu leaves the item out (ADR-0016 §4). Sources and Current
 * decisions are left out here: they fold (§5). Account and Sign out show only with a session (local sign-in).
 */
const DECIDED_MENU: Array<{ name: string | RegExp; needs?: string }> = [
  { name: 'New chat', needs: 'propose' },
  { name: 'Home' },
  { name: 'Waiting for review' },
  { name: 'The current picture' },
  { name: 'All files and folders' },
  { name: 'All projects' },
  { name: /^AI spending today/, needs: 'ai_execute' },
  { name: 'Settings' },
  { name: 'All records' },
  { name: 'Topics and tags' },
  { name: 'Rules' },
  { name: 'Import', needs: 'propose' },
  { name: 'Export' },
  { name: 'Backup', needs: 'backup' },
  { name: 'Tokens', needs: 'manage_tokens' },
  { name: 'AI spending', needs: 'ai_execute' },
  { name: 'Glossary' },
  { name: 'People', needs: 'manage_people' },
  { name: 'Shared links', needs: 'share' },
  { name: 'Assistants', needs: 'manage_connectors' },
  { name: 'Work apps', needs: 'manage_work_apps' },
];
const SEARCH_OR_JUMP = 'Search or jump to';

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });
const menuButton = (page: Page) => primaryNav(page).getByRole('button', { name: /^Open the menu/ });

/**
 * Brings a control of the menu within reach as a person would: in sight already (a side menu, the rail), or behind the
 * menu button (a drawer). Reachable means shown, inside the window, and the topmost thing where it is drawn.
 */
async function reach(page: Page, control: Locator, what: string): Promise<void> {
  if (!(await control.isVisible())) {
    // The person's lists are folded under their name until their row is opened (a <details>, with or without script).
    const person = primaryNav(page).getByTestId('menu-person');
    // (A control found by its role is not found at all while the drawer hides it: then it is not folded, only closed.)
    const folded = (await control.count()) > 0 && (await control.evaluate(el => !!el.closest('details:not([open])')));
    if (!(folded && (await person.locator('summary').isVisible()))) {
      const button = menuButton(page);
      await expect(button, `${what}: not in sight, so behind the menu button`).toBeVisible();
      await button.click();
    }
    if (folded) {
      await person.locator('summary').click();
      await expect(person, `${what}: under the person's name, folded open`).toHaveAttribute('open', '');
    }
  }
  await control.scrollIntoViewIfNeeded();
  await expect(control, `${what}: shown`).toBeVisible();
  await expect(control, `${what}: inside the window`).toBeInViewport();
  const onTop = await control.evaluate(el => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 22), box.top + box.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
  expect(onTop, `${what}: nothing covers it`).toBe(true);
}

for (const device of DEVICE_CLASSES) {
  for (const script of [true, false]) {
    const how = `${device.name}, ${script ? 'with' : 'without'} JavaScript`;
    test.describe(how, () => {
      test.use({
        viewport: { width: device.width, height: device.height },
        hasTouch: device.touch,
        isMobile: device.touch,
        javaScriptEnabled: script,
      });

      test(`every menu item is reachable${script ? '' : ' and opens its page'}: ${how}`, async ({ page, request }) => {
        skipUntil(MENU);
        test.setTimeout(180_000);
        const me = await get<{ allowed?: string[] }>(request, '/v1/me');
        const allowed = new Set(me.allowed ?? []);
        await page.goto('/glossary');
        const nav = primaryNav(page);

        // The decided items are all in the menu, for whoever may use them: the menu as a person sees it, opened where it
        // sits behind its button (a phone, a tablet), as it stands where it is always shown (a desktop).
        if (await menuButton(page).isVisible()) await menuButton(page).click();
        await expect(nav.getByRole('link', { name: 'Glossary', exact: true }), 'the menu is open').toBeVisible();
        for (const item of DECIDED_MENU) {
          const link = nav.getByRole('link', { name: item.name, exact: typeof item.name === 'string' });
          const offered = !item.needs || allowed.has(item.needs);
          await expect(link, `${String(item.name)}: ${offered ? 'in the menu' : `left out without ${item.needs}`}`).toHaveCount(offered ? 1 : 0);
        }

        // Every link the menu holds: the decided ones, the projects, what came in last and the lists under the person.
        // Each is brought within reach. Without JavaScript each is also followed: a plain link, it must lead somewhere by
        // itself (with JavaScript nothing in the menu handles a click, so the same link leads to the same place).
        const links = await nav.locator('a[href]').evaluateAll(els =>
          els.map(el => ({ href: el.getAttribute('href') ?? '', name: (el.textContent ?? '').replace(/\s+/g, ' ').trim() })),
        );
        expect(links.length, 'the menu has links').toBeGreaterThan(DECIDED_MENU.length - 6);
        const seen = new Set<string>();
        for (const link of links) {
          const id = `${link.href} ${link.name}`;
          if (seen.has(id) || link.href.startsWith('#')) continue;
          seen.add(id);
          const what = `"${link.name}" (${link.href})`;
          const control = () => primaryNav(page).locator(`a[href="${link.href}"]`).filter({ hasText: link.name }).first();
          if (script) {
            await reach(page, control(), what);
            continue;
          }
          const target = new URL(link.href, page.url());
          // Where it leads: the page itself, or, for an address that folded (ADR-0023 §5), where its redirect goes.
          const hop = await page.request.get(target.href, { maxRedirects: 0 });
          expect(hop.status(), `${what}: the address answers`).toBeLessThan(400);
          const lands = hop.status() >= 300 ? new URL(hop.headers()['location'] ?? '', target) : target;
          const at = (url: URL) => url.pathname === lands.pathname && url.search === lands.search;
          // Start from another page, so that following the link is seen to arrive.
          if (at(new URL(page.url()))) await page.goto(lands.pathname === '/glossary' ? '/export' : '/glossary');
          await reach(page, control(), what);
          await control().click();
          await page.waitForURL(at);
          await expect(mainHeading(page), `${what}: the page arrived`).toBeVisible();
          await expect(page.getByTestId('loading')).toHaveCount(0);
        }

        // "Search or jump to": a field and its button, a plain form that loads the results.
        const field = primaryNav(page).getByRole('searchbox', { name: SEARCH_OR_JUMP });
        await reach(page, field, SEARCH_OR_JUMP);
        await field.fill(`menu reach ${runId}`);
        await field.press('Enter');
        await expect(page).toHaveURL(url => url.pathname === '/search' && url.searchParams.get('q') === `menu reach ${runId}`);
        await expect(mainHeading(page)).toBeVisible();
      });
    });
  }
}

// ----- The count on the menu button equals the review queue (ADR-0023 §2) ----------------------------------------------

/** Every record the review queue lists, over all its pages, as a person sees them. */
async function reviewQueue(page: Page): Promise<number> {
  const ids = new Set<string>();
  let next: string | null = '/records?reviewState=candidate';
  for (let pages = 0; next && pages < 200; pages += 1) {
    await page.goto(next);
    await expect(mainHeading(page)).toHaveText('Waiting for review');
    for (const id of await page.getByRole('main').locator('[data-record-id]').evaluateAll(els => els.map(el => el.getAttribute('data-record-id') ?? ''))) ids.add(id);
    const more = page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Next' });
    next = (await more.count()) ? await more.getAttribute('href') : null;
  }
  return ids.size;
}

async function expectMenuCount(page: Page, count: number, how: string) {
  for (const device of DEVICE_CLASSES) {
    await page.setViewportSize({ width: device.width, height: device.height });
    const where = `${device.name}, ${how}`;
    await page.goto('/glossary');
    const button = menuButton(page);
    if (device.name === 'a desktop') {
      await expect(button, `${where}: no menu button, the side menu is in sight`).toBeHidden();
    } else {
      await expect(button, `${where}: the button says it in words`).toHaveAccessibleName(
        count === 0 ? 'Open the menu, nothing waiting for review' : `Open the menu, ${count} waiting for review`,
      );
      if (count > 0) await expect(button.getByText(String(count), { exact: true }), `${where}: the button shows the figure`).toBeVisible();
      await button.click();
    }
    const waiting = primaryNav(page).getByRole('link', { name: 'Waiting for review', exact: true });
    await expect(waiting, `${where}: Waiting for review is in the menu`).toBeVisible();
    if (count > 0) await expect(waiting, `${where}: the item says how many wait`).toHaveAccessibleDescription(`${count} waiting`);
  }
}

// The count is part of the page's HTML; without JavaScript is the stricter case, and the menu claim above runs both.
test.describe('the menu count, without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the count on the menu button equals the review queue, on a phone, a tablet and a desktop', async ({ page, request }) => {
    skipUntil(MENU);
    test.setTimeout(180_000);
    // One more record waits: the queue is never empty here, and the count follows a change.
    const line = `The depot gate opens at five on Saturdays (${runId}).`;
    const content = `Menu count ${runId}\n\nOwner: ${line}\n`;
    const source = await post(request, '/v1/sources', { title: `Menu count ${runId}`, kind: 'paste', content });
    const waiting = await post(request, '/v1/records', {
      kind: 'decision', title: `Gate opens at five (${runId})`, statementMode: 'quoted', statedRole: 'owner', evidence: [quoteOf(source.id, content, line)],
    });

    const before = await reviewQueue(page);
    expect(before, 'the record just made waits').toBeGreaterThan(0);
    await expectMenuCount(page, before, 'without JavaScript');

    // Rejected: it leaves the queue, and the count on every device class follows.
    await post(request, `/v1/records/${waiting.id}/reject`, { reason: 'Only a test of the count.' }, 200);
    const after = await reviewQueue(page);
    expect(after, 'the rejected record left the queue').toBe(before - 1);
    await expectMenuCount(page, after, 'without JavaScript');
  });
});

// ----- No list row leads with a code, an id or a kind (ADR-0023 §6) ----------------------------------------------------

/** The words for what a thing is, and their codes: a row never starts with one (ADR-0023 §6). */
const KIND_WORDS = [recordKindTerms, sourceKindTerms, labelKindTerms, shareKindTerms, changeKindTerms, suggestionKindTerms, linkKindTerms]
  .flatMap(terms => Object.entries(terms).flatMap(([code, term]) => [code, term.label]))
  .map(word => word.toLowerCase());

type RowFault = { row: string; lead: string; why: string };

/**
 * Every row of every list on the page in sight (a `li` or a table's body row in <main>, not navigation, not in a closed
 * fold) and what it leads with: the first words a person sees, with the rest of the line they sit in. A fault when
 * those words are a tag (a kind or a state), an id, a hash or a code written_like_this, or the word for a kind.
 */
function rowFaults(page: Page): Promise<RowFault[]> {
  return page.evaluate(kinds => {
    const CODE_FIRST = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16,}|[a-z]+(?:_[a-z0-9]+)+\b|poii[._]|sha-?256\b|id\b)/i;
    const faults: Array<{ row: string; lead: string; why: string }> = [];
    const rows = Array.from(document.querySelectorAll('main li, main tbody tr')).filter(row => !row.closest('nav') && row.checkVisibility());
    for (const row of rows) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let lead: { text: string; inTag: boolean } | null = null;
      for (let node = walker.nextNode(); node && !lead; node = walker.nextNode()) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        const parent = node.parentElement;
        if (!parent || !/[\p{L}\p{N}]/u.test(text)) continue;
        if (parent.closest('.visually-hidden, svg, script, style, template') || !parent.checkVisibility()) continue;
        const line = Array.from(parent.childNodes)
          .filter(child => child.nodeType === Node.TEXT_NODE)
          .map(child => child.textContent ?? '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        const tag = parent.closest('.tag, [data-code]');
        lead = { text: line || text, inTag: tag !== null && tag !== row && row.contains(tag) };
      }
      if (!lead) continue;
      const said = (row.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 90);
      const lower = lead.text.toLowerCase();
      if (lead.inTag) faults.push({ row: said, lead: lead.text, why: 'leads with a tag' });
      else if (CODE_FIRST.test(lead.text)) faults.push({ row: said, lead: lead.text, why: 'leads with a code or an id' });
      else if (kinds.some(kind => lower === kind || lower.startsWith(`${kind}:`) || lower.startsWith(`${kind} ·`))) faults.push({ row: said, lead: lead.text, why: 'leads with a kind' });
    }
    return faults;
  }, KIND_WORDS);
}

test('no list row leads with a code, an id or a kind, on every page', async ({ page }) => {
  skipUntil(LISTS);
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const seed = await screenSeed();
  const found: string[] = [];
  // The glossary is the list of the words themselves (ADR-0014 §1): each of its rows is a label and its code by design.
  for (const screen of SCREEN_PAGES_AI_OFF.filter(listed => listed.path !== '/glossary')) {
    const response = await page.goto(pathOf(screen, seed));
    expect(response?.status() ?? 0, `${screen.name}: answered without a server error`).toBeLessThan(500);
    for (const fault of await rowFaults(page)) found.push(`${screen.name}: "${fault.lead}" ${fault.why} (row: ${fault.row})`);
  }
  expect(found, 'rows that lead with a code, an id or a kind').toEqual([]);
});
