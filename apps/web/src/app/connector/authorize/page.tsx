import type { Metadata } from 'next';
import type { ConnectorAuthorizationView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { decideConnectorAction } from './actions';

// The connector's consent page (ADR-0015 §13). PLACEHOLDER: the smallest plain page that lets the flow work, until the
// Design session draws this screen. An assistant (claude.ai, ChatGPT) sends the browser to POII's authorisation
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
      <p className="hint">Placeholder page: its design is still to come.</p>
      <p className="lede" data-testid="connector-client">
        <strong>{client.name}</strong> asks to use POII on your behalf, as “{client.name}, through the connector”. It can never
        confirm, reject or delete anything.
      </p>
      <ul data-testid="connector-scopes">
        {scopes.map(scope => (
          <li key={scope}>{SCOPE_TEXT[scope]}</li>
        ))}
      </ul>
      <p className="hint">
        {staysConnected ? 'It stays connected until you revoke it. ' : 'It stays connected for a short while. '}
        {alreadyConnected ? 'It is connected already; allowing again keeps that connection. ' : ''}
        After you choose, you go back to {client.redirectHost}.
      </p>
      {canConnect ? null : <p className="notice">Only the owner can connect an assistant. You can deny the request.</p>}
      <ActionForm action={decideConnectorAction} aria-label="Allow or deny the assistant" testId="connector-decision">
        <input type="hidden" name="oauthQuery" value={oauthQuery} />
        {canConnect ? <SubmitButton name="decision" value="allow">Allow</SubmitButton> : null}{' '}
        <SubmitButton name="decision" value="deny" className="secondary">Deny</SubmitButton>
      </ActionForm>
    </section>
  );
}
