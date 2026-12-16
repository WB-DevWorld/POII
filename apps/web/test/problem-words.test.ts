import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explainCode, problemKind, problemTitle, problemWords } from '../src/lib/format';

// A failure in plain words (ADR-0014 §3, ADR-0023 §6): which of the three kinds it is, what went wrong, what to do next.

test('the three kinds of failure: something entered, not allowed, POII or a service failed', () => {
  for (const p of [
    { code: 'invalid_input' }, { code: 'validation_failed', status: 400 }, { code: 'not_found', status: 404 }, { code: 'label_name_taken', status: 409 },
    { code: 'conflict', status: 409 }, { code: 'too_many_requests', status: 429 },
  ]) assert.equal(problemKind(p), 'input', p.code);
  for (const p of [
    { code: 'authority_required', status: 403 }, { code: 'role_not_allowed', status: 403 }, { code: 'owner_required', status: 403 },
    { code: 'forbidden', status: 403 }, { code: 'wrong_password', status: 403 }, { code: 'unauthorized', status: 401 }, { code: 'authority_required' },
  ]) assert.equal(problemKind(p), 'not_allowed', p.code);
  for (const p of [
    { code: 'internal', status: 500 }, { code: 'http_502', status: 502 }, { code: 'http_503' }, { code: 'api_unreachable' }, { code: 'api_timeout' },
    { code: 'unknown_error' }, { code: 'upload_failed' }, { code: 'anything', status: 500 },
  ]) assert.equal(problemKind(p), 'failed', p.code);
});

test('without a title of its own, a problem opens by saying which kind it is', () => {
  assert.equal(problemTitle({ code: 'invalid_input' }), 'That did not work.');
  assert.equal(problemTitle({ code: 'role_not_allowed', status: 403 }), 'You are not allowed to do this.');
  assert.equal(problemTitle({ code: 'internal', status: 500 }), 'POII could not do this.');
  assert.equal(problemTitle({ code: 'api_timeout' }), 'POII did not answer in time.');
});

test('a code with plain words: those words say what went wrong and what to do, and the API message moves to the details', () => {
  const words = problemWords({ code: 'label_archived', message: 'Label is archived', status: 409 });
  assert.deepEqual({ kind: words.kind, next: words.next, explained: words.explained }, { kind: 'input', next: null, explained: true });
  assert.match(words.what, /Unarchive it first, or choose another/);
});

test('a code without plain words: the API message, then the next step for its kind', () => {
  const entered = problemWords({ code: 'invalid_input', message: 'Paste some text or choose a file.' });
  assert.deepEqual(entered, { kind: 'input', what: 'Paste some text or choose a file.', next: 'Correct this and try again.', explained: false });

  const gone = problemWords({ code: 'not_found', message: 'Record not found', status: 404 });
  assert.match(gone.next ?? '', /may have been deleted.*open it from its list/);

  const clash = problemWords({ code: 'conflict', message: 'The change conflicts with existing data', status: 409 });
  assert.match(clash.next ?? '', /Reload the page.*then try again/);

  const hurried = problemWords({ code: 'too_many_requests', message: 'Too many requests', status: 429 });
  assert.match(hurried.next ?? '', /Wait a minute, then try again/);
});

test('not allowed: the message says who can, and only names the owner when the refusal is about a role', () => {
  for (const code of ['authority_required', 'role_not_allowed', 'owner_required']) {
    const words = problemWords({ code, message: `needs the capability (${code})`, status: 403 });
    assert.equal(words.kind, 'not_allowed');
    assert.match(words.what, /owner|authority/, `${code} says who can`);
    assert.match(words.what, /Nothing was changed\./, code);
    assert.doesNotMatch(words.what, /capability|_/, `${code}: no code in the words`);
  }
  const other = problemWords({ code: 'forbidden', message: 'Only the person who gave this approval, or the owner, can see or withdraw it', status: 403 });
  assert.equal(other.what, 'Only the person who gave this approval, or the owner, can see or withdraw it');
  assert.match(other.next ?? '', /workspace owner can do this/);
  // Refused for another reason than a role (a wrong password): nothing is said about who else could.
  const password = problemWords({ code: 'wrong_password', message: 'That is not your password.', status: 403 });
  assert.equal(password.next, 'Nothing was changed.');
});

test('POII or a service failed: saved work was not changed; after a timeout, check before trying again', () => {
  for (const p of [{ code: 'internal', message: 'Internal error', status: 500 }, { code: 'http_502', message: 'Bad gateway', status: 502 }, { code: 'unknown_error', message: 'Something went wrong.' }]) {
    const words = problemWords(p);
    const said = `${words.what} ${words.next ?? ''}`;
    assert.equal(words.kind, 'failed');
    assert.match(said, /What you had saved before was not changed\./, p.code);
    assert.match(said, /not (in |something )?(what )?you entered/, p.code);
    assert.match(said, /try again.*report it with the technical details below/, p.code);
  }
  assert.match(explainCode('api_unreachable') ?? '', /Nothing was changed\..*try again/);
  const late = problemWords({ code: 'api_timeout', message: 'The API did not answer within 30 seconds.' });
  assert.match(late.what, /check whether it was saved before you try again/);
  assert.doesNotMatch(late.what, /nothing was (changed|saved)/i, 'a timeout never claims that nothing was saved');
});

test('"Some values need fixing" introduces a list; without one, the message itself says what to fix', () => {
  const listed = problemWords({ code: 'validation_failed', message: 'The request did not match the contract', status: 400, issues: ['title: Required'] });
  assert.match(listed.what, /Correct these and try again:$/);
  assert.equal(listed.explained, true);
  const single = problemWords({ code: 'validation_failed', message: 'Tick the items first, or choose "all matching".', status: 400 });
  assert.equal(single.what, 'Tick the items first, or choose "all matching".');
  assert.equal(single.next, 'Correct this and try again.');
  assert.equal(single.explained, false);
});

test('every plain explanation says what to do or that nothing more is needed, in words only', () => {
  const codes = [
    'workspace_not_empty', 'confirmed_record_immutable', 'authority_required', 'idempotency_mismatch', 'validation_failed', 'invalid_backup', 'not_a_backup',
    'encrypted', 'truncated', 'hash_mismatch', 'count_mismatch', 'original_mismatch', 'damaged', 'unknown_table', 'unknown_column', 'unsupported_version',
    'too_large', 'upload_not_complete', 'attribution_mismatch', 'record_has_confirmed_successor', 'last_evidence', 'cannot_supersede_rejected',
    'record_rejected', 'already_confirmed', 'folder_cycle', 'folder_other_project', 'project_name_taken', 'project_archived', 'suggestion_rejected',
    'link_to_itself', 'label_name_taken', 'label_cycle', 'label_merged', 'label_archived', 'label_kind_mismatch', 'label_not_promotable', 'label_merge_self',
    'parent_not_topic', 'passage_out_of_range', 'role_not_allowed', 'owner_required', 'internal', 'api_unreachable', 'api_timeout',
  ];
  // The verbs a next step is said with. A message with none of them would only say what went wrong.
  const step = /\b(choose|use|ask|reload|restore|update|download|decrypt|make|send|add|save|replace|unarchive|open|correct|wait|check|try|nothing more is needed|can still|can do it|stays a mention|leads)\b/i;
  for (const code of codes) {
    const text = explainCode(code);
    assert.ok(text, `${code} has plain words`);
    assert.match(text, step, `${code} says what to do: ${text}`);
    assert.doesNotMatch(text, /[a-z]_[a-z]/, `${code}: no code in the words`);
  }
});
