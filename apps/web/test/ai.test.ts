// #13 AI: logic of the per-action AI preview page. ADR-0019: the run under an approval and every refusal of one in plain words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aiAvailability, aiPageHref, approveAgainHref, explainAiCode, formatUsd, manualPathHref, NEVER_SEND_AFTER_APPROVAL, NEVER_SEND_RECORD, parsePreviewForm,
  parseRunForm, refusalOf, requestNote, unavailableWords, wouldExceedCap,
} from '../src/app/sources/[id]/ai/logic';

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

test('never-send wins over AI being on; AI off otherwise falls back to the manual path', () => {
  assert.equal(aiAvailability(false, true), 'never_send');
  assert.equal(aiAvailability(false, false), 'never_send');
  assert.equal(aiAvailability(true, false), 'off');
  assert.equal(aiAvailability(true, true), 'on');
});

test('preview form: whole source, a span, or a readable problem', () => {
  assert.deepEqual(parsePreviewForm(form({ sourceId: 's1', provider: '', tier: '', startChar: '', endChar: '' })), {
    ok: true, body: { sourceId: 's1', task: 'find_decisions' },
  });
  assert.deepEqual(parsePreviewForm(form({ sourceId: 's1', provider: 'openai', startChar: ' 10 ', endChar: '42' })), {
    ok: true, body: { sourceId: 's1', task: 'find_decisions', provider: 'openai', startChar: 10, endChar: 42 },
  });
  // ADR-0018: a person may choose the model tier; the task is always this page's.
  assert.deepEqual(parsePreviewForm(form({ sourceId: 's1', provider: 'anthropic', tier: 'top' })), {
    ok: true, body: { sourceId: 's1', task: 'find_decisions', provider: 'anthropic', tier: 'top' },
  });
  assert.deepEqual(parsePreviewForm(form({ sourceId: 's1', tier: 'small', task: 'something_else' })), {
    ok: true, body: { sourceId: 's1', task: 'find_decisions', tier: 'small' },
  });
  const bad: Array<Record<string, string>> = [
    { sourceId: 's1', startChar: '10', endChar: '' },
    { sourceId: 's1', startChar: '-1', endChar: '5' },
    { sourceId: 's1', startChar: '9', endChar: '9' },
    { sourceId: 's1', provider: 'mindmesh' },
    { sourceId: 's1', tier: 'largest' },
    { sourceId: '' },
  ];
  for (const entries of bad) {
    const parsed = parsePreviewForm(form(entries));
    assert.equal(parsed.ok, false, JSON.stringify(entries));
  }
});

test('money and caps', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.015576), '$0.0156');
  assert.equal(formatUsd(19.984424), '$19.98');
  assert.equal(formatUsd(20), '$20.00');
  assert.equal(wouldExceedCap(0.33, 20), false);
  assert.equal(wouldExceedCap(0.33, 0.32), true);
  assert.equal(wouldExceedCap(0, 0), true, 'at the cap nothing more is sent');
});

test('AI error codes have plain explanations; links keep the span', () => {
  for (const code of ['ai_disabled', 'ai_not_allowed', 'cap_reached', 'preview_expired', 'preview_used', 'preview_stale', 'span_too_large', 'tier_unavailable']) {
    assert.ok(explainAiCode(code), code);
  }
  assert.equal(explainAiCode('not_found'), null);
  assert.match(explainAiCode('cap_reached')!, /by hand/);
  assert.match(explainAiCode('tier_unavailable')!, /no other model was used/, 'ADR-0018 §3: never a silent fallback');
  assert.match(explainAiCode('preview_stale')!, /price table/);
  assert.equal(aiPageHref('abc', { preview: 'p1', start: undefined }), '/sources/abc/ai?preview=p1');
  assert.equal(aiPageHref('abc'), '/sources/abc/ai');
  assert.equal(manualPathHref('abc', 3, 9), '/sources/abc?start=3&end=9#span');
  assert.equal(manualPathHref('abc'), '/sources/abc');
});

// ADR-0019 §2, §5 and §8: under an approval. One sentence per reason, each saying nothing was sent and what to do next.
const SOURCE = '01900000-0000-7000-8000-00000000000a';
const CONSENT = '01900000-0000-7000-8000-0000000000c1';

test('consent_required: no approval, one ended (each way it ends) or one expired, each in its own words', () => {
  const words = (details: Record<string, unknown> | null) => explainAiCode('consent_required', refusalOf(details ? { details } : null, 'once'))!;
  assert.match(words({ reason: 'unknown' }), /no approval of yours in force.*nothing was sent\. Approve again, or ask every time instead\./);
  assert.match(words(null), /no approval of yours in force/);
  assert.match(words({ reason: 'expired', expiredAt: '2026-12-05T09:00:00.000Z' }), /^Your approval expired on 2026-12-05 09:00 UTC, so nothing was sent\./);
  assert.match(words({ reason: 'ended', endReason: 'withdrawn' }), /^Your approval was withdrawn, so nothing was sent\./);
  assert.match(words({ reason: 'ended', endReason: 'replaced' }), /replaced by a newer one.*Reload the page/);
  assert.equal(words({ reason: 'ended', endReason: 'never_send' }), NEVER_SEND_AFTER_APPROVAL);
  assert.match(words({ reason: 'ended', endReason: 'subject_deleted' }), /its source was deleted/);
  assert.match(words({ reason: 'ended' }), /^Your approval has ended, so nothing was sent\./);
});

test('consent_out_of_scope: each part of a request an approval does not cover, with what changed', () => {
  const words = (details: Record<string, unknown>) => explainAiCode('consent_out_of_scope', refusalOf({ details }, 'once'))!;
  const said: Record<string, string> = {
    task: words({ reason: 'task', task: 'find_decisions', consentTasks: [] }),
    provider: words({ reason: 'provider', provider: 'openai', consentProvider: 'anthropic' }),
    tier: words({ reason: 'tier', tier: 'top', consentTiers: ['small', 'mid'] }),
    model: words({ reason: 'model', tier: 'mid', model: 'claude-sonnet-5-6', consentModel: 'claude-sonnet-5-5' }),
    price_version: words({ reason: 'price_version', priceVersion: '2026-12-03', currentPriceVersion: '2026-12-10' }),
    subject: words({ reason: 'subject', recordIds: ['r1'] }),
    ceiling: words({ reason: 'ceiling', ceilingUsd: 0.01, spentUsd: 0, remainingUsd: 0.01, estimatedCostUsd: 0.4 }),
    unreadable: words({ reason: 'something_new' }),
  };
  for (const [reason, sentence] of Object.entries(said)) {
    assert.match(sentence, /[Nn]othing was sent/, reason);
    assert.match(sentence, /ask every time instead/, reason);
    assert.doesNotMatch(sentence, /consent_|price_version|_/, `${reason}: no code on screen`);
  }
  assert.match(said.task!, /does not cover this task/);
  assert.match(said.provider!, /^Your approval is for Anthropic and this request goes to OpenAI/);
  assert.match(said.tier!, /^Your approval names Quick and Standard, not Most capable/);
  assert.match(said.model!, /model for Standard changed.*from claude-sonnet-5-5 to claude-sonnet-5-6/);
  assert.match(said.price_version!, /prices changed since you approved \(you approved at prices as of /);
  assert.match(said.subject!, /material your approval does not cover/);
  assert.match(said.ceiling!, /spent \$0\.00 of \$0\.0100, and this request may cost up to \$0\.4000\. Nothing was sent\. Approve again with a higher limit/);
  assert.match(said.unreadable!, /outside your approval/);
});

test('ADR-0019 §8: never send to AI under an approval, for the source and for a record; a second click is on its way', () => {
  assert.equal(explainAiCode('ai_not_allowed', refusalOf({ details: { sourceId: SOURCE } }, 'once')), NEVER_SEND_AFTER_APPROVAL);
  assert.equal(explainAiCode('ai_not_allowed', refusalOf({ details: { recordIds: ['r1'] } }, 'once')), NEVER_SEND_RECORD);
  assert.equal(explainAiCode('ai_not_allowed', refusalOf({ details: { recordIds: ['r1'] } }, 'standing')), NEVER_SEND_RECORD);
  assert.match(explainAiCode('ai_not_allowed', refusalOf({ details: { sourceId: SOURCE } }, 'standing'))!, /standing approval stays/);
  assert.match(explainAiCode('ai_not_allowed')!, /may never be sent/, 'asking every time keeps its own words');
  assert.match(NEVER_SEND_AFTER_APPROVAL, /^This source was marked never send to AI after you approved\. Nothing was sent, and your approval for it has ended\./);
  assert.match(NEVER_SEND_RECORD, /^A record you included now quotes a source marked never send to AI\. Nothing was sent\./);
  assert.match(explainAiCode('preview_used', { consentMode: 'once' })!, /already on its way, so it was not sent a second time/);
  assert.match(explainAiCode('preview_used')!, /already sent once/);
  assert.match(explainAiCode('consent_needs_local_signin')!, /runs without sign-in/);
});

test('a refusal\'s details are read field by field: only the known fields, each with its own type', () => {
  assert.equal(refusalOf(null), null);
  assert.equal(refusalOf({ details: ['x'] }), null);
  assert.deepEqual(refusalOf({ code: 'x' }, 'standing'), { consentMode: 'standing' });
  assert.deepEqual(
    refusalOf({ details: {
      reason: 'ceiling', consentId: CONSENT, ceilingUsd: 1, spentUsd: '0.9', estimatedCostUsd: 0.4, consentTiers: ['mid', 3], recordIds: ['r1'],
      password: 'never kept', html: '<b>no</b>',
    } }, 'once'),
    { consentMode: 'once', reason: 'ceiling', consentId: CONSENT, ceilingUsd: 1, estimatedCostUsd: 0.4, recordIds: ['r1'] },
  );
  assert.equal(refusalOf({ details: { reason: 'drop table' } })?.reason, undefined);
});

test('the run form: the key of this drawing, the intent, and the approval it sends under', () => {
  const drawing = '6b0f9e64-1d6a-4b77-9a51-2f7c1b9d0c11';
  assert.deepEqual(parseRunForm(form({ intent: 'approve', sourceId: SOURCE, provider: 'anthropic', tier: 'mid', runKey: drawing, startChar: '', endChar: '' })), {
    ok: true, form: { intent: 'approve', key: drawing, run: { sourceId: SOURCE, task: 'find_decisions', provider: 'anthropic', tier: 'mid' } },
  });
  assert.deepEqual(parseRunForm(form({ intent: 'consent', sourceId: SOURCE, runKey: drawing, consentId: CONSENT, consentMode: 'standing', startChar: '0', endChar: '40' })), {
    ok: true, form: { intent: 'consent', key: drawing, consentId: CONSENT, consentMode: 'standing', run: { sourceId: SOURCE, task: 'find_decisions', startChar: 0, endChar: 40 } },
  });
  const bad: Array<Record<string, string>> = [
    { intent: 'approve', sourceId: SOURCE, runKey: 'short' },
    { intent: 'approve', sourceId: SOURCE, runKey: 'not a key; drop' },
    { intent: 'send', sourceId: SOURCE, runKey: drawing },
    { intent: 'consent', sourceId: SOURCE, runKey: drawing, consentMode: 'once' },
    { intent: 'consent', sourceId: SOURCE, runKey: drawing, consentId: CONSENT, consentMode: 'forever' },
    { intent: 'approve', sourceId: SOURCE, runKey: drawing, startChar: '9', endChar: '3' },
  ];
  for (const entries of bad) assert.equal(parseRunForm(form(entries)).ok, false, JSON.stringify(entries));
});

test('ADR-0019 §2: approve again with the scope filled in, changed only where needed', () => {
  const asked = { provider: 'anthropic', tier: 'top', startChar: 0, endChar: 40 };
  const again = (code: string, details: Record<string, unknown> | null, mode: 'once' | 'standing' = 'once') =>
    approveAgainHref(SOURCE, code, refusalOf(details ? { details: { consentId: CONSENT, ...details } } : null, mode), asked, 1000);
  const query = (href: string | null) => Object.fromEntries(new URL(href!, 'http://poii.test').searchParams);
  assert.ok(again('consent_required', { reason: 'expired' })!.endsWith('#ask-once'));
  assert.deepEqual(query(again('consent_required', { reason: 'expired' })), { mode: 'once', provider: 'anthropic', tier: 'top', start: '0', end: '40', replaces: CONSENT });
  assert.deepEqual(query(again('consent_out_of_scope', { reason: 'tier', tier: 'top', consentTiers: ['small', 'mid'] })), {
    mode: 'once', provider: 'anthropic', tier: 'top', start: '0', end: '40', keep: 'small,mid', replaces: CONSENT,
  });
  assert.deepEqual(query(again('consent_out_of_scope', { reason: 'ceiling', ceilingUsd: 1, spentUsd: 0.9, estimatedCostUsd: 0.4 })), {
    mode: 'once', provider: 'anthropic', tier: 'top', start: '0', end: '40', ceiling: '2.00', replaces: CONSENT,
  });
  // Another provider is another approval: nothing to replace.
  assert.deepEqual(query(again('consent_out_of_scope', { reason: 'provider', provider: 'openai', consentProvider: 'anthropic' })), {
    mode: 'once', provider: 'openai', tier: 'top', start: '0', end: '40',
  });
  // A standing approval is given again on AI spending, so asking once here replaces nothing.
  assert.equal(query(again('consent_out_of_scope', { reason: 'price_version' }, 'standing')).replaces, undefined);
  assert.equal(again('consent_required', { reason: 'ended', endReason: 'never_send' }), null, 'no approval helps a never-send source');
  assert.equal(again('consent_required', { reason: 'ended', endReason: 'subject_deleted' }), null);
  assert.equal(again('ai_not_allowed', { sourceId: SOURCE }), null);
  assert.equal(again('cap_reached', null), null);
  assert.equal(approveAgainHref(SOURCE, 'consent_required', null, {}, 1000), `/sources/${SOURCE}/ai?mode=once#ask-once`);
});

test('ADR-0019 §6: why What was sent shows no text, in one sentence, and the only other parts of the request', () => {
  const sentAt = '2026-12-04T09:00:00.000Z';
  assert.match(unavailableWords({ unavailableReason: 'never_send', sentAt }), /while it was allowed\. It has since been marked never send to AI, so POII no longer shows it here\./);
  assert.match(unavailableWords({ unavailableReason: 'not_held', sentAt }), /no longer held/);
  assert.match(unavailableWords({ unavailableReason: 'changed', sentAt }), /byte for byte/);
  for (const reason of ['never_send', 'not_held', 'changed'] as const) assert.doesNotMatch(unavailableWords({ unavailableReason: reason, sentAt }), /_/);
  assert.equal(requestNote(8000), 'The request also carried the fixed answer format, the model name and the limit on the answer’s length (8,000 tokens), and no other text.');
  assert.doesNotMatch(requestNote(null), /tokens/);
});
