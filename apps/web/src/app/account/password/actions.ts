'use server';

// Changing one's own password (ADR-0009 Amendment 1). Better Auth checks the current one and hashes the new one; neither
// is logged, returned in the action's state or put back into the form. When the other sessions end, this browser gets a
// fresh session, copied as signing in copies it (app/signin/actions.ts).
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ActionState } from '@/lib/action-state';
import { apiRaw, ApiError, toProblem } from '@/lib/api';
import { changePasswordProblem, newPasswordProblem, retryAfterSeconds } from '@/lib/password';
import { parseSessionSetCookie, SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';
import { clientAddressHeaders } from '../../signin/client-address';

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

const refused = (message: string): ActionState => ({ ok: false, problem: { code: 'invalid_input', message } });

export async function changePasswordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const currentPassword = text(fd, 'current');
  const newPassword = text(fd, 'password');
  if (!currentPassword) return refused('Enter your current password.');
  const wrong = newPasswordProblem(newPassword, text(fd, 'again'));
  if (wrong) return refused(wrong);
  const revokeOtherSessions = text(fd, 'others') === 'end';
  let response: Response;
  try {
    const incoming = await headers();
    response = await apiRaw('/v1/auth/change-password', {
      method: 'POST', body: { currentPassword, newPassword, revokeOtherSessions }, headers: clientAddressHeaders(name => incoming.get(name)),
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { code?: unknown; message?: unknown } | null;
    const code = typeof body?.code === 'string' ? body.code.toLowerCase() : `http_${response.status}`;
    const problem = toProblem(new ApiError(response.status, { ...body, error: code }));
    return { ok: false, problem: changePasswordProblem(problem, retryAfterSeconds(response.headers)) };
  }
  const issued = parseSessionSetCookie(response.headers.getSetCookie());
  if (issued) (await cookies()).set(SESSION_COOKIE, issued.value, sessionCookieOptions(issued, process.env.WEB_BASE_URL));
  redirect(`/account/password?changed=${revokeOtherSessions ? 'ended' : 'kept'}`);
}
