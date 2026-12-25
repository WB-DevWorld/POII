import type { Metadata } from 'next';
import type { MyPasswordResponse } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { first, type SearchParams } from '@/lib/notices';
import { PASSWORD_MAX, PASSWORD_MIN } from '@/lib/people';
import { changePasswordAction } from './actions';

// Changing one's own password (ADR-0009 Amendment 1). Someone who signs in without a POII password (another way in, or
// an install without sign-in) is told so and gets no form.

export const metadata: Metadata = { title: 'Change password' };
export const dynamic = 'force-dynamic';

const CHANGED: Record<string, string> = {
  ended: 'Your password is changed. You are still signed in here; everywhere else, sign in with the new password.',
  kept: 'Your password is changed. Your other devices stay signed in.',
};

export default async function ChangePasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const [params, mine] = await Promise.all([searchParams, apiTry<MyPasswordResponse>('/v1/me/password')]);
  const changed = CHANGED[first(params.changed) ?? ''];
  return (
    <section>
      <p className="crumbs">
        <a href="/account">Account</a>
      </p>
      <h1>Change password</h1>
      <p className="lede" data-testid="page-purpose">Choose a new password for signing in to POII.</p>
      {changed ? <p className="notice ok" role="status" data-testid="notice">{changed}</p> : null}
      {!mine.ok ? (
        <ProblemNotice problem={mine.problem} title="Your sign-in could not be checked." />
      ) : !mine.data.hasPassword ? (
        <p className="notice" data-testid="no-password">You use this POII without a password of your own, so there is none to change here.</p>
      ) : (
        <ActionForm action={changePasswordAction} className="card stack" aria-label="Change password" testId="change-password-form">
          <label htmlFor="password-current">Current password</label>
          <input id="password-current" name="current" type="password" autoComplete="current-password" required maxLength={PASSWORD_MAX} />
          <label htmlFor="password-new">New password</label>
          <input
            id="password-new" name="password" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX}
            aria-describedby="password-new-hint"
          />
          <p className="hint" id="password-new-hint">At least {PASSWORD_MIN} characters.</p>
          <label htmlFor="password-again">New password again</label>
          <input id="password-again" name="again" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} />
          <label className="check">
            <input type="checkbox" name="others" value="end" defaultChecked /> Sign out on my other devices
          </label>
          <div className="row actions">
            <SubmitButton>Change password</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}
