import type { Metadata } from 'next';
import type { ConnectorAuthorizationView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Icon, type IconName } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { apiTry } from '@/lib/api';
import { codeTitle, connectorScopeTerms, labelOf } from '@/lib/labels';
import { decideConnectorAction } from './actions';
import a from './authorize.module.css';

// The connector's consent page (ADR-0015 §13), laid out as the New look's connections drawing (owner decision 17,
// 15 Dec 2026): a card with the assistant's tile and name, one row for each thing it asks to do, by the glossary's one
// label and what it means, whether it stays connected, then Allow and Deny. An assistant (claude.ai, ChatGPT) sends the browser to POII's authorisation
// endpoint, which sends it here with the signed request in the query string. Someone not signed in is first sent to
// the sign-in page by the proxy, and comes back here after. The API checks the request's signature and says who may
// connect; this page shows what the assistant asks for, and passes Allow or Deny on (actions.ts).
// Known gap for the design: with JavaScript off, the return to the assistant after a choice is a redirect to another
// site, which the page's Content-Security-Policy (form-action 'self') does not let a plain form post follow.

export const metadata: Metadata = {
  title: 'Connect an assistant',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;

/** The signed authorisation request as the authorisation endpoint wrote it (Better Auth checks it in canonical order). */
function signedRequest(search: Search): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) for (const one of [value ?? []].flat()) query.append(key, one);
  return query.toString();
}

/** Each thing an assistant may ask to do: a picture beside its label (decoration; the label names it). */
const SCOPE_ICON: Record<ConnectorAuthorizationView['scopes'][number], IconName> = { read: 'document', propose: 'import' };

const SCOPE_TEXT: Record<ConnectorAuthorizationView['scopes'][number], string> = {
  read: 'Read your confirmed picture, search, records, quoted passages and context packs made for an AI. Material marked never to send to an AI stays withheld.',
  propose: 'Save text you give it as a new source, and suggest decisions, facts, requirements and questions that quote an exact passage. Its suggestions wait for review by a person who can confirm them: it can never confirm them itself, and it cannot quote material marked never to send to an AI.',
};

export default async function ConnectorAuthorizePage({ searchParams }: { searchParams: Promise<Search> }) {
  const search = await searchParams;
  const oauthQuery = signedRequest(search);
  if (!search.sig) {
    return (
      <section>
        <h1>Connect an assistant</h1>
        <p className="lede">An assistant that connects to POII opens this page itself. Start connecting from the assistant.</p>
      </section>
    );
  }
  const view = await apiTry<ConnectorAuthorizationView>(`/v1/connector/authorization?oauthQuery=${encodeURIComponent(oauthQuery)}`);
  if (!view.ok) {
    return (
      <section>
        <h1>Connect an assistant</h1>
        <ProblemNotice problem={view.problem} title="This connection request cannot be shown." />
      </section>
    );
  }
  const { client, scopes, staysConnected, canConnect, alreadyConnected } = view.data;
  return (
    <section>
      <h1>Connect {client.name}?</h1>
      <p className="lede" data-testid="connector-client">
        <strong>{client.name}</strong> asks to use POII on your behalf, as “{client.name}, through the connector”. It can never
        confirm, reject or delete anything.
      </p>
      <div className={`card ${a.request}`} data-testid="connector-request">
        <div className={r.head}>
          <span className={r.tile}><Icon name="connector" /></span>
          <div className={r.text}>
            <p className={r.title}>{client.name}</p>
            <p className={r.meta}>Connector · after you choose, you go back to {client.redirectHost}</p>
          </div>
        </div>
        <ul className={`${r.rows} ${a.scopes}`} aria-label="What it asks for" data-testid="connector-scopes">
          {scopes.map(scope => (
            <li key={scope} className={r.row} data-code={scope} title={codeTitle(connectorScopeTerms, scope)}>
              <div className={r.head}>
                <span className={`${r.tile} ${a.quiet}`}><Icon name={SCOPE_ICON[scope]} /></span>
                <div className={r.text}>
                  <p className={r.title}>{labelOf(connectorScopeTerms, scope)}</p>
                  <p className={r.meta}>{SCOPE_TEXT[scope]}</p>
                </div>
              </div>
            </li>
          ))}
        </ul>
        <p className="hint">
          {staysConnected ? 'It stays connected until you revoke it. ' : 'It stays connected for a short while. '}
          {alreadyConnected ? 'It is connected already; allowing again keeps that connection.' : ''}
        </p>
        {canConnect ? null : <p className="notice">Only the owner can connect an assistant. You can deny the request.</p>}
        <ActionForm action={decideConnectorAction} aria-label="Allow or deny the assistant" testId="connector-decision">
          <input type="hidden" name="oauthQuery" value={oauthQuery} />
          <p className={a.choices}>
            {canConnect ? <SubmitButton name="decision" value="allow">Allow</SubmitButton> : null}
            <SubmitButton name="decision" value="deny" className="secondary">Deny</SubmitButton>
          </p>
        </ActionForm>
      </div>
    </section>
  );
}
