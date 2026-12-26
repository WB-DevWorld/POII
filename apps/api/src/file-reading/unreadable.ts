// Why an office file stops being read, as a code (ADR-0025 §1). Thrown inside the office extractors and turned into a
// state by office.ts; it never leaves them. The message is the code alone: a parser's own message may quote the file,
// and logs and error reports carry codes only (§7).
import type { LimitName, PassedLimit, ReadReason } from './extractor.js';

export type StopReason = 'locked' | 'damaged' | 'too_large' | 'type_not_read';

export class Unreadable extends Error {
  readonly reason: StopReason;
  readonly limit: PassedLimit | null;

  constructor(reason: StopReason, limit: PassedLimit | null = null) {
    super(reason);
    this.name = 'Unreadable';
    this.reason = reason;
    this.limit = limit;
  }
}

export const damaged = (): Unreadable => new Unreadable('damaged');

/** `found` is the file's own figure when it is known, null when reading stopped as soon as the limit was passed. */
export const passed = (name: LimitName, allowed: number, found: number | null): Unreadable =>
  new Unreadable('too_large', { name, allowed, found });

export type { ReadReason };
