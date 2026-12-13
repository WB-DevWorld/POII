import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import type { FileBroughtIn, JobView, ReadingView, UploadView } from '@poii/contracts';
import { makePdf, NOT_READ } from '../../api/test/file-reading/pdf-fixtures';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// ADR-0025 §12 tests 1, 2, 3 and 15, on the screens (PR 5): a PDF brought in through "Add a source", with and without
// JavaScript, read in the Reader page by page; a passage picked on a page and saved as a mark says "page N"; the
// original downloaded is the upload, byte for byte; a scanned PDF says it was not read and how it can be found; a new
// version of a file is a file; and none of it needs JavaScript. Against the real built API, its reading child and the
// web app. Every PDF is made by the API's own fixture writer (apps/api/test/file-reading/pdf-fixtures.ts) from words
// written for these tests: no real document is used.
test.describe.configure({ timeout: 180_000 });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ID = '[0-9a-f-]{36}';
/** Bringing a file in is a job: the upload, putting it together, reading it in the child. */
const READ_WAIT = { timeout: 90_000 };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Ten invented pages, of which 3 and 7 are pictures with no text (ADR-0025 §12 test 3). */
const tenPages = () =>
  makePdf({
    pages: Array.from({ length: 10 }, (_, i) =>
      i === 2 || i === 6 ? { picture: true } : { lines: [`Invented page ${i + 1} of the depot plan ${runId}.`, `The depot opens at 0${i}:00 on page ${i + 1}.`] },
    ),
  });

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

/** A PDF brought in through the API (an upload, then the job), for the tests that are not about the form. */
async function bringIn(request: APIRequestContext, bytes: Buffer, fileName: string, title: string): Promise<FileBroughtIn> {
  const created = await request.post(`${api}/v1/uploads`, { data: { fileName, mediaType: 'application/pdf', byteLength: bytes.length } });
  expect(created.status(), await created.text()).toBe(201);
  let upload = (await created.json()) as UploadView;
  for (let i = 0; i < upload.chunkCount; i++) {
    const part = bytes.subarray(i * upload.chunkSize, Math.min(bytes.length, (i + 1) * upload.chunkSize));
    const put = await request.put(`${api}/v1/uploads/${upload.id}/parts/${i}`, { data: part, headers: { 'content-type': 'application/octet-stream' } });
    expect(put.ok(), await put.text()).toBe(true);
  }
  const complete = await request.post(`${api}/v1/uploads/${upload.id}/complete`, { data: {} });
  expect(complete.status(), await complete.text()).toBe(202);
  await expect
    .poll(async () => {
      upload = (await (await request.get(`${api}/v1/uploads/${upload.id}`)).json()) as UploadView;
      return upload.status;
    }, READ_WAIT)
    .toBe('complete');
  const started = await request.post(`${api}/v1/sources/files`, { data: { uploadId: upload.id, title, aiAllowed: true } });
  expect(started.status(), await started.text()).toBe(202);
  const { jobId } = (await started.json()) as { jobId: string };
  let job: JobView | null = null;
  await expect
    .poll(async () => {
      job = (await (await request.get(`${api}/v1/jobs/${jobId}`)).json()) as JobView;
      return job.status;
    }, READ_WAIT)
    .toBe('succeeded');
  return (job as JobView | null)!.result as unknown as FileBroughtIn;
}

test('without JavaScript: a PDF is brought in, read page by page, a passage on a page is marked as "page N", and the original downloads byte for byte', async ({
  page: withScripts,
  browser,
  baseURL,
  request,
}, testInfo) => {
  const bytes = tenPages();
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
  const brought = await bringIn(request, bytes, 'scanned-minutes.pdf', `Scanned minutes ${runId}`);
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
    // The source page says the same in a word, and its new version is a file: text is refused, in words.
    await plain.goto(`/sources/${brought.sourceId}`);
    await expect(plain.getByTestId('source-file-state')).toHaveText('Not read: no text in it');
    await expect(plain.getByTestId('source-file').getByTestId('file-download')).toHaveAttribute(
      'href',
      `/sources/${brought.sourceId}/original?revision=${brought.revisionId}`,
    );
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
