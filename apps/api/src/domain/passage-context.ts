// Where a cited passage sits in its source's text, as Ask POII's evidence panel tells it (ADR-0023 §4): the words around
// it, and in a conversation who said it, in which message and when. Pure.
import type { ReadingBlock } from './reading-layout.js';

export type PassageContext = {
  /** The words just before the quoted ones and just after them, in the same paragraph or message, shortened with "…". */
  before: string;
  after: string;
  /** The message holding it, in a conversation; null in a document. */
  message: { index: number; speaker: string; at: string | null } | null;
};

const CONTEXT_CHARS = 160;

/**
 * The words around a passage (characters `start` to `end` of `text`) in the block that holds its start, as the Reader
 * shows them (a block's slices, so the importer's quote markers and the message's header line are left out), and the
 * message that block is. Null when no block holds the passage.
 */
export function passageContext(text: string, blocks: readonly ReadingBlock[], start: number, end: number, max = CONTEXT_CHARS): PassageContext | null {
  const block = blocks.find(b => b.ranges.some(([a, z]) => start >= a && start < z)) ?? blocks.find(b => start >= b.start && start < b.end);
  if (!block) return null;
  const shown = (from: number, to: number) =>
    block.ranges.flatMap(([a, z]) => (Math.max(a, from) < Math.min(z, to) ? [text.slice(Math.max(a, from), Math.min(z, to))] : [])).join(' ').replace(/\s+/g, ' ');
  const lead = shown(block.start, start);
  const rest = shown(end, block.end);
  const cutStart = (words: string) => {
    if (words.length <= max) return words;
    const cut = words.slice(words.length - max);
    const space = cut.indexOf(' ');
    return `…${(space >= 0 && space < max / 2 ? cut.slice(space + 1) : cut).trimStart()}`;
  };
  const cutEnd = (words: string) => {
    if (words.length <= max) return words;
    const cut = words.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
  };
  return {
    before: cutStart(lead.trimStart()),
    after: cutEnd(rest.trimEnd()),
    message: block.type === 'message' ? { index: block.index, speaker: block.speaker, at: block.at } : null,
  };
}
