// ADR-0020 §1: the text of an Ask POII chat, the source of kind `chat` that holds it. Pure.
//
// The text only ever grows at the end. The first revision is a short header and the first message; every later revision
// is the one before, byte for byte, with one or more blocks appended. A block has the header and quoting of an imported
// conversation (domain/conversation-import/render.ts), so the reading view lays a chat out as a conversation with no
// change to its layout code, and no line of a message can forge a header:
//
//   # <title>
//
//   Ask POII chat. Chat id: <id>. Scope: whole workspace. Started 2026-12-04.
//
//   ### Message 1 · user · <the person's display name> · 2026-12-04T10:00:00.000Z
//
//   > the question, every line quoted
//
// The reading layout reads only the roles `user` and `assistant`, so POII's own block is written with the role
// `assistant` and the speaker `POII`; who wrote a block comes from the `chat_turn` row, never from its text.
import { readMessageBlocks } from '../../domain/conversation-import/render.js';

/** ADR-0020 §1: the origin of every chat's source. */
export const CHAT_ORIGIN_FORMAT = 'poii.ask-chat';
export const CHAT_ORIGIN_FORMAT_VERSION = 1;
export const chatOriginKey = (chatId: string) => `poii:chat:${chatId}`;
/** Only Ask POII writes this key: a source sent with it by anything else is refused (`source_is_chat`). */
export const CHAT_ORIGIN_KEY_PREFIX = 'poii:chat:';

/** The speaker of POII's own blocks. */
export const POII_SPEAKER = 'POII';
/** A title is the first 80 characters of the first message until the person renames the chat. */
export const CHAT_TITLE_CHARS = 80;

export type ChatBlockRole = 'user' | 'assistant';

/** Line breaks as one `\n`: a form post sends `\r\n`, and the chat's text keeps one kind of line end. */
export function normaliseMessage(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Every run of white space as one space, trimmed: for a line of the header (a title, a speaker). */
export function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** The first `max` UTF-16 code units, never ending between the two halves of a surrogate pair. */
export function cutAt(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** The first 80 characters of the first message, on one line. */
export function chatTitleFrom(message: string): string {
  return cutAt(oneLine(message), CHAT_TITLE_CHARS).trim() || 'Ask POII chat';
}

/** Every line quoted (`> line`, or `>` for an empty line), as the conversation importer quotes a message. */
export function quote(text: string): string {
  return text.split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');
}

/** The words of a quoted body: the importer's quote markers left out. The inverse of quote(). */
export function unquote(body: string): string {
  return body.split('\n').map(line => (line.startsWith('> ') ? line.slice(2) : line === '>' ? '' : line)).join('\n');
}

export interface ChatHeader {
  title: string;
  chatId: string;
  /** `workspace`, or `source` with that source's id (never its title: see chatHeader). */
  scope: { kind: 'workspace' } | { kind: 'source'; sourceId: string };
  startedAt: Date;
  /**
   * ADR-0024: `model` for a chat of "Work with a model", whose scope has versions and so is not in the header (which never
   * changes). Left out for "From my records", whose header stays as it was.
   */
  mode?: 'model';
}

/**
 * The header: the title and one line about the chat, with no message count, so the text only grows at the end. A
 * one-source scope is named by the source's id, not its title (ADR-0020 §1 names the title; default here, owner to
 * confirm): the chat's text is a source that may be sent elsewhere, and the title of a source that becomes never send to
 * AI must not stay in it before never-send reaches chats (ADR-0020 §12 step 4).
 */
export function chatHeader(header: ChatHeader): string {
  if (header.mode === 'model') {
    const started = header.startedAt.toISOString().slice(0, 10);
    return `# ${oneLine(header.title) || 'Ask POII chat'}\n\nAsk POII chat, Work with a model. Chat id: ${header.chatId}. Started ${started}.\n`;
  }
  const scope = header.scope.kind === 'workspace' ? 'whole workspace' : `one source (${header.scope.sourceId})`;
  const started = header.startedAt.toISOString().slice(0, 10);
  return `# ${oneLine(header.title) || 'Ask POII chat'}\n\nAsk POII chat. Chat id: ${header.chatId}. Scope: ${scope}. Started ${started}.\n`;
}

/**
 * ADR-0024 §10: the block that keeps "Your own instructions" in the chat's text, the first time and at every change,
 * attributed to the person who wrote them; cleared ones say so.
 */
export function instructionsBlockText(text: string): string {
  return text ? `Own instructions: ${text}` : 'Own instructions: none from now on.';
}

export interface ChatBlock {
  role: ChatBlockRole;
  speaker: string;
  at: Date;
  /** The words, unquoted; quoted here. */
  text: string;
}

/** One appended block and its place in the new text. */
export interface PlacedBlock {
  /** The message number in its header (1, 2, 3 … without a gap). */
  n: number;
  /** From the start of the header line to the end of the last quoted line. */
  start: number;
  end: number;
  /** The quoted lines only: what a turn's message, answer or POII span names (characters of the new revision). */
  bodyStart: number;
  bodyEnd: number;
}

/** The next message number of a chat's text: its headers number the messages 1, 2, 3 … */
export function nextMessageNo(text: string): number {
  return readMessageBlocks(text).length + 1;
}

/**
 * `previous` with `blocks` appended, each after a blank line and ending with a line break, as the importer writes them.
 * The result always starts with `previous`, byte for byte.
 */
export function appendBlocks(previous: string, blocks: ChatBlock[]): { text: string; placed: PlacedBlock[] } {
  let out = previous;
  let n = nextMessageNo(previous);
  const placed: PlacedBlock[] = [];
  for (const block of blocks) {
    out += '\n';
    const start = out.length;
    const speaker = oneLine(block.speaker) || (block.role === 'user' ? 'Person' : POII_SPEAKER);
    out += `### Message ${n} · ${block.role} · ${speaker} · ${block.at.toISOString()}\n\n`;
    const bodyStart = out.length;
    out += quote(block.text);
    const bodyEnd = out.length;
    placed.push({ n, start, end: bodyEnd, bodyStart, bodyEnd });
    out += '\n';
    n++;
  }
  if (!out.startsWith(previous)) throw new Error('A chat revision must start with the one before');
  return { text: out, placed };
}

/** The text of a chat's first revision: the header and the first message. */
export function firstRevision(header: ChatHeader, first: ChatBlock): { text: string; placed: PlacedBlock } {
  const { text, placed } = appendBlocks(chatHeader(header), [first]);
  return { text, placed: placed[0]! };
}
