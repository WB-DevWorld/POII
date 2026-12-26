// Unit tests of offline reading's rules (ADR-0015 §10, src/lib/offline-store.ts and the helpers around it): which
// items a device may keep and which marks a copy shows (never-send left out, as the API's AI context leaves it out),
// how a kept copy is checked again (deleted, never-send since, changed), the person key, the encoding the service
// worker reads, and the sign-out header. The worker itself: test/service-worker.test.ts. In a browser: offline.spec.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { EvidenceView, ReadingMark, ReadingView, RecordDetail, RecordSummary, SourceView } from '@poii/contracts';
import { isOfflinePage } from '../src/lib/offline';
import { personKey } from '../src/lib/offline-person';
import { SIGNED_OUT_CLEAR_SITE_DATA, SIGNED_OUT_HEADER_RULE } from '../src/lib/offline-sign-out';
import {
  checkRecord, checkSource, copyPath, decodeKept, encodeMeta, itemFromKey, itemHref, itemOfPath, keptMarks, MAX_CHECK_IDS, MAX_ITEMS, MAX_TEXT_CHARS,
  parseCheckRequest, print64, READING_CACHE, recordDerived, recordDigest, recordMeta, recordNotKept, shownInCopy, sourceMeta, sourceNotKept, whatWords, type CheckItem,
  type CheckStatus,
} from '../src/lib/offline-store';
import { readerPassageHref, spanHref } from '../src/lib/offsets';
import { pageMessage } from '../src/lib/service-worker';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SOURCE = id(1);
const NEVER = id(2);
const PERSON = 'a'.repeat(32);
const NOW = new Date('2026-12-03T10:00:00Z');

function summary(n: number, over: Partial<RecordSummary> = {}): RecordSummary {
  return {
    id: id(100 + n), kind: 'decision', title: `Decision ${n}`, reviewState: 'confirmed', lifecycleStatus: 'decided', statedRole: 'user', statementMode: 'explicit',
    statedByDisplayName: 'Someone', recordedAt: NOW.toISOString(), effectiveAt: null, effectiveAtStatus: 'unknown', observedAt: null, observedAtStatus: 'unknown',
    supersedesRecordId: null, supersededByRecordId: null, supersededByReviewState: null, aiAllowed: true, versionNo: 1, updatedAt: NOW.toISOString(), ...over,
  } as RecordSummary;
}

function source(over: Partial<SourceView> = {}): SourceView {
  return {
    id: SOURCE, title: 'Hosting chat', kind: 'paste', mediaType: 'text/plain', origin: {}, originKey: null, aiAllowed: true, archivedAt: null,
    createdAt: NOW.toISOString(), createdByActorId: id(9), recordCount: 3, candidateCount: 0,
    currentRevision: { id: id(50), revisionNo: 1, contentSha256: 'x', byteLength: 10, lineCount: 1, note: null, createdAt: NOW.toISOString(), createdByActorId: id(9) },
    ...over,
  } as SourceView;
}

const markOf = (record: RecordSummary, at: number): ReadingMark =>
  ({ evidenceId: id(200 + at), recordId: record.id, startChar: at, endChar: at + 4, anchorResult: 'exact', role: 'primary', record }) as ReadingMark;

function reading(records: RecordSummary[], over: Partial<SourceView> = {}, text = 'We keep one region for now.'): ReadingView {
  return {
    source: source(over),
    revision: { ...source().currentRevision, contentText: text, isCurrent: true },
    layout: { kind: 'conversation', format: 'plain', blocks: [] },
    marks: records.map((r, i) => markOf(r, i)),
    elsewhere: [],
  } as unknown as ReadingView;
}

function evidence(n: number, over: Partial<EvidenceView> = {}): EvidenceView {
  return {
    id: id(300 + n), sourceId: SOURCE, originalSourceId: SOURCE, sourceTitle: 'Hosting chat', revisionId: id(50), revisionNo: 1,
    locator: { revisionId: id(50), startChar: 0, endChar: 4, startLine: 1, endLine: 1, excerpt: 'We k', excerptSha256: 'a'.repeat(64) },
    role: 'primary', anchorResult: 'exact', available: true, sourceAiAllowed: true, ...over,
  } as EvidenceView;
}

function detail(over: Partial<RecordDetail> = {}): RecordDetail {
  return {
    ...summary(1), body: 'We keep one region.', statedByActorId: null, timeConflicts: null, rejectedAt: null, rejectionReason: null, origin: null,
    evidence: [evidence(1)], approvals: [], versions: [], supersededBy: [], supersedes: null, ...over,
  } as RecordDetail;
}

const kept = (meta: ReturnType<typeof sourceMeta>): CheckItem => {
  assert.equal(meta.keep, true);
  if (!meta.keep) throw new Error('not kept');
  return { item: meta.item, digest: meta.digest, records: meta.records, sources: meta.sources };
};

test('the items a device keeps: a source (its page or its reading view) and a record, by id only', () => {
  assert.deepEqual(itemOfPath(`/sources/${SOURCE}`), { kind: 'source', id: SOURCE });
  assert.deepEqual(itemOfPath(`/sources/${SOURCE}/read`), { kind: 'source', id: SOURCE });
  assert.deepEqual(itemOfPath(`/records/${id(101)}`), { kind: 'record', id: id(101) });
  for (const path of ['/sources', '/sources/new', `/sources/${SOURCE}/ai`, `/ai/check/${SOURCE}`, `/ai/sent/${SOURCE}`, `/records/${id(101)}/read`, `/records/${id(101)}/supersede`, '/picture', `/s/${SOURCE}`,
    `/sharing/${SOURCE}`, `/sources/ABCDEF00-0000-4000-8000-000000000001`, `/offline/source/${SOURCE}`, `/api/sources/${SOURCE}`]) {
    assert.equal(itemOfPath(path), null, path);
  }
  assert.equal(copyPath({ kind: 'source', id: SOURCE }), `/offline/source/${SOURCE}`);
  assert.equal(itemHref({ kind: 'source', id: SOURCE }), `/sources/${SOURCE}/read`);
  assert.equal(itemHref({ kind: 'record', id: id(101) }), `/records/${id(101)}`);
  assert.deepEqual(itemFromKey(`record:${id(101)}`), { kind: 'record', id: id(101) });
  for (const key of ['', 'source', `picture:${SOURCE}`, 'source:x', `source:${SOURCE}:x`]) assert.equal(itemFromKey(key), null, key);
  assert.equal(READING_CACHE, 'poii-reading-v1');
});

test('a never-send source is never kept, nor one too long; a copy shows only marks of records that may leave the server', () => {
  const plain = summary(1);
  const derived = summary(2, { aiAllowed: false, title: 'Quotes the secret source too' });
  const rejected = summary(3, { reviewState: 'rejected' });
  const view = reading([plain, derived, rejected]);
  assert.deepEqual(keptMarks(view).map(m => m.recordId), [plain.id]);
  const meta = sourceMeta(view, [plain, derived, rejected], PERSON, NOW);
  assert.equal(meta.keep, true);
  if (!meta.keep) return;
  assert.deepEqual(meta.records, [plain.id], 'the derived and the rejected record are not in the copy');
  assert.equal(meta.person, PERSON);
  assert.equal(meta.what, 'conversation');
  assert.equal(meta.savedAt, NOW.toISOString());
  assert.equal(meta.digest.includes('Quotes the secret'), false, 'the digest names no record title');

  assert.deepEqual(sourceMeta(reading([plain], { aiAllowed: false }), [plain], PERSON, NOW), { v: 1, keep: false, item: `source:${SOURCE}`, reason: 'never_send' });
  assert.deepEqual(sourceMeta(reading([], {}, 'x'.repeat(MAX_TEXT_CHARS + 1)), [], PERSON, NOW), { v: 1, keep: false, item: `source:${SOURCE}`, reason: 'too_long' });
});

test('a record is never kept when it is derived: its own flag, or live evidence citing a never-send source', () => {
  assert.equal(recordDerived(detail()), false);
  assert.equal(recordDerived(detail({ aiAllowed: false })), true);
  assert.equal(recordDerived(detail({ evidence: [evidence(1), evidence(2, { sourceId: NEVER, originalSourceId: NEVER, sourceAiAllowed: false })] })), true);
  assert.deepEqual(recordMeta(detail({ aiAllowed: false }), PERSON, NOW), { v: 1, keep: false, item: `record:${id(101)}`, reason: 'never_send' });
  // A deleted source's evidence (available: false) is not quoted in the copy, so the copy names no such source.
  const meta = recordMeta(detail({ evidence: [evidence(1), evidence(2, { sourceId: null, originalSourceId: id(7), available: false, sourceAiAllowed: null })] }), PERSON, NOW);
  assert.equal(meta.keep, true);
  if (meta.keep) assert.deepEqual(meta.sources, [SOURCE]);
});

test('checking a kept source: deleted, never-send since, a shown record deleted or derived since, changed, the same', () => {
  const a = summary(1);
  const b = summary(2);
  const item = kept(sourceMeta(reading([a, b]), [a, b], PERSON, NOW));
  assert.equal(checkSource(item, source(), [a, b]), 'same');
  assert.equal(checkSource(item, null, []), 'gone');
  assert.equal(checkSource(item, source({ aiAllowed: false }), [a, b]), 'withheld');
  assert.equal(checkSource(item, source({ recordCount: 2 }), [a]), 'withheld', 'a record shown in the copy was deleted');
  assert.equal(checkSource(item, source(), [a, { ...b, aiAllowed: false }]), 'withheld', 'a record shown in the copy now cites never-send material');
  assert.equal(checkSource(item, source(), [a, { ...b, versionNo: 2 }]), 'changed');
  assert.equal(checkSource(item, source({ title: 'Renamed' }), [a, b]), 'changed');
  assert.equal(checkSource(item, source({ currentRevision: { ...source().currentRevision, id: id(51) } }), [a, b]), 'changed');
  assert.equal(checkSource(item, source({ recordCount: 4 }), [a, b, summary(3)]), 'changed', 'a new mark');
  assert.equal(checkSource(item, source(), [a, b, summary(4, { aiAllowed: false })]), 'same', 'a new derived record is not in any copy');
});

test('an Ask POII chat is kept like any source while it may go to AI; one holding a withheld answer is never kept, and a kept copy goes', () => {
  // ADR-0020 §8: the API reports a chat's kept flag as its aiAllowed, false once it holds an answer withheld from AI
  // (apps/api/test/chats-never-send.api.test.ts drives that through real flags); offline copies need no change of their own.
  const chat: Partial<SourceView> = { kind: 'chat', title: 'Ask POII chat', origin: { askPoii: true, format: 'poii.ask-chat', formatVersion: 1 } };
  const plain = summary(1);
  const item = kept(sourceMeta(reading([plain], chat), [plain], PERSON, NOW));
  assert.equal(checkSource(item, source(chat), [plain]), 'same');
  assert.deepEqual(sourceMeta(reading([plain], { ...chat, aiAllowed: false }), [plain], PERSON, NOW), { v: 1, keep: false, item: `source:${SOURCE}`, reason: 'never_send' });
  assert.equal(checkSource(item, source({ ...chat, aiAllowed: false }), [plain]), 'withheld');
  // A record quoting such a chat is derived: never kept.
  assert.equal(recordDerived(detail({ aiAllowed: false, evidence: [evidence(1, { sourceTitle: 'Ask POII chat', sourceAiAllowed: false })] })), true);
});

test('checking a kept record: deleted, derived since, a quoted source deleted since, changed, the same', () => {
  const record = detail({ approvals: [] });
  const meta = recordMeta(record, PERSON, NOW);
  assert.equal(meta.keep, true);
  if (!meta.keep) return;
  const item: CheckItem = { item: meta.item, digest: meta.digest, records: meta.records, sources: meta.sources };
  assert.equal(checkRecord(item, record), 'same');
  assert.equal(checkRecord(item, null), 'gone');
  assert.equal(checkRecord(item, { ...record, aiAllowed: false }), 'withheld');
  assert.equal(checkRecord(item, { ...record, evidence: [evidence(1, { sourceAiAllowed: false })] }), 'withheld');
  assert.equal(checkRecord(item, { ...record, evidence: [evidence(1, { sourceId: null, available: false, sourceAiAllowed: null })] }), 'withheld', 'its quoted source was deleted');
  assert.equal(checkRecord(item, { ...record, versionNo: 2 }), 'changed');
  assert.equal(checkRecord(item, { ...record, supersededBy: [{ id: id(150), title: 'Newer', reviewState: 'candidate' }] }), 'changed');
});

test('a kept record is made again when a quoted passage moves or a file\'s passage is given its place (ADR-0025 §3)', () => {
  const record = detail();
  const meta = recordMeta(record, PERSON, NOW);
  if (!meta.keep) throw new Error('not kept');
  const item: CheckItem = { item: meta.item, digest: meta.digest, records: meta.records, sources: meta.sources };
  const at = (locator: Partial<EvidenceView['locator']>) => ({ ...record, evidence: [evidence(1, { locator: { ...evidence(1).locator, ...locator } })] });
  assert.equal(checkRecord(item, at({})), 'same');
  assert.equal(checkRecord(item, at({ startLine: 2, endLine: 3 })), 'changed', 'its lines moved');
  assert.equal(checkRecord(item, at({ revisionId: id(51) })), 'changed', 'found again in a newer version');
  assert.equal(checkRecord(item, at({ excerptSha256: 'b'.repeat(64) })), 'changed', 'other words');
  assert.equal(checkRecord(item, at({ place: { kind: 'page', from: 5, to: 5 } })), 'changed', 'given its place');
  // Its characters are in the passage's link on the copy.
  assert.equal(checkRecord(item, at({ startChar: 1, endChar: 5 })), 'changed', 'other characters');
  // The order passages come in, and the order of a place's fields, are not a change.
  const two = detail({ evidence: [evidence(1), evidence(2, { locator: { ...evidence(2).locator, place: { kind: 'page', from: 5, to: 5 } } })] });
  const twoMeta = recordMeta(two, PERSON, NOW);
  if (!twoMeta.keep) throw new Error('not kept');
  const twoItem: CheckItem = { item: twoMeta.item, digest: twoMeta.digest, records: twoMeta.records, sources: twoMeta.sources };
  assert.equal(checkRecord(twoItem, { ...two, evidence: [...two.evidence].reverse() }), 'same');
  const pageOf = (place: object) => ({ ...two, evidence: [two.evidence[0]!, { ...two.evidence[1]!, locator: { ...two.evidence[1]!.locator, place } }] }) as RecordDetail;
  assert.equal(checkRecord(twoItem, pageOf({ to: 5, from: 5, kind: 'page' })), 'same');
  assert.equal(checkRecord(twoItem, pageOf({ kind: 'page', from: 4, to: 5 })), 'changed', 'another page');
  assert.equal(checkRecord(twoItem, pageOf({ kind: 'sheet', sheet: 'Prices', range: 'B2' })), 'changed', 'a sheet');
  // One of two passages of the same source no longer there: the source is still quoted, so it is a change, not withheld.
  assert.equal(checkRecord(twoItem, { ...two, evidence: [two.evidence[0]!, { ...two.evidence[1]!, available: false }] }), 'changed', 'availability');
  // And what was always in it.
  assert.equal(checkRecord(item, { ...record, title: 'Another title' }), 'changed');
  assert.equal(checkRecord(item, { ...record, supersedes: { id: id(149), title: 'Older' } } as RecordDetail), 'changed');
  assert.equal(checkRecord(item, { ...record, approvals: [{}] } as unknown as RecordDetail), 'changed');

  // A copy kept with the digest of before (POII before this change: words joined by "|") is 'changed' once, never
  // 'gone' or 'withheld': the worker makes it again (public/sw.js `reconcile`), and from then on it is the same.
  const earlier = [record.title, record.versionNo, '-', 0, ...record.evidence.map(e => `${e.id}.1`)].join('|');
  assert.match(recordDigest(record), /^[0-9a-f]{16}$/, 'a digest is 16 hex characters, never with a "|"');
  assert.equal(checkRecord({ ...item, digest: earlier }, record), 'changed');
});

test('a record digest has one length however many passages: a record of 10,000 passages is checked beside 19 other copies', () => {
  const many = detail({ evidence: Array.from({ length: 10_000 }, (_, i) => evidence(1000 + i, { sourceId: id(20 + (i % 50)), originalSourceId: id(20 + (i % 50)) })) });
  const big = recordMeta(many, PERSON, NOW);
  if (!big.keep) throw new Error('not kept');
  assert.equal(big.digest.length, recordDigest(detail()).length);
  assert.equal(big.sources.length, 50);
  const others: CheckItem[] = [];
  for (let n = 0; n < 19; n++) {
    const meta = n % 2 ? recordMeta(detail({ id: id(500 + n) }), PERSON, NOW) : sourceMeta(reading([summary(1)], { id: id(600 + n) }), [summary(1)], PERSON, NOW);
    others.push(kept(meta));
  }
  const items: CheckItem[] = [{ item: big.item, digest: big.digest, records: big.records, sources: big.sources }, ...others];
  assert.equal(items.length, MAX_ITEMS);
  // As the worker sends it: JSON over the wire.
  const parsed = parseCheckRequest(JSON.parse(JSON.stringify({ person: PERSON, items })));
  assert.ok(parsed, 'the check request is accepted');
  assert.deepEqual(parsed.items, items);
  assert.equal(checkRecord(parsed.items[0]!, many), 'same');
  const moved = { ...many, evidence: many.evidence.map((e, i) => (i === 9_999 ? { ...e, locator: { ...e.locator, startLine: 7, endLine: 7 } } : e)) };
  assert.equal(checkRecord(parsed.items[0]!, moved), 'changed', 'one passage of 10,000 moved');
});

const quotedSourcesOf = (record: RecordDetail) => [...new Set(record.evidence.map(e => e.sourceId!))].sort();

/** 19 copies of small items, as the server makes them, and the check of each against the same item: all 'same'. */
function nineteenOthers(): { items: CheckItem[]; check: (item: CheckItem, n: number) => CheckStatus } {
  const records = Array.from({ length: 19 }, (_, n) => (n % 2 ? detail({ id: id(500 + n) }) : null));
  const views = Array.from({ length: 19 }, (_, n) => reading([summary(1)], { id: id(600 + n) }));
  const items = records.map((record, n) => kept(record ? recordMeta(record, PERSON, NOW) : sourceMeta(views[n]!, [summary(1)], PERSON, NOW)));
  const check = (item: CheckItem, n: number) => (records[n] ? checkRecord(item, records[n]!) : checkSource(item, views[n]!.source, [summary(1)]));
  return { items, check };
}

/** A check request as the worker sends it (JSON over the wire), parsed as the check route parses it. */
const overTheWire = (items: CheckItem[]) => parseCheckRequest(JSON.parse(JSON.stringify({ person: PERSON, items })));

test('a source cited by 3,000 records: its digest has one length, and a copy listing more records than a check takes is withheld alone', () => {
  assert.equal(MAX_CHECK_IDS, 2000);
  const citing = Array.from({ length: 3000 }, (_, n) => summary(1000 + n));
  const others = nineteenOthers();

  // Its copy shows two marks; all 3,000 records are in its digest, which is as long as any.
  const view = reading(citing.slice(0, 2));
  const item = kept(sourceMeta(view, citing, PERSON, NOW));
  assert.equal(item.digest.length, kept(sourceMeta(reading([summary(1)]), [summary(1)], PERSON, NOW)).digest.length);
  assert.match(item.digest, /^[0-9a-f]{16}$/);
  const parsed = overTheWire([item, ...others.items]);
  assert.ok(parsed, 'the check request is accepted');
  assert.deepEqual(parsed.items, [item, ...others.items]);
  assert.equal(checkSource(parsed.items[0]!, view.source, citing), 'same');
  const reviewed = citing.map((r, n) => (n === 2_999 ? { ...r, reviewState: 'candidate' as const } : r));
  assert.equal(checkSource(parsed.items[0]!, view.source, reviewed), 'changed', 'one record of 3,000 changed');
  parsed.items.slice(1).forEach((other, n) => assert.equal(others.check(other, n), 'same', other.item));
  // A copy kept before digests had one length: digest joined with "|", 'changed' once.
  const joined = [view.source.title, view.source.currentRevision.id, view.source.recordCount, ...citing.map(r => `${r.id}.1.confirmed.-`).sort()].join('|');
  assert.equal(checkSource({ ...item, digest: joined }, view.source, citing), 'changed');

  // A copy listing 3,000 records (kept by an earlier POII): that one copy is withheld, so the worker removes it before
  // asking for a new one; the 19 others are checked as ever.
  const listing: CheckItem = { ...item, records: citing.map(r => r.id).sort() };
  const parsedListing = overTheWire([listing, ...others.items]);
  assert.ok(parsedListing, 'the check request is accepted');
  assert.deepEqual(parsedListing.items[0], { item: item.item, digest: item.digest, records: [], sources: [], tooMany: true });
  assert.equal(checkSource(parsedListing.items[0]!, view.source, citing), 'withheld');
  parsedListing.items.slice(1).forEach((other, n) => assert.equal(others.check(other, n), 'same', other.item));
  // Deleted is still gone, not withheld.
  assert.equal(checkSource(parsedListing.items[0]!, null, []), 'gone');

  // Such a copy is no longer made: a source showing more marked records than a check takes is too long to keep.
  assert.equal(sourceMeta(reading(citing.slice(0, MAX_CHECK_IDS)), citing, PERSON, NOW).keep, true);
  assert.deepEqual(sourceMeta(reading(citing.slice(0, MAX_CHECK_IDS + 1)), citing, PERSON, NOW), { v: 1, keep: false, item: `source:${SOURCE}`, reason: 'too_long' });
});

test('a record quoting 2,001 sources is withheld alone, beside 19 other copies; one quoting 2,000 is checked as ever', () => {
  const quoting = (count: number) =>
    detail({ evidence: Array.from({ length: count }, (_, i) => evidence(1000 + i, { sourceId: id(5000 + i), originalSourceId: id(5000 + i) })) });
  const others = nineteenOthers();

  const most = quoting(MAX_CHECK_IDS);
  const item = kept(recordMeta(most, PERSON, NOW));
  assert.equal(item.sources.length, MAX_CHECK_IDS);
  const parsed = overTheWire([item, ...others.items]);
  assert.ok(parsed, 'the check request is accepted');
  assert.deepEqual(parsed.items, [item, ...others.items]);
  assert.equal(checkRecord(parsed.items[0]!, most), 'same');
  assert.equal(checkRecord(parsed.items[0]!, { ...most, evidence: most.evidence.slice(1) }), 'withheld', 'a quoted source no longer there');
  parsed.items.slice(1).forEach((other, n) => assert.equal(others.check(other, n), 'same', other.item));

  // 2,001 sources: too long to keep now; a copy kept by an earlier POII is withheld alone.
  const more = quoting(MAX_CHECK_IDS + 1);
  assert.deepEqual(recordMeta(more, PERSON, NOW), { v: 1, keep: false, item: `record:${more.id}`, reason: 'too_long' });
  const before: CheckItem = { item: `record:${more.id}`, digest: 'x'.repeat(40), records: [], sources: quotedSourcesOf(more) };
  const parsedBefore = overTheWire([before, ...others.items]);
  assert.ok(parsedBefore, 'the check request is accepted');
  assert.equal(parsedBefore.items[0]!.tooMany, true);
  assert.equal(checkRecord(parsedBefore.items[0]!, more), 'withheld', 'nothing in it is withheld, but it cannot be told');
  parsedBefore.items.slice(1).forEach((other, n) => assert.equal(others.check(other, n), 'same', other.item));

  // Over the limit, what the list holds is not read; at or under it, a list with something not an id still refuses
  // the request; and `tooMany` is never taken from what is sent.
  assert.ok(overTheWire([{ ...before, sources: [...before.sources, 'not-an-id'] }]));
  assert.equal(parseCheckRequest({ person: PERSON, items: [{ ...item, sources: [...item.sources.slice(1), 'not-an-id'] }] }), null);
  assert.equal(overTheWire([{ ...item, tooMany: true }])!.items[0]!.tooMany, undefined);
});

test('the offline mark says "too long" for every reason a copy is too long: a long text, or more ids than one check takes', () => {
  // The Reader's mark asks sourceNotKept (its counts come from the API), the record page's recordNotKept(record): the same rules the copies use.
  const asked = (view: ReturnType<typeof reading>) => ({ aiAllowed: view.source.aiAllowed, chars: view.revision.contentText.length, records: shownInCopy(view).length });
  const citing = Array.from({ length: MAX_CHECK_IDS + 1 }, (_, n) => summary(1000 + n));
  assert.equal(sourceNotKept(asked(reading(citing.slice(0, MAX_CHECK_IDS)))), null);
  assert.equal(sourceNotKept(asked(reading(citing))), 'too_long', 'more records shown than one check takes');
  assert.equal(sourceNotKept(asked(reading([summary(1)], {}, 'x'.repeat(MAX_TEXT_CHARS + 1)))), 'too_long', 'a long text');
  assert.equal(sourceNotKept(asked(reading(citing, { aiAllowed: false }))), 'never_send', 'never-send is said first');
  // Only the records the copy shows count: not a rejected one, not a never-send one, and a record marked twice once.
  assert.equal(sourceNotKept(asked(reading([...citing.slice(0, MAX_CHECK_IDS), summary(9000, { reviewState: 'rejected' })]))), null);
  assert.equal(sourceNotKept(asked(reading([...citing.slice(0, MAX_CHECK_IDS), summary(9001, { aiAllowed: false })]))), null);
  const twice = reading(citing.slice(0, MAX_CHECK_IDS));
  assert.equal(sourceNotKept(asked({ ...twice, marks: [...twice.marks, markOf(citing[0]!, 9_999)] })), null);

  const quoting = (count: number, over: Partial<EvidenceView> = {}) =>
    detail({ evidence: Array.from({ length: count }, (_, i) => evidence(1000 + i, { sourceId: id(5000 + i), originalSourceId: id(5000 + i), ...over })) });
  assert.equal(recordNotKept(quoting(MAX_CHECK_IDS)), null);
  assert.equal(recordNotKept(quoting(MAX_CHECK_IDS + 1)), 'too_long', 'more sources quoted than one check takes');
  assert.equal(recordNotKept({ ...quoting(MAX_CHECK_IDS + 1), aiAllowed: false }), 'never_send', 'never-send is said first');
  // A deleted source's passage is not shown, so it does not count.
  const oneGone = quoting(MAX_CHECK_IDS + 1);
  oneGone.evidence[0] = { ...oneGone.evidence[0]!, sourceId: null, available: false };
  assert.equal(recordNotKept(oneGone), null);

  // The mark and the copy agree, item by item.
  for (const view of [reading(citing), reading(citing.slice(0, MAX_CHECK_IDS)), reading([summary(1)], {}, 'x'.repeat(MAX_TEXT_CHARS + 1))]) {
    const meta = sourceMeta(view, citing, PERSON, NOW);
    assert.equal(meta.keep ? null : meta.reason, sourceNotKept(asked(view)));
  }
  for (const record of [quoting(MAX_CHECK_IDS), quoting(MAX_CHECK_IDS + 1), oneGone]) {
    const meta = recordMeta(record, PERSON, NOW);
    assert.equal(meta.keep ? null : meta.reason, recordNotKept(record));
  }
});

test('a print has 16 hex characters and tells texts apart', () => {
  const prints = new Set<string>();
  for (let n = 0; n < 5000; n++) prints.add(print64(`passage ${n}`));
  assert.equal(prints.size, 5000);
  for (const p of prints) assert.match(p, /^[0-9a-f]{16}$/);
  assert.equal(print64(''), print64(''));
  assert.notEqual(print64('ab'), print64('ba'));
});

test('a passage link on a record\'s copy has the path of its source\'s copy: offline it opens that copy, as the source\'s own address does', () => {
  for (const href of [spanHref(SOURCE, id(50), 3, 9), readerPassageHref(SOURCE, id(50), 3, 9), readerPassageHref(SOURCE, null, 0, 4)]) {
    const url = new URL(href, 'https://poii.test');
    assert.match(url.search, /start=\d+&end=\d+$/, href);
    assert.equal(url.hash, '#span');
    assert.deepEqual(itemOfPath(url.pathname), { kind: 'source', id: SOURCE }, href);
  }
});

test('a check request is the person and at most twice MAX_ITEMS well-formed items; anything else is refused', () => {
  const item = { item: `source:${SOURCE}`, digest: 'd', records: [id(101)], sources: [] };
  assert.deepEqual(parseCheckRequest({ person: PERSON, items: [item] }), { person: PERSON, items: [item] });
  // A digest too long to compare (a record copy kept before digests had a fixed length) is checked as changed, and
  // the other copies are checked as ever.
  const long = { item: `record:${id(101)}`, digest: 'x'.repeat(200_001), records: [], sources: [SOURCE] };
  assert.deepEqual(parseCheckRequest({ person: PERSON, items: [long, item] }), { person: PERSON, items: [{ ...long, digest: '' }, item] });
  assert.equal(checkRecord({ ...long, digest: '' }, detail()), 'changed');
  for (const body of [
    null, 'x', {}, { person: 'nobody', items: [] }, { person: PERSON, items: 'x' }, { person: PERSON, items: Array(MAX_ITEMS * 2 + 1).fill(item) },
    { person: PERSON, items: [{ ...item, item: 'picture:x' }] }, { person: PERSON, items: [{ ...item, records: ['not-an-id'] }] },
    { person: PERSON, items: [{ ...item, digest: 1 }] }, { person: PERSON, items: [{ ...item, sources: undefined }] },
  ]) {
    assert.equal(parseCheckRequest(body), null, JSON.stringify(body)?.slice(0, 80));
  }
});

test('metadata is plain ASCII both ways, whatever the title holds; only a kept copy of this format decodes', () => {
  const meta = { v: 1, keep: true, item: `source:${SOURCE}`, person: PERSON, title: 'Café “quotes” <b>&amp;</b> 🚀', what: 'document', savedAt: NOW.toISOString(), digest: 'd', records: [], sources: [], storedAt: 1, bytes: 2, sheets: [] };
  const text = encodeMeta(meta);
  assert.match(text, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeKept(text), meta);
  for (const other of [{ ...meta, v: 2 }, { ...meta, keep: false }, { ...meta, item: 'picture:x' }, { ...meta, storedAt: 'x' }]) assert.equal(decodeKept(encodeMeta(other)), null);
  for (const bad of [null, undefined, '', 'not base64!', 'e30']) assert.equal(decodeKept(bad), null, String(bad));
  assert.equal(whatWords('conversation'), 'Conversation');
  assert.equal(whatWords('decision'), 'Decision');
});

test('the person key is 32 hex characters, the same for the same person and different for anyone else', () => {
  const key = personKey(id(1), id(2));
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(personKey(id(1), id(2)), key);
  assert.notEqual(personKey(id(1), id(3)), key, 'another person');
  assert.notEqual(personKey(id(4), id(2)), key, 'another workspace');
  assert.equal(key.includes(id(2).replace(/-/g, '').slice(0, 8)), false);
});

test('a page tells the worker who is signed in and where they are; a share link or an unknown person tells it nothing', () => {
  assert.deepEqual(pageMessage(PERSON, `/sources/${SOURCE}/read`, null, true), { type: 'poii-page', person: PERSON, path: `/sources/${SOURCE}/read`, check: true });
  assert.equal(pageMessage(PERSON, '/start', null, false)?.check, false);
  assert.equal(pageMessage(PERSON, '/sources', 'deleted', false)?.check, true, 'after a deletion, a check at once');
  assert.equal(pageMessage(PERSON, `/sources/${SOURCE}`, 'updated', false)?.check, true, 'after a change (never-send, say)');
  assert.equal(pageMessage(PERSON, '/records', 'confirmed', false)?.check, false);
  assert.equal(pageMessage(undefined, '/start', null, true), null);
  assert.equal(pageMessage(PERSON, '/s/poii_shr_x', null, true), null);
});

test('the offline page and the copies under /offline/ get the frame that names no one', () => {
  for (const path of ['/offline', '/offline?x=1', `/offline/source/${SOURCE}`, `/offline/record/${id(101)}`]) assert.equal(isOfflinePage(path), true, path);
  for (const path of [null, '', '/', '/offlines', '/start?next=/offline', `/sources/${SOURCE}`]) assert.equal(isOfflinePage(path), false, String(path));
});

test('a sign-out from POII itself clears what the browser keeps; a link from elsewhere does not', () => {
  assert.equal(SIGNED_OUT_CLEAR_SITE_DATA, '"storage"', 'not "cookies" (other apps on sibling hosts) and not "cache" (it can hang Chrome)');
  assert.equal(SIGNED_OUT_HEADER_RULE.source, '/signin');
  assert.deepEqual(SIGNED_OUT_HEADER_RULE.has, [
    { type: 'query', key: 'signedOut' },
    { type: 'header', key: 'sec-fetch-site', value: 'same-origin' },
  ]);
  assert.deepEqual(SIGNED_OUT_HEADER_RULE.headers, [{ key: 'Clear-Site-Data', value: '"storage"' }]);
});
