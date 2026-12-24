// ADR-0015 §4, the import library: one raw conversation from a ChatGPT or Claude export, checked and summarised
// for the library without importing anything. Pure. The same parsers as the importer (#20) read it, so what the
// library shows is what an import would store.
import { createHash } from 'node:crypto';
import { ChatGptConversation, looksLikeChatGpt, parseChatGptConversation } from './conversation-import/chatgpt.js';
import { ClaudeConversation, looksLikeClaude, parseClaudeConversation } from './conversation-import/claude.js';
import { renderConversation } from './conversation-import/render.js';
import { projectIdOf, withProjectId } from './conversation-import/shared.js';
import type { ConversationProvider } from '@poii/contracts';
import type { ParsedConversation } from './conversation-import/types.js';

export type ReadConversation =
  | { ok: true; provider: ConversationProvider; parsed: ParsedConversation; projectId: string | null }
  | { ok: false; reason: string };

export { projectIdOf };

/** Checks one raw conversation and parses it, or says plainly why it cannot be read. */
export function readConversation(raw: unknown, position: number): ReadConversation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not a conversation (expected an object)' };
  const record = raw as Record<string, unknown>;
  try {
    if (looksLikeChatGpt(raw)) {
      const checked = ChatGptConversation.safeParse(raw);
      if (!checked.success) return { ok: false, reason: `not a ChatGPT conversation: ${checked.error.issues[0]?.message ?? 'shape differs'}` };
      return { ok: true, provider: 'chatgpt', parsed: withProjectId(parseChatGptConversation(checked.data, position), record), projectId: projectIdOf(record) };
    }
    if (looksLikeClaude(raw)) {
      const checked = ClaudeConversation.safeParse(raw);
      if (!checked.success) return { ok: false, reason: `not a Claude conversation: ${checked.error.issues[0]?.message ?? 'shape differs'}` };
      return { ok: true, provider: 'claude', parsed: withProjectId(parseClaudeConversation(checked.data), record), projectId: projectIdOf(record) };
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  return { ok: false, reason: 'neither a ChatGPT conversation (with "mapping") nor a Claude conversation (with "chat_messages")' };
}

export interface ConversationSummary {
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  messageCount: number;
  /** Characters of the stored rendering an import would create. */
  charLength: number;
  /** The first lines, for the library list: the first message, cut near 280 characters. */
  preview: string;
}

export function summariseConversation(parsed: ParsedConversation): ConversationSummary {
  const first = parsed.messages[0]?.text ?? '';
  const flat = first.replace(/\s+/g, ' ').trim();
  return {
    title: parsed.title,
    createdAt: parsed.createdAt,
    updatedAt: parsed.updatedAt,
    messageCount: parsed.messages.length,
    charLength: renderConversation(parsed).content.length,
    preview: flat.length > 280 ? `${flat.slice(0, 279).trimEnd()}…` : flat,
  };
}

/** File names a folder-of-documents batch reads as documents. Everything else is listed as not read. */
export const DOCUMENT_EXTENSIONS = ['.md', '.markdown', '.txt', '.text'] as const;
export const isDocumentName = (name: string) => DOCUMENT_EXTENSIONS.some(ext => name.toLowerCase().endsWith(ext));

/** A plain-words group for a file the library does not read, for "what was not read". */
export function unreadKind(name: string): string {
  const lower = name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|heic|bmp|svg)$/.test(lower)) return 'images';
  if (/\.(mp3|wav|m4a|ogg|webm|mp4|mov)$/.test(lower)) return 'audio and video';
  if (/\.(pdf|docx?|xlsx?|pptx?|csv)$/.test(lower)) return 'office files and PDFs (not read yet)';
  if (lower.endsWith('chat.html')) return 'the export\'s own web page (chat.html)';
  if (lower.endsWith('.json')) return 'other JSON files (account, feedback, shared links)';
  return 'other files';
}

/** The readable copy of one conversation, made from the raw bytes of its export. */
export type ReadableFromRawExport =
  | { ok: true; provider: ConversationProvider; parsed: ParsedConversation; content: string; contentSha256: string }
  | { ok: false; reason: string };

/**
 * ADR-0023 §8, "the readable copy is made from it and can be made again": reads the exact bytes of one conversation
 * as they sat in an export (a held raw original) and renders the text this importer would store for it. The same
 * bytes always give the same text for the same importer version; nothing here writes anything.
 */
export function readableFromRawExport(bytes: Uint8Array): ReadableFromRawExport {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'));
  } catch (error) {
    return { ok: false, reason: `not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  const read = readConversation(raw, 0);
  if (!read.ok) return read;
  const { content } = renderConversation(read.parsed);
  return { ok: true, provider: read.provider, parsed: read.parsed, content, contentSha256: createHash('sha256').update(content).digest('hex') };
}
