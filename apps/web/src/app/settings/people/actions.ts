'use server';

// People (ADR-0016 slice 1): the owner makes an invitation link (its secret is in this one response and nowhere
// else), withdraws a link, and removes a person. Removing never deletes anything they did.
// ADR-0022: the owner allows an approver AI, changes it (both with the password entered again) or takes it away. The
// password goes to the API in this one request and nowhere else: it is not logged, not returned in the action's state
// and never put back into the form.
import { revalidatePath } from 'next/cache';
import { AI_CAP_MAX_USD, type AiAllowanceView, type CreatedInvitationResponse, type CreatedPasswordResetResponse, type InvitableRole } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { allowanceProblem, allowanceSavedWords, parseAllowanceForm } from '@/lib/ai-allowance';
import { retryAfterOf } from '@/lib/ai-spending';
import { ApiError, apiJson, toProblem, type Problem } from '@/lib/api';
import { linkOrigin } from '@/lib/link-origin';
import { passwordResetLink } from '@/lib/password';
import { invitationLink } from '@/lib/people';

export type InviteState = { ok: true; id: string; link: string; role: InvitableRole; expiresAt: string } | { ok: false; problem: Problem } | null;

export type PasswordResetState = { ok: true; link: string; expiresAt: string } | { ok: false; problem: Problem } | null;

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
    case 'owner_role_fixed':
      return { ...problem, message: 'The owner’s role cannot be changed, and nobody else can be made the owner here.' };
    case 'owner_cannot_be_removed':
      return { ...problem, message: 'The owner cannot be removed.' };
    default:
      return problem;
  }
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

/**
 * ADR-0009 Amendment 1: a one-time link for a member to set a new password. The owner's own password goes to the API in
 * this one request and nowhere else. Nothing listed on the page changes, so it is not loaded again: the link stays in view.
 */
export async function createPasswordResetAction(_state: PasswordResetState, fd: FormData): Promise<PasswordResetState> {
  const actorId = String(fd.get('actorId') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  const typed = fd.get('currentPassword');
  const currentPassword = typeof typed === 'string' ? typed : '';
  if (!currentPassword) return { ok: false, problem: { code: 'invalid_input', message: 'Enter your password.' } };
  let created: CreatedPasswordResetResponse;
  try {
    // Never with an Idempotency-Key: the answer holds the link's secret, and the API never stores it.
    created = await apiJson<CreatedPasswordResetResponse>(`/v1/people/${actorId}/password-reset`, { method: 'POST', body: { currentPassword } });
  } catch (error) {
    const problem = toProblem(error);
    if (problem.status === 429) {
      const wait = error instanceof ApiError ? retryAfterOf(error.body) : null;
      return { ok: false, problem: { ...problem, message: `Too many attempts; try again ${wait ? `in ${wait} s` : 'in a moment'}.` } };
    }
    if (problem.code === 'wrong_password') return { ok: false, problem: { ...problem, message: 'The password is not right.' } };
    return { ok: false, problem: peopleProblem(problem) };
  }
  const link = passwordResetLink(created.path, await linkOrigin());
  if (!link) {
    return { ok: false, problem: { code: 'unexpected_reset_path', message: 'The link has an unexpected form, so it is not shown. Make another; it takes this one’s place.' } };
  }
  return { ok: true, link, expiresAt: created.expiresAt };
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

export async function changeRoleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  const role = String(fd.get('role') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  if (role !== 'viewer' && role !== 'approver') return { ok: false, problem: { code: 'invalid_input', message: 'Choose what they may do.' } };
  try {
    await apiJson(`/v1/people/${actorId}`, { method: 'PATCH', body: { role } });
  } catch (error) {
    const problem = toProblem(error);
    if (problem.status === 404) return { ok: false, problem: { ...problem, message: 'That person is no longer in this POII, so nothing was changed.' } };
    return { ok: false, problem: peopleProblem(problem) };
  }
  revalidatePath(PATH);
  return { ok: true, message: role === 'viewer' ? 'They are a viewer now. It counts from their next page.' : 'They are an approver now. It counts from their next page.' };
}

export async function setAiAllowanceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  const parsed = parseAllowanceForm(fd, AI_CAP_MAX_USD.daily);
  if (!parsed.ok) return { ok: false, problem: { code: 'invalid_input', message: parsed.message } };
  let view: AiAllowanceView;
  try {
    // Never with an Idempotency-Key: the body carries the password, and the API never stores this route's replies.
    view = await apiJson<AiAllowanceView>(`/v1/people/${actorId}/ai-allowance`, { method: 'PUT', body: parsed.body });
  } catch (error) {
    return { ok: false, problem: allowanceProblem(toProblem(error), AI_CAP_MAX_USD.daily, error instanceof ApiError ? retryAfterOf(error.body) : null) };
  }
  revalidatePath(PATH);
  return { ok: true, message: allowanceSavedWords(view) };
}

export async function removeAiAllowanceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  try {
    await apiJson(`/v1/people/${actorId}/ai-allowance`, { method: 'DELETE' });
  } catch (error) {
    return { ok: false, problem: allowanceProblem(toProblem(error), AI_CAP_MAX_USD.daily) };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'AI taken away. Their next AI call is refused; a call already on its way finishes and is counted. Their approvals stay until they or you withdraw them.' };
}
