import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AssignmentView, FolderView, ImportBatchView, LabelView, ProjectView } from '@poii/contracts';
import {
  actionParts, andList, appliedItems, broaderLine, choiceValue, conditionParts, excerpt, exportProjectText, knownExportProjects, labelsHref,
  matchLabel, narrowerIds, parseExportProjectValue, parseLabelsPlace, parseSynonyms, passageHref, readerLabels, returnPath, topicChoices, topicTree, LABEL_CHOICES, labelChoicesPath, typedName } from '../src/lib/labelling';

// Topics, tags, mentions and rules (ADR-0015 §6): the pure helpers the pages, their actions and the source page's
// labels panel share.

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
function label(name: string, extra: Partial<LabelView> = {}): LabelView {
  return {
    id: uuid(), kind: 'topic', name, description: '', parentLabelId: null, synonyms: [], mentionType: null, url: null, mergedIntoLabelId: null,
    assignmentCount: 0, suggestionCount: 0, createdAt: '2026-12-01T00:00:00.000Z', archivedAt: null, ...extra,
  };
}

const energy = label('Energy');
const solar = label('Solar', { parentLabelId: energy.id, synonyms: ['Photovoltaic', 'PV'] });
const panels = label('panels', { parentLabelId: solar.id });
const water = label('Water');
const budgetTopic = label('Budget');
const budgetTag = label('budget', { kind: 'tag' });
const lonely = label('Under an archived topic', { parentLabelId: uuid() });
const topics = [water, panels, solar, energy, budgetTopic, lonely];

test('the topic tree nests narrower topics under broader ones, by name, and keeps a topic whose parent is missing', () => {
  const tree = topicTree([...topics, budgetTag]);
  assert.deepEqual(tree.map(t => t.label.name), ['Budget', 'Energy', 'Under an archived topic', 'Water']);
  const e = tree.find(t => t.label.id === energy.id)!;
  assert.deepEqual(e.children.map(c => c.label.name), ['Solar']);
  assert.deepEqual(e.children[0]!.children.map(c => c.label.name), ['panels']);
  assert.deepEqual([...narrowerIds(topics, energy.id)].sort(), [solar.id, panels.id].sort());
  assert.deepEqual(broaderLine(topics, panels.id).map(t => t.name), ['Energy', 'Solar']);
  assert.deepEqual(broaderLine(topics, energy.id), []);
  assert.deepEqual(topicChoices(topics).map(c => c.path.join(' › ')), [
    'Budget', 'Energy', 'Energy › Solar', 'Energy › Solar › panels', 'Under an archived topic', 'Water',
  ]);
});

test('a loop in the data never hides a topic or hangs the page', () => {
  const a = label('A');
  const b = label('B', { parentLabelId: a.id });
  a.parentLabelId = b.id;
  const tree = topicTree([a, b]);
  assert.equal(tree.length + tree.reduce((sum, t) => sum + t.children.length, 0) >= 2, true);
  assert.deepEqual(broaderLine([a, b], a.id).map(t => t.name), ['B']);
});

test('synonyms: one per line or comma separated, trimmed, without repeats', () => {
  assert.deepEqual(parseSynonyms(' PV \nphotovoltaic, pv\n\n solar  power ;Sun'), ['PV', 'photovoltaic', 'solar power', 'Sun']);
  assert.deepEqual(parseSynonyms(''), []);
});

test('the add-a-label field: a name shared by two kinds carries its kind; names and synonyms match, ignoring capitals', () => {
  const all = [...topics, budgetTag];
  assert.equal(choiceValue(budgetTopic, all), 'Budget (Topic)');
  assert.equal(choiceValue(budgetTag, all), 'budget (Tag)');
  assert.equal(choiceValue(solar, all), 'Solar');

  const bySolar = matchLabel(all, '  solar ');
  assert.ok(bySolar.ok && bySolar.label.id === solar.id && bySolar.by === 'name');
  const bySynonym = matchLabel(all, 'photovoltaic');
  assert.ok(bySynonym.ok && bySynonym.label.id === solar.id && bySynonym.by === 'synonym');
  const chosen = matchLabel(all, 'budget (tag)');
  assert.ok(chosen.ok && chosen.label.id === budgetTag.id);
  const ambiguous = matchLabel(all, 'Budget');
  assert.ok(!ambiguous.ok && ambiguous.reason === 'ambiguous');
  assert.deepEqual(ambiguous.ok ? [] : ambiguous.names.sort(), ['Budget (Topic)', 'budget (Tag)'].sort());
  const none = matchLabel(all, 'Nothing like it');
  assert.ok(!none.ok && none.reason === 'none');
  assert.ok(!matchLabel(all, '   ').ok);
  // An archived or merged label is never chosen.
  assert.ok(!matchLabel([label('Old', { archivedAt: '2026-12-01T00:00:00.000Z' })], 'Old').ok);
});

test('an excerpt is the passage on one line, cut at a word; the reading view opens at the passage', () => {
  const text = 'Intro.\nWe   plant the\ntomatoes in May, after the last frost has passed.';
  const start = text.indexOf('We');
  assert.equal(excerpt(text, start, text.length), 'We plant the tomatoes in May, after the last frost has passed.');
  assert.equal(excerpt(text, start, text.length, 30), 'We plant the tomatoes in May,…');
  const s = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const r = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.equal(passageHref(s, r, 10, 42), `/sources/${s}/read?revision=${r}&select=10-42#new-mark`);
  // Longer than the reading view can pick: that version, from the start.
  assert.equal(passageHref(s, r, 0, 9000), `/sources/${s}/read?revision=${r}`);
});

test('the /labels address keeps only ids and fixed words', () => {
  const id = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const other = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.deepEqual(parseLabelsPlace({ q: '  solar  power ', change: id, into: other, archived: '1' }), { q: 'solar power', change: id, into: other, archived: true });
  assert.deepEqual(parseLabelsPlace({ change: 'x', into: other, archived: 'yes' }), {});
  assert.deepEqual(parseLabelsPlace({ change: id, into: id }), { change: id }, 'a label never merges into itself');
  assert.equal(labelsHref({ q: 'a b', change: id }, 'label-saved', 'change'), `/labels?q=a+b&change=${id}&notice=label-saved#change`);
  assert.equal(labelsHref({}), '/labels');
});

test('an action on a label goes back only to a source page or a label page', () => {
  const id = '0B1C2D3E-4F50-4A61-8B72-9C8D7E6F5A4B';
  assert.equal(returnPath(`/sources/${id}`), `/sources/${id.toLowerCase()}`);
  assert.equal(returnPath(`/labels/${id}`), `/labels/${id.toLowerCase()}`);
  for (const bad of [undefined, '', '/records/x', `https://elsewhere.test/sources/${id}`, `//evil.test/labels/${id}`, `/sources/${id}/../x`, `/sources/${id}?x=1`]) {
    assert.equal(returnPath(bad), undefined, String(bad));
  }
});

test('a rule in plain words: the condition, the action, and what undoing it takes out', () => {
  const project: ProjectView = {
    id: uuid(), name: 'Bills', description: '', neverSendDefault: false, externalRefs: [{ provider: 'chatgpt', id: 'g-p-123' }], sourceCount: 0,
    folderCount: 1, createdAt: '2026-12-01T00:00:00.000Z', archivedAt: null,
  };
  const folder: FolderView = { id: uuid(), projectId: project.id, parentFolderId: null, name: '2026', sourceCount: 0, createdAt: '2026-12-01T00:00:00.000Z' };
  const sub: FolderView = { ...folder, id: uuid(), parentFolderId: folder.id, name: 'March' };
  const tag = label('bills', { kind: 'tag' });

  const when = conditionParts({ titleContains: 'invoice', sourceKind: 'import', exportProject: { provider: 'chatgpt', id: 'g-p-123' } }, [project]);
  assert.deepEqual(when.map(p => p.code), ['exportProject', 'titleContains', 'sourceKind']);
  assert.equal(when[0]!.text, 'it comes from the ChatGPT export project “g-p-123”, which “Bills” stands for');
  assert.equal(when[1]!.text, 'its title contains “invoice”');
  assert.equal(when[2]!.text, 'it is a chat import');

  const names = { projects: [project], folders: [folder, sub], labels: [tag] };
  assert.deepEqual(actionParts({ folderId: sub.id, labelId: tag.id }, names).map(p => p.text), ['file it in “Bills › 2026 › March”', 'add the tag “bills”']);
  assert.deepEqual(actionParts({ projectId: project.id }, names).map(p => p.text), ['file it in “Bills”']);
  assert.deepEqual(actionParts({ projectId: project.id, folderId: folder.id }, names).map(p => p.text), ['file it in “Bills › 2026”'], 'the folder says the project');
  assert.deepEqual(actionParts({ labelId: uuid(), folderId: uuid() }, names).map(p => p.text), [
    'file it in a folder that is no longer there',
    'add a label that is no longer there',
  ]);

  assert.deepEqual(appliedItems({ projects: 2, folders: 1, labels: 3 }), ['2 sources it filed in a project', '1 source it filed in a folder', '3 labels it added']);
  assert.deepEqual(appliedItems({ projects: 0, folders: 0, labels: 0 }), []);
  assert.equal(andList(['a', 'b', 'c']), 'a, b and c');
  assert.equal(andList(['a']), 'a');
});

test('the rule form knows export projects from import batches and from projects standing for one, each once', () => {
  const batch = (projects: ImportBatchView['projects']) => ({ projects }) as ImportBatchView;
  const project = (name: string, refs: ProjectView['externalRefs']) => ({ name, externalRefs: refs }) as ProjectView;
  const known = knownExportProjects(
    [
      batch([
        { id: 'g-p-b', provider: 'chatgpt', name: 'Bakery', itemCount: 2, poiiProject: null },
        { id: 'u-1', provider: 'claude', name: null, itemCount: 1, poiiProject: null },
      ]),
      batch([{ id: 'g-p-b', provider: 'chatgpt', name: null, itemCount: 5, poiiProject: { id: 'p1', name: 'Bakery work' } }]),
    ],
    [project('Archive', [{ provider: 'chatgpt', id: 'g-p-a' }]), project('Plain', [])],
  );
  assert.deepEqual(known.map(k => [k.value, k.name, k.poiiProject]), [
    ['chatgpt:g-p-a', null, 'Archive'],
    ['chatgpt:g-p-b', 'Bakery', 'Bakery work'],
    ['claude:u-1', null, null],
  ]);
  assert.equal(exportProjectText(known[1]!), 'ChatGPT · Bakery (g-p-b) · in Files and folders as “Bakery work”');
  assert.equal(exportProjectText(known[2]!), 'Claude · unnamed (u-1)');
  assert.deepEqual(parseExportProjectValue('chatgpt:g-p-b'), { provider: 'chatgpt', id: 'g-p-b' });
  assert.equal(parseExportProjectValue('gemini:x'), null);
  assert.equal(parseExportProjectValue('chatgpt:'), null);
});

test('the topic pane: labels on the source and its passages, each once, by kind and name; suggestions counted', () => {
  const source = uuid();
  const shown = uuid();
  const older = uuid();
  const on = (l: LabelView, extra: Partial<AssignmentView> = {}): AssignmentView => ({
    id: uuid(), label: { id: l.id, kind: l.kind, name: l.name }, target: 'source', sourceId: source, revisionId: null, startChar: null,
    endChar: null, recordId: null, madeBy: 'person', madeByActorId: uuid(), ruleId: null, aiModel: null, state: 'confirmed', confidence: null,
    createdAt: '2026-12-01T00:00:00.000Z', decidedAt: '2026-12-01T00:00:00.000Z', ...extra,
  });
  const passage = (l: LabelView, revisionId: string, startChar: number, endChar: number, extra: Partial<AssignmentView> = {}) =>
    on(l, { target: 'passage', revisionId, startChar, endChar, ...extra });
  const person = label('Ada', { kind: 'mention', mentionType: 'person' });
  const pane = readerLabels(
    [
      on(water),
      passage(solar, older, 5, 9),
      passage(solar, shown, 40, 50),
      passage(solar, shown, 10, 20),
      on(solar),
      on(budgetTag, { madeBy: 'rule', ruleId: uuid() }),
      passage(person, shown, 0, 3, { state: 'suggested', madeBy: 'agent' }),
      on(energy, { state: 'rejected' }),
      on(panels, { target: 'record', sourceId: null, recordId: uuid() }),
      on(budgetTopic, { state: 'suggested', madeBy: 'agent' }),
    ],
    shown,
  );
  assert.deepEqual(pane.groups.map(g => [g.kind, g.labels.map(l => l.label.name)]), [
    ['topic', ['Solar', 'Water']],
    ['tag', ['budget']],
  ], 'by kind, then by name; rejected, suggested and record labels are not listed');
  const solarEntry = pane.groups[0]!.labels[0]!;
  assert.equal(solarEntry.onSource, true);
  assert.deepEqual(solarEntry.passages, [
    { revisionId: shown, startChar: 10, endChar: 20 },
    { revisionId: shown, startChar: 40, endChar: 50 },
    { revisionId: older, startChar: 5, endChar: 9 },
  ], 'the version being read first, in text order');
  assert.equal(pane.groups[1]!.labels[0]!.byRule, true);
  assert.equal(pane.groups[0]!.labels[1]!.byRule, false);
  assert.equal(pane.waiting, 2, 'suggestions on the source and on a passage');
  assert.deepEqual(readerLabels([], shown), { groups: [], waiting: 0 });
});

test('a label pick-list asks for the most used 100 and their broader topics; typed words drop the offered kind', () => {
  assert.equal(LABEL_CHOICES, 100);
  assert.equal(labelChoicesPath(), '/v1/labels?order=used&limit=100&include=ancestors');
  assert.equal(labelChoicesPath('Solar & wind'), '/v1/labels?order=used&limit=100&include=ancestors&q=Solar+%26+wind');
  assert.equal(typedName('  Solar   power (Tag) '), 'Solar power');
  assert.equal(typedName('Harbour (topic)'), 'Harbour');
  assert.equal(typedName('Pay (as you go)'), 'Pay (as you go)');
});
