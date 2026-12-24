// The Reader's "Details" panel (ADR-0023 §5: the details page folds into the Reader): what the panel says about a
// source, as plain data. Pure, no React. The panel only shows; nothing in it changes the source.
import type { RevisionMeta, RevisionView, SourceDetail } from '@poii/contracts';

/** `?details=1`: the panel is open. Anything else leaves it closed. */
export function detailsParam(value: string | undefined): boolean {
  return value === '1';
}

/**
 * A media type in words (ADR-0023 §6: words first; the type itself sits under "Technical details"). The types POII
 * stores text as; anything else is shown as it is, since a made-up word would say less than the type does.
 */
export function formatWords(mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  switch (type) {
    case 'text/plain':
      return 'Plain text';
    case 'text/markdown':
      return 'Markdown text';
    case 'application/json':
      return 'JSON';
    case 'text/html':
      return 'HTML, kept as text';
    case 'text/csv':
      return 'A table as text (CSV)';
    default:
      return mediaType;
  }
}

export type OriginEntry = { name: string; value: string };

/**
 * What the source's origin recorded, entry by entry, as the details page lists it: every entry with a value, a text
 * as it is and anything else as JSON. Shown under "Technical details"; the words above it come from `whereFrom`.
 */
export function originEntries(origin: Record<string, unknown> | null | undefined): OriginEntry[] {
  return Object.entries(origin ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([name, v]) => ({ name, value: typeof v === 'string' ? v : JSON.stringify(v) }));
}

/** A value longer than this is folded behind its length, so a list of hundreds of message ids does not fill the panel. */
export const LONG_VALUE = 240;

export type VersionRow = {
  id: string;
  no: number;
  createdAt: string;
  note: string | null;
  /** The source's newest version. */
  newest: boolean;
  /** The version being read. */
  reading: boolean;
};

/** The versions of a source, newest first, as the details page orders them. */
export function versionRows(revisions: readonly RevisionMeta[], newestId: string, readingId: string): VersionRow[] {
  return revisions
    .slice()
    .sort((a, b) => b.revisionNo - a.revisionNo)
    .map(r => ({ id: r.id, no: r.revisionNo, createdAt: r.createdAt, note: r.note, newest: r.id === newestId, reading: r.id === readingId }));
}

/**
 * Details' source with its newest text: the API leaves it out when the Reader reads that version (`text=0`,
 * `textLeftOut`; owner's page budget, the text once a page), so it is the reading's. Null when the API left it out
 * but the reading is of another version (a new version saved between the two calls): the Reader reads the source
 * again rather than show it without its text.
 */
export function withReadingText(details: { source: SourceDetail; textLeftOut: boolean }, read: RevisionView): { ok: true; data: SourceDetail } | null {
  const { source } = details;
  if (!details.textLeftOut) return { ok: true, data: source };
  if (read.id !== source.currentRevision.id) return null;
  return { ok: true, data: { ...source, currentRevision: { ...source.currentRevision, contentText: read.contentText } } };
}
