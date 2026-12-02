// Owner-side tools for encrypted backups (ADR-0015 §8), the same as the `age` command line tool for POII's needs. Run
// them on your own computer, never on the server: the server holds only the public key.
//
//   keygen <key file>        makes a new key pair: writes the private key to <key file> (a new file, readable only by
//                            you) and prints the public key to put in POII_BACKUP_AGE_RECIPIENTS
//   public-key <key file>    prints the public key of a private key file
//   decrypt <file.age> <out.ndjson.gz> [--identity-file <key file>]
//                            decrypts a backup in a stream with the private key from <key file> (or from standard input
//                            when the flag is left out), checks every line against its trailer, and only then keeps
//                            <out>, which the Backup page restores; prints what it holds
//
// `pnpm --filter @poii/api backup:age <command> …` from a checkout. A private key is never printed or logged; key files
// are written the way `age-keygen` writes them, so `age -d -i <key file>` reads them too.
import { existsSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ageIdentityFile, ageRecipientOf, newAgeKeyPair } from './modules/backup/age-stage.js';
import { decryptBackupFile, readIdentityFile, readIdentityStdin } from './ops/age-files.js';
import { checkBackupFile } from './ops/drill.js';

const USAGE = 'Usage: backup:age keygen <key file> | public-key <key file> | decrypt <file.age> <out.ndjson.gz> [--identity-file <key file>]';

async function keygen(path: string | undefined): Promise<void> {
  if (!path) throw new Error(USAGE);
  const { identity, recipient } = await newAgeKeyPair();
  // `wx`: never overwrites a key file that may be the only copy of an older key.
  await writeFile(path, ageIdentityFile(identity, recipient, `created: ${new Date().toISOString()} (POII backup key: keep it offline)`), { flag: 'wx', mode: 0o600 });
  console.info(`Public key (for POII_BACKUP_AGE_RECIPIENTS): ${recipient}`);
  console.info(`Private key written to ${path}. Keep it offline (a password manager and a paper copy); never put it on the server.`);
}

async function decrypt(args: string[]): Promise<void> {
  const flag = args.indexOf('--identity-file');
  const keyFile = flag === -1 ? null : args[flag + 1];
  if (flag !== -1 && !keyFile) throw new Error(USAGE);
  const [input, output] = args.filter((_, i) => flag === -1 || (i !== flag && i !== flag + 1));
  if (!input || !output) throw new Error(USAGE);
  if (existsSync(output)) throw new Error(`${output} already exists; choose a new name`);
  const identities = keyFile ? await readIdentityFile(keyFile) : await readIdentityStdin();
  const part = `${output}.${randomUUID()}.part`;
  try {
    const encrypted = await decryptBackupFile(input, part, identities);
    const checked = await checkBackupFile(part);
    await rename(part, output);
    console.info(JSON.stringify({
      event: 'backup.decrypted', input, output, encrypted, decrypted: { byteLength: checked.byteLength, sha256: checked.sha256 },
      contentSha256: checked.contentSha256, workspaceId: checked.header.workspace.id, backupId: checked.header.backupId, tables: checked.tables,
    }));
  } finally {
    await rm(part, { force: true });
  }
}

export async function run(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  switch (command) {
    case 'keygen':
      return keygen(rest[0]);
    case 'public-key':
      if (!rest[0]) throw new Error(USAGE);
      for (const identity of await readIdentityFile(rest[0])) console.info(await ageRecipientOf(identity));
      return;
    case 'decrypt':
      return decrypt(rest);
    default:
      throw new Error(USAGE);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
