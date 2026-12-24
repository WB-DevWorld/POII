// The passage an answer's numbered chip stands for, for the evidence read with a chat (ChatEvidenceView). Pure.
import type { ChatCitationView } from '@poii/contracts';

type Statement = { citations: readonly ChatCitationView[] };
export type CitedPassage = { sourceId: string; revisionId: string; startChar: number; endChar: number };

/** What makes two citations one place, as the web numbers them (apps/web/src/lib/ai-ask.ts numberedPlaces). */
function placeKey(c: ChatCitationView): string {
  const where = !c.available ? 'gone'
    : c.recordId ? `record ${c.recordId}`
      : c.sourceId && c.revisionId && c.startChar !== null && c.endChar !== null ? `passage ${c.revisionId} ${c.startChar}-${c.endChar}`
        : c.title ? `${c.title} ${c.revisionNo ?? ''}` : 'gone';
  return `${where}\u0000${c.quote ?? ''}`;
}

/**
 * The place numbered `cite` (the first place cited is 1, then the next new one), else the first; null when it is a record
 * or is gone. The web shows what is read for it only at the same characters, so a difference in numbering shows less,
 * never the wrong words.
 */
export function citedPassage(statements: readonly Statement[], cite = 1): CitedPassage | null {
  const places = [...new Map(statements.flatMap(s => s.citations).reverse().map(c => [placeKey(c), c])).values()].reverse();
  const c = places[cite - 1] ?? places[0];
  if (!c?.available || c.recordId || !c.sourceId || !c.revisionId || c.startChar === null || c.endChar === null) return null;
  return { sourceId: c.sourceId, revisionId: c.revisionId, startChar: c.startChar, endChar: c.endChar };
}
