// The quoted words a list row shows (ADR-0023 §6: a record is shown with the quote it came from). Rows stay short:
// whitespace collapsed, at most QUOTE_CHARS characters, cut at a word past the halfway mark, ending with "…". The
// record's page and the source show the whole passage.

export const QUOTE_CHARS = 240;

export function shortQuote(text: string, max = QUOTE_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
