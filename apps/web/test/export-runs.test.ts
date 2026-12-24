// The Export page's list of earlier exports (ADR-0023 §6): what a row leads with is a title or what the export holds,
// never its kind, its id or a code. Pure helpers; nothing mocked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportKindCode, exportRunFor, exportRunHolds, exportRunTitle } from '../src/lib/export-runs';
import { exportKindTerms, labelOf } from '../src/lib/labels';

const source = (n: number) => Array.from({ length: n }, (_, i) => ({ sourceId: `s${i}` }));
const pack = (manifest: Record<string, unknown>) => ({ kind: 'context_pack' as const, manifest: { format: 'poii.context-pack', ...manifest } });
const agent = (included: number, withheld: number) =>
  ({ kind: 'context_pack' as const, manifest: { format: 'poii.agent-instructions', included: source(included), withheld: source(withheld) } });
const backup = { kind: 'backup' as const, manifest: {} };

test('what an export is: the stored kind, with agent instructions told apart by the manifest format; each has one plain word', () => {
  assert.equal(exportKindCode(pack({})), 'context_pack');
  assert.equal(exportKindCode(agent(1, 0)), 'agent_instructions');
  assert.equal(exportKindCode(backup), 'backup');
  assert.deepEqual(
    [pack({}), agent(1, 0), backup].map(run => labelOf(exportKindTerms, exportKindCode(run))),
    ['Context pack', 'Agent instructions', 'Backup'],
  );
});

test('a row leads with the title a person gave the pack, or else with what it holds and who it is for', () => {
  assert.equal(exportRunTitle(pack({ selection: { title: '  Handover for the depot team ' }, destination: 'ai', recordCount: 4 })), 'Handover for the depot team');
  assert.equal(exportRunTitle(pack({ selection: { title: '   ' }, destination: 'ai', recordCount: 4 })), '4 records for an AI');
  assert.equal(exportRunTitle(pack({ selection: {}, destination: 'person', recordCount: 1 })), '1 record for a person');
  assert.equal(exportRunTitle(pack({ destination: 'person' })), 'Records for a person');
  assert.equal(exportRunTitle(pack({})), 'Records in a file');
  assert.equal(exportRunTitle(agent(8, 1)), '8 decisions and requirements for a coding agent');
  assert.equal(exportRunTitle(agent(1, 0)), '1 decision or requirement for a coding agent');
  assert.equal(exportRunTitle({ kind: 'context_pack', manifest: { format: 'poii.agent-instructions' } }), 'Decisions and requirements for a coding agent');
  assert.equal(exportRunTitle(backup), 'Everything in the workspace');
});

test('no row leads with its kind, a code or an id, unless a person titled it so', () => {
  const kinds = Object.entries(exportKindTerms).flatMap(([code, term]) => [code, term.label.toLowerCase()]);
  for (const run of [pack({ destination: 'ai', recordCount: 2 }), pack({}), agent(3, 0), agent(0, 0), backup]) {
    const title = exportRunTitle(run).toLowerCase();
    for (const kind of kinds) assert.ok(!title.startsWith(kind), `"${title}" starts with the kind "${kind}"`);
    assert.doesNotMatch(title, /^[0-9a-f]{8}-|^[a-z]+(_[a-z]+)+\b|^poii\./);
  }
});

test('who a pack is for, and what an export took in and left out, in the words of the page', () => {
  assert.equal(exportRunFor(pack({ destination: 'ai' })), 'for an AI');
  assert.equal(exportRunFor(pack({ destination: 'person' })), 'for a person');
  assert.equal(exportRunFor(pack({})), null);
  assert.equal(exportRunFor(agent(1, 0)), null);
  assert.equal(exportRunFor(backup), null);
  assert.equal(
    exportRunHolds(pack({ included: source(3), excluded: source(1), unavailable: [] })),
    '3 sources included · 1 left out · 0 could not be included',
  );
  assert.equal(exportRunHolds(pack({ included: source(1) })), '1 source included · 0 left out · 0 could not be included');
  assert.equal(exportRunHolds(agent(8, 2)), '2 more are withheld: never sent to AI');
  assert.equal(exportRunHolds(agent(8, 1)), '1 more is withheld: never sent to AI');
  assert.equal(exportRunHolds(agent(8, 0)), 'nothing withheld');
  assert.equal(exportRunHolds(backup), null);
});

test('a listed export (view=summary) gives its lists as counts, and reads the same', () => {
  const listed = pack({ destination: 'ai', recordCount: 2, included: 3, excluded: 1, unavailable: 0 });
  const whole = pack({ destination: 'ai', recordCount: 2, included: source(3), excluded: source(1), unavailable: [] });
  assert.equal(exportRunHolds(listed), exportRunHolds(whole));
  assert.equal(exportRunHolds(listed), '3 sources included · 1 left out · 0 could not be included');
  const agentListed = { kind: 'context_pack' as const, manifest: { format: 'poii.agent-instructions', included: 4, withheld: 2 } };
  assert.equal(exportRunTitle(agentListed), exportRunTitle(agent(4, 2)));
  assert.equal(exportRunHolds(agentListed), exportRunHolds(agent(4, 2)));
});
