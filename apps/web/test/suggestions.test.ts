import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SuggestionView } from '@poii/contracts';
import { noticeText, warningNotices } from '../src/lib/notices';
import {
  actorNames, chunks, confirmWords, countBySource, decidedWords, decisionNotice, decisionRef, estimateWords, modelWords, newLabelGroups,
  newLabelWords, notPossibleWords, parseDecisionRef, parsePress, parseSuggestionsPlace, plainWhat, runLabel, runsByPreview, safeHash,
  suggestedByWords, suggestionsApiPath, suggestionsHref, suggestionsReturn, summarise, uniqueRefs, withNotice,
} from '../src/lib/suggestions';

const A = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const B = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const S = '2b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const T = '3b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const L = '4b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const R = '5b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';

function view(over: Partial<SuggestionView>): SuggestionView {
  return {
    kind: 'label', id: A, state: 'suggested', target: 'source', source: { id: S, title: 'Supplier call' }, recordId: null, revisionId: null,
    startChar: null, endChar: null, passageSha256: null, label: { id: L, kind: 'tag', name: 'Billing' }, newLabel: null, filing: null,
    madeBy: 'ai', madeByActorId: B, requestedByActorId: T, ai: { provider: 'anthropic', model: 'claude-haiku-5-5', previewId: null, resultId: null },
    confidence: 0.82, evidence: { revisionId: R, startChar: 0, endChar: 10, quote: 'We pay it.' }, resultAssignmentId: null,
    createdAt: '2026-12-04T10:00:00.000Z', decidedAt: null, decidedByActorId: null, ...over,
  };
}

test('a decision names one suggestion: a label as its assignment, a new label or filing as itself', () => {
  assert.equal(decisionRef(view({})), `assignment:${A}`);
  assert.equal(decisionRef(view({ kind: 'filing' })), `suggestion:${A}`);
  assert.equal(decisionRef(view({ kind: 'new_label' })), `suggestion:${A}`);
  assert.deepEqual(parseDecisionRef(`Suggestion:${A.toUpperCase()}`), { kind: 'suggestion', id: A });
  for (const bad of ['', 'label:' + A, `assignment:${A}x`, `assignment:${A} suggestion:${B}`, 'assignment:../x', 42, null]) {
    assert.equal(parseDecisionRef(bad), null, String(bad));
  }
});

test('a press says confirm or reject, and one, the ticked ones or every one shown; nothing else is read', () => {
  assert.deepEqual(parsePress('confirmed|selected'), { state: 'confirmed', which: 'selected' });
  assert.deepEqual(parsePress('rejected|shown'), { state: 'rejected', which: 'shown' });
  assert.deepEqual(parsePress(`confirmed|assignment:${A}`), { state: 'confirmed', which: { kind: 'assignment', id: A } });
  assert.deepEqual(parsePress(`rejected|suggestion:${B}`), { state: 'rejected', which: { kind: 'suggestion', id: B } });
  for (const bad of ['', 'confirmed', 'suggested|shown', 'confirmed|all', 'confirmed|waiting', `confirmed|${A}`, 'confirmed|shown|x', undefined]) {
    assert.equal(parsePress(bad), null, String(bad));
  }
});

test('the refs of a press come once each, in order, and anything else is left out; parts of 200 for the API', () => {
  assert.deepEqual(uniqueRefs([`assignment:${A}`, 'nonsense', `suggestion:${B}`, `assignment:${A.toUpperCase()}`, 7]), [
    { kind: 'assignment', id: A },
    { kind: 'suggestion', id: B },
  ]);
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunks([], 200), []);
});

test('after a decision: one says what it did, several one word for all; never-send and the ones no longer possible are warnings', () => {
  const ok = summarise([{ outcome: 'confirmed', reason: null, tightened: 0 }]);
  assert.equal(decisionNotice('confirmed', { kind: 'assignment' }, ok), 'suggestion-confirmed');
  assert.equal(decisionNotice('rejected', { kind: 'suggestion', suggestionKind: 'filing' }, ok), 'suggestion-rejected');
  assert.equal(decisionNotice('confirmed', { kind: 'suggestion', suggestionKind: 'new_label' }, ok), 'suggestion-label-created');
  assert.equal(decisionNotice('confirmed', { kind: 'suggestion', suggestionKind: 'filing' }, ok), 'suggestion-filed');
  const tightened = summarise([{ outcome: 'confirmed', reason: null, tightened: 1 }]);
  assert.equal(decisionNotice('confirmed', { kind: 'suggestion', suggestionKind: 'filing' }, tightened), 'suggestion-filed-never-send');
  const some = summarise([
    { outcome: 'confirmed', reason: null, tightened: 0 },
    { outcome: 'not_possible', reason: 'label_archived', tightened: 0 },
    { outcome: 'not_possible', reason: 'not_found', tightened: 0 },
  ]);
  assert.deepEqual(some, { done: 1, notPossible: 2, reason: 'label_archived', tightened: 0 });
  assert.equal(decisionNotice('confirmed', null, some), 'suggestions-partly');
  assert.equal(decisionNotice('confirmed', null, ok), 'suggestions-confirmed');
  assert.equal(decisionNotice('rejected', null, ok), 'suggestions-rejected');
  assert.equal(decisionNotice('confirmed', null, tightened), 'suggestions-never-send');
  for (const key of [
    'suggestion-confirmed', 'suggestion-rejected', 'suggestion-label-created', 'suggestion-filed', 'suggestion-filed-never-send',
    'suggestions-confirmed', 'suggestions-rejected', 'suggestions-partly', 'suggestions-never-send',
  ]) {
    assert.ok(noticeText(key), `${key} has words`);
  }
  for (const key of ['suggestion-filed-never-send', 'suggestions-partly', 'suggestions-never-send']) assert.ok(warningNotices.has(key), key);
  assert.match(noticeText('suggestions-confirmed') ?? '', /Who suggested each one stays recorded/);
  for (const reason of ['label_archived', 'project_archived', 'suggestion_decided', 'not_found', null]) {
    assert.match(notPossibleWords(reason), /Nothing was changed\./, String(reason));
  }
});

test('in words: who suggested it, the model, the estimate as the AI’s own, who decided it, and what confirming does', () => {
  assert.equal(suggestedByWords({ madeBy: 'ai' }), 'Suggested by AI');
  assert.equal(suggestedByWords({ madeBy: 'agent' }), 'Suggested by an agent');
  assert.equal(modelWords(view({})), 'Claude Haiku 5.5');
  assert.equal(modelWords(view({ ai: null })), null);
  assert.equal(estimateWords(0.824), 'the AI’s own estimate: 82%');
  assert.equal(estimateWords(1.4), 'the AI’s own estimate: 100%');
  assert.equal(decidedWords(view({}), 'Sam'), null);
  assert.match(decidedWords(view({ state: 'confirmed', decidedAt: '2026-12-04T11:00:00.000Z' }), 'Sam') ?? '', /^Confirmed by Sam, /);
  assert.match(decidedWords(view({ state: 'rejected', decidedAt: '2026-12-04T11:00:00.000Z' }), undefined) ?? '', /^Rejected, /);
  assert.equal(newLabelWords({ kind: 'tag', name: 'Kubernetes', mentionType: null }), 'New tag');
  assert.equal(newLabelWords({ kind: 'mention', name: 'Kubernetes', mentionType: 'technology' }), 'New mention (technology)');
  assert.equal(confirmWords(view({})), 'Confirm');
  assert.equal(confirmWords(view({ kind: 'new_label', newLabel: { kind: 'tag', name: 'K', mentionType: null } })), 'Create tag and confirm');
  assert.equal(confirmWords(view({ kind: 'filing' })), 'File it here');
  assert.equal(plainWhat(view({})), 'tag Billing');
  assert.equal(plainWhat(view({ kind: 'new_label', label: null, newLabel: { kind: 'tag', name: 'Kubernetes', mentionType: null } })), 'new tag Kubernetes');
  assert.equal(
    plainWhat(view({ kind: 'filing', label: null, filing: { projectId: L, folderId: B, path: ['Platform', 'Infra'], neverSend: false } })),
    'filing in Platform › Infra',
  );
  const names = actorNames([{ id: B, displayName: 'Anthropic claude-haiku-5-5' }, { id: T, displayName: 'Sam' }]);
  assert.equal(names.get(B), 'Claude Haiku 5.5 (Anthropic)');
  assert.equal(names.get(T), 'Sam');
});

test('new labels group by kind and name, case ignored, the most suggested first, counting the sources', () => {
  const nl = (id: string, name: string, source: string, kind: 'tag' | 'mention' = 'tag') =>
    view({ kind: 'new_label', id, label: null, source: { id: source, title: '' }, newLabel: { kind, name, mentionType: kind === 'mention' ? 'technology' : null } });
  const groups = newLabelGroups([
    nl(A, 'Terraform', S),
    nl(B, 'Kubernetes', S),
    nl(T, 'kubernetes', R),
    nl(L, 'Kubernetes', R, 'mention'),
    view({}),
  ]);
  assert.deepEqual(groups.map(g => [g.kind, g.name, g.items.length, g.sources]), [
    ['tag', 'Kubernetes', 2, 2],
    ['mention', 'Kubernetes', 1, 1],
    ['tag', 'Terraform', 1, 1],
  ]);
  assert.deepEqual([...countBySource([view({}), view({ id: B }), view({ source: { id: R, title: '' } }), view({ source: null })])], [
    [S, 2],
    [R, 1],
  ]);
});

test('All suggestions: its filters read only ids and known codes, and the API is asked for waiting ones by default', () => {
  const place = parseSuggestionsPlace({ source: S, label: L, where: `folder:${B}`, kind: 'filing', state: 'rejected', offset: '50', x: 'y' });
  assert.deepEqual(place, { source: S, label: L, where: { kind: 'folder', id: B }, kind: 'filing', state: 'rejected', offset: 50 });
  assert.deepEqual(parseSuggestionsPlace({ source: 'nope', where: 'shelf:1', kind: 'run', state: 'suggested', offset: '-5' }), {});
  assert.equal(suggestionsHref(place), `/suggestions?source=${S}&label=${L}&where=folder%3A${B}&kind=filing&state=rejected&offset=50`);
  assert.equal(suggestionsHref({}, 'suggestions-confirmed', 'list'), '/suggestions?notice=suggestions-confirmed#list');
  assert.equal(suggestionsHref({}, '<b>', '#x'), '/suggestions');
  assert.equal(
    suggestionsApiPath({ where: { kind: 'project', id: B }, limit: 50 }),
    `/v1/suggestions?projectId=${B}&state=suggested&limit=50`,
  );
  assert.equal(
    suggestionsApiPath({ source: S, label: L, kind: 'label', state: 'confirmed', offset: 100, limit: 50 }),
    `/v1/suggestions?sourceId=${S}&labelId=${L}&kind=label&state=confirmed&limit=50&offset=100`,
  );
});

test('All suggestions by organising run: the run by id in the address, its job for the API, and a decision comes back to it', () => {
  const place = parseSuggestionsPlace({ run: R, state: 'confirmed' });
  assert.deepEqual(place, { run: R, state: 'confirmed' });
  assert.deepEqual(parseSuggestionsPlace({ run: 'latest' }), {});
  assert.equal(suggestionsHref({ run: R }), `/suggestions?run=${R}`);
  assert.equal(suggestionsApiPath({ run: R, limit: 50 }), `/v1/suggestions?jobId=${R}&state=suggested&limit=50`);
  assert.equal(suggestionsReturn(`/suggestions?run=${R}&where=project:${B}`), `/suggestions?run=${R}&where=project%3A${B}`);
});

test('a run as people read it, and the run each suggestion came from, through the preview of its request', () => {
  const P1 = '71000000-0000-7000-8000-000000000001';
  const P2 = '71000000-0000-7000-8000-000000000002';
  const request = (previewId: string) => ({ previewId });
  const finished = {
    id: R, createdAt: '2026-12-04T14:05:00.000Z', status: 'succeeded' as const,
    result: { v: 1, stop: 'finished', sources: [{ sourceId: S, requests: [request(P1), request(P2)] }, { sourceId: T, requests: [] }] },
  };
  assert.equal(runLabel(finished), 'Organising run of 4 Dec 2026, 14:05 UTC, 2 sources, finished');
  assert.equal(runLabel({ ...finished, result: { ...finished.result, stop: 'cap_reached' } }), 'Organising run of 4 Dec 2026, 14:05 UTC, 2 sources, stopped: limit reached');
  assert.equal(runLabel({ id: A, createdAt: finished.createdAt, status: 'queued', result: null }), 'Organising run of 4 Dec 2026, 14:05 UTC, waiting to start');
  assert.equal(runLabel({ id: A, createdAt: finished.createdAt, status: 'running', result: { ...finished.result, stop: null } }), 'Organising run of 4 Dec 2026, 14:05 UTC, 2 sources, still going');
  assert.equal(runLabel({ id: A, createdAt: finished.createdAt, status: 'cancelled', result: null }), 'Organising run of 4 Dec 2026, 14:05 UTC, cancelled');
  const byPreview = runsByPreview([finished, { id: A, createdAt: finished.createdAt, status: 'queued', result: null }]);
  assert.deepEqual([...byPreview.keys()], [P1, P2]);
  assert.deepEqual(byPreview.get(P2), { id: R, label: runLabel(finished) });
});

test('a decision goes back only to a POII page it can rebuild, with a fixed notice and a safe #part', () => {
  assert.equal(suggestionsReturn(`/sources/${S}`), `/sources/${S}/read?panel=details&fold=labels`);
  assert.equal(suggestionsReturn(`/sources/${S.toUpperCase()}/read?review=${B}&revision=${R}&mark=x`), `/sources/${S}/read?revision=${R}&review=${B}`);
  assert.equal(suggestionsReturn(`/labels/${L}`), `/labels/${L}`);
  assert.equal(suggestionsReturn('/labels?q=x'), '/labels');
  // Dot segments are resolved first, so they can only lead to a page the list allows.
  assert.equal(suggestionsReturn(`/sources/../labels/${L}`), `/labels/${L}`);
  assert.equal(suggestionsReturn(`/suggestions?source=${S}&next=https://example.com`), `/suggestions?source=${S}`);
  assert.equal(suggestionsReturn(`/files?folder=${B}&item=${S}&q=call`), `/files?folder=${B}&q=call&item=${S}`);
  for (const bad of [
    '', 'https://example.com/labels', '//example.com/labels', '/\\example.com', `/sources/${S}/ai`, '/signin', `/labels/${L}/x`, '/sourcesx',
    'javascript:alert(1)', `/sources/../signin`,
  ]) {
    assert.equal(suggestionsReturn(bad), undefined, bad);
  }
  assert.equal(withNotice(`/sources/${S}/read?panel=details&fold=labels`, 'suggestion-confirmed', 'labels'), `/sources/${S}/read?panel=details&fold=labels&notice=suggestion-confirmed#labels`);
  assert.equal(withNotice(`/suggestions?source=${S}`, 'suggestions-rejected', 'list'), `/suggestions?source=${S}&notice=suggestions-rejected#list`);
  assert.equal(withNotice('/labels', 'suggestions-confirmed', 'javascript:x'), '/labels?notice=suggestions-confirmed');
  assert.equal(safeHash('details-suggested'), 'details-suggested');
  for (const bad of ['', 'Labels', 'a b', '#x', 'x'.repeat(60), undefined]) assert.equal(safeHash(bad), undefined, String(bad));
});
