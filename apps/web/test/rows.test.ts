import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EvidenceView, RecordPlace } from '@poii/contracts';
import {
  assignmentMadeByTerms, changeKindTerms, evidenceRoleTerms, labelKindTerms, lifecycleStatusTerms, markStateTerms, recordKindTerms, reviewStateTerms,
  sourceKindTerms, statedRoleTerms, statementModeTerms,
} from '../src/lib/labels';
import { READ_WHERE_SAID, ROW_QUOTE_CHARS, changeWords, leadsWithCode, personNote, readWhereSaidHref, rowProject, rowQuote, shortQuote, showsStage, showsStaleness } from '../src/lib/rows';

// Rows that lead with the words (ADR-0023 §6): the helpers behind components/RecordRow.tsx and ChangeRow.tsx.

const SOURCE = '0195f3a0-0000-7000-8000-000000000001';
const REVISION = '0195f3a0-0000-7000-8000-000000000002';
const EVIDENCE = '0195f3a0-0000-7000-8000-000000000003';

function evidence(over: Partial<EvidenceView> = {}, excerpt = 'We run the nightly backup at 02:30 UTC.'): EvidenceView {
  return {
    id: EVIDENCE, sourceId: SOURCE, originalSourceId: SOURCE, sourceTitle: 'Hosting chat', revisionId: REVISION, revisionNo: 3,
    locator: { revisionId: REVISION, startChar: 10, endChar: 49, startLine: 2, endLine: 2, excerpt, excerptSha256: 'x' } as unknown as EvidenceView['locator'],
    role: 'primary', anchorResult: 'exact', available: true, sourceAiAllowed: true, ...over,
  };
}

test('a short quote is shown as it was said; a long one is cut at a word, with an ellipsis only then', () => {
  assert.equal(shortQuote('  We run the\n nightly   backup. '), 'We run the nightly backup.');
  assert.equal(shortQuote('x'.repeat(ROW_QUOTE_CHARS)), 'x'.repeat(ROW_QUOTE_CHARS), 'exactly the limit: nothing is left out, so no ellipsis');
  const long = `${'word '.repeat(80)}end`;
  const cut = shortQuote(long);
  assert.ok(cut.endsWith('word…'), cut.slice(-12));
  assert.ok(cut.length <= ROW_QUOTE_CHARS + 1);
  assert.ok(long.startsWith(cut.slice(0, -1)), 'what is shown is the start of what was said, unchanged');
  assert.equal(shortQuote('abcdefghij', 4), 'abcd…', 'one long run is cut where the limit falls');
  assert.equal(shortQuote(''), '');
});

test('"Read it where it was said" opens the reading view at the record’s mark, in the version it quotes', () => {
  assert.equal(READ_WHERE_SAID, 'Read it where it was said');
  assert.equal(readWhereSaidHref(evidence()), `/sources/${SOURCE}/read?revision=${REVISION}&mark=${EVIDENCE}#mark-${EVIDENCE}`);
  assert.equal(readWhereSaidHref(evidence({ revisionId: null })), `/sources/${SOURCE}/read?revision=${REVISION}&mark=${EVIDENCE}#mark-${EVIDENCE}`, 'the locator names the version');
  assert.equal(readWhereSaidHref(evidence({ available: false, sourceId: null })), null, 'a deleted source is not linked');
});

test('a row quotes the main evidence, never invents a quote, and never shows the words of a deleted source', () => {
  const supporting = evidence({ id: 'e2', role: 'supporting' }, 'A supporting line.');
  assert.deepEqual(rowQuote([supporting, evidence()]), {
    text: 'We run the nightly backup at 02:30 UTC.', sourceTitle: 'Hosting chat',
    href: `/sources/${SOURCE}/read?revision=${REVISION}&mark=${EVIDENCE}#mark-${EVIDENCE}`,
  });
  assert.equal(rowQuote([supporting])?.text, 'A supporting line.', 'no main evidence: the first passage it has');
  assert.equal(rowQuote(evidence())?.text, 'We run the nightly backup at 02:30 UTC.', 'one passage, as GET /v1/decisions/current gives it');
  for (const none of [null, undefined, []]) assert.equal(rowQuote(none), null);
  assert.deepEqual(rowQuote(evidence({ available: false, sourceId: null }, 'words of a deleted source')), { text: null, sourceTitle: 'Hosting chat', href: null });
});

test('a row names the first place its source is filed: the project, and the folder in it', () => {
  const place = (over: Partial<RecordPlace> = {}): RecordPlace => ({ projectId: 'p1', projectName: 'Depot', home: true, folderId: null, folderPath: null, ...over });
  assert.deepEqual(rowProject([place()]), { name: 'Depot', href: '/files?project=p1' });
  assert.deepEqual(rowProject([place({ folderId: 'f1', folderPath: 'Release one › Hosting' }), place({ projectId: 'p2' })]), {
    name: 'Depot › Release one › Hosting', href: '/files?project=p1&folder=f1',
  });
  for (const none of [null, undefined, []]) assert.equal(rowProject(none), null, 'filed nowhere, or the list does not say: no project is shown');
});

test('a change reads as a sentence after the record’s title, for every kind of change', () => {
  for (const kind of Object.keys(changeKindTerms)) {
    const words = changeWords(kind);
    assert.match(words, /^(was|had) /, `${kind}: “Title” ${words}`);
    assert.notEqual(words, 'was changed', `${kind} has words of its own`);
    assert.doesNotMatch(words, /_/, `${kind}: no code in the words`);
  }
  assert.equal(changeWords('confirm'), 'was confirmed');
  assert.equal(changeWords('a_new_kind'), 'was changed');
});

test('what may not open a row: an id, a hash, a code, or a word for a kind or a state', () => {
  const taken = [recordKindTerms, reviewStateTerms, lifecycleStatusTerms, markStateTerms, statedRoleTerms, statementModeTerms, evidenceRoleTerms, changeKindTerms,
    labelKindTerms, sourceKindTerms, assignmentMadeByTerms].flatMap(terms => Object.values(terms).map(t => t.label));
  for (const bad of ['Decision', 'decision', ' Awaiting review ', 'Confirmed', 'Stage changed', 'Main evidence', SOURCE, 'a3f9c2d41b7e5f60', 'third_party', 'ai_extracted', '']) {
    assert.equal(leadsWithCode(bad, taken), true, JSON.stringify(bad));
  }
  for (const good of ['We run the nightly backup at 02:30 UTC', 'Confirmed by the board on Friday', 'Decision: ship on Friday', 'Decided on Friday', 'Hosting chat', '2030']) {
    assert.equal(leadsWithCode(good, taken), false, good);
  }
});

test('a change shows only a note a person wrote: never the ids and model codes of the notes POII writes itself', () => {
  assert.equal(personNote('AI extraction, preview 3beff77d-9bd3-4a5e-8f00-000000000001 (anthropic claude-sonnet-5-5)'), null);
  assert.equal(personNote('Ask POII proposal 2 of chat 0195f3a0-0000-7000-8000-000000000009, turn 3, preview p1 (openai gpt-5)'), null);
  assert.equal(personNote(null), null);
  assert.equal(personNote('   '), null);
  assert.equal(personNote('Agreed with the depot on the phone'), 'Agreed with the depot on the phone');
  // A person's note that only mentions AI is theirs, and is shown.
  assert.equal(personNote('AI extraction was right this time'), 'AI extraction was right this time');
});

test('a row shows a stage once it is known, and "Never checked" once the record is kept track of', () => {
  assert.equal(showsStage({ lifecycleStatus: 'unknown' }), false);
  assert.equal(showsStage({ lifecycleStatus: 'proposed' }), true);
  const untouched = { lifecycleStatus: 'unknown', observedAtStatus: 'unknown' } as const;
  assert.equal(showsStaleness(untouched, 'unknown'), false);
  assert.equal(showsStaleness({ ...untouched, observedAtStatus: 'not_applicable' }, 'unknown'), false);
  // Seen lately, or too long ago, is always said.
  assert.equal(showsStaleness(untouched, 'observed'), true);
  assert.equal(showsStaleness(untouched, 'stale'), true);
  assert.equal(showsStaleness({ ...untouched, lifecycleStatus: 'decided' }, 'unknown'), true);
  assert.equal(showsStaleness({ ...untouched, observedAtStatus: 'conflicting' }, 'unknown'), true);
});
