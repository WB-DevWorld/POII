import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionsRedirect, DECIDED_NOW_DECISIONS } from '../src/lib/decided-now';

// ADR-0023 §5: /decisions folds into Records with "Decided now" and the kind Decision. The browser tests
// (decided-now.spec.ts) follow the redirect; these pin the address it builds.

test('an old link without a query leads to Records, Decided now, decisions only', () => {
  assert.equal(decisionsRedirect({}), '/records?kind=decision&current=true');
  assert.deepEqual(DECIDED_NOW_DECISIONS, { kind: 'decision', current: 'true' });
});

test('the rest of the query comes along, every value of a repeated parameter in order, encoded', () => {
  assert.equal(decisionsRedirect({ from: 'start' }), '/records?kind=decision&current=true&from=start');
  assert.equal(decisionsRedirect({ a: ['1', '2'], b: '' }), '/records?kind=decision&current=true&a=1&a=2&b=');
  assert.equal(decisionsRedirect({ q: 'one region & more' }), '/records?kind=decision&current=true&q=one+region+%26+more');
  assert.equal(decisionsRedirect({ offset: '50', lifecycleStatus: 'decided' }), '/records?kind=decision&current=true&offset=50&lifecycleStatus=decided');
  assert.equal(decisionsRedirect({ gone: undefined }), '/records?kind=decision&current=true');
});

test('the old page read no parameter, so its own two win: /decisions always lists the current decisions', () => {
  assert.equal(decisionsRedirect({ kind: 'fact', current: 'false', x: '1' }), '/records?kind=decision&current=true&x=1');
  assert.equal(decisionsRedirect({ kind: ['fact', 'question'] }), '/records?kind=decision&current=true');
});

test('it only ever leads to the records list of this site', () => {
  for (const params of [{ next: '//elsewhere.example' }, { '/../x': 'y' }, { url: 'https://elsewhere.example/' }]) {
    assert.match(decisionsRedirect(params), /^\/records\?kind=decision&current=true&/);
  }
});
