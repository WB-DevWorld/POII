import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { first, type SearchParams } from '@/lib/notices';
import { safeNextPath, SECOND_STEP_COOKIE, secondStepCookieHeader } from '@/lib/session';
import { secondStepAction } from './actions';

export const metadata: Metadata = { title: 'Sign in, second step' };
export const dynamic = 'force-dynamic';

/** ADR-0009 Amendment 2: after the right password of a person who turned the second step on. */
export default async function SecondStepPage({ searchParams }: { searchParams: SearchParams }) {
  const [params, store] = await Promise.all([searchParams, cookies()]);
  const next = safeNextPath(first(params.next));
  const waiting = secondStepCookieHeader(store.get(SECOND_STEP_COOKIE)?.value) !== null;
  const again = next === '/' ? '/signin' : `/signin?next=${encodeURIComponent(next)}`;
  return (
    <section>
      <h1>Second step</h1>
      {waiting ? (
        <>
          <p className="lede" data-testid="page-purpose">Your password is right. Now type the code your authenticator app shows for POII.</p>
          <ActionForm action={secondStepAction} className="card stack" aria-label="Second step" testId="second-step-form">
            <input type="hidden" name="next" value={next} />
            <label htmlFor="second-step-code">Code</label>
            <input
              id="second-step-code" name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required maxLength={32}
              aria-describedby="second-step-hint"
            />
            <p className="hint" id="second-step-hint">Six digits. Without your app, type one of your recovery codes instead; each works once.</p>
            <div className="row actions">
              <SubmitButton>Sign in</SubmitButton>
            </div>
          </ActionForm>
        </>
      ) : (
        <p className="lede" data-testid="page-purpose">No sign-in is waiting for a code here. Start with your password.</p>
      )}
      <p><a href={again} data-testid="second-step-again">Start again with your password</a></p>
      <details className="hint">
        <summary>No app and no recovery codes?</summary>
        The person who runs this POII on its server can turn your second step off. Then your password alone signs you in.
      </details>
    </section>
  );
}
