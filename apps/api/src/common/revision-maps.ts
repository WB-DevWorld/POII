// ADR-0025 §3: the maps of files' revisions (source_revision_part), read to work out the place of a span
// (domain/place.ts). Only a file's revision (one with a read state) has a map; a text revision has none, and reading
// it costs no query when the caller already knows the revision is text.
import type { Place } from '@poii/contracts';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { sourceRevision, sourceRevisionPart } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import { placeNeedsText, placeOf, type MapPart } from '../domain/place.js';

const PART_FIELDS = {
  kind: sourceRevisionPart.kind,
  number: sourceRevisionPart.number,
  name: sourceRevisionPart.name,
  startChar: sourceRevisionPart.startChar,
  endChar: sourceRevisionPart.endChar,
  state: sourceRevisionPart.state,
  lineRuns: sourceRevisionPart.lineRuns,
};

/** The map of one revision that is known to be a file, in order. */
export async function loadRevisionMap(exec: Exec, revisionId: string): Promise<MapPart[]> {
  return exec.select(PART_FIELDS).from(sourceRevisionPart)
    .where(eq(sourceRevisionPart.revisionId, revisionId)).orderBy(asc(sourceRevisionPart.ordinal));
}

/**
 * The maps of those of `revisionIds` that are files, by revision id (an empty map for a file with no parts, such as a
 * Word file without headings). A text revision has no entry. One query.
 */
export async function loadRevisionMaps(exec: Exec, revisionIds: readonly string[]): Promise<Map<string, MapPart[]>> {
  const maps = new Map<string, MapPart[]>();
  if (!revisionIds.length) return maps;
  const rows = await exec.select({ revisionId: sourceRevision.id, part: PART_FIELDS }).from(sourceRevision)
    .leftJoin(sourceRevisionPart, eq(sourceRevisionPart.revisionId, sourceRevision.id))
    .where(and(inArray(sourceRevision.id, [...new Set(revisionIds)]), isNotNull(sourceRevision.readState)))
    .orderBy(asc(sourceRevision.id), asc(sourceRevisionPart.ordinal));
  for (const { revisionId, part } of rows) {
    const map = maps.get(revisionId) ?? [];
    // A file with no parts comes back once, with no part.
    if (part && part.kind !== null) map.push(part as MapPart);
    maps.set(revisionId, map);
  }
  return maps;
}

/**
 * The places of spans of one file's revision, for a caller that does not hold its text (search): only as much of the
 * text as a sheet's cells or a paragraph's number need is read, once for all the spans. Undefined for a span with no
 * place.
 */
export async function placesIn(
  exec: Exec, revisionId: string, map: readonly MapPart[], spans: ReadonlyArray<{ startChar: number; endChar: number }>,
): Promise<Array<Place | undefined>> {
  let text = '';
  const reach = Math.max(0, ...spans.filter(s => placeNeedsText(map, s.startChar, s.endChar)).map(s => s.endChar));
  if (reach > 0) {
    // left() counts characters, each one or two UTF-16 code units, so this holds at least the first `reach` code units.
    const row = (await exec.select({ text: sql<string>`left(${sourceRevision.contentText}, ${reach})` }).from(sourceRevision)
      .where(eq(sourceRevision.id, revisionId)))[0];
    text = row?.text ?? '';
  }
  return spans.map(s => placeOf(map, text, s.startChar, s.endChar) ?? undefined);
}
