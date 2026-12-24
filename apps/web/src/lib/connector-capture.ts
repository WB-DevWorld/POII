// Saving chats from connected tools, on the Assistants page (/settings/connector, ADR-0026 §5): each tool's words, the
// checks of the connect forms, the text to paste into Claude Code, and the page's words for the API's refusals. Pure, so
// it is unit tested (test/connector-capture.test.ts). The API decides everything that matters (who may, which
// connection, what a capture token reaches): apps/api/src/modules/connector/capture.service.ts. Named connector-* so
// that it is gated with the page (risk-classes.json, identity), since it builds the text that carries the capture token.
import type { CaptureChatView, CaptureConnectionView, CaptureTool, ConnectorGrantView } from '@poii/contracts';
import type { Problem } from './api';

/** The tools, in the order ADR-0026 §1 builds them and the page shows them. */
export const CAPTURE_TOOLS: readonly CaptureTool[] = ['claude_code', 'claude', 'chatgpt'];

/**
 * ADR-0026 §5, word for word: what each tool saves, what POII leaves out, and what the tool does not give POII. The two
 * last stay apart, so the person knows which could change. `also`: what §5 adds for ChatGPT.
 */
export type ToolLists = { says: string; saves: string; leftOut: string; notGivenBy: string; notGiven: string; also?: string };

const retold = (name: string): Omit<ToolLists, 'says'> => ({
  saves: `what ${name} writes into POII’s save tool when you ask it to save this chat: its copy of your messages and its answers, with a title. Ask again later to add newer messages, or ask it to keep saving.`,
  leftOut: `nothing ${name} sends, except text over the size limits, which is marked.`,
  notGivenBy: `${name} does not give POII`,
  notGiven: `the chat itself. Every word is ${name}’s retelling, and POII cannot check it against what was said. No times per message. No pictures, files or artifacts unless ${name} writes them out. Nothing unless you ask, and ${name} can forget to keep saving. A very long chat may need several saves.`,
});

export const TOOL_LISTS: Record<CaptureTool, ToolLists> = {
  claude_code: {
    says: 'Claude Code on your own computer saves through POII’s hook, word for word: each prompt when you send it, each final answer when the turn ends.',
    saves: 'each prompt you type, as you sent it, with pasted text; Claude’s final answer to each prompt; when each reached the hook; the session and the project folder’s name.',
    leftOut: 'tool calls and their output, including file contents; Claude’s thinking and its notes between tool calls; subagents; summaries made when a session is compacted; any line that looks like a password, key or token (it is replaced by a note saying a line was withheld).',
    notGivenBy: 'Claude Code does not give POII',
    notGiven: 'pictures and files in a prompt; an answer you interrupted; sessions in Claude Code on the web; projects without the opt-in file; anything while POII could not be reached, unless the end-of-session check finds it.',
  },
  claude: {
    says: 'Claude on the web, the desktop app or a phone saves through the connector, when you ask it to: what it saves is Claude’s retelling of the chat.',
    ...retold('Claude'),
  },
  chatgpt: {
    says: 'ChatGPT on the web saves through the connector, when you ask it to: what it saves is ChatGPT’s retelling of the chat.',
    ...retold('ChatGPT'),
    also: 'ChatGPT asks you to confirm each save unless you let it remember for this chat; it works on ChatGPT on the web, on the plans where ChatGPT allows custom connectors that write; deep research cannot save.',
  },
};

/** The never-send choice for new chats (§6): the form preselects neither and requires one. Codes: `aiAllowed`. */
export const AI_CHOICES = ['false', 'true'] as const;
export type AiChoice = (typeof AI_CHOICES)[number];

/** How long a capture token lasts (§9: within 366 days, as owner tokens; the API's own default is 90). */
export const TOKEN_DAYS = [30, 90, 365] as const;
export const DEFAULT_TOKEN_DAYS = 90;

/** What was chosen, put back into the form when it is refused (without JavaScript the page is drawn again). */
export type ConnectValues = { aiAllowed: string; days: string; grant: string };

export type ConnectHookBody = { tool: 'claude_code'; aiAllowed: boolean; expiresAt: string };
export type ConnectAssistantBody = { tool: 'claude' | 'chatgpt'; aiAllowed: boolean; connectorGrantId: string };
export type Parsed<B> = { ok: true; body: B } | { ok: false; message: string; values: ConnectValues };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: string) => ID.test(value);

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

const valuesOf = (fd: FormData): ConnectValues => ({ aiAllowed: text(fd, 'aiAllowed'), days: text(fd, 'days'), grant: text(fd, 'grant') });

const AI_MISSING = 'Choose whether chats from this tool may be sent to AI. Nothing is chosen for you.';

/** Reads "Connect Claude Code": the never-send choice (required) and when the token expires. `now` for the tests. */
export function parseConnectHook(fd: FormData, now = Date.now()): Parsed<ConnectHookBody> {
  const values = valuesOf(fd);
  if (values.aiAllowed !== 'true' && values.aiAllowed !== 'false') return { ok: false, message: AI_MISSING, values };
  const days = Number(values.days || DEFAULT_TOKEN_DAYS);
  if (!(TOKEN_DAYS as readonly number[]).includes(days)) return { ok: false, message: 'Choose when the capture token expires.', values };
  return { ok: true, body: { tool: 'claude_code', aiAllowed: values.aiAllowed === 'true', expiresAt: new Date(now + days * 86_400_000).toISOString() } };
}

/** Reads "Allow saving" for Claude or ChatGPT: which connector connection, and the never-send choice (required). */
export function parseConnectAssistant(fd: FormData): Parsed<ConnectAssistantBody> {
  const values = valuesOf(fd);
  const tool = text(fd, 'tool');
  if (tool !== 'claude' && tool !== 'chatgpt') return { ok: false, message: 'Unknown tool.', values };
  if (!isId(values.grant)) return { ok: false, message: 'Choose the connection that may save its chats.', values };
  if (values.aiAllowed !== 'true' && values.aiAllowed !== 'false') return { ok: false, message: AI_MISSING, values };
  return { ok: true, body: { tool, aiAllowed: values.aiAllowed === 'true', connectorGrantId: values.grant } };
}

/** Where a project keeps the address and the token: untracked, next to the opt-in file (docs/claude-code-hook.md). */
export const ENV_FILE = '.poii/capture.env.local';
/** Where the hook goes on the person's computer: they put the real path in (the page cannot know it). */
export const HOOK_PATH_PLACEHOLDER = '/absolute/path/to/poii/scripts/poii-hook.mjs';

/** The env file: the two settings the hook reads as a pair (POII_API_URL, POII_TOKEN). Holds the token. */
export function envFileText(apiUrl: string, secret: string): string {
  return `POII_API_URL=${apiUrl}\nPOII_TOKEN=${secret}\n`;
}

/** `.poii/capture.json`, hook version 2 (docs/claude-code-hook.md, "The opt-in file"). Holds no secret. */
export function optInFileText(): string {
  return `${JSON.stringify(
    { enabled: true, version: 2, events: ['UserPromptSubmit', 'Stop', 'SessionEnd'], capture: ['prompts', 'answers'], envFile: ENV_FILE },
    null,
    2,
  )}\n`;
}

/** The hook's three events for `.claude/settings.local.json` (docs/claude-code-hook.md, "Registering the hook", version 2). */
export function hookSettingsText(hookPath = HOOK_PATH_PLACEHOLDER): string {
  const command = `node "${hookPath}"`;
  return `${JSON.stringify(
    {
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command, async: true }] }],
        Stop: [{ hooks: [{ type: 'command', command, async: true }] }],
        SessionEnd: [{ hooks: [{ type: 'command', command, timeout: 15 }] }],
      },
    },
    null,
    2,
  )}\n`;
}

/** The connections of one tool: the ones still saving or switched off first, the stopped ones last; each newest first. */
export function connectionsOf<C extends CaptureConnectionView>(connections: readonly C[], tool: CaptureTool): C[] {
  const mine = connections.filter(c => c.tool === tool);
  return [...mine.filter(c => !c.stoppedAt), ...mine.filter(c => c.stoppedAt)];
}

/**
 * The connector connections that can be allowed to save: active, and not saving already for a connection that has not
 * stopped (the API answers that one with the existing connection and changes nothing).
 */
export function grantsToAllow(grants: readonly ConnectorGrantView[], connections: readonly CaptureConnectionView[]): ConnectorGrantView[] {
  const saving = new Set(connections.filter(c => c.connectorGrantId && !c.stoppedAt).map(c => c.connectorGrantId));
  return grants.filter(g => g.state === 'active' && !saving.has(g.id));
}

/** How many connections the page asks for at a time; each brings its newest chats. */
export const CONNECTIONS_PER_PAGE = 20;
/** How many of a connection's chats the page asks for at a time, once its older ones are asked for. */
export const CHATS_PER_PAGE = 50;

/** What of the saved chats the page shows: from which connection on, and one connection's chats beyond its newest. */
export type CaptureView = { connectionsFrom: number; chatsOf: string | null; chatsFrom: number };

const count = (value: string | string[] | undefined) => (typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : 0);

/** Reads the page's address: `from`, `chats` (a connection's id) and `chatsFrom`; anything else counts as not given. */
export function captureView(params: Record<string, string | string[] | undefined>): CaptureView {
  const chatsOf = typeof params.chats === 'string' && isId(params.chats) ? params.chats : null;
  return { connectionsFrom: count(params.from), chatsOf, chatsFrom: chatsOf ? count(params.chatsFrom) : 0 };
}

/** The page's address for a view. */
export function captureHref(view: Partial<CaptureView>): string {
  const params = new URLSearchParams();
  if (view.connectionsFrom && view.connectionsFrom > 0) params.set('from', String(view.connectionsFrom));
  if (view.chatsOf) params.set('chats', view.chatsOf);
  if (view.chatsOf && view.chatsFrom) params.set('chatsFrom', String(view.chatsFrom));
  const query = params.toString();
  return `/settings/connector${query ? `?${query}` : ''}#capture-title`;
}

/** Why a connection is not saving, in words; null while it saves or waits. `activeGrants`: null when not known. */
export function stoppedBecause(connection: CaptureConnectionView, activeGrants: ReadonlySet<string> | null): string | null {
  if (connection.state !== 'stopped') return null;
  if (connection.stoppedAt) return 'Saving was stopped for good. What was saved stays.';
  if (connection.token && connection.token.status === 'expired') return 'Its capture token expired. To go on saving, connect Claude Code again.';
  if (connection.token && connection.token.status === 'revoked') return 'Its capture token was revoked. To go on saving, connect Claude Code again.';
  if (connection.connectorGrantId && activeGrants && !activeGrants.has(connection.connectorGrantId)) {
    return 'Its connector connection was revoked, so it cannot save. To save again, connect the assistant again and allow saving.';
  }
  if (!connection.saving) return 'Saving is switched off: the tool’s new messages are refused until you switch it on again.';
  return 'Nothing more is saved from this tool. What was saved stays.';
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Saving: 3 chats, 12 messages, the last at 14:02" and the like; `when` formats a time. */
export function connectionSummary(connection: CaptureConnectionView, when: (iso: string) => string): string {
  if (connection.chats === 0) return 'No chat saved yet.';
  const last = connection.lastMessageAt ? `, the last at ${when(connection.lastMessageAt)}` : '';
  return `${plural(connection.chats, 'chat', 'chats')}, ${plural(connection.messages, 'message', 'messages')}${last}.`;
}

/** "12 messages saved, the last at 14:02". */
export function chatSummary(chat: CaptureChatView, when: (iso: string) => string): string {
  const last = chat.lastMessageAt ? `, the last at ${when(chat.lastMessageAt)}` : '';
  return `${plural(chat.messages, 'message', 'messages')} saved${last}.`;
}

/** "3 newer messages are saved and will show by 14:40"; null when none waits. */
export function waitingWords(chat: Pick<CaptureChatView, 'waiting' | 'settlesBy'>, when: (iso: string) => string): string | null {
  if (chat.waiting <= 0) return null;
  const by = chat.settlesBy ? ` and will show by ${when(chat.settlesBy)}` : ' and will show once saving chats is on again';
  return `${chat.waiting === 1 ? '1 newer message is' : `${chat.waiting} newer messages are`} saved${by}.`;
}

/** The gaps the screen names (§5): prompts without an answer, then each reason a message was not saved, with counts. */
export function chatGaps(chat: CaptureChatView): { code: string | null; count: number; words?: string }[] {
  const gaps: { code: string | null; count: number; words?: string }[] = [];
  if (chat.promptsWithoutAnswer > 0) {
    gaps.push({ code: null, count: chat.promptsWithoutAnswer, words: plural(chat.promptsWithoutAnswer, 'prompt without an answer', 'prompts without an answer') });
  }
  for (const reason of ['alone', 'changed', 'too_large', 'limit', 'deleted'] as const) {
    if (chat.notSaved[reason] > 0) gaps.push({ code: reason, count: chat.notSaved[reason] });
  }
  return gaps;
}

/** What the page shows for the saved-chat part it could not load: saving off, not allowed, or a plain problem. */
export type CaptureListState = 'off' | 'not_allowed' | 'problem';

/** Every capture route answers 404 while saving is off (POII_CAPTURE_ENABLED is not true), 403 to someone not allowed. */
export function captureListState(problem: Problem): CaptureListState {
  if (problem.status === 404) return 'off';
  if (problem.code === 'role_not_allowed' || problem.code === 'forbidden') return 'not_allowed';
  return 'problem';
}

export type CaptureAction = 'connect' | 'allow' | 'saving' | 'ai' | 'stop' | 'settle';

/** The page's words for the API's refusals of an action; anything else is shown as the API said it. */
export function captureProblem(problem: Problem, action: CaptureAction): Problem {
  if (problem.code === 'role_not_allowed' || problem.code === 'forbidden') {
    return { ...problem, message: 'Only the owner connects tools and changes how they save chats. Nothing was changed.' };
  }
  if (problem.code === 'capture_off') {
    return { ...problem, message: 'Saving stopped for good on this connection, so it cannot be switched on again. To save its chats again, connect the tool again.' };
  }
  if (problem.code === 'capture_chat_deleted') {
    return { ...problem, message: 'This chat was deleted in POII, so it is not brought back. Its new messages are not saved.' };
  }
  if (problem.code === 'invalid_expiry') {
    return { ...problem, message: 'Nothing was connected. A capture token expires within 366 days; choose one of the times offered.' };
  }
  if (problem.status === 404) {
    const message = {
      connect: 'Saving chats is off on this POII now, so nothing was connected.',
      allow: 'That connector connection is not active any more, or saving chats is off now. Nothing was changed.',
      saving: 'That connection is not there any more, or saving chats is off now. Nothing was changed.',
      ai: 'That connection is not there any more, or saving chats is off now. Nothing was changed.',
      stop: 'That connection is not there any more, or saving chats is off now. Nothing was changed.',
      settle: 'That saved chat is not there any more, or saving chats is off now. Nothing was changed.',
    }[action];
    return { ...problem, message };
  }
  return problem;
}
