// Rounds of API calls for the page budget check (test/page-budgets.budget.ts): a round is a set of calls that start
// together; a call that starts after another has ended may have waited for it, so it is in a later round. The
// counting proxy holds every answer 60 ms (test/budget-proxy.mjs), so calls that start together overlap.
export type BudgetCall = { method: string; path: string; status: number; error?: string | null; bytes: number; start: number; end: number };

/** Each call's round: one more than the latest round of the calls that ended before it started. */
export function rounds(calls: BudgetCall[]): number[] {
  const order = [...calls].sort((a, b) => a.start - b.start);
  const round = new Map<BudgetCall, number>();
  for (const c of order) round.set(c, 1 + Math.max(0, ...order.filter(d => d !== c && d.end <= c.start).map(d => round.get(d) ?? 0)));
  return calls.map(c => round.get(c)!);
}

/** An API answer that means the page is broken: 500 or above, except AI switched off (503 `ai_disabled`), which pages say in words. */
export function brokenAnswer(call: BudgetCall): boolean {
  return call.status >= 500 && !(call.status === 503 && call.error === 'ai_disabled');
}
