'use server';

// Share links (ADR-0016 slice 2): the owner makes a read-only link to one item (its secret is in this one response and
// nowhere else) and turns a link off. The API checks who may do this and what may leave; these actions only carry the
// owner's choices to it and put its answers in plain words.
import { revalidatePath } from 'next/cache';
import type { CreatedShareLinkResponse, ShareLinkKind } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { ApiError, apiJson, toProblem, type Problem } from '@/lib/api';
import { linkOrigin } from '@/lib/link-origin';
import { createBody, expiryFor, shareLinkUrl, shareProblemMessage, shareTarget } from '@/lib/share-links';

export type ShareState =
  | { ok: true; id: string; link: string; kind: ShareLinkKind; expiresAt: string; includeNeverSend: boolean }
  | { ok: false; problem: Problem }
  | null;

const ID = /^[0-9a-f-]{36}$/i;
/** The Shared links pages: the list, one item's links and one link's views (all below /sharing). */
const PATH = '/sharing';

function shareProblem(error: unknown): Problem {
  const problem = toProblem(error);
  const details = error instanceof ApiError ? (error.body as { details?: unknown } | null)?.details : undefined;
  const message = shareProblemMessage(problem.code, details);
  return message ? { ...problem, message } : problem;
}

export async function createShareLinkAction(_state: ShareState, fd: FormData): Promise<ShareState> {
  const target = shareTarget(
    String(fd.get('kind') ?? ''),
    String(fd.get('targetId') ?? '') || undefined,
    String(fd.get('projectId') ?? '') || undefined,
  );
  if (!target) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown item. Open it again and choose Share.' } };
  const expiresAt = expiryFor(Number(fd.get('days')));
  if (!expiresAt) return { ok: false, problem: { code: 'invalid_input', message: 'Choose how long the link works.' } };
  const includeNeverSend = fd.get('includeNeverSend') === 'yes';
  let created: CreatedShareLinkResponse;
  try {
    created = await apiJson<CreatedShareLinkResponse>('/v1/share-links', { method: 'POST', body: createBody(target, expiresAt, includeNeverSend) });
  } catch (error) {
    return { ok: false, problem: shareProblem(error) };
  }
  revalidatePath(PATH, 'layout');
  const link = shareLinkUrl(created.path, await linkOrigin());
  if (!link) {
    return {
      ok: false,
      problem: { code: 'unexpected_share_path', message: 'POII made the link but it has an unexpected form, so it is not shown. Turn it off below and make another.' },
    };
  }
  return { ok: true, id: created.link.id, link, kind: created.link.kind, expiresAt: created.link.expiresAt, includeNeverSend: created.link.includeNeverSend };
}

export async function revokeShareLinkAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('linkId') ?? '');
  if (!ID.test(id)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown link.' } };
  try {
    await apiJson(`/v1/share-links/${id}`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: shareProblem(error) };
  }
  revalidatePath(PATH, 'layout');
  return { ok: true, message: 'Turned off. The link no longer opens, for anyone.' };
}
