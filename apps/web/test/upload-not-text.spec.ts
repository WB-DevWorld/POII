import type { APIRequestContext, Browser, Page } from '@playwright/test';
import type { SourceDetail, SourceView } from '@poii/contracts';
import { expectNoSeriousAxeFindings } from './screens';
import { expect, test } from './security-guard';

// A file that is not text is refused before anything is saved, on "Add a source" and on "Add a revision", against the
// real built API and web app. The file field's `accept` list is only a hint to the browser, and a source stays as it
// was saved, so a PDF read as text would be broken characters for good. The refusal says what the file is, that
// nothing was saved and how to bring its text in (ADR-0014 §3); what was typed in the other fields stays. The rules
// themselves are in test/upload.test.ts. Every file here is made up in this file.
test.describe.configure({ timeout: 150_000 });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ID = '[0-9a-f-]{36}';
/** A send goes to the API and back; on a busy machine that takes longer than the default five seconds. */
const AFTER_SEND = { timeout: 45_000 };

/**
 * A small file that opens as a PDF does and holds only plain letters, with a word of its own to search for. The
 * check before this one (a zero character in the text) let such a file through.
 */
const pdf = (word: string) => Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n% ${word}\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`);

async function withoutScripts(browser: Browser, baseURL: string | undefined, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

/** The newest sources, archived or not. */
async function newestSources(request: APIRequestContext): Promise<SourceView[]> {
  const r = await request.get(`${api}/v1/sources?archived=all&limit=200`);
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
}

/** Nothing was saved: no source has this title, and no source holds this word. */
async function expectNothingSaved(request: APIRequestContext, title: string, word: string) {
  expect((await newestSources(request)).filter(s => s.title === title)).toEqual([]);
  const r = await request.get(`${api}/v1/search?q=${word}`);
  expect(r.status(), await r.text()).toBe(200);
  expect(((await r.json()) as { hits: unknown[] }).hits).toEqual([]);
}

async function sourceDetail(request: APIRequestContext, id: string): Promise<SourceDetail> {
  const r = await request.get(`${api}/v1/sources/${id}`);
  expect(r.status(), await r.text()).toBe(200);
  return r.json();
}

test.describe('Add a source', () => {
  test('a PDF is refused whatever it is called: nothing is saved, the reason is in plain words and what was typed stays', async ({ page, request }, testInfo) => {
    const title = `Board minutes ${runId}`;
    const word = `pdfword${runId}a`;
    await page.goto('/sources/new');
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Never send to AI').check();
    await page.getByText('Origin (optional)').click();
    await page.getByLabel('Platform', { exact: true }).fill('Email');
    await page.locator('#src-file').setInputFiles({ name: 'board-minutes.pdf', mimeType: 'application/pdf', buffer: pdf(word) });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();

    const problem = page.getByTestId('new-source-form').getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'file_not_text', AFTER_SEND);
    await expect(problem).toContainText('"board-minutes.pdf" is a PDF, and POII cannot read PDF files yet. Nothing was saved.');
    await expect(problem).toContainText('Copy its text and paste it here, or save it as a text or Markdown file and choose that.');
    await expect(problem).toContainText('ChatGPT or Claude exports (under Import)');
    await expect(page).toHaveURL(/\/sources\/new$/);
    // What was typed and ticked is still there.
    await expect(page.getByLabel('Title')).toHaveValue(title);
    await expect(page.getByLabel('Never send to AI')).toBeChecked();
    await expect(page.getByLabel('Platform', { exact: true })).toHaveValue('Email');
    await expectNothingSaved(request, title, word);
    await expectNoSeriousAxeFindings(page, 'a refused file on Add a source', testInfo);

    // The same bytes called notes.txt, sent as text: the name and the type the browser gives decide nothing.
    const renamed = `pdfword${runId}b`;
    await page.locator('#src-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: pdf(renamed) });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(problem).toContainText('"notes.txt" is a PDF', AFTER_SEND);
    await expect(problem).toHaveAttribute('data-code', 'file_not_text');
    await expectNothingSaved(request, title, renamed);

    // With a text file in its place the same form saves, under the title that stayed, still marked never-send.
    const text = `# Board minutes\n\nThe board agreed to move the depot (${runId}).\n`;
    await page.locator('#src-file').setInputFiles({ name: 'board-minutes.md', mimeType: 'text/markdown', buffer: Buffer.from(text) });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`), AFTER_SEND);
    const saved = (await newestSources(request)).filter(s => s.title === title);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ kind: 'upload', aiAllowed: false });
    expect((await sourceDetail(request, saved[0]!.id)).currentRevision.contentText).toBe(text);
  });

  test('without JavaScript the same file is refused the same way, and nothing is saved', async ({ browser, baseURL, request }) => {
    const title = `Minutes without JavaScript ${runId}`;
    const word = `pdfword${runId}c`;
    await withoutScripts(browser, baseURL, async page => {
      await page.goto('/sources/new');
      await page.getByLabel('Title').fill(title);
      await page.locator('#src-file').setInputFiles({ name: 'board-minutes.pdf', mimeType: 'application/pdf', buffer: pdf(word) });
      await page.getByRole('button', { name: 'Save source', exact: true }).click();
      const problem = page.getByTestId('new-source-form').getByTestId('problem');
      await expect(problem).toHaveAttribute('data-code', 'file_not_text', AFTER_SEND);
      await expect(problem).toContainText('"board-minutes.pdf" is a PDF, and POII cannot read PDF files yet. Nothing was saved.');
      // The form is there to try again.
      await expect(page.getByLabel('Title')).toBeVisible();
      await expect(page.locator('#src-file')).toBeVisible();
    });
    await expectNothingSaved(request, title, word);
  });

  test('a picture, a Word file, text saved as UTF-16 and an empty file each get their own words; none is saved', async ({ page, request }) => {
    const title = `Refused files ${runId}`;
    const word = `utfword${runId}`;
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`Decision ${word}: ship on Friday.\r\n`, 'utf16le')]);
    const docx = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0, 0, 0x21, 0, 1, 2, 3, 4, 9, 0, 0, 0, 9, 0, 0, 0, 19, 0, 0, 0]),
      Buffer.from('[Content_Types].xml'),
      Buffer.from([0xb5, 0x55, 0x30, 0x23]),
    ]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
    const cases: { name: string; mimeType: string; buffer: Buffer; code: string; says: string }[] = [
      { name: 'whiteboard.png', mimeType: 'image/png', buffer: png, code: 'file_not_text', says: '"whiteboard.png" is a picture, and POII cannot read pictures yet. Nothing was saved.' },
      { name: 'minutes.docx', mimeType: 'text/plain', buffer: docx, code: 'file_not_text', says: '"minutes.docx" is a Word, Excel, PowerPoint or similar office file, and POII cannot read those yet. Nothing was saved.' },
      { name: 'notes.txt', mimeType: 'text/plain', buffer: utf16, code: 'file_not_text', says: '"notes.txt" is text, but it is saved as UTF-16, and POII reads only UTF-8 today. Nothing was saved' },
      { name: 'blank.md', mimeType: 'text/markdown', buffer: Buffer.alloc(0), code: 'file_empty', says: '"blank.md" is empty: there is no text in it. Nothing was saved.' },
    ];
    await page.goto('/sources/new');
    await page.getByLabel('Title').fill(title);
    const problem = page.getByTestId('new-source-form').getByTestId('problem');
    for (const file of cases) {
      await page.locator('#src-file').setInputFiles({ name: file.name, mimeType: file.mimeType, buffer: file.buffer });
      await page.getByRole('button', { name: 'Save source', exact: true }).click();
      await expect(problem, file.name).toContainText(file.says, AFTER_SEND);
      await expect(problem, file.name).toHaveAttribute('data-code', file.code);
      await expect(page.getByLabel('Title')).toHaveValue(title);
    }
    await expectNothingSaved(request, title, word);
  });

  test('pasted text with no file chosen is still saved, with and without JavaScript', async ({ page, browser, baseURL, request }) => {
    // An empty file field is not "an empty file": the browser sends it without a name, and it is passed over.
    const save = async (on: Page, title: string, text: string) => {
      await on.goto('/sources/new');
      await on.getByLabel('Title').fill(title);
      await on.getByLabel('Paste text or Markdown').fill(text);
      await on.getByRole('button', { name: 'Save source', exact: true }).click();
      await expect(on).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`), AFTER_SEND);
      const saved = (await newestSources(request)).filter(s => s.title === title);
      expect(saved).toHaveLength(1);
      expect(saved[0]).toMatchObject({ kind: 'paste' });
      expect((await sourceDetail(request, saved[0]!.id)).currentRevision.contentText).toBe(text);
    };
    await save(page, `Pasted with JavaScript ${runId}`, `Pasted note ${runId}: the depot opens at 07:00.`);
    await withoutScripts(browser, baseURL, plain => save(plain, `Pasted without JavaScript ${runId}`, `Pasted note ${runId}: the depot closes at 19:00.`));
  });

  test('UTF-8 text with a mark at its start, other scripts and emoji is saved exactly as written', async ({ page, request }) => {
    const title = `Notes in many scripts ${runId}`;
    const text = `# Заметки ${runId}\r\n\r\nΑπόφαση: 中文决定, 日本語, العربية, עברית. Shipped 🚀 by the family 👨‍👩‍👧‍👦, café, 12 €.\r\nPage one\fPage two\r\n`;
    await page.goto('/sources/new');
    await page.getByLabel('Title').fill(title);
    await page.locator('#src-file').setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]) });
    await page.getByRole('button', { name: 'Save source', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${ID}/read\\?notice=created-read$`), AFTER_SEND);
    const saved = (await newestSources(request)).filter(s => s.title === title);
    expect(saved).toHaveLength(1);
    // The mark at the start is not part of the text, as before; everything else is kept, line ends included.
    expect((await sourceDetail(request, saved[0]!.id)).currentRevision.contentText).toBe(text);
  });
});

test.describe('Add a revision', () => {
  test('a file that is not text adds no revision, with and without JavaScript; a text file still does', async ({ page, browser, baseURL, request }) => {
    const first = `Depot plan ${runId}\nThe depot opens at 07:00.\n`;
    const created = await request.post(`${api}/v1/sources`, { data: { title: `Depot plan ${runId}`, kind: 'paste', content: first } });
    expect(created.status(), await created.text()).toBe(201);
    const source = (await created.json()) as SourceView;
    const word = `pdfword${runId}d`;

    const openForm = async (on: Page) => {
      await on.goto(`/sources/${source.id}/read?panel=details`);
      await on.getByTestId('details-versions-fold').locator('summary').first().click();
      await on.getByTestId('details-add-version').locator('summary').click();
    };
    await openForm(page);
    const form = page.getByRole('form', { name: 'Add revision' });
    await form.getByLabel('Note').fill('Scanned copy from the office');
    await form.locator('#rev-file').setInputFiles({ name: 'depot-plan.pdf', mimeType: 'application/pdf', buffer: pdf(word) });
    await form.getByRole('button', { name: 'Add revision', exact: true }).click();
    const problem = form.getByTestId('problem');
    await expect(problem).toHaveAttribute('data-code', 'file_not_text', AFTER_SEND);
    await expect(problem).toContainText('"depot-plan.pdf" is a PDF, and POII cannot read PDF files yet. Nothing was saved.');
    await expect(form.getByLabel('Note')).toHaveValue('Scanned copy from the office');
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details$`));

    await withoutScripts(browser, baseURL, async plain => {
      await openForm(plain);
      const plainForm = plain.getByRole('form', { name: 'Add revision' });
      await plainForm.locator('#rev-file').setInputFiles({ name: 'depot-plan.txt', mimeType: 'text/plain', buffer: pdf(word) });
      await plainForm.getByRole('button', { name: 'Add revision', exact: true }).click();
      await expect(plain.getByRole('form', { name: 'Add revision' }).getByTestId('problem')).toHaveAttribute('data-code', 'file_not_text', AFTER_SEND);
      await expect(plain.getByRole('form', { name: 'Add revision' }).getByTestId('problem')).toContainText('"depot-plan.txt" is a PDF');
    });

    const untouched = await sourceDetail(request, source.id);
    expect(untouched.revisions).toHaveLength(1);
    expect(untouched.currentRevision.contentText).toBe(first);

    // A text file in its place adds the revision, with the note that stayed.
    const second = `Depot plan ${runId}\nThe depot opens at 06:30.\n`;
    await form.locator('#rev-file').setInputFiles({ name: 'depot-plan.md', mimeType: 'text/markdown', buffer: Buffer.from(second) });
    await form.getByRole('button', { name: 'Add revision', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${source.id}/read\\?panel=details&notice=revision#reader-panel$`), AFTER_SEND);
    const revised = await sourceDetail(request, source.id);
    expect(revised.revisions).toHaveLength(2);
    expect(revised.currentRevision.contentText).toBe(second);
    expect(revised.revisions.map(r => r.note)).toContain('Scanned copy from the office');
  });
});
