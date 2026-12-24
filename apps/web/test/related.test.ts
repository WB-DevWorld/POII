// How records relate (owner request 2026-12-23): the page's address and the line on what two records share.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markOf, relatedHref, relatedRecordParam, sharedLine } from '../src/lib/related';

const ID = '01a2a4f6-9f11-70c2-994b-67955c8bef2c';

test('the address carries the record and the page, and only a well-formed id is read back', () => {
  assert.equal(relatedHref(ID), `/related?record=${ID}`);
  assert.equal(relatedHref(ID, 20), `/related?record=${ID}&offset=20`);
  assert.equal(relatedRecordParam(ID), ID);
  assert.equal(relatedRecordParam('../records'), null);
  assert.equal(relatedRecordParam(['a']), null);
});

test('the shared line counts sources and labels, and says nothing when nothing is shared', () => {
  assert.equal(sharedLine(0, 0), '');
  assert.equal(sharedLine(1, 0), '1 source in common');
  assert.equal(sharedLine(2, 1), '2 sources in common, 1 label in common');
});

test('a confirmed record that no longer counts now shows as replaced', () => {
  assert.equal(markOf({ reviewState: 'confirmed', countsNow: true }), 'confirmed');
  assert.equal(markOf({ reviewState: 'confirmed', countsNow: false }), 'replaced');
  assert.equal(markOf({ reviewState: 'candidate', countsNow: false }), 'candidate');
});
