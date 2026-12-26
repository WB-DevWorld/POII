// The text layer as it is built (ADR-0025 §2): blocks of text from the file, each separated from the one before by
// a fixed separator, with a hard limit on its length. Passing the limit stops the whole file as too large; a text
// layer is never cut short (§8).
import { MAX_PART_NAME, storableText } from './extractor.js';
import { passed } from './unreadable.js';

export class TextLayer {
  private readonly pieces: string[] = [];
  private readonly maxChars: number;
  private size = 0;
  /** Blocks pushed so far: the number of the last one, counted from 1. */
  blocks = 0;

  constructor(maxChars: number) {
    this.maxChars = maxChars;
  }

  get length(): number {
    return this.size;
  }

  /**
   * Appends a block; when the layer already holds text, `separator` goes first. Returns the block's
   * [start, end) in UTF-16 code units. An empty block adds nothing and sits at the current end.
   */
  push(block: string, separator: string): [number, number] {
    if (!block) return [this.size, this.size];
    const gap = this.size > 0 ? separator : '';
    const next = this.size + gap.length + block.length;
    if (next > this.maxChars) throw passed('maxTextChars', this.maxChars, null);
    if (gap) this.pieces.push(gap);
    this.pieces.push(block);
    const start = this.size + gap.length;
    this.size = next;
    this.blocks++;
    return [start, next];
  }

  text(): string {
    return this.pieces.join('');
  }
}

// C0 controls other than tab and line feed (carriage returns are handled by each extractor first), DEL, and the two
// noncharacters XML never allows. None of them shows. A rule of the office extractors (part of their version).
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g;

/** Text from a file made safe to store: no invisible control characters, then the interface's storableText. */
export function cleanText(text: string): string {
  return storableText(text.replace(INVISIBLE, ''));
}

/** A paragraph as stored: its lines without the blank ones, so a blank line only ever separates two blocks. */
export function withoutBlankLines(text: string): string {
  return text
    .split('\n')
    .filter(line => line.trim() !== '')
    .join('\n');
}

/** Text that must stay on one line of the layer (a table cell): tabs and line breaks become spaces. */
export function oneLine(text: string): string {
  return text.replace(/\r\n|[\r\n\t]/g, ' ');
}

/** A short name from text (a heading's words): on one line, trimmed, at most `max` code units, no pair split. */
export function shortName(text: string, max = MAX_PART_NAME): string {
  const line = oneLine(text).trim();
  if (line.length <= max) return line;
  const cut = /[\uD800-\uDBFF]/.test(line[max - 1]!) ? max - 1 : max;
  return line.slice(0, cut);
}
