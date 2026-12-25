import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { PasswordResetCheck } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiJson, toProblem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { isResetSecret, RESET_REFUSED } from '@/lib/password';
import { PASSWORD_MAX, PASSWORD_MIN } from '@/lib/people';
import { clientAddressHeaders } from '../../signin/client-address';
import s from '../reset-password.module.css';
import { setNewPasswordAction } from './actions';

// The page a password reset link opens (ADR-0009 Amendment 1): the person chooses a new password. Nobody is signed in
// here, so the proxy lets it through without a session and the menu is not drawn. The secret is in the address: only
// POII's origin goes on as a referrer (strict-origin, also the proxy's header), as for an invitation. A link that does
// not work gets one answer whatever the reason, and whose account a link is for is never said.

export const metadata: Metadata = {
  title: 'Set a new password',
  referrer: 'strict-origin',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

function Refused() {
  return (
    <section className={s.column}>
      <h1>{RESET_REFUSED.title}</h1>
      <p className="lede" data-testid="reset-refused">{RESET_REFUSED.message}</p>
      <p>
        <a className="button" href="/signin">Sign in</a>
      </p>
    </section>
  );
}

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isResetSecret(token)) return <Refused />;
  let check: PasswordResetCheck;
  try {
    const incoming = await headers();
    check = await apiJson<PasswordResetCheck>(`/v1/password-resets/${token}`, {
      anonymous: true, headers: clientAddressHeaders(name => incoming.get(name)),
    });
  } catch (error) {
    const problem = toProblem(error);
    if (problem.code === 'password_reset_not_valid') return <Refused />;
    return (
      <section className={s.column}>
        <h1>Set a new password</h1>
        <ProblemNotice problem={problem} title="The link could not be checked." />
      </section>
    );
  }
  return (
    <section className={s.column}>
      <h1>Set a new password</h1>
      <p className="lede" data-testid="reset-until">
        This link works once, until {formatTime(check.expiresAt)}. Nobody else sees the password you choose. Setting it signs you out everywhere.
      </p>
      <ActionForm action={setNewPasswordAction} className="card stack" aria-label="Set a new password" testId="reset-password-form">
        <input type="hidden" name="token" value={token} />
        <label htmlFor="reset-new">New password</label>
        <input
          id="reset-new" name="password" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX}
          aria-describedby="reset-new-hint"
        />
        <p className="hint" id="reset-new-hint">At least {PASSWORD_MIN} characters.</p>
        <label htmlFor="reset-again">New password again</label>
        <input id="reset-again" name="again" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} />
        <div className="row actions">
          <SubmitButton>Set password</SubmitButton>
        </div>
      </ActionForm>
    </section>
  );
}
