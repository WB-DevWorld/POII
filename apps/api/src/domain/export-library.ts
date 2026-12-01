// ADR-0015 §4, the import library: one raw conversation from a ChatGPT or Claude export, checked and summarised
// for the library without importing anything. Pure. The same parsers as the importer (#20) read it, so what the
// library shows is what an import would store.
import { ChatGptConversation, looksLikeChatGpt, parseChatGptConversation } from './conversation-import/chatgpt.js';
import { ClaudeConversation, looksLikeClaude, parseClaudeConversation } from './conversation-import/claude.js';
import { renderConversation } from './conversation-import/render.js';
import type { ConversationProvider } from '@poii/contracts';
import type { ParsedConversation } from './conversation-import/types.js';

export type ReadConversation =
  | { ok: true; provider: ConversationProvider; parsed: ParsedConversation; projectId: string | null }
  | { ok: false; reason: string };

/**
 * ChatGPT marks a conversation inside a project with a "g-p-…" gizmo id; Claude exports may name a project uuid.
 * The export does not always carry project names: the library shows the id until someone names the folder.
 */
export function projectIdOf(raw: Record<string, unknown>): string | null {
  for (const key of ['gizmo_id', 'conversation_template_id']) {
    const value = raw[key];
    if (typeof value === 'string' && value.startsWith('g-p-')) return value.slice(0, 200);
  }
  const claude = raw.project_uuid ?? (raw.project as { uuid?: unknown } | undefined)?.uuid;
  return typeof claude === 'string' && claude ? claude.slice(0, 200) : null;
}

/** Checks one raw conversation and parses it, or says plainly why it cannot be read. */
export function readConversation(raw: unknown, position: number): ReadConversation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not a conversation (expected an object)' };
  const record = raw as Record<string, unknown>;
  try {
    if (looksLikeChatGpt(raw)) {
      const checked = ChatGptConversation.safeParse(raw);
      if (!checked.success) return { ok: false, reason: `not a ChatGPT conversation: ${checked.error.issues[0]?.message ?? 'shape differs'}` };
      return { ok: true, provider: 'chatgpt', parsed: parseChatGptConversation(checked.data, position), projectId: projectIdOf(record) };
    }
    if (looksLikeClaude(raw)) {
      const checked = ClaudeConversation.safeParse(raw);
      if (!checked.success) return { ok: false, reason: `not a Claude conversation: ${checked.error.issues[0]?.message ?? 'shape differs'}` };
      return { ok: true, provider: 'claude', parsed: parseClaudeConversation(checked.data), projectId: projectIdOf(record) };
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
