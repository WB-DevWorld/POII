import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  actorKindTerms,
  anchorResultTerms,
  authorityTerms,
  browseViewTerms,
  codeTitle,
  evidenceRoleTerms,
  glossary,
  identifierKindTerms,
  labelOf,
  lifecycleStatusTerms,
  linkKindPhrases,
  linkKindTerms,
  linkMadeByTerms,
  openingScreenTerms,
  recordKindTerms,
  reviewStateTerms,
  statedRoleTerms,
  statementModeTerms,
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
  [browseViews, browseViewTerms, 'view'],
  [openingScreens, openingScreenTerms, 'openingScreen'],
  [linkKinds, linkKindTerms, 'link kind'],
  [linkMadeBys, linkMadeByTerms, 'link madeBy'],
  [identifierKinds, identifierKindTerms, 'identifier kind'],
];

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
