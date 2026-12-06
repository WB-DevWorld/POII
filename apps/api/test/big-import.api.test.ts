// ADR-0015 target "Big import" (500 conversations, about 300 MB, at most 1 GB of API memory), at a size CI can afford:
// the measurement of ops/big-import.ts end to end on a fresh, migrated database. A made-up Claude archive is uploaded
// in parts (a quarter held back and sent again), read and imported by the real jobs in a separate API process, whose
// memory is sampled throughout. The full-size run is by hand: docs/runbooks/big-import.md.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { formatReport, measureBigImport, TARGET_MAX_RSS_BYTES } from '../src/ops/big-import.js';
import { createFreshDatabase, skipIntegration } from './helpers.js';

describe('big import measurement (integration, fresh database, small)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;

  before(async () => {
    db = await createFreshDatabase();
  });

  after(async () => {
    await db?.drop();
  });

  test('an archive goes through upload, read and import in a separate API process, its memory measured', async () => {
    const report = await measureBigImport(db!.url, {
      archive: { conversations: 12, mb: 2, seed: 'ci', kind: 'claude' }, port: 0, sampleMs: 50, resume: 'upload', chunkBytes: 64 * 1024,
    });
    assert.deepEqual(report.failures, [], formatReport(report));
    assert.deepEqual(report.refused, []);
    assert.equal(report.results.conversations, 12);
    assert.equal(report.results.imported, 12);
    assert.equal(report.results.failed, 0);
    assert.equal(report.results.unreadable, 0);
    assert.equal(report.results.sources, 12, 'one source per conversation');
    assert.ok(report.results.passages > 12, 'passages written for search');
    assert.deepEqual(report.results.notRead.map(n => n.count), [1], 'users.json is listed as not read (projects.json names the projects)');
    assert.ok(report.file.generated && report.file.bytes === report.file.generated.bytes);
    // The parts held back: completing is refused while they are missing; the API says which arrived; they are sent again.
    assert.ok(report.resume && report.resume.upload.parts > 4, JSON.stringify(report.resume));
    assert.equal(report.resume.upload.refusedWhileMissing, true);
    assert.ok(report.resume.upload.heldBack > 0);
    assert.equal(report.resume.upload.sentAgain, report.resume.upload.heldBack);
    assert.equal(report.resume.import.killedAfterItems, 0, 'the API is not killed in CI: a job waits a minute for its lease');
    for (const stage of ['upload', 'assemble', 'read', 'import'] as const) {
      assert.ok(report.stages.some(s => s.stage === stage && s.ms > 0), `${stage} is timed`);
    }
    assert.ok((report.stages.find(s => s.stage === 'import')?.memory?.samples ?? 0) > 0, 'memory is sampled while importing');
    assert.ok(report.memory.peakRss >= report.memory.sampled.rss && report.memory.sampled.rss > 0);
    assert.ok(report.memory.sampled.heapUsed > 0 && report.memory.heapLimit > 0);
    assert.ok(report.memory.afterImportGcRss !== null, 'a sample after a garbage collection');
    assert.ok(report.memory.peakRss < TARGET_MAX_RSS_BYTES, `peak RSS ${report.memory.peakRss}`);
    assert.ok(report.jobs['upload.assemble'] && report.jobs['import.read'] && report.jobs['import.items']);
    // Far below the target's size: never a verdict on the target.
    assert.equal(report.target.atSize, false);
    assert.equal(report.target.met, false);
    assert.match(formatReport(report), /not at the target's size, no failure/);
  });

  test('a database that already has a workspace is refused before anything is sent', async () => {
    await assert.rejects(
      measureBigImport(db!.url, { archive: { conversations: 2, mb: 0.1, seed: 'ci', kind: 'chatgpt' }, port: 0, sampleMs: 50, resume: false }),
      /already has a workspace/,
    );
  });
});
