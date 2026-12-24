import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RevisionMeta, RevisionView, SourceDetail } from '@poii/contracts';
import { LONG_VALUE, detailsParam, formatWords, originEntries, versionRows, withReadingText } from '../src/lib/reader-details';

test('the details panel opens only on details=1', () => {
  assert.equal(detailsParam('1'), true);
  for (const value of [undefined, '', '0', 'true', 'yes']) assert.equal(detailsParam(value), false);
});

test('a media type is said in words; one POII has no words for is shown as it is', () => {
  assert.equal(formatWords('text/plain'), 'Plain text');
  assert.equal(formatWords('text/markdown'), 'Markdown text');
  assert.equal(formatWords('Text/Markdown; charset=utf-8'), 'Markdown text');
  assert.equal(formatWords('application/json'), 'JSON');
  assert.equal(formatWords('application/x-made-up'), 'application/x-made-up');
});

test('origin entries are listed as the details page lists them: every entry with a value, text as it is, the rest as JSON', () => {
  assert.deepEqual(originEntries(null), []);
  assert.deepEqual(
    originEntries({ importedFrom: 'chatgpt-export', fileName: '', exportedAt: null, messageCount: 3, attribution: { assistant: { actorName: 'ChatGPT' } }, sample: false }),
    [
      { name: 'importedFrom', value: 'chatgpt-export' },
      { name: 'messageCount', value: '3' },
      { name: 'attribution', value: '{"assistant":{"actorName":"ChatGPT"}}' },
      { name: 'sample', value: 'false' },
    ],
  );
  assert.ok(LONG_VALUE >= 100);
});

test('versions are listed newest first, the newest and the one being read named', () => {
  const revision = (id: string, revisionNo: number, note: string | null): RevisionMeta => ({
    id, revisionNo, note, contentSha256: 'a'.repeat(64), byteLength: 10, lineCount: 1, createdAt: `2026-03-0${revisionNo}T09:00:00.000Z`, createdByActorId: 'actor',
    original: null, textMadeBy: null,
  });
  const rows = versionRows([revision('r1', 1, null), revision('r3', 3, 'Corrected the price'), revision('r2', 2, null)], 'r3', 'r1');
  assert.deepEqual(rows.map(r => [r.no, r.newest, r.reading, r.note]), [
    [3, true, false, 'Corrected the price'],
    [2, false, false, null],
    [1, false, true, null],
  ]);
});

test('Details\' source takes the reading\'s text when the API left it out; read again when the versions differ', () => {
  const rev = (id: string, contentText: string) => ({ id, contentText }) as unknown as RevisionView;
  const source = { id: 's', currentRevision: rev('r2', '') } as unknown as SourceDetail;
  assert.equal(withReadingText({ source, textLeftOut: true }, rev('r2', 'The text.'))?.data.currentRevision.contentText, 'The text.');
  // A new version saved between the reading and the context: the reading holds r1, the API left out r2's text.
  assert.equal(withReadingText({ source, textLeftOut: true }, rev('r1', 'Older.')), null);
  const sent = { ...source, currentRevision: rev('r2', 'Sent.') } as SourceDetail;
  assert.deepEqual(withReadingText({ source: sent, textLeftOut: false }, rev('r1', 'Older.')), { ok: true, data: sent }, 'text sent: as sent');
});
