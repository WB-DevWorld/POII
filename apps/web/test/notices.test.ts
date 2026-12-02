import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addToParam, noticeText, recordsListReturn } from '../src/lib/notices';

test('a confirm or reject from the records list goes back to that list, and nowhere else', () => {
  assert.equal(recordsListReturn('/records?reviewState=candidate', 'confirmed'), '/records?reviewState=candidate&notice=confirmed');
  assert.equal(
    recordsListReturn('/records?kind=decision&reviewState=candidate&offset=50&notice=rejected', 'confirmed'),
    '/records?kind=decision&reviewState=candidate&offset=50&notice=confirmed',
  );
  assert.equal(recordsListReturn('/records', 'rejected'), '/records?notice=rejected');
  assert.equal(recordsListReturn('/records?next=x&reviewState=candidate', 'confirmed'), '/records?reviewState=candidate&notice=confirmed');
  for (const bad of ['', 'https://example.com/records', '//example.com', '/records/../signin', '/recordsx', '/records?x=%2F%2Fevil', '/sources?x=1']) {
    assert.equal(recordsListReturn(bad, 'confirmed'), null, bad);
  }
  assert.equal(recordsListReturn('/records', 'bad notice'), null);
});

test('addToParam accepts a record id and nothing else', () => {
  const id = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.equal(addToParam(id), id);
  assert.equal(addToParam(id.toUpperCase()), id);
  assert.equal(addToParam([id, 'x']), id);
  for (const bad of [undefined, '', 'abc', `${id}/../x`, `${id}?x=1`, '../records', 'javascript:alert(1)']) {
    assert.equal(addToParam(bad), undefined, String(bad));
  }
});

test('the evidence notices have a text; an unknown key has none', () => {
  assert.match(noticeText('evidence-added') ?? '', /Passage added/);
  assert.match(noticeText('evidence-removed') ?? '', /Passage removed/);
  assert.equal(noticeText('<b>x</b>'), null);
});

test('a duplicate that tightened never-send says so, and says nothing new was stored', () => {
  const text = noticeText('deduplicated-never-send') ?? '';
  assert.match(text, /nothing new was stored/);
  assert.match(text, /never sent to AI/);
});
