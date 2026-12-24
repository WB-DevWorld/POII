// Pure helpers for the Export page's list of earlier exports (no React, no fetch), unit-tested in
// test/export-runs.test.ts. A row leads with what the export holds or the title a person gave it, never with its kind,
// its id or a code (ADR-0023 §6); the kind is a plain-word tag (lib/labels exportKindTerms) and the rest sits under
// "Technical details".
import { isAgentInstructionsManifest } from './agent-instructions';

export type ExportRun = {
  id: string;
  kind: 'context_pack' | 'backup';
  formatVersion: number;
  createdAt: string;
  contentSha256: string;
  manifest: Record<string, unknown>;
};

/** The code of exportKindTerms: the stored kind, except that agent instructions are told apart by the manifest's format. */
export function exportKindCode(run: Pick<ExportRun, 'kind' | 'manifest'>): string {
  return isAgentInstructionsManifest(run.manifest) ? 'agent_instructions' : run.kind;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function count(manifest: Record<string, unknown>, name: string): number | null {
  const value = manifest[name];
  // A listed export (GET /v1/exports?view=summary) gives each list as how many it holds.
  return Array.isArray(value) ? value.length : typeof value === 'number' ? value : null;
}

/** The title a person gave a context pack when making it, if any. */
function givenTitle(manifest: Record<string, unknown>): string | null {
  const selection = manifest.selection;
  if (!selection || typeof selection !== 'object') return null;
  const title = (selection as Record<string, unknown>).title;
  return typeof title === 'string' && title.trim() ? title.trim() : null;
}

/** Who a context pack was made for, in words; null for an export that is not a pack. */
export function exportRunFor(run: Pick<ExportRun, 'kind' | 'manifest'>): string | null {
  if (exportKindCode(run) !== 'context_pack') return null;
  return run.manifest.destination === 'ai' ? 'for an AI' : run.manifest.destination === 'person' ? 'for a person' : null;
}

/** What a row leads with: the pack's own title, or else what the export holds and who it is for. */
export function exportRunTitle(run: Pick<ExportRun, 'kind' | 'manifest'>): string {
  const code = exportKindCode(run);
  if (code === 'agent_instructions') {
    const included = count(run.manifest, 'included');
    return `${included === null ? 'Decisions and requirements' : plural(included, 'decision or requirement', 'decisions and requirements')} for a coding agent`;
  }
  if (code === 'backup') return 'Everything in the workspace';
  const title = givenTitle(run.manifest);
  if (title) return title;
  const records = typeof run.manifest.recordCount === 'number' ? plural(run.manifest.recordCount, 'record', 'records') : 'Records';
  return `${records} ${exportRunFor(run) ?? 'in a file'}`;
}

/** What the export took in and left out, in the words of the pack's own headings; null when the export does not say. */
export function exportRunHolds(run: Pick<ExportRun, 'kind' | 'manifest'>): string | null {
  const included = count(run.manifest, 'included');
  if (exportKindCode(run) === 'agent_instructions') {
    const withheld = count(run.manifest, 'withheld') ?? 0;
    return withheld ? `${plural(withheld, 'more is', 'more are')} withheld: never sent to AI` : 'nothing withheld';
  }
  if (included === null) return null;
  return [
    `${plural(included, 'source', 'sources')} included`,
    `${count(run.manifest, 'excluded') ?? 0} left out`,
    `${count(run.manifest, 'unavailable') ?? 0} could not be included`,
  ].join(' · ');
}
