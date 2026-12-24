// ADR-0025 §1 and §12 test 12: a file is recognised by its content, never by its name alone. Pure; no database.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DOCX, extensionFor, PDF, PPTX, recogniseFile, XLSX } from '../src/file-reading/recognise.js';
import { downloadDisposition } from '../src/modules/sources/sources.controller.js';
import { makeZip } from './zip-writer.js';
import { READABLE } from './file-reading/pdf-fixtures.js';

const pdf = READABLE['three-pages']!();
const zipOf = (names: string[]) => makeZip(names.map(name => ({ name, data: Buffer.from(`<x>${name}</x>`) })));

describe('recognising a file by its content (ADR-0025 §1)', () => {
  test('a PDF is a PDF whatever its name says, and the name that disagrees is noticed (§12 test 12)', () => {
    for (const name of ['report.pdf', 'report.txt', 'notes.md', 'report', 'photo.png']) {
      const found = recogniseFile(pdf, name);
      assert.equal(found.handling, 'read', name);
      assert.equal(found.mediaType, PDF, name);
      assert.equal(found.nameDisagrees, name !== 'report.pdf' && name !== 'report', name);
    }
  });

  test('a file that starts with another kind\'s signature is that kind, even with a PDF inside its first kilobyte', () => {
    // An export ZIP that stores a PDF uncompressed near its start is an archive (the import library reads it as one).
    const zip = makeZip([{ name: 'a.json', data: '[]' }, { name: 'docs/report.pdf', data: pdf }]);
    assert.ok(zip.subarray(0, 1024).includes('%PDF-'));
    assert.deepEqual(recogniseFile(zip, 'export.zip'), { handling: 'refused', mediaType: 'application/zip', reason: null, nameDisagrees: false });
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from(' %PDF-1.7 '), Buffer.alloc(512, 7)]);
    assert.equal(recogniseFile(ole, 'old.doc').reason, 'locked');
    // A reader still accepts some bytes before "%PDF-" in a file that starts with no other signature.
    assert.equal(recogniseFile(Buffer.concat([Buffer.from('junk before\n'), pdf]), 'report.pdf').mediaType, PDF);
  });

  test('text is text whatever its name says, and keeps the type of a text name', () => {
    const text = Buffer.from('# Notes\n\nCafé — naïve façade.\n');
    assert.deepEqual(recogniseFile(text, 'notes.md'), { handling: 'text', mediaType: 'text/markdown', reason: null, nameDisagrees: false });
    assert.deepEqual(recogniseFile(text, 'prices.csv'), { handling: 'text', mediaType: 'text/csv', reason: null, nameDisagrees: false });
    const named = recogniseFile(text, 'report.pdf');
    assert.equal(named.handling, 'text');
    assert.equal(named.mediaType, 'text/plain');
    assert.equal(named.nameDisagrees, true);
  });

  test('a character cut by the end of the first bytes is still text; a NUL or a control character is not', () => {
    const long = Buffer.from('é'.repeat(3000)); // 6,000 bytes: the 4,096th byte cuts a character in two
    assert.equal(recogniseFile(long.subarray(0, 4096), 'a.txt', false).handling, 'text');
    assert.equal(recogniseFile(Buffer.from('text\u0000more'), 'a.txt').handling, 'refused');
    assert.equal(recogniseFile(Buffer.from([0x41, 0x01, 0x42]), 'a.txt').handling, 'refused');
    assert.equal(recogniseFile(Buffer.from([0xff, 0xfe, 0x41, 0x00]), 'a.txt').handling, 'refused', 'UTF-16 is not read as text');
  });

  test('Office Open XML packages are read once their extractor is registered; the first part, else the name, says which', () => {
    assert.equal(recogniseFile(zipOf(['word/document.xml', '[Content_Types].xml']), 'x.bin').mediaType, DOCX);
    assert.equal(recogniseFile(zipOf(['xl/workbook.xml']), 'x.docx').mediaType, XLSX);
    assert.equal(recogniseFile(zipOf(['xl/workbook.xml']), 'x.docx').nameDisagrees, true);
    assert.equal(recogniseFile(zipOf(['[Content_Types].xml', 'ppt/presentation.xml']), 'deck.pptx').mediaType, PPTX);
    assert.equal(recogniseFile(zipOf(['[Content_Types].xml', 'xl/workbook.xml']), 'book.xlsm').mediaType, XLSX);
    assert.equal(recogniseFile(zipOf(['_rels/.rels']), 'x.docx').handling, 'read');
  });

  test('other archives are refused, OpenDocument and EPUB kept, whatever their names', () => {
    assert.equal(recogniseFile(zipOf(['photos/a.jpg']), 'report.docx').handling, 'refused');
    const odt = makeZip([{ name: 'mimetype', data: Buffer.from('application/vnd.oasis.opendocument.text') }, { name: 'content.xml', data: Buffer.from('<x/>') }]);
    assert.deepEqual(recogniseFile(odt, 'a.odt'), {
      handling: 'kept', mediaType: 'application/vnd.oasis.opendocument.text', reason: 'type_not_read', nameDisagrees: false,
    });
    const epub = makeZip([{ name: 'mimetype', data: Buffer.from('application/epub+zip') }]);
    assert.equal(recogniseFile(epub, 'book.zip').mediaType, 'application/epub+zip');
    const other = makeZip([{ name: 'mimetype', data: Buffer.from('application/x-something') }]);
    assert.equal(recogniseFile(other, 'a.odt').handling, 'refused');
  });

  test('an OLE file is locked or old; a saved Outlook message is kept', () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    assert.deepEqual(recogniseFile(ole, 'old.doc'), { handling: 'kept', mediaType: 'application/msword', reason: 'locked', nameDisagrees: false });
    assert.deepEqual(recogniseFile(ole, 'locked.docx'), { handling: 'kept', mediaType: 'application/x-ole-storage', reason: 'locked', nameDisagrees: false });
    assert.equal(recogniseFile(ole, 'mail.msg').reason, 'type_not_read');
  });

  test('pictures are kept, not read; sound, video, programs and unknown bytes are refused', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    assert.deepEqual(recogniseFile(png, 'scan.pdf'), { handling: 'kept', mediaType: 'image/png', reason: 'type_not_read', nameDisagrees: true });
    assert.equal(recogniseFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), 'a.jpg').mediaType, 'image/jpeg');
    assert.equal(recogniseFile(Buffer.from('GIF89a....'), 'a.gif').mediaType, 'image/gif');
    assert.equal(recogniseFile(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '), 'a.webp').mediaType, 'image/webp');
    assert.equal(recogniseFile(Buffer.from('\u0000\u0000\u0000\u0018ftypheic\u0000\u0000\u0000\u0000'), 'a.heic').mediaType, 'image/heic');
    assert.equal(recogniseFile(Buffer.from('\u0000\u0000\u0000\u0018ftypisom\u0000\u0000\u0000\u0000'), 'a.mp4').handling, 'refused', 'video');
    assert.equal(recogniseFile(Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEfmt '), 'a.wav').handling, 'refused', 'sound');
    assert.equal(recogniseFile(Buffer.from('MZ\u0090\u0000\u0003\u0000'), 'setup.exe').handling, 'refused', 'a program');
    assert.equal(recogniseFile(Buffer.from([0x1f, 0x8b, 0x08, 0x00]), 'a.gz').handling, 'refused', 'an archive');
    assert.equal(recogniseFile(Buffer.from('{\\rtf1\\ansi Hello}'), 'a.rtf').mediaType, 'application/rtf');
    assert.equal(recogniseFile(Buffer.from('{\\rtf1\\ansi Hello}'), 'a.rtf').handling, 'kept');
    assert.equal(recogniseFile(Buffer.from('From: a@example.invalid\nSubject: hi\n\nBody\n'), 'mail.eml').handling, 'kept');
    assert.equal(recogniseFile(Buffer.alloc(0), 'empty.txt').handling, 'refused');
  });

  test('a download is named by POII; the file\'s own name only percent-encoded, so it cannot break the header', () => {
    assert.equal(extensionFor(PDF), 'pdf');
    assert.equal(extensionFor('application/x-unknown'), 'bin');
    const sha256 = 'a'.repeat(64);
    assert.equal(downloadDisposition({ sha256, mediaType: 'application/json' }), `attachment; filename="original-${'a'.repeat(16)}.json"`);
    assert.equal(downloadDisposition({ sha256, mediaType: PDF, fileName: null }), `attachment; filename="original-${'a'.repeat(16)}.pdf"`);
    const hostile = downloadDisposition({ sha256, mediaType: PDF, fileName: 'C:\\x\\Préis "list"\r\nSet-Cookie: a=b;.pdf' });
    assert.equal(hostile, `attachment; filename="original-${'a'.repeat(16)}.pdf"; filename*=UTF-8''Pr%C3%A9is%20%22list%22Set-Cookie%3A%20a%3Db%3B.pdf`);
    assert.ok(!/[\r\n]/.test(hostile));
  });
});
