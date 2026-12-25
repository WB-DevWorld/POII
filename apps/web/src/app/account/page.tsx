import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { MyPasswordResponse, PersonSettings } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { OpeningScreenForm } from '@/components/OpeningScreenForm';
import { PageNotice } from '@/components/PageNotice';
import { apiTry } from '@/lib/api';
import { first, type SearchParams } from '@/lib/notices';
import { SESSION_COOKIE } from '@/lib/session';
import f from '../settings/family.module.css';
import { signOutAction, signOutEverywhereAction } from '../signin/actions';
import { accessLobbyMessage } from '../signin/accesslobby/flow';
import { accessLobbyStatus } from '../signin/accesslobby/start';
import { connectAccessLobbyAction, disconnectAccessLobbyAction, signOutAllAppsAction } from './actions';

export const metadata: Metadata = { title: 'Account' };
export const dynamic = 'force-dynamic';

const when = (iso: string | null, none = '—') => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : none);

const DONE: Record<string, string> = {
  connected: 'AccessLobby is connected. You can now also sign in with AccessLobby.',
  disconnected: 'AccessLobby is unlinked. Sign in with your password from now on.',
};

export default async function AccountPage({ searchParams }: { searchParams: SearchParams }) {
  const [params, store, status, settings, mine] = await Promise.all([
    searchParams,
    cookies(),
    accessLobbyStatus(),
    apiTry<PersonSettings>('/v1/me/settings'),
    apiTry<MyPasswordResponse>('/v1/me/password'),
  ]);
  const signedIn = store.has(SESSION_COOKIE);
  // ADR-0009 Amendment 1: only someone who has a POII password is told about it and offered to change it.
  const hasPassword = mine.ok && mine.data.hasPassword;
  const code = first(params.accesslobby);
  const done = code ? DONE[code] : undefined;
  return (
    <section>
      <h1>Account</h1>
      {/* ADR-0023 §6: the page opens with its one sentence; notices from a redirect come after it. */}
      <p className="lede" data-testid="page-purpose">How you sign in to POII and sign out of it, and which screen it opens with.</p>
      <PageNotice notice={params.notice} />
      {done ? <p className="notice ok" role="status" data-testid="notice">{done}</p> : null}
      {code && !done ? (
        <div className="notice danger" role="alert" data-testid="accesslobby-problem" data-code={code}>
          <strong>That did not work.</strong> {accessLobbyMessage(code) ?? 'Try again.'}
          {/* ADR-0023 §6: the code stays reachable for support and agents, closed until opened. */}
          <details data-testid="problem-details">
            <summary className="fold">Technical details</summary>
            <dl className="pairs mono">
              <dt>Code</dt>
              <dd>{code}</dd>
            </dl>
          </details>
        </div>
      ) : null}
      {!signedIn ? (
        <>
          <div className="card">
          <p data-testid="account-no-signin">This install signs everyone in as the owner automatically, so there is no sign-in to manage here.</p>
          <details data-testid="technical-details">
            <summary className="fold">Technical details</summary>
            <dl className="pairs mono">
              <dt>identity setting</dt>
              <dd>local-owner</dd>
            </dl>
          </details>
          </div>
        </>
      ) : (
        <>
          <p className={`notice ${f.wide}`}>
            You signed in {status?.sessionVia === 'accesslobby' ? 'with AccessLobby' : 'with your POII password'}.
            {hasPassword ? ' Your password always works, whether or not AccessLobby is connected.' : ''}
            {hasPassword ? <> <a href="/account/password" data-testid="change-password-link">Change password</a></> : null}
          </p>
          {hasPassword ? (
            <p data-testid="second-step-link">
              <a className="link" href="/account/second-step">Second step at sign-in</a>: also ask for a code from an app after your password.
            </p>
          ) : null}
          {status?.enabled ? (
            <div className="card stack" data-testid="accesslobby-card">
              <h2>AccessLobby</h2>
              {status.link ? (
                <>
                  <p>
                    Connected to your AccessLobby account since {when(status.link.linkedAt)}; last AccessLobby sign-in{' '}
                    {when(status.link.lastSignInAt, 'not yet')}.
                  </p>
                  <details data-testid="technical-details">
                    <summary className="fold">Technical details</summary>
                    <dl className="pairs mono">
                      <dt>AccessLobby person</dt>
                      <dd>{status.link.personId}</dd>
                    </dl>
                  </details>
                  <ActionForm action={disconnectAccessLobbyAction} className="stack" aria-label="Unlink AccessLobby" testId="accesslobby-disconnect">
                    <label htmlFor="disconnect-password">Your POII password</label>
                    <input id="disconnect-password" name="password" type="password" autoComplete="current-password" required maxLength={128} />
                    <div className="row actions">
                      <SubmitButton className="danger">Unlink AccessLobby</SubmitButton>
                    </div>
                    <p className="hint">Ends any POII session that came from AccessLobby. Your password sign-in stays as it is.</p>
                  </ActionForm>
                </>
              ) : (
                <ActionForm action={connectAccessLobbyAction} className="stack" aria-label="Connect AccessLobby" testId="accesslobby-connect">
                  <p>
                    Connect your AccessLobby account to sign in to POII with it. AccessLobby asks you to sign in there; POII then links that
                    account to you. Accounts are never matched by email.
                  </p>
                  <div className="row actions">
                    {/* ADR-0023 §6: one main action per page, and here it is Save under "Where POII opens". */}
                    <SubmitButton className="secondary">Connect AccessLobby</SubmitButton>
                  </div>
                </ActionForm>
              )}
            </div>
          ) : null}
          <div className="card stack" data-testid="signout-choices">
            <h2>Sign out</h2>
            <div className="row actions">
              <form action={signOutAction} className="bare">
                <button type="submit" className="secondary" data-testid="signout-this-app">This app only</button>
              </form>
              {status?.enabled ? (
                <ActionForm action={signOutAllAppsAction} aria-label="Sign out of all connected apps">
                  <SubmitButton className="secondary">All connected apps</SubmitButton>
                </ActionForm>
              ) : null}
              <ActionForm action={signOutEverywhereAction} aria-label="Sign out on every device">
                <SubmitButton className="danger">Every device</SubmitButton>
              </ActionForm>
            </div>
            <p className="hint">
              This app only: ends this POII session; AccessLobby stays signed in.
              {status?.enabled ? ' All connected apps: ends all your POII sessions (every device) and signs you out of AccessLobby in this browser, which tells the other connected apps.' : ''}
              {' '}Every device: ends all your POII sessions.
            </p>
          </div>
        </>
      )}
      <OpeningScreenForm settings={settings} />
    </section>
  );
}
