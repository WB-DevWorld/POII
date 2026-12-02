// Encrypted backups on the owner's side (ADR-0015 §8): reading a private key from a file or from standard input, and
// decrypting a `….ndjson.gz.age` file in a stream. Used by the restore drill and by `backup-age-cli.ts`, which run
// where the owner gives the key at that moment; never by the API or the backup runner, which hold only public keys.
// Nothing here prints, logs or writes a private key.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ageDecryptStage, parseAgeIdentities } from '../modules/backup/age-stage.js';

/** An identity file is a few lines; anything larger is not one. */
const MAX_IDENTITY_BYTES = 64 * 1024;

/** The private keys in an identity file (`age-keygen` output, or `backup:age keygen`). */
export async function readIdentityFile(path: string): Promise<string[]> {
  // One open handle for the check and the read, so the file checked is the file read.
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_IDENTITY_BYTES) throw new Error('The private key file is not a small text file');
    return parseAgeIdentities(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

/** The private keys given on standard input (piped from a password manager, or pasted and ended with Ctrl+D). */
export async function readIdentityStdin(input: AsyncIterable<Buffer | string> = process.stdin): Promise<string[]> {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    size += bytes.byteLength;
    if (size > MAX_IDENTITY_BYTES) throw new Error('Standard input is too long to be an age private key');
    pieces.push(bytes);
  }
  return parseAgeIdentities(Buffer.concat(pieces, size).toString('utf8'));
}

/**
 * Decrypts `input` into `output`, a new file readable only by its owner, in a stream: memory stays flat at any size.
 * Returns the size and SHA-256 of the encrypted bytes as read (what latest.json's `byteLength` and `sha256` describe).
 * A failure leaves no output behind; an existing `output` is never touched.
 */
export async function decryptBackupFile(input: string, output: string, identities: readonly string[]): Promise<{ byteLength: number; sha256: string }> {
  const hash = createHash('sha256');
  let byteLength = 0;
  const encrypted = (async function* () {
    for await (const chunk of createReadStream(input)) {
      hash.update(chunk as Buffer);
      byteLength += (chunk as Buffer).byteLength;
      yield chunk as Buffer;
    }
  })();
  const sink = createWriteStream(output, { flags: 'wx', mode: 0o600 });
  let opened = false;
  sink.once('open', () => (opened = true));
  try {
    await pipeline(Readable.from(ageDecryptStage(identities)(encrypted)), sink);
  } catch (error) {
    if (opened) await rm(output, { force: true });
    throw error;
  }
  return { byteLength, sha256: hash.digest('hex') };
}
