// ADR-0019: AI approvals for people (lib/ai-consent.ts): which approval covers a request and which mode the page starts
// in, the words for an approval's scope and spend, the choices and reading of the approval forms, and the refusals of a
// grant in plain words. The limits are the contracts' (the web's unit tests import only types from there).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AiConsentView } from '@poii/contracts';
import {
  consentModelsWords, consentsCovering, consentSubjectWords, consentTimeWords, consentUseWords, expiresAtFor, expiryChoices, grantedWords,
  grantProblem, parseCeiling, parseGrantForm, pickConsent, raisedCeiling, startingMode, withdrawReturnPath, type ExpiryHours,
} from '../src/lib/ai-consent';

/** AI_CONSENT_EXPIRY_HOURS and AI_CONSENT_MAX_CEILING_USD of the contracts; checked against its source below. */
const HOURS: ExpiryHours = { once: { default: 24, max: 720 }, standing: { default: 2160, max: 8760 } };
const MAX_CEILING = 1000;
const LIMITS = { expiryHours: HOURS, maxCeilingUsd: MAX_CEILING };
const NOW = new Date('2026-12-04T10:00:00.000Z');

const SOURCE = '01900000-0000-7000-8000-00000000000a';
const OTHER = '01900000-0000-7000-8000-00000000000b';
const ME = '01900000-0000-7000-8000-0000000000a1';
const SOMEONE = '01900000-0000-7000-8000-0000000000a2';

function consent(over: Partial<AiConsentView> = {}): AiConsentView {
  return {
    id: '01900000-0000-7000-8000-0000000000c1',
    mode: 'once',
    state: 'in_force',
    grantedByActorId: ME,
    grantedByDisplayName: 'Owner',
    subject: { kind: 'source', id: SOURCE, title: 'Delivery planning' },
    provider: 'anthropic',
    tasks: [{ task: 'find_decisions', tier: 'mid', model: 'claude-sonnet-5-5' }],
    priceVersion: '2026-12-03',
    ceilingUsd: 1,
    spentUsd: 0.0156,
    reservedUsd: 0,
    estimatedUsd: 0,
    remainingUsd: 0.9844,
    calls: 1,
    perRequestMaxUsd: 0.4,
    needsRenewal: null,
    createdAt: '2026-12-04T09:00:00.000Z',
    expiresAt: '2026-12-05T09:00:00.000Z',
    endedAt: null,
    endedByActorId: null,
    endReason: null,
    replacesConsentId: null,
    ...over,
  };
}

const form = (entries: Array<[string, string]>) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};

test('the limits copied here are the contracts\' (AI_CONSENT_EXPIRY_HOURS, AI_CONSENT_MAX_CEILING_USD, the default ceiling)', () => {
  const api = readFileSync(new URL('../../../packages/contracts/src/api.ts', import.meta.url), 'utf8');
  assert.match(api, /once: \{ default: 24, max: 30 \* 24 \}/);
  assert.match(api, /standing: \{ default: 90 \* 24, max: 365 \* 24 \}/);
  assert.match(api, /AI_CONSENT_MAX_CEILING_USD = 1000;/);
  assert.match(api, /AI_CONSENT_DEFAULT_CEILING_USD[^=]*= \{ once: 1, standing: null \}/);
});

test('only my approvals in force cover a request: a once for this source, a standing for the workspace', () => {
  const mine = consent();
  const standing = consent({ id: 's1', mode: 'standing', subject: { kind: 'workspace', id: null, title: null } });
  const list = [
    mine,
    standing,
    consent({ id: 'other-source', subject: { kind: 'source', id: OTHER, title: 'Other' } }),
    consent({ id: 'someone-else', grantedByActorId: SOMEONE }),
    consent({ id: 'someone-standing', grantedByActorId: SOMEONE, mode: 'standing', subject: { kind: 'workspace', id: null, title: null } }),
    consent({ id: 'withdrawn', state: 'ended', endReason: 'withdrawn', endedAt: '2026-12-04T09:30:00.000Z' }),
    consent({ id: 'expired', state: 'expired' }),
  ];
  const covering = consentsCovering(list, ME, SOURCE);
  assert.deepEqual(covering.once.map(c => c.id), [mine.id]);
  assert.deepEqual(covering.standing.map(c => c.id), ['s1']);
  // The owner's list holds everyone's, but another person's approval never covers the owner's request, nor the reverse.
  assert.deepEqual(consentsCovering(list, SOMEONE, OTHER).once, []);
  assert.deepEqual(consentsCovering(list, SOMEONE, SOURCE).once.map(c => c.id), ['someone-else']);
  // ADR-0019 §2: an approval covers only the tasks it names; organising asks for its own (ADR-0021).
  assert.deepEqual(consentsCovering(list, ME, SOURCE, 'organise'), { once: [], standing: [] });
  const organising = consent({
    id: 's2', mode: 'standing', subject: { kind: 'workspace', id: null, title: null }, tasks: [{ task: 'organise', tier: 'small', model: 'claude-haiku-5-5' }],
  });
  assert.deepEqual(consentsCovering([...list, organising], ME, SOURCE, 'organise').standing.map(c => c.id), ['s2']);
  assert.deepEqual(consentsCovering([...list, organising], ME, SOURCE).standing.map(c => c.id), ['s1']);
  const openai = consent({ id: 'o1', provider: 'openai' });
  assert.equal(pickConsent([mine, openai], 'openai')?.id, 'o1', 'the default provider first');
  assert.equal(pickConsent([mine, openai], null)?.id, mine.id, 'else the newest');
  assert.equal(pickConsent([], 'anthropic'), null);
});

test('ADR-0019 §1: the page starts in Ask every time unless an approval covers the request; a stricter mode is one click away', () => {
  const none = { once: null, standing: null };
  const once = { once: {}, standing: null };
  const standing = { once: null, standing: {} };
  const both = { once: {}, standing: {} };
  assert.equal(startingMode(undefined, none, false), 'every_request');
  assert.equal(startingMode(undefined, once, false), 'once');
  assert.equal(startingMode(undefined, standing, false), 'standing');
  assert.equal(startingMode(undefined, both, false), 'once', 'the approval for this source before the standing one');
  assert.equal(startingMode('every_request', both, false), 'every_request', 'Ask every time instead, for this run');
  assert.equal(startingMode(undefined, both, true), 'every_request', 'a prepared preview belongs to Ask every time');
  assert.equal(startingMode('once', none, false), 'once', 'Ask once can always be chosen: it shows the scope to approve');
  assert.equal(startingMode('standing', none, false), 'every_request', 'Standing approval only while one covers the request');
  assert.equal(startingMode('standing', both, false), 'standing');
  assert.equal(startingMode('nonsense', none, false), 'every_request');
});

test('an approval in words: its scope, what it spent and what is left of its own limit, and its end', () => {
  const c = consent({ tasks: [{ task: 'find_decisions', tier: 'top', model: 'claude-opus-5-5' }, { task: 'find_decisions', tier: 'mid', model: 'claude-sonnet-5-5' }] });
  assert.equal(consentModelsWords(c.tasks), 'Finding decisions at Standard (claude-sonnet-5-5); Finding decisions at Most capable (claude-opus-5-5)');
  assert.equal(consentSubjectWords(c.subject), 'The source “Delivery planning”');
  assert.equal(consentSubjectWords({ kind: 'source', id: SOURCE, title: null }), 'A source no longer held');
  assert.equal(consentSubjectWords({ kind: 'workspace', id: null, title: null }), 'Whole workspace');
  assert.equal(consentUseWords(c), '$0.0156 spent over 1 AI call; $0.9844 left of its limit of $1.00');
  assert.equal(
    consentUseWords({ ...c, ceilingUsd: null, remainingUsd: null, calls: 2, estimatedUsd: 0.4, spentUsd: 0.42 }),
    '$0.4200 spent over 2 AI calls, of which $0.4000 is an estimate; no limit of its own (the daily and monthly limits still apply)',
  );
  assert.equal(consentTimeWords(c), 'until 5 Dec 2026, 09:00 UTC');
  assert.equal(consentTimeWords({ ...c, state: 'expired' }), 'expired 5 Dec 2026, 09:00 UTC');
  assert.equal(consentTimeWords({ ...c, state: 'ended', endedAt: '2026-12-04T09:30:00.000Z' }), 'ended 4 Dec 2026, 09:30 UTC');
  assert.equal(
    grantedWords({ ...c, ceilingUsd: null, tasks: [c.tasks[1]!] }),
    'Standing approval given for Anthropic: Finding decisions at Standard (claude-sonnet-5-5), with no limit of its own, until 5 Dec 2026, 09:00 UTC.',
  );
});

test('ADR-0019 §2: the ends a form offers, the default first sent as nothing, the longest a little short of the limit', () => {
  assert.deepEqual(expiryChoices('once', HOURS).map(c => [c.label, c.isDefault]), [['1 hour', false], ['24 hours', true], ['7 days', false], ['30 days', false]]);
  assert.deepEqual(expiryChoices('standing', HOURS).map(c => [c.label, c.isDefault]), [['30 days', false], ['90 days', true], ['180 days', false], ['365 days', false]]);
  assert.equal(expiresAtFor('once', 24, HOURS, NOW), undefined, 'the default: the API applies it');
  assert.equal(expiresAtFor('once', 1, HOURS, NOW), '2026-12-04T11:00:00.000Z');
  assert.equal(expiresAtFor('once', 720, HOURS, NOW), '2027-01-03T09:55:00.000Z', 'the longest ends five minutes short of 30 days');
  assert.equal(expiresAtFor('standing', 8760, HOURS, NOW), '2027-12-04T09:55:00.000Z');
});

test('an approval\'s own limit: empty for none, whole cents from $0.01 to $1,000; approving again covers the request', () => {
  assert.deepEqual(parseCeiling('', MAX_CEILING), { ok: true, ceilingUsd: null });
  assert.deepEqual(parseCeiling(' 1.00 ', MAX_CEILING), { ok: true, ceilingUsd: 1 });
  assert.deepEqual(parseCeiling('$1,000', MAX_CEILING), { ok: true, ceilingUsd: 1000 });
  assert.deepEqual(parseCeiling('0.01', MAX_CEILING), { ok: true, ceilingUsd: 0.01 });
  for (const bad of ['0', '0.001', '1000.01', '-1', 'ten', '1.2.3']) assert.equal(parseCeiling(bad, MAX_CEILING).ok, false, bad);
  assert.equal(raisedCeiling(0.0156, 0.4, 0.01, MAX_CEILING), 1);
  assert.equal(raisedCeiling(0.9, 0.4, 1, MAX_CEILING), 2);
  assert.equal(raisedCeiling(999, 5, 1000, MAX_CEILING), 1000, 'never above the largest limit');
});

test('the Ask once form: the source, the provider, the model now and the models kept, the limit, the end, what it replaces', () => {
  const ok = parseGrantForm(form([
    ['sourceId', SOURCE], ['provider', 'anthropic'], ['tier', 'top'], ['keep', 'mid'], ['ceiling', '2.50'], ['expiry', '24'], ['replaces', 'old-id'],
  ]), 'once', LIMITS, NOW);
  assert.deepEqual(ok, {
    ok: true,
    body: {
      mode: 'once', subject: { kind: 'source', id: SOURCE }, provider: 'anthropic',
      tasks: [{ task: 'find_decisions', tier: 'mid' }, { task: 'find_decisions', tier: 'top' }],
      ceilingUsd: 2.5, replacesConsentId: 'old-id',
    },
  });
  const week = parseGrantForm(form([['sourceId', SOURCE], ['provider', 'openai'], ['tier', 'mid'], ['ceiling', ''], ['expiry', '168']]), 'once', LIMITS, NOW);
  assert.ok(week.ok && week.body.ceilingUsd === null && week.body.expiresAt === '2026-12-11T10:00:00.000Z', JSON.stringify(week));
  const refused: Array<[Array<[string, string]>, RegExp]> = [
    [[['sourceId', SOURCE], ['provider', 'mindmesh'], ['tier', 'mid']], /Anthropic or OpenAI/],
    [[['sourceId', SOURCE], ['provider', 'openai'], ['tier', 'largest']], /Quick, Standard or Most capable/],
    [[['sourceId', SOURCE], ['provider', 'openai']], /at least one model/],
    [[['sourceId', SOURCE], ['provider', 'openai'], ['tier', 'mid'], ['ceiling', '0']], /from \$0\.01 to \$1,000\.00/],
    [[['sourceId', SOURCE], ['provider', 'openai'], ['tier', 'mid'], ['expiry', '9999']], /when the approval ends/],
    [[['provider', 'openai'], ['tier', 'mid']], /source is missing/],
  ];
  for (const [entries, message] of refused) {
    const parsed = parseGrantForm(form(entries), 'once', LIMITS, NOW);
    assert.equal(parsed.ok, false, JSON.stringify(entries));
    if (!parsed.ok) assert.match(parsed.message, message);
  }
});

test('the standing form: the whole workspace, each model ticked, and the password passed on as typed, never in a message', () => {
  const PW = '  Zq9 typed password  ';
  const ok = parseGrantForm(form([['provider', 'openai'], ['tier', 'small'], ['tier', 'mid'], ['expiry', '2160'], ['currentPassword', PW]]), 'standing', LIMITS, NOW);
  assert.deepEqual(ok, {
    ok: true,
    body: {
      mode: 'standing', subject: { kind: 'workspace' }, provider: 'openai',
      tasks: [{ task: 'find_decisions', tier: 'small' }, { task: 'find_decisions', tier: 'mid' }], ceilingUsd: null, currentPassword: PW,
    },
  });
  const noPassword = parseGrantForm(form([['provider', 'openai'], ['tier', 'mid']]), 'standing', LIMITS, NOW);
  assert.ok(!noPassword.ok && /Enter your password/.test(noPassword.message));
  const long = parseGrantForm(form([['provider', 'openai'], ['tier', 'mid'], ['currentPassword', 'p'.repeat(129)]]), 'standing', LIMITS, NOW);
  assert.ok(!long.ok && /at most 128/.test(long.message));
  const keepIgnored = parseGrantForm(form([['provider', 'openai'], ['tier', 'mid'], ['keep', 'top'], ['currentPassword', 'x']]), 'standing', LIMITS, NOW);
  assert.ok(keepIgnored.ok && keepIgnored.body.tasks.length === 1, 'keep is only for approving again once');
  for (const entries of [[['provider', 'openai'], ['tier', 'mid'], ['ceiling', 'lots'], ['currentPassword', PW]]] as Array<Array<[string, string]>>) {
    const parsed = parseGrantForm(form(entries), 'standing', LIMITS, NOW);
    assert.ok(!parsed.ok && !parsed.message.includes(PW.trim()), 'a refusal never repeats the password');
  }
});

test('a refused grant in plain words: the password, the wait, sign-in, the end, never send to AI, the models', () => {
  const p = (code: string) => ({ code, message: 'The API said so', requestId: 'r1' });
  assert.match(grantProblem(p('wrong_password'), 'standing', null, MAX_CEILING).message, /not your password, so no standing approval was given/);
  assert.match(grantProblem(p('rate_limited'), 'standing', 7, MAX_CEILING).message, /Wait 7 seconds/);
  assert.match(grantProblem(p('rate_limited'), 'standing', null, MAX_CEILING).message, /Wait 10 seconds/);
  assert.match(grantProblem(p('consent_needs_local_signin'), 'standing', null, MAX_CEILING).message, /runs without sign-in/);
  assert.match(grantProblem(p('invalid_expiry'), 'once', null, MAX_CEILING).message, /at most 30 days/);
  assert.match(grantProblem(p('ai_not_allowed'), 'once', null, MAX_CEILING).message, /never send to AI.*nothing was sent/);
  assert.match(grantProblem(p('tier_unavailable'), 'once', null, MAX_CEILING).message, /no other model was used/);
  assert.match(grantProblem(p('validation_failed'), 'standing', null, MAX_CEILING).message, /\$1,000\.00/);
  assert.match(grantProblem(p('role_not_allowed'), 'standing', null, MAX_CEILING).message, /Only the owner/);
  assert.equal(grantProblem(p('something_new'), 'once', null, MAX_CEILING).message, 'The API said so', 'an unknown code keeps the API\'s words');
  assert.equal(grantProblem(p('wrong_password'), 'standing', null, MAX_CEILING).requestId, 'r1');
});

test('a withdrawal returns only to AI spending, one approval, a source\'s "Check before it is sent", or a chat', () => {
  const id = '01900000-0000-7000-8000-0000000000c1';
  assert.equal(withdrawReturnPath('/settings/ai'), '/settings/ai');
  assert.equal(withdrawReturnPath(`/settings/ai/approvals/${id}`), `/settings/ai/approvals/${id}`);
  assert.equal(withdrawReturnPath(`/ai/check/${SOURCE}`), `/ai/check/${SOURCE}`);
  assert.equal(withdrawReturnPath(`/sources/${SOURCE}/ai`), `/sources/${SOURCE}/ai`);
  assert.equal(withdrawReturnPath(`/ask/${SOURCE}`), `/ask/${SOURCE}`);
  for (const bad of ['', 'https://example.test/', '//example.test', '/signin', `/sources/${SOURCE}/ai?x=1`, `/ai/check/${SOURCE}?x=1`, `/ai/check/${SOURCE}/x`, '/ai/check', '/settings/ai/../tokens', '/ask', `/ask/${SOURCE}/x`, `/ask/${SOURCE}?x=1`]) {
    assert.equal(withdrawReturnPath(bad), '/settings/ai', bad);
  }
});
