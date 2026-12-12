'use server';

// Files and folders, and the opening screen (ADR-0015 §5). Every write goes to the API; nothing here decides on its
// own. A successful action goes back to the place it came from (the form's `at.*` fields, read as ids and codes
// only) with a fixed notice; a refusal comes back to the form as a readable problem in plain words
// (ProblemNotice, explainCode): folder_cycle, folder_other_project, project_name_taken and the rest.
import { redirect } from 'next/navigation';
import type { FolderView, PersonSettings, ProjectView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import { filesHref, idOrUndefined, parsePlace, type FilesPlace } from '@/lib/files';

class InputProblem extends Error {}

const failure = (error: unknown): ActionState =>
  error instanceof InputProblem ? { ok: false, problem: { code: 'invalid_input', message: error.message } } : { ok: false, problem: toProblem(error) };

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function id(fd: FormData, name: string, what: string): string {
  const value = idOrUndefined(text(fd, name));
  if (!value) throw new InputProblem(`Reload the page and choose the ${what} again.`);
  return value;
}

function name(fd: FormData, what: string): string {
  const value = text(fd, 'name');
  if (!value) throw new InputProblem(`Give the ${what} a name.`);
  if (value.length > 200) throw new InputProblem(`Keep the ${what}'s name to 200 characters.`);
  return value;
}

/** The place the form was on, so the page comes back the same way. */
const back = (fd: FormData): FilesPlace => parsePlace(fd, 'at.');

// ----- projects -------------------------------------------------------------------------------------------

export async function createProjectAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let project: ProjectView;
  try {
    const neverSendDefault = fd.get('neverSend') === 'on';
    project = await apiJson<ProjectView>('/v1/projects', { method: 'POST', body: { name: name(fd, 'project'), neverSendDefault } });
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref({ project: project.id }, project.neverSendDefault ? 'project-created-never-send' : 'project-created'));
}

// ----- folders --------------------------------------------------------------------------------------------

export async function createFolderAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let folder: FolderView;
  try {
    const projectId = id(fd, 'projectId', 'project');
    const parent = text(fd, 'parentFolderId');
    const parentFolderId = parent ? id(fd, 'parentFolderId', 'folder to put it in') : null;
    folder = await apiJson<FolderView>('/v1/folders', { method: 'POST', body: { projectId, parentFolderId, name: name(fd, 'folder') } });
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref({ project: folder.projectId, folder: folder.id }, 'folder-created'));
}

export async function renameFolderAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let folder: FolderView;
  try {
    const folderId = id(fd, 'folderId', 'folder');
    folder = await apiJson<FolderView>(`/v1/folders/${folderId}`, { method: 'PATCH', body: { name: name(fd, 'folder') } });
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref({ project: folder.projectId, folder: folder.id }, 'folder-renamed'));
}

/** Moves a folder within its project: under another folder, or to the top (`parentFolderId` empty). */
export async function moveFolderAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let folder: FolderView;
  try {
    const folderId = id(fd, 'folderId', 'folder');
    if (!fd.has('parentFolderId')) throw new InputProblem('Choose where the folder goes.');
    const parent = text(fd, 'parentFolderId');
    const parentFolderId = parent ? id(fd, 'parentFolderId', 'folder to move it into') : null;
    folder = await apiJson<FolderView>(`/v1/folders/${folderId}`, { method: 'PATCH', body: { parentFolderId } });
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref({ project: folder.projectId, folder: folder.id }, 'folder-moved'));
}

/** Removes a folder and the folders inside it; their sources stay, and stay in the project. */
export async function removeFolderAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let after: FilesPlace;
  try {
    const folderId = id(fd, 'folderId', 'folder');
    const projectId = id(fd, 'projectId', 'project');
    if (fd.get('confirmRemove') !== 'on') throw new InputProblem('Tick the box to confirm that the folder goes.');
    const parent = idOrUndefined(text(fd, 'parentFolderId'));
    await apiJson(`/v1/folders/${folderId}`, { method: 'DELETE' });
    after = parent ? { project: projectId, folder: parent } : { project: projectId };
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref(after, 'folder-removed'));
}

// ----- filing ---------------------------------------------------------------------------------------------

/** Files one source in a project or a folder (`target`: `project:<id>` or `folder:<id>`), optionally as its home. */
export async function fileSourceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let notice: string;
  let place: FilesPlace;
  try {
    const sourceId = id(fd, 'sourceId', 'source');
    const [kind, targetId] = text(fd, 'target').split(':');
    const target = idOrUndefined(targetId);
    if (!target || (kind !== 'project' && kind !== 'folder')) throw new InputProblem('Choose a project or a folder to file it in.');
    const home = fd.get('home') === 'on';
    const result = await apiJson<{ filed: number; tightened: number }>('/v1/filing', {
      method: 'POST',
      body: { sourceIds: [sourceId], ...(kind === 'project' ? { projectId: target } : { folderId: target }), home },
    });
    notice = result.tightened ? 'filed-never-send' : 'filed';
    place = { ...back(fd), item: sourceId };
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref(place, notice));
}

/** Makes one of the source's projects its home. Filing again changes nothing else. */
export async function makeHomeAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let place: FilesPlace;
  try {
    const sourceId = id(fd, 'sourceId', 'source');
    const projectId = id(fd, 'projectId', 'project');
    await apiJson('/v1/filing', { method: 'POST', body: { sourceIds: [sourceId], projectId, home: true } });
    place = { ...back(fd), item: sourceId };
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref(place, 'home-set'));
}

/** Takes a source out of one folder, or out of a project and all its folders. The source stays. */
export async function unfileSourceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let place: FilesPlace;
  try {
    const sourceId = id(fd, 'sourceId', 'source');
    const folderId = idOrUndefined(text(fd, 'folderId'));
    const projectId = folderId ? undefined : id(fd, 'projectId', 'project');
    await apiJson('/v1/filing/remove', { method: 'POST', body: { sourceIds: [sourceId], ...(folderId ? { folderId } : { projectId }) } });
    place = { ...back(fd), item: sourceId };
  } catch (error) {
    return failure(error);
  }
  redirect(filesHref(place, 'unfiled'));
}

// ----- the opening screen ----------------------------------------------------------------------------------

/** Where POII opens for this person: Home (code `start`), Files and folders, or Ask POII (ADR-0020 §9). */
export async function saveOpeningScreenAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let saved: PersonSettings;
  try {
    const choice = text(fd, 'openingScreen');
    if (choice !== 'start' && choice !== 'files' && choice !== 'ask') throw new InputProblem('Choose Home, Files and folders or Ask POII.');
    saved = await apiJson<PersonSettings>('/v1/me/settings', { method: 'PATCH', body: { openingScreen: choice } });
  } catch (error) {
    return failure(error);
  }
  redirect(`/account?notice=${saved.openingScreen === 'files' ? 'opening-files' : saved.openingScreen === 'ask' ? 'opening-ask' : 'opening-start'}`);
}
