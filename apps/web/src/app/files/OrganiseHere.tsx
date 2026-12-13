// ADR-0021 §2, §9, §10: "Suggest labels and folders for these N sources" in All files and folders, for the place shown:
// a folder (with the folders inside it), a project, or the saved view "Not in a folder yet", N always said. A dashed
// link to the organising page for one run over that list, which the API fixes when the run starts; nothing is sent
// until a person approves the run there. Shown only to someone who may spend on AI (`ai_execute`) while AI is on; not
// while the list is filtered by title (the run would take the whole place), nor in a project that is never sent to AI.
// Its own file, so the Files page itself changes by one line where it shows it.
import type { BrowseResponse, FolderView, OrganiseRunFrom, ProjectView } from '@poii/contracts';
import { OrganiseLink, forTheseSources } from '@/components/OrganiseLink';
import { apiTry, type Result } from '@/lib/api';
import type { FilesPlace, FolderNode } from '@/lib/files';
import { currentMe } from '@/lib/me';

/** The most sources a folder's count reads; past it the run's own estimate says how many it takes. */
const SUBTREE_MAX = 10_000;
const BROWSE_MAX = 200;

function findNode(nodes: FolderNode[], id: string): FolderNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const found = findNode(n.children, id);
    if (found) return found;
  }
  return undefined;
}

/**
 * How many sources a folder's run would take (ADR-0021 §9): those in it and in every folder below it, each once, as a
 * source can sit in several. A folder without folders inside counts its own; null when one could not be read.
 */
async function subtreeCount(root: FolderNode): Promise<number | null> {
  if (!root.children.length) return root.sourceCount;
  const ids: string[] = [];
  const walk = (n: FolderNode) => {
    ids.push(n.id);
    n.children.forEach(walk);
  };
  walk(root);
  const seen = new Set<string>();
  const read = await Promise.all(ids.map(async id => {
    for (let offset = 0; offset < SUBTREE_MAX; offset += BROWSE_MAX) {
      const page = await apiTry<BrowseResponse>(`/v1/browse?folderId=${encodeURIComponent(id)}&limit=${BROWSE_MAX}&offset=${offset}`);
      if (!page.ok) return false;
      for (const item of page.data.items) seen.add(item.source.id);
      if (offset + page.data.items.length >= page.data.total || !page.data.items.length) return true;
    }
    return true;
  }));
  return read.every(Boolean) ? seen.size : null;
}

export async function OrganiseHere({ place, folder, project, tree, unfiled }: {
  place: FilesPlace;
  folder: FolderView | undefined;
  project: ProjectView | undefined;
  /** The project's folders as a tree (the place's folder is found in it). */
  tree: FolderNode[];
  /** The saved view "Not in a folder yet" as the page counted it (`limit=1`). */
  unfiled: Result<BrowseResponse> | undefined;
}) {
  if (place.q) return null;
  const me = await currentMe();
  if (!me?.aiEnabled || !(me.allowed?.includes('ai_execute') ?? false)) return null;
  let organise: { from: OrganiseRunFrom; count: number | null } | null = null;
  if (place.view === 'unfiled') organise = { from: { kind: 'view', view: 'unfiled' }, count: unfiled?.ok ? unfiled.data.total : null };
  else if (!place.view && folder && !project?.neverSendDefault) {
    organise = { from: { kind: 'folder', id: folder.id }, count: await subtreeCount(findNode(tree, folder.id) ?? { ...folder, children: [] }) };
  } else if (!place.view && project && !project.neverSendDefault) organise = { from: { kind: 'project', id: project.id }, count: project.sourceCount };
  if (!organise?.count) return null;
  return (
    <OrganiseLink to={{ from: organise.from }} testId="files-organise">
      {forTheseSources(organise.count)}
    </OrganiseLink>
  );
}
