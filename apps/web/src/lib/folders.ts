// Every folder of the workspace in one call (GET /v1/folders), for the pages that show or name the folders of several
// projects: Files and folders, Rules, All suggestions and Search's "Jump to". Project API rules (14 Dec 2026): one
// paged call in place of one GET /v1/projects/:id/folders per project.
import type { FolderListResponse, FolderView, ProjectView } from '@poii/contracts';
import { apiTry, query, type Result } from './api';

/** The largest page GET /v1/folders gives. */
export const FOLDERS_PAGE = 1000;

/**
 * Every folder, by project (each project's folders by name, as GET /v1/projects/:id/folders gives them). `archived`:
 * folders of archived projects too. One call; a workspace with more than 1,000 folders takes the other pages in one
 * more round, in parallel. A failed call gives the problem, as apiTry does.
 */
export async function foldersByProject(archived = false): Promise<Result<Map<string, FolderView[]>>> {
  const page = (offset: number) => apiTry<FolderListResponse>(`/v1/folders${query({ archived: archived ? 'true' : undefined, offset: offset || undefined, limit: FOLDERS_PAGE })}`);
  const first = await page(0);
  if (!first.ok) return first;
  const items = [...first.data.items];
  const rest: number[] = [];
  for (let offset = FOLDERS_PAGE; offset < first.data.total; offset += FOLDERS_PAGE) rest.push(offset);
  for (const more of await Promise.all(rest.map(page))) {
    if (!more.ok) return more;
    items.push(...more.data.items);
  }
  return { ok: true, data: groupByProject(items) };
}

/**
 * Every folder by project and the projects (as GET /v1/projects gives them), in the same one call (`include=projects`,
 * owner's page budget), for the pages that name both. The other pages of folders, if any, as `foldersByProject`.
 */
export async function foldersAndProjects(): Promise<{ folders: Result<Map<string, FolderView[]>>; projects: Result<ProjectView[]> }> {
  return fromFirstPage(await apiTry<FolderListResponse>(`/v1/folders${query({ include: 'projects', limit: FOLDERS_PAGE })}`));
}

/** The same from a first page (with its projects) another call already gave (GET /v1/ai/setup): no call more, unless there are other pages. */
export async function fromFirstPage(first: Result<FolderListResponse>): Promise<{ folders: Result<Map<string, FolderView[]>>; projects: Result<ProjectView[]> }> {
  if (!first.ok) return { folders: first, projects: first };
  const projects: Result<ProjectView[]> = { ok: true, data: first.data.projects ?? [] };
  if (first.data.total <= first.data.items.length) return { folders: { ok: true, data: groupByProject(first.data.items) }, projects };
  return { folders: await foldersByProject(), projects };
}

/** The folders of each project, in the order given. */
export function groupByProject(folders: readonly FolderView[]): Map<string, FolderView[]> {
  const out = new Map<string, FolderView[]>();
  for (const f of folders) {
    const list = out.get(f.projectId) ?? [];
    list.push(f);
    out.set(f.projectId, list);
  }
  return out;
}
