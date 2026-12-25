// ADR-0015 targets, search speed: the made-up text of the synthetic workspace is deterministic, sized as asked,
// laid out as the importer stores conversations, and plants the words a speed run searches for. Pure; no database.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cutPassages } from '../src/domain/passages.js';
import { distribution, percentile, speedOptionsFrom, speedQueries } from '../src/ops/search-speed.js';
import {
  COMMON_WORDS, ownCodeName, planSizes, pseudoWord, seededRng, sharedCodeName, syntheticSource, type SyntheticPlan,
} from '../src/ops/synthetic-text.js';
import { fillOptionsFrom } from '../src/ops/synthetic-workspace.js';

const actors = { chatgpt: '01900000-0000-7000-8000-000000000001', claude: '01900000-0000-7000-8000-000000000002' };
const plan = (seed: string, sources: number, chars: number): SyntheticPlan => ({ seed, sources, sizes: planSizes(seed, sources, chars) });

describe('synthetic text', () => {
  test('the seeded generator repeats for one seed and differs between seeds', () => {
    const a = seededRng('x');
    const b = seededRng('x');
    const c = seededRng('y');
    const first = Array.from({ length: 5 }, () => a());
    assert.deepEqual(Array.from({ length: 5 }, () => b()), first);
    assert.notDeepEqual(Array.from({ length: 5 }, () => c()), first);
    assert.ok(first.every(n => n >= 0 && n < 1));
  });

  test('sizes add up to the total, at least 1,500 characters each, the same for the same seed', () => {
    const sizes = planSizes('s', 300, 30_000_000);
    const total = sizes.reduce((sum, n) => sum + n, 0);
    assert.ok(Math.abs(total - 30_000_000) / 30_000_000 < 0.01, `total ${total}`);
    assert.ok(sizes.every(n => n >= 1_500 && n <= 2_000_000));
    assert.ok(Math.max(...sizes) > 5 * Math.min(...sizes), 'a spread of sizes, not one size');
    assert.deepEqual(planSizes('s', 300, 30_000_000), sizes);
  });

  test('a source is the same for the same seed and index, whatever else was made', () => {
    const p = plan('det', 10, 400_000);
    const third = syntheticSource(p, 3, actors);
    syntheticSource(p, 7, actors);
    assert.deepEqual(syntheticSource(p, 3, actors), third);
    assert.notEqual(syntheticSource(p, 4, actors).revisions[0]!.text, third.revisions[0]!.text);
    assert.notEqual(syntheticSource(plan('other', 10, 400_000), 3, actors).revisions[0]!.text, third.revisions[0]!.text);
  });

  test('sources plant their code name, are about their planned size, and cut into passages as real imports do', () => {
    const p = plan('shape', 40, 2_000_000);
    let conversations = 0;
    let documents = 0;
    let neverSend = 0;
    for (let i = 0; i < 40; i++) {
      const s = syntheticSource(p, i, actors);
      const current = s.revisions[s.revisions.length - 1]!.text;
      assert.ok(current.toLowerCase().includes(ownCodeName(i)), `source ${i} names ${ownCodeName(i)}`);
      assert.ok(current.length >= p.sizes[i]! * 0.9 && current.length <= p.sizes[i]! * 1.6 + 25_000, `source ${i}: ${current.length} for ${p.sizes[i]}`);
      assert.ok(!/@/.test(current), 'no e-mail addresses');
      const kinds = new Set(cutPassages(current, s.origin).map(c => c.kind));
      if (s.kind === 'import') {
        conversations++;
        assert.ok(kinds.has('message'), `conversation ${i} is read as messages`);
        assert.match(current, /^# .+\n\nImported conversation\. Provider: (ChatGPT|Claude)\./);
        assert.equal(s.originKey, `${s.origin.provider}:${s.origin.conversationId}`);
      } else {
        documents++;
        assert.ok(kinds.has('paragraph') && kinds.has('heading'), `document ${i} is read as paragraphs and headings`);
      }
      if (!s.aiAllowed) neverSend++;
      for (const r of s.records) {
        assert.ok(r.span.startChar >= 0 && r.span.endChar > r.span.startChar && r.span.endChar <= current.length);
      }
    }
    assert.ok(conversations > documents && documents > 0, `${conversations} conversations, ${documents} documents`);
    assert.ok(neverSend > 0 && neverSend < 15, `${neverSend} never-send`);
  });

  test('some records whose role is unknown carry an invented name as written in the source; an assistant’s never does', () => {
    const p = plan('names', 30, 400_000);
    const records = Array.from({ length: 30 }, (_, i) => syntheticSource(p, i, actors).records).flat();
    assert.ok(records.some(r => r.statedName) && records.some(r => r.statedRole === 'unknown' && r.statedName === null));
    assert.ok(records.every(r => r.statedName === null || r.statedRole === 'unknown'));
  });

  test('code names never occur by chance: invented words use no q, x, y or z', () => {
    for (let i = 0; i < 12_000; i += 7) assert.doesNotMatch(pseudoWord(i), /[qxyz]/);
    assert.match(ownCodeName(0), /^[a-z]+$/);
    assert.match(sharedCodeName(5), /^[a-z]+$/);
    assert.notEqual(ownCodeName(1), ownCodeName(2));
    assert.ok(!COMMON_WORDS.some(w => /[qxz]/.test(w) && w.endsWith('quex')));
  });
});

describe('search speed', () => {
  test('the query set is fixed for a seed and size, with unique names and every group', () => {
    const queries = speedQueries('poii', 2000);
    assert.deepEqual(speedQueries('poii', 2000), queries);
    assert.equal(new Set(queries.map(q => q.name)).size, queries.length);
    const groups = new Set(queries.map(q => q.group));
    for (const group of ['common', 'common-pair', 'topic', 'shared-name', 'rare-name', 'phrase', 'or', 'exclude', 'code', 'no-match']) {
      assert.ok(groups.has(group as never), group);
    }
    assert.ok(queries.some(q => q.ai) && queries.some(q => q.limit === 20) && queries.some(q => q.limit === 30));
    for (const q of queries.filter(q => q.group === 'rare-name')) assert.match(q.q, /^zo[a-z]+quex$/);
  });

  test('percentiles are nearest-rank', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    assert.equal(percentile(values, 50), 10);
    assert.equal(percentile(values, 95), 19);
    assert.equal(percentile(values, 100), 20);
    assert.deepEqual(distribution([5, 1, 3]), { count: 3, p50: 3, p95: 5, max: 5 });
  });

  test('options are checked', () => {
    assert.deepEqual(fillOptionsFrom(['--sources', '20', '--mb', '1']), { sources: 20, mb: 1, seed: 'poii', workers: 3, originals: false });
    assert.equal(fillOptionsFrom(['--originals', '--sources', '20']).originals, true);
    assert.throws(() => fillOptionsFrom(['--size', '1']), /Unknown option --size/);
    assert.throws(() => fillOptionsFrom(['--seed', 'a b']), /--seed/);
    assert.deepEqual(speedOptionsFrom([]), { port: 4979, rounds: 5, explain: 3, out: null });
    assert.throws(() => speedOptionsFrom(['--rounds']), /--rounds needs a value/);
  });
});
