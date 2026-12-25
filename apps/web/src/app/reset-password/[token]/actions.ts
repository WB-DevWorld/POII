'use server';

// Setting a new password with a one-time link (ADR-0009 Amendment 1). Nobody is signed in: the link is used as nobody
// (`anonymous`), with the CSRF header and the web app's Origin as every change. It signs nobody in, and leaves whoever
// else is signed in in this browser as they are.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ActionState } from '@/lib/action-state';
import { apiRaw, ApiError, toProblem } from '@/lib/api';
import { isResetSecret, newPasswordProblem, resetPasswordProblem, retryAfterSeconds } from '@/lib/password';
import { clientAddressHeaders } from '../../signin/client-address';

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

export async function setNewPasswordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const token = text(fd, 'token');
  if (!isResetSecret(token)) return { ok: false, problem: resetPasswordProblem({ code: 'password_reset_not_valid', message: '' }, null) };
  const newPassword = text(fd, 'password');
  const wrong = newPasswordProblem(newPassword, text(fd, 'again'));
  if (wrong) return { ok: false, problem: { code: 'invalid_input', message: wrong } };
  let response: Response;
  try {
    const incoming = await headers();
    response = await apiRaw(`/v1/password-resets/${token}`, {
      method: 'POST', anonymous: true, body: { newPassword }, headers: clientAddressHeaders(name => incoming.get(name)),
    });
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
  if (!response.ok) {
    const problem = toProblem(new ApiError(response.status, await response.json().catch(() => null)));
    return { ok: false, problem: resetPasswordProblem(problem, retryAfterSeconds(response.headers)) };
  }
  redirect('/reset-password/done');
}
