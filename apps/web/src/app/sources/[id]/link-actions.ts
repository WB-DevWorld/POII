'use server';

// Typed links between sources (ADR-0015 §6, recognition level 7), from the links section of a source's page. Every
// write goes to the API, which decides: a person with authority links at once, anyone else suggests, and only a
// person with authority confirms, rejects or removes. A success goes back to the links section with a fixed notice
// (`?linked=<key>#links`); a refusal comes back to the form in plain words (ProblemNotice, explainCode):
// suggestion_rejected, authority_required, and the API's 400 for a source linked to itself (`link_to_itself`).
import { redirect } from 'next/navigation';
import type { LinkView } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { linkIdParam, parseLinkChoice, sourceLinksHref, type LinksPlace } from '@/lib/links';

class InputProblem extends Error {}

const failure = (error: unknown): ActionState =>
  error instanceof InputProblem ? { ok: false, problem: { code: 'invalid_input', message: error.message } } : { ok: false, problem: toProblem(error) };

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function id(fd: FormData, name: string, what: string): string {
  const value = linkIdParam(text(fd, name));
  if (!value) throw new InputProblem(`Reload the page and choose the ${what} again.`);
  return value;
}

/** The page the form was on: the source, and the revision it showed (links belong to the source, not a revision). */
function back(fd: FormData): { sourceId: string; place: LinksPlace } {
  return { sourceId: id(fd, 'sourceId', 'source'), place: { revision: linkIdParam(text(fd, 'revision')) } };
}

/** Links this source with another: the kind and its direction come from one choice ("This replaces …"). */
export async function addLinkAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let href: string;
  let self = false;
  try {
    const { sourceId, place } = back(fd);
    const otherId = id(fd, 'otherId', 'other source');
    const choice = parseLinkChoice(text(fd, 'how'));
    if (!choice) throw new InputProblem('Choose how the two sources are linked.');
    const note = text(fd, 'note');
    if (note.length > 2000) throw new InputProblem('Keep the note to 2,000 characters.');
    self = otherId === sourceId;
    const link = await apiJson<LinkView>('/v1/links', {
      method: 'POST',
      body: {
        kind: choice.kind,
        fromSourceId: choice.thisIsFrom ? sourceId : otherId,
        toSourceId: choice.thisIsFrom ? otherId : sourceId,
        note,
      },
    });
    href = sourceLinksHref(sourceId, { ...place, linked: link.state === 'suggested' ? 'suggested' : 'added' });
  } catch (error) {
    const state = failure(error);
    // The API refuses a source linked to itself with a 400 on `toSourceId`; say so in plain words.
    if (self && state && !state.ok && state.problem.status === 400) return { ok: false, problem: selfLink(state.problem) };
    return state;
  }
  redirect(href);
}

const selfLink = (problem: Problem): Problem => ({ code: 'link_to_itself', message: problem.message, status: problem.status, requestId: problem.requestId });

/** Confirms or rejects a suggested link (`state`: confirmed or rejected, from the button pressed). */
export async function decideLinkAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let href: string;
  try {
    const { sourceId, place } = back(fd);
    const linkId = id(fd, 'linkId', 'link');
    const state = text(fd, 'state');
    if (state !== 'confirmed' && state !== 'rejected') throw new InputProblem('Choose Confirm or Reject.');
    await apiJson<LinkView>(`/v1/links/${linkId}`, { method: 'PATCH', body: { state } });
    href = sourceLinksHref(sourceId, { ...place, linked: state });
  } catch (error) {
    return failure(error);
  }
  redirect(href);
}

/** Removes a link. Removing a rejected suggestion lets POII suggest it again. */
export async function removeLinkAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let href: string;
  try {
    const { sourceId, place } = back(fd);
    const linkId = id(fd, 'linkId', 'link');
    await apiJson(`/v1/links/${linkId}`, { method: 'DELETE' });
    href = sourceLinksHref(sourceId, { ...place, linked: 'removed' });
  } catch (error) {
    return failure(error);
  }
  redirect(href);
}
