// Which files in an export archive the import library reads as conversations (ADR-0015 §4): conversations.json, or
// the numbered files a current ChatGPT export splits its conversations into, in any folder, whatever their case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isConversationsEntry } from '../src/modules/import-library/zip.js';

test('conversations.json and the numbered split files are read as conversations, in any folder and any case', () => {
  for (const name of [
    'conversations.json', 'Conversations.JSON', 'conversations-000.json', 'conversations-001.json', 'conversations-7.json',
    'conversations-0123456789.json', 'export/conversations-000.json', 'a/b/c/CONVERSATIONS-012.JSON', '../escape/conversations-003.json',
  ]) assert.equal(isConversationsEntry(name), true, name);
});

test('other files with "conversations" in the name are not read as conversations', () => {
  for (const name of [
    'conversations-abc.json', 'my-conversations-000.json', 'shared_conversations.json', 'conversations-.json', 'conversations_000.json',
    'conversations-000.json.bak', 'conversations-000.jsonl', 'conversations-0x1.json', 'conversations-1a.json', 'conversations-١٢.json',
    'conversations-000.json/', 'conversations-000/notes.json', 'conversations.json.zip', 'conversations', '',
  ]) assert.equal(isConversationsEntry(name), false, name);
});

test('ADR-0025 §9: text documents include .csv and .tsv; PDFs and office files are not read by their names', async () => {
  const { documentMediaType, isDocumentName, unreadKind } = await import('../src/domain/export-library.js');
  for (const name of ['notes.md', 'a/b/Plan.MARKDOWN', 'x.txt', 'x.text', 'prices.csv', 'prices.TSV']) assert.equal(isDocumentName(name), true, name);
  for (const name of ['report.pdf', 'plan.docx', 'sheet.xlsx', 'deck.pptx', 'notes.md.pdf', 'csv']) assert.equal(isDocumentName(name), false, name);
  assert.deepEqual(['a.md', 'a.markdown', 'a.csv', 'a.tsv', 'a.txt', 'a.text'].map(documentMediaType), [
    'text/markdown', 'text/markdown', 'text/csv', 'text/tab-separated-values', 'text/plain', 'text/plain',
  ]);
  // What was not read: by the content's kind when it decides, otherwise by the name, as before.
  assert.equal(unreadKind('plan.docx', 'office'), 'Word, Excel and PowerPoint files (not read yet)');
  assert.equal(unreadKind('old.doc', 'locked'), 'old or password-protected office files');
  assert.equal(unreadKind('notes.md', 'picture'), 'images');
  assert.equal(unreadKind('book.epub', 'kept'), 'other documents POII does not read yet (OpenDocument, RTF, EPUB, e-mail)');
  assert.equal(unreadKind('huge.pdf', 'too_large'), 'PDFs and office files too large to keep');
  assert.equal(unreadKind('photo.png'), 'images');
  assert.equal(unreadKind('chat.html'), 'the export\'s own web page (chat.html)');
  assert.equal(unreadKind('user.json'), 'other JSON files (account, feedback, shared links)');
  assert.equal(unreadKind('report.pdf'), 'other files', 'a name alone never says "PDF": a PDF by its content is read');
});
