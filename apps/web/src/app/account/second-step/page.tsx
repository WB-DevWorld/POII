import type { Metadata } from 'next';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiRaw, toProblem, type Problem } from '@/lib/api';
import { first, type SearchParams } from '@/lib/notices';
import { accessLobbyStatus } from '../../signin/accesslobby/start';
import { turnOffAction } from './actions';
import { TurnOnForm } from './TurnOnForm';

export const metadata: Metadata = { title: 'Second step' };
export const dynamic = 'force-dynamic';

/** On or off for this person; `none` where there is no password sign-in (local-owner). */
async function secondStep(): Promise<'on' | 'off' | 'none' | Problem> {
  try {
    const response = await apiRaw('/v1/auth/get-session');
    if (response.status === 404) return 'none';
    if (!response.ok) return { code: `http_${response.status}`, message: 'The second step could not be read.' };
    const body = (await response.json()) as { user?: { twoFactorEnabled?: boolean } } | null;
    return body?.user?.twoFactorEnabled ? 'on' : 'off';
  } catch (error) {
    return toProblem(error);
  }
}

/** ADR-0009 Amendment 1: a code at every password sign-in, for whoever wants one. */
export default async function SecondStepSettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const [params, state, accessLobby] = await Promise.all([searchParams, secondStep(), accessLobbyStatus()]);
  const done = first(params.done);
  return (
    <section>
      <p className="crumbs"><a href="/account">Account</a></p>
      <h1>Second step</h1>
      <p className="lede" data-testid="page-purpose">After your password, POII can also ask for a code from an app on your phone. Then a stolen password alone does not sign anyone in.</p>
      {typeof state === 'object' ? <ProblemNotice problem={state} title="The second step could not be shown." /> : null}
      {state === 'none' ? <p data-testid="second-step-none">This install signs everyone in as the owner automatically, so there is no password sign-in to add a step to.</p> : null}
      {state === 'on' && done === 'on' ? <p className="notice ok" role="status" data-testid="notice">The second step is on. Every other browser and device was signed out.</p> : null}
      {state === 'off' && done === 'off' ? <p className="notice ok" role="status" data-testid="notice">The second step is off. Your password alone signs you in.</p> : null}
      {state === 'on' || state === 'off' ? <p data-testid="second-step-state" data-state={state}>The second step is <strong>{state}</strong>.</p> : null}
      {(state === 'on' || state === 'off') && accessLobby?.sessionVia === 'accesslobby' ? (
        <p data-testid="second-step-accesslobby">You signed in with AccessLobby, which has its own sign-in settings. To change the second step of your POII password, sign in with that password.</p>
      ) : state === 'off' ? (
        <TurnOnForm />
      ) : state === 'on' ? (
        <ActionForm action={turnOffAction} className="card stack" aria-label="Turn off the second step" testId="second-step-off">
          <h2>Turn off</h2>
          <label htmlFor="second-step-off-password">Your POII password</label>
          <input id="second-step-off-password" name="password" type="password" autoComplete="current-password" required maxLength={128} />
          <label htmlFor="second-step-off-code">Code</label>
          <input
            id="second-step-off-code" name="code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required maxLength={32}
            aria-describedby="second-step-off-hint"
          />
          <p className="hint" id="second-step-off-hint">From your app, or a recovery code. For a new phone or new recovery codes, turn the second step off and on again.</p>
          <div className="row actions">
            <SubmitButton className="danger">Turn off</SubmitButton>
          </div>
        </ActionForm>
      ) : null}
      {state === 'on' || state === 'off' ? <p className="hint">It is asked for at a password sign-in only. Signing in with AccessLobby, your tokens and the assistants you connected go on as they are.</p> : null}
    </section>
  );
}
