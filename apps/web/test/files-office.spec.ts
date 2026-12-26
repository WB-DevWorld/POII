import type { Browser, Page } from '@playwright/test';
import type { FileBroughtIn, ReadingView } from '@poii/contracts';
import { aRun, docx, pptx, shape, WORD_STYLES, wordWithMacrosFixture, xc, xlsx, xrow } from '../../../packages/contracts/test/files/office-fixtures';
import { kb, READING_HTML_BUDGET_BYTES } from '../scripts/page-weight';
import { bringInFile, READ_WAIT } from './files-api';
import { expectNoSeriousAxeFindings, expectSoundLayout, openScreen, sizeOptions, type ScreenSize } from './screens';
import { expect, test } from './security-guard';
import { focusFaults, setTextSize, targetFaults, textSize, textSizeFaults } from './wcag';

// ADR-0025 §12 tests 2, 11 and 15 on the screens, for the office files (files-not-text.spec.ts does the same for a
// PDF): a workbook's sheets are tables under "Sheet: …" headings, and cells B2:D9 of sheet "Prices", picked and saved
// as a mark, are "sheet Prices, B2:D9", as is a link to them; a Word file's headings are headings and a passage is
// "paragraph N, under '…'"; a presentation's slides and notes are under "Slide N" and "Slide N, notes"; all of it
// without JavaScript. A macro file says what it holds and that POII never runs it. Then the Readers of the three hold
// at 320 px and with the browser's text size doubled (the checks of screens.spec.ts and text-size.spec.ts), and axe
// finds nothing serious. Every file is made by the API tests' own fixture writer (packages/contracts/test/files/office-fixtures.ts) from
// words written for these tests, with this run's id in them, so that each run brings in files of its own.
test.describe.configure({ timeout: 240_000 });

const api = `http://127.0.0.1:${process.env.SMOKE_API_PORT ?? 3001}`;
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ID = '[0-9a-f-]{36}';
const TYPE = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const inline = (ref: string, value: string) => xc(ref, value, 't="inlineStr"');
const COLUMNS = ['A', 'B', 'C', 'D', 'E'];
/**
 * Sheet "Prices": a header row, eight rows of five cells and a total; then a hidden sheet "Rota". Column E holds a
 * sentence, so that the table is wider than a phone and scrolls in its own box.
 */
function workbook(): Buffer {
  const rows = [xrow(1, inline('A1', `Plot ${runId}`), inline('B1', 'Size'), inline('C1', 'Price'), inline('D1', 'Paid on'), inline('E1', 'Notes'))];
  const note = (r: number) => `Plot ${r} lies along the north hedge, next to the water tap the society shares`;
  for (let r = 2; r <= 9; r++) rows.push(xrow(r, ...COLUMNS.map((c, i) => inline(`${c}${r}`, [`Plot ${r}`, `${r * 2} m2`, `${r}.50`, `March ${r}`, note(r)][i]!))));
  rows.push(xrow(10, inline('A10', 'Total'), inline('C10', '44.00')));
  return xlsx({
    sheets: [
      { name: 'Prices', rows: rows.join('') },
      { name: 'Rota', rows: xrow(1, inline('A1', 'Watering rota')) + xrow(2, inline('A2', 'Monday'), inline('B2', 'Plot 2')), state: 'hidden' },
    ],
  });
}
const wordPara = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** Two headings ("heading 1" and a style based on "heading 2"), each with a paragraph under it. */
const word = () =>
  docx({
    body: [
      wordPara('Spring planting', 'Titre1'),
      wordPara(`The society meets on Saturday, run ${runId}.`),
      wordPara('Plot prices', 'PlotHeading'),
      wordPara('Plot 2 costs 2.50 a year.'),
    ].join(''),
    styles: WORD_STYLES,
  });
/** Two slides, the second with speaker notes. */
const slides = () =>
  pptx([
    { shapes: shape(2, [aRun('Seed swap 2027')], 'ctrTitle') + shape(3, [aRun(`Village hall, run ${runId}`)], 'subTitle') },
    { shapes: shape(2, [aRun('What to bring')], 'title') + shape(3, [aRun('Labelled seed packets')], 'body'), notes: shape(3, [aRun('Mention the tea rota.')], 'body') },
  ]);

async function withoutScripts(browser: Browser, baseURL: string | undefined, run: (page: Page) => Promise<void>) {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    await run(await context.newPage());
  } finally {
    await context.close();
  }
}

/** The text layer of a source, through the API. */
async function textOf(request: import('@playwright/test').APIRequestContext, sourceId: string): Promise<string> {
  return ((await (await request.get(`${api}/v1/sources/${sourceId}/reading`)).json()) as ReadingView).revision.contentText;
}

/** Picks [start, end) in the Reader (the address selecting it gives), checks where it says it is, and saves a mark. */
async function markAt(page: Page, sourceId: string, start: number, end: number, where: string, title: string) {
  await page.goto(`/sources/${sourceId}/read?select=${start}-${end}`);
  await expect(page.getByTestId('new-mark-place')).toHaveText(`Where: ${where}`);
  await page.locator('#new-mark-title-input').fill(title);
  await page.getByTestId('new-mark').getByRole('button', { name: 'Save for review' }).click();
  await expect(page).toHaveURL(new RegExp(`/sources/${sourceId}/read\\?(.+&)?mark=${ID}&notice=marked`), READ_WAIT);
  await expect(page.getByTestId('mark-place')).toHaveText(where);
}

const sources = {} as Record<'workbook' | 'word' | 'slides', string>;

test.beforeAll(async ({ request }) => {
  for (const [kind, bytes, fileName, mediaType] of [
    ['workbook', workbook(), `plot-prices-${runId}.xlsx`, TYPE.xlsx],
    ['word', word(), `spring-notes-${runId}.docx`, TYPE.docx],
    ['slides', slides(), `seed-swap-${runId}.pptx`, TYPE.pptx],
  ] as const) {
    const job = await bringInFile(request, api, { bytes, fileName, mediaType, title: `${fileName} (${kind})` });
    expect(job.status, `${kind}: ${JSON.stringify(job.error)}`).toBe('succeeded');
    const result = job.result as unknown as FileBroughtIn;
    expect(result.mediaType, kind).toBe(mediaType);
    sources[kind] = result.sourceId;
  }
});

test('without JavaScript: a workbook\'s sheets are tables under their headings; cells B2:D9 of "Prices" are saved and shown as "sheet Prices, B2:D9"', async ({
  browser,
  baseURL,
  request,
}) => {
  const id = sources.workbook;
  const text = await textOf(request, id);
  // Each row of a sheet is a line, its cells separated by tabs: B2 is where '4 m2' of row 2 starts, D9 ends 'March 9'.
  const start = text.indexOf('Plot 2\t4 m2\t') + 'Plot 2\t'.length;
  const end = text.indexOf('\tMarch 9') + '\tMarch 9'.length;
  expect(start).toBeGreaterThan(0);
  expect(text.slice(start, end).split('\n')).toHaveLength(8);
  await withoutScripts(browser, baseURL, async page => {
    await page.goto(`/sources/${id}/read`);
    await expect(page.getByTestId('file-part-heading')).toHaveText(['Sheet: Prices', 'Sheet: Rota (hidden sheet)']);
    const prices = page.locator('[data-testid="file-part"][data-part-kind="sheet"]').first();
    const table = prices.getByTestId('file-sheet').getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText(['Row', 'A', 'B', 'C', 'D', 'E']);
    await expect(table.locator('td[data-cell="B2"]')).toHaveText('4 m2');
    await expect(table.locator('td[data-cell="D9"]')).toHaveText('March 9');
    await expect(table.locator('td[data-cell="B10"]')).toHaveText('');
    await expect(table.getByRole('rowheader')).toHaveText(Array.from({ length: 10 }, (_, i) => String(i + 1)));

    await markAt(page, id, start, end, 'sheet Prices, B2:D9', `Plot prices ${runId}`);
    // A link to the same characters opens them highlighted in the table, and says where.
    await page.goto(`/sources/${id}/read?start=${start}&end=${end}`);
    await expect(page.getByTestId('passage-notice')).toContainText('The passage this link points to is highlighted on sheet Prices, B2:D9:');
    await expect(prices.locator('td[data-cell="B2"] [data-passage]').first()).toBeVisible();
    await expect(prices.locator('td[data-cell="D9"] [data-passage]').first()).toBeVisible();
    await expect(prices.locator('td[data-cell="A2"] [data-passage]')).toHaveCount(0);
  });
});

test('without JavaScript: a Word file\'s headings are headings and its passages are paragraphs under them; a presentation\'s slides and notes', async ({
  browser,
  baseURL,
  request,
}) => {
  const wordText = await textOf(request, sources.word);
  const slidesText = await textOf(request, sources.slides);
  await withoutScripts(browser, baseURL, async page => {
    await page.goto(`/sources/${sources.word}/read`);
    await expect(page.getByRole('heading', { name: 'Spring planting', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Plot prices', exact: true })).toBeVisible();
    const words = 'Plot 2 costs 2.50 a year.';
    const at = wordText.indexOf(words);
    expect(at).toBeGreaterThan(0);
    await markAt(page, sources.word, at, at + words.length, "paragraph 4, under 'Plot prices'", `Plot 2 price ${runId}`);

    await page.goto(`/sources/${sources.slides}/read`);
    await expect(page.getByTestId('file-part-heading')).toHaveText(['Slide 1', 'Slide 2', 'Slide 2, notes']);
    const notes = 'Mention the tea rota.';
    const n = slidesText.indexOf(notes);
    await markAt(page, sources.slides, n, n + notes.length, 'slide 2, notes', `Tea rota ${runId}`);
    const packets = slidesText.indexOf('Labelled seed packets');
    await page.goto(`/sources/${sources.slides}/read?start=${packets}&end=${packets + 'Labelled seed packets'.length}`);
    await expect(page.getByTestId('passage-notice')).toContainText('The passage this link points to is highlighted on slide 2:');
  });
});

test('a macro file says what it holds and that POII never runs it, without JavaScript', async ({ browser, baseURL, request }) => {
  // The template and picture it links to are at an address nothing listens on; POII never fetches them (the API's
  // files-acceptance test watches one).
  const job = await bringInFile(request, api, { bytes: wordWithMacrosFixture(`https://example.invalid/${runId}`), fileName: `planting-rota-${runId}.docm`, mediaType: TYPE.docx, title: `Planting rota ${runId}` });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const id = (job.result as unknown as FileBroughtIn).sourceId;
  await withoutScripts(browser, baseURL, async page => {
    await page.goto(`/sources/${id}/read?details=1`);
    const left = page.getByTestId('details-left-out');
    await expect(left).toContainText('Macros (1)');
    await expect(left).toContainText('Files inside it (1)');
    await expect(left).toContainText('Content linked from outside it (2)');
    await expect(left.locator('[data-code="macros"]')).toHaveAttribute('title', /POII never runs them/);
    await expect(left.locator('[data-code="linked_content"]')).toHaveAttribute('title', /never fetched/);
  });
});

const NARROW: ScreenSize = { name: '320×568 phone portrait', width: 320, height: 568, touch: true };
const TEXT_SHAPES: ScreenSize[] = [
  { name: '390×844 phone', width: 390, height: 844, touch: true },
  { name: '1280×800 desktop', width: 1280, height: 800 },
];
const USUAL = 16;
const DOUBLED = 32;
const readers = () => [
  { name: 'a workbook in the Reader', path: `/sources/${sources.workbook}/read` },
  { name: 'a Word file in the Reader', path: `/sources/${sources.word}/read` },
  { name: 'a presentation in the Reader', path: `/sources/${sources.slides}/read` },
];

test('the Readers of a workbook, a Word file and a presentation hold at 320 px: the sheet scrolls in its own box, the page never sideways', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, ...sizeOptions(NARROW) });
  try {
    const page = await context.newPage();
    for (const reader of readers()) {
      const what = `${reader.name}, ${NARROW.name}`;
      await openScreen(page, reader.path, what);
      await expectSoundLayout(page, what);
      expect((await focusFaults(page)).faults, `${what}: every control Tab reaches is shown and in sight when focused`).toEqual([]);
      expect((await targetFaults(page)).faults, `${what}: target size`).toEqual([]);
    }
    // The sheet is wider than the window. It scrolls sideways inside the box that takes the keyboard's focus (the
    // region "Sheet: Prices, cells"), so it can be scrolled without a mouse (WCAG 2.1.1); the page itself never does.
    await openScreen(page, `/sources/${sources.workbook}/read`);
    const region = page.getByRole('region', { name: 'Sheet: Prices, cells' });
    await expect(region).toHaveAttribute('tabindex', '0');
    const widths = await region.evaluate(el => {
      const table = el.querySelector('table')!;
      const scrolls = (e: Element) => e.scrollWidth > e.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowX);
      return { region: scrolls(el), table: scrolls(table), page: document.documentElement.scrollWidth, window: innerWidth };
    });
    expect(widths.page, 'the page does not scroll sideways').toBeLessThanOrEqual(widths.window);
    expect({ region: widths.region, table: widths.table }, 'what scrolls sideways is the box that takes focus, not the table inside it').toEqual({ region: true, table: false });
    await region.focus();
    await page.keyboard.press('ArrowRight');
    // The browser scrolls a box smoothly for a key, over a few frames: wait for it rather than read it at once.
    await expect.poll(() => region.evaluate(el => el.scrollLeft), { message: 'the keys scroll it' }).toBeGreaterThan(0);
    await expectNoSeriousAxeFindings(page, 'a workbook in the Reader at 320 px');
  } finally {
    await context.close();
  }
});

for (const shapeOf of TEXT_SHAPES) {
  test(`the same Readers with the browser's text size doubled (${shapeOf.name})`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, ...sizeOptions(shapeOf) });
    try {
      const page = await context.newPage();
      for (const reader of readers()) {
        const what = `${reader.name}, text at 200%, ${shapeOf.name}`;
        await setTextSize(page, DOUBLED);
        await openScreen(page, reader.path, what);
        expect(await textSize(page), `${what}: laid out with the doubled text size`).toEqual({ root: DOUBLED, media: DOUBLED });
        await expectSoundLayout(page, what);
        expect((await focusFaults(page)).faults, `${what}: every control Tab reaches is shown and in sight when focused`).toEqual([]);
        expect((await targetFaults(page)).faults, `${what}: target size`).toEqual([]);
        expect((await textSizeFaults(page, USUAL)).faults, `${what}: text cut or running out of its box, not so at ${USUAL} px`).toEqual([]);
      }
    } finally {
      await context.close();
    }
  });
}

test('axe finds nothing serious on the three Readers', async ({ page }, testInfo) => {
  for (const reader of readers()) {
    await openScreen(page, reader.path, reader.name);
    await expectNoSeriousAxeFindings(page, reader.name, testInfo);
  }
});

test("a big sheet is paged so that each page of the Reader keeps to the reading view's HTML budget (ADR-0015 Targets)", async ({ request }) => {
  const letters = Array.from({ length: 12 }, (_, i) => String.fromCharCode(65 + i));
  const sheets = [
    { name: 'Dense', rows: Array.from({ length: 400 }, (_, r) => xrow(r + 1, ...letters.map(c => inline(`${c}${r + 1}`, `${c}${r + 1}`)))).join('') },
    // Two filled cells a row, 49 columns apart: the table draws every empty cell between them.
    { name: 'Sparse', rows: Array.from({ length: 200 }, (_, r) => xrow(r + 1, inline(`A${r + 1}`, `Plot ${r + 1}`), inline(`AX${r + 1}`, 'paid'))).join('') },
    // Rows that each reach further right than the one above, so the table widens as the page fills.
    { name: 'Stairs', rows: Array.from({ length: 200 }, (_, r) => xrow(r + 1, inline(`${letters[r % 12]}${r + 1}`, 'one step'))).join('') },
    { name: 'Words', rows: Array.from({ length: 200 }, (_, r) => xrow(r + 1, inline(`A${r + 1}`, 'The society\u2019s \u201cnorth\u201d hedge &amp; path. '.repeat(12)))).join('') },
  ];
  const job = await bringInFile(request, api, { bytes: xlsx({ sheets }), fileName: `big-sheets-${runId}.xlsx`, mediaType: TYPE.xlsx, title: `Big sheets ${runId}` });
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  const id = (job.result as unknown as FileBroughtIn).sourceId;
  const over: string[] = [];
  const sizes: string[] = [];
  let pages = 1;
  for (let n = 1; n <= pages; n++) {
    const html = await (await request.get(`/sources/${id}/read?page=${n}`)).text();
    pages = Math.max(pages, ...[...html.matchAll(/[?&](?:amp;)?page=(\d+)/g)].map(m => Number(m[1])));
    const line = `page ${n}: ${kb(Buffer.byteLength(html))} KB`;
    sizes.push(line);
    if (Buffer.byteLength(html) > READING_HTML_BUDGET_BYTES) over.push(line);
  }
  console.log(sizes.join('; '));
  expect(pages, 'the sheets run over several pages').toBeGreaterThan(4);
  expect(over).toEqual([]);
});
