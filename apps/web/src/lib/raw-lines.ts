// Raw, a line at a time (ADR-0023 §8, components/RawLines.tsx): how a page of a raw export is cut so that its lines can be
// numbered, its fields' names told apart and the words the reading view marks shown. The text itself never changes.
//
// Pure and with no imports: it runs in the browser too. Unit-tested in test/raw-views.test.ts.

/** A line of a page of Raw, its line break with it: `quoted` holds the words the reading view marks, `key` how far its field's name goes. */
export type RawLine = { text: string; quoted: boolean; words: [number, number] | null; key: [number, number] | null };

/** A page with more lines is drawn as one run of text: each line has an element of its own, which weighs 50 bytes. */
export const RAW_LINES_MAX = 400;
/** A longer line (an export written on one line) is not filled as a whole: only the quoted words in it are. */
export const RAW_LINE_FILLED = 1200;

/** Quoted words as a JSON string spells them: with its own characters, or every character past ASCII as \uXXXX. */
function spellings(words: string): string[] {
  const plain = JSON.stringify(words).slice(1, -1);
  const ascii = plain.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return ascii === plain ? [plain] : [plain, ascii];
}

/**
 * A page of Raw line by line, exactly: the lines put together are `text`. Null when it has too many lines to draw each
 * on its own. A field's name is only taken where a line opens with one, which JSON allows nowhere but outside a
 * string; the first line of a later page (`midway`) may begin inside one, so it has none.
 */
export function rawLines(text: string, quoted: readonly string[], midway: boolean): RawLine[] | null {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (lines.length > RAW_LINES_MAX) return null;
  const found = quoted.flatMap(words => {
    for (const spelled of spellings(words)) {
      const at = text.indexOf(spelled);
      if (at >= 0) return [[at, at + spelled.length] as const];
    }
    return [];
  });
  let start = 0;
  return lines.map((line, i) => {
    const from = start;
    start += line.length;
    // A JSON string never spans lines, so the words found are all on the line they start on.
    const here = found.find(([a]) => a >= from && a < start);
    const name = midway && i === 0 ? null : /^(\s*)("(?:[^"\\]|\\.)*")\s*:/.exec(line);
    return {
      text: line,
      quoted: !!here && line.length <= RAW_LINE_FILLED,
      words: here && line.length > RAW_LINE_FILLED ? [here[0] - from, Math.min(here[1], start) - from] : null,
      key: name ? [name[1]!.length, name[1]!.length + name[2]!.length] : null,
    };
  });
}
