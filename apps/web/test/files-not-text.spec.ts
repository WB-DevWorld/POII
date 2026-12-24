import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Browser, Locator, Page } from '@playwright/test';
import type { FileBroughtIn, ReadingView } from '@poii/contracts';
import { makePdf, NOT_READ } from '../../../packages/contracts/test/files/pdf-fixtures';
import { bringInFile, READ_WAIT, tenPagePdf } from './files-api';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// ADR-0025 §12 tests 1, 2, 3 and 15, on the screens (PR 5): a PDF brought in through "Add a source", with and without
// JavaScript, read in the Reader page by page; a passage picked on a page and saved as a mark says "page N"; the
// original downloaded is the upload, byte for byte; a scanned PDF says it was not read and how it can be found; a new
// version of a file is a file; and none of it needs JavaScript. Against the real built API, its reading child and the
// web app. Every PDF is made by the API tests' own fixture writer (packages/contracts/test/files/pdf-fixtures.ts) from words
// written for these tests: no real document is used.
test.describe.configure({ timeout: 180_000 });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ID = '[0-9a-f-]{36}';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function withoutScripts(browser: Browser, baseURL: string | undefined, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

/**
 * Without JavaScript the page that waits on the job offers "Check again" until the file is read; then it opens the
 * Reader. Returns the source's id.
 */
async function waitForReader(page: Page): Promise<string> {
  const deadline = Date.now() + READ_WAIT.timeout;
  for (;;) {
    const read = new RegExp(`/sources/(${ID})/read`).exec(page.url());
    if (read) return read[1]!;
    expect(page.url(), 'the page that waits on the job').toMatch(new RegExp(`/sources/new/file/${ID}`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Reading the file');
    await expect(page.getByTestId('job-watcher')).toContainText('Reading the file');
    if (Date.now() > deadline) throw new Error(`The file was not read within ${READ_WAIT.timeout} ms`);
    await page.waitForTimeout(1000);
    await page.getByRole('link', { name: 'Check again' }).first().click();
  }
}

test('without JavaScript: a PDF is brought in, read page by page, a passage on a page is marked as "page N", and the original downloads byte for byte', async ({
  page: withScripts,
  browser,
  baseURL,
  request,
}, testInfo) => {
  const bytes = tenPagePdf(runId);
  const title = `Depot plan ${runId}`;
  let read = '';
  await withoutScripts(browser, baseURL, async page => {
    await page.goto('/sources/new');
    await page.getByLabel('Title').fill(title);
    await page.locator('#src-file').setInputFiles({ name: 'depot-plan.pdf', mimeType: 'application/pdf', buffer: bytes });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();

    // The form posts the file whole; the page then waits on the job, in words, with "Check again".
    await expect(page).toHaveURL(new RegExp(`/sources/(new/file/${ID}|${ID}/read)`), READ_WAIT);
    const sourceId = await waitForReader(page);
    await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/read\\?notice=file-read-in-part$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

    // The state: a tag with its word, and what it means, naming the two pages with no text.
    const state = page.getByTestId('file-state');
    await expect(state).toHaveAttribute('data-state', 'read_in_part');
    await expect(page.getByTestId('file-state-tag')).toHaveText('Read in part');
    await expect(page.getByTestId('file-state-tag')).toHaveAttribute('data-code', 'read_in_part');
    await expect(state.getByTestId('file-state-sentence')).toHaveText([
      'Pages 3 and 7 hold no text (they may be pictures or blank). POII kept them but did not read them. Nothing on those pages can be found by search or quoted.',
      'The rest is the text POII read from the file, page by page. The layout, pictures and formatting are in the original.',
    ]);
    await expect(state.getByTestId('file-download')).toHaveText(/^Download the original \(PDF, [\d.]+ KB\)$/);

    // The text read from it, part by part, under each page's heading; a page with no text says so in its place.
    await expect(page.getByTestId('file-part-heading')).toHaveText(Array.from({ length: 10 }, (_, i) => `Page ${i + 1} of 10`));
    const third = page.locator('[data-testid="file-part"][data-part-number="3"]');
    await expect(third).toHaveAttribute('data-part-state', 'no_text');
    await expect(third.getByTestId('file-part-no-text')).toHaveText(
      'This page holds no text (it may be a picture or blank). POII kept it but did not read it: nothing on it can be found by search or quoted.',
    );
    await expect(page.locator('[data-testid="file-part"][data-part-number="5"]')).toContainText(`Invented page 5 of the depot plan ${runId}.`);

    // A passage picked on page 5 (the address selecting it gives) says where it is, and so does the mark saved from it.
    const view = (await (await request.get(`${api}/v1/sources/${sourceId}/reading`)).json()) as ReadingView;
    expect(view.parts?.map(p => [p.number, p.state])).toEqual(Array.from({ length: 10 }, (_, i) => [i + 1, i === 2 || i === 6 ? 'no_text' : 'read']));
    const words = 'The depot opens at 04:00 on page 5.';
    const start = view.revision.contentText.indexOf(words);
    expect(start).toBeGreaterThan(0);
    await page.goto(`/sources/${sourceId}/read?select=${start}-${start + words.length}`);
    await expect(page.getByTestId('new-mark-place')).toHaveText('Where: page 5');
    await page.locator('#new-mark-title-input').fill(`Depot opens at four ${runId}`);
    await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/read\\?(.+&)?mark=${ID}&notice=marked`), READ_WAIT);
    await expect(page.getByTestId('mark-place')).toHaveText('page 5');

    // A link to the same characters opens them highlighted on page 5, and says so.
    await page.goto(`/sources/${sourceId}/read?start=${start}&end=${start + words.length}`);
    await expect(page.getByTestId('passage-notice')).toContainText('The passage this link points to is highlighted on page 5:');
    await expect(page.locator('[data-testid="file-part"][data-part-number="5"] [data-passage]').first()).toBeVisible();

    // The details panel: the original held, its name and size, its SHA-256 and what read it.
    await page.goto(`/sources/${sourceId}/read?details=1`);
    await expect(page.getByTestId('details-original')).toContainText('PDF');
    await expect(page.getByTestId('details-original')).toContainText('brought in as “depot-plan.pdf”');
    await expect(page.getByTestId('details-original-sha')).toHaveText(sha256(bytes));
    await expect(page.getByTestId('details-original-size')).toHaveText(`${bytes.length} bytes`);
    await expect(page.getByTestId('details-extractor')).toContainText(' version ');
    read = `/sources/${sourceId}/read?details=1`;

    // The original, through the web app, is the upload byte for byte: an attachment the browser never draws.
    const href = await page.getByTestId('file-state').getByTestId('file-download').getAttribute('href');
    expect(href).toBe(`/sources/${sourceId}/original?revision=${view.revision.id}`);
    const got = await page.request.get(href!);
    expect(got.status()).toBe(200);
    const body = await got.body();
    expect(body.length).toBe(bytes.length);
    expect(sha256(body)).toBe(sha256(bytes));
    expect(got.headers()['x-poii-sha256']).toBe(sha256(bytes));
    expect(got.headers()['content-disposition']).toMatch(/^attachment;/);
    expect(got.headers()['x-content-type-options']).toBe('nosniff');
    expect(got.headers()['cache-control']).toContain('no-store');
  });
  // axe runs in the page, so it needs JavaScript: the same Reader, opened again with it.
  await withScripts.goto(read);
  await expect(withScripts.getByTestId('file-part-heading')).toHaveCount(10);
  await expectNoSeriousAxeFindings(withScripts, 'the Reader of a PDF read in part, details open', testInfo);
});

test('with JavaScript: the PDF goes up in parts, the page waits by itself, and the downloaded original is the upload', async ({ page }, testInfo) => {
  const bytes = makePdf({ pages: [{ lines: [`An invented note ${runId}.`, 'Its first page.'] }, { lines: ['Its second page.'] }] });
  await page.goto('/sources/new');
  await page.getByLabel('Title').fill(`Two-page note ${runId}`);
  await page.locator('#src-file').setInputFiles({ name: 'note.pdf', mimeType: 'application/pdf', buffer: bytes });
  await page.getByRole('button', { name: 'Save source', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=file-read$`), READ_WAIT);
  await expect(page.getByTestId('file-state-tag')).toHaveText('Read');
  await expect(page.getByTestId('file-state-sentence')).toHaveText([
    'This is the text POII read from the file, page by page. The layout, pictures and formatting are in the original.',
  ]);
  await expect(page.getByTestId('file-part-heading')).toHaveText(['Page 1 of 2', 'Page 2 of 2']);
  await expectNoSeriousAxeFindings(page, 'the Reader of a PDF read whole', testInfo);

  const download = page.waitForEvent('download');
  await page.getByTestId('file-state').getByTestId('file-download').click();
  const saved = await (await download).path();
  expect(sha256(readFileSync(saved))).toBe(sha256(bytes));
  expect((await download).suggestedFilename()).toBe('note.pdf');
});

test("from a project's page a PDF is filed in that project once it is read, without JavaScript and with it", async ({ page, browser, baseURL, request }) => {
  const made = await request.post(`${api}/v1/projects`, { data: { name: `Harbour office ${runId}` } });
  expect(made.ok(), `project: ${made.status()} ${await made.text()}`).toBe(true);
  const project = (await made.json()) as { id: string };
  const listed = (p: Page, sourceId: string) => p.locator(`[data-testid="project-source"][data-source="${sourceId}"]`);
  const pdf = (words: string) => makePdf({ pages: [{ lines: [`${words} (${runId}).`, 'An invented page filed from a project.'] }] });

  // Without JavaScript the form posts the file whole; the job files it once read, and the Reader opens as for any file.
  let first = '';
  await withoutScripts(browser, baseURL, async p => {
    await p.goto(`/sources/new?project=${project.id}`);
    await expect(p.getByTestId('new-source-project')).toHaveText(
      `What you add is filed in the project Harbour office ${runId}: pasted text or a text file when you save it, a PDF, an office file or a picture once POII has read it.`,
    );
    await p.getByLabel('Title').fill(`Berth plan ${runId}`);
    await p.locator('#src-file').setInputFiles({ name: 'berth-plan.pdf', mimeType: 'application/pdf', buffer: pdf('Berth four takes the ferry') });
    await p.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(p).toHaveURL(new RegExp(`/sources/(new/file/${ID}|${ID}/read)`), READ_WAIT);
    first = await waitForReader(p);
    await expect(p).toHaveURL(new RegExp(`/sources/${first}/read\\?notice=file-read$`));
    await p.goto(`/projects/${project.id}`);
    await expect(listed(p, first)).toContainText(`Berth plan ${runId}`);
  });

  // With JavaScript the file goes up in parts and the job is started by the field: filed the same way.
  await page.goto(`/sources/new?project=${project.id}`);
  await page.getByLabel('Title').fill(`Tide table ${runId}`);
  await page.locator('#src-file').setInputFiles({ name: 'tide-table.pdf', mimeType: 'application/pdf', buffer: pdf('High water at noon') });
  await page.getByRole('button', { name: 'Save source', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=file-read$`), READ_WAIT);
  const second = new RegExp(`/sources/(${ID})/read`).exec(page.url())![1]!;
  await page.goto(`/projects/${project.id}`);
  await expect(listed(page, second)).toContainText(`Tide table ${runId}`);
  await expect(listed(page, first)).toContainText(`Berth plan ${runId}`);
  await expect(page.getByTestId('project-files-count')).toHaveText('2');
});

test('a scanned PDF says it was not read and how it can be found; its original downloads; a new version of it must be a file', async ({
  page,
  browser,
  baseURL,
  request,
}, testInfo) => {
  // Two pages that are only pictures, as NOT_READ['scanned'] is, with this run's id in its document information, so
  // that a second run against the same database brings in a new file rather than finding this one again.
  expect(NOT_READ['scanned']!.reason).toBe('no_text');
  const bytes = makePdf({ pages: [{ picture: true }, { picture: true }], info: { Title: `Scanned minutes ${runId}` } });
  const job = await bringInFile(request, api, { bytes, fileName: 'scanned-minutes.pdf', title: `Scanned minutes ${runId}` });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const brought = job.result as unknown as FileBroughtIn;
  expect(brought.reading).toEqual({ state: 'not_read', reason: 'no_text' });
  const view = (await (await request.get(`${api}/v1/sources/${brought.sourceId}/reading`)).json()) as ReadingView;
  expect(view.revision.contentText).toBe('');

  const check = async (on: Page) => {
    await on.goto(`/sources/${brought.sourceId}/read`);
    await expect(on.getByTestId('file-state')).toHaveAttribute('data-reason', 'no_text');
    await expect(on.getByTestId('file-state-tag')).toHaveText('Not read: no text in it');
    await expect(on.getByTestId('file-state-sentence')).toHaveText([
      'This file is made of pictures of pages. POII kept it unchanged but did not read it: it does not read text from pictures yet. It cannot be found by its words or quoted. Download the original to read it.',
    ]);
    // Its pages are named, with no text on either.
    await expect(on.getByTestId('file-part-heading')).toHaveText(['Pages 1 to 2 of 2']);
    await expect(on.getByTestId('file-part-no-text')).toHaveCount(1);
    const got = await on.request.get(`/sources/${brought.sourceId}/original`);
    expect(got.status()).toBe(200);
    expect(sha256(await got.body())).toBe(sha256(bytes));
  };
  await check(page);
  await expectNoSeriousAxeFindings(page, 'the Reader of a scanned PDF', testInfo);

  // It is found by browsing, with its state in a word.
  await page.goto('/files?view=unfiled');
  await expect(page.locator(`[data-testid="files-row"][data-source="${brought.sourceId}"]`).getByTestId('files-row-reading')).toHaveText('Not read');

  await withoutScripts(browser, baseURL, async plain => {
    await check(plain);
    // The panel's Details say the same in a word, and its new version is a file: text is refused, in words.
    await plain.goto(`/sources/${brought.sourceId}/read?panel=details`);
    await expect(plain.getByTestId('details-file-state')).toHaveText('Not read: no text in it');
    await expect(plain.getByTestId('details-file').getByTestId('file-download')).toHaveAttribute(
      'href',
      `/sources/${brought.sourceId}/original?revision=${brought.revisionId}`,
    );
    await plain.getByTestId('details-versions-fold').locator('> summary').click();
    await plain.getByTestId('details-add-version').locator('> summary').click();
    const form = plain.getByRole('form', { name: 'Add revision' });
    await form.getByLabel('Note').fill('Typed up from the scan');
    await form.locator('#rev-file').setInputFiles({ name: 'minutes.txt', mimeType: 'text/plain', buffer: Buffer.from(`Typed minutes ${runId}.\n`) });
    await form.getByRole('button', { name: 'Add revision', exact: true }).click();
    const problem = plain.getByRole('form', { name: 'Add revision' }).getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'file_is_text', READ_WAIT);
    await expect(problem).toContainText('"minutes.txt" is text, and this source is a file, so a new version of it must be a file too');

    // A PDF that reads is its new version: the page waits on the job, then the Reader opens on it.
    const typed = makePdf({ pages: [{ lines: [`Typed minutes ${runId}.`] }, { lines: ['Page two of the typed minutes.'] }] });
    const again = plain.getByRole('form', { name: 'Add revision' });
    await again.locator('#rev-file').setInputFiles({ name: 'minutes-typed.pdf', mimeType: 'application/pdf', buffer: typed });
    await again.getByRole('button', { name: 'Add revision', exact: true }).click();
    await expect(plain).toHaveURL(new RegExp(`/sources/(new/file/${ID}\\?source=${brought.sourceId}|${brought.sourceId}/read)`), READ_WAIT);
    expect(await waitForReader(plain)).toBe(brought.sourceId);
    await expect(plain).toHaveURL(new RegExp(`/sources/${brought.sourceId}/read\\?notice=file-revision$`));
    await expect(plain.getByTestId('file-state-tag')).toHaveText('Read');
    await expect(plain.getByTestId('file-part-heading')).toHaveText(['Page 1 of 2', 'Page 2 of 2']);
  });
});

/** Makes a share link on the Shared links page the owner is on (`/sharing?kind=…&target=…`), and returns it as shown (once). */
async function makeShareLink(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Make a link', exact: true }).click();
  const shown = page.getByTestId('share-link');
  await expect(shown).toBeVisible();
  return shown.getByRole('textbox', { name: 'Share link' }).inputValue();
}

test('a PDF\'s "# " lines are text wherever it is laid out: the Reader, the offline copy and a share link; a Markdown source keeps its headings', async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  // One line a page, so that each line would be a heading of its own if the text were read as Markdown, and the last
  // two would make it a conversation if it were read as one.
  const lines = [
    `# Not a heading ${runId}`, 'The first invented page of a report.', `## Not a heading either ${runId}`,
    '### Message 1 · user · Someone · time unknown', '### Message 2 · assistant · Else · time unknown',
  ];
  const job = await bringInFile(request, api, {
    bytes: makePdf({ pages: lines.map(line => ({ lines: [line] })) }), fileName: 'markup.pdf', title: `Markup in a PDF ${runId}`,
  });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const pdfId = (job.result as unknown as FileBroughtIn).sourceId;
  const markdown = `# A real heading ${runId}\n\nA paragraph under it.\n\n## A second heading ${runId}\n\nThe last paragraph.\n`;
  const made = await request.post(`${api}/v1/sources`, { data: { title: `Markdown notes ${runId}`, kind: 'paste', content: markdown, mediaType: 'text/markdown' } });
  expect(made.status(), await made.text()).toBe(201);
  const mdId = ((await made.json()) as { id: string }).id;

  /** In `text`: a document, each "# " line of the PDF shown with its "# ", and no heading made of the PDF's words. */
  const pdfAsText = async (text: Locator, where: string) => {
    await expect(text, `${where}: a document, not a conversation`).toHaveAttribute('data-kind', 'document');
    for (const line of lines) await expect(text, `${where}: "${line}" is shown with its "#"`).toContainText(line);
    await expect(text.getByRole('heading', { name: /Not a heading/ }), `${where}: none of it is a heading`).toHaveCount(0);
  };
  /** In `text`: the Markdown source's headings are headings. */
  const markdownHeadings = async (text: Locator, where: string) => {
    await expect(text.getByRole('heading', { name: `A real heading ${runId}`, exact: true }), where).toBeVisible();
    await expect(text.getByRole('heading', { name: `A second heading ${runId}`, exact: true }), where).toBeVisible();
  };

  // The Reader, part by part.
  await page.goto(`/sources/${pdfId}/read`);
  await expect(page.getByTestId('file-part-heading')).toHaveText(lines.map((_, i) => `Page ${i + 1} of ${lines.length}`));
  await pdfAsText(page.getByTestId('reading-text'), 'the Reader');
  await page.goto(`/sources/${mdId}/read`);
  await markdownHeadings(page.getByTestId('reading-text'), 'the Reader of the Markdown source');

  // The copy a device keeps for reading offline (ADR-0015 §10), as the server makes it.
  await page.goto(`/offline/source/${pdfId}`);
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `source:${pdfId}`);
  await pdfAsText(page.getByTestId('offline-text'), 'the offline copy');
  await page.goto(`/offline/source/${mdId}`);
  await markdownHeadings(page.getByTestId('offline-text'), 'the offline copy of the Markdown source');

  // A share link, read by a guest in a browser of their own.
  const links: string[] = [];
  for (const id of [pdfId, mdId]) {
    await page.goto(`/sharing?kind=conversation&target=${id}`);
    links.push(await makeShareLink(page));
  }
  // As an ordinary browser says it is: the test browser calls itself HeadlessChrome, which POII counts as a robot.
  const guest = await browser.newContext({
    baseURL, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  try {
    const shared = await guest.newPage();
    await shared.goto(links[0]!);
    await expect(shared.getByTestId('shared-page')).toHaveAttribute('data-kind', 'conversation');
    await pdfAsText(shared.getByTestId('shared-text'), 'the shared page');
    await shared.goto(links[1]!);
    await markdownHeadings(shared.getByTestId('shared-text'), 'the shared page of the Markdown source');
  } finally {
    await guest.close();
  }
});

test('the offline copy and a share link read a PDF under its page headings and call it a PDF; a conversation and a document still say what they are', async ({
  page,
  request,
  browser,
  baseURL,
}, testInfo) => {
  // The ten-page PDF of the first test (pages 3 and 7 pictures only), as bytes of its own, with a confirmed mark on page 5.
  const pdfRun = `${runId}-whole`;
  const job = await bringInFile(request, api, { bytes: tenPagePdf(pdfRun), fileName: 'depot-plan-whole.pdf', title: `Depot plan to share ${runId}` });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const pdfId = (job.result as unknown as FileBroughtIn).sourceId;
  const view = (await (await request.get(`${api}/v1/sources/${pdfId}/reading`)).json()) as ReadingView;
  const words = 'The depot opens at 04:00 on page 5.';
  const start = view.revision.contentText.indexOf(words);
  expect(start).toBeGreaterThan(0);
  const made = await request.post(`${api}/v1/records`, {
    data: {
      kind: 'decision', title: `Depot opens at four ${runId}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: pdfId, startChar: start, endChar: start + words.length }],
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const confirmed = await request.post(`${api}/v1/records/${((await made.json()) as { id: string }).id}/confirm`, { data: {} });
  expect(confirmed.status(), await confirmed.text()).toBe(200);

  // A conversation (the importer's headers, numbered) and a document, pasted.
  const sourceOf = async (title: string, content: string) => {
    const created = await request.post(`${api}/v1/sources`, { data: { title, kind: 'paste', content } });
    expect(created.status(), await created.text()).toBe(201);
    return ((await created.json()) as { id: string }).id;
  };
  const chatId = await sourceOf(`Depot chat ${runId}`, [
    '### Message 1 · user · Sam · time unknown', '', `> Shall the depot open on Sundays ${runId}?`, '',
    '### Message 2 · assistant · Assistant · time unknown', '', '> Only in December.', '',
  ].join('\n'));
  const docId = await sourceOf(`Depot notes ${runId}`, `Notes on the depot ${runId}.\n\nNothing else was settled.\n`);

  /** In `text`: the PDF under its ten page headings, pages 3 and 7 saying in place that they hold no text, the mark on page 5. */
  const underItsPages = async (text: Locator, where: string) => {
    await expect(text.getByTestId('file-part-heading'), `${where}: a heading for each page`).toHaveText(Array.from({ length: 10 }, (_, i) => `Page ${i + 1} of 10`));
    for (const n of [3, 7]) {
      const empty = text.locator(`[data-testid="file-part"][data-part-number="${n}"]`);
      await expect(empty, `${where}: page ${n}`).toHaveAttribute('data-part-state', 'no_text');
      await expect(empty.getByTestId('file-part-no-text')).toHaveText(
        'This page holds no text (it may be a picture or blank). POII kept it but did not read it: nothing on it can be found by search or quoted.',
      );
    }
    const fifth = text.locator('[data-testid="file-part"][data-part-number="5"]');
    await expect(fifth, `${where}: page 5`).toContainText(`Invented page 5 of the depot plan ${pdfRun}.`);
    await expect(fifth.locator('mark'), `${where}: the mark, on page 5`).toHaveText(words);
  };
  /** In `text`: no page headings (a source that is not a file). */
  const noPages = (text: Locator) => expect(text.getByTestId('file-part-heading')).toHaveCount(0);

  // The copy a device keeps for reading offline (ADR-0015 §10), as the server makes it: named as the Reader names it.
  await page.goto(`/offline/source/${pdfId}`);
  await expect(page.getByTestId('offline-copy-summary')).toContainText(/^PDF · Version 1, saved /);
  await expect(page.getByTestId('offline-text')).toHaveAttribute('aria-label', 'Text read from the file');
  await underItsPages(page.getByTestId('offline-text'), 'the offline copy');
  await expect(page.getByTestId('file-download'), 'the original is not in the copy').toHaveCount(0);
  await expectNoSeriousAxeFindings(page, 'the offline copy of a PDF read in part', testInfo);
  await page.goto(`/offline/source/${chatId}`);
  await expect(page.getByTestId('offline-copy-summary')).toContainText(/^Conversation · 2 messages · Version 1, saved /);
  await expect(page.getByTestId('offline-text')).toHaveAttribute('aria-label', 'The conversation');
  await noPages(page.getByTestId('offline-text'));
  await page.goto(`/offline/source/${docId}`);
  await expect(page.getByTestId('offline-copy-summary')).toContainText(/^Document · Version 1, saved /);
  await expect(page.getByTestId('offline-text')).toHaveAttribute('aria-label', 'The document');
  await noPages(page.getByTestId('offline-text'));

  // A share link to each, read by a guest in a browser of their own.
  const links: string[] = [];
  for (const id of [pdfId, chatId, docId]) {
    await page.goto(`/sharing?kind=conversation&target=${id}`);
    links.push(await makeShareLink(page));
  }
  // As an ordinary browser says it is: the test browser calls itself HeadlessChrome, which POII counts as a robot.
  const guest = await browser.newContext({
    baseURL, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  try {
    const shared = await guest.newPage();
    await shared.goto(links[0]!);
    await expect(shared.getByTestId('shared-banner')).toContainText('Shared with you from POII: a document, read only.');
    await expect(shared.getByTestId('shared-what')).toHaveText('PDF');
    await expect(shared.getByTestId('shared-text')).toHaveAttribute('aria-label', 'Text read from the file');
    await underItsPages(shared.getByTestId('shared-text'), 'the shared page');
    // Under the text, the mark's own words and where they are.
    await expect(shared.getByTestId('shared-mark').getByRole('blockquote')).toHaveText(words);
    await expect(shared.getByTestId('shared-mark-place')).toHaveText('page 5');
    // Its text and places only: nothing of the original, and nothing of how it was read.
    await expect(shared.getByTestId('file-download')).toHaveCount(0);
    await expect(shared.getByTestId('file-state')).toHaveCount(0);
    await expect(shared.getByText('depot-plan-whole.pdf')).toHaveCount(0);
    await expectNoSeriousAxeFindings(shared, 'the shared page of a PDF read in part', testInfo);

    // A conversation says what it said before: "a conversation", its messages, no page headings.
    await shared.goto(links[1]!);
    await expect(shared.getByTestId('shared-banner')).toContainText('Shared with you from POII: a conversation, read only.');
    await expect(shared.getByTestId('shared-what')).toHaveText('Conversation · 2 messages');
    await expect(shared.getByTestId('shared-text')).toHaveAttribute('aria-label', 'The conversation');
    await expect(shared.getByTestId('shared-text').getByTestId('preview-message')).toHaveCount(2);
    await noPages(shared.getByTestId('shared-text'));

    // A document is a document, no longer "the conversation".
    await shared.goto(links[2]!);
    await expect(shared.getByTestId('shared-banner')).toContainText('Shared with you from POII: a document, read only.');
    await expect(shared.getByTestId('shared-what')).toHaveText('Document');
    await expect(shared.getByTestId('shared-text')).toHaveAttribute('aria-label', 'The document');
    await expect(shared.getByTestId('shared-text')).toContainText('Nothing else was settled.');
    await noPages(shared.getByTestId('shared-text'));
  } finally {
    await guest.close();
  }
});

test('the offline copy of a record names the page it quotes a PDF from, as the record page does, also once the PDF is deleted; a text source keeps its lines', async ({
  page,
  request,
}, testInfo) => {
  const job = await bringInFile(request, api, { bytes: tenPagePdf(`${runId}-record`), fileName: 'depot-plan-record.pdf', title: `Depot plan cited ${runId}` });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const pdfId = (job.result as unknown as FileBroughtIn).sourceId;
  const view = (await (await request.get(`${api}/v1/sources/${pdfId}/reading`)).json()) as ReadingView;
  const onPage5 = 'The depot opens at 04:00 on page 5.';
  const start = view.revision.contentText.indexOf(onPage5);
  expect(start).toBeGreaterThan(0);
  // A text source: the quoted words are its third line.
  const notes = `Depot notes ${runId}\n\nThe keys are kept at the gate.\n`;
  const quote = 'The keys are kept at the gate.';
  const text = await request.post(`${api}/v1/sources`, { data: { title: `Depot notes ${runId}`, kind: 'paste', content: notes } });
  expect(text.status(), await text.text()).toBe(201);
  const textId = ((await text.json()) as { id: string }).id;
  const made = await request.post(`${api}/v1/records`, {
    data: {
      kind: 'decision', title: `Depot opens at four, keys at the gate ${runId}`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [
        { sourceId: pdfId, startChar: start, endChar: start + onPage5.length },
        { sourceId: textId, startChar: notes.indexOf(quote), endChar: notes.indexOf(quote) + quote.length, role: 'supporting' },
      ],
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const recordId = ((await made.json()) as { id: string }).id;

  /** The `offline-evidence-where` words of the passage quoting `words` on the record's offline copy. */
  const whereOf = (words: string) => page.getByTestId('offline-evidence').locator('li').filter({ hasText: words }).getByTestId('offline-evidence-where');
  /** The link of the passage quoting `words` on the record's offline copy. */
  const linkOf = (words: string) => page.getByTestId('offline-evidence').locator('li').filter({ hasText: words }).getByTestId('offline-evidence-link');

  // The record page names the page, and so does its offline copy; the text source keeps its line.
  await page.goto(`/records/${recordId}`);
  await expect(page.getByTestId('evidence-link').filter({ hasText: `Depot plan cited ${runId}` })).toHaveText(`Depot plan cited ${runId}, page 5`);
  await expect(page.getByTestId('evidence-link').filter({ hasText: `Depot notes ${runId}` })).toHaveText(`Depot notes ${runId}, line 3`);
  const pdfHref = await page.getByTestId('evidence-link').filter({ hasText: `Depot plan cited ${runId}` }).getAttribute('href');
  const textHref = await page.getByTestId('evidence-link').filter({ hasText: `Depot notes ${runId}` }).getAttribute('href');
  expect(pdfHref).toMatch(new RegExp(`^/sources/${pdfId}/read\\?(.+&)?start=${start}&end=${start + onPage5.length}#span$`));
  expect(textHref).toMatch(new RegExp(`^/sources/${textId}/read\\?(.+&)?start=${notes.indexOf(quote)}&end=${notes.indexOf(quote) + quote.length}#span$`));
  await page.goto(`/offline/record/${recordId}`);
  await expect(page.getByTestId('offline-copy')).toHaveAttribute('data-item', `record:${recordId}`);
  await expect(whereOf(onPage5)).toHaveText('page 5');
  await expect(whereOf(quote)).toHaveText('line 3');
  // Each passage links to itself in the Reader, as on the record page (the text source's too).
  await expect(linkOf(onPage5)).toHaveAttribute('href', pdfHref!);
  await expect(linkOf(quote)).toHaveAttribute('href', textHref!);
  await expectNoSeriousAxeFindings(page, 'the offline copy of a record quoting a PDF and a text source', testInfo);
  // Followed while connected, the PDF's link opens the passage highlighted on page 5.
  await linkOf(onPage5).click();
  await expect(page.getByTestId('passage-notice')).toContainText('The passage this link points to is highlighted on page 5:', READ_WAIT);

  // The PDF deleted: its passage is no longer shown, and its place is still named, as on the record page.
  const deleted = await request.delete(`${api}/v1/sources/${pdfId}`, { data: {} });
  expect(deleted.ok(), await deleted.text()).toBe(true);
  await page.goto(`/offline/record/${recordId}`);
  await expect(page.getByTestId('offline-evidence-deleted')).toHaveText('Quoted from a source that was deleted (it was on page 5).');
  await expect(page.getByTestId('offline-evidence')).not.toContainText(onPage5);
  await expect(whereOf(quote)).toHaveText('line 3');
  await page.goto(`/records/${recordId}`);
  await expect(page.getByTestId('evidence-list')).toContainText('(it was on page 5)');
});
