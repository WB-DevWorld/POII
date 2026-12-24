// ADR-0025 §10, the memory report: the reading child's peak resident memory for each case, at the limits of §8 (the
// ADR's defaults) unless settings lower them (POII_FILE_READ_*). Not a test: run it by hand on Linux, where the API can
// see a child's memory (elsewhere the peak reads "not measured"), ideally in the API's own base image with its memory
// limit, as the image's unprivileged user. From apps/api:
//
//   docker run --rm --memory=1g --user node -v "$PWD:/api:ro" -w /api <node:24 alpine image> \
//     node --import ./src/file-reading/source-hooks.mjs test/file-reading/memory-report.ts
//
// Each case runs once, one after another. Cases with no format are the hostile behaviours of hostile-extractors.ts;
// the PDF cases run the PDF extractor (pdf.ts) on invented PDFs from pdf-fixtures.ts, built in memory: the largest a
// PDF may be (50 MB, 2,000 pages, close to the 20,000,000-character text limit) and the hostile ones. The office cases
// (ADR-0025 §10: "a workbook at the cell limit and each hostile fixture") run the Word, PowerPoint and Excel extractors
// (office.ts, excel.ts) on files from office-fixtures.ts: a workbook at the cell limit, a Word file with 15 MB of
// text, a presentation at the slide limit, and the hostile office files of §12 test 4.
//
// The PDF cases need pdfjs-dist where Node finds it from src/; in a container, mount the package directory itself at
// apps/api/node_modules/pdfjs-dist (pnpm's links point outside the container). The office cases need sax and yauzl
// mounted the same way.
import { readingLimitsFromEnv } from '../../src/file-reading/limits.js';
import { PDF_EXTRACTOR } from '../../src/file-reading/pdf-info.js';
import { EXTRACTORS } from '../../src/file-reading/registry.js';
import { CHILD_CODE_DIR, FileReadingUnavailable, readInChild, type ChildProgram, type ChildReading } from '../../src/file-reading/run-child.js';
import { DOCX_EXTRACTOR, PPTX_EXTRACTOR, XLSX_EXTRACTOR } from '../../src/file-reading/office-info.js';
import { aRun, contentTypesXml, docx, pptx, relsXml, shape, TYPES, W_NS, XML_HEAD, xc, xlsx, xrow } from '../office-fixtures.js';
import { makeZip } from '../zip-writer.js';
import { inflatingPage, manyPages, NOT_READ, sharedPageTree } from './pdf-fixtures.js';

const MB = 1024 * 1024;
const program: ChildProgram = { entry: new URL('./hostile-child.ts', import.meta.url), readable: [CHILD_CODE_DIR, new URL('./', import.meta.url)] };
const limits = readingLimitsFromEnv();

/** A text of about `mb` MB on `pages` pages, for the well-behaved extractor. */
function pagesOfText(mb: number, pages: number): Buffer {
  const line = 'An invented line of text for the memory report, nothing from a real document. ';
  const page = line.repeat(Math.max(1, Math.round((mb * MB) / pages / line.length)));
  return Buffer.from(Array.from({ length: pages }, () => page).join('\f'), 'utf8');
}

// The office files: invented words only.
const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const COLUMNS = 'ABCDEFGHIJ';
/** 50,000 rows of 10 cells: the 500,000 cells a workbook may have (DEFAULT_READING_LIMITS.maxCells). */
const cellLimitBook = () => {
  const rows: string[] = [];
  for (let r = 1; r <= 50_000; r++) rows.push(xrow(r, ...Array.from(COLUMNS, c => xc(`${c}${r}`, `${c}${r} invented`, 't="inlineStr"'))));
  return xlsx({ sheets: [{ name: 'Cells', rows: rows.join('') }] });
};
/** 150,000 paragraphs of about 100 characters: 15 MB of text. */
const bigWord = () => docx({ body: Array.from({ length: 150_000 }, (_, i) => para(`Paragraph ${i + 1} of an invented Word file for the memory report, nothing from a real document.`)).join('') });
/** 2,000 slides (DEFAULT_READING_LIMITS.maxSlides), each with a title, a line and notes. */
const slideLimitDeck = () => pptx(Array.from({ length: 2_000 }, (_, i) => ({
  shapes: shape(2, [aRun(`Slide ${i + 1}`)], 'title') + shape(3, [aRun('An invented line for the memory report.')], 'body'),
  notes: shape(3, [aRun(`Notes of slide ${i + 1}.`)], 'body'),
})));
const lol = `<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa">${Array.from({ length: 9 }, (_, i) => `<!ENTITY ${'b'.repeat(i + 1)} "${`&${i ? 'b'.repeat(i) : 'a'};`.repeat(10)}">`).join('')}]>`;
const wordParts = (document: { data: string; declaredSize?: number }) => makeZip([
  { name: '[Content_Types].xml', data: contentTypesXml({ '/word/document.xml': TYPES.docx }) },
  { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }]) },
  { name: 'word/document.xml', deflate: true, ...document },
]);
const wordBody = (body: string) => `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`;

/** A case's file, or what makes it when its turn comes (the office files, so that they are not all held at once). */
const cases: { name: string; extractor: string; input: Buffer | (() => Buffer); timeMs?: number; real?: boolean }[] = [
  { name: 'well-behaved, 1 page, a few bytes', extractor: 'test.echo', input: Buffer.from('One page.') },
  { name: 'well-behaved, 2,000 pages, 15 MB of text', extractor: 'test.echo', input: pagesOfText(15, 2_000) },
  { name: 'heap filled until V8 gives up', extractor: 'test.heap', input: Buffer.alloc(0) },
  { name: 'memory outside the heap, 8 MB at a time up to 2 GB', extractor: 'test.buffers', input: Buffer.from('2048') },
  { name: 'one allocation of 2 GB', extractor: 'test.one-allocation', input: Buffer.from('2048') },
  { name: 'recursion without end', extractor: 'test.deep', input: Buffer.alloc(0) },
  { name: 'never finishes (time limit lowered to 5 s)', extractor: 'test.loop', input: Buffer.alloc(0), timeMs: 5_000 },
  { name: 'PDF, 1 page of text', extractor: PDF_EXTRACTOR.name, input: manyPages(1, 2_000), real: true },
  { name: 'PDF, 2,000 pages, 19 million characters, 49 MB with a picture on every page', extractor: PDF_EXTRACTOR.name, input: manyPages(2_000, 9_500, 13_500), real: true },
  { name: 'PDF, one page that inflates to 4 GB', extractor: PDF_EXTRACTOR.name, input: inflatingPage(4_096), real: true },
  { name: 'PDF, ten million pages', extractor: PDF_EXTRACTOR.name, input: sharedPageTree(7), real: true },
  { name: 'PDF, a page tree that loops', extractor: PDF_EXTRACTOR.name, input: NOT_READ['page-tree-loop']!.make(), real: true },
  { name: 'Excel, a workbook at the cell limit (500,000 cells)', extractor: XLSX_EXTRACTOR.name, input: () => cellLimitBook(), real: true },
  { name: 'Word, 150,000 paragraphs, 15 MB of text', extractor: DOCX_EXTRACTOR.name, input: () => bigWord(), real: true },
  { name: 'PowerPoint, 2,000 slides with notes', extractor: PPTX_EXTRACTOR.name, input: () => slideLimitDeck(), real: true },
  { name: 'Word, a part that declares 3 GB', extractor: DOCX_EXTRACTOR.name, input: () => wordParts({ data: 'tiny', declaredSize: 3_000_000_000 }), real: true },
  { name: 'Word, a part that declares 4 KB and unpacks to 8 MB', extractor: DOCX_EXTRACTOR.name, input: () => wordParts({ data: wordBody(para('a'.repeat(8 * MB))), declaredSize: 4_096 }), real: true },
  { name: 'Word, an entity bomb in a DOCTYPE', extractor: DOCX_EXTRACTOR.name, input: () => docx({ body: '', documentBytes: `${XML_HEAD}${lol}<w:document xmlns:w="${W_NS}"><w:body>${para('&bbbbbbbbb;')}</w:body></w:document>` }), real: true },
  { name: 'Word, a million nested tags', extractor: DOCX_EXTRACTOR.name, input: () => docx({ body: '', documentBytes: `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${'<w:sdt>'.repeat(1_000_000)}` }), real: true },
  { name: 'Word, one paragraph of 48 MB', extractor: DOCX_EXTRACTOR.name, input: () => docx({ body: para('a'.repeat(48 * MB)) }), real: true },
  { name: 'Excel, shared strings that declare 500 MB', extractor: XLSX_EXTRACTOR.name, input: () => xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: ['<t>x</t>'], entryChanges: { 'xl/sharedStrings.xml': { declaredSize: 500 * MB } } }), real: true },
  { name: 'Excel, one shared string of 48 MB', extractor: XLSX_EXTRACTOR.name, input: () => xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: [`<t>${'a'.repeat(48 * MB)}</t>`] }), real: true },
  { name: 'Excel, a million nested rows', extractor: XLSX_EXTRACTOR.name, input: () => xlsx({ sheets: [{ name: 'S', rows: '' }], entryChanges: { 'xl/worksheets/sheet1.xml': { data: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${'<row>'.repeat(1_000_000)}` } } }), real: true },
];

const mb = (bytes: number | null) => (bytes === null ? 'not measured' : `${Math.round(bytes / MB)} MB`);
console.log(`Node ${process.version}, ${process.platform}/${process.arch}, uid ${process.getuid?.() ?? 'n/a'}`);
console.log(`Limits: heap ${limits.heapMb} MB, resident ${limits.rssMb} MB, kernel data ${limits.dataMb} MB, time ${limits.timeMs} ms, watch every ${limits.watchMs} ms`);
console.log(`API process before: ${mb(process.memoryUsage.rss())}`);
console.log('');
console.log('| Case | State | Reason | How it ended | Child peak resident | Time |');
console.log('| --- | --- | --- | --- | --- | --- |');
let apiPeak = process.memoryUsage.rss();
for (const c of cases) {
  const input = typeof c.input === 'function' ? c.input() : c.input;
  let reading: ChildReading;
  try {
    reading = await readInChild({
      extractor: c.real ? EXTRACTORS[c.extractor]! : { name: c.extractor, version: 1, libraries: {} }, input, inputBytes: input.length,
      limits: c.real ? limits : { ...limits, maxInputBytes: Math.max(limits.maxInputBytes, input.length), timeMs: c.timeMs ?? limits.timeMs },
      ...(c.real ? {} : { program }),
    });
  } catch (error) {
    if (!(error instanceof FileReadingUnavailable)) throw error;
    console.log(`| ${c.name} | | | POII's failure: ${error.detail} | | |`);
    continue;
  }
  apiPeak = Math.max(apiPeak, process.memoryUsage.rss());
  const s = reading.stats;
  const ended = reading.failure ?? 'answered';
  const size = c.real ? ` (${(input.length / MB).toFixed(1)} MB in)` : '';
  console.log(`| ${c.name}${size} | ${reading.extraction.state} | ${reading.extraction.reason ?? ''} | ${ended} | ${mb(s?.peakRssBytes ?? null)} | ${s?.elapsedMs ?? 0} ms |`);
  if (s && !s.lowPriority) console.log('  (the child did not run at the lowest priority)');
  if (s && process.platform === 'linux' && !(s.oomFirst && s.dataLimited && s.memoryWatched)) {
    console.log(`  (oom first ${s.oomFirst}, kernel data limit ${s.dataLimited}, memory watched ${s.memoryWatched})`);
  }
}
console.log('');
console.log(`API process after: ${mb(process.memoryUsage.rss())}; highest seen between cases: ${mb(apiPeak)}`);
