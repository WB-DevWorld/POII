// CSV as RFC 4180 has it: every field quoted, quotes doubled, CRLF after each line.

/** A spreadsheet runs a cell that starts with one of these as a formula; a quote mark in front makes it plain text. */
const FORMULA = /^[=+\-@\t\r]/;

export function csvLine(fields: readonly unknown[]): string {
  return `${fields.map(field => {
    const text = field === null || field === undefined ? '' : String(field);
    return `"${(FORMULA.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
  }).join(',')}\r\n`;
}
