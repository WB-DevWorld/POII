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
