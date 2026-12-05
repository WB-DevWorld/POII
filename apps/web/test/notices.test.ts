import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addToParam, noticeLinkText, noticeText, recordsListReturn, warningNotices } from '../src/lib/notices';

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

test('a confirm from the records list names the record, so "Choose which" can lead to it', () => {
  const id = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';
  assert.equal(
    recordsListReturn('/records?reviewState=candidate', 'confirmed-others', id),
    `/records?reviewState=candidate&notice=confirmed-others&record=${id}`,
  );
  assert.equal(recordsListReturn('/records', 'confirmed', id.toUpperCase()), `/records?notice=confirmed&record=${id}`);
  assert.equal(recordsListReturn('/records', 'confirmed', 'not-an-id'), '/records?notice=confirmed');
  assert.equal(recordsListReturn('/records', 'confirmed', '../signin'), '/records?notice=confirmed');
});

test('the first-use notices say what happened and what is left to do', () => {
  assert.equal(noticeText('created-read'), 'Saved. Select a passage to mark a decision.');
  assert.match(noticeText('confirmed-others') ?? '', /Does this replace an earlier decision\?$/);
  assert.equal(noticeLinkText['confirmed-others'], 'Choose which');
  assert.ok(warningNotices.has('confirmed-others'));
  assert.match(noticeText('confirmed-replacing') ?? '', /no longer counts as current/);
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
