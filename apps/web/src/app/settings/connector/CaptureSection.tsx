import Link from 'next/link';
import type { ReactNode } from 'react';
import type { CaptureChatView, CaptureConnectionListItem, CaptureConnectionView, CaptureTool, ConnectorGrantView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { AiBadge } from '@/components/Badges';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, type Result } from '@/lib/api';
import {
  CAPTURE_TOOLS, captureHref, captureListState, CHATS_PER_PAGE, chatGaps, chatSummary, CONNECTIONS_PER_PAGE, connectionsOf,
  connectionSummary, grantsToAllow, stoppedBecause, TOOL_LISTS, waitingWords, type CaptureView,
} from '@/lib/connector-capture';
import { formatDay, formatTime } from '@/lib/format';
import {
  captureAiChoiceTerms, captureChatStateTerms, captureConnectionStateTerms, captureFidelityTerms, captureNeverSendReasonTerms, captureRefusedReasonTerms,
  captureToolTerms, captureWayTerms, codeTitle, labelOf,
} from '@/lib/labels';
import { linkOrigin } from '@/lib/link-origin';
import { allowSavingAction, keepAwayFromAiAction, setSavingAction, settleChatAction, stopSavingAction } from './capture-actions';
import { CaptureConnectForm } from './CaptureConnectForm';
import styles from './CaptureSection.module.css';

// Saving chats from connected tools (ADR-0026 §5) on the Assistants page: one section per tool (Claude Code, Claude,
// ChatGPT), each with what it saves, what POII leaves out and what the tool does not give POII, word for word; its
// connections with their state, their never-send choice for new chats and their saved chats; and the plain forms to
// connect, switch saving off and on, keep new chats away from AI, stop saving, and show a chat's newest messages now.
// Everything works without JavaScript. The API answers 404 on all of it while saving is off (POII_CAPTURE_ENABLED), and
// then this part says so and that the owner switches it on. The page reads its data (`readCapture`) in the same round as
// the connector's own, so the page stays within two rounds of calls (docs/quality/page-budgets.md).

type Connector = { grants: ConnectorGrantView[] | null } | null;

const TITLE = 'Saving chats from connected tools';
const connectionTone = { waiting: 'warn', saving: 'ok', stopped: 'danger' } as const;
const chatTone: Record<CaptureChatView['state'], string> = { saving: 'ok', ended: '', stopped: '', limit: 'warn', deleted: 'danger' };

export type CaptureData = { connections: Result<CaptureConnectionListItem[]>; older: Result<CaptureChatView[]> | null };

/** One call for every tool, its connections and their newest chats; a second, beside it, only for the older chats asked for. */
export async function readCapture(view: CaptureView): Promise<CaptureData> {
  const [connections, older] = await Promise.all([
    apiTry<CaptureConnectionListItem[]>(`/v1/captures/connections?limit=${CONNECTIONS_PER_PAGE}&offset=${view.connectionsFrom}`),
    view.chatsOf ? apiTry<CaptureChatView[]>(`/v1/captures/chats?connection=${view.chatsOf}&limit=${CHATS_PER_PAGE}&offset=${view.chatsFrom}`) : null,
  ]);
  return { connections, older };
}

/** `connector`: null while the connector is off; its connections (`grants`) null when they could not be loaded. */
export async function CaptureSection({ connector, view, data }: { connector: Connector; view: CaptureView; data: CaptureData }) {
  const { connections, older } = data;
  if (!connections.ok) {
    const state = captureListState(connections.problem);
    return (
      <section className={styles.section} aria-labelledby="capture-title" data-testid="capture">
        <h2 id="capture-title">{TITLE}</h2>
        {state === 'off' ? (
          <>
            <p className="notice" role="status" data-testid="capture-off">
              Saving chats from connected tools is off on this POII. Once the owner switches it on, Claude Code, Claude and ChatGPT can
              save the chats you have in them here while they happen, and this page says what each of them can and cannot save.
            </p>
            <p className="hint">
              The owner switches it on on the server, with the setting <span className="mono">POII_CAPTURE_ENABLED</span> (
              <span className="mono break">docs/api.md</span>, “Saving chats from connected tools”).
            </p>
          </>
        ) : state === 'not_allowed' ? (
          <p className="notice" role="status" data-testid="capture-not-allowed">
            Only the owner connects tools to save their chats. Ask the owner if a tool should save its chats in POII.
          </p>
        ) : (
          <ProblemNotice problem={connections.problem} title="The connected tools could not be loaded." />
        )}
      </section>
    );
  }

  const all = connections.data;
  const apiUrl = await linkOrigin();
  const liveHookIds = all.filter(c => c.way === 'hook' && !c.stoppedAt).map(c => c.id);
  const activeGrants = connector?.grants ? new Set(connector.grants.filter(g => g.state === 'active').map(g => g.id)) : null;
  return (
    <section className={styles.section} aria-labelledby="capture-title" data-testid="capture">
      <h2 id="capture-title">{TITLE}</h2>
      <p className="lede">
        Connect a tool you chat in, and POII saves your chats from it while they happen, as sources you can read and quote. Each tool
        says what it saves, and what it cannot.
      </p>
      <p className="hint">
        A saved chat is a source: everyone who can read this workspace can read it, and nothing in it confirms a record. Stopping a tool,
        or keeping its chats away from AI, takes nothing back from the tool itself.
      </p>
      {CAPTURE_TOOLS.map(tool => (
        <ToolCard
          key={tool}
          tool={tool}
          connections={connectionsOf(all, tool)}
          view={view}
          older={older}
          activeGrants={activeGrants}
          extra={
            tool === 'claude_code' ? (
              <CaptureConnectForm apiUrl={apiUrl} liveIds={liveHookIds} />
            ) : (
              <AllowSaving tool={tool} connector={connector} connections={all} />
            )
          }
        />
      ))}
      {view.connectionsFrom > 0 || all.length === CONNECTIONS_PER_PAGE ? (
        <nav aria-label="Pages of connected tools" className="row actions" data-testid="capture-connection-pages">
          {view.connectionsFrom > 0 ? <Link href={captureHref({ connectionsFrom: view.connectionsFrom - CONNECTIONS_PER_PAGE })}>Newer connections</Link> : null}
          {all.length === CONNECTIONS_PER_PAGE ? <Link href={captureHref({ connectionsFrom: view.connectionsFrom + CONNECTIONS_PER_PAGE })}>Older connections</Link> : null}
        </nav>
      ) : null}
    </section>
  );
}

function ToolCard({ tool, connections, view, older, activeGrants, extra }: {
  tool: CaptureTool;
  connections: CaptureConnectionListItem[];
  view: CaptureView;
  older: Result<CaptureChatView[]> | null;
  activeGrants: ReadonlySet<string> | null;
  extra: ReactNode;
}) {
  const lists = TOOL_LISTS[tool];
  const name = labelOf(captureToolTerms, tool);
  const way = tool === 'claude_code' ? 'hook' : 'connector';
  const fidelity = tool === 'claude_code' ? 'exact' : 'retold';
  return (
    <div className="card" data-testid={`capture-tool-${tool}`} data-code={tool}>
      <h3 id={`capture-${tool}-title`}>{name}</h3>
      <p>{lists.says}</p>
      <div className="row tags">
        <span className="tag" data-code={way} title={codeTitle(captureWayTerms, way)}>{labelOf(captureWayTerms, way)}</span>
        <span className={`tag ${fidelity === 'exact' ? 'ok' : 'warn'}`} data-code={fidelity} title={codeTitle(captureFidelityTerms, fidelity)}>
          {labelOf(captureFidelityTerms, fidelity)}
        </span>
      </div>
      <dl className={styles.lists} data-testid="capture-lists">
        <dt>Saves</dt>
        <dd data-testid="capture-saves">{lists.saves}</dd>
        <dt>POII leaves out</dt>
        <dd data-testid="capture-left-out">{lists.leftOut}</dd>
        <dt>{lists.notGivenBy}</dt>
        <dd data-testid="capture-not-given">{lists.notGiven}</dd>
        {lists.also ? (
          <>
            <dt>Also</dt>
            <dd data-testid="capture-also">{lists.also}</dd>
          </>
        ) : null}
      </dl>
      {connections.length === 0 ? (
        <p className="hint" data-testid="capture-none">Not connected yet.</p>
      ) : (
        <ul className={styles.connections} aria-label={`${name}: connections`}>
          {connections.map(c => (
            <ConnectionItem key={c.id} connection={c} view={view} older={view.chatsOf === c.id ? older : null} activeGrants={activeGrants} />
          ))}
        </ul>
      )}
      <h4>{tool === 'claude_code' ? 'Connect Claude Code' : `Allow ${name} to save chats`}</h4>
      {extra}
    </div>
  );
}

function ConnectionItem({ connection: c, view, older, activeGrants }: {
  connection: CaptureConnectionListItem;
  view: CaptureView;
  /** The page of its chats that was asked for; null shows its newest ones. */
  older: Result<CaptureChatView[]> | null;
  activeGrants: ReadonlySet<string> | null;
}) {
  const name = c.assistantDisplayName || labelOf(captureToolTerms, c.tool);
  const ai = String(c.aiAllowed) as 'true' | 'false';
  const because = stoppedBecause(c, activeGrants);
  const chats: Result<CaptureChatView[]> = older ?? { ok: true, data: c.recentChats };
  const from = older ? view.chatsFrom : 0;
  const more = chats.ok && from + chats.data.length < c.chats;
  return (
    <li data-testid="capture-connection" data-connection-id={c.id} data-state={c.state} data-tool={c.tool}>
      <h4 className={styles.connectionName}>{name}</h4>
      <div className="row tags">
        <span className={`tag ${connectionTone[c.state]}`} data-code={c.state} title={codeTitle(captureConnectionStateTerms, c.state)}>
          {labelOf(captureConnectionStateTerms, c.state)}
        </span>
      </div>
      <p className="hint">
        Connected {formatTime(c.createdAt)}
        {c.stoppedAt ? `; stopped ${formatTime(c.stoppedAt)}` : ''}
        {c.token && !c.stoppedAt ? `; its capture token expires on ${formatDay(c.token.expiresAt)}` : ''}.
      </p>
      {because ? <p data-testid="capture-stopped-because">{because}</p> : null}
      <p data-testid="capture-connection-summary">
        {connectionSummary(c, formatTime)}
      </p>
      <p>
        New chats:{' '}
        <strong data-testid="capture-ai-choice" data-code={ai} title={codeTitle(captureAiChoiceTerms, ai)}>
          {labelOf(captureAiChoiceTerms, ai)}
        </strong>
      </p>
      {c.stoppedAt ? null : (
        <>
          <div className={styles.controls}>
            <ActionForm action={setSavingAction} aria-label={`${c.saving ? 'Switch saving off' : 'Switch saving on'}: ${name}`} testId="capture-saving-form">
              <input type="hidden" name="connectionId" value={c.id} />
              <input type="hidden" name="saving" value={c.saving ? 'off' : 'on'} />
              <SubmitButton className="secondary">{c.saving ? 'Switch saving off' : 'Switch saving on'}</SubmitButton>
            </ActionForm>
            {c.aiAllowed ? (
              <ActionForm action={keepAwayFromAiAction} aria-label={`Keep new chats away from AI: ${name}`} testId="capture-ai-form">
                <input type="hidden" name="connectionId" value={c.id} />
                <SubmitButton className="secondary">{captureAiChoiceTerms.false.label}</SubmitButton>
              </ActionForm>
            ) : null}
          </div>
          <details data-testid="capture-stop">
            <summary className="fold">Stop saving…</summary>
            <p className="hint">
              {c.way === 'hook'
                ? 'The capture token stops working at once, and Claude Code’s next message is refused. What was saved stays. This cannot be undone: to save again, connect Claude Code again and use the new token.'
                : `${name} stops saving at once; it can still read POII and suggest records as before. What was saved stays. To save again, allow saving again.`}
            </p>
            <ActionForm action={stopSavingAction} aria-label={`Stop saving: ${name}`} testId="capture-stop-form">
              <input type="hidden" name="connectionId" value={c.id} />
              <SubmitButton className="danger">Stop saving</SubmitButton>
            </ActionForm>
          </details>
        </>
      )}
      <h5>Saved chats</h5>
      {!chats.ok ? (
        <ProblemNotice problem={chats.problem} title="The saved chats could not be loaded." />
      ) : chats.data.length === 0 ? (
        <p className="hint" data-testid="capture-no-chats">{from > 0 ? 'No more saved chats.' : 'None yet.'}</p>
      ) : (
        <ul className={styles.chats} aria-label={`Chats saved through ${name}`}>
          {chats.data.map(chat => <ChatItem key={chat.id} chat={chat} />)}
        </ul>
      )}
      {older || more ? (
        <p className="row actions" data-testid="capture-chat-pages">
          {older ? <Link href={captureHref({ connectionsFrom: view.connectionsFrom })}>Newest chats only</Link> : null}
          {more ? (
            <Link href={captureHref({ connectionsFrom: view.connectionsFrom, chatsOf: c.id, chatsFrom: older ? from + CHATS_PER_PAGE : 0 })}>
              {older ? 'Older chats' : `All ${c.chats} saved chats`}
            </Link>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

function ChatItem({ chat }: { chat: CaptureChatView }) {
  const title = chat.title ?? 'A saved chat';
  const waiting = chat.state === 'deleted' ? null : waitingWords(chat, formatTime);
  const gaps = chatGaps(chat);
  return (
    <li data-testid="capture-chat" data-chat-id={chat.id} data-state={chat.state}>
      <div className={styles.chatTitle}>
        {chat.sourceId && chat.state !== 'deleted' ? <Link href={`/sources/${chat.sourceId}/read`}>{title}</Link> : title}
      </div>
      <div className="row tags">
        <span className={`tag ${chatTone[chat.state]}`.trim()} data-code={chat.state} title={codeTitle(captureChatStateTerms, chat.state)}>
          {labelOf(captureChatStateTerms, chat.state)}
        </span>
        <span className="tag" data-code={chat.fidelity} title={codeTitle(captureFidelityTerms, chat.fidelity)}>{labelOf(captureFidelityTerms, chat.fidelity)}</span>
        {chat.aiAllowed === null ? null : <AiBadge allowed={chat.aiAllowed} />}
      </div>
      <p data-testid="capture-chat-summary">{chatSummary(chat, formatTime)}</p>
      {chat.neverSendReason ? (
        <p className="hint" data-testid="capture-never-send-reason" data-code={chat.neverSendReason} title={codeTitle(captureNeverSendReasonTerms, chat.neverSendReason)}>
          {labelOf(captureNeverSendReasonTerms, chat.neverSendReason)}
        </p>
      ) : null}
      {gaps.length ? (
        <ul className="compact" data-testid="capture-gaps" aria-label="Gaps in this chat">
          {gaps.map(gap => (
            <li key={gap.code ?? 'prompts'} data-code={gap.code ?? 'prompt_without_answer'} title={gap.code ? codeTitle(captureRefusedReasonTerms, gap.code) : undefined}>
              {gap.words ?? `${labelOf(captureRefusedReasonTerms, gap.code)} (${gap.count})`}
            </li>
          ))}
        </ul>
      ) : null}
      {chat.state === 'deleted' ? <p data-testid="capture-chat-deleted">You deleted this chat in POII. Its new messages are not saved.</p> : null}
      {chat.state === 'limit' ? <p>POII stopped saving this chat at its limit.</p> : null}
      {waiting ? (
        <>
          <p data-testid="capture-waiting">{waiting}</p>
          <ActionForm action={settleChatAction} aria-label={`Show the newest messages now: ${title}`} testId="capture-settle-form">
            <input type="hidden" name="chatId" value={chat.id} />
            <SubmitButton className="secondary">Show the newest messages now</SubmitButton>
          </ActionForm>
        </>
      ) : null}
      <details>
        <summary className="fold">Technical details</summary>
        <dl className="pairs">
          <dt>Chat key</dt>
          <dd className="mono">{chat.chat}</dd>
          <dt>Saved chat</dt>
          <dd className="mono">{chat.id}</dd>
          {chat.sourceId ? (
            <>
              <dt>Source</dt>
              <dd className="mono">{chat.sourceId}</dd>
            </>
          ) : null}
        </dl>
      </details>
    </li>
  );
}

/** "Allow saving" for Claude or ChatGPT (§5): an existing, active connector connection of that assistant starts saving. */
function AllowSaving({ tool, connector, connections }: { tool: 'claude' | 'chatgpt'; connector: Connector; connections: CaptureConnectionView[] }) {
  const name = labelOf(captureToolTerms, tool);
  if (!connector) {
    return (
      <p className="hint" data-testid={`capture-needs-connector-${tool}`}>
        {name} saves through the connector, which is off on this POII. Once the owner switches the connector on and {name} is connected
        to it, you can allow it to save chats here.
      </p>
    );
  }
  if (!connector.grants) {
    return <p className="hint">The connector’s connections could not be loaded, so none can be allowed to save now.</p>;
  }
  const grants = grantsToAllow(connector.grants, connections);
  if (grants.length === 0) {
    return (
      <p className="hint" data-testid={`capture-no-grant-${tool}`}>
        No connection can be allowed to save yet. Connect {name} first, as “How an assistant connects” says above; then allow it to save
        here.
      </p>
    );
  }
  return (
    <ActionForm action={allowSavingAction} aria-label={`Allow ${name} to save chats`} testId={`capture-allow-${tool}`}>
      <input type="hidden" name="tool" value={tool} />
      <label htmlFor={`capture-grant-${tool}`}>The connection {name} made</label>
      <select id={`capture-grant-${tool}`} name="grant" required defaultValue="">
        <option value="" disabled>Choose a connection</option>
        {grants.map(grant => (
          <option key={grant.id} value={grant.id}>
            {grant.assistantDisplayName}, connected {formatTime(grant.createdAt)}
          </option>
        ))}
      </select>
      <fieldset>
        <legend>Chats from {name} and AI</legend>
        {(['false', 'true'] as const).map(code => (
          <label className="check" key={code}>
            <input type="radio" name="aiAllowed" value={code} required data-code={code} /> <span>{captureAiChoiceTerms[code].label}</span>
          </label>
        ))}
        <p className="hint">Choose one; nothing is chosen for you. {name} can only ask POII to keep a chat away from AI, never to allow it.</p>
      </fieldset>
      <p className="hint">Everyone who can read this workspace can read the chats it saves, like any source.</p>
      <div className="row actions">
        <SubmitButton>Allow saving</SubmitButton>
      </div>
    </ActionForm>
  );
}
