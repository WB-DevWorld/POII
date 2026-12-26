import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  activityChart, chartDay, dayWords, isChat, projectHref, sectionOf, sourceRowHref, timelineDays,
} from '../src/lib/project-page';

const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';

test('a project page section is one of six known words; anything else is the overview', () => {
  assert.equal(sectionOf('chats'), 'chats');
  assert.equal(sectionOf('records'), 'records');
  assert.equal(sectionOf('connections'), 'connections');
  assert.equal(sectionOf('timeline'), 'timeline');
  assert.equal(sectionOf(undefined), 'overview');
  assert.equal(sectionOf('<script>'), 'overview');
});

test('the address of each section; the overview is the page itself', () => {
  assert.equal(projectHref(P), `/projects/${P}`);
  assert.equal(projectHref(P, 'overview', 50), `/projects/${P}?offset=50`);
  assert.equal(projectHref(P, 'files'), `/projects/${P}?section=files`);
  assert.equal(projectHref(P, 'files', 100), `/projects/${P}?section=files&offset=100`);
  assert.equal(projectHref(P, 'connections'), `/projects/${P}?section=connections`);
});

test('chats are conversations brought in and Ask POII chats; the rest are files', () => {
  assert.equal(isChat({ kind: 'import' }), true);
  assert.equal(isChat({ kind: 'chat' }), true);
  assert.equal(isChat({ kind: 'paste' }), false);
  assert.equal(isChat({ kind: 'upload' }), false);
});

test('a row opens an Ask POII chat as the chat, and every other source in the Reader', () => {
  assert.equal(sourceRowHref({ id: P, kind: 'chat' }), `/ask/${P}`);
  assert.equal(sourceRowHref({ id: P, kind: 'import' }), `/sources/${P}/read`, 'a conversation brought in is read, not continued');
  assert.equal(sourceRowHref({ id: P, kind: 'paste' }), `/sources/${P}/read`);
  assert.equal(sourceRowHref({ id: P, kind: 'upload' }), `/sources/${P}/read`);
});

test('the timeline groups its entries by day, in their order, and loses none', () => {
  const decision = (id: string, at: string) => ({ kind: 'decision' as const, at, decision: { id, title: id, current: true } });
  const items = [decision('d', '2026-12-25T01:00:00.000Z'), decision('c', '2026-12-24T23:59:59.000Z'), decision('b', '2026-12-24T00:00:00.000Z'), decision('a', '2026-11-02T10:00:00.000Z')];
  const days = timelineDays(items);
  assert.deepEqual(days.map(d => [d.day, d.items.length]), [['2026-12-25', 1], ['2026-12-24', 2], ['2026-11-02', 1]]);
  assert.deepEqual(days.flatMap(d => d.items), items);
  assert.deepEqual(timelineDays([]), []);
});

test('the chart of five weeks: heights in proportion, a small day still shows, the busiest day and the days in words', () => {
  const activity = Array.from({ length: 35 }, (_, i) => ({
    day: new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10), chats: 0, files: 0, decisions: 0,
  }));
  assert.equal(activityChart(activity), null);
  activity[1]!.files = 1;
  activity[28]!.chats = 60;
  activity[28]!.files = 40;
  activity[34]!.decisions = 1;
  const chart = activityChart(activity)!;
  assert.deepEqual([chart.days[28]!.chatsPx + chart.days[28]!.filesPx, chart.days[1]!.filesPx, chart.days[0]!.filesPx], [72, 4, 0]);
  assert.deepEqual(chart.weeks.map(chartDay), ['2 Nov', '9 Nov', '16 Nov', '23 Nov', '30 Nov']);
  assert.equal(chartDay(chart.busiest.day), '30 Nov');
  assert.deepEqual(chart.filled.map(dayWords), ['1 decision', '60 chats and 40 files', '1 file']);
  assert.equal(dayWords({ chats: 2, files: 1, decisions: 3 }), '2 chats, 1 file and 3 decisions');
});
