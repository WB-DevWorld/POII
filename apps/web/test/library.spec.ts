import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makePdf } from '../../../packages/contracts/test/files/pdf-fixtures';
import { makeZip } from './zip-writer';
import { expect, test } from './security-guard';

// The import library (ADR-0015 §4) against the real built API and web app, with its real background jobs: a
// ZIP shaped like a ChatGPT export is uploaded in parts (the first part fails once and is sent again), read into
// items, read one by one, chosen, imported as never-send, and walked through in the review queue.
const runId = Date.now().toString(36);

function exportZip(): Buffer {
  const conversations = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'fixtures', 'exports', 'chatgpt-conversations.json'), 'utf8')) as Array<Record<string, unknown>>;
  // Fresh ids per run, so earlier runs against the same database do not make them "Already in POII".
  const fresh = conversations.map((c, i) => ({ ...c, conversation_id: `run-${runId}-${i}`, id: `run-${runId}-${i}`, title: `${String(c.title)} ${runId}` }));
  return makeZip([
    { name: 'conversations.json', data: JSON.stringify(fresh), deflate: true },
    { name: 'chat.html', data: '<html></html>' },
    { name: `notes/Plan ${runId}.md`, data: `# Plan ${runId}\n\nWe keep one region.\n` },
  ]);
}

test('an export is uploaded, read, chosen item by item, imported as never-send and reviewed', async ({ page }) => {
  test.setTimeout(180_000);
  // The first try of the first part fails, as a dropped connection would; the uploader sends it again.
  let failed = false;
  await page.route('**/api/uploads/*/parts/0', async route => {
    if (!failed) {
      failed = true;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"x","message":"try again"}' });
      return;
    }
    await route.continue();
  });

  await page.goto('/imports');
  await page.getByTestId('library-entry').getByRole('link', { name: 'Bring in an export or files' }).click();
  await expect(page).toHaveURL(/\/imports\/library\/new$/);
  await page.getByLabel('Choose the export, or the files').setInputFiles({ name: `export-${runId}.zip`, mimeType: 'application/zip', buffer: exportZip() });
  await page.getByTestId('upload-start').click();
  await expect(page).toHaveURL(/\/imports\/library\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  expect(failed).toBe(true);

  // Reading happens in the background; the page shows itself again when it is done.
  await expect(page.getByTestId('batch-summary')).toContainText('2 conversations', { timeout: 60_000 });
  await expect(page.getByTestId('batch-summary')).toContainText(/(^|\D)1 document(?!s)/); // one document, said in the singular
  // One sentence, its figures in the words; with nothing chosen yet it says what to do, and no card stands empty.
  await expect(page.getByTestId('batch-summary')).toContainText('2 conversations and 1 document: none decided yet. Mark items');
  await expect(page.getByRole('heading', { name: 'Import and review' })).toHaveCount(0);
  await page.getByTestId('not-read').locator('summary').click();
  await expect(page.getByTestId('not-read')).toContainText("the export's own web page (chat.html)");
  const batchUrl = page.url();

  // Read the first item before importing it; bring it in, which moves on to the next one; skip that.
  // It is read in the Reader's text, read-only, "Not brought in yet": the upload named in words, where it is among the
  // items at the top, and the choices docked under the text.
  await page.getByTestId('item').first().getByRole('link').first().click();
  await expect(page.getByTestId('item-preview')).toHaveAttribute('data-kind', 'conversation');
  expect(await page.getByTestId('preview-message').count()).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('item-crumbs')).toContainText(/^Bring in › ChatGPT export of \d{1,2} [A-Z][a-z]{2} \d{4} › Item 1 of 3$/);
  await expect(page.getByTestId('item-steps')).toContainText('Item 1 of 3');
  await expect(page.getByTestId('item-status')).toContainText('This is not in POII. Until you bring it in, it cannot be marked');
  await expect(page.getByTestId('item-status').locator('.tag')).toHaveAttribute('data-code', 'not_imported');
  await expect(page.getByTestId('library-item').locator('mark, [data-testid="mark-tag"]')).toHaveCount(0);
  await expect(page.getByTestId('decide-one')).toHaveCSS('position', 'sticky');
  // The text starts at the first message: the title is not said again, and the origin key is under Technical details.
  await expect(page.getByTestId('item-preview')).not.toContainText('Origin key');
  await expect(page.getByTestId('item-preview').locator('h2, h3, h4, h5, h6')).toHaveCount(0);
  await page.getByTestId('item-technical').locator('summary').click();
  await expect(page.getByTestId('item-technical')).toContainText('Origin key');
  await page.getByTestId('decide-one').getByRole('button', { name: /^Bring in/ }).click();
  await expect(page.getByTestId('library-item').locator('h1')).not.toHaveText(/^$/);
  await expect(page.getByTestId('item-steps')).toContainText('Item 2 of 3');
  await page.getByTestId('decide-one').getByRole('button', { name: /^Skip/ }).click();
  await expect(page.getByTestId('item-steps')).toContainText('Item 3 of 3');
  // The choice made reads "Chosen: …" on the item.
  await page.getByTestId('item-steps').getByRole('link', { name: 'Previous item' }).click();
  await expect(page.getByTestId('item-decision')).toHaveText('Chosen: Skip');
  await expect(page.getByTestId('item-decision')).toHaveAttribute('data-code', 'skip');

  // Back in the list: tick the document and bring it in too.
  await page.goto(`${batchUrl}?kind=document`);
  await page.getByTestId('item').first().getByRole('checkbox').check();
  await page.getByTestId('decide-form').getByRole('button', { name: 'Bring in', exact: true }).click();
  await expect(page.getByText('Marked 1 item.')).toBeVisible();

  // Import the chosen items, never to be sent to AI.
  await page.goto(batchUrl);
  await page.getByTestId('import-form').getByLabel('Never send these to AI').check();
  await page.getByTestId('import-form').getByRole('button', { name: 'Import the chosen items' }).click();
  await expect(page.getByTestId('import-result')).toContainText('Imported 2', { timeout: 60_000 });
  const decisions = await page.getByTestId('item-decision').allInnerTexts();
  expect(decisions.filter(d => d === 'Bring in')).toHaveLength(2);
  expect(decisions.filter(d => d === 'Skip')).toHaveLength(1);

  // The review queue opens each imported item in the reading view, one after another.
  await page.getByTestId('start-review').click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}\/read\?review=/);
  await expect(page.getByTestId('review-bar')).toContainText('0 of 2 done');
  await expect(page.getByTestId('reader-summary')).toContainText('Never sent to AI');
  await page.getByTestId('review-bar').getByRole('button', { name: 'Done with this one, next conversation' }).click();
  await expect(page.getByTestId('review-bar')).toContainText('1 of 2 done');
  await page.getByTestId('review-bar').getByRole('button', { name: 'Done reviewing' }).click();
  await expect(page).toHaveURL(/reviewed=all/);
  await expect(page.getByText('You reviewed every imported item of this upload.')).toBeVisible();
});

// ADR-0025 §9: the upload field suggests the kinds the library reads, and the page names them and its limit. Both are
// in the page's HTML, so this holds without JavaScript.
test.describe('the upload field, without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the upload field suggests exports, PDF, Word, Excel, PowerPoint and text files, and the page names them', async ({ page }) => {
    await page.goto('/imports/library/new');
    const accept = ((await page.getByLabel('Choose the export, or the files').getAttribute('accept')) ?? '').split(',');
    for (const kind of ['.zip', '.json', '.md', '.txt', '.csv', '.pdf', '.docx', '.xlsx', '.pptx', 'application/pdf']) expect(accept, kind).toContain(kind);
    for (const kind of ['.doc', '.xls', '.ppt', '.png', 'image/*']) expect(accept, kind).not.toContain(kind);
    await expect(page.getByTestId('page-purpose')).toContainText('PDF, Word, Excel, PowerPoint');
    await expect(page.getByTestId('library-kinds')).toContainText('up to 200 MB; a larger one is listed as not read');
    // The kinds in full are one line that opens, a native disclosure.
    await page.getByText('Which files', { exact: true }).click();
    const notRead = page.getByTestId('library-not-read');
    await expect(notRead).toContainText('are listed as not read and are not imported');
    await expect(notRead.getByRole('link', { name: 'Add a source' })).toHaveAttribute('href', '/sources/new');
  });
});

// ADR-0025 §4, §9: a PDF read before it is imported is shown as its Reader shows it, page by page from its map: a "# "
// line is text, and lines like a conversation's headers do not make it a conversation.
test('a PDF is read before importing as its Reader shows it, page by page, its "# " lines as text', async ({ page }) => {
  test.setTimeout(120_000);
  const lines = [
    `# Not a heading ${runId}`, 'The first invented page of a report.', '### Message 1 · user · Someone · time unknown', '### Message 2 · assistant · Else · time unknown',
  ];
  await page.goto('/imports/library/new');
  await page.getByLabel('Choose the export, or the files').setInputFiles({
    name: `markup-${runId}.pdf`, mimeType: 'application/pdf', buffer: makePdf({ pages: lines.map(line => ({ lines: [line] })) }),
  });
  await page.getByTestId('upload-start').click();
  await expect(page).toHaveURL(/\/imports\/library\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByTestId('batch-summary')).toContainText(/(^|\D)1 document(?!s)/, { timeout: 60_000 });

  await page.getByTestId('item').first().getByRole('link').first().click();
  const text = page.getByTestId('item-preview');
  await expect(text).toHaveAttribute('data-kind', 'document');
  await expect(text.getByTestId('file-part-heading')).toHaveText(lines.map((_, i) => `Page ${i + 1} of ${lines.length}`));
  for (const line of lines) await expect(text, `"${line}" is shown whole`).toContainText(line);
  await expect(text.getByRole('heading', { name: /Not a heading/ })).toHaveCount(0);
  await expect(text.getByTestId('preview-message')).toHaveCount(0);
});
