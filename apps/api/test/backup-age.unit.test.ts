// age encryption of backups (ADR-0015 §8), unit level: the encrypt and decrypt stages, the settings that hold public
// keys, the identity files that hold private keys, and the owner-side streamed decryption. Every key pair here is made
// by the test when it runs; no private key is in the repository.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { Decrypter } from 'age-encryption';
import { config } from '../src/config.js';
import {
  ageDecryptStage, ageEncryptStage, ageIdentityFile, ageRecipientOf, newAgeKeyPair, parseAgeIdentities, parseAgeRecipients, refuseAgePrivateKeys,
} from '../src/modules/backup/age-stage.js';
import { applyStages, gzipStream } from '../src/modules/backup/backup-io.js';
import { AGE_MAGIC, BackupFormatError, sniffBackup } from '../src/modules/backup/stream-format.js';
import { decryptBackupFile, readIdentityFile, readIdentityStdin } from '../src/ops/age-files.js';

async function* pieces(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.byteLength; at += size) yield bytes.subarray(at, Math.min(bytes.byteLength, at + size));
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const out: Buffer[] = [];
  for await (const chunk of source) out.push(Buffer.from(chunk));
  return Buffer.concat(out);
}

const encrypt = (bytes: Uint8Array, recipients: string[], size = 7_000) => collect(ageEncryptStage(recipients)(pieces(bytes, size)));
const decrypt = (bytes: Uint8Array, identities: string[], size = 5_000) => collect(ageDecryptStage(identities)(pieces(bytes, size)));

/** Asserts a BackupFormatError with this code, whose message names no private key. */
async function refused(promise: Promise<unknown>, code: string, identity?: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof BackupFormatError, String(error));
    assert.equal(error.code, code, error.message);
    if (identity) assert.ok(!error.message.includes(identity) && !/AGE-SECRET-KEY-1/i.test(error.message));
    return true;
  });
}

const CHUNK = 64 * 1024;

describe('age stages (ADR-0015 §8)', () => {
  let owner: { identity: string; recipient: string };
  let other: { identity: string; recipient: string };

  before(async () => {
    owner = await newAgeKeyPair();
    other = await newAgeKeyPair();
  });

  test('a key pair made in the test: an X25519 private key and its public key', async () => {
    assert.match(owner.identity, /^AGE-SECRET-KEY-1[0-9A-Z]+$/);
    assert.match(owner.recipient, /^age1[0-9a-z]+$/);
    assert.equal(await ageRecipientOf(owner.identity), owner.recipient);
    assert.notEqual(owner.recipient, other.recipient);
  });

  test('encrypt then decrypt gives back every byte, at sizes around age’s 64 KiB chunks and in any piece size', async () => {
    for (const size of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 1_000_003]) {
      const plain = randomBytes(size);
      const sealed = await encrypt(plain, [owner.recipient], 1 + (size % 9_000));
      assert.ok(sealed.subarray(0, AGE_MAGIC.length).equals(Buffer.from(AGE_MAGIC)), 'an age file');
      // age's overhead: the header, a 16-byte nonce and 16 bytes per chunk. The plaintext itself never shows.
      assert.ok(sealed.byteLength >= size + 32 + 16 * Math.max(1, Math.ceil(size / CHUNK)));
      if (size >= 64) assert.equal(sealed.indexOf(plain.subarray(0, 64)), -1, 'no plaintext in the file');
      assert.ok((await decrypt(sealed, [owner.identity], 3 + (size % 11_000))).equals(plain), `round trip of ${size} bytes`);
      // The same file opens with age's own whole-buffer API: the stage writes ordinary age files.
      const d = new Decrypter();
      d.addIdentity(owner.identity);
      assert.ok(Buffer.from(await d.decrypt(sealed)).equals(plain), `whole-buffer decrypt of ${size} bytes`);
    }
  });

  test('two encryptions of the same bytes differ (a new file key every time)', async () => {
    const plain = Buffer.from('the same backup');
    assert.ok(!(await encrypt(plain, [owner.recipient])).equals(await encrypt(plain, [owner.recipient])));
  });

  test('with several public keys, each private key opens the file on its own', async () => {
    const plain = randomBytes(200_000);
    const sealed = await encrypt(plain, [owner.recipient, other.recipient]);
    assert.ok((await decrypt(sealed, [owner.identity])).equals(plain));
    assert.ok((await decrypt(sealed, [other.identity])).equals(plain));
  });

  test('around the unchanged format: gzip, then age; age off, then gunzip', async () => {
    const lines = Array.from({ length: 5_000 }, (_, i) => `{"t":"record","r":{"id":${i},"title":"Lanternfish ${i}"}}\n`).join('');
    const sealed = await collect(applyStages(gzipStream(pieces(Buffer.from(lines), 4_096) as AsyncIterable<Buffer>), [ageEncryptStage([owner.recipient])]));
    const opened = await collect(applyStages(pieces(sealed, 10_000), [ageDecryptStage([owner.identity])]));
    assert.equal(gunzipSync(opened).toString('utf8'), lines);
  });

  test('streams: the source is read only as fast as the output is, and stopping early stops the source', async () => {
    let pulled = 0;
    let stopped = false;
    const source = (async function* () {
      try {
        for (let i = 0; i < 10_000; i++) {
          pulled++;
          yield randomBytes(CHUNK);
        }
      } finally {
        stopped = true;
      }
    })();
    const output = ageEncryptStage([owner.recipient])(source)[Symbol.asyncIterator]();
    for (let i = 0; i < 4; i++) assert.equal((await output.next()).done, false);
    assert.ok(pulled < 20, `pulled ${pulled} chunks of 10000 for 4 chunks out`);
    await output.return?.(undefined);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(stopped, true, 'the source was told to stop');

    // Decryption too.
    const sealed = await encrypt(randomBytes(40 * CHUNK), [owner.recipient]);
    let read = 0;
    const input = (async function* () {
      for await (const piece of pieces(sealed, CHUNK)) {
        read++;
        yield piece;
      }
    })();
    const opened = ageDecryptStage([owner.identity])(input)[Symbol.asyncIterator]();
    assert.equal((await opened.next()).done, false);
    assert.ok(read < 10, `read ${read} of 41 chunks for the first chunk out`);
    await opened.return?.(undefined);
  });

  test('the wrong private key is refused as wrong_identity, and the message names no key', async () => {
    const sealed = await encrypt(randomBytes(10_000), [owner.recipient]);
    await refused(decrypt(sealed, [other.identity]), 'wrong_identity', other.identity);
  });

  test('a file cut short is refused as truncated, wherever it was cut', async () => {
    const plain = randomBytes(3 * CHUNK + 500);
    const sealed = await encrypt(plain, [owner.recipient]);
    const headerEnd = sealed.indexOf('\n--- ');
    const payloadStart = sealed.indexOf(10, headerEnd + 1) + 1;
    for (const length of [0, 10, headerEnd + 3, payloadStart + 8, payloadStart + 16 + 1_000, payloadStart + 16 + (CHUNK + 16), sealed.byteLength - 1]) {
      await refused(decrypt(sealed.subarray(0, length), [owner.identity]), 'truncated', owner.identity);
    }
  });

  test('a changed file is refused as damaged: a byte of the payload, or of the header', async () => {
    const sealed = await encrypt(randomBytes(6 * CHUNK), [owner.recipient]);
    const payload = Buffer.from(sealed);
    payload[Math.floor(sealed.byteLength / 3)]! ^= 0x01;
    await refused(decrypt(payload, [owner.identity], 4_096), 'damaged', owner.identity);
    const mac = Buffer.from(sealed);
    const at = mac.indexOf('\n--- ') + 6;
    mac[at] = mac[at] === 0x41 ? 0x42 : 0x41;
    await refused(decrypt(mac, [owner.identity]), 'damaged', owner.identity);
    // A file whose payload was swapped for another file's under the same header does not open either.
    const second = await encrypt(randomBytes(6 * CHUNK), [owner.recipient]);
    const spliced = Buffer.concat([sealed.subarray(0, sealed.indexOf(10, sealed.indexOf('\n--- ') + 1) + 1), second.subarray(second.indexOf(10, second.indexOf('\n--- ') + 1) + 1)]);
    await refused(decrypt(spliced, [owner.identity]), 'damaged', owner.identity);
  });

  test('a file that is not age-encrypted, or whose header never ends, is refused without reading it whole', async () => {
    await refused(decrypt(randomBytes(1_000), [owner.identity]), 'not_encrypted');
    await refused(decrypt(Buffer.from('{"format":"poii.backup","formatVersion":2}\n'), [owner.identity]), 'not_encrypted');
    let read = 0;
    const endless = (async function* () {
      yield Buffer.from(`${AGE_MAGIC}-> X25519 `);
      for (;;) {
        read++;
        yield Buffer.alloc(4_096, 0x41);
      }
    })();
    await refused(collect(ageDecryptStage([owner.identity])(endless)), 'damaged');
    assert.ok(read < 40, `read ${read} pieces of a header that never ends`);
  });

  test('an error of the source itself reaches the reader unchanged', async () => {
    const sealed = await encrypt(randomBytes(4 * CHUNK), [owner.recipient]);
    const failing = (async function* () {
      yield sealed.subarray(0, 2 * CHUNK);
      throw new Error('disk read failed (simulated)');
    })();
    await assert.rejects(collect(ageDecryptStage([owner.identity])(failing)), /disk read failed \(simulated\)/);
  });

  test('POII recognises an encrypted file by its first bytes', async () => {
    const sealed = await encrypt(Buffer.from('x'), [owner.recipient]);
    const sniffed = await sniffBackup(pieces(sealed, 3));
    assert.equal(sniffed.kind, 'age');
    await sniffed.close();
    const armored = await sniffBackup(pieces(Buffer.from('-----BEGIN AGE ENCRYPTED FILE-----\nYWdl\n'), 100));
    assert.equal(armored.kind, 'age');
    await armored.close();
  });
});

describe('age keys in settings and files', () => {
  let owner: { identity: string; recipient: string };
  let other: { identity: string; recipient: string };
  let dir: string;

  before(async () => {
    owner = await newAgeKeyPair();
    other = await newAgeKeyPair();
    dir = mkdtempSync(join(tmpdir(), 'poii-age-unit-'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test('POII_BACKUP_AGE_RECIPIENTS: public keys separated by commas, spaces or lines; empty means no encryption', () => {
    assert.deepEqual(parseAgeRecipients(undefined), []);
    assert.deepEqual(parseAgeRecipients('  \n'), []);
    assert.deepEqual(parseAgeRecipients(owner.recipient), [owner.recipient]);
    assert.deepEqual(parseAgeRecipients(`${owner.recipient}, ${other.recipient}\n${owner.recipient}`), [owner.recipient, other.recipient]);
  });

  test('a private key given as a recipient is refused, by the runner’s settings and by the API at start, without echoing it', () => {
    const lower = owner.identity.toLowerCase();
    for (const value of [owner.identity, lower, `${owner.recipient},${owner.identity}`, ageIdentityFile(owner.identity, owner.recipient, 'pasted whole')]) {
      assert.throws(() => parseAgeRecipients(value), (error: Error) => {
        assert.match(error.message, /holds an age private key/);
        assert.ok(!error.message.includes(owner.identity) && !error.message.toLowerCase().includes(lower));
        return true;
      });
      assert.throws(() => refuseAgePrivateKeys({ POII_BACKUP_AGE_RECIPIENTS: value }), /POII_BACKUP_AGE_RECIPIENTS holds an age private key/);
      // config() runs first thing in the API and the backup runner: neither starts with a private key in its settings.
      assert.throws(() => config({ DATABASE_URL: 'postgres://x/y', POII_BACKUP_AGE_RECIPIENTS: value }), /holds an age private key/);
    }
    assert.throws(() => config({ DATABASE_URL: 'postgres://x/y', POII_BACKUP_AGE_IDENTITY: owner.identity }), /POII_BACKUP_AGE_IDENTITY holds an age private key/);
    refuseAgePrivateKeys({ OTHER: owner.identity, POII_BACKUP_AGE_RECIPIENTS: owner.recipient });
  });

  test('anything else that is not an age public key is refused by its position, not its text', () => {
    const broken = `${owner.recipient.slice(0, -1)}${owner.recipient.endsWith('q') ? 'p' : 'q'}`;
    for (const [value, entry] of [['ssh-ed25519', 1], [`${owner.recipient} ${broken}`, 2], ['age1yubikey1qqqq', 1], [`${owner.recipient} AGE1ABC`, 2]] as const) {
      assert.throws(() => parseAgeRecipients(value), new RegExp(`^Error: Entry ${entry} of POII_BACKUP_AGE_RECIPIENTS is not an age public key`));
    }
  });

  test('identity files: comments, blank lines, Windows line ends and a byte-order mark are fine; errors name the line only', () => {
    const file = ageIdentityFile(owner.identity, owner.recipient, 'created: 2026-12-02T00:00:00Z');
    assert.deepEqual(parseAgeIdentities(file), [owner.identity]);
    assert.deepEqual(parseAgeIdentities(`﻿${file.replace(/\n/g, '\r\n')}\n${other.identity}\n`), [owner.identity, other.identity]);
    assert.throws(() => parseAgeIdentities('# nothing here\n'), /holds no age private key/);
    const damaged = owner.identity.slice(0, -2);
    assert.throws(() => parseAgeIdentities(`# key\n${damaged}\n`), (error: Error) => {
      assert.equal(error.message, 'Line 2 of the private key file is not an age private key (AGE-SECRET-KEY-1…)');
      return true;
    });
    assert.throws(() => parseAgeIdentities(owner.recipient), /Line 1 of the private key file/);
    assert.throws(() => parseAgeIdentities(`${AGE_MAGIC}-> scrypt abc 18\n`), /itself encrypted with a passphrase/);
  });

  test('the owner’s side: a key from a file or standard input decrypts a backup file in a stream; a failure leaves nothing', async () => {
    const plain = randomBytes(5 * CHUNK + 123);
    const sealedPath = join(dir, 'backup.ndjson.gz.age');
    const sealed = await encrypt(plain, [owner.recipient]);
    writeFileSync(sealedPath, sealed);
    const keyPath = join(dir, 'key.txt');
    writeFileSync(keyPath, ageIdentityFile(owner.identity, owner.recipient, 'test'));

    const fromFile = await readIdentityFile(keyPath);
    const fromStdin = await readIdentityStdin(Readable.from([Buffer.from(ageIdentityFile(owner.identity, owner.recipient, 'test').slice(0, 30)), ageIdentityFile(owner.identity, owner.recipient, 'test').slice(30)]));
    assert.deepEqual(fromFile, [owner.identity]);
    assert.deepEqual(fromStdin, [owner.identity]);
    await assert.rejects(readIdentityStdin(Readable.from([Buffer.alloc(70 * 1024, 0x41)])), /too long/);

    const out = join(dir, 'backup.ndjson.gz');
    const read = await decryptBackupFile(sealedPath, out, fromFile);
    assert.deepEqual(read.byteLength, sealed.byteLength);
    assert.ok(readFileSync(out).equals(plain));

    // Never overwrites: the existing file stays as it was.
    await assert.rejects(decryptBackupFile(sealedPath, out, fromFile), /EEXIST/);
    assert.ok(readFileSync(out).equals(plain));

    // The wrong key, or a cut file: refused, and no partial output stays behind.
    const wrong = join(dir, 'wrong.ndjson.gz');
    await refused(decryptBackupFile(sealedPath, wrong, [other.identity]), 'wrong_identity', other.identity);
    assert.equal(existsSync(wrong), false);
    const cutPath = join(dir, 'cut.ndjson.gz.age');
    writeFileSync(cutPath, sealed.subarray(0, sealed.byteLength - 7));
    const cutOut = join(dir, 'cut.ndjson.gz');
    await refused(decryptBackupFile(cutPath, cutOut, fromFile), 'truncated', owner.identity);
    assert.equal(existsSync(cutOut), false);
  });
});
