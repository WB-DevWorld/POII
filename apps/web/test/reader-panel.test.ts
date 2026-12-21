import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initials, panelParam, panelState, sizeWords } from '../src/lib/reader-panel';

const nothing = { panel: null, picking: false, markOpen: false, adding: false, details: false, passageAsked: false };

test('?panel= names one of the three parts; anything else names none', () => {
  assert.equal(panelParam('passage'), 'passage');
  assert.equal(panelParam('marks'), 'marks');
  assert.equal(panelParam('details'), 'details');
  for (const value of [undefined, '', 'Details', 'detail', '1', 'close']) assert.equal(panelParam(value), null);
});

test('the panel shows the marks, closed as a sheet, when nothing is open or asked for', () => {
  assert.deepEqual(panelState(nothing), { part: 'marks', open: false });
});

test('what the address names comes first, and opens the sheet', () => {
  for (const part of ['passage', 'marks', 'details'] as const) {
    assert.deepEqual(panelState({ ...nothing, panel: part, markOpen: true, details: true }), { part, open: true });
  }
});

test('an open mark, a picked passage or a passage to add opens "This passage"; ?details=1 opens "Details"', () => {
  assert.deepEqual(panelState({ ...nothing, markOpen: true }), { part: 'passage', open: true });
  assert.deepEqual(panelState({ ...nothing, picking: true }), { part: 'passage', open: true });
  assert.deepEqual(panelState({ ...nothing, adding: true }), { part: 'passage', open: true });
  assert.deepEqual(panelState({ ...nothing, details: true }), { part: 'details', open: true });
  assert.deepEqual(panelState({ ...nothing, details: true, markOpen: true }), { part: 'passage', open: true });
});

test('a passage a link points to turns the panel to "This passage" without opening a sheet over the text', () => {
  assert.deepEqual(panelState({ ...nothing, passageAsked: true }), { part: 'passage', open: false });
});

test('an avatar has the first letters of the first two words, as capitals', () => {
  assert.equal(initials('Kim Lee'), 'KL');
  assert.equal(initials('You'), 'Y');
  assert.equal(initials('anna maria de la cruz'), 'AM');
  assert.equal(initials('ChatGPT (imported)'), 'CI');
  assert.equal(initials('  user   prompt '), 'UP');
  assert.equal(initials('Émile Zola'), 'ÉZ');
  assert.equal(initials('— · —'), '?');
  assert.equal(initials(''), '?');
});

test('a size is said in bytes, KB or MB', () => {
  assert.equal(sizeWords(0), '0 bytes');
  assert.equal(sizeWords(1), '1 byte');
  assert.equal(sizeWords(999), '999 bytes');
  assert.equal(sizeWords(1000), '1 KB');
  assert.equal(sizeWords(18_204), '18 KB');
  assert.equal(sizeWords(268_400), '268 KB');
  assert.equal(sizeWords(1_000_000), '1 MB');
  assert.equal(sizeWords(1_250_000), '1.3 MB');
  assert.equal(sizeWords(42_600_000), '43 MB');
});
