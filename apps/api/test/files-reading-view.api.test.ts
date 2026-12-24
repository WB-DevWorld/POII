// ADR-0025 §4 and §11 PR 5: the reading view of a file that is not text carries its map, so the Reader shows the text
// layer part by part and says which parts held no text. Through the real HTTP API on a fresh, migrated database, with
// the real job and the real reading child; every file is invented by test/file-reading/pdf-fixtures.ts.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ReadingView } from '@poii/contracts';
import { READABLE, NOT_READ } from './file-reading/pdf-fixtures.js';
import { bringIn, type Install } from './files-helpers.js';
import { client, createFreshDatabase, skipIntegration, startApi, type TestApi } from './helpers.js';

describe('the reading view of a file (integration, fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  let api: TestApi;
  let drop: () => Promise<void>;
  before(async () => {
    const fresh = await createFreshDatabase();
    drop = fresh.drop;
    api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(64 * 1024) });
    one = { api, c: client(api.base) };
  });
  after(async () => {
    await api?.close();
    await drop?.();
  });

  const reading = async (id: string, query = '') => {
    const r = await one.c.get(`/v1/sources/${id}/reading${query}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return ReadingView.parse(r.body);
  };

  test('a PDF read in part: every page in order, the two picture pages empty where they sit', async () => {
    const { result } = await bringIn(one, 'ten.pdf', READABLE['two-picture-pages-of-ten']!());
    const view = await reading(result!.sourceId);
    assert.ok(view.parts, 'a file carries its map');
    assert.deepEqual(view.parts.map(p => [p.kind, p.number, p.state]), Array.from({ length: 10 }, (_, i) => ['page', i + 1, i === 2 || i === 6 ? 'no_text' : 'read']));
    const text = view.revision.contentText;
    for (const p of view.parts) {
      assert.deepEqual([p.name, p.level, p.hidden, p.lineRuns], [null, null, false, null]);
      if (p.state === 'no_text') assert.equal(p.startChar, p.endChar, `page ${p.number} has an empty range`);
      else assert.match(text.slice(p.startChar, p.endChar), new RegExp(`^Invented page ${p.number}, line 1:`));
    }
    // In order, and not overlapping.
    for (let i = 1; i < view.parts.length; i++) assert.ok(view.parts[i]!.startChar >= view.parts[i - 1]!.endChar);
    // The same map for the revision asked for by its id.
    assert.deepEqual((await reading(result!.sourceId, `?revisionId=${view.revision.id}`)).parts, view.parts);
    assert.deepEqual([view.revision.reading?.state, view.revision.reading?.reason], ['read_in_part', null]);
  });

  test('a scan has every page and no text; a locked PDF has no parts; a text source has no map at all', async () => {
    const scan = await bringIn(one, 'scan.pdf', NOT_READ['scanned']!.make());
    const scanView = await reading(scan.result!.sourceId);
    assert.deepEqual(scanView.parts?.map(p => [p.number, p.state, p.startChar, p.endChar]), [[1, 'no_text', 0, 0], [2, 'no_text', 0, 0]]);
    assert.equal(scanView.revision.contentText, '');

    const locked = await bringIn(one, 'locked.pdf', NOT_READ['locked-file']!.make());
    const lockedView = await reading(locked.result!.sourceId);
    assert.deepEqual(lockedView.parts, []);
    assert.deepEqual([lockedView.revision.reading?.state, lockedView.revision.reading?.reason], ['not_read', 'locked']);

    const made = await one.c.post('/v1/sources', { title: 'Plain notes', kind: 'paste', content: 'Just text.\n' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const textView = await reading(made.body.id);
    assert.equal('parts' in textView, false, 'a text source carries no map');
  });
});
