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
  aiOrganiseScopeTerms,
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
  captureAiChoiceTerms,
  captureChatStateTerms,
  captureConnectionStateTerms,
  captureFidelityTerms,
  captureNeverSendReasonTerms,
  captureRefusedReasonTerms,
  captureSavesTerms,
  captureToolTerms,
  captureWayTerms,
  chatChatsScopeTerms,
  chatCitationLabelTerms,
  chatCoverageTerms,
  chatFilesScopeTerms,
  chatItemLabelTerms,
  chatLeftOutTerms,
  chatModeTerms,
  chatReadKindTerms,
  chatReadOutcomeTerms,
  chatReadRefusalTerms,
  chatScopeTerms,
  chatStatementBasisTerms,
  chatTurnStateTerms,
  chatTurnStopTerms,
  codeTitle,
  connectorGrantStateTerms,
  connectorRegisteredByTerms,
  connectorScopeTerms,
  workAppStateTerms,
  workAppTerms,
  evidenceRoleTerms,
  exportKindTerms,
  fileLeftOutTerms,
  filePartKindTerms,
  filePartStateTerms,
  fileReadReasonTerms,
  fileReadStateTerms,
  glossary,
  identifierKindTerms,
  importBatchStatusTerms,
  importItemKindTerms,
  knownByStateTerms,
  labelKindTerms,
  labelOf,
  lifecycleStatusTerms,
  linkKindPhrases,
  linkKindTerms,
  linkMadeByTerms,
  mentionTypeTerms,
  openedKindTerms,
  openingScreenTerms,
  organiseRunOutcomeTerms,
  organiseRunStopTerms,
  packSourceReasonTerms,
  placeKindTerms,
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
  relationKindTerms,
  timeStatusTerms,
  reviewOutcomeTerms,
  reviewDueReasonTerms,
  voteChoiceTerms,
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
// Files that are not text (ADR-0025 §1, §3): `as const` lists in vocabulary.ts too.
const fileReadStates = codes('fileReadStates');
const fileReadReasons = codes('fileReadReasons');
const filePartKinds = codes('filePartKinds');
const filePartStates = codes('filePartStates');
const fileLeftOutKinds = codes('fileLeftOutKinds');
const placeKinds = codes('placeKinds');
const reviewOutcomes = codes('reviewOutcomes');
const reviewDueReasons = codes('reviewDueReasons');
const voteChoices = codes('voteChoices');
const relationKinds = codes('relationKinds');

// Files and folders (ADR-0015 §5): the saved views and the opening screens are zod enums in api.ts.
const api = readFileSync(new URL('../../../packages/contracts/src/api.ts', import.meta.url), 'utf8');
function enumCodes(name: string): string[] {
  const match = new RegExp(String.raw`export const ${name} = z\.enum\(\[([^\]]*)\]\)`).exec(api);
  assert.ok(match?.[1], `${name} not found in api.ts`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
}
const browseViews = enumCodes('BrowseView');
const openingScreens = enumCodes('OpeningScreen');
// What a person opened (ADR-0023 §9 item 2): a zod enum in api.ts too.
const openedKinds = enumCodes('OpenedKind');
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
// "Work with a model" (ADR-0024 §12): zod enums in api.ts too.
const chatModes = enumCodes('ChatMode');
const chatFilesScopes = enumCodes('ChatFilesScopeKind');
const chatChatsScopes = enumCodes('ChatChatsScopeKind');
const chatStatementBases = enumCodes('ChatStatementBasis');
const chatCitationLabels = enumCodes('ChatCitationLabel');
const chatReadKinds = enumCodes('ChatReadKind');
const chatReadOutcomes = enumCodes('ChatReadOutcome');
const chatReadRefusals = enumCodes('ChatReadRefusal');
const chatTurnStopCodes = enumCodes('ChatTurnStopCode');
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
// Work apps (ADR-0027).
const workApps = enumCodes('WorkApp');
const workAppStates = enumCodes('WorkAppState');
// Organising runs (ADR-0021 §9): each source's outcome and why a run ended.
const organiseRunOutcomes = enumCodes('OrganiseRunSourceOutcome');
const organiseRunStops = enumCodes('OrganiseRunStop');
// Organising (ADR-0021 §3): which passages a request sends.
const aiOrganiseScopes = enumCodes('AiOrganiseScope');

// The import library (ADR-0015 §4): what an item is (a zod enum) and how far an upload was read (the inline `status`
// enum of ImportBatchView).
const importItemKinds = enumCodes('ImportItemKind');
const importBatchStatuses = (() => {
  const match = /status: z\.enum\(\[([^\]]*)\]\)/.exec(objectBody('ImportBatchView'));
  assert.ok(match?.[1], 'ImportBatchView.status not found in api.ts');
  return [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1] ?? '');
})();
// Why a context pack lists a source as in or out: a plain string in the contract, so the values are read from where
// the API writes them (classifySource in apps/api/src/domain/context-pack.ts).
const packSourceReasons = (() => {
  const source = readFileSync(new URL('../../api/src/domain/context-pack.ts', import.meta.url), 'utf8');
  const start = source.indexOf('function classifySource(');
  assert.ok(start >= 0, 'classifySource not found in context-pack.ts');
  const body = source.slice(start, source.indexOf('\nexport function ', start));
  // `reason: 'cited'`, and `reason: tombstone ? 'deleted' : 'not_found'`.
  const found = [...body.matchAll(/reason: (?:\w+ \? )?'([a-z_]+)'(?: : '([a-z_]+)')?/g)].flatMap(m => [m[1] ?? '', m[2] ?? '']).filter(Boolean);
  return [...new Set(found)];
})();

// Saving chats from connected tools (ADR-0026 §11): zod enums in api.ts too.
const captureTools = enumCodes('CaptureTool');
const captureWays = enumCodes('CaptureWay');
const captureFidelities = enumCodes('CaptureFidelity');
const captureChatStates = enumCodes('CaptureChatState');
const captureRefusedReasons = enumCodes('CaptureRefusedReason');
const captureConnectionStates = enumCodes('CaptureConnectionState');
const captureNeverSendReasons = enumCodes('CaptureNeverSendReason');
const captureSaves = enumCodes('CaptureSaves');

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
  [reviewOutcomes, reviewOutcomeTerms, 'review outcome'],
  [reviewDueReasons, reviewDueReasonTerms, 'review due reason'],
  [voteChoices, voteChoiceTerms, 'vote choice'],
  [relationKinds, relationKindTerms, 'relation'],
  [browseViews, browseViewTerms, 'view'],
  [openingScreens, openingScreenTerms, 'openingScreen'],
  [openedKinds, openedKindTerms, 'opened kind'],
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
  [chatModes, chatModeTerms, 'chat mode'],
  [chatFilesScopes, chatFilesScopeTerms, 'chat files scope'],
  [chatChatsScopes, chatChatsScopeTerms, 'chat earlier chats scope'],
  [chatStatementBases, chatStatementBasisTerms, 'chat statement basis'],
  [chatCitationLabels, chatCitationLabelTerms, 'chat citation label'],
  [chatReadKinds, chatReadKindTerms, 'chat read kind'],
  [chatReadOutcomes, chatReadOutcomeTerms, 'chat read outcome'],
  [chatReadRefusals, chatReadRefusalTerms, 'chat read refusal'],
  [chatTurnStopCodes, chatTurnStopTerms, 'chat turn stop code'],
  [aiAllowanceStates, aiAllowanceStateTerms, 'AI allowance state'],
  [aiCapScopes, aiCapScopeTerms, 'AI cap scope'],
  [connectorScopes, connectorScopeTerms, 'connector scope'],
  [connectorGrantStates, connectorGrantStateTerms, 'connector connection state'],
  [connectorRegisteredBy, connectorRegisteredByTerms, 'connector registeredBy'],
  [workApps, workAppTerms, 'work app'],
  [workAppStates, workAppStateTerms, 'work app connection state'],
  [suggestionKinds, suggestionKindTerms, 'suggestion kind'],
  [suggestionDropReasons, suggestionLeftOutReasonTerms, 'suggestion drop reason'],
  [organiseRunOutcomes, organiseRunOutcomeTerms, 'organising run outcome'],
  [organiseRunStops, organiseRunStopTerms, 'organising run stop'],
  [importItemKinds, importItemKindTerms, 'import item kind'],
  [importBatchStatuses, importBatchStatusTerms, 'import batch status'],
  [packSourceReasons, packSourceReasonTerms, 'pack source reason'],
  [aiOrganiseScopes, aiOrganiseScopeTerms, 'AI organising scope'],
  [captureTools, captureToolTerms, 'saved chat tool'],
  [captureWays, captureWayTerms, 'saved chat way'],
  [captureFidelities, captureFidelityTerms, 'saved chat fidelity'],
  [captureChatStates, captureChatStateTerms, 'saved chat state'],
  [captureRefusedReasons, captureRefusedReasonTerms, 'saved chat refused reason'],
  [captureConnectionStates, captureConnectionStateTerms, 'saved chat connection state'],
  [captureNeverSendReasons, captureNeverSendReasonTerms, 'saved chat never-send reason'],
  [captureSaves, captureSavesTerms, 'saved chat saves'],
  [fileReadStates, fileReadStateTerms, 'file read state'],
  [fileReadReasons, fileReadReasonTerms, 'file read reason'],
  [filePartKinds, filePartKindTerms, 'file part kind'],
  [filePartStates, filePartStateTerms, 'file part state'],
  [fileLeftOutKinds, fileLeftOutTerms, 'file left out'],
  [placeKinds, placeKindTerms, 'place kind'],
];

test('ADR-0025 §1: the labels of a file\'s states are the ones its table gives', () => {
  const label = (terms: Record<string, Term>) => Object.fromEntries(Object.entries(terms).map(([code, t]) => [code, t.label]));
  assert.deepEqual(label(fileReadStateTerms), { read: 'Read', read_in_part: 'Read in part', not_read: 'Not read' });
  assert.deepEqual(label(fileReadReasonTerms), {
    no_text: 'Not read: no text in it',
    locked: 'Not read: password-protected or old format',
    damaged: 'Not read: damaged',
    too_large: 'Not read: too large to read',
    type_not_read: 'Kept, not read',
    stopped: 'Not read: reading was stopped',
  });
});

test('the contract readers find the import library and export codes', () => {
  assert.deepEqual(importItemKinds, ['conversation', 'document']);
  assert.deepEqual(importBatchStatuses, ['reading', 'ready', 'failed']);
  assert.deepEqual([...packSourceReasons].sort(), ['archived', 'cited', 'deleted', 'filtered', 'never_send_to_ai', 'not_found']);
  // What an export is: the two stored kinds, and agent instructions, told apart by the manifest's format.
  assert.deepEqual(Object.keys(exportKindTerms).sort(), ['agent_instructions', 'backup', 'context_pack']);
  assert.match(api, /export const ExportRunView = z\.object\(\{[^}]*kind: z\.enum\(\['context_pack', 'backup'\]\)/, 'ExportRunView.kind in api.ts');
});

test('the contract readers find the label, assignment, rule and AI codes', () => {
  assert.deepEqual(labelKinds, ['topic', 'tag', 'mention']);
  assert.deepEqual(assignmentTargets, ['source', 'passage', 'record']);
  assert.deepEqual(ruleConditionKeys.sort(), ['exportProject', 'sourceKind', 'titleContains']);
  assert.deepEqual(ruleActionKeys.sort(), ['folderId', 'labelId', 'projectId']);
  assert.deepEqual(aiTiers, ['small', 'mid', 'top']);
  assert.deepEqual(aiTasks, ['find_decisions', 'ask', 'organise', 'work']);
  assert.deepEqual(aiConsentModes, ['every_request', 'once', 'standing']);
  assert.deepEqual(aiConsentSubjects, ['source', 'chat', 'workspace', 'run']);
  assert.deepEqual(aiConsentStates, ['in_force', 'expired', 'ended']);
  assert.deepEqual(aiConsentEndReasons, ['withdrawn', 'replaced', 'never_send', 'subject_deleted', 'run_finished']);
  assert.deepEqual(aiSentUnavailableReasons, ['never_send', 'not_held', 'changed']);
  assert.deepEqual(aiConsentRequiredReasons, ['unknown', 'ended', 'expired']);
  assert.deepEqual(aiConsentScopeReasons, ['task', 'provider', 'tier', 'model', 'price_version', 'subject', 'ceiling', 'scope']);
  assert.deepEqual(aiConsentRenewals, ['model', 'price_version']);
  assert.deepEqual(aiOutcomes, ['ok', 'malformed', 'refused', 'truncated', 'provider_error', 'out_of_credit', 'network_error']);
  assert.deepEqual(aiCostBases, ['reported', 'estimate', 'not_billed']);
  assert.deepEqual(aiAllowanceStates, ['on', 'off']);
  assert.deepEqual(aiCapScopes, ['workspace', 'person']);
  assert.deepEqual(aiReuseCostBases, ['reported', 'estimate']);
  assert.deepEqual(connectorScopes, ['read', 'propose']);
  assert.deepEqual(connectorGrantStates, ['active', 'revoked']);
  assert.deepEqual(connectorRegisteredBy, ['owner', 'open_registration']);
  assert.deepEqual(workApps, ['github', 'slack', 'jira', 'google_drive', 'email']);
  assert.deepEqual(workAppStates, ['ready', 'reading', 'needs_attention']);
  assert.deepEqual(suggestionKinds, ['label', 'new_label', 'filing']);
  assert.deepEqual(suggestionDropReasons, [
    'unknown_ref', 'bad_new_label', 'not_allowed_here', 'quote_not_found', 'already_there', 'rejected_before', 'duplicate', 'over_limit',
  ]);
  assert.deepEqual(organiseRunOutcomes, ['sent', 'reused', 'nothing_new', 'never_send', 'failed', 'not_sent']);
  assert.deepEqual(aiOrganiseScopes, ['new', 'all']);
  assert.deepEqual(organiseRunStops, ['finished', 'cap_reached', 'ceiling', 'withdrawn', 'expired', 'out_of_credit', 'cancelled', 'out_of_scope', 'unavailable']);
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
  assert.deepEqual(chatTurnStates, ['unsent', 'waiting', 'answered', 'answered_without_ai', 'failed', 'to_check', 'stopped']);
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
    to_check: 'Waiting for you to check', stopped: 'Stopped at a limit',
  });
  assert.deepEqual(label(chatScopeTerms), { workspace: 'Whole workspace', source: 'One source' });
  assert.equal(chatLeftOutTerms.left_out.label, 'No longer available to this chat');
  // The record labels of an answer are the review's and the reading view's own words, not new ones.
  assert.equal(chatItemLabelTerms.candidate, reviewStateTerms.candidate);
  // The screens are built (ADR-0020 step 7): Ask POII can be the opening screen, and an approval can be for one chat.
  assert.equal(openingScreenTerms.ask.label, 'Ask POII');
  for (const term of [openingScreenTerms.ask, aiConsentSubjectTerms.chat]) assert.doesNotMatch(term.meaning, /not built/i);
});

test('the contract readers find the saved-chat codes, and their labels are the ones ADR-0026 §11 gives', () => {
  assert.deepEqual(captureTools, ['claude_code', 'claude', 'chatgpt']);
  assert.deepEqual(captureWays, ['hook', 'connector']);
  assert.deepEqual(captureFidelities, ['exact', 'retold']);
  assert.deepEqual(captureChatStates, ['saving', 'ended', 'stopped', 'limit', 'deleted']);
  assert.deepEqual(captureRefusedReasons, ['changed', 'too_large', 'deleted', 'alone', 'limit']);
  assert.deepEqual(captureConnectionStates, ['waiting', 'saving', 'stopped']);
  assert.deepEqual(captureNeverSendReasons, ['connection', 'tool', 'passage']);
  assert.deepEqual(captureSaves, ['prompts', 'answers']);
  const label = (terms: Record<string, Term>) => Object.fromEntries(Object.entries(terms).map(([code, t]) => [code, t.label]));
  assert.deepEqual(label(captureFidelityTerms), { exact: 'Saved word for word', retold: 'Retold by the assistant' });
  assert.deepEqual(label(captureToolTerms), { claude_code: 'Claude Code', claude: 'Claude', chatgpt: 'ChatGPT' });
  assert.deepEqual(label(captureWayTerms), { hook: 'Saved by POII’s hook', connector: 'Saved through the connector' });
  assert.deepEqual(label(captureChatStateTerms), {
    saving: 'Saving', ended: 'Finished', stopped: 'Saving stopped', limit: 'Stopped at POII’s limit', deleted: 'Deleted in POII',
  });
  assert.deepEqual(label(captureRefusedReasonTerms), {
    changed: 'Not saved: changed after it was saved', too_large: 'Not saved: larger than POII’s limit', deleted: 'Not saved: the chat was deleted',
    alone: 'Not saved: an answer without its prompt', limit: 'Not saved: the chat reached POII’s limit',
  });
  assert.equal(captureConnectionStateTerms.waiting.label, 'Waiting for the first message');
  assert.match(captureNeverSendReasonTerms.passage.meaning, /contains a passage from a source marked never send to AI/);
});

test('ADR-0026 §6: a connection’s choice for new chats has the two choices’ words, and the connection reason quotes the first', () => {
  assert.deepEqual(Object.keys(captureAiChoiceTerms).sort(), ['false', 'true']);
  assert.equal(labelOf(captureAiChoiceTerms, 'false'), 'Keep chats from this tool away from AI');
  assert.equal(labelOf(captureAiChoiceTerms, 'true'), 'Chats from this tool may be sent to AI');
  assert.ok(captureNeverSendReasonTerms.connection.meaning.includes(`"${captureAiChoiceTerms.false.label}"`));
  assert.match(codeTitle(captureAiChoiceTerms, 'false') ?? '', /\(code: false\)$/);
  assert.ok(glossary.some(group => group.terms === captureAiChoiceTerms), 'the glossary lists the choice');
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

test('the contract readers find the codes of "Work with a model", and its labels are the ones ADR-0024 §12 gives', () => {
  const label = (terms: Record<string, Term>) => Object.fromEntries(Object.entries(terms).map(([code, t]) => [code, t.label]));
  assert.deepEqual(label(chatModeTerms), { records: 'From my records', model: 'Work with a model' });
  assert.equal(aiTaskTerms.work.label, chatModeTerms.model.label);
  assert.deepEqual(label(chatStatementBasisTerms), { records: 'From your records', model: 'From the model, not from your records' });
  assert.deepEqual(chatCitationLabels, ['confirmed', 'replaced', 'candidate', 'source', 'earlier_answer', 'earlier_message']);
  assert.deepEqual(label(chatCitationLabelTerms), {
    ...label(chatItemLabelTerms),
    earlier_answer: 'From an earlier answer, not a record', earlier_message: 'You wrote this in an earlier chat',
  });
  assert.deepEqual(label(chatReadKindTerms), {
    attachment: 'Attached by you', list: 'Listed files', read_file: 'Read a file', search: 'Searched', read_chat: 'Read an earlier chat',
  });
  assert.deepEqual(label(chatReadOutcomeTerms), { whole: 'Sent whole', part: 'Sent in part', refused: 'Not sent' });
  assert.deepEqual(label(chatReadRefusalTerms), {
    out_of_scope: 'Not sent: outside what you allowed', never_send: 'Not sent: marked never send to AI', gone: 'Not sent: no longer there',
    no_text: 'Not sent: POII has no text for it', limit: 'Not sent: this turn’s limit', person_refused: 'Not sent: you chose not to send it',
    not_understood: 'Not sent: the request was not understood',
  });
  assert.deepEqual(label(chatFilesScopeTerms), {
    named: 'Only what I attach or name', folder: 'This folder', project: 'This project', workspace: 'Everything except never-send',
  });
  assert.deepEqual(label(chatChatsScopeTerms), { none: 'No earlier chats', named: 'The chats I name', mine: 'All my chats' });
  assert.deepEqual(chatTurnStopCodes, ['work_round_limit', 'work_turn_limit']);
  assert.equal(aiConsentScopeTerms.scope.label, 'More to read than approved');
});
