import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangeView, CurrentDecision, RecordPlace } from '@poii/contracts';
import { NOT_IN_A_FOLDER, NOT_IN_A_PROJECT, endOfDay, groupDecisions, onParam, pastDayOffered, replacedBefore, replacedByIndex, replacementIn } from '../src/lib/picture';

const now = new Date('2026-12-02T15:00:00.000Z');

test('"as it was on" takes a past day only; today, later days and anything else mean today', () => {
  assert.equal(onParam('2026-11-26', now), '2026-11-26');
  assert.equal(onParam('2026-12-01', now), '2026-12-01');
  assert.equal(onParam('2026-12-02', now), null, 'today is today');
  assert.equal(onParam('2027-01-01', now), null);
  assert.equal(onParam('2026-02-30', now), null, 'not a day');
  assert.equal(onParam('26 Nov', now), null);
  assert.equal(onParam(undefined, now), null);
  assert.equal(endOfDay('2026-11-26'), '2026-11-26T23:59:59.999Z');
});

test('the past day offered first is the last visit, else a week ago', () => {
  assert.equal(pastDayOffered('2026-11-26T18:30:00.000Z', now), '2026-11-26');
  assert.equal(pastDayOffered('2026-12-02T09:00:00.000Z', now), '2026-11-25', 'a visit earlier today is not a past day');
  assert.equal(pastDayOffered(null, now), '2026-11-25');
});

function place(projectId: string, projectName: string, folder?: [string, string], home = false): RecordPlace {
  return { projectId, projectName, home, folderId: folder?.[0] ?? null, folderPath: folder?.[1] ?? null };
}
function decision(id: string, filedIn: RecordPlace[]): CurrentDecision {
  return { record: { id }, filedIn } as unknown as CurrentDecision;
}
const ids = (groups: ReturnType<typeof groupDecisions>) => groups?.map(g => [g.label, g.decisions.map(d => d.record.id)]);

test('all projects: each decision under its first project (home first), those filed nowhere last', () => {
  const list = [
    decision('a', [place('p2', 'POII', undefined, true), place('p1', 'Archive')]),
    decision('b', []),
    decision('c', [place('p1', 'Archive')]),
    decision('d', [place('p2', 'POII', ['f1', 'AI and spending › Caps'])]),
  ];
  assert.deepEqual(ids(groupDecisions(list, null)), [
    ['Archive', ['c']],
    ['POII', ['a', 'd']],
    [NOT_IN_A_PROJECT, ['b']],
  ]);
});

test('one area: by folder path in it, a folder before the project itself, those in no folder last', () => {
  const list = [
    decision('a', [place('p1', 'Archive', ['x', 'Elsewhere']), place('p2', 'POII')]),
    decision('b', [place('p2', 'POII'), place('p2', 'POII', ['f2', 'Hosting'])]),
    decision('c', [place('p2', 'POII', ['f1', 'AI and spending › Caps'])]),
  ];
  assert.deepEqual(ids(groupDecisions(list, 'p2')), [
    ['AI and spending › Caps', ['c']],
    ['Hosting', ['b']],
    [NOT_IN_A_FOLDER, ['a']],
  ]);
});

test('no grouping when it says nothing: nothing filed, or nothing in a folder of the area', () => {
  assert.equal(groupDecisions([decision('a', []), decision('b', [])], null), null);
  assert.equal(groupDecisions([decision('a', [place('p2', 'POII')])], 'p2'), null);
  assert.equal(groupDecisions([], null), null);
  // Decisions from an API older than areas carry no places at all.
  assert.equal(groupDecisions([{ record: { id: 'a' } } as unknown as CurrentDecision], null), null);
});

function replacing(id: string, replaced: string[]): CurrentDecision {
  return {
    record: { id, title: `Title ${id}` },
    replaced: replaced.map(r => ({ id: r, title: `Title ${r}`, approvedAt: null })),
  } as unknown as CurrentDecision;
}
function change(recordId: string, changeKind: ChangeView['changeKind']): ChangeView {
  return { changeKind, record: { id: recordId } } as unknown as ChangeView;
}

test('what replaced each record: the current decision naming it, the first one when two do', () => {
  const index = replacedByIndex([replacing('y', ['x', 'w']), replacing('z', ['x']), replacing('v', [])]);
  assert.equal(index.get('x')?.record.id, 'y');
  assert.equal(index.get('w')?.record.id, 'y');
  assert.equal(index.get('y'), undefined, 'a current decision is replaced by nothing');
  assert.equal(index.size, 2);
});

test('"X was replaced by Y" only for the confirmation of a current decision that replaced something', () => {
  const current = new Map([replacing('y', ['x', 'w']), replacing('v', [])].map(d => [d.record.id, d]));
  const found = replacementIn(change('y', 'confirm'), current);
  assert.equal(found?.earlier.id, 'x', 'the newest replaced first');
  assert.equal(found?.before, 'one earlier decision');
  assert.equal(found?.later.record.id, 'y');
  assert.equal(replacementIn(change('y', 'edit'), current), null, 'an edit is not when it replaced anything');
  assert.equal(replacementIn(change('y', 'supersede'), current), null, 'linked, but not confirmed then');
  assert.equal(replacementIn(change('v', 'confirm'), current), null, 'replaced nothing');
  assert.equal(replacementIn(change('gone', 'confirm'), current), null, 'not current now');
});

test('what else it replaced, in words; a chain cut short says only the least there are', () => {
  const chain = (n: number, replacedMore?: boolean) => replacedBefore({ replaced: replacing('y', Array.from({ length: n }, (_, i) => `x${i}`)).replaced, replacedMore });
  assert.deepEqual([0, 1, 2, 4].map(n => chain(n)), [null, null, 'one earlier decision', '3 earlier decisions']);
  assert.equal(chain(20, true), 'at least 20 earlier decisions');
});
