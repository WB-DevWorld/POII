'use server';

// Topics, tags and mentions, and labels on sources, passages and records (ADR-0015 §6). Every write goes to the API;
// nothing here decides on its own. A successful action goes back to the page it came from with a fixed notice; a
// refusal comes back to the form as a readable problem in plain words (ProblemNotice, explainCode): label_name_taken,
// label_cycle, label_merged, label_kind_mismatch, suggestion_rejected, authority_required and the rest.
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { LabelKind, MentionType, type AssignmentView, type LabelView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { ApiError, apiJson, toProblem } from '@/lib/api';
import { idOrUndefined } from '@/lib/files';
import { LABEL_LIMIT, labelsHref, matchLabel, parseSynonyms, returnPath } from '@/lib/labelling';

class InputProblem extends Error {}

/**
 * Goes to `href` with the page drawn afresh. A redirect that changes only the #part of the address would otherwise
 * show the page the browser already holds (Next keeps it), without the change just made.
 */
function goTo(href: string): never {
  try {
    refresh();
  } catch {
    // Outside a server action there is nothing kept to refresh.
  }
  redirect(href);
}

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

function labelName(fd: FormData): string {
  const value = text(fd, 'name').replace(/\s+/g, ' ');
  if (!value) throw new InputProblem('Give the label a name.');
  if (value.length > 200) throw new InputProblem('Keep the name to 200 characters.');
  return value;
}

function description(fd: FormData): string {
  const value = text(fd, 'description');
  if (value.length > 2000) throw new InputProblem('Keep the description to 2,000 characters.');
  return value;
}

function synonyms(fd: FormData): string[] {
  const list = parseSynonyms(text(fd, 'synonyms'));
  if (list.length > 50) throw new InputProblem('A label takes at most 50 synonyms.');
  if (list.some(s => s.length > 200)) throw new InputProblem('Keep each synonym to 200 characters.');
  return list;
}

/** A web address for a mention, or undefined. Only http and https addresses are taken. */
function webAddress(fd: FormData): string | undefined {
  const value = text(fd, 'url');
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InputProblem('The web address should start with https:// or http://.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new InputProblem('The web address should start with https:// or http://.');
  if (value.length > 2000) throw new InputProblem('Keep the web address to 2,000 characters.');
  return url.toString();
}

// ----- labels ----------------------------------------------------------------------------------------------

/** Creates a topic (with its broader topic and synonyms), a tag, or a mention (with what it names). */
export async function createLabelAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let label: LabelView;
  try {
    const kind = LabelKind.safeParse(text(fd, 'kind'));
    if (!kind.success) throw new InputProblem('Reload the page and try again.');
    const body: Record<string, unknown> = { kind: kind.data, name: labelName(fd), description: description(fd), synonyms: synonyms(fd) };
    if (kind.data === 'topic') {
      const parent = text(fd, 'parentLabelId');
      body.parentLabelId = parent ? id(fd, 'parentLabelId', 'broader topic') : null;
    }
    if (kind.data === 'mention') {
      const type = MentionType.safeParse(text(fd, 'mentionType'));
      if (!type.success) throw new InputProblem('Choose what the mention names: a person, an app, a technology and so on.');
      body.mentionType = type.data;
      const url = webAddress(fd);
      if (url) body.url = url;
    }
    label = await apiJson<LabelView>('/v1/labels', { method: 'POST', body });
  } catch (error) {
    return failure(error);
  }
  goTo(labelsHref({}, 'label-created', `label-${label.id}`));
}

/** Renames a label and sets its description and synonyms (and a mention's web address). */
export async function saveLabelAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let label: LabelView;
  try {
    const labelId = id(fd, 'labelId', 'label');
    const body: Record<string, unknown> = { name: labelName(fd), description: description(fd), synonyms: synonyms(fd) };
    if (fd.has('url')) body.url = webAddress(fd) ?? null;
    label = await apiJson<LabelView>(`/v1/labels/${labelId}`, { method: 'PATCH', body });
  } catch (error) {
    return failure(error);
  }
  goTo(labelsHref({ change: label.id }, 'label-saved', 'change'));
}

/** Moves a topic under another topic, or to the top of the tree (`parentLabelId` empty). */
export async function moveTopicAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let label: LabelView;
  try {
    const labelId = id(fd, 'labelId', 'topic');
    if (!fd.has('parentLabelId')) throw new InputProblem('Choose where the topic goes.');
    const parent = text(fd, 'parentLabelId');
    const parentLabelId = parent ? id(fd, 'parentLabelId', 'broader topic') : null;
    label = await apiJson<LabelView>(`/v1/labels/${labelId}`, { method: 'PATCH', body: { parentLabelId } });
  } catch (error) {
    return failure(error);
  }
  goTo(labelsHref({ change: label.id }, 'label-moved', 'change'));
}

/** Makes a tag a topic at the top of the tree. */
export async function promoteTagAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let label: LabelView;
  try {
    const labelId = id(fd, 'labelId', 'tag');
    label = await apiJson<LabelView>(`/v1/labels/${labelId}`, { method: 'PATCH', body: { kind: 'topic' } });
  } catch (error) {
    return failure(error);
  }
  goTo(labelsHref({ change: label.id }, 'label-promoted', 'change'));
}

/** Merges a label into another of the same kind, after the page showed what moves. Leads to the label it went into. */
export async function mergeLabelAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let into: LabelView;
  try {
    const labelId = id(fd, 'labelId', 'label');
    const target = id(fd, 'into', 'label to merge it into');
    into = await apiJson<LabelView>(`/v1/labels/${labelId}/merge`, { method: 'POST', body: { into: target } });
  } catch (error) {
    return failure(error);
  }
  goTo(`/labels/${into.id}?notice=label-merged`);
}

/** Archives a label (hidden from the lists, not usable for anything new) or brings it back. */
export async function archiveLabelAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let label: LabelView;
  try {
    const labelId = id(fd, 'labelId', 'label');
    const archived = text(fd, 'archived') === 'true';
    label = await apiJson<LabelView>(`/v1/labels/${labelId}`, { method: 'PATCH', body: { archived } });
  } catch (error) {
    return failure(error);
  }
  goTo(label.archivedAt ? labelsHref({}, 'label-archived') : labelsHref({}, 'label-unarchived', `label-${label.id}`));
}

// ----- labels on things --------------------------------------------------------------------------------------

/**
 * Adds a label to a source: one chosen from the list (by name, or by a synonym), or, with `mode=tag`, a new tag of
 * that name made in place. A tag with that name already there is used as it is.
 */
export async function addSourceLabelAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let sourceId: string;
  let created = false;
  try {
    sourceId = id(fd, 'sourceId', 'source');
    const typed = text(fd, 'label').replace(/\s+/g, ' ');
    if (!typed) throw new InputProblem('Type a label, or choose one from the list.');
    let labelId: string;
    if (text(fd, 'mode') === 'tag') {
      if (typed.length > 200) throw new InputProblem('Keep the name to 200 characters.');
      try {
        labelId = (await apiJson<LabelView>('/v1/labels', { method: 'POST', body: { kind: 'tag', name: typed } })).id;
        created = true;
      } catch (error) {
        // A tag with that name is there already (or was merged into one): use that one, as the person meant.
        const existing = error instanceof ApiError && error.code === 'label_name_taken'
          ? idOrUndefined(String((error.body as { details?: { labelId?: unknown } } | null)?.details?.labelId ?? ''))
          : undefined;
        if (!existing) throw error;
        labelId = existing;
      }
    } else {
      const labels = await apiJson<LabelView[]>(`/v1/labels?limit=${LABEL_LIMIT}`);
      const match = matchLabel(labels, typed);
      if (!match.ok) {
        throw new InputProblem(
          match.reason === 'ambiguous'
            ? `More than one label is called “${typed}”: ${match.names.join(', ')}. Choose one from the list.`
            : `No label is called “${typed}”. Choose one from the list, or create it as a new tag.`,
        );
      }
      labelId = match.label.id;
    }
    await apiJson<AssignmentView>('/v1/assignments', { method: 'POST', body: { labelId, target: { sourceId } } });
  } catch (error) {
    return failure(error);
  }
  goTo(`/sources/${sourceId}?notice=${created ? 'tag-created-added' : 'label-added'}#labels`);
}

/** Confirms or rejects a suggestion. Only a person with authority decides; the API refuses anyone else. */
export async function decideAssignmentAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let back: string;
  let state: 'confirmed' | 'rejected';
  try {
    const assignmentId = id(fd, 'assignmentId', 'suggestion');
    const decision = text(fd, 'state');
    if (decision !== 'confirmed' && decision !== 'rejected') throw new InputProblem('Choose Confirm or Reject.');
    state = decision;
    back = returnPath(text(fd, 'back')) ?? '/labels';
    await apiJson<AssignmentView>(`/v1/assignments/${assignmentId}`, { method: 'PATCH', body: { state } });
  } catch (error) {
    return failure(error);
  }
  const hash = back.startsWith('/sources/') ? 'labels' : 'waiting';
  goTo(`${back}?notice=${state === 'confirmed' ? 'suggestion-confirmed' : 'suggestion-rejected'}#${hash}`);
}

/** Takes a label off a source, a passage or a record. A rejection taken away lets the label be suggested again. */
export async function removeAssignmentAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let back: string;
  try {
    const assignmentId = id(fd, 'assignmentId', 'label');
    back = returnPath(text(fd, 'back')) ?? '/labels';
    await apiJson(`/v1/assignments/${assignmentId}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error);
  }
  goTo(`${back}?notice=label-removed${back.startsWith('/sources/') ? '#labels' : ''}`);
}
