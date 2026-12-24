import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explainCode } from '../src/lib/format';
import {
  basisReason, identifierText, linkChoices, linkedNotice, linkIdParam, linksSummary, parseLinkChoice, readLink, shareSentence,
  sharePercent, shareShort, shareStep, sourceLinksHref, titleMatches,
} from '../src/lib/links';

// Typed links between sources and recognition on the source page (ADR-0015 §6): the pure parts.
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const link = (kind: 'same_as' | 'replaces' | 'comes_from', from: string, to: string) => ({
  kind,
  fromSource: { id: from, title: from === A ? 'Policy 2026' : 'Policy 2025' },
  toSource: { id: to, title: to === A ? 'Policy 2026' : 'Policy 2025' },
});

test('a link reads from the point of view of the page it is on', () => {
  const replaces = link('replaces', A, B);
  assert.deepEqual(readLink(replaces, A), { other: { id: B, title: 'Policy 2025' }, outgoing: true, before: 'This replaces ', after: '' });
  assert.deepEqual(readLink(replaces, B), { other: { id: A, title: 'Policy 2026' }, outgoing: false, before: '', after: ' replaces this' });
  const same = link('same_as', A, B);
  assert.equal(readLink(same, A).before + readLink(same, A).other.title, 'Same as Policy 2025');
  assert.equal(readLink(same, B).before + readLink(same, B).other.title, 'Same as Policy 2026');
  // A kind this web app does not know yet still reads, with its code's words.
  const future = { ...replaces, kind: 'refines' as never };
  assert.equal(readLink(future, A).before, 'This refines ');
});

test('"How are they linked?" offers every kind both ways, same as once, and reads back', () => {
  const choices = linkChoices('Policy 2025');
  assert.equal(choices.length, 11);
  assert.deepEqual(choices.slice(0, 3), [
    { value: 'same_as', text: 'Same as “Policy 2025”' },
    { value: 'replaces:from', text: 'This replaces “Policy 2025”' },
    { value: 'replaces:to', text: '“Policy 2025” replaces this' },
  ]);
  for (const c of choices) assert.ok(parseLinkChoice(c.value), c.value);
  assert.deepEqual(parseLinkChoice('replaces:to'), { kind: 'replaces', thisIsFrom: false });
  assert.deepEqual(parseLinkChoice('same_as'), { kind: 'same_as', thisIsFrom: true });
  for (const bad of ['', 'replaces', 'same_as:to', 'merges:from', 'replaces:from:x']) assert.equal(parseLinkChoice(bad), null, bad);
});

test('recognition says why it suggested a link, with the level and what matched', () => {
  assert.match(basisReason({ level: 2 }) ?? '', /same text, saved differently.*recognition level 2/);
  assert.equal(
    basisReason({ level: 5, identifiers: [{ kind: 'doi', value: '10.1000/xyz' }, { kind: 'url', value: 'example.org/a' }] }),
    'The same source: the same DOI 10.1000/xyz, the same link example.org/a (recognition level 5).',
  );
  assert.match(basisReason({ level: 5, identifiers: [{ kind: 'title_author', value: 'the garden|garden club' }] }) ?? '', /title and author “the garden” by garden club/);
  assert.equal(basisReason({}), null);
  assert.equal(identifierText({ kind: 'isbn', value: '9780306406157' }), '9780306406157');
});

test('the share of a text already in POII is said plainly and never rounded to none or all', () => {
  const o = (shared: number, compared: number, sourceCount = 1) => ({
    share: compared ? shared / compared : 0, sharedPassageCount: shared, comparedPassageCount: compared, sourceCount, minPassageChars: 40,
  });
  assert.equal(shareSentence(o(9, 11, 2)), '82% of this text is already in POII: 9 of its 11 paragraphs and messages are also in other sources.');
  assert.equal(shareSentence(o(1, 2)), '50% of this text is already in POII: 1 of its 2 paragraphs and messages is also in another source.');
  assert.equal(shareSentence(o(2, 2, 2)), '100% of this text is already in POII: all of its 2 paragraphs and messages are also in other sources.');
  assert.equal(shareSentence(o(1, 1)), '100% of this text is already in POII: its one paragraph or message is also in another source.');
  assert.equal(shareSentence(o(0, 3, 0)), 'None of this text is anywhere else in POII yet. POII compared its 3 paragraphs and messages.');
  assert.match(shareSentence(o(0, 0, 0)), /at least 40 characters/);
  assert.equal(sharePercent(o(1, 400)), 'less than 1%');
  assert.equal(sharePercent(o(399, 400)), 'more than 99%');
  assert.equal(shareStep(o(1, 400)), 5);
  assert.equal(shareStep(o(9, 11)), 80);
  assert.equal(shareStep(o(0, 4)), 0);
  assert.equal(shareShort(o(9, 11)), '82% already in POII');
  assert.equal(shareShort(o(0, 11)), null);
  assert.equal(linksSummary(3, 0, '82% already in POII'), '3 links · 82% already in POII');
  assert.equal(linksSummary(1, 1, null), '1 link · 1 suggested link waiting');
  assert.equal(linksSummary(0, 0, null), null);
});

test('the links section keeps its state in the address, with fixed notices only', () => {
  assert.equal(sourceLinksHref(A), `/sources/${A}/read?panel=details&fold=links#links`);
  assert.equal(sourceLinksHref(A, { revision: B, linkq: 'policy 2025', linkTo: B }, 'add-link'), `/sources/${A}/read?panel=details&fold=links&revision=${B}&linkq=policy+2025&linkTo=${B}#add-link`);
  assert.equal(linkedNotice('added'), 'Linked. Neither source changed.');
  assert.equal(linkedNotice('<script>'), null);
  assert.equal(linkIdParam(A.toUpperCase()), A);
  assert.equal(linkIdParam('not-an-id'), undefined);
  assert.equal(titleMatches('Policy 2025, staff', 'policy STAFF'), true);
  assert.equal(titleMatches('Policy 2025', 'policy 2026'), false);
  assert.equal(titleMatches('Policy 2025', '  '), false);
});

test('every refusal of the links API is explained in plain words', () => {
  for (const code of ['suggestion_rejected', 'link_to_itself', 'authority_required']) {
    const text = explainCode(code) ?? '';
    assert.ok(text, `${code} has a plain explanation`);
    assert.match(text, /Nothing was changed\.$/, `${code} says nothing changed`);
    assert.doesNotMatch(text, /_/, `${code}: no code in the words`);
  }
});
