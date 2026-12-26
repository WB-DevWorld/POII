import type { Metadata } from 'next';
import type { ConnectorClientView, ConnectorGrantView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { Icon } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import f from '../family.module.css';
import { SettingsCrumb } from '@/components/SettingsCrumb';
import { apiTry } from '@/lib/api';
import { captureView } from '@/lib/connector-capture';
import { activeConnections, listState, orderClients, orderGrants } from '@/lib/connector-clients';
import { formatDay, formatTime } from '@/lib/format';
import { codeTitle, connectorGrantStateTerms, connectorRegisteredByTerms, connectorScopeTerms, labelOf } from '@/lib/labels';
import { linkOrigin } from '@/lib/link-origin';
import { disableClientAction, revokeConnectionAction } from './actions';
import { CaptureSection, readCapture } from './CaptureSection';
import { RegisterForm } from './RegisterForm';

// Assistants: the connector's clients and connections (ADR-0015 §13), laid out as the New look's connections drawing
// (owner decision 17, 15 Dec 2026): rows in a card, each a tile, the assistant's name in bold and a small line that says
// what it is and what it may save, its state as a tag, and its folds under it. An assistant such as claude.ai or
// ChatGPT reaches POII as a remote MCP server: the owner registers it here with its callback URL (RegisterForm,
// actions.ts), enters the client ID it gets in the assistant, and allows it on the consent page
// (app/connector/authorize) when it connects. Here the owner also disables an assistant (every connection it has
// stops) or revokes one connection. The API decides who may (`manage_connectors`, the owner) and answers 404 on all of
// it while the connector is off: the page then says so instead, and someone without the capability gets a plain
// sentence, not an error. Under it, CaptureSection (ADR-0026 §5) shows
// the tools that save their chats here, the hook (Claude Code) among them, and what each saved.

export const metadata: Metadata = { title: 'Assistants' };
export const dynamic = 'force-dynamic';

/** Where the owner's checklist to switch the connector on lives (the repository is public). */
const RUNBOOK = 'docs/runbooks/staging-deploy.md';

export default async function AssistantsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const view = captureView(await searchParams);
  const [clients, grants, capture] = await Promise.all([
    apiTry<ConnectorClientView[]>('/v1/connector/clients'),
    apiTry<ConnectorGrantView[]>('/v1/connector/grants'),
    readCapture(view),
  ]);
  const refused = !clients.ok ? listState(clients.problem) : !grants.ok ? listState(grants.problem) : null;

  if (refused === 'off') {
    return (
      <section>
        <SettingsCrumb />
        <h1>Assistants</h1>
        <p className="notice" role="status" data-testid="connector-off">
          The connector is off on this POII, so no assistant can connect to it. Once the owner switches it on, an assistant such as
          claude.ai or ChatGPT can read POII and suggest records here, after a person allows it.
        </p>
        {/* ADR-0014: words for people; the checklist's place in the repository is for the owner and agents, folded. */}
        <p className="hint">The owner switches it on in the server settings, together with POII’s own sign-in.</p>
        <details data-testid="technical-details">
          <summary className="fold">Technical details</summary>
          <dl className="pairs mono">
            <dt>checklist</dt>
            <dd>{RUNBOOK}, “The connector”</dd>
          </dl>
        </details>
        <CaptureSection connector={null} view={view} data={capture} />
      </section>
    );
  }
  if (refused === 'not_allowed') {
    return (
      <section>
        <SettingsCrumb />
        <h1>Assistants</h1>
        <p className="notice" role="status" data-testid="connector-not-allowed">
          Only the owner registers assistants and allows them to connect. Ask the owner if an assistant should connect to POII.
        </p>
      </section>
    );
  }

  const connectorAddress = `${await linkOrigin()}/v1/mcp`;
  const enabledIds = clients.ok ? clients.data.filter(c => !c.disabled).map(c => c.clientId) : null;
  const connectedCount = grants.ok ? activeConnections(grants.data) : new Map<string, number>();
  return (
    <section>
      <SettingsCrumb />
      <h1>Assistants</h1>
      <p className="lede" data-testid="page-purpose">
        An assistant such as claude.ai or ChatGPT can read POII and suggest records through the connector, once you register it
        here and allow it. It never confirms, rejects or deletes anything: its suggestions wait for review like any other.
      </p>
      <div className="card" data-testid="connector-steps">
        <h2>How an assistant connects</h2>
        <ol className="compact">
          <li>Register it below with the callback URL it uses. You get its client ID; later it is under the assistant’s “Technical details”.</li>
          <li>
            In the assistant, add a custom connector with the connector address{' '}
            <span className="mono break" data-testid="connector-address">{connectorAddress}</span> and the client ID.
          </li>
          <li>Connect from the assistant. POII asks you to sign in and to allow it; it is then listed under Connections.</li>
        </ol>
        <p className="hint">
          The address works once the server routes the connector’s paths to POII, as the owner’s checklist sets it up.
        </p>
      </div>

      <RegisterForm enabledIds={enabledIds} />

      <div className="card" data-testid="connector-clients">
        <h2 id="connector-clients-title">Registered assistants</h2>
        {!clients.ok ? (
          <ProblemNotice problem={clients.problem} title="The registered assistants could not be loaded." />
        ) : clients.data.length === 0 ? (
          <p className="hint">None yet. Register one above.</p>
        ) : (
          <ul className={r.rows} aria-labelledby="connector-clients-title" data-testid="connector-client-list">
            {orderClients(clients.data).map(client => {
              const connected = connectedCount.get(client.clientId) ?? 0;
              return (
                <li key={client.clientId} className={r.row} data-client-id={client.clientId} data-disabled={client.disabled ? '' : undefined}>
                  <div className={`${r.head} ${f.top}`}>
                    <span className={r.tile}><Icon name="connector" /></span>
                    <div className={r.text}>
                      <p className={r.title} data-testid="client-name">{client.name}</p>
                      <p className={r.meta}>
                        Connector ·{' '}
                        <span data-code={client.registeredBy} title={codeTitle(connectorRegisteredByTerms, client.registeredBy)}>
                          {labelOf(connectorRegisteredByTerms, client.registeredBy)}
                        </span>
                        {client.createdAt ? ` ${formatDay(client.createdAt)}` : ''} · {client.confidential ? 'With a client secret' : 'No client secret'}
                      </p>
                      <p className={r.meta} data-testid="client-connected">
                        {client.disabled ? 'Not connected' : connected === 0 ? 'Not connected yet' : connected === 1 ? 'One connection' : `${connected} connections`}
                      </p>
                      <p className={r.meta}>
                        {client.redirectUris.map((uri, i) => (
                          <span key={uri}>
                            {i ? ' · ' : ''}
                            <span className={r.code}>{uri}</span>
                          </span>
                        ))}
                      </p>
                    </div>
                    {client.disabled ? (
                      <p className={`${r.tags} ${f.tags}`}>
                        <span className="tag danger" data-code="disabled">Disabled</span>
                      </p>
                    ) : null}
                  </div>
                  <div className={`${f.folds} ${f.pastTile}`}>
                    {client.disabled ? null : (
                      <details data-testid="client-disable">
                        <summary className="fold">Disable…</summary>
                        <p className="hint">
                          {client.name} can no longer connect,{' '}
                          {connected === 0 ? 'and it has no connection now.' : `and its ${connected === 1 ? 'connection stops' : `${connected} connections stop`} on the next request.`}{' '}
                          What it saved or suggested stays. This cannot be undone: to use it again, register it again.
                        </p>
                        <ActionForm action={disableClientAction} aria-label={`Disable ${client.name}`}>
                          <input type="hidden" name="clientId" value={client.clientId} />
                          <SubmitButton className="danger">Disable {client.name}</SubmitButton>
                        </ActionForm>
                      </details>
                    )}
                    {/* ADR-0023 §6: the client ID and the code, closed until opened. The ID is not a secret. */}
                    <details data-testid="technical-fold">
                      <summary className="fold">Technical details</summary>
                      <dl className="pairs mono">
                        <dt>Client ID</dt>
                        <dd>{client.clientId}</dd>
                        <dt>registeredBy</dt>
                        <dd>{client.registeredBy}</dd>
                      </dl>
                    </details>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="card" data-testid="connector-connections">
        <h2 id="connector-connections-title">Connections</h2>
        {!grants.ok ? (
          <ProblemNotice problem={grants.problem} title="The connections could not be loaded." />
        ) : grants.data.length === 0 ? (
          <p className="hint">None yet. A connection is made when you allow an assistant that connects from its side.</p>
        ) : (
          <ul className={r.rows} aria-labelledby="connector-connections-title" data-testid="connector-connection-list">
            {orderGrants(grants.data).map(grant => (
              <li key={grant.id} className={r.row} data-connection-id={grant.id} data-state={grant.state}>
                <div className={`${r.head} ${f.top}`}>
                  <span className={r.tile}><Icon name="connector" /></span>
                  <div className={r.text}>
                    <p className={r.title}>{grant.assistantDisplayName}</p>
                    {/* What it may save (ADR-0023 §9 item 5): its scopes, each by its one label. */}
                    <p className={r.meta} data-testid="connection-may">
                      May:{' '}
                      {grant.scopes.map((scope, i) => (
                        <span key={scope}>
                          {i ? ', ' : ''}
                          <span data-code={scope} title={codeTitle(connectorScopeTerms, scope)}>{labelOf(connectorScopeTerms, scope)}</span>
                        </span>
                      ))}
                    </p>
                    <p className={r.meta}>
                      connected {formatTime(grant.createdAt)} · last used {grant.lastUsedAt ? formatTime(grant.lastUsedAt) : 'not yet'}
                    </p>
                  </div>
                  <p className={`${r.tags} ${f.tags}`}>
                    <span className={`tag ${grant.state === 'active' ? 'ok' : 'danger'}`} data-code={grant.state} title={codeTitle(connectorGrantStateTerms, grant.state)}>
                      {labelOf(connectorGrantStateTerms, grant.state)}
                      {grant.state === 'revoked' && grant.revokedAt ? ` ${formatDay(grant.revokedAt)}` : ''}
                    </span>
                  </p>
                </div>
                {grant.state === 'active' ? (
                  <div className={`${f.folds} ${f.pastTile}`}>
                    <details data-testid="connection-revoke">
                      <summary className="fold">Revoke…</summary>
                      <p className="hint">
                        {grant.assistantDisplayName} stops on its next request. What it saved or suggested stays. To use it again,
                        connect it again from the assistant.
                      </p>
                      <ActionForm action={revokeConnectionAction} aria-label={`Revoke ${grant.assistantDisplayName}`}>
                        <input type="hidden" name="connectionId" value={grant.id} />
                        <SubmitButton className="danger">Revoke</SubmitButton>
                      </ActionForm>
                    </details>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <CaptureSection connector={{ grants: grants.ok ? grants.data : null }} view={view} data={capture} />
    </section>
  );
}
