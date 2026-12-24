// What makes a revision's text from a held original, and which version of it this POII runs now (ADR-0023 §8).
//
// A revision whose text was made from held bytes names what made it and its version (`text_made_by`,
// `text_made_by_version`, migration 0024). When the importer changes, its version goes up here; nothing stored is
// rewritten by itself. A person can then ask for a new readable copy from the same original
// (RevisionFromOriginalService), and every revision says which version made its text and which one runs now.
//
// Today there is one: the conversation importer, which makes the readable copy of an imported ChatGPT or Claude
// conversation from its raw export. Files that are not text (ADR-0025) add their extractor here.
import type { TextMadeBy } from '@poii/contracts';
import { readableFromRawExport, type ReadableFromRawExport } from '../../domain/export-library.js';

/** The importer that makes a conversation's readable text from its raw export (source.origin.format). */
export const CONVERSATION_TEXT_MADE_BY = 'poii.conversation-import';
/**
 * Its version: of the rendering and of `origin` (source.origin.formatVersion). Raise it whenever the same raw export
 * would render to other text, so that a person can ask for a new readable copy of what was imported before.
 */
export const CONVERSATION_IMPORT_FORMAT_VERSION = 1;

/** One importer or extractor as this POII runs it now: its name, its version, and the text it makes from an original. */
export interface TextMaker {
  name: string;
  version: number;
  make(bytes: Uint8Array): ReadableFromRawExport;
}

const conversationImporter: TextMaker = {
  name: CONVERSATION_TEXT_MADE_BY,
  version: CONVERSATION_IMPORT_FORMAT_VERSION,
  make: readableFromRawExport,
};

export const textMakers = {
  /** The importer or extractor of this name that this POII runs now, or null when it runs none by that name. */
  current(name: string): TextMaker | null {
    return name === conversationImporter.name ? conversationImporter : null;
  },
};

/** What made a revision's text, with the version of it that runs now (absent when this POII does not run it). */
export function withCurrentVersion(made: { name: string; version: number }): TextMadeBy {
  const current = textMakers.current(made.name);
  return current ? { ...made, currentVersion: current.version } : { ...made };
}
