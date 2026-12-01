// A short, made-up conversation an empty workspace can try POII on (ADR-0015 §3, the Start screen). Fictional:
// no real person, project or company. It uses the conversation importer's layout, so the reading view shows it
// as a chat. Exactly one suggestion is made with it; the person marks the open question themselves.

export const SAMPLE_TITLE = 'Sample: choosing a backup time';

export const SAMPLE_DECISION = 'Agreed: we run the nightly backup at 02:30 UTC.';
export const SAMPLE_QUESTION = 'Open question: who checks that the backup actually worked?';

export const SAMPLE_CONVERSATION = [
  `# ${SAMPLE_TITLE}`,
  '',
  'A short, made-up conversation to try POII on. Nothing in it is real.',
  '',
  '### Message 1 · user · Sample person · 2026-01-12T09:00:00.000Z',
  '',
  '> We need to pick a time for the nightly backup of the order database. Any ideas?',
  '',
  '### Message 2 · assistant · Sample assistant · 2026-01-12T09:00:30.000Z',
  '',
  '> Order volume is lowest between 02:00 and 04:00 UTC. A backup at 02:30 UTC would finish well before the morning peak.',
  '',
  '### Message 3 · user · Sample person · 2026-01-12T09:02:00.000Z',
  '',
  `> ${SAMPLE_DECISION}`,
  '>',
  `> ${SAMPLE_QUESTION}`,
  '',
].join('\n');

export function sampleSpan(needle: string): { startChar: number; endChar: number } {
  const startChar = SAMPLE_CONVERSATION.indexOf(needle);
  if (startChar < 0) throw new Error(`The sample does not contain: ${needle}`);
  return { startChar, endChar: startChar + needle.length };
}
