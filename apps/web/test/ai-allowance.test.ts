// ADR-0022: the words and the form of an approver's own AI allowance (src/lib/ai-allowance.ts), on People and AI
// spending. The pages in a browser: ai-allowance.signin.spec.ts; the API: apps/api/test/ai.allowance.api.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiAllowanceView } from '@poii/contracts';
import {
  ALLOWANCE_NEEDS_SIGNIN, allowanceFormValues, allowanceLine, allowanceProblem, allowanceSavedWords, capField, capScopeOf, explainOwnLimit,
  formatLimit, parseAllowanceForm,
} from '../src/lib/ai-allowance';
import { explainAiCode } from '../src/app/sources/[id]/ai/logic';

/** AI_CAP_MAX_USD.daily and AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD of the contracts (the unit tests import only types). */
const MAX_DAILY = 100;
const DEFAULT_DAILY = 1;

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

const view = (over: Partial<AiAllowanceView> = {}): AiAllowanceView => ({
  actorId: '01900000-0000-7000-8000-000000000002',
  state: 'on',
  topTierAllowed: false,
  allowedAt: '2026-12-04T09:00:00.000Z',
  changedAt: '2026-12-04T09:00:00.000Z',
  changedByActorId: '01900000-0000-7000-8000-000000000001',
  providers: [
    { provider: 'anthropic', dailyCapUsd: 1, spentUsd: 0.6, reservedUsd: 0, remainingUsd: 0.4, calls: 2 },
    { provider: 'openai', dailyCapUsd: 0, spentUsd: 0, reservedUsd: 0, remainingUsd: 0, calls: 0 },
  ],
  day: '2026-12-04',
  dayResetsAt: '2026-12-05T00:00:00.000Z',
  ...over,
});

test('the one line on People: "No AI", or the limits, what is left and Most capable', () => {
  assert.equal(allowanceLine(view({ state: 'off' })), 'No AI');
  assert.equal(
    allowanceLine(view()),
    'AI allowed: Anthropic $1.00 a day ($0.4000 left today), OpenAI $0.00 a day; Most capable not allowed',
  );
  assert.match(allowanceLine(view({ topTierAllowed: true })), /Most capable allowed$/);
});

test('the form shows the default the first time, and the stored limits after, also once taken away', () => {
  const never = view({ state: 'off', allowedAt: null, changedAt: null, changedByActorId: null, providers: view().providers.map(p => ({ ...p, dailyCapUsd: 0 })) });
  assert.deepEqual(allowanceFormValues(never, DEFAULT_DAILY), { dailyCapUsd: { anthropic: '1.00', openai: '1.00' }, topTierAllowed: false });
  assert.deepEqual(allowanceFormValues(view({ topTierAllowed: true }), DEFAULT_DAILY), { dailyCapUsd: { anthropic: '1.00', openai: '0.00' }, topTierAllowed: true });
  assert.deepEqual(allowanceFormValues(view({ state: 'off' }), DEFAULT_DAILY).dailyCapUsd, { anthropic: '1.00', openai: '0.00' });
});

test('the form is read and checked before the password goes anywhere', () => {
  const good = { [capField('anthropic')]: '2.50', [capField('openai')]: '$0', currentPassword: ' secret with spaces ' };
  assert.deepEqual(parseAllowanceForm(form(good), MAX_DAILY), {
    ok: true,
    body: { dailyCapUsd: { anthropic: 2.5, openai: 0 }, topTierAllowed: false, currentPassword: ' secret with spaces ' },
  });
  const top = parseAllowanceForm(form({ ...good, topTierAllowed: 'on' }), MAX_DAILY);
  assert.equal(top.ok && top.body.topTierAllowed, true);
  for (const [entries, pattern] of [
    [{ ...good, [capField('anthropic')]: '1.234' }, /daily limit for Anthropic in US dollars and whole cents/],
    [{ ...good, [capField('openai')]: '' }, /daily limit for OpenAI/],
    [{ ...good, [capField('openai')]: '-1' }, /from \$0 to \$100\.00/],
    [{ ...good, [capField('anthropic')]: '100.01' }, /at most \$100\.00/],
    [{ ...good, currentPassword: '' }, /Enter your password/],
    [{ ...good, currentPassword: 'x'.repeat(129) }, /at most 128 characters/],
  ] as const) {
    const parsed = parseAllowanceForm(form(entries), MAX_DAILY);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) {
      assert.match(parsed.message, pattern);
      assert.doesNotMatch(parsed.message, /secret/, 'a message never repeats the password');
    }
  }
});

test('the API refusals in plain words, never with the password, keeping the code and the request id', () => {
  const words = (code: string, retry: number | null = null) => allowanceProblem({ code, message: 'raw', requestId: 'r1' }, MAX_DAILY, retry);
  assert.match(words('wrong_password').message, /not your password/);
  assert.match(words('rate_limited', 7).message, /Wait 7 seconds/);
  assert.match(words('rate_limited').message, /Wait 10 seconds/);
  assert.equal(words('ai_allowance_needs_local_signin').message, ALLOWANCE_NEEDS_SIGNIN);
  assert.match(words('ai_allowance_approvers_only').message, /Only an approver/);
  assert.match(words('validation_failed').message, /\$100\.00/);
  assert.match(words('role_not_allowed').message, /Only the owner/);
  assert.match(words('not_found').message, /not in this workspace/);
  assert.equal(words('something_else').message, 'raw');
  assert.deepEqual({ code: words('wrong_password').code, requestId: words('wrong_password').requestId }, { code: 'wrong_password', requestId: 'r1' });
});

test('a limit is shown in whole cents', () => {
  assert.deepEqual([formatLimit(0.5), formatLimit(2.5), formatLimit(100), formatLimit(0), formatLimit(Number.NaN)], ['$0.50', '$2.50', '$100.00', '$0.00', '—']);
  assert.match(allowanceLine(view({ providers: [{ ...view().providers[0]!, dailyCapUsd: 0.5, remainingUsd: 0.5 }] })), /Anthropic \$0\.50 a day/);
});

test('after saving: the limits, Most capable, and from when', () => {
  assert.equal(
    allowanceSavedWords(view({ topTierAllowed: true })),
    'AI is allowed: Anthropic $1.00 a day, OpenAI $0.00 a day; Most capable allowed. It applies from their next AI call.',
  );
});

test('a cap_reached on the person’s own daily limit says so (ADR-0022 §3); the workspace’s keeps its words', () => {
  assert.equal(capScopeOf({ error: 'cap_reached', details: { scope: 'person' } }), 'person');
  assert.equal(capScopeOf({ error: 'cap_reached', details: { scope: 'workspace' } }), 'workspace');
  assert.equal(capScopeOf({ error: 'cap_reached', details: { scope: 'other' } }), null);
  assert.equal(capScopeOf(null), null);
  assert.match(explainOwnLimit('cap_reached', 'person')!, /Your own daily limit/);
  assert.match(explainOwnLimit('cap_reached', 'person')!, /owner sets it for you on People/);
  // Anything else keeps the page's own words.
  assert.equal(explainOwnLimit('cap_reached', 'workspace'), null);
  assert.equal(explainOwnLimit('cap_reached', null), null);
  assert.equal(explainOwnLimit('not_found', 'person'), null);
  assert.match(explainAiCode('cap_reached')!, /This provider's daily or monthly spending limit/);
});
