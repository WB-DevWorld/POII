import type { Metadata } from 'next';
import { ClearOfflineStore } from '@/app/offline/ClearOfflineStore';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { first, type SearchParams } from '@/lib/notices';
import { safeNextPath } from '@/lib/session';
import { accessLobbySignInAction, signInAction } from './actions';
import { accessLobbyMessage } from './accesslobby/flow';
import { accessLobbyStatus } from './accesslobby/start';
import s from './signin.module.css';

const SIGNED_OUT: Record<string, string> = {
  all: 'Signed out on every device.',
  accesslobby: 'Signed out of POII and of AccessLobby in this browser.',
  'accesslobby-unreachable': 'Signed out of POII. AccessLobby could not be reached, so its session in this browser may still be active: sign out there separately.',
};

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const signedOut = first(params.signedOut);
  // Joined by an invitation, but the sign-in after it did not work: the login and password they chose do (ADR-0016).
  const joined = first(params.joined) === '1';
  const next = safeNextPath(first(params.next));
  // #17: AccessLobby is offered only when the API has it configured.
  const accessLobby = await accessLobbyStatus();
  const accessLobbyCode = first(params.accesslobby);
  // Refused for this AccessLobby account (no grant, not connected): the next try asks AccessLobby for a new login, so
  // another account can be chosen instead of AccessLobby reusing the one it is signed in with (peer guide §9).
  const otherAccount = accessLobbyCode === 'no_access' || accessLobbyCode === 'not_linked';
  const freshLogin = otherAccount || accessLobbyCode === 'session_ended' || accessLobbyCode === 'email_not_verified';
  return (
    <section className={s.column}>
      {/* ADR-0015 §10: whoever signed out or is about to sign in, the copies kept for reading offline go. */}
      <ClearOfflineStore />
      <h1>Sign in</h1>
      {signedOut ? (
        <p className="notice ok" role="status" data-testid="notice">
          {SIGNED_OUT[signedOut] ?? 'Signed out.'}
        </p>
      ) : null}
      {joined ? (
        <p className="notice ok" role="status" data-testid="notice">
          You have joined POII. Sign in with the login and password you chose.
        </p>
      ) : null}
      {accessLobbyCode ? (
        <div className="notice danger" role="alert" data-testid="accesslobby-problem" data-code={accessLobbyCode}>
          <strong>{accessLobbyCode === 'session_ended' ? 'AccessLobby signed you out.' : 'AccessLobby sign-in did not work.'}</strong> {accessLobbyMessage(accessLobbyCode) ?? 'Start again.'}
          {accessLobbyCode === 'email_not_verified' && accessLobby?.verifyEmailUrl ? (
            <>
              {' '}
              <a href={accessLobby.verifyEmailUrl} data-testid="accesslobby-verify-email">Verify your email at AccessLobby</a>, then sign in again below.
            </>
          ) : null}
          {accessLobbyCode === 'no_access' && accessLobby?.requestEntryUrl ? (
            <>
              {' '}
              <a href={accessLobby.requestEntryUrl} data-testid="accesslobby-request-entry">Ask to be let in to POII at AccessLobby</a>.
            </>
          ) : null}
          {/* ADR-0023 §6: the code stays reachable for support and agents, closed until opened. */}
          <details data-testid="problem-details">
            <summary className="fold">Technical details</summary>
            <dl className="pairs mono">
              <dt>Code</dt>
              <dd>{accessLobbyCode}</dd>
            </dl>
          </details>
        </div>
      ) : null}
      <p className="lede" data-testid="page-purpose">POII keeps what you said, what you decided and where it came from. Sign in with your POII login and password. You stay signed in until you sign out or the session expires.</p>
      <ActionForm action={signInAction} className="card stack" aria-label="Sign in" testId="signin-form">
        <input type="hidden" name="next" value={next} />
        <label htmlFor="signin-login">Login</label>
        <input id="signin-login" name="login" autoComplete="username" required maxLength={30} defaultValue="owner" />
        <label htmlFor="signin-password">Password</label>
        <input id="signin-password" name="password" type="password" autoComplete="current-password" required maxLength={128} />
        <div className="row actions">
          <SubmitButton>Sign in</SubmitButton>
        </div>
      </ActionForm>
      {accessLobby?.enabled ? (
        <ActionForm action={accessLobbySignInAction} className="card stack" aria-label="Sign in with AccessLobby" testId="accesslobby-signin-form">
          <input type="hidden" name="next" value={next} />
          {/* After "session ended" or an unverified email, AccessLobby is asked for a new login (peer guide §9). */}
          {freshLogin ? <input type="hidden" name="fresh" value="1" /> : null}
          <p className="hint">
            Works once your AccessLobby account is connected to this POII (Account page, after a password sign-in). If AccessLobby cannot be reached, this button says so; password sign-in above is unaffected.
          </p>
          <div className="row actions">
            <SubmitButton className="secondary">{otherAccount ? 'Use a different AccessLobby account' : freshLogin ? 'Sign in with AccessLobby again' : 'Sign in with AccessLobby'}</SubmitButton>
          </div>
        </ActionForm>
      ) : null}
      <details className="hint" data-testid="what-is-poii">
        <summary className="fold">What is POII?</summary>
        A record of your conversations and files, and of the decisions, facts and open questions in them. Each one quotes the words it rests on, says who confirmed it and shows
        what it replaced, so you and any AI you use can pick up where you stopped. To join someone&rsquo;s POII, ask its owner for an invitation link.
      </details>
      <details className="hint">
        <summary className="fold">For the person who set up POII</summary>
        On first start the API creates the owner from <span className="mono">POII_OWNER_LOGIN</span> and{' '}
        <span className="mono">POII_OWNER_BOOTSTRAP_PASSWORD</span> while no sign-in user exists. Remove the password setting afterwards.
      </details>
    </section>
  );
}
