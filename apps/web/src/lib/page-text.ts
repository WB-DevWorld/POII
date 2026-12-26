// The text of one page of the Reader (`ReadingPageView.text`): a stretch of the raw revision text that keeps the whole
// text's offsets, so a selection, a mark and a citation name the same characters whichever page they are on. Pure.
import { lineOfOffset, normalizeSpan, trimSpan, type Span } from './offsets';

/** `start` and `line`: where the stretch begins in the whole text (offset from 0, line from 1). `length`: the whole text's. */
export type PageText = { start: number; line: number; length: number; text: string };

/** The characters of [start, end) that are on this page. */
export function sliceOf(page: Pick<PageText, 'start' | 'text'>, start: number, end: number): string {
  return page.text.slice(Math.max(0, start - page.start), Math.max(0, end - page.start));
}

/** Whether all of [start, end) is on this page. */
export const onPage = (page: PageText, span: Span): boolean => span.start >= page.start && span.end <= page.start + page.text.length;

/** The line of the whole text an offset on this page is on, from 1. */
export const lineOf = (page: PageText, offset: number): number => page.line - 1 + lineOfOffset(page.text, Math.max(0, offset - page.start));

/** A selection's ends as a span of this page without white space at its edges; null when nothing else is in it. */
export function pageSpan(page: PageText, a: number, b: number): Span | null {
  const span = trimSpan(page.text, normalizeSpan(a - page.start, b - page.start, page.text.length));
  return span ? { start: span.start + page.start, end: span.end + page.start } : null;
}
