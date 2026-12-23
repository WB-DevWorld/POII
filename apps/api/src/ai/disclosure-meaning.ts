// ADR-0028: what search by meaning may read. "Never send to AI" holds here too, although the model runs on POII's own
// server and nothing is sent anywhere: a never-send source, and every record derived from one, is never given to the model,
// has no vector kept, and is found by its words only. Whether a model at home may read them is the owner's to decide later.
//
// The indexer uses these before it reads anything, again in the transaction that stores a vector, and to remove what no
// longer qualifies; every search uses them once more, so a source marked never-send a moment ago is already left out.
import { sql, type SQL } from 'drizzle-orm';

/** An Ask POII chat in use gets a new revision with every turn: it is read once it has been quiet this long. */
export const CHAT_QUIET_MINUTES = 30;

/** For `source s` with its revision `r`: it may be read, and the revision is its newest. */
export const sourceQualifies: SQL = sql`(s.ai_allowed
  AND NOT EXISTS (SELECT 1 FROM source_revision newer WHERE newer.source_id = s.id AND newer.revision_no > r.revision_no))`;

/** For `record rec`: its stored flag and, independently, every live source it cites (as discloseForAi checks). */
export const recordQualifies: SQL = sql`(rec.ai_allowed AND NOT EXISTS (
  SELECT 1 FROM record_evidence e JOIN source es ON es.id = e.source_id WHERE e.record_id = rec.id AND NOT es.ai_allowed))`;

/** For `meaning_item i`: it was read by the model in use, and what it was read from still qualifies. */
export const itemQualifies = (model: string): SQL => sql`(i.model = ${model} AND (
  EXISTS (SELECT 1 FROM source s JOIN source_revision r ON r.source_id = s.id WHERE s.id = i.source_id AND r.id = i.revision_id AND ${sourceQualifies})
  OR EXISTS (SELECT 1 FROM record rec WHERE rec.id = i.record_id AND rec.version_no = i.record_version_no AND ${recordQualifies})))`;
