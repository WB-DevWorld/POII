'use server';

// People (ADR-0016 slice 1): the owner makes an invitation link (its secret is in this one response and nowhere
// else), withdraws a link, and removes a person. Removing never deletes anything they did.
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import type { CreatedInvitationResponse, InvitableRole } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { invitationLink } from '@/lib/people';
import { webOrigin } from '@/lib/session';

export type InviteState = { ok: true; id: string; link: string; role: InvitableRole; expiresAt: string } | { ok: false; problem: Problem } | null;

const ID = /^[0-9a-f-]{36}$/i;
const PATH = '/settings/people';

/** The people page's words for the API's refusals; anything else is shown as the API said it. */
function peopleProblem(problem: Problem): Problem {
  switch (problem.code) {
    case 'invitations_need_local_signin':
      return {
        ...problem,
        message:
          'Invitations need POII’s own sign-in, where each person has a login and a password. This POII runs without sign-in, so it has one person: you.',
      };
    case 'role_not_allowed':
      return { ...problem, message: 'Only the owner invites and removes people.' };
    case 'invitation_used':
      return { ...problem, message: 'That link has been used: the person has joined. To take their access away, remove them below.' };
    case 'owner_cannot_be_removed':
      return { ...problem, message: 'The owner cannot be removed.' };
    default:
      return problem;
  }
}

/** Where the link points: the web app's address (WEB_BASE_URL), else the address this request came in on. */
async function linkOrigin(): Promise<string> {
  const configured = webOrigin();
  if (configured) return configured;
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host') ?? incoming.get('host') ?? 'localhost';
  const proto = incoming.get('x-forwarded-proto') ?? 'http';
  return `${proto}://${host}`;
}

export async function createInvitationAction(_state: InviteState, fd: FormData): Promise<InviteState> {
  const role = String(fd.get('role') ?? '');
  if (role !== 'viewer' && role !== 'approver') return { ok: false, problem: { code: 'invalid_input', message: 'Choose what they may do.' } };
  let created: CreatedInvitationResponse;
  try {
    created = await apiJson<CreatedInvitationResponse>('/v1/people/invitations', { method: 'POST', body: { role } });
  } catch (error) {
    return { ok: false, problem: peopleProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  const link = invitationLink(created.path, await linkOrigin());
  if (!link) {
    return {
      ok: false,
      problem: { code: 'unexpected_invitation_path', message: 'POII made the invitation but its link has an unexpected form, so it is not shown. Withdraw it below and make another.' },
    };
  }
  return { ok: true, id: created.invitation.id, link, role: created.invitation.role, expiresAt: created.invitation.expiresAt };
}

export async function withdrawInvitationAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = String(fd.get('invitationId') ?? '');
  if (!ID.test(id)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown invitation.' } };
  try {
    await apiJson(`/v1/people/invitations/${id}`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: peopleProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Withdrawn. The link no longer works.' };
}

export async function removeMemberAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  try {
    await apiJson(`/v1/people/${actorId}`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: peopleProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Removed. They were signed out and can no longer sign in. Everything they did stays, with their name.' };
}
