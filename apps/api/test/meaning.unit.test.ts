// ADR-0028 search by meaning, the parts that need no database: the tokeniser against the model's own, the stored forms of
// a vector, fetching and checking the model's files, the setting, and which queries ask for exact words. The last block
// runs the real model and is skipped unless POII_MEANING_TEST_STORAGE names a storage directory (the model is fetched into
// it when it is not there yet, 83 MB); CI does not set it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { LocalMiniLmEmbedding } from '../src/adapters/local-minilm.embedding.js';
import { config } from '../src/config.js';
import { ensureModelFiles, type ModelRelease } from '../src/meaning/model-files.js';
import { signBits, similarity, toBytes } from '../src/meaning/vectors.js';
import { MAX_TOKENS, MAX_WINDOWS, pieces, readVocabulary, windows, words } from '../src/meaning/word-pieces.js';
import { readable } from '../src/modules/search/meaning-indexer.service.js';
import { asksForWords, snippet } from '../src/modules/search/meaning.service.js';
import { EMBEDDING_DIMENSIONS } from '../src/ports/embedding.js';

const vocabulary = readVocabulary(['[PAD]', '[UNK]', '[CLS]', '[SEP]', 'host', '##ing', 'cafe', '.', '$', '5', 'move'].join('\n') + '\n');

test('words are split as the model was trained: lower case, accents off, punctuation and symbols apart, control characters out', () => {
  assert.deepEqual(words('Café—HOSTING\t$5\u0000.\u200b'), ['cafe', '—', 'hosting', '$', '5', '.']);
  assert.deepEqual(words('東京 ok'), ['東', '京', 'ok']);
  assert.deepEqual(pieces('Hosting $5 café. zzz', vocabulary), [4, 5, 8, 9, 6, 7, 1]);
  assert.deepEqual(pieces('hostzz', vocabulary), [1], 'a word that cannot be put together is unknown as a whole');
});

test('a long text is read in windows, up to a limit, and an empty one still gives one', () => {
  assert.deepEqual(windows('', vocabulary), [[2, 3]]);
  const long = windows('move '.repeat(300), vocabulary);
  assert.deepEqual(long.map(w => w.length), [MAX_TOKENS, 300 - (MAX_TOKENS - 2) + 2]);
  assert.ok(long.every(w => w[0] === 2 && w.at(-1) === 3));
  assert.equal(windows('move '.repeat(10_000), vocabulary).length, MAX_WINDOWS);
});

test('a stored vector keeps its direction: similarity from bytes is that of the numbers, and the signs are its signs', () => {
  const a = Float32Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => Math.sin(i));
  const b = Float32Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => Math.sin(i + 0.5));
  const exact = a.reduce((sum, x, i) => sum + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
  assert.ok(Math.abs(similarity(a, toBytes(b)) - exact) < 0.005);
  assert.ok(similarity(a, toBytes(a)) > 0.999);
  assert.equal(similarity(a, toBytes(new Float32Array(EMBEDDING_DIMENSIONS))), 0);
  assert.equal(signBits(a).length, EMBEDDING_DIMENSIONS);
  assert.equal(signBits(a).slice(0, 5), '01110');
  assert.throws(() => toBytes(new Float32Array(3)));
});

test('quotation marks, a minus sign and OR ask for exact words; an ordinary question does not', () => {
  for (const q of ['"delivery day"', 'delivery -friday', 'friday or monday', '“kiln”']) assert.equal(asksForWords(q), true, q);
  for (const q of ['when do we deliver', 'follow-up on the kiln', 'order of work']) assert.equal(asksForWords(q), false, q);
});

test('quote marks of an import are not read, and a snippet is one line cut at a word', () => {
  assert.equal(readable('> We chose it.\n> \n>> twice'), 'We chose it.\n\ntwice');
  assert.equal(snippet('> one\n> two'), 'one two');
  assert.equal(snippet('alpha beta gamma', 12), 'alpha beta…');
});

test('POII_MEANING_SEARCH_ENABLED is off by default and takes true or false only', () => {
  const of = (value?: string) => config({ DATABASE_URL: 'postgres://x', ...(value === undefined ? {} : { POII_MEANING_SEARCH_ENABLED: value }) }).meaningSearch;
  assert.equal(of(), false);
  assert.equal(of(''), false);
  assert.equal(of('false'), false);
  assert.equal(of('true'), true);
  assert.throws(() => of('local'), /POII_MEANING_SEARCH_ENABLED/);
});

describe('the model files', () => {
  const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
  const file = (name: string, content: Buffer) => {
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(content.length.toString(8).padStart(11, '0'), 124);
    return Buffer.concat([header, content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
  };
  const model = Buffer.alloc(200_000, 'model');
  const vocab = Buffer.from('words');
  const archive = gzipSync(Buffer.concat([file('onnx/', Buffer.alloc(0)), file('onnx/other.json', Buffer.from('{}')), file('onnx/model.onnx', model), file('onnx/vocab.txt', vocab), Buffer.alloc(1024)]));
  let served: Buffer = archive;
  let requests = 0;
  let dir: string;
  let release: ModelRelease;
  const server = createServer((_request, response) => {
    requests++;
    response.end(served);
  });

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'poii-test-model-'));
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    release = {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, sha256: sha256(archive), bytes: archive.length,
      files: [{ entry: 'onnx/model.onnx', name: 'model.onnx', sha256: sha256(model) }, { entry: 'onnx/vocab.txt', name: 'vocab.txt', sha256: sha256(vocab) }],
    };
  });
  after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('another file than the one expected is refused and nothing of it is kept', async () => {
    served = Buffer.concat([archive.subarray(0, -1), Buffer.from([1])]);
    await assert.rejects(ensureModelFiles(dir, release), /SHA-256/);
    served = Buffer.concat([archive, archive]);
    await assert.rejects(ensureModelFiles(dir, release), /larger than expected/);
    assert.deepEqual(readdirSync(join(dir, 'models')), []);
    served = archive;
  });

  test('they are fetched once, checked, and fetched again only when one is damaged', async () => {
    requests = 0;
    const at = await ensureModelFiles(dir, release);
    assert.deepEqual(readdirSync(at).sort(), ['model.onnx', 'vocab.txt']);
    assert.ok(readFileSync(join(at, 'model.onnx')).equals(model));
    assert.equal(await ensureModelFiles(dir, release), at);
    assert.equal(requests, 1);
    writeFileSync(join(at, 'vocab.txt'), 'damaged');
    await ensureModelFiles(dir, release);
    assert.equal(requests, 2);
    assert.equal(readFileSync(join(at, 'vocab.txt'), 'utf8'), 'words');
    assert.deepEqual(readdirSync(join(dir, 'models')).length, 1, 'no temporary directory is left');
  });
});

describe('the real model', { skip: !process.env.POII_MEANING_TEST_STORAGE }, () => {
  const embedding = new LocalMiniLmEmbedding(process.env.POII_MEANING_TEST_STORAGE ?? '', () => undefined);
  before(() => embedding.start());
  after(() => embedding.close());

  test('its tokens are those of the model’s own tokeniser', async () => {
    const dir = await ensureModelFiles(process.env.POII_MEANING_TEST_STORAGE!);
    const real = readVocabulary(readFileSync(join(dir, 'vocab.txt'), 'utf8'));
    // Made with the tokenizers library (0.21) from the tokenizer.json published with the model.
    const expected: Array<[string, number[]]> = [
      ['We’ll move the café’s hosting to Hetzner (€4.50/mo).', [2057, 1521, 2222, 2693, 1996, 7668, 1521, 1055, 9936, 2000, 21770, 2480, 3678, 1006, 1574, 2549, 1012, 2753, 1013, 9587, 1007, 1012]],
      ['naïve ÅNGSTRÖM résumé -- `poii_search` $5 <b>x^2</b>', [15743, 17076, 15687, 13746, 1011, 1011, 1036, 13433, 6137, 1035, 3945, 1036, 1002, 1019, 1026, 1038, 1028, 1060, 1034, 1016, 1026, 1013, 1038, 1028]],
      ['東京 is 7,000km\taway\n\nok?', [1879, 1755, 2003, 1021, 1010, 2199, 22287, 2185, 7929, 1029]],
      [`electroencephalographically ${'x'.repeat(120)} done 🙂 zero\u200bwidth`, [16175, 10127, 21890, 21197, 20721, 3973, 100, 2589, 100, 5717, 9148, 11927, 2232]],
    ];
    for (const [text, ids] of expected) assert.deepEqual(pieces(text, real), ids, text);
  });

  test('what says the same in other words is near, and what does not is far', async () => {
    const [hosting, menu] = (await embedding.embed(['We will rent the server from Hetzner in Germany.', 'The canteen serves soup on Mondays.'])).map(v => v[0]!);
    const query = await embedding.embedQuery('where do we host the app', 10_000);
    const near = similarity(query, toBytes(hosting!));
    const far = similarity(query, toBytes(menu!));
    assert.ok(near > far + 0.15, `${near} against ${far}`);
  });

  test('a long text gives a vector for each part, a query goes before stored text, and an ended child starts again', async () => {
    const long = embedding.embed(Array.from({ length: 6 }, () => 'The kiln is fired every Friday morning. '.repeat(60)));
    const startedAt = performance.now();
    await embedding.embedQuery('when is the kiln fired', 10_000);
    const waited = performance.now() - startedAt;
    const vectors = await long;
    assert.ok(vectors.every(v => v.length === 3));
    assert.ok(waited < (performance.now() - startedAt) / 2, 'the query did not wait for all of it');
    (embedding as unknown as { child: { kill(signal: string): void } }).child.kill('SIGKILL');
    await assert.rejects(embedding.embedQuery('after the end', 10_000));
    assert.equal((await embedding.embed(['again'])).length, 1);
  });
});
