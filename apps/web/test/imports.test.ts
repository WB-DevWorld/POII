// #20 conversation import: the /imports page's selection and file helpers. Pure; nothing mocked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkExportFile, formatSpan, isSelectable, MAX_EXPORT_FILE_BYTES, MAX_SELECTED, NOT_AN_EXPORT_TEXT, notAnExport, orderedSelection, parseExportText,
  toggleSelection,
} from '../src/app/imports/logic';
import { uploadName, uploadProvider, uploadSummary } from '../src/app/imports/library/naming';

const rows = [
  { id: 'a', importState: 'new' as const },
  { id: 'b', importState: 'unchanged' as const },
  { id: 'c', importState: 'deleted' as const },
  { id: 'd', importState: 'changed' as const },
];

test('selection keeps file order, ignores unknown and deleted conversations, and unchecks', () => {
  let selected = toggleSelection(rows, [], 'd', true);
  selected = toggleSelection(rows, selected, 'a', true);
  assert.deepEqual(selected, ['a', 'd']);
  assert.deepEqual(toggleSelection(rows, selected, 'c', true), ['a', 'd'], 'a deleted conversation cannot be selected');
  assert.deepEqual(toggleSelection(rows, selected, 'zzz', true), ['a', 'd'], 'an id not in the file is ignored');
  assert.deepEqual(toggleSelection(rows, selected, 'a', true), ['a', 'd'], 'checking twice changes nothing');
  assert.deepEqual(toggleSelection(rows, selected, 'a', false), ['d']);
  assert.deepEqual(orderedSelection(rows, ['d', 'c', 'x', 'b']), ['b', 'd']);
  assert.equal(isSelectable(rows[2]!), false);
});

test('selection never grows beyond the per-import limit', async () => {
  const contracts = await import('@poii/contracts');
  assert.equal(MAX_SELECTED, contracts.CONVERSATION_IMPORT_MAX_SELECTED);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, importState: 'new' as const }));
  let selected: string[] = [];
  for (const row of many) selected = toggleSelection(many, selected, row.id, true);
  assert.equal(selected.length, MAX_SELECTED);
  assert.deepEqual(selected.slice(-1), ['c49']);
  assert.deepEqual(toggleSelection(rows, ['a', 'b'], 'd', true, 2), ['a', 'b']);
  assert.deepEqual(toggleSelection(rows, ['a', 'b'], 'b', false, 2), ['a']);
});

test('file checks: missing, empty, too large, not JSON', () => {
  assert.match(checkExportFile(null)!, /Choose/);
  assert.match(checkExportFile({ name: 'conversations.json', size: 0 })!, /empty/);
  assert.match(checkExportFile({ name: 'conversations.json', size: MAX_EXPORT_FILE_BYTES + 1 })!, /limit is 50 MB/);
  assert.equal(checkExportFile({ name: 'conversations.json', size: 1024 }), null);
  assert.deepEqual(parseExportText('[{"uuid":"x"}]'), { ok: true, data: [{ uuid: 'x' }] });
  assert.equal(parseExportText('{not json').ok, false);
});

test('date span in UTC: range, single day, unknown', () => {
  assert.equal(formatSpan('2026-03-02T09:14:00.000Z', '2026-03-04T23:59:00.000Z'), '2 Mar 2026 – 4 Mar 2026');
  assert.equal(formatSpan('2026-03-02T09:14:00.000Z', '2026-03-02T23:00:00.000Z'), '2 Mar 2026');
  assert.equal(formatSpan(null, null), 'dates not known');
});

test('a file that is not an export is named plainly, with where it does come in', () => {
  assert.equal(notAnExport('conversations.json'), null);
  assert.equal(notAnExport('CONVERSATIONS.JSON'), null);
  assert.equal(notAnExport('export-2026-11-30.zip'), 'zip');
  assert.equal(notAnExport('Plant sale chat.md'), 'other');
  assert.equal(notAnExport('notes.txt'), 'other');
  assert.equal(notAnExport('no-extension'), 'other');
  assert.match(NOT_AN_EXPORT_TEXT.zip, /import library/);
  assert.match(NOT_AN_EXPORT_TEXT.other, /not a ChatGPT or Claude export/);
  assert.match(NOT_AN_EXPORT_TEXT.other, /pasting or uploading/);
});

// An upload of the import library named in words (New look): the assistant and the day, the file names elsewhere.
test('an upload is named by its assistant and its day when known', () => {
  const at = '2026-12-02T10:00:00.000Z';
  const batch = (conversations: number, documents: number, providers: string[] = []) => ({
    createdAt: at, counts: { conversations, documents }, projects: providers.map(provider => ({ provider })),
  });
  assert.equal(uploadName(batch(2, 0), 'chatgpt'), 'ChatGPT export of 2 Dec 2026');
  assert.equal(uploadName(batch(2, 1), 'claude'), 'Claude export of 2 Dec 2026');
  assert.equal(uploadName(batch(2, 0), null), 'Export of 2 Dec 2026');
  assert.equal(uploadName(batch(2, 0), 'someone_else'), 'Export of 2 Dec 2026');
  assert.equal(uploadName(batch(0, 3), null), 'Files of 2 Dec 2026');
  assert.equal(uploadName(batch(0, 0), null), 'Upload of 2 Dec 2026');
  // The export's projects say which assistant before the first conversation does.
  assert.equal(uploadProvider(batch(2, 0, ['claude']), 'chatgpt'), 'claude');
  assert.equal(uploadProvider(batch(2, 0), 'chatgpt'), 'chatgpt');
  assert.equal(uploadProvider(batch(2, 0)), null);
});

test('what an upload holds and how far it has come is one sentence', () => {
  const progress = (total: number, undecided: number, imported = 0, reviewed = 0) => ({ total, undecided, imported, reviewed });
  assert.equal(uploadSummary({ conversations: 2, documents: 1 }, progress(3, 3)), '2 conversations and 1 document: none decided yet.');
  assert.equal(uploadSummary({ conversations: 1, documents: 0 }, progress(1, 0, 1, 0)), '1 conversation: 1 of 1 decided, 1 imported, 0 of 1 reviewed.');
  assert.equal(uploadSummary({ conversations: 0, documents: 2 }, progress(2, 1)), '2 documents: 1 of 2 decided.');
  assert.equal(uploadSummary({ conversations: 0, documents: 0 }, progress(0, 0)), '0 conversations: nothing to decide.');
});
