import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { InvitationCheck } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { labelOf, memberRoleTerms } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { invitationRefusal, isInvitationSecret, PASSWORD_MAX, PASSWORD_MIN, type Refusal } from '@/lib/people';
import { SESSION_COOKIE } from '@/lib/session';
import { accessLobbyStatus } from '@/app/signin/accesslobby/start';
import { acceptInvitationAction, joinWithAccessLobbyAction, signOutToJoinAction } from './actions';
import s from './invitation.module.css';

// The page an invitation link opens (ADR-0016 slice 1): what the link gives and until when, then the person chooses a
// name, a login and a password and joins. Nobody is signed in here yet, so the proxy lets it through without a
// session and the menu is not drawn. The link's secret is in the address: the page never sends it on as a referrer,
// only POII's origin (strict-origin, also the proxy's header), so joining without JavaScript still says it comes from POII.

export const metadata: Metadata = {
  title: 'Join POII',
  referrer: 'strict-origin',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

function Refused({ refusal }: { refusal: Refusal }) {
  return (
    <section className={s.column}>
      <h1>{refusal.title}</h1>
      <p className="lede" data-testid="invitation-refused">{refusal.message}</p>
      {refusal.signIn ? (
        <p>
          <a className="button" href="/signin">Sign in</a>
        </p>
      ) : null}
    </section>
  );
}

export default async function InvitationPage({ params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  const notFound = invitationRefusal('invitation_not_found')!;
  if (!isInvitationSecret(secret)) return <Refused refusal={notFound} />;

  // Asked at the same time as the invitation: whether AccessLobby is offered here (ADR-0016 Amendment 1, part C).
  const lobby = accessLobbyStatus();
  let check: InvitationCheck;
  try {
    check = await apiJson<InvitationCheck>(`/v1/invitations/${secret}`, { anonymous: true });
  } catch (error) {
    const problem: Problem = toProblem(error);
    const refusal = invitationRefusal(problem.code);
    if (refusal) return <Refused refusal={refusal} />;
    return (
      <section className={s.column}>
        <h1>Join POII</h1>
        <ProblemNotice problem={problem} title="The invitation could not be checked." />
      </section>
    );
  }

  const withAccessLobby = (await lobby)?.teamSignIn === true;
  const role = labelOf(memberRoleTerms, check.role);
  // Someone is already signed in in this browser: joining would sign them out of their own account. Say so first.
  const me = (await cookies()).has(SESSION_COOKIE) ? await currentMe() : null;
  return (
    <section className={s.column}>
      <h1>Join POII</h1>
      <p className="lede" data-testid="invitation-role" data-code={check.role}>
        You are invited to join as {/^[AEIOU]/.test(role) ? 'an' : 'a'} <strong>{role.toLowerCase()}</strong>. {memberRoleTerms[check.role].meaning}
      </p>
      <p className="hint" data-testid="invitation-until">
        This link works once, until {formatTime(check.expiresAt)}. {withAccessLobby
          ? 'Join with your AccessLobby account, or choose a login and password for this POII.'
          : 'You choose your own login and password; nobody else sees your password.'}
      </p>
      {me && me.actor.kind === 'person' ? (
        <div className="card stack" data-testid="invitation-signed-in">
          <p>
            You are signed in here as <strong>{me.actor.displayName}</strong>. This link is for someone joining POII for the first time. To use it in
            this browser, sign out first; otherwise send it to the person it is for.
          </p>
          <ActionForm action={signOutToJoinAction} aria-label="Sign out, then join">
            <input type="hidden" name="secret" value={secret} />
            <SubmitButton className="secondary">Sign out, then join</SubmitButton>
          </ActionForm>
        </div>
      ) : (
        <>
        {withAccessLobby ? (
          <ActionForm action={joinWithAccessLobbyAction} className="card stack" aria-label="Join with AccessLobby" testId="join-accesslobby-form">
            <h2 className={s.way}>With AccessLobby</h2>
            <input type="hidden" name="secret" value={secret} />
            <label htmlFor="join-lobby-name">Your name</label>
            <input id="join-lobby-name" name="displayName" autoComplete="name" required maxLength={200} aria-describedby="join-lobby-hint" />
            <p className="hint" id="join-lobby-hint">
              The others see it next to what you do. AccessLobby then asks you to sign in there; POII gets no password and does not keep your email.
            </p>
            <div className="row actions">
              <SubmitButton>Join with AccessLobby</SubmitButton>
            </div>
          </ActionForm>
        ) : null}
        <ActionForm action={acceptInvitationAction} className="card stack" aria-label="Join POII" testId="join-form">
          {withAccessLobby ? <h2 className={s.way}>With a login and password</h2> : null}
          <input type="hidden" name="secret" value={secret} />
          <label htmlFor="join-name">Your name</label>
          <input id="join-name" name="displayName" autoComplete="name" required maxLength={200} aria-describedby="join-name-hint" />
          <p className="hint" id="join-name-hint">The others see it next to what you do.</p>
          <label htmlFor="join-login">Login</label>
          <input
            id="join-login"
            name="login"
            autoComplete="username"
            required
            minLength={3}
            maxLength={30}
            pattern="[A-Za-z0-9_.]{3,30}"
            aria-describedby="join-login-hint"
          />
          <p className="hint" id="join-login-hint">3 to 30 letters, digits, _ or . You sign in with it.</p>
          <label htmlFor="join-password">Password</label>
          <input
            id="join-password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            aria-describedby="join-password-hint"
          />
          <p className="hint" id="join-password-hint">At least {PASSWORD_MIN} characters.</p>
          <label htmlFor="join-again">Password again</label>
          <input id="join-again" name="again" type="password" autoComplete="new-password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} />
          <div className="row actions">
            <SubmitButton {...(withAccessLobby ? { className: 'secondary' } : {})}>Join POII</SubmitButton>
          </div>
        </ActionForm>
        </>
      )}
    </section>
  );
}
