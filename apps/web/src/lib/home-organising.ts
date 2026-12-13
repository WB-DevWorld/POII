// Home's line for the organising suggestions that wait (ADR-0021 §10, ADR-0014 §2: separate facts, shown separately):
// labels, new labels and filings an AI suggested when a person asked, or an agent suggested with a token. They are not
// records, so they are counted apart from "Waiting for review". The count is All suggestions' own: `total` of
// GET /v1/suggestions (state `suggested`). Plain functions with no 'use client', unit-tested in
// test/home-organising.test.ts.

/** "12 suggestions for labels and folders wait for a person to confirm or reject them." */
export function organisingWaitingWords(n: number): string {
  return n === 1
    ? '1 suggestion for labels and folders waits for a person to confirm or reject it.'
    : `${n} suggestions for labels and folders wait for a person to confirm or reject them.`;
}
