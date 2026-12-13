import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  actorKindTerms,
  aiAllowanceStateTerms,
  aiCapScopeTerms,
  aiConsentEndReasonTerms,
  aiConsentModeTerms,
  aiConsentRenewalTerms,
  aiConsentRequiredTerms,
  aiConsentScopeTerms,
  aiConsentStateTerms,
  aiConsentSubjectTerms,
  aiCostBasisTerms,
  aiOutcomeTerms,
  aiReuseChoiceTerms,
  aiSentUnavailableTerms,
  aiTaskTerms,
  aiTierTerms,
  anchorResultTerms,
  assignmentMadeByTerms,
  assignmentStateTerms,
  assignmentTargetTerms,
  authorityTerms,
  memberRoleTerms,
  browseViewTerms,
  chatCoverageTerms,
  chatItemLabelTerms,
  chatLeftOutTerms,
  chatScopeTerms,
  chatTurnStateTerms,
  codeTitle,
  connectorGrantStateTerms,
  connectorRegisteredByTerms,
  connectorScopeTerms,
  evidenceRoleTerms,
  glossary,
  identifierKindTerms,
  knownByStateTerms,
  labelKindTerms,
  labelOf,
  lifecycleStatusTerms,
  linkKindPhrases,
  linkKindTerms,
  linkMadeByTerms,
  mentionTypeTerms,
  openingScreenTerms,
  recordCurrentTerms,
  recordKindTerms,
  reviewStateTerms,
  shareKindTerms,
  shareLinkStateTerms,
  shareViewerClientTerms,
  sourceKindTerms,
  ruleActionTerms,
  ruleConditionTerms,
  statedRoleTerms,
  statementModeTerms,
  suggestionLeftOutReasonTerms,
  suggestionKindTerms,
  timeStatusTerms,
  type Term,
} from '../src/lib/labels';

// The unit tests run without building the contracts package, so the codes are read from its source.
const vocabulary = readFileSync(new URL('../../../packages/contracts/src/vocabulary.ts', import.meta.url), 'utf8');
function codes(name: string): string[] {
  const match = new RegExp(String.raw`export const ${name} = \[([^\]]*)\] as const`).exec(vocabulary);
  assert.ok(match?.[1], `${name} not found in vocabulary.ts`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
}
const recordKinds = codes('recordKinds');
const reviewStates = codes('reviewStates');
const lifecycleStatuses = codes('lifecycleStatuses');
const statedRoles = codes('statedRoles');
const statementModes = codes('statementModes');
const timeStatuses = codes('timeStatuses');
const actorKinds = codes('actorKinds');
const authorities = codes('authorities');
const evidenceRoles = codes('evidenceRoles');
const anchorResults = codes('anchorResults');

// Files and folders (ADR-0015 §5): the saved views and the opening screens are zod enums in api.ts.
const api = readFileSync(new URL('../../../packages/contracts/src/api.ts', import.meta.url), 'utf8');
function enumCodes(name: string): string[] {
  const match = new RegExp(String.raw`export const ${name} = z\.enum\(\[([^\]]*)\]\)`).exec(api);
  assert.ok(match?.[1], `${name} not found in api.ts`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
}
const browseViews = enumCodes('BrowseView');
const openingScreens = enumCodes('OpeningScreen');
// Typed links between sources and recognition (ADR-0015 §6): zod enums in api.ts too.
const linkKinds = enumCodes('LinkKind');
const linkMadeBys = enumCodes('LinkMadeBy');
const identifierKinds = enumCodes('IdentifierKind');
// "Do your AI tools know?" (ADR-0015 §3): a zod enum in api.ts too.
const knownByStates = enumCodes('KnownByState');
// People and invitations (ADR-0016): a zod enum in api.ts too.
const memberRoles = enumCodes('MemberRole');
// Share links (ADR-0016 slice 2): zod enums in api.ts too.
const shareKinds = enumCodes('ShareLinkKind');
const shareLinkStates = enumCodes('ShareLinkState');
const shareViewerClients = enumCodes('ShareViewerClient');

// Labels, assignments and rules (ADR-0015 §6): zod enums, the inline `target` enum of AssignmentView, and the keys of
// a rule's condition and action objects.
const labelKinds = enumCodes('LabelKind');
const mentionTypes = enumCodes('MentionType');
const assignmentStates = enumCodes('AssignmentState');
const assignmentMadeBy = enumCodes('AssignmentMadeBy');
function objectBody(name: string): string {
  const start = api.indexOf(`export const ${name} = z.object({`);
  assert.ok(start >= 0, `${name} not found in api.ts`);
  const open = api.indexOf('{', api.indexOf('z.object(', start));
  let depth = 0;
  for (let i = open; i < api.length; i++) {
    if (api[i] === '{') depth++;
    if (api[i] === '}' && --depth === 0) return api.slice(open + 1, i);
  }
  throw new Error(`${name}: unbalanced braces`);
}
/** The top-level keys of a `z.object({ … })` in api.ts (nested objects and comments are skipped). */
function objectKeys(name: string): string[] {
  const body = objectBody(name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const keys: string[] = [];
  let depth = 0;
  for (const m of body.matchAll(/[{}()[\]]|(?:^|[,{\s])([A-Za-z]\w*)\s*:/g)) {
    if (m[0] === '{' || m[0] === '(' || m[0] === '[') depth++;
    else if (m[0] === '}' || m[0] === ')' || m[0] === ']') depth--;
    else if (depth === 0 && m[1]) keys.push(m[1]);
  }
  return keys;
}
const assignmentTargets = (() => {
  const match = /target: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('AssignmentView'));
  assert.ok(match?.[1], 'AssignmentView.target not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();
const ruleConditionKeys = objectKeys('RuleCondition');
const ruleActionKeys = objectKeys('RuleAction');
// AI models per task (ADR-0018): zod enums in api.ts too.
const aiTiers = enumCodes('AiTier');
const aiTasks = enumCodes('AiTask');
// AI consent modes (ADR-0019): zod enums in api.ts too.
const aiConsentModes = enumCodes('AiConsentMode');
const aiConsentSubjects = enumCodes('AiConsentSubjectKind');
const aiConsentStates = enumCodes('AiConsentState');
const aiConsentEndReasons = enumCodes('AiConsentEndReason');
const aiSentUnavailableReasons = enumCodes('AiSentUnavailableReason');
const aiConsentRequiredReasons = enumCodes('AiConsentRequiredReason');
const aiConsentScopeReasons = enumCodes('AiConsentScopeReason');
const aiConsentRenewals = enumCodes('AiConsentRenewal');
const aiOutcomes = enumCodes('AiOutcome');
// Organising suggestions (ADR-0021): zod enums in api.ts too.
const suggestionKinds = enumCodes('SuggestionKind');
const suggestionDropReasons = enumCodes('SuggestionDropReason');
// The inline `basis` enum of AiReplyCost (how a cost was found).
const aiCostBases = (() => {
  const match = /basis: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('AiReplyCost'));
  assert.ok(match?.[1], 'AiReplyCost.basis not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();
// The approver's own AI allowance (ADR-0022): zod enums in api.ts too.
const aiAllowanceStates = enumCodes('AiAllowanceState');
const aiCapScopes = enumCodes('AiCapScope');

// ADR-0018 §6, reused results: `reuse` is a boolean of the execute and run requests (its codes are its two values), and
// the stored answer's `costBasis` is an inline enum of AiReuseOffer, read with the words of `basis`.
const aiReuseChoices = (() => {
  for (const name of ['AiExecuteRequest', 'AiRunRequest']) {
    assert.match(api, new RegExp(String.raw`export const ${name} = [^;]*reuse: z\.boolean\(\)\.optional\(\)`), `${name}.reuse not found in api.ts`);
  }
  return ['true', 'false'];
})();
const aiReuseCostBases = (() => {
  const match = /costBasis: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('AiReuseOffer'));
  assert.ok(match?.[1], 'AiReuseOffer.costBasis not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();
// Ask POII (ADR-0020): zod enums in api.ts too, and the inline `kind` enum of SourceView.
const chatScopes = enumCodes('ChatScopeKind');
const chatTurnStates = enumCodes('ChatTurnState');
const chatCoverages = enumCodes('ChatCoverage');
const chatItemLabels = enumCodes('ChatItemLabel');
const sourceKinds = (() => {
  const match = /kind: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('SourceView'));
  assert.ok(match?.[1], 'SourceView.kind not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();

// The connector (ADR-0015 §13): zod enums in api.ts, and the inline `registeredBy` enum of ConnectorClientView.
const connectorScopes = enumCodes('ConnectorScope');
const connectorGrantStates = enumCodes('ConnectorGrantState');
const connectorRegisteredBy = (() => {
  const match = /registeredBy: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('ConnectorClientView'));
  assert.ok(match?.[1], 'ConnectorClientView.registeredBy not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();

// ADR-0023 §5, "Decided now" as a filter of Records: `current` is an inline enum of the records list's filters.
const recordCurrents = (() => {
  const match = /const RecordFilters = \{[^}]*?current: z\.enum\(\[([^\]]*)\]\)/.exec(api);
  assert.ok(match?.[1], 'RecordFilters.current not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();

// ADR-0014: every contract code has exactly one label, and no two codes of a field share a label.
const pairs: [readonly string[], Record<string, Term>, string][] = [
  [recordKinds, recordKindTerms, 'kind'],
  [reviewStates, reviewStateTerms, 'reviewState'],
  [lifecycleStatuses, lifecycleStatusTerms, 'lifecycleStatus'],
  [statedRoles, statedRoleTerms, 'statedRole'],
  [statementModes, statementModeTerms, 'statementMode'],
  [timeStatuses, timeStatusTerms, 'timeStatus'],
  [actorKinds, actorKindTerms, 'actorKind'],
  [authorities, authorityTerms, 'authority'],
  [evidenceRoles, evidenceRoleTerms, 'evidenceRole'],
  [anchorResults, anchorResultTerms, 'anchorResult'],
  [recordCurrents, recordCurrentTerms, 'current (records list)'],
  [browseViews, browseViewTerms, 'view'],
  [openingScreens, openingScreenTerms, 'openingScreen'],
  [linkKinds, linkKindTerms, 'link kind'],
  [linkMadeBys, linkMadeByTerms, 'link madeBy'],
  [identifierKinds, identifierKindTerms, 'identifier kind'],
  [knownByStates, knownByStateTerms, 'known by state'],
  [memberRoles, memberRoleTerms, 'role'],
  [shareKinds, shareKindTerms, 'share link kind'],
  [shareLinkStates, shareLinkStateTerms, 'share link state'],
  [shareViewerClients, shareViewerClientTerms, 'share view client'],
  [labelKinds, labelKindTerms, 'label kind'],
  [mentionTypes, mentionTypeTerms, 'mentionType'],
  [assignmentStates, assignmentStateTerms, 'assignment state'],
  [assignmentMadeBy, assignmentMadeByTerms, 'assignment madeBy'],
  [assignmentTargets, assignmentTargetTerms, 'assignment target'],
  [ruleConditionKeys, ruleConditionTerms, 'rule condition'],
  [ruleActionKeys, ruleActionTerms, 'rule action'],
  [aiTiers, aiTierTerms, 'AI tier'],
  [aiTasks, aiTaskTerms, 'AI task'],
  [aiConsentModes, aiConsentModeTerms, 'AI consent mode'],
  [aiConsentSubjects, aiConsentSubjectTerms, 'AI consent subject'],
  [aiConsentStates, aiConsentStateTerms, 'AI consent state'],
  [aiConsentEndReasons, aiConsentEndReasonTerms, 'AI consent end reason'],
  [aiSentUnavailableReasons, aiSentUnavailableTerms, 'AI sent unavailable reason'],
  [aiConsentRequiredReasons, aiConsentRequiredTerms, 'AI consent required reason'],
  [aiConsentScopeReasons, aiConsentScopeTerms, 'AI consent scope reason'],
  [aiConsentRenewals, aiConsentRenewalTerms, 'AI consent renewal'],
  [aiOutcomes, aiOutcomeTerms, 'AI outcome'],
  [aiCostBases, aiCostBasisTerms, 'AI cost basis'],
  [aiReuseChoices, aiReuseChoiceTerms, 'AI reuse choice'],
  [sourceKinds, sourceKindTerms, 'source kind'],
  [chatScopes, chatScopeTerms, 'chat scope'],
  [chatTurnStates, chatTurnStateTerms, 'chat turn state'],
  [chatCoverages, chatCoverageTerms, 'chat coverage'],
  [chatItemLabels, chatItemLabelTerms, 'chat item label'],
  [aiAllowanceStates, aiAllowanceStateTerms, 'AI allowance state'],
  [aiCapScopes, aiCapScopeTerms, 'AI cap scope'],
  [connectorScopes, connectorScopeTerms, 'connector scope'],
  [connectorGrantStates, connectorGrantStateTerms, 'connector connection state'],
  [connectorRegisteredBy, connectorRegisteredByTerms, 'connector registeredBy'],
  [suggestionKinds, suggestionKindTerms, 'suggestion kind'],
  [suggestionDropReasons, suggestionLeftOutReasonTerms, 'suggestion drop reason'],
];

test('the contract readers find the label, assignment, rule and AI codes', () => {
  assert.deepEqual(labelKinds, ['topic', 'tag', 'mention']);
  assert.deepEqual(assignmentTargets, ['source', 'passage', 'record']);
  assert.deepEqual(ruleConditionKeys.sort(), ['exportProject', 'sourceKind', 'titleContains']);
  assert.deepEqual(ruleActionKeys.sort(), ['folderId', 'labelId', 'projectId']);
  assert.deepEqual(aiTiers, ['small', 'mid', 'top']);
  assert.deepEqual(aiTasks, ['find_decisions', 'ask', 'organise']);
  assert.deepEqual(aiConsentModes, ['every_request', 'once', 'standing']);
  assert.deepEqual(aiConsentSubjects, ['source', 'chat', 'workspace']);
  assert.deepEqual(aiConsentStates, ['in_force', 'expired', 'ended']);
  assert.deepEqual(aiConsentEndReasons, ['withdrawn', 'replaced', 'never_send', 'subject_deleted']);
  assert.deepEqual(aiSentUnavailableReasons, ['never_send', 'not_held', 'changed']);
  assert.deepEqual(aiConsentRequiredReasons, ['unknown', 'ended', 'expired']);
  assert.deepEqual(aiConsentScopeReasons, ['task', 'provider', 'tier', 'model', 'price_version', 'subject', 'ceiling']);
  assert.deepEqual(aiConsentRenewals, ['model', 'price_version']);
  assert.deepEqual(aiOutcomes, ['ok', 'malformed', 'refused', 'truncated', 'provider_error', 'out_of_credit', 'network_error']);
  assert.deepEqual(aiCostBases, ['reported', 'estimate', 'not_billed']);
  assert.deepEqual(aiAllowanceStates, ['on', 'off']);
  assert.deepEqual(aiCapScopes, ['workspace', 'person']);
  assert.deepEqual(aiReuseCostBases, ['reported', 'estimate']);
  assert.deepEqual(connectorScopes, ['read', 'propose']);
  assert.deepEqual(connectorGrantStates, ['active', 'revoked']);
  assert.deepEqual(connectorRegisteredBy, ['owner', 'open_registration']);
  assert.deepEqual(suggestionKinds, ['label', 'new_label', 'filing']);
  assert.deepEqual(suggestionDropReasons, [
    'unknown_ref', 'bad_new_label', 'not_allowed_here', 'quote_not_found', 'already_there', 'rejected_before', 'duplicate', 'over_limit',
  ]);
});

test('ADR-0023 §5: "Decided now" is the filter of Records and the saved view of Files alike, and says what it leaves out', () => {
  assert.equal(labelOf(recordCurrentTerms, 'true'), 'Decided now');
  assert.equal(labelOf(recordCurrentTerms, 'true'), labelOf(browseViewTerms, 'decided_now'), 'one name for what counts now, in Records and in Files');
  assert.match(recordCurrentTerms.true.meaning, /confirmed/);
  assert.match(recordCurrentTerms.true.meaning, /no confirmed record has replaced/);
  assert.match(codeTitle(recordCurrentTerms, 'true') ?? '', /\(code: true\)$/);
});

test('ADR-0018 §6: a stored answer’s cost then has the words of a reply’s cost basis; Use it and Run again are its two choices', () => {
  for (const basis of aiReuseCostBases) assert.ok(aiCostBasisTerms[basis as keyof typeof aiCostBasisTerms], `costBasis ${basis} has no label`);
  assert.equal(labelOf(aiReuseChoiceTerms, 'true'), 'Use it');
  assert.equal(labelOf(aiReuseChoiceTerms, 'false'), 'Run again');
  assert.match(aiReuseChoiceTerms.true.meaning, /nothing is sent and nothing is spent/);
  assert.match(aiReuseChoiceTerms.true.meaning, /awaiting review/);
  assert.match(codeTitle(aiReuseChoiceTerms, 'false') ?? '', /\(code: false\)$/);
});

test('the contract readers find the Ask POII codes, and its labels are the ones ADR-0020 §9 gives', () => {
  assert.deepEqual(sourceKinds, ['paste', 'upload', 'import', 'chat']);
  assert.deepEqual(chatScopes, ['workspace', 'source']);
  assert.deepEqual(chatTurnStates, ['unsent', 'waiting', 'answered', 'answered_without_ai', 'failed']);
  assert.deepEqual(chatCoverages, ['answered', 'partly', 'not_covered']);
  assert.deepEqual(chatItemLabels, ['confirmed', 'replaced', 'candidate', 'source']);
  const label = (terms: Record<string, Term>) => Object.fromEntries(Object.entries(terms).map(([code, t]) => [code, t.label]));
  assert.equal(sourceKindTerms.chat.label, 'Ask POII chat');
  assert.equal(sourceKindTerms.import.label, 'Chat import', 'import stays "Chat import"');
  assert.equal(aiTaskTerms.ask.label, 'Ask POII');
  assert.deepEqual(label(chatCoverageTerms), { answered: 'Answered', partly: 'Partly answered', not_covered: 'Nothing found covers this' });
  assert.deepEqual(label(chatItemLabelTerms), {
    confirmed: 'Confirmed', replaced: 'Replaced', candidate: 'Awaiting review', source: 'From a source, not a record',
  });
  assert.deepEqual(label(chatTurnStateTerms), {
    unsent: 'Not sent', waiting: 'Waiting for the answer', answered: 'Answered', answered_without_ai: 'Answered without AI', failed: 'No answer',
  });
  assert.deepEqual(label(chatScopeTerms), { workspace: 'Whole workspace', source: 'One source' });
  assert.equal(chatLeftOutTerms.left_out.label, 'No longer available to this chat');
  // The record labels of an answer are the review's and the reading view's own words, not new ones.
  assert.equal(chatItemLabelTerms.candidate, reviewStateTerms.candidate);
  // The screens are built (ADR-0020 step 7): Ask POII can be the opening screen, and an approval can be for one chat.
  assert.equal(openingScreenTerms.ask.label, 'Ask POII');
  for (const term of [openingScreenTerms.ask, aiConsentSubjectTerms.chat]) assert.doesNotMatch(term.meaning, /not built/i);
});

test('every contract code has a label and a meaning, and labels are unique per field', () => {
  for (const [codes, terms, field] of pairs) {
    assert.deepEqual(Object.keys(terms).sort(), [...codes].sort(), `${field}: labels and contract codes differ`);
    const labels = Object.values(terms).map(t => t.label.toLowerCase());
    assert.equal(new Set(labels).size, labels.length, `${field}: two codes share a label`);
    for (const [code, term] of Object.entries(terms)) {
      assert.ok(term.label.trim() && term.meaning.trim(), `${field}.${code} needs a label and a meaning`);
    }
  }
});

test('every link kind reads from this source and to this source, naming the other source once', () => {
  assert.deepEqual(Object.keys(linkKindPhrases).sort(), [...linkKinds].sort(), 'link phrases and contract kinds differ');
  for (const [kind, { fromThis, toThis }] of Object.entries(linkKindPhrases)) {
    for (const phrase of [fromThis, toThis]) assert.equal(phrase.split('{other}').length, 2, `${kind}: "${phrase}" names {other} once`);
    if (kind === 'same_as') assert.equal(fromThis, toThis, 'same as has no direction');
    else {
      assert.match(fromThis, /^This /, `${kind}: from this source starts with "This"`);
      assert.match(toThis, / this$/, `${kind}: to this source ends with "this"`);
    }
  }
});

test('the code stays visible next to the word', () => {
  assert.equal(labelOf(reviewStateTerms, 'candidate'), 'Awaiting review');
  assert.match(codeTitle(reviewStateTerms, 'candidate') ?? '', /\(code: candidate\)$/);
  // A code the web app does not know yet is shown as it is, never hidden.
  assert.equal(labelOf(reviewStateTerms, 'brand_new_state'), 'brand new state');
  assert.equal(codeTitle(reviewStateTerms, 'brand_new_state'), 'code: brand_new_state');
});

test('docs/glossary.md lists every label with its code', () => {
  const doc = readFileSync(new URL('../../../docs/glossary.md', import.meta.url), 'utf8');
  for (const group of glossary) {
    for (const [code, term] of Object.entries(group.terms)) {
      assert.ok(doc.includes(`| ${term.label} | \`${code}\` |`), `docs/glossary.md is missing the row "| ${term.label} | \`${code}\` |"`);
    }
  }
});
