// When a record ended, and until when it is meant to hold (ADR-0027, `ended_on` in `recordExtras`). Pure; unit-tested.
type Ends = { endedAt?: string; trueUntil?: string };

const day = (iso: string) => iso.slice(0, 10);

/** The lines a page shows. A date that passed does not end a record by itself: a person says when it did. */
export function endLines({ endedAt, trueUntil }: Ends, now: Date = new Date()): string[] {
  const lines: string[] = [];
  if (endedAt) lines.push(`Ended on ${day(endedAt)}`);
  if (trueUntil) {
    const passed = day(trueUntil) < day(now.toISOString());
    lines.push(passed ? `Was meant to hold until ${day(trueUntil)}. That day has passed.` : `Meant to hold until ${day(trueUntil)}`);
  }
  return lines;
}

/** The short tag in a list: only what makes a reader stop. */
export function endTag({ endedAt, trueUntil }: Ends, now: Date = new Date()): string | null {
  if (endedAt) return `Ended ${day(endedAt)}`;
  return trueUntil && day(trueUntil) < day(now.toISOString()) ? `Meant until ${day(trueUntil)}` : null;
}
