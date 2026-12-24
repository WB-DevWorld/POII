// Markdown in the reading view, styled but never rewritten (staging walk-through, 1 Dec 2026). The reading view
// shows a source's text exactly as it was saved, and every mark and every selection is an offset into that text, so
// nothing is removed or replaced: `**bold**` shows bold with its asterisks kept but faint, `code` in a code font,
// and the lines of a fenced block as code with their fence lines faint. Nothing is ever rendered as HTML.
//
// Recognised: fenced blocks (``` or ~~~ at the start of a line, up to three spaces in), `inline code`, **strong**
// and *emphasis* with asterisks. Underscores are left alone: in names like RL_RETRY_AFTER they are not emphasis.

export type MdKind = 'strong' | 'em' | 'code' | 'syntax';
export type MdSpan = { start: number; end: number; kind: MdKind };
export type MdRun = { start: number; end: number; kind: MdKind | null };

const FENCE = /^ {0,3}(```|~~~)/;

/** The style spans of a whole text, in order and never overlapping. */
export function markdownSpans(text: string): MdSpan[] {
  const spans: MdSpan[] = [];
  let at = 0;
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const start = at;
    const end = at + line.length;
    at = end + 1;
    const opener = FENCE.exec(line);
    if (fence) {
      if (opener && opener[1] === fence && line.trim() === fence) {
        if (end > start) spans.push({ start, end, kind: 'syntax' });
        fence = null;
      } else if (end > start) {
        spans.push({ start, end, kind: 'code' });
      }
      continue;
    }
    if (opener) {
      fence = opener[1]!;
      spans.push({ start, end, kind: 'syntax' });
      continue;
    }
    spans.push(...inlineSpans(line, start));
  }
  return spans;
}

/** Inline code first (nothing inside it is styled further), then **strong**, then *emphasis*, outside code. */
function inlineSpans(line: string, offset: number): MdSpan[] {
  const spans: MdSpan[] = [];
  const taken: Array<[number, number]> = [];
  const free = (a: number, b: number) => taken.every(([x, y]) => b <= x || a >= y);
  const add = (match: RegExpExecArray, marker: number, kind: MdKind) => {
    const a = match.index;
    const b = a + match[0].length;
    if (!free(a, b)) return;
    taken.push([a, b]);
    spans.push(
      { start: offset + a, end: offset + a + marker, kind: 'syntax' },
      { start: offset + a + marker, end: offset + b - marker, kind },
      { start: offset + b - marker, end: offset + b, kind: 'syntax' },
    );
  };
  for (const m of line.matchAll(/`[^`]+`/g)) add(m as RegExpExecArray, 1, 'code');
  for (const m of line.matchAll(/\*\*(?=\S)[^*]*?\S\*\*/g)) add(m as RegExpExecArray, 2, 'strong');
  for (const m of line.matchAll(/(?<![*\w])\*(?=[^\s*])[^*]*?[^\s*]\*(?![*\w])/g)) add(m as RegExpExecArray, 1, 'em');
  return spans.sort((x, y) => x.start - y.start);
}

/** [start, end) cut where the spans begin and end, each part with its style (null: plain text). */
export function styledRuns(start: number, end: number, spans: readonly MdSpan[]): MdRun[] {
  const runs: MdRun[] = [];
  let at = start;
  for (const span of spans) {
    if (span.end <= at || span.start >= end) continue;
    const a = Math.max(span.start, at);
    const b = Math.min(span.end, end);
    if (a > at) runs.push({ start: at, end: a, kind: null });
    runs.push({ start: a, end: b, kind: span.kind });
    at = b;
  }
  if (at < end || runs.length === 0) runs.push({ start: at, end, kind: null });
  return runs;
}
