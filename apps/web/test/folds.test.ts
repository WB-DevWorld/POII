import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionsFold, foldHref, sourcesFold } from '../src/lib/folds';

// ADR-0023 §5: an old link keeps working, with its query.

test('a fold sets its own parameters first and carries every other one of the old address, in order', () => {
  assert.equal(foldHref('/records', { kind: 'decision' }), '/records?kind=decision');
  assert.equal(foldHref('/records', { kind: 'decision' }, { offset: '50', notice: 'confirmed' }), '/records?kind=decision&offset=50&notice=confirmed');
  assert.equal(foldHref('/files', {}, { tag: ['a', 'b'] }), '/files?tag=a&tag=b', 'a repeated parameter stays repeated');
  assert.equal(foldHref('/files', {}), '/files');
});

test('a parameter the fold sets itself is not taken from the old address', () => {
  assert.equal(foldHref('/records', { kind: 'decision' }, { kind: 'fact' }), '/records?kind=decision');
});

test('/decisions lands on Records filtered to the decisions that count now', () => {
  assert.equal(decisionsFold(), '/records?kind=decision&current=true');
  assert.equal(decisionsFold({ offset: '50' }), '/records?kind=decision&current=true&offset=50');
  assert.equal(decisionsFold({ current: 'false' }), '/records?kind=decision&current=true');
});

test('values are encoded: nothing in the old query can change where the new address leads', () => {
  const href = decisionsFold({ x: '//evil.example/?a=1&b=2' });
  assert.ok(href.startsWith('/records?'));
  assert.equal(new URL(href, 'http://poii.test').searchParams.get('x'), '//evil.example/?a=1&b=2');
});

test('/sources lands on All files and folders, with the same choice of active, archived or all sources', () => {
  assert.equal(sourcesFold(), '/files?archived=active');
  assert.equal(sourcesFold({ archived: 'false' }), '/files?archived=active');
  assert.equal(sourcesFold({ archived: 'true' }), '/files?archived=archived');
  assert.equal(sourcesFold({ archived: 'all' }), '/files?archived=all');
  assert.equal(sourcesFold({ archived: 'nonsense' }), '/files?archived=active');
});

test('/sources keeps choosing a source for a record, and a notice, but not its page number', () => {
  const R = '0b7a6c1e-2f3d-4a5b-8c9d-0e1f2a3b4c5d';
  assert.equal(sourcesFold({ addTo: R }), `/files?archived=active&addTo=${R}`);
  assert.equal(sourcesFold({ archived: 'all', offset: '100', notice: 'deleted' }), '/files?archived=all&notice=deleted');
});
