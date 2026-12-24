import type { PackCheckResponse } from '@poii/contracts';

/** What follows "Yes." or "No." under "Is this pack still current?". Pure, unit-tested in test/pack-check.test.ts. */
export function packCheckSentence(answer: Pick<PackCheckResponse, 'stillCurrent' | 'recordCount' | 'changedCount' | 'addedCount'>): string {
  if (answer.stillCurrent) return 'None of its records changed since it was made, and the same choices would add none.';
  const parts: string[] = [];
  if (answer.changedCount) {
    parts.push(answer.recordCount === 1 ? 'Its one record changed since it was made.' : `${answer.changedCount} of its ${answer.recordCount} records changed since it was made.`);
  }
  if (answer.addedCount) {
    parts.push(`The same choices would now take in ${answer.addedCount} ${answer.addedCount === 1 ? 'record' : 'records'} that it does not hold.`);
  }
  return parts.join(' ');
}
