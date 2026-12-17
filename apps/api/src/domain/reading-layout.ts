// ADR-0015 §3: how a revision is laid out for reading, as a conversation or as a document. Pure.
//
// The source text is never changed. A layout only names ranges of it: every block lists the [start, end) slices
// of the raw revision text (UTF-16 offsets, the same offsets as a quoted passage's locator) that a reader sees,
// one slice per displayed line or paragraph. A reader shows the slices joined by line breaks; a quoted passage
// is highlighted wherever its [startChar, endChar) meets a slice. So what is shown maps back to the stored text
// exactly, and nothing is rendered as HTML or Markdown.
//
// Three layouts:
// - conversation_import: the stored rendering of the conversation importer (#20, domain/conversation-import/
//   render.ts): "### Message N · role · speaker · time" headers, every message line quoted with "> ".
//   The Claude Code hook writes this layout too, since its text format 2 (docs/claude-code-hook.md).
// - claude_code_hook: the Claude Code hook's text format 1 (#21, scripts/poii-hook.mjs): "--- N · user prompt · time
//   ---", message lines not quoted. Kept as it is for chats saved in it; a line inside the last message shaped like
//   the next header can still split that message, which is why the hook no longer writes it for a new chat.
// - plain: everything else, as paragraphs (separated by blank lines) and Markdown-style "# " headings.
// A conversation layout is used only when its headers number the messages 1, 2, 3 … without a gap; otherwise the
// text is read as a document, so text that merely looks like a header cannot reshape a conversation.

export type Range = [number, number];

export type ReadingBlock =
  | { type: 'message'; index: number; role: 'user' | 'assistant'; speaker: string; at: string | null; start: number; end: number; ranges: Range[] }
  | { type: 'heading'; level: number; start: number; end: number; ranges: Range[] }
  | { type: 'paragraph'; start: number; end: number; ranges: Range[] }
  | { type: 'note'; start: number; end: number; ranges: Range[] };

export interface ReadingLayout {
  kind: 'conversation' | 'document';
  format: 'conversation_import' | 'claude_code_hook' | 'plain';
  blocks: ReadingBlock[];
}

interface Line {
  start: number;
  /** End of the line's text, before its line break. */
  end: number;
  text: string;
}

export function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    // A Windows line ending stays in the text; the reader does not show the carriage return.
    const shownEnd = end > start && text[end - 1] === '\r' ? end - 1 : end;
    lines.push({ start, end: shownEnd, text: text.slice(start, shownEnd) });
    if (nl === -1) break;
    start = nl + 1;
  }
  return lines;
}

const IMPORT_HEADER = /^### Message (\d+) · (user|assistant) · (.+) · (time unknown|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/;
const HOOK_HEADER = /^--- (\d+) · (user prompt|assistant answer \(Claude Code\)) · (.+) ---$/;
const HEADING = /^(#{1,6}) (.+)$/;

/** Paragraphs (runs of non-blank lines) and single-line "# " headings of lines[from, to). */
function documentBlocks(lines: Line[], from = 0, to = lines.length, noteOnly = false): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  let i = from;
  while (i < to) {
    if (!lines[i]!.text.trim()) { i++; continue; }
    let j = i;
    while (j < to && lines[j]!.text.trim()) j++;
    const first = lines[i]!;
    const last = lines[j - 1]!;
    const heading = j - i === 1 ? HEADING.exec(first.text) : null;
    if (heading) {
      const markerEnd = first.start + heading[1]!.length + 1;
      blocks.push({ type: 'heading', level: heading[1]!.length, start: first.start, end: first.end, ranges: [[markerEnd, first.end]] });
    } else {
      const ranges = lines.slice(i, j).map((l): Range => [l.start, l.end]);
      blocks.push({ type: noteOnly ? 'note' : 'paragraph', start: first.start, end: last.end, ranges });
    }
    i = j;
  }
  return blocks;
}

function consecutive(indices: number[]): boolean {
  return indices.length > 0 && indices.every((n, i) => n === i + 1);
}

function importLayout(lines: Line[]): ReadingLayout | null {
  const headers = lines.flatMap((line, i) => {
    const m = IMPORT_HEADER.exec(line.text);
    return m ? [{ i, index: Number(m[1]), role: m[2] as 'user' | 'assistant', speaker: m[3]!, at: m[4] === 'time unknown' ? null : m[4]! }] : [];
  });
  if (!consecutive(headers.map(h => h.index))) return null;
  const blocks: ReadingBlock[] = documentBlocks(lines, 0, headers[0]!.i).map(b => (b.type === 'paragraph' ? { ...b, type: 'note' } : b));
  headers.forEach((h, k) => {
    const stop = k + 1 < headers.length ? headers[k + 1]!.i : lines.length;
    let last = stop - 1;
    // Trailing blank lines, and trailing empty quoted lines (">"), are not shown: no passage can sit in them.
    while (last > h.i && (!lines[last]!.text.trim() || lines[last]!.text === '>')) last--;
    const ranges: Range[] = [];
    for (let i = h.i + 1; i <= last; i++) {
      const line = lines[i]!;
      if (i === h.i + 1 && !line.text) continue; // the blank line after the header
      if (line.text.startsWith('> ')) ranges.push([line.start + 2, line.end]);
      else if (line.text === '>') ranges.push([line.start + 1, line.start + 1]);
      else ranges.push([line.start, line.end]);
    }
    blocks.push({
      type: 'message', index: h.index, role: h.role, speaker: h.speaker, at: h.at,
      start: lines[h.i]!.start, end: lines[last]!.end, ranges,
    });
  });
  return { kind: 'conversation', format: 'conversation_import', blocks };
}

function hookLayout(lines: Line[]): ReadingLayout | null {
  const headers = lines.flatMap((line, i) => {
    const m = HOOK_HEADER.exec(line.text);
    return m ? [{ i, index: Number(m[1]), role: (m[2] === 'user prompt' ? 'user' : 'assistant') as 'user' | 'assistant', speaker: m[2]!, at: m[3] === 'time unknown' ? null : m[3]! }] : [];
  });
  if (!consecutive(headers.map(h => h.index))) return null;
  const blocks: ReadingBlock[] = documentBlocks(lines, 0, headers[0]!.i, true);
  headers.forEach((h, k) => {
    const stop = k + 1 < headers.length ? headers[k + 1]!.i : lines.length;
    let last = stop - 1;
    while (last > h.i && !lines[last]!.text.trim()) last--;
    const ranges: Range[] = [];
    for (let i = h.i + 1; i <= last; i++) ranges.push([lines[i]!.start, lines[i]!.end]);
    blocks.push({
      type: 'message', index: h.index, role: h.role, speaker: h.speaker, at: h.at,
      start: lines[h.i]!.start, end: lines[last]!.end, ranges,
    });
  });
  return { kind: 'conversation', format: 'claude_code_hook', blocks };
}

/** The reading layout of one revision's text. `origin` is the source's origin; it only chooses which reader to try first. */
export function readingLayout(text: string, origin: Record<string, unknown> = {}): ReadingLayout {
  const lines = linesOf(text);
  const from = origin.importedFrom;
  const order = from === 'claude-code-hook' ? [hookLayout, importLayout] : [importLayout, hookLayout];
  for (const reader of order) {
    const layout = reader(lines);
    if (layout) return layout;
  }
  return { kind: 'document', format: 'plain', blocks: documentBlocks(lines) };
}
