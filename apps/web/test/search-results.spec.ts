import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { request as apiRequest, type Locator, type Page } from '@playwright/test';
import { makePdf } from '../../../packages/contracts/test/files/pdf-fixtures';
import { bringInFile } from './files-api';
import { expectNoSeriousAxeFindings, expectSoundLayout, openScreen, SCREEN_SIZES, sizeOptions } from './screens';
import { expect, test } from './security-guard';
import { focusFaults, nameAndFieldFaults, spacingFaults, tabWalkFaults, targetFaults } from './wcag';

// The search results page of the New look (ADR-0023 §4 to §6), against the real built API and web app. `/search` is
// the results page of the menu's search field and of "Find only, no AI": one page, a plain GET form. This file has one
// test per thing the page did before the New look (ADR-0023 §5: no fold loses a function), and tests for what is new:
// the two groups, rows that lead with words, what the search covers, and what an empty, a fruitless and a failed
// search say to do next. The notice of a cut search is in search-cut.spec.ts, on an install with a small limit.

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** In every source and record below that a search must find. */
const word = `kilnfind${runId}`;
/** Only in the first version of a source that has a newer one. */
const oldWord = `kilnold${runId}`;
/** Only in a source that was deleted. */
const goneWord = `kilngone${runId}`;
/** In nothing. */
const noWord = `kilnnone${runId}`;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const QUOTED = 'We fire the kiln on Fridays.';

type Seed = {
  mainId: string; mainTitle: string; revisionId: string;
  neverSendTitle: string; archivedTitle: string; revisedTitle: string;
  decisionId: string; decisionTitle: string; decisionEvidenceId: string;
  waitingId: string; waitingTitle: string; rejectedId: string; rejectedTitle: string;
  projectId: string; folderId: string; place: string; speaker: string;
  projectName: string; shelfId: string; shelfName: string;
};
let seed: Seed;

test.beforeAll(async () => {
  const context = await apiRequest.newContext({ baseURL: api });
  try {
    const post = async (path: string, data: unknown) => {
      const response = await context.post(path, { data });
      expect(response.ok(), `${path}: ${response.status()} ${await response.text()}`).toBeTruthy();
      return (await response.json()) as { id: string; evidence?: Array<{ id: string }>; currentRevision?: { id: string } };
    };
    const mainTitle = `Kiln notes, with a title long enough to wrap on a phone ${runId}`;
    const content = ['Kiln notes', '', `Owner: ${QUOTED} That is the rule for ${word}.`, 'Assistant: Noted.', 'Owner: Every firing is written in the book.', ''].join('\n');
    const main = await post('/v1/sources', { title: mainTitle, kind: 'paste', content });
    const quote = (text: string) => [{ sourceId: main.id, startChar: content.indexOf(text), endChar: content.indexOf(text) + text.length }];
    const projectName = `Studio ${runId}`;
    const project = await post('/v1/projects', { name: projectName });
    const folder = await post('/v1/folders', { projectId: project.id, name: 'Firing' });
    // Found by its name alone, under "Jump to": no passage or record holds "shelf".
    const shelfName = `Kiln shelf ${runId}`;
    const shelf = await post('/v1/folders', { projectId: project.id, parentFolderId: folder.id, name: shelfName });
    await post('/v1/filing', { sourceIds: [main.id], folderId: folder.id, home: true });

    const decisionTitle = `The kiln is fired on Fridays (${word})`;
    const decision = await post('/v1/records', {
      kind: 'decision', title: decisionTitle, lifecycleStatus: 'decided', statedRole: 'owner', statementMode: 'quoted', evidence: quote(QUOTED),
    });
    await post(`/v1/records/${decision.id}/confirm`, {});
    // Found by its text alone: its title does not hold the word. Said by someone with a long name.
    const speaker = `Harbour pottery suppliers, the weekend desk ${runId}`;
    const actor = await post('/v1/actors', { kind: 'person', displayName: speaker });
    const waitingTitle = `Every firing is written in the book (${runId})`;
    const waiting = await post('/v1/records', {
      kind: 'requirement', title: waitingTitle, body: `Asked for while talking about ${word}.`, statedByActorId: actor.id,
      statedRole: 'third_party', statementMode: 'quoted', evidence: quote('Every firing is written in the book.'),
    });
    const rejectedTitle = `The kiln is fired every day (${word})`;
    const rejected = await post('/v1/records', { kind: 'fact', title: rejectedTitle, statedRole: 'third_party', statementMode: 'paraphrased', evidence: quote('Noted.') });
    await post(`/v1/records/${rejected.id}/reject`, { reason: 'Not what was said.' });

    const neverSendTitle = `Glaze recipe, kept private ${runId}`;
    await post('/v1/sources', { title: neverSendTitle, kind: 'paste', content: `The glaze recipe stays with us (${word}).\n`, aiAllowed: false });
    const archivedTitle = `Old price list ${runId}`;
    const archived = await post('/v1/sources', { title: archivedTitle, kind: 'paste', content: `Last year a class cost less (${word}).\n` });
    const archiving = await context.patch(`/v1/sources/${archived.id}`, { data: { archived: true } });
    expect(archiving.ok(), `archiving: ${archiving.status()} ${await archiving.text()}`).toBeTruthy();
    const revisedTitle = `Opening hours ${runId}`;
    const revised = await post('/v1/sources', { title: revisedTitle, kind: 'paste', content: `We open at nine (${oldWord}).\n` });
    await post(`/v1/sources/${revised.id}/revisions`, { content: `We open at ten (${word}).\n` });
    const gone = await post('/v1/sources', { title: `Thrown away ${runId}`, kind: 'paste', content: `A note nobody needs (${goneWord}).\n` });
    const deleting = await context.delete(`/v1/sources/${gone.id}`, { data: {} });
    expect(deleting.status(), `deleting: ${await deleting.text()}`).toBe(204);

    const { currentRevision } = (await (await context.get(`/v1/sources/${main.id}`)).json()) as { currentRevision: { id: string } };
    seed = {
      mainId: main.id, mainTitle, revisionId: currentRevision.id, neverSendTitle, archivedTitle, revisedTitle,
      decisionId: decision.id, decisionTitle, decisionEvidenceId: decision.evidence![0]!.id,
      waitingId: waiting.id, waitingTitle, rejectedId: rejected.id, rejectedTitle,
      projectId: project.id, folderId: folder.id, place: `${projectName} › Firing`, speaker,
      projectName, shelfId: shelf.id, shelfName,
    };
  } finally {
    await context.dispose();
  }
});

const results = (q: string) => `/search?q=${encodeURIComponent(q)}`;
/** A day as the rows write it: "14 Dec 2026". */
const DAY = '\\d{1,2} [A-Z][a-z]{2} \\d{4}';

/** What a row opens with: its first text with a letter or a digit, and whether that sits in a tag or a coded value. */
function leads(rows: Locator): Promise<Array<{ text: string; inTag: boolean }>> {
  return rows.evaluateAll(elements =>
    elements.map(row => {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        let inTag = false;
        for (let at = node.parentElement; at && at !== row; at = at.parentElement) if (at.matches('.tag, [data-code]')) inTag = true;
        return { text, inTag };
      }
      return { text: '', inTag: false };
    }),
  );
}

// ----- what the page did before, each still there ------------------------------------------------------------------

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('kept: the page at /search, its title and heading, and a plain GET form that loads the results with the words repeated in the field', async ({ page }) => {
    await page.goto('/search');
    await expect(page).toHaveTitle('Search results · POII');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Search results');
    const form = page.getByRole('search', { name: 'Search sources and records' });
    await expect(form).toHaveAttribute('method', 'get');
    const field = form.getByRole('searchbox', { name: 'Search' });
    await expect(field).toHaveAttribute('name', 'q');
    await expect(field).toHaveAttribute('maxlength', '500');
    // The hint in the field is short enough to fit a phone with the text size doubled; the line under the field
    // says the rest (a phrase in quotation marks, a minus sign to leave something out).
    await expect(field).toHaveAttribute('placeholder', 'Words or "a phrase"');
    await expect(field).toHaveAttribute('aria-describedby', 'q-help');
    await expect(page.locator('#q-help')).toContainText('a minus sign before a word');
    await page.locator('#q').fill(word);
    await form.getByRole('button', { name: 'Search' }).click();
    await page.waitForURL(url => url.pathname === '/search' && url.searchParams.get('q') === word);
    await expect(page.locator('#q')).toHaveValue(word);
    await expect(page.getByTestId('source-hit').filter({ hasText: seed.mainTitle })).toHaveCount(1);
    await expect(page.getByTestId('record-hit').filter({ hasText: seed.decisionTitle })).toHaveCount(1);
    // The page arrived whole: nothing waits for a script.
    await expect(page.locator('[hidden][id^="S:"]')).toHaveCount(0);
  });

  test('kept: with nothing typed nothing is searched; new: the page says what to do first', async ({ page }) => {
    for (const path of ['/search', '/search?q=', '/search?q=%20%20']) {
      await page.goto(path);
      const empty = page.getByTestId('search-empty');
      await expect(empty.getByRole('heading', { level: 2 })).toHaveText('Nothing searched yet');
      await expect(empty).toContainText('Type a word or two you remember from what was said, then choose Search.');
      await expect(empty.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files');
      await expect(empty.getByRole('link', { name: 'All records' })).toHaveAttribute('href', '/records');
      await expect(page.locator('#q')).toHaveValue('');
      for (const id of ['source-hits', 'record-hits', 'search-none', 'search-summary', 'problem', 'search-technical']) await expect(page.getByTestId(id)).toHaveCount(0);
      await expect(page.getByTestId('search-scope-in')).toContainText('Search looks in:');
    }
  });

  test('kept: a search that finds nothing says so with the words; new: it says what to try next', async ({ page }) => {
    await page.goto(results(noWord));
    const none = page.getByTestId('search-none');
    await expect(none.getByRole('heading', { level: 2 })).toHaveText(`Nothing found for “${noWord}”.`);
    await expect(none).toContainText('Try fewer words or another spelling');
    await expect(none.getByRole('link', { name: 'Files and folders' })).toHaveAttribute('href', '/files');
    await expect(none.getByRole('link', { name: 'All records' })).toHaveAttribute('href', '/records');
    await expect(page.locator('#q')).toHaveValue(noWord);
    for (const id of ['source-hits', 'record-hits', 'search-empty', 'search-summary', 'search-truncated', 'problem']) await expect(page.getByTestId(id)).toHaveCount(0);
  });

  test('kept: words longer than the API takes are cut to 500 characters, not refused', async ({ page }) => {
    await page.goto(results(`${noWord} ${'x'.repeat(600)}`));
    expect((await page.locator('#q').inputValue()).length).toBe(500);
    await expect(page.getByTestId('problem')).toHaveCount(0);
    await expect(page.getByTestId('search-none')).toBeVisible();
  });

  test('kept: a passage links to its source by title, says the line it opens at, and opens the Reader at the words found', async ({ page }) => {
    await page.goto(results(word));
    const row = page.getByTestId('source-hits').locator('> li').filter({ hasText: seed.mainTitle });
    await expect(row).toHaveCount(1);
    const link = row.getByTestId('source-hit');
    await expect(link).toHaveText(seed.mainTitle);
    expect(await link.getAttribute('href')).toMatch(new RegExp(`^/sources/${seed.mainId}/read\\?revision=${seed.revisionId}&start=\\d+&end=\\d+#span$`));
    await expect(row.getByTestId('passage-row-where')).toContainText('opens at line 3');
    await link.click();
    await page.waitForURL(url => url.pathname === `/sources/${seed.mainId}/read` && url.searchParams.has('start'));
    await expect(page.locator('mark#span')).toHaveText(word);
  });

  test('ADR-0025 §3: a passage of a PDF names the page it opens on, in the Reader’s words, and no line; a record quoting it names the page', async ({ page, request }) => {
    // A word of its own, so no other test of this file finds the PDF. Page 2 is a picture with no text: the page named
    // is the file's own page number, not the passage's order in the text POII read.
    test.setTimeout(120_000);
    const fileWord = `kilnfile${runId}`;
    // Its name holds neither the run's id nor the file's word: "Jump to" lists the newest four files whose names hold
    // the run's id, and those are the four this file's other tests expect.
    const title = `Kiln report ${Math.random().toString(36).slice(2, 10)}`;
    const job = await bringInFile(request, api, {
      title, fileName: 'kiln-report.pdf',
      bytes: makePdf({
        pages: [
          { lines: [`Invented kiln report ${runId}, page one.`, 'The kiln is cold on Mondays.'] },
          { picture: true },
          { lines: [`Invented kiln report ${runId}, page three.`, `The ${fileWord} firing is on Fridays.`] },
        ],
      }),
    });
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const fileId = (job.result as { sourceId: string }).sourceId;
    await page.goto(results(fileWord));
    const row = page.getByTestId('source-hits').locator('> li').filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('passage-row-where')).toHaveText(/(^|· )[Oo]pens on page 3$/);
    await expect(row.getByTestId('passage-row-where')).not.toContainText('line');
    // It opens the file in the Reader at the word found, as a passage of a text source does.
    const link = row.getByTestId('source-hit');
    expect(await link.getAttribute('href')).toMatch(new RegExp(`^/sources/${fileId}/read\\?revision=[0-9a-f-]{36}&start=\\d+&end=\\d+#span$`));

    // A record quoting the sentence on page 3: its row says where in the file the quote is, as its story does.
    const sentence = `The ${fileWord} firing is on Fridays.`;
    const reading = await (await request.get(`${api}/v1/sources/${fileId}/reading`)).json();
    const at = (reading.revision.contentText as string).indexOf(sentence);
    expect(at, 'the sentence is in the text POII read').toBeGreaterThan(-1);
    const made = await request.post(`${api}/v1/records`, {
      data: {
        kind: 'decision', title: `Firing on Fridays (${fileWord})`, statedRole: 'owner', statementMode: 'quoted',
        evidence: [{ sourceId: fileId, startChar: at, endChar: at + sentence.length, role: 'primary' }],
      },
    });
    expect(made.status(), await made.text()).toBe(201);
    const recordId = (await made.json()).id as string;
    await page.goto(results(fileWord));
    const recordRow = page.locator(`[data-testid="record-row"][data-record-id="${recordId}"]`);
    await expect(recordRow.getByTestId('record-row-quote')).toHaveText(sentence);
    await expect(recordRow.getByTestId('record-row-from')).toHaveText(`In “${title}”, page 3 · Read it where it was said`);
  });

  test('kept: a record links to its page by title and shows its kind and review state as words that keep their codes', async ({ page }) => {
    await page.goto(results(word));
    const list = page.getByTestId('record-hits');
    const expected = [
      { id: seed.decisionId, title: seed.decisionTitle, kind: ['decision', 'Decision'], state: ['confirmed', 'Confirmed'] },
      { id: seed.waitingId, title: seed.waitingTitle, kind: ['requirement', 'Requirement'], state: ['candidate', 'Awaiting review'] },
      { id: seed.rejectedId, title: seed.rejectedTitle, kind: ['fact', 'Fact'], state: ['rejected', 'Rejected'] },
    ];
    for (const record of expected) {
      const row = list.locator(`> li[data-record-id="${record.id}"]`);
      await expect(row.getByTestId('record-hit')).toHaveText(record.title);
      await expect(row.getByTestId('record-hit')).toHaveAttribute('href', `/records/${record.id}`);
      const kind = row.locator(`.tag[data-code="${record.kind[0]}"]`);
      await expect(kind).toContainText(record.kind[1]!);
      const state = row.locator(`.tag[data-code="${record.state[0]}"]`);
      await expect(state).toHaveText(record.state[1]!);
    }
    await list.locator(`> li[data-record-id="${seed.decisionId}"]`).getByTestId('record-hit').click();
    await page.waitForURL(new RegExp(`/records/${seed.decisionId}$`));
    await expect(page.getByTestId('record-title')).toHaveText(seed.decisionTitle);
  });

  test('kept: the words found are marked in each snippet and nothing else is; new: bold and underlined, never by colour alone; the yellow marker only in a passage', async ({ page }) => {
    await page.goto(results(word));
    const snippet = page.getByTestId('source-hits').locator('> li').filter({ hasText: seed.mainTitle }).locator('.headline');
    await expect(snippet).toContainText(QUOTED);
    const marks = page.locator('main [data-testid="source-hits"] mark, main [data-testid="record-hits"] mark');
    expect(await marks.count()).toBeGreaterThanOrEqual(6);
    for (const text of await marks.allTextContents()) expect(text.toLowerCase()).toBe(word);
    await expect(page.locator('.headline *:not(mark):not(span)')).toHaveCount(0);
    const look = await snippet.locator('mark').first().evaluate(mark => {
      const style = getComputedStyle(mark);
      return { weight: Number(style.fontWeight), line: style.textDecorationLine, background: style.backgroundColor, sameColour: style.color === getComputedStyle(mark.parentElement!).color };
    });
    expect(look.weight).toBeGreaterThanOrEqual(700);
    expect(look.line).toContain('underline');
    // A passage is a source quoted, so its words found also take the marker (ADR-0023 §3).
    const marker = await page.evaluate(() => {
      const probe = document.createElement('mark');
      document.body.append(probe);
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    });
    expect(look.background).toBe(marker);
    // A record's sentence is not a quote: its words are bold and underlined in the text's own colour, with no marker.
    const title = await page.getByTestId('record-hit').locator('mark').first().evaluate(mark => {
      const style = getComputedStyle(mark);
      return { weight: Number(style.fontWeight), line: style.textDecorationLine, background: style.backgroundColor, sameColour: style.color === getComputedStyle(mark.parentElement!).color };
    });
    expect(title.weight).toBeGreaterThanOrEqual(700);
    expect(title.line).toContain('underline');
    expect(title.background).toBe('rgba(0, 0, 0, 0)');
    expect(title.sameColour).toBe(true);
  });

  // ----- new with the New look -----------------------------------------------------------------------------------

  test('one sentence says what the page is for, and Search is its one main action', async ({ page }) => {
    for (const path of ['/search', results(word), results(noWord)]) {
      await page.goto(path);
      const purpose = page.getByTestId('page-purpose');
      await expect(purpose).toHaveCount(1);
      const text = ((await purpose.textContent()) ?? '').replace(/\s+/g, ' ').trim();
      expect(text).toMatch(/[.!?]$/);
      expect(text.split(/(?<=[.!?])\s+(?=[\p{Lu}“])/u), `one sentence: ${text}`).toHaveLength(1);
      await expect(page.locator('main a.button:not(.secondary), main button:not(.secondary):not(.danger)'), 'one main action').toHaveText(['Search']);
      await expect(page.getByTestId('main-action')).toHaveText('Search');
    }
  });

  test('results come in two groups, what was said and then records, with a line counting both', async ({ page }) => {
    await page.goto(results(word));
    await expect(page.locator('main h2')).toHaveText(['What was said (4)', 'Records (3)']);
    await expect(page.getByTestId('source-hits').locator('> li')).toHaveCount(4);
    await expect(page.getByTestId('record-hits').locator('> li')).toHaveCount(3);
    await expect(page.getByTestId('search-summary')).toHaveText(`7 results for “${word}”: 4 passages and 3 records.`);
    // A record is never listed among what was said, nor a passage among the records.
    await expect(page.getByTestId('source-hits').getByTestId('record-hit')).toHaveCount(0);
    await expect(page.getByTestId('record-hits').getByTestId('source-hit')).toHaveCount(0);
  });

  test('a passage leads with the words found, then its source and where that is filed; no id or code in the row', async ({ page }) => {
    await page.goto(results(word));
    const rows = page.getByTestId('source-hits').locator('> li');
    const found = await leads(rows);
    expect(found).toHaveLength(4);
    for (const lead of found) expect(lead.inTag, `a row opens with a tag: ${lead.text}`).toBe(false);
    const row = rows.filter({ hasText: seed.mainTitle });
    // Its first words are what was said, not its title.
    expect((await leads(row))[0]!.text).toContain('We fire the kiln on Fridays');
    const where = row.getByTestId('passage-row-where');
    // Where its source is filed, then the day of the version searched (the newest), then the line it opens at.
    await expect(where).toHaveText(new RegExp(`^${seed.place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · ${DAY} · opens at line 3$`));
    await expect(where.getByTestId('passage-row-project')).toHaveAttribute('href', `/files?project=${seed.projectId}&folder=${seed.folderId}`);
    await expect(where.getByTestId('passage-row-day')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    // A source in no project says so, in words.
    await expect(rows.filter({ hasText: seed.archivedTitle }).getByTestId('passage-row-where')).toHaveText(new RegExp(`^Not filed in a project · ${DAY} · opens at line 1$`));
    // "Never sent to AI" on the passage of a source marked so, and on no other.
    await expect(rows.filter({ hasText: seed.neverSendTitle }).locator('.tag[data-code="never_send_to_ai"]')).toHaveText('Never sent to AI');
    await expect(rows.locator('.tag[data-code="never_send_to_ai"]')).toHaveCount(1);
    for (const text of await rows.allInnerTexts()) expect(text).not.toMatch(UUID);
  });

  test('a record is shown as its sentence, with the quote it came from, the way back to where it was said, who said it, the project and the day', async ({ page }) => {
    await page.goto(results(word));
    const rows = page.getByTestId('record-hits').locator('> li');
    const found = await leads(rows);
    expect(found.map(lead => lead.text.replace(/\s+/g, ' '))).toEqual(expect.arrayContaining(['The kiln is fired on Fridays (', 'Every firing is written in the book (' + runId + ')']));
    for (const lead of found) expect(lead.inTag, `a row opens with a tag: ${lead.text}`).toBe(false);

    const decision = rows.and(page.locator(`[data-record-id="${seed.decisionId}"]`));
    // The word is marked in the sentence itself, and the snippet is not repeated under it.
    await expect(decision.getByTestId('record-hit').locator('mark')).toHaveText(word);
    await expect(decision.getByTestId('record-row-found')).toHaveCount(0);
    await expect(decision.getByTestId('record-row-quote')).toHaveText(QUOTED);
    await expect(decision.locator('[data-kind="decision"]')).toContainText(`In “${seed.mainTitle}”`);
    // A text source: its title alone, as always (ADR-0025 names a place only in a file that is not text).
    await expect(decision.getByTestId('record-row-from')).toHaveText(`In “${seed.mainTitle}” · Read it where it was said`);
    const read = decision.getByTestId('record-row-read');
    await expect(read).toHaveText('Read it where it was said');
    await expect(read).toHaveAttribute('aria-label', `Read it where it was said: ${seed.decisionTitle}`);
    await expect(read).toHaveAttribute('href', `/sources/${seed.mainId}/read?revision=${seed.revisionId}&mark=${seed.decisionEvidenceId}#mark-${seed.decisionEvidenceId}`);
    await expect(decision.getByTestId('record-row-where')).toHaveText(new RegExp(`^(Said by .+|Who said it was not recorded) · ${seed.place} · Saved on \\d{1,2} \\w{3} \\d{4}$`));
    await expect(decision.getByTestId('record-row-project')).toHaveAttribute('href', `/files?project=${seed.projectId}&folder=${seed.folderId}`);

    // Found by its text alone: the title is not marked, and the words found are shown under it.
    const waiting = rows.and(page.locator(`[data-record-id="${seed.waitingId}"]`));
    await expect(waiting.getByTestId('record-hit').locator('mark')).toHaveCount(0);
    await expect(waiting.getByTestId('record-row-found').locator('mark')).toHaveText(word);
    // The snippet opens with the title, which the row already leads with: only what it says beyond it is shown.
    await expect(waiting.getByTestId('record-row-found')).toHaveText(new RegExp(`^Asked for while talking about ${word}\\.?$`));
    await expect(waiting.getByTestId('record-row-quote')).toHaveText('Every firing is written in the book.');
    await expect(waiting.getByTestId('stated-by')).toHaveText(`Said by ${seed.speaker}`);
    for (const text of await rows.allInnerTexts()) expect(text).not.toMatch(UUID);

    await read.click();
    await page.waitForURL(url => url.pathname === `/sources/${seed.mainId}/read` && url.searchParams.get('mark') === seed.decisionEvidenceId);
    // The reading view arrives at the mark of this record: the address ends at it, and the words quoted are on the page.
    const mark = page.locator(`#mark-${seed.decisionEvidenceId}`);
    await expect(mark).toBeVisible();
    await expect(mark).toHaveAttribute('data-evidence', seed.decisionEvidenceId);
    await expect(page.locator('main')).toContainText(QUOTED);
  });

  test('the page says what was searched and what was left out, and each part of that is true of this search', async ({ page }) => {
    await page.goto(results(word));
    const scope = page.getByTestId('search-scope');
    await expect(scope.locator('.tag[data-code="without_ai"]')).toHaveText('Find only, no AI');
    // One quiet line that opens without JavaScript, so the results start on the first screen.
    const covers = page.getByTestId('search-covers');
    await expect(covers).not.toHaveAttribute('open');
    await covers.locator('summary').click();
    await expect(page.getByTestId('search-scope-in')).toBeVisible();
    await expect(scope).toContainText('This search runs inside POII: nothing is sent to an AI provider, and it costs nothing.');
    // The same question can be asked in a chat instead.
    await expect(scope.getByRole('link', { name: 'Ask this in a chat instead' })).toHaveAttribute('href', '/ask');
    await expect(page.getByTestId('search-scope-in')).toHaveText(
      'Searched: the newest version of every source, and every record. Records awaiting review and rejected records are included, and so are archived sources and sources marked “never send to AI”.',
    );
    await expect(page.getByTestId('search-scope-out')).toHaveText('Left out: deleted sources, and earlier versions of a source.');
    // Included: a source marked never send to AI, an archived source, and the newest version of a source.
    for (const title of [seed.neverSendTitle, seed.archivedTitle, seed.revisedTitle]) await expect(page.getByTestId('source-hit').filter({ hasText: title })).toHaveCount(1);
    // Included: a record awaiting review and a rejected record.
    await expect(page.locator(`[data-record-id="${seed.waitingId}"] .tag[data-code="candidate"]`)).toHaveCount(1);
    await expect(page.locator(`[data-record-id="${seed.rejectedId}"] .tag[data-code="rejected"]`)).toHaveCount(1);
    // Left out: a word that is only in an earlier version of a source, and a deleted source.
    for (const left of [oldWord, goneWord]) {
      await page.goto(results(left));
      await expect(page.getByTestId('search-none')).toBeVisible();
      await expect(page.getByTestId('source-hit')).toHaveCount(0);
    }
  });

  test('"Jump to" lists the projects, folders and files whose names hold the words, each a link to where it is', async ({ page }) => {
    await page.goto(results(runId));
    const jump = page.getByTestId('jump-hits');
    // First, before what was said and the records.
    await expect(page.locator('main h2').first()).toHaveText('Jump to (6)');
    const project = jump.locator('[data-jump="project"]');
    await expect(project.getByTestId('jump-hit')).toHaveText(seed.projectName);
    await expect(project.getByTestId('jump-hit')).toHaveAttribute('href', `/projects/${seed.projectId}`);
    await expect(project.getByTestId('jump-row-what')).toHaveText('Project');
    const folder = jump.locator('[data-jump="folder"]');
    await expect(folder.getByTestId('jump-hit')).toHaveText(seed.shelfName);
    await expect(folder.getByTestId('jump-hit')).toHaveAttribute('href', `/files?project=${seed.projectId}&folder=${seed.shelfId}`);
    await expect(folder.getByTestId('jump-row-what')).toHaveText(`Folder in ${seed.place}`);
    // At most four files: here the four sources of this run that are not deleted.
    const files = jump.locator('[data-jump="file"]');
    await expect(files).toHaveCount(4);
    const main = files.filter({ hasText: seed.mainTitle });
    await expect(main.getByTestId('jump-hit')).toHaveAttribute('href', `/sources/${seed.mainId}/read`);
    await expect(main.getByTestId('jump-row-what')).toHaveText(new RegExp(`^File · ${seed.place.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · ${DAY}$`));
    // The words are marked in each name, as in the other rows.
    for (const text of await jump.locator('mark').allTextContents()) expect(text).toBe(runId);
    await expect(jump.locator('mark')).toHaveCount(6);
    await folder.getByTestId('jump-hit').click();
    await page.waitForURL(url => url.pathname === '/files' && url.searchParams.get('folder') === seed.shelfId);
  });

  test('a name alone is found: no "Nothing found", and the line says no passage or record holds the words', async ({ page }) => {
    const q = `shelf ${runId}`;
    await page.goto(results(q));
    await expect(page.getByTestId('search-none')).toHaveCount(0);
    await expect(page.getByTestId('search-summary')).toHaveText(`No passage or record holds “${q}”, but the names below do.`);
    await expect(page.getByTestId('jump-row')).toHaveCount(1);
    await expect(page.getByTestId('jump-hit')).toHaveText(seed.shelfName);
    await expect(page.getByTestId('jump-hit').locator('mark')).toHaveText(['shelf', runId]);
    // The spaces round a marked word are drawn: the link holds plain text, not flex items, which drop them.
    expect(await page.getByTestId('jump-hit').evaluate(link => getComputedStyle(link).display)).not.toContain('flex');
    for (const id of ['source-hits', 'record-hits']) await expect(page.getByTestId(id)).toHaveCount(0);
    // A word after a minus sign leaves out the names that hold it.
    await page.goto(results(`${q} -kiln`));
    await expect(page.getByTestId('jump-row')).toHaveCount(0);
    await expect(page.getByTestId('search-none')).toBeVisible();
  });

  test('ids and codes are under a closed "Technical details", which opens without a script', async ({ page }) => {
    await page.goto(results(word));
    const technical = page.getByTestId('search-technical');
    await expect(technical).not.toHaveAttribute('open', '');
    await expect(technical.locator('summary')).toHaveText('Technical details');
    await expect(technical.locator('table')).toBeHidden();
    await technical.locator('summary').click();
    await expect(technical.locator('table')).toBeVisible();
    await expect(technical.locator('dl')).toContainText(word);
    const rows = technical.getByTestId('search-technical-row');
    await expect(rows).toHaveCount(7);
    const source = rows.filter({ hasText: seed.mainId });
    await expect(source).toContainText('source');
    await expect(source).toContainText(seed.revisionId);
    const record = rows.filter({ hasText: seed.waitingId });
    await expect(record).toContainText('record');
    await expect(record).toContainText('requirement');
    await expect(record).toContainText('candidate');
  });
});

// ----- an error ----------------------------------------------------------------------------------------------------

const webDir = join(__dirname, '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

test.describe('when the search fails', () => {
  test.use({ javaScriptEnabled: false });
  let web: ChildProcess | undefined;

  test.afterAll(async () => {
    const child = web;
    web = undefined;
    if (!child || child.exitCode !== null || child.pid === undefined) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
    await exited;
  });

  test('kept: a failed search says "Search failed." with the code; new: it says nothing was changed and what to do next', async ({ page }) => {
    test.setTimeout(120_000);
    // The same build, on a port of its own, pointed at an API address where nothing answers.
    const [webPort, deadPort] = [await freePort(), await freePort()];
    const webUrl = `http://127.0.0.1:${webPort}`;
    web = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(webPort)], {
      cwd: webDir, stdio: 'ignore',
      env: { ...process.env, PORT: String(webPort), HOSTNAME: '127.0.0.1', API_INTERNAL_URL: `http://127.0.0.1:${deadPort}`, WEB_BASE_URL: webUrl },
    });
    await expect.poll(() => fetch(`${webUrl}/search`).then(response => response.status, () => 0), { timeout: 60_000 }).toBe(200);

    await page.goto(`${webUrl}${results(word)}`);
    const failed = page.getByTestId('search-failed');
    const problem = failed.getByTestId('problem');
    await expect(problem).toContainText('Search failed.');
    await expect(problem).toHaveAttribute('data-code', 'api_unreachable');
    await expect(failed.getByTestId('search-failed-next')).toHaveText(
      'Search only reads, so nothing was changed. Choose Search again in a moment; if it keeps failing, give the code above to whoever looks after this POII.',
    );
    // The words stay in the field, so searching again is one press; and nothing claims a result or a search that ran.
    await expect(page.getByTestId('search-scope-in')).toContainText('Search looks in:');
    await expect(page.locator('#q')).toHaveValue(word);
    for (const id of ['source-hits', 'record-hits', 'search-none', 'search-empty', 'search-summary', 'search-technical']) await expect(page.getByTestId(id)).toHaveCount(0);
  });
});

// ----- every size, and accessibility -------------------------------------------------------------------------------

const STATES: Array<{ name: string; path: () => string }> = [
  { name: 'results in both groups', path: () => results(word) },
  { name: 'nothing typed', path: () => '/search' },
  { name: 'nothing found', path: () => results(noWord) },
  { name: 'names under Jump to', path: () => results(runId) },
];

async function expectOrder(page: Page, what: string) {
  const first = page.locator('[data-testid="jump-hits"], [data-testid="source-hits"], [data-testid="record-hits"]').first();
  if (!(await first.count())) return;
  const scope = (await page.getByTestId('search-scope').boundingBox())!;
  const list = (await first.boundingBox())!;
  // At every width what the search covers is a line above the results, in the same column (the New look).
  expect(scope.y + scope.height, `${what}: what the search covers is above the results`).toBeLessThanOrEqual(list.y);
  expect(Math.abs(scope.x - list.x), `${what}: in the same column as the results`).toBeLessThanOrEqual(1);
}

for (const size of SCREEN_SIZES) {
  test.describe(size.name, () => {
    test.use(sizeOptions(size));

    test(`the search page lays out at ${size.name}: results, nothing typed and nothing found`, async ({ page }) => {
      test.setTimeout(120_000);
      for (const state of STATES) {
        const what = `Search, ${state.name}, at ${size.name}`;
        await openScreen(page, state.path(), what);
        await expectSoundLayout(page, what);
        await expectOrder(page, what);
        expect.soft((await focusFaults(page)).faults, `${what}: focus shown and not hidden (2.4.7, 2.4.11)`).toEqual([]);
        expect.soft((await targetFaults(page)).faults, `${what}: target size (2.5.8)`).toEqual([]);
        // The field and its button are full-size controls on every device (ADR-0023 §3: at least 44 px tall).
        for (const control of [page.locator('#q'), page.getByTestId('main-action')]) {
          expect.soft((await control.boundingBox())!.height, `${what}: a control at least 44 px tall`).toBeGreaterThanOrEqual(44);
        }
      }
      // With "Technical details" open, its table scrolls inside its own box and the page does not scroll sideways.
      await openScreen(page, results(word));
      await page.getByTestId('search-technical').locator('summary').click();
      await expectSoundLayout(page, `Search, technical details open, at ${size.name}`);
    });
  });
}

const SHAPES = [
  { name: 'desktop, light', options: { viewport: { width: 1280, height: 800 }, colorScheme: 'light' as const } },
  { name: 'desktop, dark', options: { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' as const } },
  { name: 'phone, light', options: { viewport: { width: 390, height: 844 }, colorScheme: 'light' as const, hasTouch: true, isMobile: true } },
  { name: 'phone, dark', options: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' as const, hasTouch: true, isMobile: true } },
];

for (const shape of SHAPES) {
  test.describe(shape.name, () => {
    test.use(shape.options);

    test(`axe and WCAG 2.2 beyond axe: the search page with results, nothing typed, nothing found and technical details open (${shape.name})`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      for (const state of STATES) {
        const what = `Search, ${state.name} (${shape.name})`;
        await openScreen(page, state.path());
        await expectNoSeriousAxeFindings(page, what, testInfo);
        expect.soft((await nameAndFieldFaults(page)).faults, `${what}: names, ids and fields (2.4.4, 2.5.3, 1.4.11, 1.3.1, 4.1.2)`).toEqual([]);
        expect.soft((await tabWalkFaults(page)).faults, `${what}: Tab round the page (2.1.1, 2.1.2, 3.2.1)`).toEqual([]);
        expect.soft((await spacingFaults(page)).faults, `${what}: text spacing (1.4.12)`).toEqual([]);
      }
      await openScreen(page, results(word));
      await page.getByTestId('search-technical').locator('summary').click();
      await expectNoSeriousAxeFindings(page, `Search, technical details open (${shape.name})`, testInfo);
    });
  });
}
