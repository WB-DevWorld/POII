import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expectFocus, tabTo } from './focus';
import { screenSeed } from './screens';
import { expect, test } from './security-guard';

// The whole journey by keyboard alone (ADR-0015 Targets: "the whole journey works by keyboard alone"; ADR-0015 §3
// to §5; WCAG 2.1.1, 2.4.3, 2.4.7 and 2.4.11), on a desktop, a tablet and a phone: bring in a conversation, read it, choose
// a passage in the text and mark it as a decision, confirm it, find it in the current picture and open its page,
// organise it in Files and folders, and export a context pack whose citation resolves. Signing in by keyboard is in
// signin.spec.ts (it needs the local-signin run); the first steps on their own, and the menu's drawer, are in
// keyboard.spec.ts. The one menu (ADR-0023 §2): on a desktop every item is in the side menu; on a tablet the ways in
// are on the rail and the rest is in the drawer its button opens; on a phone everything is in that drawer.
//
// Only the keyboard: Tab, Shift+Tab, Enter, Space, the arrow keys, Home, End and Escape, and typing. No mouse, no
// click(), no focus() from the test; page.goto stands for the address bar, used once at the start. At every stop the
// test checks where focus is, that it shows a focus ring (the computed outline or box-shadow, not just :focus), and
// that it is not hidden behind anything (a sheet, the bar for marking, the menu's drawer).

const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'tablet', viewport: { width: 768, height: 1024 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
];

/**
 * By keyboard to the menu's link to `href`, with focus on it at the end. Where the link is laid out (the side menu,
 * the rail) Tab reaches it; where it is in the closed drawer, Tab goes to the menu button, Enter opens the drawer,
 * focus moves into it, and Tab goes on to the link. A link of the person's list is folded under their name until Enter
 * on their row opens it (a <details>).
 */
async function tabToMenuLink(page: Page, href: string, what: string) {
  const link = `nav[aria-label="Primary"] a[href="${href}"]`;
  const person = 'nav[aria-label="Primary"] [data-testid="menu-person"] > summary';
  if (!(await page.locator(link).isVisible())) {
    const folded = await page.locator(link).evaluate(el => !!el.closest('details:not([open])'));
    // In the side menu the person's row is laid out: Tab reaches it from the page as it would the link, through the
    // rest of the page and the whole side menu (300 presses, as for any link in sight). In the drawer it is near.
    const inDrawer = !(folded && (await page.locator(person).isVisible()));
    if (inDrawer) {
      await tabTo(page, '[data-testid="menu-open"]');
      await expectFocus(page, '[data-testid="menu-open"]', 'the menu button');
      await page.keyboard.press('Enter');
      await expectFocus(page, '[data-testid="menu-close"]', 'Close the menu, in the open drawer');
    }
    if (folded) {
      await tabTo(page, person, inDrawer ? { max: 60 } : {});
      await expectFocus(page, person, 'the person\'s row');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('menu-person')).toHaveAttribute('open', '');
    }
    await tabTo(page, link, { max: 60 });
  } else {
    await tabTo(page, link);
  }
  await expectFocus(page, link, what);
}

/** On a phone the tree of All files and folders is a sheet behind the chip that names the place: Enter on it opens it. */
async function openTreeOnPhone(page: Page) {
  if (!(await page.getByTestId('files-where').isVisible())) return;
  await tabTo(page, '[data-testid="files-where"]');
  await expectFocus(page, '[data-testid="files-where"]', 'the chip that opens the tree');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('files-tree')).toBeVisible();
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const ID = '[0-9a-f-]{36}';

/** The words selected in the page, as one line. */
const selected = (page: Page) => page.evaluate(() => (window.getSelection()?.toString() ?? '').replace(/\s+/g, ' ').trim());

for (const size of SIZES) {
  test(`the whole journey by keyboard alone (${size.name})`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(size.viewport);
    const run = `${Date.now().toString(36)}${size.name[0]}`;
    const title = `Keyboard journey ${run}`;
    // Short lines, so each is one line on a phone too: the arrow keys move by the lines on the screen.
    const content = `Notes ${run}\nDo we keep the export?\nWe keep it at two.\nWho checks it?\n`;
    const passage = 'We keep it at two.';
    const recordTitle = `Export at two (${run})`;
    const project = `Lantern ${run}`;
    const folder = `Exports ${run}`;
    let sourceId = '';
    let recordId = '';
    let folderId = '';

    await test.step('Start: Tab to "Paste a chat", Enter opens the form at the text box', async () => {
      await page.goto('/');
      await tabTo(page, 'main a[href="/sources/new#src-content"]');
      await expectFocus(page, 'main a[href="/sources/new#src-content"]', 'Paste a chat');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/sources\/new#src-content$/);
      await expectFocus(page, '#src-content', 'the text box');
    });

    await test.step('type the conversation and its title, Enter on "Save source"', async () => {
      await page.keyboard.type(content);
      await page.keyboard.press('Shift+Tab');
      await expectFocus(page, '#src-title', 'the title');
      await page.keyboard.type(title);
      await tabTo(page, '[data-testid="new-source-form"] button[type="submit"]', { max: 10 });
      await expectFocus(page, '[data-testid="new-source-form"] button[type="submit"]', 'Save source');
      await page.keyboard.press('Enter');
      // Saving opens the reading view (ADR-0015 §3, reading first), and puts focus on its notice; the next Tab goes on
      // from there.
      await page.waitForURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`));
      sourceId = new URL(page.url()).pathname.split('/')[2]!;
      await expectFocus(page, '#page-notice[data-notice="created-read"]', 'the notice "Saved. Select a passage to mark a decision."');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    });

    await test.step('in the reading view, Tab reaches the text', async () => {
      await tabTo(page, '#reading-text');
      await expectFocus(page, '#reading-text', 'the text');
      await expect(page.locator('#reading-text')).toHaveAttribute('aria-describedby', 'mark-by-keyboard');
    });

    await test.step('the arrow keys choose words in the text; Escape lets go; Shift+End selects to the end of the line', async () => {
      await page.keyboard.press('ArrowRight');
      expect(await selected(page), 'the first key chooses the first word in view').toBe('Notes');
      const bar = page.getByTestId('select-to-mark');
      await expect(bar).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await selected(page)).toBe('');
      await expect(bar).toHaveCount(0);
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      expect(await selected(page), 'Right moves to the next word').toBe(run);
      await page.keyboard.press('Home');
      expect(await selected(page), 'Home moves to the start of the line').toBe('Notes');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      expect(await selected(page), 'Down moves to the nearest word two lines below').toBe('We');
      await page.keyboard.press('Shift+End');
      await page.keyboard.press('Shift+ArrowLeft');
      expect(await selected(page), 'Shift+Left takes the last word back').toBe('We keep it at');
      await page.keyboard.press('Shift+ArrowRight');
      expect(await selected(page)).toBe(passage);
      await expect(bar).toBeVisible();
      await expectFocus(page, '#reading-text', 'the text, words chosen');
    });

    await test.step('Tab reaches the bar; Shift+Tab goes back to the text; Enter on "Decision" opens "Mark this passage"', async () => {
      const kind = (code: string) => `[data-testid="select-to-mark"] a[data-kind="${code}"]`;
      await page.keyboard.press('Tab');
      await expectFocus(page, kind('fact'), 'the bar\'s first choice');
      await page.keyboard.press('Shift+Tab');
      await expectFocus(page, '#reading-text', 'back to the text');
      expect(await selected(page), 'the words stay chosen').toBe(passage);
      await page.keyboard.press('Tab');
      await tabTo(page, kind('decision'), { max: 5 });
      await expectFocus(page, kind('decision'), 'Decision in the bar');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/sources/${sourceId}/read\\?select=\\d+-\\d+&kind=decision#new-mark$`));
      await expect(page.getByTestId('new-mark').locator('blockquote')).toHaveText(passage);
      // The address leads to the card: the next Tab is its first field.
      await tabTo(page, '#new-mark-kind', { max: 3 });
      await expectFocus(page, '#new-mark-kind', 'It is a');
      await expect(page.locator('#new-mark-kind')).toHaveValue('decision');
    });

    await test.step('a short title typed over the suggested one, "Me" chosen with the arrow keys, Enter on "Save for review"', async () => {
      await page.keyboard.press('Tab');
      await expectFocus(page, '#new-mark-title-input', 'Short title');
      await expect(page.locator('#new-mark-title-input')).toHaveValue(passage);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(recordTitle);
      await page.keyboard.press('Tab');
      await expectFocus(page, '#new-mark-who', 'Who said it');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await expect(page.locator('#new-mark-who')).toHaveValue('owner');
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="new-mark-form"] button[type="submit"]', 'Save for review');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/sources/${sourceId}/read\\?mark=${ID}&notice=marked#mark-${ID}$`));
      // The outcome is said in the mark's card, which takes focus: the next Tab is what can be done next.
      await expectFocus(page, '[data-testid="mark-card"] #page-notice[data-notice="marked"]', 'the notice in the card');
      await expect(page.getByTestId('mark-card').getByRole('heading', { level: 2 })).toHaveText(recordTitle);
      recordId = ((await page.getByTestId('mark-open-record').getAttribute('href')) ?? '').split('/').pop()!;
      expect(recordId).toMatch(new RegExp(`^${ID}$`));
    });

    await test.step('Tab past "Does it replace an earlier decision?" to "Confirm" and its note, Enter confirms it, still in the card', async () => {
      // The browser suite shares one database. When other decisions count as decided, the card first asks whether this
      // one replaces one of them (components/ReplaceChoice.tsx), and the plain Confirm after it answers "it replaces
      // nothing"; the notice then asks once more, with "Choose which" (confirmed-others).
      const asked = (await page.getByTestId('mark-replace').count()) > 0;
      const confirm = '[data-testid="mark-confirm"] button[type="submit"]';
      await page.keyboard.press('Tab');
      if (asked) {
        await expectFocus(
          page,
          '[data-testid="mark-replace"] :is(input[type="search"], input[type="radio"])',
          'the first choice of "Does it replace an earlier decision?"',
        );
        await tabTo(page, confirm, { max: 40 });
      }
      await expectFocus(page, confirm, 'Confirm');
      // The note is folded under Confirm ("Add a note"): Enter opens it, then back to Confirm.
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="mark-confirm"] summary', 'Add a note');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await expectFocus(page, '#mark-confirm-note', 'the note');
      await page.keyboard.type('Checked by keyboard.');
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Shift+Tab');
      await expectFocus(page, confirm, 'Confirm');
      await page.keyboard.press('Enter');
      const notice = asked ? 'confirmed-others' : 'confirmed';
      await page.waitForURL(new RegExp(`/sources/${sourceId}/read\\?mark=${ID}&notice=${notice}#mark-${ID}$`));
      await expectFocus(page, `[data-testid="mark-card"] #page-notice[data-notice="${notice}"]`, 'the notice "Confirmed"');
      await expect(page.getByTestId('mark-state')).toHaveAttribute('data-code', 'confirmed');
      await expect(page.getByTestId('mark-confirmed-by')).not.toHaveText('Not confirmed yet');
    });

    await test.step('Escape closes the card; the menu leads to the current picture, and Enter on the decision opens its page', async () => {
      await page.keyboard.press('Escape');
      await page.waitForURL(new RegExp(`/sources/${sourceId}/read$`));
      await expect(page.getByTestId('mark-card')).toHaveCount(0);
      await tabToMenuLink(page, '/picture', 'The current picture in the menu');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/picture$/);
      const decision = `[data-testid="picture-decided"] a[href="/records/${recordId}"]`;
      await tabTo(page, decision);
      await expectFocus(page, decision, 'the decision in the picture');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/records/${recordId}$`));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(recordTitle);
      await expect(page.getByTestId('review-state').first()).toHaveAttribute('data-code', 'confirmed');
    });

    await test.step('Files and folders: a new project and a folder in it, each from its closed tool with Enter or Space', async () => {
      await tabToMenuLink(page, '/files', 'All files and folders in the menu');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/files$/);
      await openTreeOnPhone(page);
      await tabTo(page, '[data-testid="new-project"] > summary');
      await expectFocus(page, '[data-testid="new-project"] > summary', 'New project');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('new-project')).toHaveAttribute('open', '');
      await page.keyboard.press('Tab');
      await expectFocus(page, '#new-project-name', 'the project\'s name');
      await page.keyboard.type(project);
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/files\\?project=${ID}&notice=project-created$`));
      await expectFocus(page, '#page-notice[data-notice="project-created"]', 'the notice "Project created"');
      await expect(page.getByTestId('files-place-title')).toHaveText(project);

      // New folder sits in the place's menu, "This project": Enter opens it, and Tab goes on to New folder.
      await tabTo(page, '[data-testid="files-place-menu"] > summary');
      await expectFocus(page, '[data-testid="files-place-menu"] > summary', 'This project');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('files-place-menu')).toHaveAttribute('open', '');
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="new-folder"] > summary', 'New folder');
      await page.keyboard.press('Space');
      await expect(page.getByTestId('new-folder')).toHaveAttribute('open', '');
      await page.keyboard.press('Tab');
      await expectFocus(page, '#new-folder-name', 'the folder\'s name');
      await page.keyboard.type(folder);
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/files\\?project=${ID}&folder=${ID}&notice=folder-created$`));
      folderId = new URL(page.url()).searchParams.get('folder')!;
      await expectFocus(page, '#page-notice[data-notice="folder-created"]', 'the notice "Folder created"');
      await expect(page.getByTestId('files-place-title')).toHaveText(folder);
    });

    await test.step('Files and folders: the source, not in a folder yet, filed in the folder from its details', async () => {
      // Up to Files and folders by the crumbs, then the saved view (on a phone, in the tree's sheet).
      await tabTo(page, '[data-testid="files-crumbs"] a[href="/files"]', { back: true });
      await expectFocus(page, '[data-testid="files-crumbs"] a[href="/files"]', 'the crumb Files and folders');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/files$/);
      await openTreeOnPhone(page);
      await tabTo(page, 'a[data-testid="tree-view"][data-code="unfiled"]');
      await expectFocus(page, 'a[data-testid="tree-view"][data-code="unfiled"]', 'Not in a folder yet');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/files\?view=unfiled$/);
      const details = `a[data-testid="files-details-link"][aria-label="Details: ${title}"]`;
      await tabTo(page, details);
      await expectFocus(page, details, 'Details of the source');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/files\\?view=unfiled&item=${sourceId}#details$`));
      await tabTo(page, '#file-target', { max: 20 });
      await expectFocus(page, '#file-target', 'File it in');
      const target = page.locator('#file-target');
      for (let presses = 0; (await target.inputValue()) !== `folder:${folderId}`; presses++) {
        expect(presses, 'the arrow keys reach the new folder in "File it in"').toBeLessThan(500);
        await page.keyboard.press('ArrowDown');
      }
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="file-source"] input[name="home"]', 'Make that project its home');
      await page.keyboard.press('Space');
      await expect(page.locator('[data-testid="file-source"] input[name="home"]')).toBeChecked();
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="file-source"] button[type="submit"]', 'File it');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/files\\?view=unfiled&item=${sourceId}&notice=filed$`));
      await expectFocus(page, '#page-notice[data-notice="filed"]', 'the notice "Filed"');
      await expect(page.getByTestId('details-path')).toContainText(folder);
      await expect(page.getByTestId('home-tag')).toBeVisible();
    });

    await test.step('Export: the menu leads to Export; Enter on "Generate pack"; the new pack takes focus; Enter downloads it', async () => {
      // Export is under the person: in the side menu on a desktop, in the drawer on a tablet and a phone.
      await tabToMenuLink(page, '/export', 'Export in the menu');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/export$/);
      await tabTo(page, '[data-testid="export-form"] button[type="submit"]');
      await expectFocus(page, '[data-testid="export-form"] button[type="submit"]', 'Generate pack');
      await page.keyboard.press('Enter');
      await page.waitForURL(new RegExp(`/export\\?run=${ID}$`));
      await expectFocus(page, '#pack-generated', 'the new pack');
      await expect(page.getByTestId('manifest-included')).toContainText(title);
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="download-markdown"]', 'Download Markdown');
      await page.keyboard.press('Tab');
      await expectFocus(page, '[data-testid="download-json"]', 'Download JSON');
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
      const pack = JSON.parse(readFileSync((await download.path())!, 'utf8')) as {
        records: Array<{ id: string; title: string; evidence: Array<{ sourceId: string; revisionId: string; startChar: number; endChar: number; excerptSha256: string }> }>;
      };
      // The citation resolves: the passage chosen with the arrow keys, by its hash in the revision as saved.
      const record = pack.records.find(r => r.id === recordId);
      expect(record?.title, 'the confirmed decision is in the pack').toBe(recordTitle);
      const evidence = record!.evidence[0]!;
      expect(evidence.sourceId).toBe(sourceId);
      const api = `http://127.0.0.1:${Number(process.env.SMOKE_API_PORT ?? 3001)}`;
      const revision = (await (await page.request.get(`${api}/v1/sources/${sourceId}/revisions/${evidence.revisionId}`)).json()) as { contentText: string };
      const quoted = revision.contentText.slice(evidence.startChar, evidence.endChar);
      expect(quoted).toBe(passage);
      expect(sha(quoted), 'the excerpt hash in the pack matches the passage').toBe(evidence.excerptSha256);
    });
  });
}

// WCAG 2.4.11 where the reading view's card for a mark is a side sheet: on a tablet, and on a phone turned sideways.
// With a mark open, Tab from the top of the page to the card, then Shift+Tab back to the top: at every stop on the
// way (the breadcrumb, "Details", Search and the counts among them) focus shows a ring and is not under the sheet.
// The sheet takes its own room beside the text instead of lying over the page.
const SHEET_SIZES = [
  { name: 'phone turned sideways', viewport: { width: 568, height: 320 } },
  { name: 'tablet', viewport: { width: 768, height: 1024 } },
];
/** The links at the top of the reading view, and the way to search (the top bar or the rail). */
const header = (sourceId: string): Record<string, string> => ({
  crumb: '[data-testid="reader-crumbs"] a',
  details: `[data-testid="reader-details-open"][href^="/sources/${sourceId}/read?"]`,
  // In the phone's top bar; on a tablet, the rail's magnifier (there is no bar over the page there, the New look).
  search: '[data-testid="header-search"], .menu:not(:popover-open) .menu-search-go',
  counts: '[data-testid="reader-counts"] a',
});

for (const size of SHEET_SIZES) {
  test(`with a mark open beside the text, nothing Tab reaches is under its sheet (${size.name})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size.viewport);
    const seed = await screenSeed();
    await page.goto(`/sources/${seed.sourceId}/read?mark=${seed.decisionEvidenceId}`);
    await expect(page.getByTestId('mark-card')).toBeVisible();
    for (const back of [false, true]) {
      const way = back ? 'Shift+Tab' : 'Tab';
      const reached = new Set<string>();
      for (let presses = 1; ; presses++) {
        expect(presses, `${way} gets to the ${back ? 'top' : 'card'} within 150 presses`).toBeLessThanOrEqual(150);
        await page.keyboard.press(way);
        const at = await page.evaluate(
          links => {
            const el = document.activeElement;
            if (!el || el === document.body) return null;
            return { inCard: !!el.closest('#mark-card'), top: el.matches('.skip-link'), header: Object.keys(links).filter(k => el.matches(links[k]!)) };
          },
          header(seed.sourceId),
        );
        if (!at) continue;
        // Going forward, the walk ends at the card; going back, from the card to the top of the page.
        if (!back && at.inCard && reached.size) break;
        if (at.inCard) continue;
        at.header.forEach(k => reached.add(k));
        await expectFocus(page, ':focus', `${way} with a mark open (${size.name}), stop ${presses}`);
        if (back && at.top) break;
      }
      expect([...reached].sort(), `${way} passes every link in the header (${size.name})`).toEqual(Object.keys(header(seed.sourceId)).sort());
    }
  });
}
