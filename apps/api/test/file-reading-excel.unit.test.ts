// ADR-0025 PR 7: the Excel extractor, the cell map and the sheet as a table (§12 tests 2, 4, 5, 11 and 13 for
// workbooks). Every file here is invented and built by test/office-fixtures.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import { mock, test } from 'node:test';
import yauzl from 'yauzl';
import { extractOffice, xlsxExtractor } from '../src/file-reading/office.js';
import { OFFICE_MEDIA_TYPES } from '../src/file-reading/office-info.js';
import { columnName, parseCellRef, sheetTable } from '../src/file-reading/sheet-table.js';
import { isDateFormat, NOT_CALCULATED, serialDate } from '../src/file-reading/xlsx.js';
import { assertWellFormed, canonicalMap, LIMITS, limits, placeIn } from './office-checks.js';
import { WORKBOOK_FIXTURE_SHEETS, WORKBOOK_STYLES, workbookFixture, xc, xlsx, xrow } from './office-fixtures.js';
import { makeZip } from './zip-writer.js';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const extractXlsx = (bytes: Uint8Array, given = LIMITS) => xlsxExtractor.extract(bytes, given);
const inline = (ref: string, text: string) => xc(ref, text, 't="inlineStr"');

// --- The fixture ----------------------------------------------------------------------------------------------

test('Excel: the fixture reads sheet by sheet, one line per filled row, with each line placed in the grid', async () => {
  const result = await extractXlsx(workbookFixture());
  assert.equal(result.mediaType, OFFICE_MEDIA_TYPES.xlsx);
  assert.equal(result.state, 'read_in_part', 'the empty sheet and the chart sheet hold no text');
  assertWellFormed(result);
  assert.deepEqual(
    result.parts.map(p => ({ name: p.name, text: result.text.slice(p.start, p.end), lineRuns: p.lineRuns, hidden: p.hidden })),
    WORKBOOK_FIXTURE_SHEETS.map(s => ({ name: s.name, text: s.text, lineRuns: s.lineRuns, hidden: s.hidden })),
  );
  assert.deepEqual(
    result.parts.map(p => [p.kind, p.number, p.state]),
    [
      ['sheet', 1, 'read'],
      ['sheet', 2, 'read'],
      ['sheet', 3, 'no_text'],
      ['sheet', 4, 'no_text'],
    ],
  );
  assert.equal(result.text, WORKBOOK_FIXTURE_SHEETS.map(s => s.text).filter(Boolean).join('\n\n'));
  // The chart sheet, its chart and the comments are stored so that opening any of them would fail the whole file.
  assert.deepEqual(result.leftOut, { charts: 1, headers_footers: 1 });
});

test('Excel: a formula is never worked out; one with no stored value reads "[not calculated]" (§1)', async () => {
  const result = await extractXlsx(
    xlsx({ sheets: [{ name: 'Sums', rows: xrow(1, xc('A1', '2'), xc('B1', null, '', 'A1*2'), xc('C1', '9', '', 'A1+1'), xc('D1', '', 't="str"', 'A1&amp;""')) }] }),
  );
  // C1 holds 9 although A1+1 is 3: the stored value is what the file says. D1's formula gave empty text: no cell.
  assert.equal(result.text, `2\t${NOT_CALCULATED}\t9`);
});

test('Excel: a formula with an empty value, as some programs write one not worked out, reads "[not calculated]" (§1)', async () => {
  const empty = (ref: string, attrs = '') => `<c r="${ref}"${attrs}><f>A1*2</f><v></v></c>`;
  const result = await extractXlsx(
    xlsx({ sheets: [{ name: 'Sums', rows: xrow(1, xc('A1', '2'), empty('B1'), empty('C1', ' t="n"'), empty('D1', ' t="str"'), '<c r="E1"><f>A1*3</f><v/></c>') }] }),
  );
  // D1's stored result is text, and empty: an empty field, not a formula left out.
  assert.equal(result.text, `2\t${NOT_CALCULATED}\t${NOT_CALCULATED}\t\t${NOT_CALCULATED}`);
});

test('Excel: dates as ISO dates, in the 1900 and the 1904 date systems; anything else as stored', async () => {
  assert.equal(serialDate('1', false), '1900-01-01');
  assert.equal(serialDate('59', false), '1900-02-28');
  assert.equal(serialDate('60', false), null, 'the 29 February 1900 Excel keeps from Lotus 1-2-3 never was');
  assert.equal(serialDate('61', false), '1900-03-01');
  assert.equal(serialDate('46082', false), '2026-03-01');
  assert.equal(serialDate('46082.25', false), '2026-03-01T06:00:00');
  assert.equal(serialDate('0.5', false), null);
  assert.equal(serialDate('2958465', false), '9999-12-31');
  assert.equal(serialDate('2958466', false), null);
  assert.equal(serialDate('0', true), '1904-01-01');
  assert.equal(serialDate('44620', true), '2026-03-01');
  assert.equal(serialDate('abc', false), null);

  for (const code of ['yyyy-mm-dd', 'd-mmm-yy', '[$-409]mmmm d, yyyy;@', 'dd/mm/yyyy hh:mm']) assert.ok(isDateFormat(code), code);
  for (const code of ['General', '0.00', '#,##0', '0" days"', '\\d0', '[Red]0.00', 'h:mm:ss', '[h]:mm', 'mm:ss']) assert.ok(!isDateFormat(code), code);

  const rows = xrow(1, xc('A1', '44620', 's="1"'), xc('B1', '-3', 's="1"'), xc('C1', '0.5', 's="2"'), xc('D1', '7', 's="9"'));
  const in1904 = await extractXlsx(xlsx({ sheets: [{ name: 'Dates', rows }], styles: WORKBOOK_STYLES, date1904: true }));
  assert.equal(in1904.text, '2026-03-01\t-3\t1904-01-01T12:00:00\t7');
  const in1900 = await extractXlsx(xlsx({ sheets: [{ name: 'Dates', rows }], styles: WORKBOOK_STYLES }));
  assert.equal(in1900.text, '2022-02-28\t-3\t0.5\t7');
});

test('Excel: strict OOXML namespaces read like transitional ones; a workbook with no text says so sheet by sheet', async () => {
  const strict = xlsx({ sheets: [{ name: 'One', rows: xrow(1, inline('A1', 'strict')) }] });
  const transitional = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const strictNs = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
  // Rewrite every part of the file into the strict namespace.
  const zip = await yauzl.fromBufferPromise(strict, { lazyEntries: true });
  const rewritten: Array<{ name: string; data: string; deflate: boolean }> = [];
  for await (const entry of zip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
    rewritten.push({ name: entry.fileName, data: Buffer.concat(chunks).toString('utf8').replaceAll(transitional, strictNs), deflate: true });
  }
  zip.close();
  assert.equal((await extractXlsx(makeZip(rewritten))).text, 'strict');

  const empty = await extractXlsx(xlsx({ sheets: [{ name: 'A', rows: '' }, { name: 'B', rows: xrow(1, xc('A1', null, 's="1"')) }] }));
  assert.equal(empty.state, 'not_read');
  assert.equal(empty.reason, 'no_text');
  assert.deepEqual(empty.parts.map(p => [p.name, p.state, p.start, p.end, p.lineRuns]), [
    ['A', 'no_text', 0, 0, null],
    ['B', 'no_text', 0, 0, null],
  ]);
  assertWellFormed(empty);
});

// --- Places and the sheet as a table (§3, §4, §12 test 2) -----------------------------------------------------

test('places: a selection of cells B2:D9 on sheet "Prices" is "sheet Prices, B2:D9"', async () => {
  // Worked out as the API works it out from the stored map (domain/place.ts, through placeIn).
  const result = await extractXlsx(workbookFixture());
  const prices = result.parts[0]!;
  const table = sheetTable(result.text, prices);
  const cell = (ref: string) => table.rows.flatMap(r => r.cells).find(c => c.ref === ref)!;

  // The Reader's table gives the selection's characters: from the start of B2 to the end of D9.
  assert.deepEqual(placeIn(result, cell('B2').start, cell('D9').end), { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' });
  // The same corners the other way round, one cell, a selection that starts on the tab before a cell.
  assert.deepEqual(placeIn(result, cell('D2').start, cell('B9').end), { kind: 'sheet', sheet: 'Prices', range: 'B2:D9' });
  assert.deepEqual(placeIn(result, cell('C3').start, cell('C3').end), { kind: 'sheet', sheet: 'Prices', range: 'C3' });
  assert.deepEqual(placeIn(result, cell('C3').start - 1, cell('C3').end + 1), { kind: 'sheet', sheet: 'Prices', range: 'C3' });
  assert.deepEqual(placeIn(result, cell('A10').start + 8, cell('B11').end), { kind: 'sheet', sheet: 'Prices', range: 'A10:B11' });
  // The hidden sheet has places like any other.
  const rota = result.parts[1]!;
  assert.deepEqual(placeIn(result, rota.start, rota.start + 5), { kind: 'sheet', sheet: 'Rota', range: 'A1' });
  // From one sheet into the next: refused.
  assert.equal(placeIn(result, cell('A10').start, rota.start + 3), 'invalid_span');
  // Only the blank line between two sheets: no place.
  assert.equal(placeIn(result, prices.end, rota.start), null);
});

test('the sheet as a table: every cell a range of the text, empty cells between filled ones included', async () => {
  const result = await extractXlsx(workbookFixture());
  const table = sheetTable(result.text, result.parts[0]!);
  assert.equal(table.firstColumn, 1);
  assert.equal(table.lastColumn, 4);
  assert.deepEqual(
    table.rows.map(r => [r.row, r.cells.map(c => `${c.ref}=${result.text.slice(c.start, c.end)}`)]),
    [
      [1, ['A1=Plot', 'B1=Size (m²)', 'C1=Price', 'D1=Paid on']],
      [2, ['A2=A', 'B2=10', 'C2=4.5', 'D2=2026-03-01']],
      [3, ['A3=B', 'B3=12.5', 'C3=6', 'D3=2026-03-02T12:00:00']],
      [4, ['A4=C', 'B4=8', `C4=${NOT_CALCULATED}`]],
      [6, ['B6=shared shed', 'C6=', 'D6=TRUE']],
      [7, ['A7=Total', 'B7=', 'C7=10.5']],
      [8, ['A8=#DIV/0!', 'B8=ok']],
      [9, ['B9=Line one line two', 'C9=3', 'D9=end tab']],
      [10, ['A10=Literal _x000D_ kept']],
      [11, ['A11=A', 'B11=2']],
    ],
  );
  // Every character of the sheet's text has its cell, and it is the one the table puts it in: the place of the one
  // character, as the API works it out (domain/place.ts), is that cell.
  for (const row of table.rows) {
    for (const c of row.cells) {
      for (let at = c.start; at < c.end; at++) assert.deepEqual(placeIn(result, at, at + 1), { kind: 'sheet', sheet: 'Prices', range: c.ref }, `${c.ref}, character ${at}`);
    }
  }
  assert.deepEqual(sheetTable(result.text, result.parts[2]!), { firstColumn: 0, lastColumn: 0, rows: [] });
});

test('cell references: columns A to XFD, rows 1 to 1,048,576', () => {
  assert.deepEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA', 'XFD'].map(name => parseCellRef(`${name}1`)?.[0]), [1, 26, 27, 52, 53, 702, 703, 16_384]);
  assert.deepEqual([1, 26, 27, 52, 53, 702, 703, 16_384].map(columnName), ['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA', 'XFD']);
  assert.deepEqual(parseCellRef('B1048576'), [2, 1_048_576]);
  for (const bad of ['XFE1', 'A0', 'A1048577', 'a1', '$A$1', 'A01', '1A', '']) assert.equal(parseCellRef(bad), null, bad);
});

// --- Damage and limits (§12 tests 4 and 13) --------------------------------------------------------------------

test('damage: cells and rows out of order, a cell in the wrong row, a column past XFD, a missing string, an unknown type', async () => {
  const one = (rows: string, sharedStrings?: string[]) => extractXlsx(xlsx({ sheets: [{ name: 'S', rows }], sharedStrings }));
  const cases: Array<[string, string, string[]?]> = [
    ['rows out of order', xrow(2, inline('A2', 'x')) + xrow(1, inline('A1', 'y'))],
    ['the same row twice', xrow(2, inline('A2', 'x')) + xrow(2, inline('B2', 'y'))],
    ['cells out of order', xrow(1, inline('B1', 'x'), inline('A1', 'y'))],
    ['an empty cell out of order', xrow(1, xc('C1', null, 's="1"'), inline('B1', 'y'))],
    ['a cell in another row', xrow(1, inline('A2', 'x'))],
    ['a column past XFD', xrow(1, inline('XFE1', 'x'))],
    ['a row past the last', xrow(1_048_577, inline('A1048577', 'x'))],
    ['a shared string that is not there', xrow(1, xc('A1', '3', 't="s"')), ['<t>only</t>']],
    ['a shared string index that is no number', xrow(1, xc('A1', 'one', 't="s"')), ['<t>only</t>']],
    ['a shared string index that is empty', xrow(1, xc('A1', '', 't="s"')), ['<t>only</t>']],
    ['a row with no number whose cell names an earlier row', xrow(3, inline('A3', 'x')) + xrow(null, inline('A2', 'y'))],
    ['a cell type that does not exist', xrow(1, xc('A1', 'x', 't="q"'))],
  ];
  for (const [name, rows, strings] of cases) {
    const result = await one(rows, strings);
    assert.deepEqual([result.state, result.reason], ['not_read', 'damaged'], name);
  }
  // A row written without its number takes it from its first cell.
  const guessed = await one(xrow(2, inline('A2', 'x')) + xrow(null, inline('B5', 'y')) + xrow(null, inline('A6', 'z')));
  assert.deepEqual(guessed.parts[0]!.lineRuns, [
    [2, 1, 1],
    [5, 2, 1],
    [6, 1, 1],
  ]);
  const sameName = await extractXlsx(xlsx({ sheets: [{ name: 'Twice', rows: '' }, { name: 'Twice', rows: '' }] }));
  assert.equal(sameName.reason, 'damaged', 'two sheets with one name');
  const noName = await extractXlsx(xlsx({ sheets: [{ name: ' ', rows: xrow(1, inline('A1', 'x')) }] }));
  assert.equal(noName.reason, 'damaged', 'a sheet with no name');
});

test('hostile: a shared strings part that declares 500 MB is refused before a byte is unpacked', async () => {
  const declared = 500 * 1024 * 1024;
  const result = await extractXlsx(
    xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: ['<t>x</t>'], entryChanges: { 'xl/sharedStrings.xml': { declaredSize: declared } } }),
  );
  assert.equal(result.reason, 'too_large');
  assert.deepEqual(result.limit, { name: 'maxOfficePartBytes', allowed: LIMITS.maxOfficePartBytes, found: declared });
});

test('hostile: one enormous shared string, or cell, stops at the text limit as it is read', async () => {
  const big = 'x'.repeat(3_000_000);
  const shared = await extractXlsx(xlsx({ sheets: [{ name: 'S', rows: '' }], sharedStrings: [`<t>${big}</t>`] }), limits({ maxTextChars: 1_000_000 }));
  assert.deepEqual([shared.reason, shared.limit], ['too_large', { name: 'maxTextChars', allowed: 1_000_000, found: null }]);
  const cell = await extractXlsx(xlsx({ sheets: [{ name: 'S', rows: xrow(1, inline('A1', big)) }] }), limits({ maxTextChars: 1_000_000 }));
  assert.deepEqual([cell.reason, cell.limit], ['too_large', { name: 'maxTextChars', allowed: 1_000_000, found: null }]);
  // A cell far to the right fills its row with tabs: they count too.
  const far = await extractXlsx(xlsx({ sheets: [{ name: 'S', rows: xrow(1, inline('A1', 'a'), inline('XFD1', 'b')) }] }), limits({ maxTextChars: 10_000 }));
  assert.equal(far.limit?.name, 'maxTextChars');
});

test('hostile: sheets, filled rows and filled cells each have a limit; empty rows and cells cost nothing', async () => {
  const sheets = Array.from({ length: 5 }, (_, i) => ({ name: `S${i + 1}`, rows: '' }));
  assert.deepEqual((await extractXlsx(xlsx({ sheets }), limits({ maxSheets: 3 }))).limit, { name: 'maxSheets', allowed: 3, found: 5 });

  const rows = Array.from({ length: 30 }, (_, i) => xrow(i + 1, inline(`A${i + 1}`, 'r'))).join('');
  assert.deepEqual((await extractXlsx(xlsx({ sheets: [{ name: 'S', rows }] }), limits({ maxRows: 10 }))).limit, { name: 'maxRows', allowed: 10, found: null });

  const cells = xrow(1, ...Array.from({ length: 30 }, (_, i) => inline(`${columnName(i + 1)}1`, 'c')));
  assert.deepEqual((await extractXlsx(xlsx({ sheets: [{ name: 'S', rows: cells }] }), limits({ maxCells: 20 }))).limit, { name: 'maxCells', allowed: 20, found: null });
  // Rows and cells count over all sheets together.
  const split = xlsx({ sheets: [{ name: 'A', rows: cells }, { name: 'B', rows: cells }] });
  assert.equal((await extractXlsx(split, limits({ maxCells: 50 }))).limit?.name, 'maxCells');

  const strings = Array.from({ length: 30 }, (_, i) => `<t>s${i}</t>`);
  const manyStrings = xlsx({ sheets: [{ name: 'S', rows: xrow(1, xc('A1', '0', 't="s"')) }], sharedStrings: strings });
  assert.deepEqual((await extractXlsx(manyStrings, limits({ maxCells: 20 }))).limit, { name: 'maxCells', allowed: 20, found: null });

  // Thousands of styled empty rows and cells: no filled row, no text, no limit passed.
  const empty = Array.from({ length: 2_000 }, (_, i) => xrow(i + 1, xc(`A${i + 1}`, null, 's="1"'), xc(`B${i + 1}`, null, 's="1"'))).join('');
  const blank = await extractXlsx(xlsx({ sheets: [{ name: 'S', rows: empty + xrow(2_001, inline('A2001', 'last')) }] }), limits({ maxRows: 1, maxCells: 1 }));
  assert.equal(blank.text, 'last');
});

test('macros and links: a macro workbook with a linked workbook is read with nothing run, fetched or opened (§12 test 11)', async t => {
  const fetches = mock.method(globalThis, 'fetch', async () => {
    throw new Error('no network');
  });
  const connects = mock.method(net.Socket.prototype, 'connect', function () {
    throw new Error('no network');
  });
  const lookups = mock.method(dns, 'lookup', () => {
    throw new Error('no network');
  });
  t.after(() => mock.restoreAll());

  const bytes = xlsx({
    mainType: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
    sheets: [{ name: 'Rota', rows: xrow(1, inline('A1', 'Watering rota')) }],
    extra: [
      { name: 'xl/vbaProject.bin', data: 'Attribute VB_Name = "NeverRun"', method: 99 },
      { name: 'xl/embeddings/oleObject1.bin', data: 'nested, never opened', method: 99 },
      { name: 'xl/externalLinks/externalLink1.xml', data: '<externalLink/>', method: 99 },
      {
        name: 'xl/externalLinks/_rels/externalLink1.xml.rels',
        data:
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLinkPath" ' +
          'Target="https://example.invalid/budget.xlsx" TargetMode="External"/></Relationships>',
      },
    ],
  });
  const result = await extractOffice(bytes, LIMITS);
  assert.equal(result.state, 'read');
  assert.equal(result.text, 'Watering rota');
  assert.equal(result.mediaType, OFFICE_MEDIA_TYPES.xlsx, 'a .xlsm is recorded as its plain twin');
  assert.deepEqual(result.leftOut, { embedded_files: 1, macros: 1, linked_content: 1 }, 'the linked workbook is counted, never fetched');
  assert.equal(fetches.mock.callCount(), 0);
  assert.equal(connects.mock.callCount(), 0);
  assert.equal(lookups.mock.callCount(), 0);
});

// --- Same bytes, same extractor, same text (§5, §12 test 5) -------------------------------------------------

test('same bytes, same extractor version: the workbook gives the same text and the same map, to the hash', async () => {
  const bytes = workbookFixture();
  const first = await extractXlsx(bytes);
  const second = await extractXlsx(Buffer.from(bytes));
  assert.equal(second.text, first.text);
  assert.equal(canonicalMap(second.parts), canonicalMap(first.parts));
  assert.equal(xlsxExtractor.version, 1, 'the version changed; review the new text and map, then update the hashes');
  assert.deepEqual(
    { text: sha256(first.text), map: sha256(canonicalMap(first.parts)) },
    {
      text: '773ad8a5384ee97d3c2cef71ba894356abc2c92f940434e79cbfa014601d9c48',
      map: 'd395e90b996b9612cf60ecaaec4b3e5d83dbfe45c26bc05107f18fec047e1c53',
    },
    "the text or the map changed; raise the extractor's version and review the new result",
  );
});
