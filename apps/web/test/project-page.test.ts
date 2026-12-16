import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isChat, projectHref, sectionOf } from '../src/lib/project-page';

const P = '0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b';

test('a project page section is one of five known words; anything else is the overview', () => {
  assert.equal(sectionOf('chats'), 'chats');
  assert.equal(sectionOf('records'), 'records');
  assert.equal(sectionOf('connections'), 'connections');
  assert.equal(sectionOf('timeline'), 'overview', 'after launch');
  assert.equal(sectionOf(undefined), 'overview');
  assert.equal(sectionOf('<script>'), 'overview');
});

test('the address of each section; the overview is the page itself', () => {
  assert.equal(projectHref(P), `/projects/${P}`);
  assert.equal(projectHref(P, 'overview', 50), `/projects/${P}?offset=50`);
  assert.equal(projectHref(P, 'files'), `/projects/${P}?section=files`);
  assert.equal(projectHref(P, 'files', 100), `/projects/${P}?section=files&offset=100`);
  assert.equal(projectHref(P, 'connections'), `/projects/${P}?section=connections`);
});

test('chats are conversations brought in and Ask POII chats; the rest are files', () => {
  assert.equal(isChat({ kind: 'import' }), true);
  assert.equal(isChat({ kind: 'chat' }), true);
  assert.equal(isChat({ kind: 'paste' }), false);
  assert.equal(isChat({ kind: 'upload' }), false);
});
