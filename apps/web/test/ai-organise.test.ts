// ADR-0021 §10: the pure helpers of the organising page (src/app/ai/organise/logic.ts): its addresses, reading its forms
// (a preview of one part; approving and starting a run, or starting one under a standing approval), the next part after
// a reply, a run's state, progress, stops and requests in words, the refusals in plain words, and a run's list named in
// the address (`?from=`). The page in a browser: organise-page.spec.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JobView, OrganiseRunResult } from '@poii/contracts';
import { parseGrantForm, type ExpiryHours } from '../src/lib/ai-consent';
import {
  approvalOf, choiceOf, droppedCount, explainOrganiseCode, fromParam, isId, listWords, mayStop, modelWords, nextPart, organiseHref, outcomeTone, parseFrom,
  parseOrganisePreviewForm, parseRunStartForm, passagesWords, replyWords, requestWords, runPhase, runProgressWords, runResultOf, runSourceName,
  runStateWords, scopeLabel, sentHref, stopWords, vocabularyWords,
} from '../src/app/ai/organise/logic';

/** AI_CONSENT_EXPIRY_HOURS and AI_CONSENT_MAX_CEILING_USD of the contracts (ai-consent.test.ts checks them against its source). */
const HOURS: ExpiryHours = { once: { default: 24, max: 720 }, standing: { default: 2160, max: 8760 } };
const LIMITS = { expiryHours: HOURS, maxCeilingUsd: 1000 };
const NOW = new Date('2026-12-04T10:00:00.000Z');
const SOURCE = '01900000-0000-7000-8000-00000000000a';
const CONSENT = '01900000-0000-7000-8000-0000000000c1';
const PREVIEW = '01900000-0000-7000-8000-0000000000b1';
const RUN_FORM = 'run-form-0001';

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};

test('the page address keeps only what is given, in order, with an optional anchor', () => {
  assert.equal(organiseHref(), '/ai/organise');
  assert.equal(organiseHref({ source: SOURCE, mode: 'once', tier: undefined, scope: '' }), `/ai/organise?source=${SOURCE}&mode=once`);
  assert.equal(organiseHref({ source: SOURCE, preview: PREVIEW }, 'organise-preview'), `/ai/organise?source=${SOURCE}&preview=${PREVIEW}#organise-preview`);
  assert.equal(organiseHref({ run: 'r', stopped: 1 }), '/ai/organise?run=r&stopped=1');
  assert.ok(isId(SOURCE));
  assert.ok(!isId('not-an-id') && !isId(undefined) && !isId(`${SOURCE}/../x`));
});

test('the choice in the address: only a provider, tier and scope the API knows', () => {
  assert.deepEqual(choiceOf({ provider: 'openai', tier: 'top', scope: 'all' }), { provider: 'openai', tier: 'top', scope: 'all' });
  assert.deepEqual(choiceOf({ provider: 'mistral', tier: 'huge', scope: 'some' }), {});
  assert.deepEqual(choiceOf({}), {});
  assert.equal(scopeLabel('new'), 'Only what is new');
  assert.equal(scopeLabel('all'), 'Everything again');
});

test('"Ask every time": the source, and optionally the provider, the model, what to send and the part', () => {
  assert.deepEqual(parseOrganisePreviewForm(form({ sourceId: SOURCE })), { ok: true, body: { sourceId: SOURCE, task: 'organise' } });
  assert.deepEqual(parseOrganisePreviewForm(form({ sourceId: SOURCE, provider: 'anthropic', tier: 'small', scope: 'all', part: '2' })), {
    ok: true,
    body: { sourceId: SOURCE, task: 'organise', provider: 'anthropic', tier: 'small', scope: 'all', part: 2 },
  });
  assert.equal(parseOrganisePreviewForm(form({ sourceId: 'x' })).ok, false);
  const bads: Array<Record<string, string>> = [{ provider: 'other' }, { tier: 'huge' }, { scope: 'some' }, { part: '0' }, { part: '1.5' }, { part: '123456' }];
  for (const bad of bads) {
    assert.equal(parseOrganisePreviewForm(form({ sourceId: SOURCE, ...bad })).ok, false, JSON.stringify(bad));
  }
});

test('approving a run: its own limit (empty: the API makes it the estimate) and its end (the usual 24 hours is the API default)', () => {
  const base = { intent: 'approve', runKey: RUN_FORM, sourceId: SOURCE, provider: 'anthropic', tier: 'small', scope: 'new' };
  assert.deepEqual(parseRunStartForm(form({ ...base, ceiling: '0.05', expiry: '24' }), LIMITS, NOW), {
    ok: true,
    form: { intent: 'approve', key: RUN_FORM, sourceId: SOURCE, body: { sources: [SOURCE], provider: 'anthropic', tier: 'small', scope: 'new', ceilingUsd: 0.05 } },
  });
  const empty = parseRunStartForm(form({ ...base, ceiling: '', expiry: '1' }), LIMITS, NOW);
  assert.ok(empty.ok);
  assert.equal(empty.form.body.ceilingUsd, undefined, 'no limit sent: the API takes the estimate rounded up to the cent');
  assert.equal(empty.form.body.expiresAt, '2026-12-04T11:00:00.000Z');
  // The longest end stops five minutes short of the limit.
  const longest = parseRunStartForm(form({ ...base, expiry: '720' }), LIMITS, NOW);
  assert.ok(longest.ok);
  assert.equal(longest.form.body.expiresAt, new Date(NOW.getTime() + 720 * 3_600_000 - 5 * 60_000).toISOString());
  // Without a scope, only what is new.
  const noScope = parseRunStartForm(form({ ...base, scope: '' }), LIMITS, NOW);
  assert.ok(noScope.ok);
  assert.equal(noScope.form.body.scope, 'new');

  const message = (fields: Record<string, string>) => {
    const r = parseRunStartForm(form({ ...base, ...fields }), LIMITS, NOW);
    return r.ok ? null : r.message;
  };
  assert.match(message({ ceiling: '0' }) ?? '', /leave it empty for the run’s estimate/);
  assert.match(message({ ceiling: '1001' }) ?? '', /\$1,000\.00/);
  assert.match(message({ ceiling: '0.005' }) ?? '', /whole cents/);
  assert.equal(message({ expiry: '5' }), 'Choose when the approval ends.');
  assert.equal(message({ intent: 'other' }), 'Reload the page and try again.');
  assert.equal(message({ runKey: 'short' }), 'Reload the page and try again.');
  assert.match(message({ sourceId: '' }) ?? '', /source is missing/);
  assert.equal(message({ provider: 'other' }), 'Choose Anthropic or OpenAI.');
  assert.equal(message({ tier: 'huge' }), 'Choose Quick, Standard or Most capable.');
  assert.match(message({ scope: 'some' }) ?? '', /only what is new, or everything again/);
});

test('starting under a standing approval names it, and never sends a limit or an end of its own', () => {
  const r = parseRunStartForm(form({ intent: 'consent', runKey: RUN_FORM, sourceId: SOURCE, provider: 'openai', tier: 'mid', scope: 'all', consentId: CONSENT, ceiling: '5', expiry: '1' }), LIMITS, NOW);
  assert.deepEqual(r, {
    ok: true,
    form: { intent: 'consent', key: RUN_FORM, sourceId: SOURCE, body: { sources: [SOURCE], provider: 'openai', tier: 'mid', scope: 'all', consentId: CONSENT } },
  });
  const missing = parseRunStartForm(form({ intent: 'consent', runKey: RUN_FORM, sourceId: SOURCE, provider: 'openai', tier: 'mid' }), LIMITS, NOW);
  assert.deepEqual(missing, { ok: false, message: 'The approval is missing. Reload the page.' });
});

test('ADR-0021 §8: "Ask once" approves this run or this source; the address names only one of the two', () => {
  assert.equal(approvalOf('run'), 'run');
  assert.equal(approvalOf('source'), 'source');
  for (const other of [undefined, '', 'standing', 'SOURCE']) assert.equal(approvalOf(other), undefined, String(other));
});

test('ADR-0021 §8: approving this source and starting: the run form names no limit, end or approval; the grant form names organising', () => {
  const fields = {
    intent: 'source', runKey: RUN_FORM, sourceId: SOURCE, provider: 'anthropic', tier: 'small', scope: 'new', task: 'organise',
    ceiling: '1.00', expiry: '24', replaces: CONSENT,
  };
  const fd = form(fields);
  fd.append('taskTier', 'find_decisions:mid');
  assert.deepEqual(parseRunStartForm(fd, LIMITS, NOW), {
    ok: true,
    form: { intent: 'source', key: RUN_FORM, sourceId: SOURCE, body: { sources: [SOURCE], provider: 'anthropic', tier: 'small', scope: 'new' } },
  });
  // The same form read as the approval: this source, organising at the model chosen, what the replaced one named kept.
  const grant = parseGrantForm(fd, 'once', LIMITS, NOW);
  assert.ok(grant.ok, JSON.stringify(grant));
  assert.deepEqual(grant.body, {
    mode: 'once', subject: { kind: 'source', id: SOURCE }, provider: 'anthropic',
    tasks: [{ task: 'find_decisions', tier: 'mid' }, { task: 'organise', tier: 'small' }], ceilingUsd: 1, replacesConsentId: CONSENT,
  });
  const ofList = parseRunStartForm(form({ ...fields, sourceId: '', from: `folder:${SOURCE}` }), LIMITS, NOW);
  assert.deepEqual(ofList, { ok: false, message: 'An approval for one source cannot start a run of a list. Approve this run instead.' });
});

test('a list in the address: a folder, a project, a saved view or an import batch, each by id or code; anything else is no list', () => {
  const FOLDER = '01900000-0000-7000-8000-0000000000f1';
  assert.deepEqual(parseFrom(`folder:${FOLDER}`), { kind: 'folder', id: FOLDER });
  assert.deepEqual(parseFrom(`project:${FOLDER.toUpperCase()}`), { kind: 'project', id: FOLDER });
  assert.deepEqual(parseFrom(`import_batch:${FOLDER}`), { kind: 'import_batch', id: FOLDER });
  assert.deepEqual(parseFrom('view:unfiled'), { kind: 'view', view: 'unfiled' });
  for (const bad of [undefined, '', 'folder:', 'folder:x', `source:${FOLDER}`, 'view:everything', 'view:toString', `folder:${FOLDER}/../x`, `project:${FOLDER}&run=1`]) {
    assert.equal(parseFrom(bad), null, String(bad));
  }
  for (const value of [`folder:${FOLDER}`, 'view:unfiled', `import_batch:${FOLDER}`]) assert.equal(fromParam(parseFrom(value)!), value);
  assert.equal(organiseHref({ from: 'view:unfiled', mode: 'once' }), '/ai/organise?from=view%3Aunfiled&mode=once');
});

test('a run of a list: the form names the list instead of a source, and the body asks the API to fix it', () => {
  const from = { kind: 'project' as const, id: '01900000-0000-7000-8000-0000000000f2' };
  const approve = parseRunStartForm(form({ intent: 'approve', runKey: RUN_FORM, from: fromParam(from), provider: 'anthropic', tier: 'small', scope: 'new', ceiling: '0.10' }), LIMITS, NOW);
  assert.deepEqual(approve, {
    ok: true,
    form: { intent: 'approve', key: RUN_FORM, from, body: { from, provider: 'anthropic', tier: 'small', scope: 'new', ceilingUsd: 0.1 } },
  });
  const standing = parseRunStartForm(form({ intent: 'consent', runKey: RUN_FORM, from: 'view:unfiled', provider: 'openai', tier: 'mid', consentId: CONSENT }), LIMITS, NOW);
  assert.deepEqual(standing, {
    ok: true,
    form: { intent: 'consent', key: RUN_FORM, from: { kind: 'view', view: 'unfiled' }, body: { from: { kind: 'view', view: 'unfiled' }, provider: 'openai', tier: 'mid', scope: 'new', consentId: CONSENT } },
  });
  // A source named wins over a list; a list that is not one is no list.
  const both = parseRunStartForm(form({ intent: 'consent', runKey: RUN_FORM, sourceId: SOURCE, from: fromParam(from), provider: 'openai', tier: 'mid', consentId: CONSENT }), LIMITS, NOW);
  assert.ok(both.ok);
  assert.deepEqual(both.form.body.sources, [SOURCE]);
  assert.equal(both.form.body.from, undefined);
  const bad = parseRunStartForm(form({ intent: 'consent', runKey: RUN_FORM, from: 'view:everything', provider: 'openai', tier: 'mid', consentId: CONSENT }), LIMITS, NOW);
  assert.equal(bad.ok, false);
});

test('a run’s list in words: how many it takes, and what it leaves out and why', () => {
  assert.equal(listWords({ sourceIds: [SOURCE], neverSend: 0, nothingNew: 0, remaining: 0 }), '1 source in this run');
  assert.equal(
    listWords({ sourceIds: [SOURCE, PREVIEW], neverSend: 2, nothingNew: 3, remaining: 40 }),
    '2 sources in this run; 2 marked never send to AI, left out; 3 with nothing new, left out; 40 more than one run takes, for a later run',
  );
});

test('the next part after a reply: under "Only what is new" covered parts drop out; under "Everything again" the parts go in order', () => {
  assert.deepEqual(nextPart({ scope: 'new', part: 1, parts: 3, covered: 4 }), { scope: 'new', part: 1 });
  assert.equal(nextPart({ scope: 'new', part: 1, parts: 1, covered: 4 }), null, 'the last part');
  assert.deepEqual(nextPart({ scope: 'new', part: 1, parts: 3, covered: 0 }), { scope: 'new', part: 2 }, 'a part that covered nothing is passed over');
  assert.equal(nextPart({ scope: 'new', part: 3, parts: 3, covered: 0 }), null);
  assert.deepEqual(nextPart({ scope: 'all', part: 1, parts: 2, covered: 5 }), { scope: 'all', part: 2 });
  assert.equal(nextPart({ scope: 'all', part: 2, parts: 2, covered: 5 }), null);
});

test('a reply in words: the suggestions wait for a person, what the checks left out, the passages organised', () => {
  const id = (n: number) => `01900000-0000-7000-8000-00000000010${n}`;
  assert.equal(droppedCount({ unknown_ref: 2, duplicate: 1 }), 3);
  assert.equal(
    replyWords({ suggestions: [{ kind: 'new_label', id: id(1) }, { kind: 'filing', id: id(2) }], dropped: { quote_not_found: 1 }, covered: 3 }),
    '2 suggestions wait for a person to confirm or reject them; 1 item of the answer left out by POII’s checks; 3 passages organised',
  );
  assert.equal(replyWords({ suggestions: [{ kind: 'label', id: id(1) }], dropped: {}, covered: 1 }), '1 suggestion waits for a person to confirm or reject it; 1 passage organised');
  assert.equal(replyWords({ suggestions: [], dropped: {}, covered: 0 }), 'No suggestions; 0 passages organised');
});

test('what a request would send, in words: the passages and the names, with what is left out and withheld', () => {
  assert.equal(passagesWords({ total: 9, covered: 4, tooLong: 1, toSend: 4, inThisPart: 3 }), '3 passages in this part, of 4 to send; 4 organised before, left out; 1 too long for one request, left out');
  assert.equal(passagesWords({ total: 1, covered: 0, tooLong: 0, toSend: 1, inThisPart: 1 }), '1 passage in this part, of 1 to send');
  const none = { labels: 0, projects: 0, folders: 0 };
  assert.deepEqual(vocabularyWords({ sent: { labels: 12, projects: 1, folders: 3 }, leftOut: none, withheld: none }), ['12 labels, 1 project and 3 folders']);
  assert.deepEqual(vocabularyWords({ sent: none, leftOut: { labels: 2, projects: 0, folders: 0 }, withheld: { labels: 0, projects: 1, folders: 1 } }), [
    '0 labels, 0 projects and 0 folders',
    '2 labels, 0 projects and 0 folders left out by POII’s limits (the most used are kept)',
    '0 labels, 1 project and 1 folder withheld: they belong to material marked never send to AI',
  ]);
  assert.equal(modelWords('anthropic', 'small', 'claude-haiku-5-5'), 'Quick (claude-haiku-5-5) with Anthropic');
});

const job = (over: Partial<JobView> = {}): Pick<JobView, 'status' | 'cancelRequested' | 'result'> => ({ status: 'running', cancelRequested: false, result: null, ...over });

function result(over: Partial<OrganiseRunResult> = {}): OrganiseRunResult {
  return {
    v: 1, consentId: CONSENT, runApproval: true, provider: 'anthropic', tier: 'small', model: 'claude-haiku-5-5', scope: 'new', stop: null, stopDetails: null,
    sources: [
      { sourceId: SOURCE, outcome: 'sent', reason: null, parts: 2, requests: [], costUsd: 0.002 },
      { sourceId: CONSENT, outcome: 'not_sent', reason: null, parts: 0, requests: [], costUsd: 0 },
    ],
    neverSendAtStart: 0, counts: { sent: 1, reused: 0, nothing_new: 0, never_send: 0, failed: 0, not_sent: 1 }, requests: 2, costUsd: 0.002,
    reusedSources: 0, estimatedCostUsd: 0.01,
    ...over,
  };
}

test('a run: where it is, whether Stop still does something, and its state in words', () => {
  assert.equal(runPhase(job({ status: 'queued' })), 'queued');
  assert.equal(runPhase(job()), 'running');
  assert.equal(runPhase(job({ cancelRequested: true })), 'stopping');
  for (const status of ['succeeded', 'failed', 'cancelled'] as const) assert.equal(runPhase(job({ status, cancelRequested: true })), 'ended');
  assert.ok(mayStop(job({ status: 'queued' })) && mayStop(job()));
  assert.ok(!mayStop(job({ cancelRequested: true })) && !mayStop(job({ status: 'succeeded' })));
  assert.equal(runStateWords(job({ status: 'queued' }), null), 'Waiting to start');
  assert.equal(runStateWords(job(), result()), 'Organising');
  assert.match(runStateWords(job({ cancelRequested: true }), result()), /^Stopping: the request on its way finishes and is counted/);
  assert.equal(runStateWords(job({ status: 'succeeded' }), result({ stop: 'finished' })), 'Finished');
  assert.equal(runStateWords(job({ status: 'cancelled' }), result({ stop: 'cancelled' })), 'Cancelled');
  // Cancelled while it waited: the job never kept a result.
  assert.equal(runStateWords(job({ status: 'cancelled', cancelRequested: true }), null), 'Cancelled before it started: nothing was sent');
  assert.equal(runStateWords(job({ status: 'failed' }), null), 'Ended with an error');
});

test('the run’s result only when it is one; its progress counts every source no longer waiting', () => {
  assert.equal(runResultOf(job()), null);
  assert.equal(runResultOf(job({ result: { v: 2, sources: [], costUsd: 0 } })), null);
  assert.equal(runResultOf(job({ result: { imported: 3 } })), null);
  const r = result();
  assert.equal(runResultOf(job({ result: r as unknown as Record<string, unknown> })), r);
  assert.equal(runProgressWords(r), '1 of 2 sources done');
  assert.equal(runProgressWords(result({ sources: [r.sources[0]!] })), '1 of 1 source done');
});

test('why a run stopped, with the limit it met', () => {
  assert.equal(stopWords(result()), null);
  assert.equal(stopWords(result({ stop: 'finished' })), 'The run went through its whole list.');
  assert.match(stopWords(result({ stop: 'cap_reached', stopDetails: { period: 'monthly' } })) ?? '', /^This month’s limit with Anthropic was reached\. Sources not reached were not sent\.$/);
  assert.match(stopWords(result({ stop: 'cap_reached', stopDetails: { period: 'daily', resetsAt: '2026-12-05T00:00:00.000Z' } })) ?? '', /^Today’s limit with Anthropic was reached\. .* It starts again .+\.$/);
  assert.equal(stopWords(result({ stop: 'ceiling', stopDetails: { ceilingUsd: 0.05 } })), 'The run reached its approval’s own limit of $0.0500. Sources not reached were not sent.');
  assert.match(stopWords(result({ stop: 'cancelled' })) ?? '', /cancelled the run/);
  // ADR-0022: the approver's own daily limit is named as such, and a run stopped because its starter may no longer use AI.
  assert.match(stopWords(result({ stop: 'cap_reached', stopDetails: { period: 'daily', scope: 'person' } })) ?? '', /^Your own daily limit with Anthropic was reached \(the owner sets it for you on People\)\./);
  assert.match(stopWords(result({ stop: 'cap_reached', stopDetails: { period: 'daily', scope: 'workspace' } })) ?? '', /^Today’s limit with Anthropic/);
  assert.match(stopWords(result({ stop: 'unavailable', stopDetails: { code: 'role_not_allowed', capability: 'ai_execute' } })) ?? '', /may no longer use AI/);
  assert.match(stopWords(result({ stop: 'unavailable', stopDetails: { code: 'role_not_allowed', capability: 'ai_top_tier' } })) ?? '', /may no longer choose Most capable/);
  assert.equal(stopWords(result({ stop: 'unavailable', stopDetails: { code: 'ai_disabled' } })), 'AI, the provider or the tier could no longer be used, or the person who started the run may no longer use AI. Nothing more was sent.');
});

test('a run’s sources lead with their titles, never an id (ADR-0023 §6); each outcome has its tag, beside its word', () => {
  assert.equal(runSourceName('Planning notes', 0, 3), 'Planning notes');
  assert.equal(runSourceName(undefined, 20, 40), 'Source 21 of 40');
  assert.deepEqual(['sent', 'reused', 'failed', 'nothing_new', 'never_send', 'not_sent'].map(outcomeTone), ['held', 'held', 'waiting', 'plain', 'plain', 'plain']);
});

test('a request of a run: what was sent is linked, an earlier answer used again sent nothing', () => {
  const sent = { part: 1, previewId: PREVIEW, status: 'sent' as const, suggestions: 2, dropped: { duplicate: 1 }, costUsd: 0.0012 };
  assert.equal(sentHref(sent), `/ai/sent/${PREVIEW}`);
  assert.equal(sentHref({ ...sent, status: 'reused' }), null);
  assert.equal(sentHref({ ...sent, status: 'sent_before' }), `/ai/sent/${PREVIEW}`);
  assert.equal(requestWords(sent), 'Part 1: sent, 2 suggestions, 1 left out by POII’s checks, $0.0012');
  assert.equal(requestWords({ ...sent, status: 'reused', suggestions: 1, dropped: {}, costUsd: 0 }), 'Part 1: used an earlier answer, 1 suggestion, $0.00');
  assert.equal(requestWords({ ...sent, part: 2, status: 'sent_before', dropped: {} }), 'Part 2: sent before a restart, 2 suggestions, $0.0012');
});

test('the refusals in plain words, each saying that nothing was sent or started', () => {
  for (const code of ['nothing_new', 'invalid_part', 'ai_disabled', 'ai_not_allowed', 'cap_reached', 'preview_expired', 'preview_stale', 'provider_unavailable', 'tier_unavailable']) {
    assert.match(explainOrganiseCode(code) ?? '', /Nothing was sent|nothing was sent/, code);
  }
  for (const code of ['consent_required', 'consent_out_of_scope']) assert.match(explainOrganiseCode(code) ?? '', /not started/, code);
  assert.match(explainOrganiseCode('nothing_new') ?? '', /Everything again/);
  assert.match(explainOrganiseCode('role_not_allowed') ?? '', /Nothing was started/);
  assert.match(explainOrganiseCode('api_timeout') ?? '', /80 seconds/);
  assert.equal(explainOrganiseCode('something_else'), null);
  // ADR-0022: a cap_reached of the approver's own daily limit says so; the workspace's keeps the general words.
  assert.match(explainOrganiseCode('cap_reached', 'person') ?? '', /^Your own daily limit with this provider is reached.*Nothing was sent/);
  assert.equal(explainOrganiseCode('cap_reached', 'workspace'), explainOrganiseCode('cap_reached'));
  assert.match(explainOrganiseCode('reuse_unavailable') ?? '', /Nothing was sent/);
});
