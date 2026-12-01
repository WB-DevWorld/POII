// ADR-0015 §6, recognition level 2: the same text after normalisation. Pure.
//
// Two texts that differ only in how they were saved (Windows or old Mac line endings, composed or decomposed
// accents, spaces versus tabs, spaces at the end of lines, blank lines around the text) normalise to the same
// string, so their normalised hashes match. Nothing else changes: case, punctuation, words and line breaks inside
// the text stay. The stored text is never changed; only the hash of the normalised form is kept.
import { sha256Hex } from '../common/util.js';

/**
 * - line endings: `\r\n` and a lone `\r` become `\n`;
 * - Unicode NFC;
 * - every run of spaces and tabs becomes one space;
 * - spaces at the end of every line go;
 * - blank lines at the start and at the end go.
 */
export function normaliseText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .replace(/[ \t]+/g, ' ')
    .replace(/ (?=\n|$)/g, '')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');
}

/** SHA-256 (hex) of the UTF-8 bytes of the normalised text. */
export const normalisedSha256 = (text: string): string => sha256Hex(normaliseText(text));
