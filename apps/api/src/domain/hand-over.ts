// The hand-over outline of a context pack: its records sorted under five headings. Pure functions; no AI takes part.
import type { ContextPackManifest, HandOver } from '@poii/contracts';
import type { PackRecord } from './context-pack.js';

const BUILT = ['implemented', 'observed'];

export function buildHandOver(records: PackRecord[], manifest: ContextPackManifest, withheldRecords: number): HandOver {
  const out: HandOver = {
    meant: [], decided: [], replaced: [], turnedDown: [], exists: [], checked: [], missing: [],
    leftOut: { records: withheldRecords, sourcesExcluded: manifest.excluded.length, sourcesUnavailable: manifest.unavailable.length },
  };
  for (const r of records) {
    if (r.reviewState === 'rejected') {
      out.turnedDown.push(r.id);
      continue;
    }
    const waiting = r.reviewState === 'candidate';
    if (!waiting && !r.current) {
      out.replaced.push({ recordId: r.id, byRecordId: r.supersededByReviewState === 'confirmed' ? r.supersededByRecordId : null });
      continue;
    }
    const reasons: HandOver['missing'][number]['reasons'] = [];
    if (r.kind === 'question') reasons.push('open_question');
    if (waiting) reasons.push('awaiting_review');
    else {
      const built = BUILT.includes(r.lifecycleStatus);
      const seen = r.times.observedAtStatus === 'known' ? r.times.observedAt : null;
      if (r.kind === 'requirement') out.meant.push(r.id);
      if (r.kind === 'decision') out.decided.push(r.id);
      if (r.kind === 'fact' || (built && r.kind !== 'question')) out.exists.push(r.id);
      if (seen) out.checked.push({ recordId: r.id, observedAt: seen });
      if (r.kind === 'requirement' || r.kind === 'decision') {
        if (r.lifecycleStatus === 'unknown') reasons.push('stage_unknown');
        else if (!built) reasons.push('not_built');
        else if (!seen) reasons.push('not_seen_working');
      }
    }
    if (r.evidence.some(e => e.status === 'unavailable' || e.anchorResult === 'lost')) reasons.push('evidence_missing');
    if (reasons.length) out.missing.push({ recordId: r.id, reasons });
  }
  return out;
}

const MISSING_WORDS: Record<HandOver['missing'][number]['reasons'][number], string> = {
  open_question: 'an open question',
  awaiting_review: 'awaiting review, not confirmed',
  not_built: 'not recorded as implemented',
  stage_unknown: 'its stage is not known',
  not_seen_working: 'recorded as implemented, and nobody recorded seeing it work',
  evidence_missing: 'a passage it quotes is gone',
};

/** The five headings, before the full records. `selection` is the pack's own, to say which records it took in. */
export function handOverMarkdown(handOver: HandOver, records: PackRecord[], selection: Record<string, unknown>): string[] {
  const titles = new Map(records.map(r => [r.id, r.title.replace(/\s+/g, ' ').trim()]));
  const ended = new Map(records.flatMap(r => (r.times.endedAt ? [[r.id, ` — ended ${r.times.endedAt}`] as const] : [])));
  const line = (id: string, more = '') => `- ${titles.get(id) ?? '(not in this pack)'} — record \`${id}\`${ended.get(id) ?? ''}${more}`;
  const states = Array.isArray(selection.reviewStates) && selection.reviewStates.length ? selection.reviewStates.join(', ') : 'any';
  const section = (heading: string, lines: string[], none: string) => [`### ${heading}`, '', ...(lines.length ? lines : [none]), ''];
  const { leftOut } = handOver;
  return [
    '## Hand-over', '',
    'POII sorted the records of this pack under five headings. It added nothing to them. The full records, with their evidence, are below.', '',
    ...section('1. What was meant', handOver.meant.map(id => line(id)), 'No requirement in this pack.'),
    ...section('2. What was decided and replaced', [
      ...handOver.decided.map(id => line(id)),
      ...handOver.replaced.map(r => line(r.recordId, r.byRecordId ? ` — replaced by \`${r.byRecordId}\`` : ' — replaced')),
      ...handOver.turnedDown.map(id => line(id, ' — turned down')),
    ], 'No decision in this pack.'),
    ...section('3. What exists', handOver.exists.map(id => line(id)), 'Nothing in this pack is recorded as existing.'),
    ...section('4. What was checked', handOver.checked.map(c => line(c.recordId, ` — seen in practice ${c.observedAt}`)), 'Nobody recorded seeing any of this in practice.'),
    ...section('5. What is missing', [
      ...handOver.missing.map(m => line(m.recordId, ` — ${m.reasons.map(r => MISSING_WORDS[r]).join('; ')}`)),
      ...(leftOut.records ? [`- Records withheld from this pack: ${leftOut.records}`] : []),
      ...(leftOut.sourcesExcluded ? [`- Sources left out: ${leftOut.sourcesExcluded}, named under "Excluded"`] : []),
      ...(leftOut.sourcesUnavailable ? [`- Sources that could not be included: ${leftOut.sourcesUnavailable}, named under "Unavailable"`] : []),
    ], 'The records in this pack name nothing missing.'),
    `This pack took in records with review state: ${states}. What nobody recorded in POII is not in it.`, '',
  ];
}
