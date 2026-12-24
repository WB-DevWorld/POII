import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import type { ActorView, BrowseResponse, FolderView, ProjectView, RecordDetail, SourceFiling, SourceView, SuggestionsResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Icon } from '@/components/Icon';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SuggestionList } from '@/components/Suggestions';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { meTry } from '@/lib/me';
import { foldersByProject } from '@/lib/folders';
import { apiTry, type Problem, type Result } from '@/lib/api';
import {
  BROWSE_VIEWS, FILES_PAGE, archivedCounts, browseQuery, decidedTag, filesHref, folderChoices, folderLine, folderTree, markedText, openHref, parsePlace, pathText, rowBadge,
  shownArchived, splitProjects, whereFrom, type FilesArchived, type FilesPlace, type FolderNode,
} from '@/lib/files';
import { formatDay } from '@/lib/format';
import { browseViewTerms, codeTitle, labelOf, sourceKindTerms } from '@/lib/labels';
import { type SearchParams } from '@/lib/notices';
import { SOURCE_SUGGESTIONS, actorNames, countBySource, suggestionsApiPath, suggestionsHref, type SuggestionsPlace } from '@/lib/suggestions';
import {
  createFolderAction, createProjectAction, fileSourceAction, makeHomeAction, moveFolderAction, removeFolderAction, renameFolderAction,
  unfileSourceAction,
} from './actions';
import s from './files.module.css';

// Files and folders (ADR-0015 §5), after the reading-first sketches: a folder tree (projects at the top, nested
// folders, saved views), the items in the chosen place, and the details of one item: where it came from, where it
// is filed and what is marked in it. A way to find things laid over the same sources, never a second place where
// knowledge lives: filing, moving and taking out never change a source or its records.
//
// Archived projects stay to browse: they sit in a fold at the end of the tree, closed until opened (open while one
// of them is in view), each marked Archived. Inside, browsing works as in any project; filing into one and changing
// its folders are left out, and so is making it a source's home, because the API refuses to file into it.
//
// Not a registry (ADR-0023 §6): the page opens with one sentence saying what this place holds, and has one main action,
// bringing something in. A row leads with the title, then its project and the date; how it came in is a plain-word
// tag. The details open with the title too, and keep the ids and hashes under "Technical details".
//
// Everything is rendered on the server from the address (lib/files.ts), so it works without JavaScript. Device
// classes (ADR-0015 §7), by window media queries in files.module.css: from 1600 px the three panes sit side by side;
// below that a file's details show only when chosen, as a sheet at the right edge (a bottom sheet on a phone). From
// 1100 px the tree sits beside the list; under it, above. On a phone the tree is a bottom sheet, opened from a chip
// that names the place (a link to #projects, so it opens without JavaScript).
//
// Organising suggestions (ADR-0021 §10), dashed and apart from records waiting for review: each source in the list
// says how many wait for it, a project or folder links to those waiting there, and the details list the chosen
// source's filing and label suggestions with Confirm, "File it here" and Reject.
//
// All files and folders (ADR-0023 §5): the flat sources list (/sources) folded in here. What only it had is here now:
// active, archived or all sources (`?archived=`, each archived source marked so), "Add a source", and choosing the
// source of one more passage for a record (`?addTo=`), which every link of the page keeps until a source is chosen.
// Left out, `?archived=` is Active, as the flat list's was (the owner's decision 28, 15 Dec 2026): the counts of the
// tree follow it, and a place with nothing active says how many archived files it holds, with the way to them.

export const metadata: Metadata = { title: 'Files and folders' };

type Item = { source: SourceView; filing: SourceFiling };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** The first sentence of a glossary meaning: the page opens with one sentence (ADR-0023 §6); the glossary has the rest. */
const firstSentence = (text: string) => (text.includes('. ') ? text.slice(0, text.indexOf('. ') + 1) : text);

/** The waiting suggestions read at once to count them for the sources listed; past it, each source is asked alone. */
const COUNTED = 500;

/** How many suggestions wait for each listed source: from the one read of this place, or else one small read each. */
async function waitingCounts(ids: string[], here: Result<SuggestionsResponse>): Promise<Map<string, number>> {
  if (here.ok && here.data.total <= here.data.items.length) return countBySource(here.data.items);
  const each = await Promise.all(ids.map(id => apiTry<SuggestionsResponse>(suggestionsApiPath({ source: id, limit: 1 }))));
  return new Map(ids.map((id, i) => {
    const r = each[i];
    return [id, r?.ok ? r.data.total : 0];
  }));
}

/** Hidden fields that bring an action back to the place it was taken from (files/actions.ts, `at.*`). */
function AtFields({ place }: { place: FilesPlace }) {
  const fields: [string, string | undefined][] = [
    ['at.project', place.project],
    ['at.folder', place.folder],
    ['at.view', place.view],
    ['at.scope', place.scope],
    ['at.q', place.q],
    ['at.archived', place.archived],
    ['at.addTo', place.addTo],
    ['at.offset', place.offset ? String(place.offset) : undefined],
  ];
  return (
    <>
      {fields.map(([name, value]) => (value ? <input key={name} type="hidden" name={name} value={value} /> : null))}
    </>
  );
}

/** One project in the tree; the one in view shows its folders under it. An archived one says so in words. */
/** What every link of the page carries along: which sources, and the record a source is being chosen for. */
type Keep = Pick<FilesPlace, 'archived' | 'addTo'>;

function ProjectNode({ project, open, here, tree, current, keep }: {
  project: ProjectView; open: boolean; here: boolean; tree: FolderNode[]; current: string | undefined; keep: Keep;
}) {
  return (
    <li>
      <a className={s.node} href={filesHref({ ...keep, project: project.id })} aria-current={here ? 'page' : undefined} data-testid="tree-project">
        <span className={s.chev}>
          <Icon name={open ? 'down' : 'right'} />
        </span>
        <span className={s.nodeName}>{project.name}</span>
        {project.archivedAt ? <span className="tag">Archived</span> : null}
        <span className={s.nodeCount}>{project.sourceCount}</span>
      </a>
      {open ? <Branch nodes={tree} project={project.id} current={current} keep={keep} /> : null}
    </li>
  );
}

function Branch({ nodes, project, current, keep }: { nodes: FolderNode[]; project: string; current: string | undefined; keep: Keep }) {
  if (!nodes.length) return null;
  return (
    <ul className={s.branch}>
      {nodes.map(node => (
        <li key={node.id}>
          <a
            className={s.node}
            href={filesHref({ ...keep, project, folder: node.id })}
            aria-current={node.id === current ? 'page' : undefined}
            data-testid="tree-folder"
          >
            <Icon name="files" />
            <span className={s.nodeName}>{node.name}</span>
            <span className={s.nodeCount}>{node.sourceCount}</span>
          </a>
          <Branch nodes={node.children} project={project} current={current} keep={keep} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A small disclosure holding one form, so the list's header stays short until a tool is wanted. `quiet`: a quiet
 * button with a plus ("New project" in the tree); otherwise a pill with a chevron that turns when it opens.
 */
function Tool({ label, testId, children, open = false, quiet = false }: {
  label: string; testId: string; children: ReactNode; open?: boolean; quiet?: boolean;
}) {
  return (
    <details className={quiet ? `${s.tool} ${s.quietTool}` : s.tool} data-testid={testId} open={open}>
      <summary>
        {quiet ? <Icon name="plus" /> : null}
        {label}
        {quiet ? null : <Icon name="right" />}
      </summary>
      <div className={s.toolBody}>{children}</div>
    </details>
  );
}

/**
 * Which files the list shows (`?archived=`): links styled as chips, so they work without JavaScript. Left out, Active.
 * Each says how many files it shows here (the owner's decision 30): "Active N", "Archived N", "All N".
 */
const ARCHIVED_CHOICES: { code: FilesArchived; label: string }[] = [
  { code: 'active', label: 'Active' },
  { code: 'archived', label: 'Archived' },
  { code: 'all', label: 'All' },
];

export default async function FilesPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const asked = parsePlace(sp);
  const shown = shownArchived(asked);

  // The suggestions waiting here: in this folder, or in this project, or (everywhere and in saved views) all of them.
  const where: SuggestionsPlace['where'] = asked.view
    ? undefined
    : asked.folder
      ? { kind: 'folder', id: asked.folder }
      : asked.project
        ? { kind: 'project', id: asked.project }
        : undefined;
  const [projectsResult, foldersResult, listResult, hereResult, everythingResult, ...viewResults] = await Promise.all([
    // The archived projects too, for their fold at the end of the tree.
    apiTry<ProjectView[]>('/v1/projects?archived=true'),
    // Every folder in one call (an archived project's are used only while it is in view).
    foldersByProject(true),
    apiTry<BrowseResponse>(browseQuery({ ...asked, archived: shown })),
    apiTry<SuggestionsResponse>(suggestionsApiPath({ where, limit: COUNTED })),
    // How many files there are in all, for the tree's "Everything" (A9), counted as the saved views are.
    apiTry<BrowseResponse>(browseQuery({ archived: shown }, 1)),
    ...BROWSE_VIEWS.map(view => apiTry<BrowseResponse>(browseQuery({ view, archived: shown }, 1))),
  ]);
  // Nothing active here: how many archived files the place holds, so the empty place says so and leads to them.
  const hiddenArchived =
    shown === 'active' && !asked.offset && listResult.ok && listResult.data.items.length === 0
      ? await apiTry<BrowseResponse>(browseQuery({ ...asked, archived: 'archived', offset: undefined }, 1)).then(r => (r.ok ? r.data.total : 0))
      : 0;
  // `?addTo=`: the page was opened from a record to choose the source of one more passage.
  const target = asked.addTo ? await apiTry<RecordDetail>(`/v1/records/${asked.addTo}`) : null;
  const picking = target?.ok ? target.data : null;
  const { inUse: projects, archived: archivedProjects } = splitProjects(projectsResult.ok ? projectsResult.data : []);
  // The folders of every project in use (for the tree and for filing), and of an archived one only while it is in view.
  const withFolders = [...projects, ...archivedProjects.filter(p => p.id === asked.project)];
  const allFolders = foldersResult.ok ? foldersResult.data : new Map<string, FolderView[]>();
  const foldersOf = new Map<string, FolderView[]>(withFolders.map(p => [p.id, allFolders.get(p.id) ?? []]));

  // The place as it really is: a folder names its project, whatever the address said.
  const folder = asked.folder ? [...foldersOf.values()].flat().find(f => f.id === asked.folder) : undefined;
  const project = withFolders.find(p => p.id === (folder?.projectId ?? asked.project));
  const archivedHere = !!project?.archivedAt;
  const place: FilesPlace = { ...asked, ...(folder ? { project: folder.projectId } : {}), addTo: picking?.id };
  const keep: Keep = { archived: place.archived, addTo: place.addTo };
  const atRoot = !place.project && !place.folder && !place.view;
  const projectFolders = project ? foldersOf.get(project.id) ?? [] : [];
  const tree = folderTree(projectFolders);
  const line = folder ? folderLine(projectFolders, folder.id) : [];
  const findNode = (nodes: FolderNode[], id: string): FolderNode | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n;
      const found = findNode(n.children, id);
      if (found) return found;
    }
    return undefined;
  };
  const subfolders = folder ? findNode(tree, folder.id)?.children ?? [] : project && place.scope !== 'all' ? tree : [];

  const list = listResult.ok ? listResult.data : null;
  const items: Item[] = list?.items ?? [];
  const counts = list ? archivedCounts(list.byArchived) : null;
  // The item whose details show: the one chosen, or else the first one (shown beside the list, never as a sheet).
  let chosen: Item | null = place.item ? items.find(i => i.source.id === place.item) ?? null : items[0] ?? null;
  let chosenProblem: Problem | null = null;
  if (place.item && !chosen) {
    const [source, filing] = await Promise.all([
      apiTry<SourceView>(`/v1/sources/${place.item}`),
      apiTry<SourceFiling>(`/v1/sources/${place.item}/filing`),
    ]);
    if (source.ok && filing.ok) chosen = { source: source.data, filing: filing.data };
    else chosenProblem = !source.ok ? source.problem : !filing.ok ? filing.problem : null;
  }
  const explicit = !!place.item && !!chosen;
  const [waiting, chosenSuggestions, actorsResult, meResult] = await Promise.all([
    waitingCounts(items.map(i => i.source.id), hereResult),
    chosen ? apiTry<SuggestionsResponse>(suggestionsApiPath({ source: chosen.source.id, limit: SOURCE_SUGGESTIONS })) : null,
    chosen ? apiTry<ActorView[]>('/v1/actors') : null,
    chosen ? meTry() : null,
  ]);
  const hereWaiting = where && hereResult.ok ? hereResult.data.total : 0;

  // The page's heading never changes (A18); the place in view is named by the list's own heading: the folder, the
  // project, the saved view, or "Everything" at the top level (the tree's first node, A9).
  const title = folder?.name ?? project?.name ?? (place.view ? labelOf(browseViewTerms, place.view) : 'Everything');
  // One sentence saying what this place holds, under its heading; none at the top level, where the page's own sentence
  // says it. (That a saved view fills itself, and that a file can sit in several folders, is said once, under the
  // saved views in the tree.)
  const note = place.view
    ? firstSentence(browseViewTerms[place.view].meaning)
    : folder
      ? 'The conversations and documents filed directly in this folder.'
      : project
        ? place.scope === 'all'
          ? 'Everything filed in this project, its folders included.'
          : 'The folders of this project, and what is filed in it but in none of its folders.'
        : null;
  const archivedNote = project?.archivedAt
    ? `${project.name} was archived on ${formatDay(project.archivedAt)}. What is filed in it stays here to browse; nothing new can be filed in it.`
    : null;
  const shownFrom = (place.offset ?? 0) + 1;
  const shownTo = (place.offset ?? 0) + items.length;
  const listGone = !listResult.ok && listResult.problem.status === 404;

  return (
    <section className={s.files}>
      <header className={s.head}>
        <div className={s.titleRow}>
          <h1>Files and folders</h1>
          {/* The main action is bringing something in (Home's three ways); "Add a source" is the quiet one beside it. While a
              file is being chosen for a record, neither: the person is choosing among what is already here. */}
          {picking ? null : (
            <div className={s.actions}>
              <a className="button secondary" href="/sources/new" data-testid="add-source">Add a source</a>
              <a className="button" href="/home#way-bring" data-testid="files-bring-in">
                <Icon name="import" />
                Bring in
              </a>
            </div>
          )}
        </div>
        <p className={s.note} data-testid="page-purpose">
          Every conversation and document POII keeps for you, newest first, with the projects and folders you file them in.
        </p>
      </header>
      <PageNotice notice={sp.notice} />
      {picking ? (
        <p className="notice" role="status" data-testid="picking-source">
          Choose the file that holds the passage to add to <a href={`/records/${picking.id}`}>{picking.title}</a>.{' '}
          <a href={filesHref({ ...place, addTo: undefined, item: undefined })}>Stop choosing</a>
        </p>
      ) : null}

      <div className={s.layout}>
        <nav id="projects" className={s.tree} aria-label="Projects, folders and saved views" data-testid="files-tree">
          {/* On a phone the tree is a sheet (A8): Close leads back to the chip that opened it. */}
          <a className={s.treeClose} href="#files-where" data-testid="files-tree-close">
            <Icon name="close" />
            <span>Close</span>
          </a>
          <h2 className={s.paneTitle}>Projects and folders</h2>
          {/* The top of the tree: everything POII keeps, wherever it is filed (A9). */}
          <a className={s.node} href={filesHref(keep)} aria-current={atRoot ? 'page' : undefined} data-testid="tree-everything">
            <Icon name="files" />
            <span className={s.nodeName}>Everything</span>
            <span className={s.nodeCount}>{everythingResult.ok ? everythingResult.data.total : ''}</span>
          </a>
          {!projectsResult.ok ? <ProblemNotice problem={projectsResult.problem} title="The projects could not be loaded." /> : null}
          {projects.length ? (
            <ul className={s.branch}>
              {projects.map(p => (
                <ProjectNode
                  key={p.id}
                  project={p}
                  open={p.id === project?.id}
                  here={p.id === project?.id && !folder && !place.view}
                  tree={tree}
                  current={folder?.id}
                  keep={keep}
                />
              ))}
            </ul>
          ) : projectsResult.ok ? (
            <p className={s.hint}>
              {archivedProjects.length
                ? 'No projects in use. The archived ones are under “Archived projects”, at the end.'
                : 'No projects yet. A project holds folders; a file can be filed in several.'}
            </p>
          ) : null}
          {/* Closed until wanted, even with no project yet: open, it pushed the files themselves off a phone's first screen. */}
          <Tool label="New project" testId="new-project" quiet>
            <ActionForm action={createProjectAction} aria-label="New project">
              <label htmlFor="new-project-name">Name</label>
              <input id="new-project-name" name="name" required maxLength={200} autoComplete="off" />
              <label className="check">
                <input type="checkbox" name="neverSend" /> Never send anything filed here to AI
              </label>
              <SubmitButton>Create project</SubmitButton>
            </ActionForm>
          </Tool>

          <h2 className={s.paneTitle}>Saved views</h2>
          <ul className={s.branch} data-testid="files-views">
            {BROWSE_VIEWS.map((view, i) => {
              const count = viewResults[i];
              return (
                <li key={view}>
                  <a
                    className={s.node}
                    href={filesHref({ ...keep, view })}
                    aria-current={place.view === view ? 'page' : undefined}
                    data-code={view}
                    title={codeTitle(browseViewTerms, view)}
                    data-testid="tree-view"
                  >
                    <Icon name="view" />
                    <span className={s.nodeName}>{labelOf(browseViewTerms, view)}</span>
                    <span className={s.nodeCount}>{count?.ok ? count.data.total : ''}</span>
                  </a>
                </li>
              );
            })}
          </ul>
          <p className={s.hint}>Saved views fill themselves from your records. A file can sit in more than one folder.</p>

          {/* Last, and closed until opened (open while one of them is in view): a <details>, so it opens without JavaScript. */}
          {archivedProjects.length ? (
            <details className={s.archived} open={archivedHere} data-testid="files-archived">
              <summary className={`fold ${s.archivedSummary}`}>Archived projects · {archivedProjects.length}</summary>
              <ul className={s.branch}>
                {archivedProjects.map(p => (
                  <ProjectNode
                    key={p.id}
                    project={p}
                    open={p.id === project?.id}
                    here={p.id === project?.id && !folder && !place.view}
                    tree={tree}
                    current={folder?.id}
                    keep={keep}
                  />
                ))}
              </ul>
              <p className={s.hint}>Put away, with what is filed in them. Browse them as any project; nothing new can be filed in them.</p>
            </details>
          ) : null}
        </nav>

        <section className={s.list} aria-labelledby="files-place-title" data-testid="files-list">
          {/* The place in view (A18): where it sits, its name as the list's heading, and what it holds. */}
          <div className={s.placeTop}>
            {/* On a phone: the place's name as a chip that opens the tree as a sheet (A8). */}
            <a id="files-where" className={`chip ${s.where}`} href="#projects" data-testid="files-where">
              <Icon name="files" />
              <span className="visually-hidden">Projects and folders: </span>
              <span className={s.whereName}>{title}</span>
              <Icon name="down" />
            </a>
            {atRoot ? null : (
              <nav aria-label="Where you are" className={s.crumbs} data-testid="files-crumbs">
                <a href={filesHref(keep)}>Files and folders</a>
                {place.view ? <span> <span aria-hidden="true">›</span> Saved views</span> : null}
                {archivedHere ? <span> <span aria-hidden="true">›</span> Archived projects</span> : null}
                {project && folder ? (
                  <>
                    {' '}
                    <span aria-hidden="true">›</span> <a href={filesHref({ ...keep, project: project.id })}>{project.name}</a>
                  </>
                ) : null}
                {line.slice(0, -1).map(f => (
                  <span key={f.id}>
                    {' '}
                    <span aria-hidden="true">›</span> <a href={filesHref({ ...keep, project: f.projectId, folder: f.id })}>{f.name}</a>
                  </span>
                ))}
              </nav>
            )}
            <div className={s.titleRow}>
              <h2 id="files-place-title" className={s.placeTitle} data-testid="files-place-title">
                {title}
              </h2>
              {archivedHere && !folder ? <span className="tag" data-testid="project-archived">Archived</span> : null}
              {project?.neverSendDefault && !folder ? <span className="tag" data-testid="project-never-send">Never sent to AI</span> : null}
            </div>
            {note ? <p className={s.note} data-testid="files-place-note">{note}</p> : null}
            {project && !folder && !place.view && !picking ? (
              <p className={s.note}>
                <a href={`/projects/${project.id}`} data-testid="files-project-page">The project page</a>: where {project.name} stands, its chats, files
                and records.
              </p>
            ) : null}
            {archivedNote ? <p className={s.note} data-testid="archived-note">{archivedNote}</p> : null}
          </div>

          {/* Above the list (A3, A4): which files (active, archived or all, as chips), the title filter, and one menu for
              the place: "This folder" (New folder, Rename, Move, Remove) or "This project" (New folder). In an archived
              project only the ways to browse it stay: no new folders, no renaming, moving or removing. */}
          <div className={s.controls}>
            <div className={s.choices} role="group" aria-label="Which files to show" data-testid="files-archived-filter">
              {ARCHIVED_CHOICES.map(({ code, label }) => (
                <a
                  key={label}
                  className="chip"
                  href={filesHref({ ...place, archived: code, item: undefined, offset: undefined })}
                  aria-current={shown === code ? 'true' : undefined}
                  data-code={code}
                >
                  {label}{' '}
                  {counts ? (
                    <span className={s.count} data-testid="files-archived-count">
                      {counts[code]}
                    </span>
                  ) : null}
                </a>
              ))}
            </div>
            <form method="get" action="/files" className={s.filter} role="search" aria-label="Filter by title">
              {place.view ? <input type="hidden" name="view" value={place.view} /> : null}
              {project && !place.view ? <input type="hidden" name="project" value={project.id} /> : null}
              {folder ? <input type="hidden" name="folder" value={folder.id} /> : null}
              {place.scope ? <input type="hidden" name="scope" value={place.scope} /> : null}
              {place.archived ? <input type="hidden" name="archived" value={place.archived} /> : null}
              {place.addTo ? <input type="hidden" name="addTo" value={place.addTo} /> : null}
              <label htmlFor="files-q" className="visually-hidden">
                Filter by title
              </label>
              <input id="files-q" type="search" name="q" defaultValue={place.q ?? ''} placeholder="Filter by title" maxLength={200} />
              <button type="submit" className="secondary">Filter</button>
            </form>
            {project && !archivedHere ? (
              <details className={s.placeMenu} data-testid="files-place-menu">
                <summary>
                  {folder ? 'This folder' : 'This project'}
                  <Icon name="down" />
                </summary>
                <div className={s.placeMenuBody}>
                  <Tool label="New folder" testId="new-folder">
                    <ActionForm action={createFolderAction} aria-label="New folder">
                      <input type="hidden" name="projectId" value={project.id} />
                      {folder ? <input type="hidden" name="parentFolderId" value={folder.id} /> : null}
                      <label htmlFor="new-folder-name">Name of the new folder {folder ? `in ${folder.name}` : `in ${project.name}`}</label>
                      <input id="new-folder-name" name="name" required maxLength={200} autoComplete="off" />
                      <SubmitButton>Create folder</SubmitButton>
                    </ActionForm>
                  </Tool>
                  {folder ? (
                    <>
                      <Tool label="Rename" testId="rename-folder">
                        <ActionForm action={renameFolderAction} aria-label="Rename this folder">
                          <input type="hidden" name="folderId" value={folder.id} />
                          <label htmlFor="rename-folder-name">New name</label>
                          <input id="rename-folder-name" name="name" required maxLength={200} defaultValue={folder.name} autoComplete="off" />
                          <SubmitButton>Rename</SubmitButton>
                        </ActionForm>
                      </Tool>
                      <Tool label="Move" testId="move-folder">
                        <ActionForm action={moveFolderAction} aria-label="Move this folder">
                          <input type="hidden" name="folderId" value={folder.id} />
                          <label htmlFor="move-folder-to">Move it, with everything in it, into</label>
                          <select id="move-folder-to" name="parentFolderId" defaultValue={folder.parentFolderId ?? ''}>
                            <option value="">The top of {project.name}</option>
                            {folderChoices(projectFolders)
                              .filter(c => c.folder.id !== folder.id)
                              .map(c => (
                                <option key={c.folder.id} value={c.folder.id}>
                                  {pathText(c.path)}
                                </option>
                              ))}
                          </select>
                          <p className={s.hint}>A folder moves within its project. It cannot go inside itself or one of its own folders.</p>
                          <SubmitButton>Move</SubmitButton>
                        </ActionForm>
                      </Tool>
                      <Tool label="Remove" testId="remove-folder">
                        <ActionForm action={removeFolderAction} aria-label="Remove this folder">
                          <input type="hidden" name="folderId" value={folder.id} />
                          <input type="hidden" name="projectId" value={project.id} />
                          {folder.parentFolderId ? <input type="hidden" name="parentFolderId" value={folder.parentFolderId} /> : null}
                          <label className="check">
                            <input type="checkbox" name="confirmRemove" /> Remove this folder and the folders inside it. Their files are kept and stay in{' '}
                            {project.name}.
                          </label>
                          <SubmitButton className="danger">Remove folder</SubmitButton>
                        </ActionForm>
                      </Tool>
                    </>
                  ) : null}
                </div>
              </details>
            ) : null}
            {project && !folder ? (
              <a className={s.toolLink} href={filesHref({ ...keep, project: project.id, scope: place.scope === 'all' ? undefined : 'all' })}>
                {place.scope === 'all' ? 'Show only what is in no folder' : 'Show everything in this project'}
              </a>
            ) : null}
          </div>

          {hereWaiting && where ? (
            <p className={s.suggestedHere}>
              <a href={suggestionsHref({ where })} data-testid="files-suggestions-here">
                {plural(hereWaiting, 'suggestion', 'suggestions')} for labels and folders waiting here
              </a>
            </p>
          ) : null}

          {listGone ? (
            <p className="notice warn" role="status" data-testid="files-gone">
              This {asked.folder ? 'folder' : 'project'} is not there any more. It may have been removed. <a href={filesHref(keep)}>Back to Files and folders</a>
            </p>
          ) : !listResult.ok ? (
            <ProblemNotice problem={listResult.problem} title="This list could not be loaded." />
          ) : null}

          {subfolders.length || items.length ? (
            <ul className={s.rows}>
              {!place.q && !place.offset
                ? subfolders.map(f => (
                    <li key={f.id}>
                      <a className={s.folderRow} href={filesHref({ ...keep, project: f.projectId, folder: f.id })} data-testid="files-folder-row">
                        <span className={s.rowIcon}>
                          <Icon name="files" />
                        </span>
                        <span className={s.rowText}>
                          <span className={s.rowTitle}>{f.name}</span>
                          <span className={s.rowMeta}>
                            Folder · {plural(f.sourceCount, 'file', 'files')}
                            {f.children.length ? ` · ${plural(f.children.length, 'folder', 'folders')}` : ''}
                          </span>
                        </span>
                      </a>
                    </li>
                  ))
                : null}
              {items.map(({ source, filing }) => {
                // Chosen with "Details": marked at every size. The first file, whose details show beside the list from 1600 px
                // when none is chosen, is marked only there (files.module.css, data-shown).
                const shown = chosen?.source.id === source.id;
                const selected = shown && explicit;
                const marked = rowBadge(source);
                const badge = marked.tone === 'none' ? null : marked;
                const decided = decidedTag(source);
                const suggested = waiting.get(source.id) ?? 0;
                // After the title, in small words: the project it mainly belongs to (its home, else the first it is filed in),
                // the date and how it came in (the code stays in data-code, ADR-0014 §1). Then its state in tags: what waits
                // (amber) or what is marked, how many decisions in force rest on it (green, the owner's decision 30), whether
                // it is never sent to AI, whether it is archived. Nothing marked: no tag.
                const home = filing.projects.find(p => p.isHome) ?? filing.projects[0];
                return (
                  <li
                    key={source.id}
                    className={s.row}
                    data-selected={selected ? '' : undefined}
                    data-shown={shown && !explicit ? '' : undefined}
                    data-testid="files-row"
                    data-source={source.id}
                  >
                    <span className={s.rowIcon}>
                      <Icon name={source.kind === 'import' || source.kind === 'chat' ? 'chat' : 'document'} />
                    </span>
                    <span className={s.rowText}>
                      <a className={s.rowTitle} href={openHref(source.id, place)} data-testid="files-open">
                        {source.title}
                      </a>
                      <span className={s.rowMeta}>
                        {home ? `${home.name} · ` : ''}
                        {formatDay(source.createdAt)} ·{' '}
                        <span data-code={source.kind} title={codeTitle(sourceKindTerms, source.kind)} data-testid="files-kind">
                          {labelOf(sourceKindTerms, source.kind)}
                        </span>
                      </span>
                      {suggested ? (
                        <a
                          className={s.rowSuggested}
                          href={`${filesHref({ ...place, item: source.id })}#details-suggested`}
                          aria-label={`${plural(suggested, 'suggestion', 'suggestions')} waiting: ${source.title}`}
                          data-testid="files-row-suggestions"
                        >
                          {plural(suggested, 'suggestion', 'suggestions')} waiting
                        </a>
                      ) : null}
                    </span>
                    {badge || decided || !source.aiAllowed || source.archivedAt ? (
                      <span className={s.rowTags}>
                        {badge ? (
                          <span className={badge.tone === 'waiting' ? 'tag warn' : 'tag'} data-testid="files-row-badge">
                            {badge.text}
                          </span>
                        ) : null}
                        {decided ? (
                          <span className="tag ok" data-testid="files-row-decided">
                            {decided}
                          </span>
                        ) : null}
                        {source.aiAllowed ? null : <span className="tag">Never sent to AI</span>}
                        {source.archivedAt ? <span className="tag" data-testid="files-row-archived">Archived</span> : null}
                      </span>
                    ) : null}
                    <a
                      className={`button secondary ${s.detailsLink}`}
                      href={`${filesHref({ ...place, item: source.id })}#details`}
                      aria-current={selected ? 'true' : undefined}
                      aria-label={`Details: ${source.title}`}
                      data-testid="files-details-link"
                    >
                      Details
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : listResult.ok ? (
            // An empty place says what to do first, with the way to do it (ADR-0023 §6): bringing something in when there
            // is nothing yet, the active files when nothing is archived here.
            <div className={s.empty}>
              <p data-testid="files-empty">
                {hiddenArchived > 0 ? (
                  `${place.q ? `No active file here has “${place.q}” in its title.` : 'Nothing active here.'} ${plural(hiddenArchived, 'archived file is', 'archived files are')} not shown.`
                ) : place.q ? (
                  <>
                    Nothing here has “{place.q}” in its title. Try fewer words, or <a href={filesHref({ ...place, q: undefined, item: undefined, offset: undefined })}>show everything here</a>.
                  </>
                ) : shown === 'archived' ? (
                  'Nothing archived here.'
                ) : place.view ? (
                  <>
                    Nothing in this view yet. It fills itself from what you mark and confirm: open something in{' '}
                    <a href="/files">Files and folders</a> to read it and mark what matters.
                  </>
                ) : atRoot ? (
                  'Nothing in POII yet. Bring in a conversation or document from Home.'
                ) : archivedHere ? (
                  'Nothing is filed here, and nothing new can be filed in an archived project.'
                ) : (
                  <>
                    Nothing filed here yet. Choose a conversation or document in <a href="/files">Files and folders</a>, then use “File it
                    in” in its details.
                  </>
                )}
              </p>
              {hiddenArchived > 0 ? (
                <a className="button secondary" href={filesHref({ ...place, archived: 'all', item: undefined, offset: undefined })} data-testid="files-show-all">
                  Show all files
                </a>
              ) : place.q || place.view ? null : shown === 'archived' ? (
                <a className="button secondary" href={filesHref({ ...place, archived: 'active', item: undefined, offset: undefined })} data-testid="files-show-active">
                  Show active files
                </a>
              ) : atRoot && !picking ? (
                <a className="button secondary" href="/home#way-bring" data-testid="files-empty-bring-in">
                  <Icon name="import" />
                  Bring in
                </a>
              ) : null}
            </div>
          ) : null}

          {list && list.total > 0 ? (
            <nav className={s.pager} aria-label="Pages of this list">
              <span data-testid="files-count">
                {items.length === list.total ? `Showing all ${list.total}` : `Showing ${shownFrom}–${shownTo} of ${list.total}`}
              </span>
              {place.offset ? <a href={filesHref({ ...place, item: undefined, offset: Math.max(0, place.offset - FILES_PAGE) })}>Previous</a> : null}
              {shownTo < list.total ? <a href={filesHref({ ...place, item: undefined, offset: shownTo })}>Next</a> : null}
            </nav>
          ) : null}
        </section>

        {chosen || chosenProblem ? (
          <section
            id="details"
            className={s.details}
            data-chosen={explicit || chosenProblem ? '' : undefined}
            aria-labelledby={chosen ? 'details-title' : undefined}
            aria-label={chosen ? undefined : 'Details'}
            data-testid="files-details"
          >
            {place.item ? (
              <a className={s.close} href={filesHref({ ...place, item: undefined })} data-testid="details-close">
                <Icon name="close" />
                <span>Close</span>
              </a>
            ) : null}
            {chosenProblem ? (
              <ProblemNotice problem={chosenProblem} title="This item could not be loaded." />
            ) : chosen ? (
              <Details
                item={chosen}
                place={place}
                projects={projects}
                foldersOf={foldersOf}
                archived={new Set(archivedProjects.map(p => p.id))}
                suggestions={chosenSuggestions}
                names={actorNames(actorsResult?.ok ? actorsResult.data : [])}
                canConfirm={meResult?.ok ? meResult.data.capabilities.canConfirm : true}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </section>
  );
}

type DetailsProps = {
  item: Item;
  place: FilesPlace;
  /** Those in use, to file in. */
  projects: ProjectView[];
  foldersOf: Map<string, FolderView[]>;
  /** The ids of archived projects, marked so where it is filed. */
  archived: Set<string>;
  suggestions: Result<SuggestionsResponse> | null;
  names: ReadonlyMap<string, string>;
  canConfirm: boolean;
};

function Details({ item, place, projects, foldersOf, archived, suggestions, names, canConfirm }: DetailsProps) {
  const { source, filing } = item;
  const read = `/sources/${source.id}/read`;
  const filedIn = new Set(filing.projects.map(p => p.id));
  return (
    <>
      {/* The title first; how it came in is a plain-word tag after it (ADR-0023 §6). */}
      <h2 id="details-title" className={s.detailsTitle}>
        {source.title}
      </h2>
      <p className={s.kind}>
        <span className="tag" data-code={source.kind} title={codeTitle(sourceKindTerms, source.kind)} data-testid="details-kind">
          {labelOf(sourceKindTerms, source.kind)}
        </span>
      </p>
      <dl className={s.facts}>
        <dt>From</dt>
        <dd data-testid="details-from">{whereFrom(source)}</dd>
        <dt>Kept since</dt>
        <dd>{formatDay(source.createdAt)}</dd>
        <dt>Original</dt>
        <dd>Kept unchanged{source.revisionCount > 1 ? `, with ${source.revisionCount} versions` : ''}</dd>
        <dt>AI</dt>
        <dd>{source.aiAllowed ? 'Sent to AI only when you ask' : 'Never sent to AI'}</dd>
      </dl>

      <h3 className={s.detailsHeading}>Where it is filed</h3>
      {filing.projects.length ? (
        <ul className={s.places} data-testid="details-where">
          {filing.projects.map(p => {
            const folders = filing.folders
              .filter(f => f.projectId === p.id)
              .sort((a, b) => pathText(a.path).localeCompare(pathText(b.path), 'en', { sensitivity: 'base' }));
            return (
              <li key={p.id} className={s.place} data-testid="details-project">
                <div className={s.placeHead}>
                  <a href={filesHref({ project: p.id })}>{p.name}</a>
                  {p.isHome ? (
                    <span className="tag ok" data-testid="home-tag">
                      Home project
                    </span>
                  ) : null}
                  {p.filedByRule ? <span className="tag">By rule</span> : null}
                  {archived.has(p.id) ? (
                    <span className="tag" data-testid="details-archived">
                      Archived
                    </span>
                  ) : null}
                </div>
                {folders.length ? (
                  <ul className={s.paths}>
                    {folders.map(f => (
                      <li key={f.id} data-testid="details-path">
                        <a href={filesHref({ project: f.projectId, folder: f.id })}>{pathText(f.path)}</a>
                        <ActionForm action={unfileSourceAction} className={s.inlineForm} aria-label={`Take it out of ${pathText(f.path)}`}>
                          <input type="hidden" name="sourceId" value={source.id} />
                          <input type="hidden" name="folderId" value={f.id} />
                          <AtFields place={place} />
                          <SubmitButton className="secondary compact">Take out</SubmitButton>
                        </ActionForm>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className={s.placeActions}>
                  {/* Making a project the home files it there again, which the API refuses for an archived one. */}
                  {p.isHome || archived.has(p.id) ? null : (
                    <ActionForm action={makeHomeAction} className={s.inlineForm} aria-label={`Make ${p.name} its home project`}>
                      <input type="hidden" name="sourceId" value={source.id} />
                      <input type="hidden" name="projectId" value={p.id} />
                      <AtFields place={place} />
                      <SubmitButton className="secondary compact">Make home</SubmitButton>
                    </ActionForm>
                  )}
                  <ActionForm action={unfileSourceAction} className={s.inlineForm} aria-label={`Take it out of ${p.name} and its folders`}>
                    <input type="hidden" name="sourceId" value={source.id} />
                    <input type="hidden" name="projectId" value={p.id} />
                    <AtFields place={place} />
                    <SubmitButton className="secondary compact">Take out of the project</SubmitButton>
                  </ActionForm>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={s.hint} data-testid="details-where">
          Not in a folder yet. It is kept and searchable all the same.
        </p>
      )}

      <Suggested source={source} place={place} suggestions={suggestions} names={names} canConfirm={canConfirm} />

      <h3 className={s.detailsHeading}>Marked in it</h3>
      <p className={s.marked} data-testid="details-marked">
        {markedText(source)}
        {source.recordCount ? null : ' Open it to read and mark what matters.'}
      </p>

      <div className={s.open}>
        {/* Open to read is the main action of the details; beside the list (from 1600 px) it is quiet, so the page keeps
            one main action. "All details" opens the Reader's Details panel, which leads on to the controls that change
            the file ("Manage this source"). */}
        <a className={`button ${s.openRead}`} href={read} data-testid="details-open">
          Open to read
        </a>
        <a className="button secondary" href={`${read}?details=1#reader-details`} data-testid="details-all">
          All details
        </a>
      </div>

      {projects.length ? (
        <ActionForm action={fileSourceAction} className={s.fileForm} aria-label="File it in a project or folder" testId="file-source">
          <input type="hidden" name="sourceId" value={source.id} />
          <AtFields place={place} />
          <label htmlFor="file-target">File it in</label>
          <select id="file-target" name="target" required defaultValue="">
            <option value="" disabled>
              Choose a project or a folder
            </option>
            {projects.map(p => (
              <optgroup key={p.id} label={p.name}>
                <option value={`project:${p.id}`}>
                  {p.name}
                  {filedIn.has(p.id) ? ' (filed here)' : ''}
                </option>
                {folderChoices(foldersOf.get(p.id) ?? []).map(c => (
                  <option key={c.folder.id} value={`folder:${c.folder.id}`}>
                    {pathText([p.name, ...c.path])}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" name="home" /> Make that project its home
          </label>
          <SubmitButton className="secondary">File it</SubmitButton>
        </ActionForm>
      ) : (
        <p className={s.hint}>To file it, make a project first.</p>
      )}
      <p className={s.hint}>Filing, moving or taking out never changes the file or anything decided from it.</p>
      <TechnicalDetails
        testId="details-technical"
        rows={[
          ['File id', source.id],
          ['Kind', source.kind],
          ['Media type', source.mediaType],
          ['Origin key', source.originKey],
          ['Current revision', `${source.currentRevision.id} (number ${source.currentRevision.revisionNo} of ${source.revisionCount})`],
          ['Content SHA-256', source.currentRevision.contentSha256],
        ]}
      />
    </>
  );
}

/** The chosen source's waiting suggestions, filings first, then labels; each says who suggested it and why. */
function Suggested({ source, place, suggestions, names, canConfirm }: Omit<DetailsProps, 'item' | 'projects' | 'foldersOf' | 'archived'> & { source: SourceView }) {
  if (!suggestions) return null;
  if (!suggestions.ok) return <ProblemNotice problem={suggestions.problem} title="Its suggestions could not be loaded." />;
  const { items, total } = suggestions.data;
  if (!items.length) return null;
  const filings = items.filter(v => v.kind === 'filing');
  const labels = items.filter(v => v.kind !== 'filing');
  return (
    <div id="details-suggested" className={s.suggested} data-testid="details-suggestions">
      <h3 className={s.detailsHeading}>Suggested · {total}</h3>
      <p className={s.hint}>
        {canConfirm ? 'Suggested by AI or by an agent. Nothing counts until you confirm it.' : 'Only a person with authority confirms or rejects a suggestion.'}
        {total > items.length ? (
          <>
            {' '}
            <a href={suggestionsHref({ source: source.id })}>All {total}</a>
          </>
        ) : null}
      </p>
      <SuggestionList
        groups={[
          ...(filings.length ? [{ key: 'filing', heading: 'Where to file it', items: filings }] : []),
          ...(labels.length ? [{ key: 'labels', heading: 'Labels', items: labels }] : []),
        ]}
        names={names}
        canConfirm={canConfirm}
        back={filesHref({ ...place, item: source.id })}
        hash="details-suggested"
        label={`Suggestions for ${source.title}`}
        source={{ id: source.id }}
        compact
        testId="files-suggestions"
      />
    </div>
  );
}
