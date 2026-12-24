// Files and folders (ADR-0015 §5): what the page and its actions share. Plain functions with no 'use client', so
// the page, the server actions and the unit tests all use the same ones.
//
// The page keeps its whole state in the address: `?project=`, `?folder=`, `?view=`, `?item=` (the item whose details
// show), `?q=`, `?scope=`, `?archived=` (active, archived or all sources), `?addTo=` (a record a source is being
// chosen for) and `?offset=`. Only ids and known codes are ever read from it, so a link built here can
// only lead back to /files.
import type { BrowseResponse, BrowseView, FolderView, SourceFiling, SourceView, WorkApp } from '@poii/contracts';
import { browseViewTerms, labelOf, workAppTerms } from './labels';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every saved view, in the order the tree lists them (the codes come from the label map, which names them all). */
export const BROWSE_VIEWS = Object.keys(browseViewTerms) as BrowseView[];

/** How many items one page of the list shows. */
export const FILES_PAGE = 50;

export type FilesPlace = {
  project?: string;
  folder?: string;
  view?: BrowseView;
  /** The item whose details show. Chosen on purpose: on a phone its details open as a sheet. */
  item?: string;
  q?: string;
  /** With a project: `all` shows everything in it, folders included; the default shows what is in none of its folders. */
  scope?: 'all';
  /**
   * Which sources: `active` (not archived), `archived` only, or `all`. Left out, the list shows the active ones (the
   * owner's decision 28, 15 Dec 2026: shownArchived). GET /v1/browse itself, left without it, gives both.
   */
  archived?: FilesArchived;
  /**
   * A record a source is being chosen for, to add a passage from it as evidence (ADR-0023 §5: the picking mode of the
   * folded sources list). Opening a source then leads to its details at "Add evidence" for that record.
   */
  addTo?: string;
  offset?: number;
};

export type FilesArchived = 'active' | 'archived' | 'all';
export const FILES_ARCHIVED: readonly FilesArchived[] = ['active', 'archived', 'all'];

/** Which sources All files and folders shows: the ones asked for, or else the active ones (the owner's decision 28). */
export const shownArchived = (place: Pick<FilesPlace, 'archived'>): FilesArchived => place.archived ?? 'active';

type Raw = Record<string, string | string[] | undefined> | FormData;

function one(raw: Raw, key: string): string | undefined {
  const value = raw instanceof FormData ? raw.get(key) : raw[key];
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v : undefined;
}

export function idOrUndefined(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v && UUID.test(v) ? v.toLowerCase() : undefined;
}

export function isBrowseView(value: string | undefined): value is BrowseView {
  return !!value && (BROWSE_VIEWS as string[]).includes(value);
}

/**
 * The place from the address (or from a form's `at.*` fields, with `prefix: 'at.'`). Anything that is not an id or a
 * known code is dropped. A saved view is a place of its own: it never combines with a project or a folder.
 */
export function parsePlace(raw: Raw, prefix = ''): FilesPlace {
  const view = one(raw, `${prefix}view`);
  const q = one(raw, `${prefix}q`)?.trim().slice(0, 200);
  const offset = Number(one(raw, `${prefix}offset`) ?? 0);
  const place: FilesPlace = {};
  if (isBrowseView(view)) place.view = view;
  else {
    const folder = idOrUndefined(one(raw, `${prefix}folder`));
    const project = idOrUndefined(one(raw, `${prefix}project`));
    if (folder) place.folder = folder;
    if (project) place.project = project;
    if (project && !folder && one(raw, `${prefix}scope`) === 'all') place.scope = 'all';
  }
  const item = idOrUndefined(one(raw, `${prefix}item`));
  if (item) place.item = item;
  const archived = one(raw, `${prefix}archived`);
  if (archived && (FILES_ARCHIVED as string[]).includes(archived)) place.archived = archived as FilesArchived;
  const addTo = idOrUndefined(one(raw, `${prefix}addTo`));
  if (addTo) place.addTo = addTo;
  if (q) place.q = q;
  if (Number.isInteger(offset) && offset > 0) place.offset = offset;
  return place;
}

/** The address of a place, with an optional notice key. Keys are fixed words (lib/notices.ts), never free text. */
export function filesHref(place: FilesPlace, notice?: string): string {
  const query = new URLSearchParams();
  if (place.view) query.set('view', place.view);
  else {
    if (place.project) query.set('project', place.project);
    if (place.folder) query.set('folder', place.folder);
    if (place.scope === 'all' && place.project && !place.folder) query.set('scope', 'all');
  }
  if (place.q) query.set('q', place.q);
  if (place.archived) query.set('archived', place.archived);
  if (place.addTo) query.set('addTo', place.addTo);
  if (place.offset) query.set('offset', String(place.offset));
  if (place.item) query.set('item', place.item);
  if (notice && /^[a-z-]+$/.test(notice)) query.set('notice', notice);
  const text = query.toString();
  return `/files${text ? `?${text}` : ''}`;
}

/**
 * Where a source in the list leads: its reading view, or, while a source is being chosen for a record (`addTo`), its
 * details at "Add evidence" for that record, as the folded sources list did.
 */
export function openHref(sourceId: string, place: Pick<FilesPlace, 'addTo'>): string {
  return place.addTo ? `/sources/${sourceId}/read?addTo=${place.addTo}#add-evidence` : `/sources/${sourceId}/read`;
}

/** The browse API's query for a place (GET /v1/browse). */
export function browseQuery(place: FilesPlace, limit = FILES_PAGE): string {
  const query = new URLSearchParams();
  if (place.view) query.set('view', place.view);
  else if (place.folder) query.set('folderId', place.folder);
  else if (place.project) {
    query.set('projectId', place.project);
    query.set('scope', place.scope === 'all' ? 'all' : 'top');
  }
  if (place.q) query.set('q', place.q);
  if (place.archived) query.set('archived', place.archived);
  if (place.offset) query.set('offset', String(place.offset));
  query.set('limit', String(limit));
  return `/v1/browse?${query.toString()}`;
}

/**
 * `GET /v1/files/page` for a place (owner's page budget): the list as `browseQuery` asks for it, the item whose details
 * show, and how many of its suggestions to give.
 */
export function filesPageQuery(place: FilesPlace, suggestionsLimit: number): string {
  const query = new URLSearchParams(browseQuery(place).slice('/v1/browse?'.length));
  if (place.item) query.set('item', place.item);
  query.set('suggestionsLimit', String(suggestionsLimit));
  return `/v1/files/page?${query.toString()}`;
}

// ----- the projects --------------------------------------------------------------------------------------

/**
 * The projects the tree lists, from `GET /v1/projects?archived=true`, which answers with the archived ones as well
 * as those in use: those in use, at the top and for filing, and the archived ones, for the "Archived projects" group
 * at the end. An archived project stays to browse, so a source filed only there is still reached by browsing
 * (ADR-0015 §5). Both keep the API's order, by name.
 */
export function splitProjects<P extends { archivedAt: string | null }>(all: P[]): { inUse: P[]; archived: P[] } {
  return { inUse: all.filter(p => !p.archivedAt), archived: all.filter(p => !!p.archivedAt) };
}

// ----- the folder tree ----------------------------------------------------------------------------------

export type FolderNode = FolderView & { children: FolderNode[] };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** A project's folders as a tree, by name at every level. A folder whose parent is missing goes to the top. */
export function folderTree(folders: FolderView[]): FolderNode[] {
  const nodes = new Map<string, FolderNode>(folders.map(f => [f.id, { ...f, children: [] }]));
  const top: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentFolderId ? nodes.get(node.parentFolderId) : undefined;
    if (parent && parent !== node) parent.children.push(node);
    else top.push(node);
  }
  const sort = (list: FolderNode[]) => {
    list.sort(byName);
    for (const n of list) sort(n.children);
    return list;
  };
  return sort(top);
}

/** The folders from the top of the project down to this one (itself last). Empty when it is not there. */
export function folderLine(folders: FolderView[], folderId: string): FolderView[] {
  const byId = new Map(folders.map(f => [f.id, f]));
  const line: FolderView[] = [];
  for (let at = byId.get(folderId), steps = 0; at && steps < 1000; steps++) {
    line.unshift(at);
    at = at.parentFolderId ? byId.get(at.parentFolderId) : undefined;
  }
  return line;
}

/** Every folder of a project, depth first and by name, each with its path below the project ("Plans › 2026"). */
export function folderChoices(folders: FolderView[]): { folder: FolderView; path: string[] }[] {
  const out: { folder: FolderView; path: string[] }[] = [];
  const walk = (nodes: FolderNode[], above: string[]) => {
    for (const n of nodes) {
      const path = [...above, n.name];
      out.push({ folder: n, path });
      walk(n.children, path);
    }
  };
  walk(folderTree(folders), []);
  return out;
}

// ----- a source's place, for the reading view ------------------------------------------------------------

export type ReadingPlace = {
  project: { id: string; name: string };
  /** The folder it is filed in within that project, with the names on the way down (the project's name first). */
  folder: { id: string; name: string; path: string[] } | null;
};

/**
 * Where a source lives, for the reading view's breadcrumb and its folder pane (the reading-first sketches): its home
 * project (else the first it is filed in) and its first folder in that project. A source filed only in a folder
 * still has that folder's project. Null when it is filed nowhere.
 */
export function readingPlace(filing: SourceFiling): ReadingPlace | null {
  const project = filing.projects.find(p => p.isHome) ?? filing.projects[0];
  const folder = (project ? filing.folders.find(f => f.projectId === project.id) : undefined) ?? (project ? undefined : filing.folders[0]);
  if (project) return { project: { id: project.id, name: project.name }, folder: folder ? { id: folder.id, name: folder.name, path: folder.path } : null };
  if (folder) return { project: { id: folder.projectId, name: folder.path[0] ?? '' }, folder: { id: folder.id, name: folder.name, path: folder.path } };
  return null;
}

/** "Project › Folder › Subfolder". */
export function pathText(path: string[]): string {
  return path.filter(Boolean).join(' › ');
}

// ----- the details pane -----------------------------------------------------------------------------

const str = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Where a source came from, in plain words, from what its origin recorded. */
export function whereFrom(source: Pick<SourceView, 'kind' | 'origin'>): string {
  const origin = (source.origin ?? {}) as Record<string, unknown>;
  if (origin.sample === true) return 'The made-up sample conversation from Home';
  const importedFrom = str(origin.importedFrom);
  if (importedFrom === 'chatgpt-export') return 'A ChatGPT conversation, from an export';
  if (importedFrom === 'claude-export') return 'A Claude conversation, from an export';
  if (importedFrom === 'meeting-transcript') return str(origin.fileName) ? `A meeting transcript, file “${str(origin.fileName)}”` : 'A meeting transcript';
  if (importedFrom === 'meeting-recording') return 'A meeting recorded in POII, turned into text by AI';
  if (importedFrom === 'work-app') {
    const app = str(origin.app);
    return `Read from ${app && Object.hasOwn(workAppTerms, app) ? labelOf(workAppTerms, app as WorkApp) : 'a work app'}${str(origin.connectionName) ? `, by the connection “${str(origin.connectionName)}”` : ''}`;
  }
  if (importedFrom === 'claude-code-hook') {
    const project = str(origin.cwd);
    return project ? `A Claude Code session in ${project}, saved by the hook` : 'A Claude Code session, saved by the hook';
  }
  const parts: string[] = [];
  if (str(origin.importBatchId)) parts.push(source.kind === 'upload' ? 'A document from the import library' : 'From the import library');
  else if (source.kind === 'upload') parts.push('An uploaded file');
  else if (source.kind === 'import') parts.push('A conversation from an export');
  else parts.push('Pasted in');
  const platform = str(origin.platform);
  if (platform) parts.push(`from ${platform}`);
  const fileName = str(origin.fileName);
  if (fileName) parts.push(`file “${fileName}”`);
  return parts.join(', ');
}

/** How many records are marked in a source, and how many of them wait for review, in plain words. */
export function markedText(source: Pick<SourceView, 'recordCount' | 'candidateCount'>): string {
  const { recordCount: n, candidateCount: waiting } = source;
  if (!n) return 'Nothing marked yet.';
  const marked = n === 1 ? 'One record is marked in it' : `${n} records are marked in it`;
  if (!waiting) return `${marked}.`;
  if (waiting === n) return `${marked}; ${n === 1 ? 'it waits' : 'all wait'} for your review.`;
  return `${marked}; ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for your review.`;
}

/**
 * How many files each choice above the list shows here, for "Active N", "Archived N" and "All N" (the owner's decision
 * 30, 15 Dec 2026): GET /v1/browse counts the same place, view and title filter whatever `?archived=` asked.
 */
export function archivedCounts(byArchived: BrowseResponse['byArchived']): Record<FilesArchived, number> {
  return { active: byArchived.active, archived: byArchived.archived, all: byArchived.active + byArchived.archived };
}

/** "N decided" on a file's row (the owner's decision 30): the decisions in force that rest on it. None: no tag. */
export function decidedTag(source: Pick<SourceView, 'decidedCount'>): string | null {
  return source.decidedCount > 0 ? `${source.decidedCount} decided` : null;
}

/** The short word on a row: what waits, what is marked, or nothing yet. */
export function rowBadge(source: Pick<SourceView, 'recordCount' | 'candidateCount'>): { text: string; tone: 'waiting' | 'marked' | 'none' } {
  if (source.candidateCount) return { text: `${source.candidateCount} waiting`, tone: 'waiting' };
  if (source.recordCount) return { text: `${source.recordCount} marked`, tone: 'marked' };
  return { text: 'Nothing marked yet', tone: 'none' };
}
