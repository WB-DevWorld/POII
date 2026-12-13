import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEPT_KINDS, keptFileKind, readTextUpload, uploadRefusal, uploadRefusalCode, type UploadReading, type UploadRefused } from '../src/lib/upload';

// Whether a file chosen in "Add a source" or "Add a revision" is text POII can keep. The file is judged by its bytes,
// never by its name: whatever is saved as a source stays as it is, so a PDF or a picture read as text would be broken
// characters for good. Every sample here is made up in this file.

const utf8 = (text: string) => new TextEncoder().encode(text);
const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap(part => (typeof part === 'string' ? [...utf8(part)] : part)));
const utf16le = (text: string, mark = true) => {
  const out = mark ? [0xff, 0xfe] : [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) & 0xff, text.charCodeAt(i) >> 8);
  return Uint8Array.from(out);
};
const utf16be = (text: string) => {
  const out = [0xfe, 0xff];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) >> 8, text.charCodeAt(i) & 0xff);
  return Uint8Array.from(out);
};

function refusedReading(reading: UploadReading): UploadRefused {
  assert.equal(reading.ok, false, 'the file must be refused');
  return reading as UploadRefused;
}
const accepted = (reading: UploadReading): string => {
  assert.deepEqual({ ok: reading.ok, reason: reading.ok ? undefined : reading.reason }, { ok: true, reason: undefined });
  return (reading as { text: string }).text;
};

// A PDF with nothing but plain letters in it: the check that came before (a zero character in the text) let it through.
const PDF_PLAIN = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
/** The start of a ZIP whose first entry has this name, as a .docx or an export has. */
const zip = (entry: string) => bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0, 0, 0x21, 0, 1, 2, 3, 4, 9, 0, 0, 0, 9, 0, 0, 0, entry.length, 0, 0, 0], entry, [0xb5, 0x55, 0x30, 0x23]);

test('a PDF is refused by its opening bytes, also when it holds only plain letters or is named .txt', () => {
  assert.deepEqual(readTextUpload(utf8(PDF_PLAIN)), { ok: false, reason: 'kind', kind: 'pdf' });
  assert.deepEqual(readTextUpload(bytes('%PDF-1.7\n%', [0xe2, 0xe3, 0xcf, 0xd3], '\n1 0 obj\n')), { ok: false, reason: 'kind', kind: 'pdf' });
  assert.deepEqual(readTextUpload(bytes('%PDF-2.0\n', [0, 1, 2, 3])), { ok: false, reason: 'kind', kind: 'pdf' });
  // Notes about PDF files are text.
  assert.equal(accepted(readTextUpload(utf8('%PDF- is how a PDF file starts.\n'))), '%PDF- is how a PDF file starts.\n');
  assert.equal(accepted(readTextUpload(utf8('A PDF starts with %PDF-1.7 on its first line.\n'))), 'A PDF starts with %PDF-1.7 on its first line.\n');
});

test('Word, Excel and PowerPoint files are refused as office files; another ZIP as a ZIP', () => {
  assert.deepEqual(readTextUpload(zip('[Content_Types].xml')), { ok: false, reason: 'kind', kind: 'office' });
  assert.deepEqual(readTextUpload(bytes([0x50, 0x4b, 0x03, 0x04, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x2e, 0, 0, 0, 0x2e, 0, 0, 0, 8, 0, 0, 0], 'mimetypeapplication/vnd.oasis.opendocument.text')), { ok: false, reason: 'kind', kind: 'office' });
  assert.deepEqual(readTextUpload(bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])), { ok: false, reason: 'kind', kind: 'office' });
  assert.deepEqual(readTextUpload(zip('conversations.json')), { ok: false, reason: 'kind', kind: 'zip' });
  assert.deepEqual(readTextUpload(bytes([0x50, 0x4b, 0x05, 0x06], new Array<number>(18).fill(0))), { ok: false, reason: 'kind', kind: 'zip' });
  // The four bytes alone, with a .zip or a .md name: still a ZIP.
  assert.deepEqual(readTextUpload(bytes('PK', [3, 4])), { ok: false, reason: 'kind', kind: 'zip' });
});

test('pictures, recordings and archives are refused, and named when their opening bytes say what they are', () => {
  assert.deepEqual(readTextUpload(Uint8Array.from(PNG)), { ok: false, reason: 'kind', kind: 'picture' });
  // A JPEG and a gzip file with no zero byte in them: the earlier check stored these as text.
  assert.deepEqual(readTextUpload(bytes([0xff, 0xd8, 0xff, 0xdb, 0x43, 0x01, 0x08, 0x06, 0x06, 0x07])), { ok: false, reason: 'kind', kind: 'picture' });
  assert.deepEqual(readTextUpload(bytes([0x1f, 0x8b, 0x08, 0x08, 0x12, 0x34, 0x56, 0x78, 0x02, 0x03], 'ab')), { ok: false, reason: 'kind', kind: 'archive' });
  assert.deepEqual(readTextUpload(bytes('GIF89a', [0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00])), { ok: false, reason: 'kind', kind: 'picture' });
  assert.deepEqual(readTextUpload(bytes('RIFF', [0x24, 0x00, 0x00, 0x00], 'WEBPVP8 ')), { ok: false, reason: 'kind', kind: 'picture' });
  assert.deepEqual(readTextUpload(bytes('RIFF', [0x24, 0x08, 0x00, 0x00], 'WAVEfmt ', [0x10, 0, 0, 0])), { ok: false, reason: 'kind', kind: 'sound_or_video' });
  assert.deepEqual(readTextUpload(bytes([0, 0, 0, 0x20], 'ftypisom', [0, 0, 2, 0])), { ok: false, reason: 'kind', kind: 'sound_or_video' });
  assert.deepEqual(readTextUpload(bytes([0, 0, 0, 0x18], 'ftypheic', [0, 0, 0, 0])), { ok: false, reason: 'kind', kind: 'picture' });
  assert.deepEqual(readTextUpload(bytes('ID3', [0x04, 0x00, 0x00, 0x00, 0x00, 0x02, 0x01])), { ok: false, reason: 'kind', kind: 'sound_or_video' });
  assert.deepEqual(readTextUpload(bytes([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04])), { ok: false, reason: 'kind', kind: 'archive' });
  assert.deepEqual(readTextUpload(bytes('{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Arial;}}\\f0\\fs24 Minutes of the meeting}')), { ok: false, reason: 'kind', kind: 'rich_text' });
  // No kind known here: a zero byte, or bytes that are no text in any encoding.
  assert.deepEqual(readTextUpload(bytes('abc', [0], 'def')), { ok: false, reason: 'binary' });
  assert.deepEqual(readTextUpload(bytes([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00])), { ok: false, reason: 'binary' });
  assert.deepEqual(readTextUpload(Uint8Array.from({ length: 400 }, (_, i) => (i % 2 ? 0x90 + (i % 7) : 0x01 + (i % 8)))), { ok: false, reason: 'binary' });
});

test('letters that also open a picture or a recording do not refuse a text file', () => {
  for (const text of ['GIF89a is the version of GIF with animation.\n', 'RIFF is a container; WAVE and AVI are RIFF files.\n', 'BMW called back about the lease.\n', 'ID3 tags hold the title of a song.\n', 'The ftyp box comes first in an MP4 file.\n', 'OggS marks a page.\n', 'PK is short for Phil Katz.\n', '{\\rtf is how rich text starts.\n']) {
    assert.equal(accepted(readTextUpload(utf8(text))), text);
  }
  // In an older encoding it is refused for the encoding, not called a picture.
  assert.deepEqual(readTextUpload(bytes('BMW called: the caf', [0xe9], ' is booked.\n')), { ok: false, reason: 'not_utf8' });
});

test('text that is not saved as UTF-8 is refused, and says how it is saved when the file shows it', () => {
  assert.deepEqual(readTextUpload(utf16le('Decision: ship on Friday.\r\n')), { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' });
  assert.deepEqual(readTextUpload(utf16be('Decision: ship on Friday.\r\n')), { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' });
  // One line of Chinese in UTF-16 has no zero byte at all: the earlier check stored it as broken characters.
  assert.deepEqual(readTextUpload(utf16le('中文决定')), { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' });
  // UTF-16 without the mark at its start.
  assert.deepEqual(readTextUpload(utf16le('Decision: ship on Friday.\r\nOwner: the owner.\r\n', false)), { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' });
  assert.deepEqual(readTextUpload(bytes([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])), { ok: false, reason: 'not_utf8', savedAs: 'UTF-32' });
  // Windows-1252 or Latin-1: "café" with one byte for the é.
  assert.deepEqual(readTextUpload(bytes('The caf', [0xe9], ' meeting moved to 10:00.\n')), { ok: false, reason: 'not_utf8' });
  // UTF-8 cut in the middle of a character, or with a byte UTF-8 never holds.
  assert.deepEqual(readTextUpload(utf8('Price: 12 €').subarray(0, -1)), { ok: false, reason: 'not_utf8' });
  assert.deepEqual(readTextUpload(bytes('ok ', [0xc0, 0xaf], ' ok')), { ok: false, reason: 'not_utf8' });
});

test('UTF-8 text is accepted exactly as File.text() reads it: with a mark at the start, other scripts and emoji', async () => {
  const samples = [
    'Plain notes.\nSecond line.\n',
    '﻿# Notes\r\nSaved by Notepad with a mark at the start.\r\n',
    'Ελληνικά, Русский, עברית, العربية, हिन्दी, 中文, 日本語, 한국어\n',
    'Shipped 🚀 and approved 👍🏽 by the family 👨‍👩‍👧‍👦. Flag: 🇩🇪\n',
    'Zażółć gęślą jaźń: naïve café, 12 €, “quoted” … and a soft­hyphen, a no-break space, a line separator.\n',
    '{"decisions":[{"text":"Ship on Friday","by":"the owner"}]}',
    'a',
  ];
  for (const sample of samples) {
    const data = utf8(sample);
    const text = accepted(readTextUpload(data));
    assert.equal(text, await new Blob([data]).text());
    // The mark at the start is not part of the text, as before; everything else is kept as written.
    assert.equal(text, sample.replace(/^﻿/, ''));
    assert.ok(!text.includes('�'));
  }
  // A long text in another script, cut nowhere: the whole file is read, not a part of it.
  const long = 'Решение: отгрузка в пятницу. 决定：周五发货。\n'.repeat(20_000);
  assert.equal(accepted(readTextUpload(utf8(long))), long);
});

test('a text file with a stray control character is still text; a file that is mostly control characters is not', () => {
  for (const sample of [
    'Page one\fPage two\n', // form feed
    'Minutes\u0008 of the meeting\n', // a backspace left by a terminal
    'x\u0001', // two characters, one of them a control character
    'build \u001b[32mpassed\u001b[0m\n'.repeat(500), // colours from a terminal
    'col1\tcol2\u000bcol3\r\n',
    `${'An ordinary line of the log.\n'.repeat(40)}\u0007\u0007\u0007\u0007\u0007\u0007`, // six bells in 1,100 characters
  ]) {
    assert.equal(accepted(readTextUpload(utf8(sample))), sample);
  }
  assert.deepEqual(readTextUpload(utf8('\u0001\u0002\u0003\u0004\u0005\u0006\u0007\u0008\u000e\u000fab')), { ok: false, reason: 'binary' });
  assert.deepEqual(readTextUpload(utf8('\u0010\u0011\u0012\u0013\u0014 header '.repeat(30))), { ok: false, reason: 'binary' });
  // A zero character cannot be stored at all, however little of it there is.
  assert.deepEqual(readTextUpload(utf8(`${'A line of text.\n'.repeat(100)}\u0000`)), { ok: false, reason: 'binary' });
});

test('an empty file is said to be empty, and so is one with only spaces, line ends or the mark at the start', () => {
  for (const data of [new Uint8Array(), utf8('  \r\n\t\n'), utf8('﻿'), utf8('﻿\n')]) {
    assert.deepEqual(readTextUpload(data), { ok: false, reason: 'empty' });
  }
});

test('each refusal says what is wrong, that nothing was saved, and how to bring the text in (ADR-0014 §3)', () => {
  const refusals: [string, UploadRefused][] = [
    ['report.pdf', { ok: false, reason: 'kind', kind: 'pdf' }],
    ['minutes.docx', { ok: false, reason: 'kind', kind: 'office' }],
    ['export.zip', { ok: false, reason: 'kind', kind: 'zip' }],
    ['whiteboard.png', { ok: false, reason: 'kind', kind: 'picture' }],
    ['call.mp3', { ok: false, reason: 'kind', kind: 'sound_or_video' }],
    ['notes.tar.gz', { ok: false, reason: 'kind', kind: 'archive' }],
    ['letter.rtf', { ok: false, reason: 'kind', kind: 'rich_text' }],
    ['notes.txt', { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' }],
    ['old.txt', { ok: false, reason: 'not_utf8' }],
    ['data.bin', { ok: false, reason: 'binary' }],
    ['blank.md', { ok: false, reason: 'empty' }],
  ];
  const seen = new Set<string>();
  for (const [name, refused] of refusals) {
    const message = uploadRefusal(name, refused);
    assert.ok(message.startsWith(`"${name}" is `), message);
    assert.match(message, /Nothing was saved/);
    assert.match(message, /paste|choose|Import/);
    assert.doesNotMatch(message, /undefined|binary|signature|magic|MIME|byte/i, message);
    assert.ok(message.length < 480, `${message.length} characters: ${message}`);
    seen.add(message);
    assert.equal(uploadRefusalCode(refused), refused.reason === 'empty' ? 'file_empty' : 'file_not_text');
  }
  assert.equal(seen.size, refusals.length, 'each kind of refusal has its own words');

  assert.equal(
    uploadRefusal('report.pdf', { ok: false, reason: 'kind', kind: 'pdf' }),
    '"report.pdf" is a PDF, and this source is text, so a new version of it must be text too. Nothing was saved. Bring the file in as a source of its own under "Add a source", or copy its text and paste it here.',
  );
  assert.equal(uploadRefusal('blank.md', { ok: false, reason: 'empty' }), '"blank.md" is empty: there is no text in it. Nothing was saved. Choose a file with text in it, or paste the text here.');
  // A ZIP may be a chat export: the message names the way in for one.
  assert.match(uploadRefusal('export.zip', { ok: false, reason: 'kind', kind: 'zip' }), /If it is a ChatGPT or Claude export, bring it in under Import \("Bring in an export or files"\)/);
  assert.match(uploadRefusal('notes.txt', { ok: false, reason: 'not_utf8', savedAs: 'UTF-16' }), /is text, but it is saved as UTF-16, and POII reads only UTF-8 today/);
  assert.match(uploadRefusal('old.txt', { ok: false, reason: 'not_utf8' }), /saved as something other than UTF-8/);
});

test('the file name in a message is shown as text of a sensible length, with no control characters', () => {
  const pdf: UploadRefused = { ok: false, reason: 'kind', kind: 'pdf' };
  assert.ok(uploadRefusal(`${'a'.repeat(300)}.pdf`, pdf).startsWith(`"${'a'.repeat(79)}…" is a PDF`));
  assert.ok(uploadRefusal('re\u0000port\r\n.pdf', pdf).startsWith('"report.pdf" is a PDF'));
  assert.ok(uploadRefusal('', pdf).startsWith('The file is a PDF'));
});

test('ADR-0025 §1: a PDF, an office file, a picture, RTF and an e-book are kept as files; sound, video, archives and text are not', () => {
  assert.deepEqual([...KEPT_KINDS].sort(), ['ebook', 'office', 'pdf', 'picture', 'rich_text']);
  assert.deepEqual(readTextUpload(bytes([0x50, 0x4b, 0x03, 0x04, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x14, 0, 0, 0, 0x14, 0, 0, 0, 8, 0, 0, 0], 'mimetypeapplication/epub+zip')), { ok: false, reason: 'kind', kind: 'ebook' });
  // From the first bytes alone, as the browser reads them before sending a file in parts.
  assert.equal(keptFileKind(utf8(PDF_PLAIN)), 'pdf');
  assert.equal(keptFileKind(zip('[Content_Types].xml')), 'office');
  assert.equal(keptFileKind(bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])), 'office');
  assert.equal(keptFileKind(Uint8Array.from(PNG)), 'picture');
  assert.equal(keptFileKind(bytes('GIF89a', [1, 0, 1, 0, 0x80, 0, 0])), 'picture');
  assert.equal(keptFileKind(bytes('{\\rtf1\\ansi hello}')), 'rich_text');
  // Refused kinds, text and nothing at all are not kept as files.
  assert.equal(keptFileKind(zip('conversations.json')), null);
  assert.equal(keptFileKind(bytes([0x1f, 0x8b, 0x08, 0x08, 0x12, 0x34, 0x56, 0x78, 0x02, 0x03])), null);
  assert.equal(keptFileKind(bytes('OggS', [0, 2, 0, 0])), null);
  assert.equal(keptFileKind(utf8('GIF89a is how a GIF picture starts.\n')), null);
  assert.equal(keptFileKind(utf8('# Notes\n\nThe depot opens at 07:00.\n')), null);
  // A sample cut in the middle of a character is still text.
  assert.equal(keptFileKind(utf8('Café ☕').subarray(0, 8)), null);
  assert.equal(keptFileKind(new Uint8Array(0)), null);
});
