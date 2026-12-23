'use server';

// Team admin (ADR-0016 Amendment 1, part B): changing a person's role and ending their sign-ins. The API decides who may.
import { revalidatePath } from 'next/cache';
import type { EndSessionsResponse, SetMemberRoleResponse } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem } from '@/lib/api';
import { labelOf, memberRoleTerms } from '@/lib/labels';
import { isAssignableRole, teamProblem } from '@/lib/team';

const ID = /^[0-9a-f-]{36}$/i;
const PATH = '/settings/team';

export async function setRoleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  const role = String(fd.get('role') ?? '');
  if (!ID.test(actorId) || !isAssignableRole(role)) return { ok: false, problem: { code: 'invalid_input', message: 'Choose a role.' } };
  try {
    await apiJson<SetMemberRoleResponse>(`/v1/people/${actorId}/role`, { method: 'PUT', body: { role } });
  } catch (error) {
    return { ok: false, problem: teamProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  return { ok: true, message: `Changed to ${labelOf(memberRoleTerms, role)}. It counts from the next page they open.` };
}

export async function endSessionsAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const actorId = String(fd.get('actorId') ?? '');
  if (!ID.test(actorId)) return { ok: false, problem: { code: 'invalid_input', message: 'Unknown person.' } };
  try {
    await apiJson<EndSessionsResponse>(`/v1/people/${actorId}/sign-out`, { method: 'POST' });
  } catch (error) {
    return { ok: false, problem: teamProblem(toProblem(error)) };
  }
  revalidatePath(PATH);
  return { ok: true, message: 'Signed out everywhere. They can sign in again.' };
}
