/**
 * Lines in a text: a trailing newline does not start a new line; the empty text has none. Counts by jumping from one
 * newline to the next (indexOf), so the loop runs once per line, never once per character of a value a person sent.
 */
export function countLines(text: string): number {
  if (typeof text !== 'string' || text === '') return 0;
  let lines = 1;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) lines++;
  return text.endsWith('\n') ? lines - 1 : lines;
}
