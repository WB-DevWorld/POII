import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FolderView } from '@poii/contracts';
import {
  BROWSE_VIEWS, browseQuery, filesHref, folderChoices, folderLine, folderTree, keptAcross, markedText, parsePlace, pathText, readingPlace,
  rowBadge, sourcesListHref, splitProjects, whereFrom,
} from '../src/lib/files';
import { noticeText } from '../src/lib/notices';
import { explainCode } from '../src/lib/format';

const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const A = '1b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const B = '2b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const C = '3b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
const S = '4b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';

const folder = (id: string, name: string, parentFolderId: string | null): FolderView => ({
  id, projectId: P, parentFolderId, name, sourceCount: 0, createdAt: '2026-12-01T00:00:00.000Z',
});

test("a source's reading place: its home project and its folder there, else the first it has, else none", () => {
  const Q = '5b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  const plans = { id: A, name: 'Plans', projectId: P, path: ['POII', 'Plans'] };
  const other = { id: B, name: 'Notes', projectId: Q, path: ['Garden', 'Notes'] };
  assert.equal(readingPlace({ sourceId: S, projects: [], folders: [] }), null);
  assert.deepEqual(
    readingPlace({
      sourceId: S,
      projects: [{ id: Q, name: 'Garden', isHome: false, filedByRule: false }, { id: P, name: 'POII', isHome: true, filedByRule: false }],
      folders: [other, plans],
    }),
    { project: { id: P, name: 'POII' }, folder: { id: A, name: 'Plans', path: ['POII', 'Plans'] } },
  );
  assert.deepEqual(
    readingPlace({ sourceId: S, projects: [{ id: P, name: 'POII', isHome: false, filedByRule: true }], folders: [other] }),
    { project: { id: P, name: 'POII' }, folder: null },
  );
  assert.deepEqual(readingPlace({ sourceId: S, projects: [], folders: [other] }), {
    project: { id: Q, name: 'Garden' },
    folder: { id: B, name: 'Notes', path: ['Garden', 'Notes'] },
  });
});

test('the place comes from the address as ids and known codes only', () => {
  assert.deepEqual(parsePlace({ project: P, folder: A.toUpperCase(), item: S, q: '  plans ', offset: '50' }), {
    folder: A, project: P, item: S, q: 'plans', offset: 50,
  });
  // A saved view is a place of its own: it never combines with a project or a folder.
  assert.deepEqual(parsePlace({ view: 'waiting', project: P, folder: A }), { view: 'waiting' });
  // Anything else is dropped.
  assert.deepEqual(parsePlace({ project: '../x', folder: 'javascript:alert(1)', view: 'everything', item: 'x', offset: '-3' }), {});
  assert.deepEqual(parsePlace({ project: P, scope: 'all' }), { project: P, scope: 'all' });
  assert.deepEqual(parsePlace({ project: P, folder: A, scope: 'all' }), { project: P, folder: A }, 'scope belongs to a project only');
  // From a form, under a prefix.
  const fd = new FormData();
  fd.set('at.folder', A);
  fd.set('at.project', P);
  fd.set('folder', B);
  assert.deepEqual(parsePlace(fd, 'at.'), { folder: A, project: P });
});

test('links back to a place stay on /files and carry a notice key only', () => {
  assert.equal(filesHref({}), '/files');
  assert.equal(filesHref({ project: P, folder: A, item: S }, 'filed'), `/files?project=${P}&folder=${A}&item=${S}&notice=filed`);
  assert.equal(filesHref({ view: 'unfiled', project: P }), '/files?view=unfiled');
  assert.equal(filesHref({ project: P, scope: 'all' }), `/files?project=${P}&scope=all`);
  assert.equal(filesHref({ project: P }, '<b>x</b>'), `/files?project=${P}`);
  for (const key of ['project-created', 'folder-created', 'folder-moved', 'folder-removed', 'filed', 'filed-never-send', 'home-set', 'unfiled', 'opening-files']) {
    assert.ok(noticeText(key), `${key} has a notice`);
  }
});

test('the browse query follows the place', () => {
  // Sources in use are the page's default, asked for by name: the API's own default is both (ADR-0023 §5).
  assert.equal(browseQuery({}), '/v1/browse?archived=active&limit=50');
  assert.equal(browseQuery({ project: P }), `/v1/browse?projectId=${P}&scope=top&archived=active&limit=50`);
  assert.equal(browseQuery({ project: P, scope: 'all' }), `/v1/browse?projectId=${P}&scope=all&archived=active&limit=50`);
  assert.equal(browseQuery({ project: P, folder: A }), `/v1/browse?folderId=${A}&archived=active&limit=50`);
  assert.equal(browseQuery({ view: 'decided_now', q: 'x', offset: 50 }), '/v1/browse?view=decided_now&q=x&archived=active&offset=50&limit=50');
  assert.equal(browseQuery({ archived: 'archived' }), '/v1/browse?archived=archived&limit=50');
  assert.equal(browseQuery({ view: 'waiting', archived: 'all' }, 1), '/v1/browse?view=waiting&archived=all&limit=1');
  // Choosing a source for a record changes nothing in what is listed.
  assert.equal(browseQuery({ project: P, addTo: S }), browseQuery({ project: P }));
  assert.deepEqual(BROWSE_VIEWS, ['decided_now', 'waiting', 'replaced', 'never_sent', 'unfiled']);
});

test('projects in use go at the top and archived ones into their own group, each still in the order the API gave', () => {
  const project = (id: string, name: string, archivedAt: string | null) => ({ id, name, archivedAt });
  const all = [
    project(A, 'Allotment', '2026-12-01T09:00:00.000Z'),
    project(B, 'Beds', null),
    project(C, 'Compost', '2026-11-03T09:00:00.000Z'),
    project(P, 'Plans', null),
  ];
  const { inUse, archived } = splitProjects(all);
  assert.deepEqual(inUse.map(p => p.name), ['Beds', 'Plans']);
  assert.deepEqual(archived.map(p => p.name), ['Allotment', 'Compost']);
  // Every project is in exactly one of the two: none is lost from the tree.
  assert.equal(inUse.length + archived.length, all.length);
  assert.deepEqual(splitProjects([]), { inUse: [], archived: [] });
  // An archived project is browsed like any other: the same links, the same browse query.
  assert.equal(filesHref({ project: A }), `/files?project=${A}`);
  assert.equal(browseQuery({ project: A }), `/v1/browse?projectId=${A}&scope=top&archived=active&limit=50`);
});

test('folders become a tree by name, with paths for choosing and the line from the top', () => {
  const folders = [folder(C, 'later', B), folder(A, 'Plans', null), folder(B, '2026', A), folder(S, 'Archive', null)];
  const tree = folderTree(folders);
  assert.deepEqual(tree.map(n => n.name), ['Archive', 'Plans']);
  assert.deepEqual(tree[1]!.children.map(n => n.name), ['2026']);
  assert.deepEqual(tree[1]!.children[0]!.children.map(n => n.name), ['later']);
  assert.deepEqual(folderChoices(folders).map(c => pathText(c.path)), ['Archive', 'Plans', 'Plans › 2026', 'Plans › 2026 › later']);
  assert.deepEqual(folderLine(folders, C).map(f => f.name), ['Plans', '2026', 'later']);
  assert.deepEqual(folderLine(folders, 'missing'), []);
  // A folder whose parent is not there never disappears: it goes to the top.
  assert.deepEqual(folderTree([folder(A, 'Lost', B)]).map(n => n.name), ['Lost']);
});

test('where a source came from, and what is marked in it, in plain words', () => {
  assert.equal(whereFrom({ kind: 'import', origin: { importedFrom: 'chatgpt-export', provider: 'chatgpt' } }), 'A ChatGPT conversation, from an export');
  assert.equal(whereFrom({ kind: 'import', origin: { importedFrom: 'claude-export' } }), 'A Claude conversation, from an export');
  assert.equal(whereFrom({ kind: 'paste', origin: { importedFrom: 'claude-code-hook', cwd: 'poii' } }), 'A Claude Code session in poii, saved by the hook');
  assert.equal(whereFrom({ kind: 'paste', origin: { sample: true } }), 'The made-up sample conversation from Start');
  assert.equal(whereFrom({ kind: 'upload', origin: { fileName: 'notes.md' } }), 'An uploaded file, file “notes.md”');
  assert.equal(whereFrom({ kind: 'upload', origin: { importBatchId: 'x', fileName: 'a.md' } }), 'A document from the import library, file “a.md”');
  assert.equal(whereFrom({ kind: 'paste', origin: { platform: 'Slack' } }), 'Pasted in, from Slack');
  assert.equal(whereFrom({ kind: 'paste', origin: {} }), 'Pasted in');

  assert.equal(markedText({ recordCount: 0, candidateCount: 0 }), 'Nothing marked yet.');
  assert.equal(markedText({ recordCount: 1, candidateCount: 0 }), 'One record is marked in it.');
  assert.equal(markedText({ recordCount: 1, candidateCount: 1 }), 'One record is marked in it; it waits for your review.');
  assert.equal(markedText({ recordCount: 3, candidateCount: 1 }), '3 records are marked in it; 1 waits for your review.');
  assert.equal(markedText({ recordCount: 2, candidateCount: 2 }), '2 records are marked in it; all wait for your review.');
  assert.deepEqual(rowBadge({ recordCount: 3, candidateCount: 2 }), { text: '2 waiting', tone: 'waiting' });
  assert.deepEqual(rowBadge({ recordCount: 3, candidateCount: 0 }), { text: '3 marked', tone: 'marked' });
  assert.deepEqual(rowBadge({ recordCount: 0, candidateCount: 0 }), { text: 'Nothing marked yet', tone: 'none' });
});

test('every refusal of the folders API is explained in plain words', () => {
  for (const code of ['folder_cycle', 'folder_other_project', 'project_name_taken', 'project_archived']) {
    const text = explainCode(code) ?? '';
    assert.ok(text, `${code} has a plain explanation`);
    assert.match(text, /Nothing was changed\.$/, `${code} says nothing changed`);
    assert.doesNotMatch(text, /_/, `${code}: no code in the words`);
  }
});

// ----- the flat list of sources, folded into Files and folders (ADR-0023 §5) -----------------------------------------

test('archived sources apart and the record a source is chosen for come from the address as known codes and ids only', () => {
  assert.deepEqual(parsePlace({ archived: 'archived' }), { archived: 'archived' });
  assert.deepEqual(parsePlace({ archived: 'all', addTo: S.toUpperCase() }), { archived: 'all', addTo: S });
  // Sources in use are the default and need no word in the address; anything else is dropped.
  assert.deepEqual(parsePlace({ archived: 'active' }), {});
  assert.deepEqual(parsePlace({ archived: 'true', addTo: 'javascript:alert(1)' }), {});
  // From a form, under a prefix: a filing comes back to the same choice.
  const fd = new FormData();
  fd.set('at.archived', 'all');
  fd.set('at.addTo', S);
  fd.set('archived', 'archived');
  assert.deepEqual(parsePlace(fd, 'at.'), { archived: 'all', addTo: S });
});

test('links within /files keep Archived or All sources and the record a source is chosen for', () => {
  assert.equal(filesHref({ archived: 'archived' }), '/files?archived=archived');
  assert.equal(
    filesHref({ project: P, q: 'plans', archived: 'all', offset: 50, item: A, addTo: S }, 'filed'),
    `/files?project=${P}&q=plans&archived=all&offset=50&item=${A}&addTo=${S}&notice=filed`,
  );
  assert.deepEqual(keptAcross({ project: P, folder: A, q: 'x', offset: 50, item: B, archived: 'all', addTo: S }), { archived: 'all', addTo: S });
  assert.deepEqual(keptAcross({ project: P }), {});
  // With nothing chosen, a link to another place is exactly what it was before the fold.
  assert.equal(filesHref({ ...keptAcross({ q: 'x' }), project: P }), `/files?project=${P}`);
  assert.equal(filesHref({ ...keptAcross({ archived: 'archived', addTo: S }), view: 'waiting' }), `/files?view=waiting&archived=archived&addTo=${S}`);
});

test("an old address of the flat list leads to /files with its query, archived in the words of /files", () => {
  assert.equal(sourcesListHref({}), '/files');
  // The flat list's Show: Active (false, its default and the default of /files), Archived (true), All.
  assert.equal(sourcesListHref({ archived: 'false' }), '/files');
  assert.equal(sourcesListHref({ archived: 'true' }), '/files?archived=archived');
  assert.equal(sourcesListHref({ archived: 'all' }), '/files?archived=all');
  // Its pages, its picking mode and the notice after a deletion, in the order they came.
  assert.equal(sourcesListHref({ archived: 'true', offset: '50', addTo: S }), `/files?archived=archived&offset=50&addTo=${S}`);
  assert.equal(sourcesListHref({ addTo: S }), `/files?addTo=${S}`);
  assert.equal(sourcesListHref({ notice: 'deleted' }), '/files?notice=deleted');
  // Every value of every name is kept; what /files does not know it ignores, as the flat list did.
  assert.equal(sourcesListHref({ x: ['1', '2'], archived: ['true', 'all'] }), '/files?x=1&x=2&archived=archived&archived=all');
  assert.equal(sourcesListHref({ q: 'a b&c' }), '/files?q=a+b%26c');
  // The new address reads back as the same choice.
  assert.deepEqual(parsePlace(Object.fromEntries(new URL(sourcesListHref({ archived: 'true', addTo: S, offset: '50' }), 'http://poii.test').searchParams)), {
    archived: 'archived', addTo: S, offset: 50,
  });
});
