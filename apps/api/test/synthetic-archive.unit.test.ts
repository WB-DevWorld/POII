// ADR-0015 target "Big import": the made-up chat archive is deterministic, sized as asked, and read by POII's own
// reader exactly as a person's ChatGPT or Claude export is: every conversation listed, none unreadable, the export
// projects found, the files POII does not read named. No database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { readConversation } from '../src/domain/export-library.js';
import { jsonArrayElements } from '../src/domain/json-array-stream.js';
import { openZip } from '../src/modules/import-library/zip.js';
import { bigImportOptionsFrom } from '../src/ops/big-import.js';
import { archiveOptionsFrom, writeSyntheticArchive, type ArchiveKind } from '../src/ops/synthetic-archive.js';
import { planSizes, syntheticConversation } from '../src/ops/synthetic-text.js';

const dir = mkdtempSync(join(tmpdir(), 'poii-synthetic-archive-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Reads an archive as the import library's read job does. */
async function readBack(path: string) {
  const zip = await openZip(path);
  const names: string[] = [];
  const conversations: Array<{ text: string; read: ReturnType<typeof readConversation> }> = [];
  let jsonSha = '';
  try {
    let entry;
    while ((entry = await zip.next())) {
      names.push(entry.fileName);
      if (entry.fileName !== 'conversations.json') continue;
      const hash = createHash('sha256');
      const stream = await zip.open(entry);
      const tee = (async function* () {
        for await (const chunk of stream) {
          hash.update(chunk as Buffer);
          yield chunk as Uint8Array;
        }
      })();
      for await (const element of jsonArrayElements(tee)) {
        conversations.push({ text: element.text, read: 'value' in element ? readConversation(element.value, element.index) : { ok: false, reason: element.error } });
      }
      jsonSha = hash.digest('hex');
    }
  } finally {
    zip.close();
  }
  return { names, conversations, jsonSha };
}

describe('synthetic chat archive', () => {
  for (const kind of ['chatgpt', 'claude'] as ArchiveKind[]) {
    test(`a ${kind} archive is read by POII's reader: every conversation, none unreadable, nothing real`, async () => {
      const path = join(dir, `${kind}.zip`);
      const written = await writeSyntheticArchive(path, { conversations: 24, mb: 2, seed: 'unit', kind });
      const back = await readBack(path);
      assert.equal(back.names[0], 'conversations.json');
      assert.ok(back.names.length > 1, 'beside it, files POII lists as not read');
      assert.equal(back.jsonSha, written.jsonSha256);
      assert.equal(back.conversations.length, 24);
      const parsed = back.conversations.map(c => {
        assert.ok(c.read.ok, c.read.ok ? '' : c.read.reason);
        assert.ok(!c.text.includes('@'), 'no "@" anywhere: no addresses');
        return c.read;
      });
      assert.equal(new Set(parsed.map(p => p.parsed.originKey)).size, 24, 'every conversation once');
      assert.ok(parsed.every(p => p.provider === kind));
      assert.equal(parsed.reduce((n, p) => n + p.parsed.messages.length, 0), written.messages);
      assert.equal(parsed.filter(p => p.projectId).length, written.inProjects);
      assert.equal(parsed.reduce((n, p) => n + p.parsed.otherBranchMessageCount, 0), written.branches);
      // About the size asked for, and one spread: a few long conversations, many short ones.
      assert.ok(Math.abs(written.jsonBytes - 2_000_000) / 2_000_000 < 0.2, `conversations.json is ${written.jsonBytes} bytes`);
      assert.ok(written.largestJsonBytes > (2 * written.jsonBytes) / 24, 'the largest is well above the mean');
      assert.equal(readFileSync(path).length, written.bytes);
    });
  }

  test('the same options give the same bytes; another seed, other bytes; --store keeps the JSON as it is', async () => {
    const options = { conversations: 6, mb: 0.4, seed: 'same', kind: 'chatgpt' as const };
    const a = await writeSyntheticArchive(join(dir, 'a.zip'), options);
    const b = await writeSyntheticArchive(join(dir, 'b.zip'), options);
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.jsonSha256, b.jsonSha256);
    assert.deepEqual(readFileSync(join(dir, 'a.zip')), readFileSync(join(dir, 'b.zip')));
    const other = await writeSyntheticArchive(join(dir, 'c.zip'), { ...options, seed: 'other' });
    assert.notEqual(other.jsonSha256, a.jsonSha256);
    const stored = await writeSyntheticArchive(join(dir, 'd.zip'), { ...options, store: true });
    assert.equal(stored.jsonSha256, a.jsonSha256);
    assert.ok(stored.bytes > stored.jsonBytes && a.bytes < a.jsonBytes / 2, `deflated ${a.bytes}, stored ${stored.bytes} of ${a.jsonBytes}`);
    assert.equal((await readBack(join(dir, 'd.zip'))).jsonSha, a.jsonSha256);
  });

  test('a conversation is the same for one seed and index, whichever service it is written for', () => {
    const plan = { seed: 's', sources: 5, sizes: planSizes('s:archive', 5, 200_000) };
    const chatgpt = syntheticConversation(plan, 2, 'chatgpt');
    assert.deepEqual(syntheticConversation(plan, 2, 'chatgpt'), chatgpt);
    const claude = syntheticConversation(plan, 2, 'claude');
    assert.deepEqual(claude.conversation.messages, chatgpt.conversation.messages);
    assert.equal(claude.conversation.originKey, `claude:${chatgpt.conversation.id}`);
    assert.notDeepEqual(syntheticConversation(plan, 3, 'chatgpt').conversation.messages, chatgpt.conversation.messages);
  });

  test('options are checked before anything is written', () => {
    assert.throws(() => archiveOptionsFrom(['--conversations', '5']), /--out/);
    assert.throws(() => archiveOptionsFrom(['--out', 'x.zip', '--kind', 'other']), /--kind/);
    assert.throws(() => archiveOptionsFrom(['--out', 'x.zip', '--mb', '0']), /--mb/);
    assert.throws(() => archiveOptionsFrom(['--out', 'x.zip', '--seed', 'a b']), /--seed/);
    assert.throws(() => archiveOptionsFrom(['--out', 'x.zip', '--size', '3']), /Unknown option/);
    assert.deepEqual(archiveOptionsFrom(['--out', 'x.zip']), { out: 'x.zip', conversations: 500, mb: 300, seed: 'poii', kind: 'chatgpt', store: false });
    const measured = bigImportOptionsFrom(['--resume', '--heap-mb', '512']);
    assert.deepEqual(measured.archive, { conversations: 500, mb: 300, seed: 'poii', kind: 'chatgpt', store: false });
    assert.equal(measured.port, 4984);
    assert.equal(measured.resume, true);
    assert.equal(measured.heapMb, 512);
    assert.equal(bigImportOptionsFrom(['--file', 'a.zip']).file, 'a.zip');
    assert.throws(() => bigImportOptionsFrom(['--rounds', '3']), /Unknown option/);
  });
});
