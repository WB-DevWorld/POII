import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActorView, ImportBatchView, LinkView, SourceView } from '@poii/contracts';
import { projectLinks, projectOrigins, shortDay } from '../src/lib/project-connections';

const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const NOW = new Date('2026-12-15T12:00:00Z');
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

function source(kind: SourceView['kind'], origin: Record<string, unknown>, createdAt: string, createdByActorId = id()): SourceView {
  return {
    id: id(), title: 'A source', kind, mediaType: 'text/plain', origin, originKey: null, aiAllowed: true, archivedAt: null, createdAt,
    createdByActorId, currentRevision: {
      id: id(), revisionNo: 1, contentSha256: 'x', byteLength: 1, lineCount: 1, note: null, createdAt, createdByActorId, original: null, textMadeBy: null,
    },
    revisionCount: 1, recordCount: 0, candidateCount: 0, decidedCount: 0,
  };
}

function batch(projects: ImportBatchView['projects'], createdAt = '2026-12-06T09:00:00Z'): ImportBatchView {
  return {
    id: id(), status: 'ready', uploads: [], readJobId: null, counts: { conversations: 0, documents: 0, unreadable: 0 }, notRead: [], problems: [],
    projects, firstProvider: null, progress: { total: 0, undecided: 0, bringIn: 0, skip: 0, later: 0, imported: 0, failed: 0, reviewed: 0 }, error: null,
    createdAt, readAt: createdAt,
  };
}

test('a short day leaves out the year of today', () => {
  assert.equal(shortDay('2026-12-06T10:00:00Z', NOW), '6 Dec');
  assert.equal(shortDay('2025-03-01T10:00:00Z', NOW), '1 Mar 2025');
  assert.equal(shortDay(null, NOW), '');
});

test('where a project comes from: an export project by its name, the connector, the hook, in that order', () => {
  const assistant: ActorView = {
    id: id(), kind: 'ai_assistant', displayName: 'Claude, through the connector', authority: null,
    details: { via: 'connector', clientName: 'Claude' }, revokedAt: null,
  };
  const sources = [
    source('paste', { importedFrom: 'claude-code-hook', cwd: 'poii' }, '2026-12-10T10:00:00Z'),
    source('paste', { importedFrom: 'claude-code-hook', cwd: 'poii' }, '2026-12-12T10:00:00Z'),
    source('paste', { assistantModel: 'not stated' }, '2026-12-11T10:00:00Z', assistant.id),
    source('import', { provider: 'chatgpt', importedFrom: 'chatgpt-export', exportProjectId: 'g-p-1' }, '2026-12-06T10:00:00Z'),
    source('import', { provider: 'chatgpt', importedFrom: 'chatgpt-export', exportProjectId: 'g-p-1', exportedAt: '2026-12-05T08:00:00Z' }, '2026-12-06T10:00:00Z'),
    source('paste', {}, '2026-12-01T10:00:00Z'),
    source('chat', {}, '2026-12-02T10:00:00Z'),
  ];
  const batches = [batch([{ id: 'g-p-1', provider: 'chatgpt', name: 'POII', itemCount: 2, poiiProject: { id: P, name: 'POII' } }])];
  const { origins, others } = projectOrigins(P, sources, batches, [assistant], NOW);
  assert.deepEqual(origins.map(o => [o.way, o.title, o.count]), [
    ['export', 'ChatGPT project “POII”', 2],
    ['connector', 'Claude', 1],
    ['hook', 'Claude Code', 2],
  ]);
  assert.equal(origins[0]!.meta, 'Export of 5 Dec. A snapshot, not live · 2 conversations');
  assert.equal(origins[1]!.meta, 'Connector. Saves what the assistant is asked to save · 1 saved, the last on 11 Dec');
  assert.equal(origins[2]!.meta, 'Hook. Your prompts and the final answers, word for word · 2 sessions, the last on 12 Dec, folder “poii”');
  assert.equal(others, 2, 'pasted here and an Ask POII chat are not ways in');
});

test('without the import batches an export project is still listed, unnamed; one standing for the project shows before anything came', () => {
  const sources = [source('import', { provider: 'claude', importedFrom: 'claude-export', exportProjectId: 'uuid-1' }, '2026-12-06T10:00:00Z')];
  const unnamed = projectOrigins(P, sources, null, null, NOW).origins;
  assert.deepEqual(unnamed.map(o => [o.title, o.meta]), [['A Claude project', 'Export brought in 6 Dec. A snapshot, not live · 1 conversation']]);

  const waiting = projectOrigins(P, [], [batch([{ id: 'g-p-2', provider: 'chatgpt', name: 'Plans', itemCount: 4, poiiProject: { id: P, name: 'X' } }])], null, NOW);
  assert.deepEqual(waiting.origins.map(o => [o.title, o.meta]), [['ChatGPT project “Plans”', 'Export brought in 6 Dec. A snapshot, not live · none brought in yet']]);
  const other = projectOrigins(P, [], [batch([{ id: 'g-p-3', provider: 'chatgpt', name: 'Else', itemCount: 4, poiiProject: { id: id(), name: 'Y' } }])], null, NOW);
  assert.equal(other.origins.length, 0, 'an export project standing for another project is not this one’s');
});

test('documents from the import library are one way in per batch', () => {
  const b = batch([], '2026-12-03T09:00:00Z');
  const sources = [
    source('upload', { importBatchId: b.id, importItemId: id() }, '2026-12-04T10:00:00Z'),
    source('upload', { importBatchId: b.id, importItemId: id() }, '2026-12-04T10:00:00Z'),
  ];
  const { origins } = projectOrigins(P, sources, [b], null, NOW);
  assert.deepEqual(origins.map(o => [o.way, o.meta]), [['library', 'Import library, brought in 3 Dec. Copies of the files, not live · 2 documents']]);
});

function link(over: Partial<LinkView> & Pick<LinkView, 'id'>): LinkView {
  return {
    kind: 'supports', fromSource: { id: 'a', title: 'A' }, toSource: { id: 'b', title: 'B' }, madeBy: 'person', madeByActorId: id(),
    state: 'confirmed', basis: {}, note: '', createdAt: '2026-12-01T10:00:00Z', decidedAt: null, ...over,
  };
}

test('a project’s links: each once, rejected left out, confirmed before suggested, newest first, and which end is filed elsewhere', () => {
  const both = link({ id: 'l1', decidedAt: '2026-12-03T10:00:00Z' });
  const out = link({ id: 'l2', toSource: { id: 'z', title: 'Z' }, createdAt: '2026-12-05T10:00:00Z' });
  const waiting = link({ id: 'l3', state: 'suggested', madeBy: 'recognition', createdAt: '2026-12-09T10:00:00Z' });
  const rejected = link({ id: 'l4', state: 'rejected' });
  const lists = [[both, out, waiting, rejected], [both]];

  const known = projectLinks(lists, new Set(['a', 'b']));
  assert.deepEqual(known.confirmed.map(r => r.link.id), ['l2', 'l1']);
  assert.deepEqual(known.suggested.map(r => r.link.id), ['l3']);
  assert.deepEqual([known.confirmed[0]!.fromHere, known.confirmed[0]!.toHere], [true, false]);
  assert.equal(known.confirmed[1]!.at, '2026-12-03T10:00:00Z', 'decided links date from the decision');

  const partly = projectLinks(lists, null);
  assert.equal(partly.confirmed[0]!.toHere, null, 'not every source was read, so the page cannot say');
});
