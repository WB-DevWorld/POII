// ADR-0021 §2, §9, §10: "Suggest labels and folders for these N sources" in All files and folders, for the place shown:
// a folder (with the folders inside it), a project, or the saved view "Not in a folder yet", N always said. A dashed
// link to the organising page for one run over that list, which the API fixes when the run starts; nothing is sent
// until a person approves the run there. Shown only to someone who may spend on AI (`ai_execute`) while AI is on; not
// while the list is filtered by title (the run would take the whole place), nor in a project that is never sent to AI.
// Its own file, so the Files page itself changes by one line where it shows it.
//
// Before the link, how many of those sources have passages not organised yet (ADR-0021 §2), from
// GET /v1/ai/organise/pending, which reads the list exactly as the run takes it. N is every source of that list: a
// folder with the folders inside it, each source once, and archived sources too, whatever the "Which sources" filter
// shows (a run takes them all), and the count says so. Without the count, N is what the place says of itself where
// that is the same list (a folder without folders inside, a project, "Not in a folder yet" unfiltered); otherwise
// neither N nor the link shows: never a guess.
import type { BrowseResponse, FolderView, OrganisePending, OrganiseRunFrom, ProjectView } from '@poii/contracts';
import { OrganiseLink, forTheseSources } from '@/components/OrganiseLink';
import { apiTry, type Result } from '@/lib/api';
import type { FilesPlace, FolderNode } from '@/lib/files';
import { currentMe } from '@/lib/me';
import { listedCount, mayOrganise, pendingApiPath, type PendingPlace } from '@/lib/organise-pending';

function findNode(nodes: FolderNode[], id: string): FolderNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const found = findNode(n.children, id);
    if (found) return found;
  }
  return undefined;
}

export async function OrganiseHere({ place, folder, project, tree, unfiled }: {
  place: FilesPlace;
  folder: FolderView | undefined;
  project: ProjectView | undefined;
  /** The project's folders as a tree (the place's folder is found in it). */
  tree: FolderNode[];
  /** The saved view "Not in a folder yet" as the page counted it (`limit=1`, with the page's "Which sources" filter). */
  unfiled: Result<BrowseResponse> | undefined;
}) {
  if (place.q) return null;
  if (!mayOrganise(await currentMe())) return null;
  // The list a run would take here, and what the place says of itself where that is the same list.
  let from: OrganiseRunFrom;
  let own: number | null;
  let folders: PendingPlace['folders'];
  if (place.view === 'unfiled') {
    from = { kind: 'view', view: 'unfiled' };
    own = !place.archived && unfiled?.ok ? unfiled.data.total : null;
  } else if (!place.view && folder && !project?.neverSendDefault) {
    const inside = !!findNode(tree, folder.id)?.children.length;
    from = { kind: 'folder', id: folder.id };
    own = inside ? null : folder.sourceCount;
    folders = inside ? 'inside_folder' : undefined;
  } else if (!place.view && project && !project.neverSendDefault) {
    from = { kind: 'project', id: project.id };
    own = project.sourceCount;
    folders = place.scope !== 'all' && project.folderCount ? 'in_project' : undefined;
  } else {
    return null;
  }
  const pending = await apiTry<OrganisePending>(pendingApiPath(from));
  const count = pending.ok ? listedCount(pending.data) : own;
  if (!count) return null;
  return (
    <OrganiseLink
      to={{ from }}
      pending={pending.ok ? { counts: pending.data, place: { kind: 'files', folders, archived: place.archived } } : null}
      testId="files-organise"
    >
      {forTheseSources(count)}
    </OrganiseLink>
  );
}
