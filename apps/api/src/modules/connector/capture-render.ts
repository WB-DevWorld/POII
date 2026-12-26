// ADR-0026 §2 and §10: the readable copy of a saved chat, rendered as an imported conversation is (docs/conversation-
// import.md): a title, POII's lines saying where the chat came from and how faithful it is, then one block per message,
// `### Message N · user|assistant · <speaker> · <time>`, with every line of the message quoted with "> ". A message can
// therefore never forge a speaker or a header: whatever it holds stays quoted text. POII's own notes (a message over the
// size limit, a message that arrived late, the chat's limit) are unquoted lines in brackets, which the Reader shows as
// POII's text, never as anyone's words. The rendering only appends: a revision starts with the one before it, byte for
// byte, so a passage marked earlier re-anchors exactly. Pure.
import type { CaptureMessageRole, CaptureSaves, CaptureTool } from '@poii/contracts';

export const CAPTURE_TIME_UNKNOWN = 'time unknown';

/** The tool's own name, as the header lines and the speakers say it. */
export const CAPTURE_TOOL_NAME: Record<CaptureTool, string> = { claude_code: 'Claude Code', claude: 'Claude', chatgpt: 'ChatGPT' };

/** The display name of a Claude Code hook connection's assistant actor (ADR-0026 §7). */
export const HOOK_ASSISTANT_NAME = 'Claude Code, through the POII hook';

/** A line of POII's own: no control characters, no line breaks, at most `max` characters. */
export function oneLine(value: string, max = 200): string {
  return value.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The source title of a new saved chat. A Claude Code session keeps the title hook version 1 gave it. */
export function captureTitle(input: { tool: CaptureTool; toolChatId: string; project: string | null; chatKey: string }): string {
  const project = input.project ? oneLine(input.project, 120) : '';
  if (input.tool === 'claude_code') return `Claude Code session ${input.toolChatId.slice(0, 8)}${project ? ` (${project})` : ''}`;
  return `${CAPTURE_TOOL_NAME[input.tool]} chat ${input.chatKey}`;
}

/**
 * The first lines of a saved chat (§2): its title, where it came from and how faithful its words are, what the tool sends
 * of it, and POII's key. Written once, with the first revision; later revisions start with it unchanged.
 */
export function captureHeader(input: { title: string; tool: CaptureTool; chatKey: string; saves: readonly CaptureSaves[] }): string {
  const lines: string[] = [];
  if (input.tool === 'claude_code') {
    lines.push('Saved by the POII hook from Claude Code. The person\'s prompts and Claude\'s final answers, word for word; '
      + 'lines that looked like secrets are withheld and marked.');
    // The hook helper's finding (owner point): Claude Code runs the prompt hook also for turns it starts by itself.
    lines.push('A prompt Claude Code started by itself (a scheduled or repeated prompt, for example) cannot be told apart from a typed one '
      + 'and is shown as the person\'s.');
  } else {
    const name = CAPTURE_TOOL_NAME[input.tool];
    lines.push(`Saved through the connector by ${name}. Retold by the assistant: POII cannot check these words against the chat.`);
  }
  const answerer = input.tool === 'chatgpt' ? 'ChatGPT' : 'Claude';
  if (!input.saves.includes('prompts')) lines.push(`The person's prompts are left out by the tool's settings: only ${answerer}'s answers are saved.`);
  if (!input.saves.includes('answers')) lines.push(`${answerer}'s answers are left out by the tool's settings: only the person's prompts are saved.`);
  lines.push(`Chat key: ${input.chatKey}.`);
  return `# ${oneLine(input.title, 300)}\n\n${lines.join(' ')}\n`;
}

/** Who said a message, as its header names it (§7). */
export function captureSpeaker(tool: CaptureTool, role: CaptureMessageRole, assistantName: string): string {
  if (role === 'assistant') return oneLine(assistantName) || CAPTURE_TOOL_NAME[tool];
  return tool === 'claude_code' ? 'The person (Claude Code)' : `the person, as retold by ${CAPTURE_TOOL_NAME[tool]}`;
}

const count = (n: number) => n.toLocaleString('en-US');

/** §9: the note that stands for a message over the per-message limit. Never cut silently. */
export function overLimitNote(chars: number, limit: number): string {
  return `[Not saved: this message has ${count(chars)} characters, more than POII's limit of ${count(limit)}.]`;
}

/** §8: the note under a message that arrived after messages said later than it were already in the readable copy. */
export const ARRIVED_LATE_NOTE = '[Arrived late: it was said before some of the messages above, which were already saved.]';

/** §9: the last line of a chat that reached POII's limit. */
export const CHAT_LIMIT_NOTE = '[POII stopped saving this chat at its limit.]';

export interface CaptureBlock {
  messageNo: number;
  role: CaptureMessageRole;
  speaker: string;
  /** When the tool said it was said; null when it did not say. */
  at: Date | null;
  /** The message's words, or null when only a note stands for them. */
  text: string | null;
  /** POII's notes under the message (unquoted, in brackets). */
  notes: string[];
}

export interface PlacedBlock {
  messageNo: number;
  /** From the start of the header line to the end of the block's last line, as readMessageBlocks reads it. */
  startChar: number;
  endChar: number;
}

/** Line breaks as `\n`, so that every line of the words is quoted (a lone carriage return would start an unquoted line). */
export function normaliseCaptureText(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

const quote = (text: string) => text.split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');

/**
 * Appends message blocks, and any closing notes, to the text of the newest revision. `base` must be a whole revision:
 * it ends with a line break, as the header and every block do.
 */
export function appendCaptureBlocks(base: string, blocks: CaptureBlock[], closingNotes: string[] = []): { text: string; placed: PlacedBlock[] } {
  let out = base.endsWith('\n') ? base : `${base}\n`;
  const placed: PlacedBlock[] = [];
  for (const block of blocks) {
    out += '\n';
    const startChar = out.length;
    const time = block.at ? block.at.toISOString() : CAPTURE_TIME_UNKNOWN;
    out += `### Message ${block.messageNo} · ${block.role === 'assistant' ? 'assistant' : 'user'} · ${oneLine(block.speaker)} · ${time}\n\n`;
    const parts: string[] = [];
    if (block.text !== null) parts.push(quote(normaliseCaptureText(block.text)));
    parts.push(...block.notes);
    out += parts.join('\n');
    placed.push({ messageNo: block.messageNo, startChar, endChar: out.length });
    out += '\n';
  }
  if (closingNotes.length) out += `\n${closingNotes.join('\n')}\n`;
  return { text: out, placed };
}
