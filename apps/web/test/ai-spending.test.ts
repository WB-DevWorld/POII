// ADR-0015 §11: the words and figures of AI spending (src/lib/ai-spending.ts), shared by the AI page (the cost of each
// reply, the warning before sending) and the AI spending page (/settings/ai). The page in a browser: ai-caps.spec.ts and
// ai-caps.signin.spec.ts; the API's figures: apps/api/test/ai.reply-cost.api.test.ts and ai.caps.api.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiCapView, AiReplyCost } from '@poii/contracts';
import {
  AI_TIERS, capChangeProblem, capSourceWords, capWarning, changedWords, comparedWords, consentSpendWords, costBasisWords, formatRate, formatUsd, organiseCostWords,
  parseCapForm, pricesAsOf, replyCostLines, retryAfterOf, tierLabel, totalWords,
} from '../src/lib/ai-spending';

/** AI_CAP_MAX_USD of the contracts (the web's unit tests import only types from there). */
const MAX = { daily: 100, monthly: 1000 };

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

const cost: AiReplyCost = {
  callUsd: 0.015576,
  basis: 'reported',
  priceVersion: '2026-12-03',
  cacheReadTokens: 0,
  total: { kind: 'source', id: '01900000-0000-7000-8000-000000000001', totalUsd: 0.028780, estimatedUsd: 0, calls: 2 },
  daily: { capUsd: 2, spentUsd: 0.015576, reservedUsd: 0, remainingUsd: 1.984424, calls: 1, resetsAt: '2026-12-11T00:00:00.000Z' },
  monthly: { capUsd: 20, spentUsd: 0.5, reservedUsd: 0, remainingUsd: 19.5, calls: 9, resetsAt: '2027-01-01T00:00:00.000Z' },
  // ADR-0019 §7: the consent's part, null when the person asked every time.
  consent: null,
};

test('money: small costs keep four decimals, larger ones two, thousands are grouped', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.015576), '$0.0156');
  assert.equal(formatUsd(19.984424), '$19.98');
  assert.equal(formatUsd(1000), '$1,000.00');
  assert.equal(formatUsd(Number.NaN), '—');
});

test('the cost under a reply: this call and how it was found, the source so far, and what is left today and this month', () => {
  const lines = replyCostLines(cost, 'anthropic', { inputTokens: 1834, outputTokens: 412 });
  assert.deepEqual(lines.map(l => l.id), ['call', 'total', 'day', 'month']);
  assert.deepEqual(lines.map(l => l.label), ['This reply', 'AI on this source so far', 'Left today with Anthropic', 'Left this month with Anthropic']);
  assert.equal(lines[0]!.value, '$0.0156, from the usage Anthropic reported (1,834 tokens in, 412 out), at the list prices as of 3 Dec 2026');
  assert.equal(lines[1]!.value, '$0.0288 over 2 AI calls');
  assert.equal(lines[2]!.value, '$1.98 of $2.00; starts again 11 Dec 2026, 00:00 UTC');
  assert.equal(lines[3]!.value, '$19.50 of $20.00; starts again 1 Jan 2027, 00:00 UTC');
});

test('ADR-0018 §4: a reply names the tokens read from the cache, and every cost says which prices it used', () => {
  const cached = replyCostLines({ ...cost, cacheReadTokens: 1024 }, 'anthropic', { inputTokens: 1834, outputTokens: 412, cacheReadTokens: 7 });
  assert.equal(
    cached[0]!.value,
    '$0.0156, from the usage Anthropic reported (1,834 tokens in, 1,024 of them read from the cache, 412 out), at the list prices as of 3 Dec 2026',
    "the cost's own cache reads are named, not the usage's",
  );
  assert.equal(
    replyCostLines({ ...cost, basis: 'estimate', cacheReadTokens: null }, 'openai', { inputTokens: null, outputTokens: null })[0]!.value,
    '$0.0156, an estimate: OpenAI reported no usage, so the most this call could cost is counted, at the list prices as of 3 Dec 2026',
  );
  assert.equal(pricesAsOf('2026-12-03'), 'prices as of 3 Dec 2026');
  assert.equal(formatRate(2.5), '$2.50');
  assert.equal(formatRate(0.125), '$0.125');
  assert.equal(formatRate(0.01), '$0.01');
  assert.equal(formatRate(40), '$40.00');
});

test("ADR-0018 §1 and §3: the tiers by their labels, and a preview priced against the task's own tier", () => {
  assert.deepEqual(AI_TIERS, ['small', 'mid', 'top']);
  assert.deepEqual(AI_TIERS.map(tierLabel), ['Quick', 'Standard', 'Most capable']);
  assert.equal(tierLabel('huge'), 'huge', 'an unknown tier is shown as it is');
  const standard = { tier: 'mid' as const, model: 'claude-sonnet-5-5', estimatedCostUsd: 0.0123 };
  assert.equal(comparedWords(0.0246, standard), 'about twice the cost of Standard (claude-sonnet-5-5, $0.0123)');
  assert.equal(comparedWords(0.0492, standard), 'about 4 times the cost of Standard (claude-sonnet-5-5, $0.0123)');
  assert.equal(comparedWords(0.03075, standard), 'about 2.5 times the cost of Standard (claude-sonnet-5-5, $0.0123)');
  assert.equal(comparedWords(0.000615, standard), 'about 5% of the cost of Standard (claude-sonnet-5-5, $0.0123)');
  assert.equal(comparedWords(0.0124, standard), 'about the same as Standard (claude-sonnet-5-5, $0.0123)');
  assert.equal(comparedWords(0.0123, null), null, 'nothing to compare with');
  assert.equal(comparedWords(0.01, { ...standard, estimatedCostUsd: 0 }), 'Standard would cost $0.00 (claude-sonnet-5-5)');
});

test('estimates are said to be estimates; a refused call says nothing was counted; at the limit nothing is left', () => {
  assert.match(costBasisWords('estimate', 'OpenAI'), /^an estimate: OpenAI reported no usage/);
  assert.match(costBasisWords('not_billed', 'OpenAI'), /nothing is counted: OpenAI refused/);
  assert.equal(costBasisWords('reported', 'OpenAI', { inputTokens: null, outputTokens: null }), 'from the usage OpenAI reported, at the list price');
  assert.equal(totalWords({ ...cost.total, totalUsd: 0.5, estimatedUsd: 0.25, calls: 1 }), '$0.5000 over 1 AI call, of which $0.2500 is an estimate');
  const atCap = replyCostLines({ ...cost, daily: { ...cost.daily, spentUsd: 2, remainingUsd: 0 } }, 'openai');
  assert.equal(atCap[2]!.value, '$0.00 of $2.00; starts again 11 Dec 2026, 00:00 UTC');
});

test('the warning before sending names the limit the estimate would go over: the month first, then the day', () => {
  assert.equal(capWarning({ estimatedCostUsd: 0.05, remainingCapUsd: 10, remainingDailyCapUsd: 1 }), null);
  assert.equal(capWarning({ estimatedCostUsd: 0.05, remainingCapUsd: 10, remainingDailyCapUsd: 0.04 }), 'daily');
  assert.equal(capWarning({ estimatedCostUsd: 0.05, remainingCapUsd: 10, remainingDailyCapUsd: 0 }), 'daily', 'at the daily limit');
  assert.equal(capWarning({ estimatedCostUsd: 0.05, remainingCapUsd: 0.01, remainingDailyCapUsd: 0.01 }), 'monthly', 'both: the month is named');
  assert.equal(capWarning({ estimatedCostUsd: 0.05, remainingCapUsd: 0.05, remainingDailyCapUsd: 0.05 }), null, 'exactly what is left fits');
});

test('the change form: provider, period, whole cents within the bounds, and a password, passed on as typed', () => {
  const ok = parseCapForm(form({ provider: 'openai', period: 'monthly', capUsd: ' $1,000 ', currentPassword: '  spaced password  ' }), MAX);
  assert.deepEqual(ok, { ok: true, body: { provider: 'openai', period: 'monthly', capUsd: 1000, currentPassword: '  spaced password  ' } });
  for (const [amount, usd] of [['0', 0], ['2.5', 2.5], ['2.50', 2.5], ['100', 100], ['$7.05', 7.05]] as const) {
    const parsed = parseCapForm(form({ provider: 'anthropic', period: 'daily', capUsd: amount, currentPassword: 'x' }), MAX);
    assert.ok(parsed.ok && parsed.body.capUsd === usd, `${amount}: ${JSON.stringify(parsed)}`);
  }
  const PW = 'Zq9 typed password';
  const refused: Array<[Record<string, string>, RegExp]> = [
    [{ provider: 'mindmesh', period: 'daily', capUsd: '1', currentPassword: PW }, /Anthropic or OpenAI/],
    [{ provider: 'openai', period: 'weekly', capUsd: '1', currentPassword: PW }, /daily or the monthly/],
    [{ provider: 'openai', period: 'daily', capUsd: '100.01', currentPassword: PW }, /daily limit is at most \$100\.00/],
    [{ provider: 'openai', period: 'monthly', capUsd: '1000.01', currentPassword: PW }, /monthly limit is at most \$1,000\.00/],
    [{ provider: 'openai', period: 'daily', capUsd: '1.005', currentPassword: PW }, /whole cents/],
    [{ provider: 'openai', period: 'daily', capUsd: '-1', currentPassword: PW }, /whole cents/],
    [{ provider: 'openai', period: 'daily', capUsd: 'ten', currentPassword: PW }, /whole cents/],
    [{ provider: 'openai', period: 'daily', capUsd: '', currentPassword: PW }, /whole cents/],
    [{ provider: 'openai', period: 'daily', capUsd: '5', currentPassword: '' }, /Enter your password/],
    [{ provider: 'openai', period: 'daily', capUsd: '5', currentPassword: 'p'.repeat(129) }, /at most 128/],
  ];
  for (const [entries, message] of refused) {
    const parsed = parseCapForm(form(entries), MAX);
    assert.equal(parsed.ok, false, JSON.stringify(entries));
    if (!parsed.ok) {
      assert.match(parsed.message, message);
      if (entries.currentPassword) assert.ok(!parsed.message.includes(entries.currentPassword), 'a refusal never repeats the password');
    }
  }
});

test('the API refusals of a change, in plain words, never with validation details', () => {
  assert.match(capChangeProblem({ code: 'wrong_password', message: 'The password is not right; the cap was not changed' }, MAX).message, /not your password/);
  assert.equal(
    capChangeProblem({ code: 'rate_limited', message: 'Too many password attempts' }, MAX, 7).message,
    'Too many wrong passwords in a short time, so the limit was not changed. Wait 7 seconds, then try again.',
  );
  assert.match(capChangeProblem({ code: 'rate_limited', message: '' }, MAX, 1).message, /Wait 1 second,/);
  assert.match(capChangeProblem({ code: 'caps_need_local_signin', message: '' }, MAX).message, /runs without sign-in/);
  const bounds = capChangeProblem({ code: 'validation_failed', message: 'Invalid', issues: ['capUsd: A daily cap is at most USD 100'] }, MAX);
  assert.match(bounds.message, /from \$0 to \$100\.00 a day or \$1,000\.00 a month/);
  assert.equal(bounds.issues, undefined);
  assert.match(capChangeProblem({ code: 'role_not_allowed', message: '' }, MAX).message, /Only the owner/);
  assert.deepEqual(capChangeProblem({ code: 'api_unreachable', message: 'The API could not be reached.', requestId: 'r1' }, MAX), {
    code: 'api_unreachable', message: 'The API could not be reached.', requestId: 'r1',
  });
  assert.equal(retryAfterOf({ error: 'rate_limited', details: { retryAfterSeconds: 4 } }), 4);
  assert.equal(retryAfterOf({ error: 'rate_limited' }), null);
  assert.equal(retryAfterOf(null), null);
});

test('where a limit comes from, and the message after a change', () => {
  const stored: AiCapView = {
    provider: 'anthropic', period: 'daily', capUsd: 5, source: 'stored', settingCapUsd: 2, changedAt: '2026-12-03T10:15:00.000Z', changedByActorId: null,
  };
  assert.equal(capSourceWords(stored, 'Sam Owner'), 'set by Sam Owner on 3 Dec 2026, 10:15 UTC (server setting $2.00)');
  assert.equal(capSourceWords({ ...stored, source: 'setting', changedAt: null }, null), 'the server setting');
  assert.equal(changedWords([stored], 'anthropic', 'daily'), 'The Anthropic daily limit is now $5.00.');
  assert.equal(changedWords([{ ...stored, capUsd: 0 }], 'anthropic', 'daily'), 'The Anthropic daily limit is now $0.00: AI with it is stopped for the period.');
});

test('ADR-0019 §7: under an approval the reply also says what the approval spent and what is left of its own limit', () => {
  const consent = { ceilingUsd: 1, spentUsd: 0.015576, estimatedUsd: 0, remainingUsd: 0.984424 };
  const lines = replyCostLines({ ...cost, consent }, 'anthropic', { inputTokens: 1834, outputTokens: 412 });
  assert.deepEqual(lines.map(l => l.id), ['call', 'consent', 'total', 'day', 'month']);
  assert.deepEqual(lines[1], { id: 'consent', label: 'Under your approval', value: '$0.0156 spent; $0.9844 left of its limit of $1.00' });
  assert.equal(
    consentSpendWords({ ceilingUsd: null, spentUsd: 0.42, estimatedUsd: 0.4, remainingUsd: null }),
    '$0.4200 spent, of which $0.4000 is an estimate; it has no spending limit of its own; the daily and monthly limits still apply',
  );
  assert.equal(consentSpendWords({ ceilingUsd: 0.01, spentUsd: 0.01, estimatedUsd: 0, remainingUsd: 0 }), '$0.0100 spent; $0.00 left of its limit of $0.0100');
  assert.deepEqual(replyCostLines(cost, 'anthropic').map(l => l.id), ['call', 'total', 'day', 'month'], 'asking every time: no approval line');
});

test('ADR-0021 §8: the cost of organising per 100 conversations, what it rests on, and the calls for deleted conversations named apart', () => {
  const none = { sources: 0, requests: 0, costUsd: 0, estimatedUsd: 0, per100Usd: null, deletedSources: { requests: 0, costUsd: 0 } };
  assert.deepEqual(organiseCostWords(none), { per100: 'Not known yet', basis: 'No conversation was sent for organising in this period.', apart: null });
  const two = { sources: 2, requests: 3, costUsd: 0.0036, estimatedUsd: 0.001, per100Usd: 0.18, deletedSources: { requests: 0, costUsd: 0 } };
  assert.deepEqual(organiseCostWords(two), {
    per100: '$0.1800',
    basis: '2 conversations organised over 3 AI calls, $0.0036 in all, of which $0.0010 is an estimate.',
    apart: null,
  });
  const one = { ...two, sources: 1, requests: 1, estimatedUsd: 0, per100Usd: 1.25, deletedSources: { requests: 1, costUsd: 0.0012 } };
  const words = organiseCostWords(one);
  assert.equal(words.per100, '$1.25');
  assert.equal(words.basis, '1 conversation organised over 1 AI call, $0.0036 in all.');
  assert.equal(words.apart, 'Not in the figure: 1 AI call for conversations deleted since, $0.0012.');
  // Only deleted conversations in the period: no figure, and the calls still named.
  assert.equal(organiseCostWords({ ...none, deletedSources: { requests: 2, costUsd: 0.002 } }).apart, 'Not in the figure: 2 AI calls for conversations deleted since, $0.0020.');
});
