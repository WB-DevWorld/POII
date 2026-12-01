// #20 conversation import: helpers shared by both parsers. Pure.

/** Conversation ids become origin keys and appear in rendered text: a conservative character set. */
export const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

export const UNTITLED = 'Untitled conversation';

/**
 * ChatGPT marks a conversation inside a project with a "g-p-…" gizmo id; Claude exports may name a project uuid.
 * The export does not always carry project names: the library shows the id until someone names the folder.
 */
export function projectIdOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  for (const key of ['gizmo_id', 'conversation_template_id']) {
    const value = record[key];
    if (typeof value === 'string' && value.startsWith('g-p-')) return value.slice(0, 200);
  }
  const claude = record.project_uuid ?? (record.project as { uuid?: unknown } | undefined)?.uuid;
  return typeof claude === 'string' && claude ? claude.slice(0, 200) : null;
}

/** The parsed conversation with its export project (ADR-0015 §5), when the raw conversation names one. */
export function withProjectId<T extends object>(parsed: T, raw: unknown): T & { projectId?: string } {
  const projectId = projectIdOf(raw);
  return projectId ? { ...parsed, projectId } : parsed;
}

/** The export file did not have a supported shape. Mapped to 400 unsupported_export by the caller. */
export class ExportShapeError extends Error {
  constructor(message: string, readonly issues: Array<{ path: string; message: string }> = []) {
    super(message);
    this.name = 'ExportShapeError';
  }
}

/** One line, no control characters, at most 300 characters. */
export function cleanTitle(value: string | null | undefined): string {
  const title = (value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) return UNTITLED;
  return title.length > 300 ? `${title.slice(0, 299)}…` : title;
}

/** LF line endings, no NUL (stored text may not contain it), leading blank lines and trailing whitespace removed. */
export function cleanText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\u0000/g, '�').replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
}
