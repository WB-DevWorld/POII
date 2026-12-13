// ADR-0021 §8 (lib/ai-consent.ts): the tasks an approval names, the standing form's organising models, and "Approve again
// with organising added" for an approval that does not name organising: who is offered it, the way back to the
// organising page, the new approval's body and the form. Apart from test/ai-consent.test.ts (ADR-0019), which other
// work edits. The page in a browser: organise-page.spec.ts and ai-consent.signin.spec.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AiConsentView } from '@poii/contracts';
import {
  AI_TASKS, mayAddOrganising, namesTask, organiseAddedBody, organiseAddedWords, organiseAgainHref, organiseAgainOffers, organiseReturnPath,
  parseGrantForm, parseOrganiseAgainForm, withQuery, type ExpiryHours,
} from '../src/lib/ai-consent';

/** AI_CONSENT_EXPIRY_HOURS and AI_CONSENT_MAX_CEILING_USD of the contracts (ai-consent.test.ts checks them against its source). */
const HOURS: ExpiryHours = { once: { default: 24, max: 720 }, standing: { default: 2160, max: 8760 } };
const LIMITS = { expiryHours: HOURS, maxCeilingUsd: 1000 };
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

test('the tasks an approval can name are the contracts\' (AiTask), in the order the forms list them', () => {
  const api = readFileSync(new URL('../../../packages/contracts/src/api.ts', import.meta.url), 'utf8');
  const listed = /export const AiTask = z\.enum\(\[([^\]]*)\]\)/.exec(api)?.[1];
  assert.ok(listed, 'AiTask is in the contracts');
  assert.deepEqual([...listed.matchAll(/'([a-z_]+)'/g)].map(m => m[1]), [...AI_TASKS]);
});

test('a form names organising with `task`, or any task with `taskTier`; tasks come in order, each once', () => {
  const once = parseGrantForm(form([
    ['sourceId', SOURCE], ['provider', 'anthropic'], ['task', 'organise'], ['tier', 'small'], ['taskTier', 'find_decisions:mid'], ['taskTier', 'organise:small'],
  ]), 'once', LIMITS, NOW);
  assert.ok(once.ok, JSON.stringify(once));
  assert.deepEqual(once.body.tasks, [{ task: 'find_decisions', tier: 'mid' }, { task: 'organise', tier: 'small' }]);
  // Without `task`, `tier` and `keep` are finding decisions, as before organising existed.
  const plain = parseGrantForm(form([['sourceId', SOURCE], ['provider', 'anthropic'], ['tier', 'mid'], ['keep', 'small']]), 'once', LIMITS, NOW);
  assert.ok(plain.ok);
  assert.deepEqual(plain.body.tasks, [{ task: 'find_decisions', tier: 'small' }, { task: 'find_decisions', tier: 'mid' }]);
  // The standing form: finding decisions with `tier`, organising ticked as `taskTier`, nothing else.
  const standing = parseGrantForm(form([
    ['provider', 'openai'], ['tier', 'mid'], ['taskTier', 'organise:small'], ['taskTier', 'organise:mid'], ['currentPassword', 'x'],
  ]), 'standing', LIMITS, NOW);
  assert.ok(standing.ok);
  assert.deepEqual(standing.body.tasks, [{ task: 'find_decisions', tier: 'mid' }, { task: 'organise', tier: 'small' }, { task: 'organise', tier: 'mid' }]);
  // Organising alone is an approval too.
  const organiseOnly = parseGrantForm(form([['provider', 'openai'], ['taskTier', 'organise:small'], ['currentPassword', 'x']]), 'standing', LIMITS, NOW);
  assert.ok(organiseOnly.ok && organiseOnly.body.tasks.length === 1 && organiseOnly.body.tasks[0]!.task === 'organise');
  const refused: Array<[Array<[string, string]>, RegExp]> = [
    [[['task', 'summarise'], ['tier', 'mid']], /Reload the page/],
    [[['taskTier', 'summarise:mid']], /Reload the page/],
    [[['taskTier', 'organise']], /Quick, Standard or Most capable/],
    [[['taskTier', 'organise:huge']], /Quick, Standard or Most capable/],
    [[['taskTier', 'organise:mid:extra']], /Reload the page/],
  ];
  for (const [entries, message] of refused) {
    const parsed = parseGrantForm(form([['sourceId', SOURCE], ['provider', 'openai'], ...entries]), 'once', LIMITS, NOW);
    assert.ok(!parsed.ok && message.test(parsed.message), JSON.stringify(entries));
  }
});

test('only my own approval in force, for one source or the workspace, that does not name organising, is offered again', () => {
  const findOnly = consent();
  const standing = consent({ id: 's1', mode: 'standing', subject: { kind: 'workspace', id: null, title: null } });
  assert.equal(namesTask(findOnly, 'organise'), false);
  assert.equal(mayAddOrganising(findOnly, ME), true);
  assert.equal(mayAddOrganising(standing, ME), true);
  assert.equal(mayAddOrganising(findOnly, null), false, 'nobody known, nothing offered');
  assert.equal(mayAddOrganising(findOnly, SOMEONE), false, 'never someone else\'s');
  assert.equal(mayAddOrganising(consent({ state: 'ended' }), ME), false);
  assert.equal(mayAddOrganising(consent({ tasks: [...findOnly.tasks, { task: 'organise', tier: 'small', model: 'claude-haiku-5' }] }), ME), false);
  assert.equal(mayAddOrganising(consent({ subject: { kind: 'run', id: 'j1', title: null } }), ME), false, 'a run\'s own approval ends with it');
  assert.equal(mayAddOrganising(consent({ subject: { kind: 'chat', id: OTHER, title: null }, tasks: [{ task: 'ask', tier: 'mid', model: 'm' }] }), ME), false,
    'a chat\'s approval never covers a source');
  assert.equal(mayAddOrganising(consent({ mode: 'standing' }), ME), false, 'a standing approval is for the whole workspace');

  const other = consent({ id: 'o1', subject: { kind: 'source', id: OTHER, title: 'Other' } });
  const list = [findOnly, standing, other, consent({ id: 'x1', grantedByActorId: SOMEONE })];
  assert.deepEqual(organiseAgainOffers(list, ME, SOURCE).map(c => c.id), [findOnly.id, 's1']);
  assert.deepEqual(organiseAgainOffers(list, ME, null).map(c => c.id), ['s1'], 'a list: only a standing approval could cover it');
});

test('back to the organising page only by its own address; the approval page link keeps it and opens the section', () => {
  const FOLDER = '01900000-0000-7000-8000-0000000000f1';
  assert.equal(organiseReturnPath(`/ai/organise?source=${SOURCE}`), `/ai/organise?source=${SOURCE}`);
  assert.equal(organiseReturnPath(`/ai/organise?from=folder:${FOLDER}`), `/ai/organise?from=folder%3A${FOLDER}`);
  assert.equal(organiseReturnPath(`/ai/organise?from=folder%3A${FOLDER}`), `/ai/organise?from=folder%3A${FOLDER}`);
  assert.equal(organiseReturnPath('/ai/organise?from=view:unfiled'), '/ai/organise?from=view%3Aunfiled');
  for (const bad of [
    '', '/ai/organise', `https://example.test/ai/organise?source=${SOURCE}`, `//example.test/ai/organise?source=${SOURCE}`,
    `/ai/organise?source=${SOURCE}&mode=once`, `/ai/organise?source=${SOURCE}#x`, '/ai/organise?source=not-an-id', `/ai/organise?from=tag:${FOLDER}`,
    '/ai/organise?from=view:Bad-View', `/ai/organise/../settings?source=${SOURCE}`, `/ai/organise?run=${SOURCE}`,
  ]) {
    assert.equal(organiseReturnPath(bad), null, bad);
  }
  assert.equal(withQuery('/settings/ai', 'withdrawn', 'c1'), '/settings/ai?withdrawn=c1');
  assert.equal(withQuery(`/ai/organise?source=${SOURCE}`, 'approved', 'again'), `/ai/organise?source=${SOURCE}&approved=again`);
  const id = '01900000-0000-7000-8000-0000000000c1';
  assert.equal(organiseAgainHref(id), `/settings/ai/approvals/${id}#organise-again`);
  assert.equal(
    organiseAgainHref(id, `/ai/organise?source=${SOURCE}`),
    `/settings/ai/approvals/${id}?back=${encodeURIComponent(`/ai/organise?source=${SOURCE}`)}#organise-again`,
  );
  assert.equal(organiseAgainHref(id, 'https://example.test/'), `/settings/ai/approvals/${id}#organise-again`, 'a foreign address is dropped');
});

test('approving again with organising added: a new approval with the same terms plus organising, replacing the old', () => {
  const old = consent({ ceilingUsd: 2, expiresAt: '2026-12-05T09:00:00.000Z' });
  assert.deepEqual(organiseAddedBody(old, 'small'), {
    ok: true,
    body: {
      mode: 'once', subject: { kind: 'source', id: SOURCE }, provider: 'anthropic',
      tasks: [{ task: 'find_decisions', tier: 'mid' }, { task: 'organise', tier: 'small' }],
      ceilingUsd: 2, expiresAt: '2026-12-05T09:00:00.000Z', replacesConsentId: old.id,
    },
  });
  const PW = '  Zq9 typed password  ';
  const standing = consent({ id: 's1', mode: 'standing', subject: { kind: 'workspace', id: null, title: null }, ceilingUsd: null, expiresAt: '2027-03-01T00:00:00.000Z' });
  const again = organiseAddedBody(standing, 'mid', PW);
  assert.ok(again.ok);
  assert.deepEqual(again.body, {
    mode: 'standing', subject: { kind: 'workspace' }, provider: 'anthropic',
    tasks: [{ task: 'find_decisions', tier: 'mid' }, { task: 'organise', tier: 'mid' }],
    ceilingUsd: null, expiresAt: '2027-03-01T00:00:00.000Z', replacesConsentId: 's1', currentPassword: PW,
  });
  const refused: Array<[ReturnType<typeof organiseAddedBody>, RegExp]> = [
    [organiseAddedBody(standing, 'mid'), /Enter your password/],
    [organiseAddedBody(standing, 'mid', 'p'.repeat(129)), /at most 128/],
    [organiseAddedBody(consent({ state: 'ended' }), 'small'), /no longer in force/],
    [organiseAddedBody(consent({ tasks: [{ task: 'organise', tier: 'small', model: 'm' }] }), 'small'), /names organising already/],
    [organiseAddedBody(consent({ subject: { kind: 'run', id: 'j1', title: null } }), 'small'), /one source, or a standing approval/],
  ];
  for (const [result, message] of refused) {
    assert.ok(!result.ok && message.test(result.message) && !result.message.includes(PW.trim()), JSON.stringify(result));
  }
  assert.match(organiseAddedWords(consent({ tasks: [{ task: 'find_decisions', tier: 'mid', model: 'claude-sonnet-5-5' }, { task: 'organise', tier: 'small', model: 'claude-haiku-5' }] })),
    /^Approved again with organising added: .*Anthropic.*a limit of \$1\.00.*The earlier approval is replaced and stays listed with what it spent\.$/);
});

test('the approve-again form: the approval, organising\'s model, the password as typed, and a checked way back', () => {
  const id = '01900000-0000-7000-8000-0000000000c1';
  const PW = ' typed ';
  assert.deepEqual(parseOrganiseAgainForm(form([['consentId', id], ['tier', 'small'], ['currentPassword', PW], ['back', `/ai/organise?source=${SOURCE}`]])), {
    ok: true, form: { consentId: id, tier: 'small', currentPassword: PW, back: `/ai/organise?source=${SOURCE}` },
  });
  const noBack = parseOrganiseAgainForm(form([['consentId', id], ['tier', 'mid'], ['back', 'https://example.test/']]));
  assert.ok(noBack.ok && noBack.form.back === null && noBack.form.currentPassword === '');
  const badId = parseOrganiseAgainForm(form([['consentId', 'x'], ['tier', 'mid']]));
  assert.ok(!badId.ok && /approval is missing/.test(badId.message));
  const badTier = parseOrganiseAgainForm(form([['consentId', id], ['tier', 'huge']]));
  assert.ok(!badTier.ok && /Quick, Standard or Most capable/.test(badTier.message));
});
