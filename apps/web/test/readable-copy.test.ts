import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReadingView, TextMadeBy } from '@poii/contracts';
import { backView, marksCount, readableAgain, readableAgainOf, readableCopyJobHref, readableCopyPath, readableCopyProblem, readerHref, reanchoredRows } from '../src/lib/readable-copy';
import { problemWords } from '../src/lib/format';

// When the Reader offers a new readable copy of a conversation from its raw export (ADR-0023 §8), and the addresses
// and words of the page that asks first. The pages themselves: test/readable-copy.spec.ts.

const ID = '11111111-1111-4111-8111-111111111111';
const JOB = '22222222-2222-4222-8222-222222222222';
const made = (version: number, currentVersion?: number): TextMadeBy => ({ name: 'poii.conversation-import', version, ...(currentVersion === undefined ? {} : { currentVersion }) });

function reading(opts: { textMadeBy?: TextMadeBy | null; isCurrent?: boolean; original?: boolean } = {}): Pick<ReadingView, 'source' | 'revision'> {
  const { textMadeBy = made(1, 2), isCurrent = true, original = true } = opts;
  return {
    source: { id: ID, kind: 'import', origin: { importedFrom: 'chatgpt-export', format: 'poii.conversation-import' } } as unknown as ReadingView['source'],
    revision: {
      id: ID, isCurrent,
      original: original ? { sha256: 'a'.repeat(64), byteLength: 400, mediaType: 'application/json' } : null,
      textMadeBy: original ? textMadeBy : null,
    } as unknown as ReadingView['revision'],
  };
}

test('offered only when the raw export is held and an older version of the importer made the readable copy', () => {
  assert.deepEqual(readableAgain(made(1, 2), true), { name: 'poii.conversation-import', from: 1, to: 2 });
  assert.equal(readableAgain(made(2, 2), true), null, 'made by the version that runs now');
  assert.equal(readableAgain(made(3, 2), true), null, 'made by a newer version than runs here (a restore from a newer POII)');
  assert.equal(readableAgain(made(1), true), null, 'an API that does not say which version runs now');
  assert.equal(readableAgain(made(1, 2), false), null, 'no raw export held');
  assert.equal(readableAgain(null, true), null);
});

test('the Reader offers it on the current version only', () => {
  assert.deepEqual(readableAgainOf(reading()), { name: 'poii.conversation-import', from: 1, to: 2 });
  assert.equal(readableAgainOf(reading({ isCurrent: false })), null, 'an earlier version: the new copy is made from the current one');
  assert.equal(readableAgainOf(reading({ original: false })), null, 'raw export not held');
  assert.equal(readableAgainOf(reading({ textMadeBy: made(2, 2) })), null);
});

test('the page that asks first, its job and the way back keep the Reader view; Read is the plain address', () => {
  assert.equal(readableCopyPath(ID), `/sources/${ID}/readable-copy`);
  assert.equal(readableCopyJobHref(ID, JOB), `/sources/${ID}/readable-copy?job=${JOB}`);
  assert.equal(readableCopyJobHref(ID, JOB, 'side_by_side'), `/sources/${ID}/readable-copy?job=${JOB}&view=side_by_side`);
  assert.equal(readerHref(ID), `/sources/${ID}/read`);
  assert.equal(readerHref(ID, 'raw'), `/sources/${ID}/read?view=raw`);
  assert.equal(readerHref(ID, 'read'), `/sources/${ID}/read`);
  assert.equal(backView('structure'), 'structure');
  assert.equal(backView(['raw', 'structure']), 'raw');
  for (const v of [undefined, '', 'read', 'RAW', 'javascript:alert(1)']) assert.equal(backView(v), undefined);
});

test('what became of the marks: the anchor results with any, in order', () => {
  assert.deepEqual(reanchoredRows({ exact: 0, moved: 0, lost: 0 }), []);
  assert.deepEqual(reanchoredRows({ exact: 2, moved: 0, lost: 1 }), [
    { code: 'exact', count: 2 },
    { code: 'lost', count: 1 },
  ]);
  assert.deepEqual(reanchoredRows({ exact: 1, moved: 1, lost: 1 }).map(r => r.code), ['exact', 'moved', 'lost']);
  assert.equal(marksCount(1), '1 mark');
  assert.equal(marksCount(3), '3 marks');
});

test("the page's own refusals say what they mean in plain words; any other problem keeps the words every page has", () => {
  const codes = [
    'readable_copy_current', 'raw_export_not_held', 'not_a_conversation_import', 'original_missing', 'original_changed', 'original_unreadable',
    'revision_content_exists', 'revision_changed',
  ];
  for (const code of codes) {
    const words = problemWords(readableCopyProblem({ code, message: 'from the API', status: 409 }));
    assert.equal(words.explained, true, code);
    assert.match(words.what, /nothing (was|is|to)\b/i, code);
    assert.doesNotMatch(words.what, /[a-z]_[a-z]/, code);
  }
  const role = { code: 'role_not_allowed', message: 'from the API', status: 403 };
  assert.deepEqual(readableCopyProblem(role), role);
  assert.match(problemWords(readableCopyProblem(role)).what, /workspace owner can do it/);
});
