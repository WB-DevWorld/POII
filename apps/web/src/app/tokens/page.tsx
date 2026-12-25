import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import type { TokenView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Icon } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { SettingsCrumb } from '@/components/SettingsCrumb';
import { apiTry } from '@/lib/api';
import { codeTitle, labelOf, tokenStatusTerms } from '@/lib/labels';
import { SESSION_COOKIE } from '@/lib/session';
import f from '../settings/family.module.css';
import { signOutEverywhereAction } from '../signin/actions';
import { revokeTokenAction } from './actions';
import { CreateTokenForm } from './CreateTokenForm';

export const metadata: Metadata = { title: 'Tokens' };
export const dynamic = 'force-dynamic';

const when = (iso: string | null, none = '—') => (iso ? new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : none);

export default async function TokensPage() {
  const [tokens, store] = await Promise.all([apiTry<TokenView[]>('/v1/tokens'), cookies()]);
  const signedIn = store.has(SESSION_COOKIE);
  return (
    <section>
      <SettingsCrumb />
      <h1>Tokens</h1>
      <p className="lede" data-testid="page-purpose">
        A token is a key that lets an AI agent or a script read POII (through the API or the MCP server) and, if you allow it,
        add sources and records. Everything a token adds is saved awaiting review until you confirm it. Revoking a token stops
        it from its next request on.
      </p>
      {/* One above the other: side by side, the token list had half the width and its names broke letter by letter
          (staging walk-through, 1 Dec 2026). */}
      <CreateTokenForm />
      <div className="card" data-testid="your-tokens">
          <h2>Your tokens</h2>
          {!tokens.ok ? (
            <ProblemNotice problem={tokens.problem} />
          ) : tokens.data.length === 0 ? (
            <p className="hint">No tokens yet. Create one above when an agent or a script should read POII.</p>
          ) : (
            // Rows, not a table (owner decision 16): a row leads with the token's name, then what it may do and when it
            // expires and was last used, its state as a tag at the right; "Revoke…" and "Technical details" fold under it.
            <ul className={r.rows} data-testid="token-list">
              {tokens.data.map(token => (
                <li key={token.id} className={r.row} data-token-status={token.status}>
                  <div className={r.head}>
                    <span className={r.tile}><Icon name="tokens" /></span>
                    <div className={r.text}>
                      <p className={r.title} data-testid="token-name">{token.name}</p>
                      <p className={r.meta}>
                        <span data-code={token.scopes.join(' ')} data-testid="token-allowed">{token.scopes.includes('propose') ? 'read, and add records for review' : 'read only'}</span>
                        {token.expiresAt ? <>{' · '}expires <span data-testid="token-expires">{when(token.expiresAt)}</span></> : null}
                        {' · '}last used <span data-testid="token-last-used">{when(token.lastUsedAt, 'not yet')}</span>
                      </p>
                    </div>
                    <p className={`${r.tags} ${f.tags}`}>
                      <span className={`tag ${token.status === 'active' ? 'ok' : token.status === 'revoked' ? 'danger' : 'warn'}`} data-code={token.status} title={codeTitle(tokenStatusTerms, token.status)}>
                        {labelOf(tokenStatusTerms, token.status)}
                      </span>
                    </p>
                  </div>
                  <div className={`${f.folds} ${f.pastTile}`}>
                    {token.status === 'active' ? (
                      // A quiet fold first, like "Remove…" on People: the red button is for the confirming step only.
                      <details data-testid="token-revoke">
                        <summary className="fold">Revoke…</summary>
                        <p className="hint">The agent or script using it is stopped from its next request on.</p>
                        <ActionForm action={revokeTokenAction} aria-label={`Revoke ${token.name}`}>
                          <input type="hidden" name="tokenId" value={token.id} />
                          <SubmitButton className="danger">Revoke</SubmitButton>
                        </ActionForm>
                      </details>
                    ) : null}
                    {/* ADR-0023 §6: how the secret starts and the codes, closed until opened. Never the token's id (#276). */}
                    <details data-testid="technical-fold">
                      <summary className="fold">Technical details</summary>
                      <dl className="pairs mono">
                        <dt>starts with</dt>
                        <dd>{token.secretPrefix}…</dd>
                        <dt>scopes</dt>
                        <dd>{token.scopes.join(' ')}</dd>
                        <dt>status</dt>
                        <dd>{token.status}</dd>
                      </dl>
                    </details>
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>
      {signedIn ? (
        <div className="card danger-zone">
          {/* ADR-0014: one name for one action. The same words as under "Sign out" on Account. */}
          <h2>Sign out</h2>
          <p className="hint">Every device: ends all your POII sessions, in every browser and on every device at once. Tokens are not affected; revoke them above.</p>
          <ActionForm action={signOutEverywhereAction} aria-label="Sign out on every device">
            <SubmitButton className="danger">Every device</SubmitButton>
          </ActionForm>
        </div>
      ) : null}
    </section>
  );
}
