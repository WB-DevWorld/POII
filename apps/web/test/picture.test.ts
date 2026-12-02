import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CurrentDecision, RecordPlace } from '@poii/contracts';
import { NOT_IN_A_FOLDER, NOT_IN_A_PROJECT, endOfDay, groupDecisions, onParam, pastDayOffered } from '../src/lib/picture';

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
