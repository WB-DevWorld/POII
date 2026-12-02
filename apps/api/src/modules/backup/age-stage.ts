// age encryption (https://age-encryption.org/v1, ADR-0015 §8) as byte stages around the unchanged poii.backup format:
//
//   rows → lines → gzip → age encrypt (age1… public keys) → sink     by the backup runner, on the server
//   source → age decrypt (AGE-SECRET-KEY-1…) → gunzip → …           only where the owner gives the key at that moment
//
// The server holds only public keys: it can lock a backup, never open one. Both stages stream through the
// `age-encryption` package (typage, by age's author) in age's own chunks of 64 KiB, so memory stays flat at any size.
// No message here ever contains a private key: the bech32 decoder names the string it fails on, so its errors are
// replaced with ones that say only which entry or line is wrong.
import { ReadableStream as WebReadableStream } from 'node:stream/web';
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import type { ByteStage } from './backup-io.js';
import { AGE_ARMOR_BEGIN, AGE_MAGIC, BackupFormatError } from './stream-format.js';

/** The suffix of an encrypted backup object (`….ndjson.gz.age`) and the type it is stored with. */
export const AGE_SUFFIX = '.age';
export const AGE_MEDIA_TYPE = 'application/octet-stream';
export const AGE_FORMAT = 'age-encryption.org/v1';
/** The setting that lists the public keys the scheduled backup is encrypted to. */
export const RECIPIENTS_SETTING = 'POII_BACKUP_AGE_RECIPIENTS';

/** How a backup was encrypted, as latest.json and the export run's manifest record it. Public keys only. */
export interface AgeEncryption {
  scheme: 'age';
  format: typeof AGE_FORMAT;
  recipients: string[];
}

const PRIVATE_KEY = /AGE-SECRET-KEY-/i;
const RECIPIENT = /^age1[02-9ac-hj-np-z]+$/;
const IDENTITY = /^AGE-SECRET-KEY-(?:PQ-)?1[02-9AC-HJ-NP-Z]+$/;
/** An age header is a few hundred bytes per recipient (about 2 KB for a post-quantum one). Longer is not a header. */
const MAX_HEADER_BYTES = 64 * 1024;

const privateKeyRefusal = (name: string) => new Error(
  `${name} holds an age private key (AGE-SECRET-KEY-…). The server must never hold it: remove it from the server's settings `
  + `and keep it offline. Set only the public key (age1…) in ${RECIPIENTS_SETTING}.`,
);

/**
 * Refuses to start when any backup setting holds an age private key (ADR-0015 §8: the server holds only the key that
 * locks). The API and the backup runner both call it, so a pasted private key stops the deploy, not a night's backup.
 */
export function refuseAgePrivateKeys(env: NodeJS.ProcessEnv): void {
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith('POII_BACKUP_') && value && PRIVATE_KEY.test(value)) throw privateKeyRefusal(name);
  }
}

/**
 * The public keys in POII_BACKUP_AGE_RECIPIENTS: `age1…` X25519 or `age1pq1…` post-quantum keys, separated by commas,
 * spaces or new lines. Empty means no encryption. A private key, or anything that is not a public key, is refused.
 */
export function parseAgeRecipients(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  if (PRIVATE_KEY.test(raw)) throw privateKeyRefusal(RECIPIENTS_SETTING);
  const out: string[] = [];
  raw.split(/[\s,]+/).filter(Boolean).forEach((entry, i) => {
    const refused = new Error(`Entry ${i + 1} of ${RECIPIENTS_SETTING} is not an age public key (age1…)`);
    if (!RECIPIENT.test(entry)) throw refused;
    try {
      new Encrypter().addRecipient(entry);
    } catch {
      throw refused;
    }
    if (!out.includes(entry)) out.push(entry);
  });
  return out;
}

/**
 * The private keys in an age identity file (what `age-keygen` writes, or `pnpm --filter @poii/api backup:age keygen`):
 * one `AGE-SECRET-KEY-1…` per line; blank lines and `#` comments are skipped. Errors say which line, never what it holds.
 */
export function parseAgeIdentities(text: string): string[] {
  const body = text.replace(/^﻿/, '');
  if (body.startsWith(AGE_MAGIC) || body.trimStart().startsWith(AGE_ARMOR_BEGIN)) {
    throw new Error('This private key file is itself encrypted with a passphrase. POII reads only a plain age key file');
  }
  const out: string[] = [];
  body.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const refused = new Error(`Line ${i + 1} of the private key file is not an age private key (AGE-SECRET-KEY-1…)`);
    if (!IDENTITY.test(line)) throw refused;
    try {
      new Decrypter().addIdentity(line);
    } catch {
      throw refused;
    }
    out.push(line);
  });
  if (out.length === 0) throw new Error('The private key file holds no age private key (AGE-SECRET-KEY-1…)');
  return out;
}

/** A new X25519 key pair: the private key (identity) and its public key (recipient). */
export async function newAgeKeyPair(): Promise<{ identity: string; recipient: string }> {
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

/** The public key of a private key (what `age-keygen -y` prints). */
export async function ageRecipientOf(identity: string): Promise<string> {
  const [checked] = parseAgeIdentities(identity);
  return identityToRecipient(checked!);
}

/** An identity file as `age-keygen` writes it, readable by `age -d -i` and by POII. */
export function ageIdentityFile(identity: string, recipient: string, comment: string): string {
  return `# ${comment}\n# public key: ${recipient}\n${identity}\n`;
}

/** The web stream typage reads (the same class as the global ReadableStream it checks for). */
const toWeb = (source: AsyncIterable<Uint8Array>) => WebReadableStream.from(source) as unknown as ReadableStream<Uint8Array>;

/**
 * Encrypts the stream to every recipient with age. Pulls from the source only as fast as the sink reads; stopping the
 * sink early stops the source too.
 */
export function ageEncryptStage(recipients: readonly string[]): ByteStage {
  if (recipients.length === 0) throw new Error('age encryption needs at least one public key');
  const encrypter = new Encrypter();
  for (const r of recipients) encrypter.addRecipient(r);
  return source => (async function* encrypt() {
    const encrypted = await encrypter.encrypt(toWeb(source));
    for await (const chunk of encrypted as unknown as AsyncIterable<Uint8Array>) yield chunk;
  })();
}

/** The end of an age header (the MAC line `--- …\n`), or -1 while it has not arrived. */
function headerEnd(bytes: Buffer): number {
  const mac = bytes.indexOf('\n--- ');
  if (mac === -1) return -1;
  const end = bytes.indexOf(10, mac + 1);
  return end === -1 ? -1 : end + 1;
}

/**
 * Decrypts an age stream with the given private keys. Refusals are BackupFormatErrors: `not_encrypted` (not an age
 * file), `wrong_identity` (none of the keys opens it), `truncated` (it ends early, or its last part fails its check)
 * and `damaged` (its header or a part was changed). Bytes reach the reader only after their part has been
 * authenticated; a reader must still treat the output as unverified until the stream has ended without an error.
 */
export function ageDecryptStage(identities: readonly string[]): ByteStage {
  if (identities.length === 0) throw new Error('No private key was given to open the encrypted backup');
  const decrypter = new Decrypter();
  identities.forEach((identity, i) => {
    try {
      decrypter.addIdentity(identity);
    } catch {
      throw new Error(`Private key ${i + 1} is not an age private key (AGE-SECRET-KEY-1…)`);
    }
  });

  return source => (async function* decrypt() {
    const iterator = source[Symbol.asyncIterator]();
    const state: { ended: boolean; failure?: unknown } = { ended: false };
    const next = async () => {
      try {
        const step = await iterator.next();
        if (step.done) state.ended = true;
        return step;
      } catch (error) {
        state.failure = error;
        throw error;
      }
    };

    // The header is read here first, within a bound, so a file that is not an age file is refused at once and a
    // header that never ends cannot grow memory.
    const magic = Buffer.from(AGE_MAGIC);
    let head = Buffer.alloc(0);
    for (;;) {
      const known = Math.min(head.byteLength, magic.byteLength);
      if (!head.subarray(0, known).equals(magic.subarray(0, known))) {
        await iterator.return?.(undefined);
        throw new BackupFormatError('not_encrypted', 'This file is not age-encrypted');
      }
      if (known === magic.byteLength && headerEnd(head) !== -1) break;
      if (head.byteLength > MAX_HEADER_BYTES) {
        await iterator.return?.(undefined);
        throw new BackupFormatError('damaged', 'The encrypted backup is damaged: its header does not end');
      }
      const step = await next();
      if (step.done) throw new BackupFormatError('truncated', 'The encrypted backup is empty or was cut short inside its header');
      head = Buffer.concat([head, step.value]);
    }

    const rest = (async function* () {
      try {
        yield head;
        for (let step = await next(); !step.done; step = await next()) yield step.value;
      } finally {
        if (!state.ended && state.failure === undefined) await iterator.return?.(undefined);
      }
    })();
    const explain = (error: unknown, phase: 'header' | 'payload'): unknown => {
      if (error === state.failure || error instanceof BackupFormatError) return error;
      const text = error instanceof Error ? error.message : String(error);
      if (/no identity matched/i.test(text)) {
        return new BackupFormatError('wrong_identity', 'The private key given does not open this backup: it was encrypted to a different public key');
      }
      if (/stream ended before/i.test(text) || (phase === 'payload' && state.ended)) {
        return new BackupFormatError('truncated', 'The encrypted backup ends early or its last part fails its check: it was cut short or changed');
      }
      if (phase === 'header') return new BackupFormatError('damaged', 'The encrypted backup is damaged: its header was changed or cannot be read');
      return new BackupFormatError('damaged', 'The encrypted backup was changed or damaged: a part of it fails its check');
    };

    let plain: AsyncIterable<Uint8Array>;
    try {
      plain = (await decrypter.decrypt(toWeb(rest))) as unknown as AsyncIterable<Uint8Array>;
    } catch (error) {
      // Lets go of the source (a file stays open otherwise); not awaited, as a read may still be in flight.
      void rest.return(undefined).catch(() => undefined);
      throw explain(error, 'header');
    }
    try {
      for await (const chunk of plain) yield chunk;
    } catch (error) {
      throw explain(error, 'payload');
    }
  })();
}
