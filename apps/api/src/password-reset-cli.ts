// The way back for an owner who forgot their password (ADR-0009 Amendment 1, docs/runbooks/owner-setup.md section 9): run
// on the server, where whoever runs it already holds the database. `pnpm --filter @poii/api password:reset` locally,
// `node dist/password-reset-cli.js` in the image, with the API's own environment.
//   (no option)        prints a one-time link, valid for an hour, that opens "Set a new password";
//   --password-stdin   reads the new password from standard input and sets it at once.
// A password is never taken as an argument (arguments show in process lists and shell histories). Both end the earlier
// links; setting the password ends every session of the owner. Audited as made on the server. Better Auth hashes it.
import 'reflect-metadata';
import { fileURLToPath } from 'node:url';
import { and, eq, isNull } from 'drizzle-orm';
import { BetterAuthIdentity, SYNTHETIC_OWNER_EMAIL } from './adapters/better-auth.identity.js';
import { makeResetLink, PASSWORD_RESET_MINUTES, passwordResetPath, setPasswordOnServer } from './auth/password-reset.js';
import { config, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './config.js';
import { createDb, type Db } from './db/client.js';
import { authUser, workspaceMember } from './db/schema/index.js';

export const USAGE = 'Usage: password-reset-cli.js [--password-stdin]\n'
  + '  without an option, prints a one-time link for the owner; with --password-stdin, reads the new password from standard input';

async function readAll(input: NodeJS.ReadableStream & { isTTY?: boolean }): Promise<string> {
  if (input.isTTY) throw new Error('--password-stdin reads the password from a pipe, not from the keyboard (docs/runbooks/owner-setup.md section 9)');
  let text = '';
  input.setEncoding('utf8');
  for await (const chunk of input) {
    text += String(chunk);
    if (text.length > MAX_PASSWORD_LENGTH + 2) break;
  }
  return text.replace(/\r?\n$/, '');
}

/** The owner's sign-in user and workspace: the user the bootstrap made (the synthetic owner email). */
async function owner(db: Db): Promise<{ actorId: string; workspaceId: string }> {
  const row = (await db.orm.select({ actorId: workspaceMember.actorId, workspaceId: workspaceMember.workspaceId }).from(authUser)
    .innerJoin(workspaceMember, eq(workspaceMember.actorId, authUser.actorId))
    .where(and(eq(authUser.email, SYNTHETIC_OWNER_EMAIL), eq(workspaceMember.role, 'owner'), isNull(workspaceMember.removedAt))).limit(1))[0];
  if (!row) throw new Error('This POII has no owner with a password yet. Set POII_OWNER_BOOTSTRAP_PASSWORD and start the API once');
  return row;
}

export interface CliIo {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  out: (line: string) => void;
}

export async function main(args: string[], env: NodeJS.ProcessEnv = process.env, io: CliIo = { stdin: process.stdin, out: line => console.log(line) }): Promise<void> {
  const fromStdin = args.length === 1 && args[0] === '--password-stdin';
  // Never repeats what was typed: it may be a password.
  if (args.length > 0 && !fromStdin) throw new Error(`Unknown arguments; a password is never given as one.\n${USAGE}`);
  const settings = config(env);
  if (settings.identityAdapter !== 'local-signin') throw new Error('This POII has no passwords (POII_IDENTITY_ADAPTER is not local-signin)');
  const password = fromStdin ? await readAll(io.stdin) : null;
  if (password !== null && (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH)) {
    throw new Error(`The password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters; nothing was changed`);
  }
  const db = createDb(settings.databaseUrl, 2);
  try {
    const { actorId, workspaceId } = await owner(db);
    if (password !== null) {
      const identity = new BetterAuthIdentity(db, settings, { log: () => undefined });
      await setPasswordOnServer(db, { actorId, workspaceId, hash: await identity.hashPassword(password) });
      io.out('The owner\'s password is set and every session of theirs is ended. Sign in with the new password.');
      return;
    }
    const link = await db.orm.transaction(tx => makeResetLink(tx, { workspaceId, actorId, madeByActorId: null }));
    io.out(`Open this link within ${PASSWORD_RESET_MINUTES} minutes to set a new password. It works once and is not shown again:`);
    io.out(new URL(passwordResetPath(link.secret), settings.webBaseUrl).href);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    // A failed query's message carries its values: name it by its class only.
    const query = !!error && typeof error === 'object' && 'query' in error;
    console.error(query || !(error instanceof Error) ? 'The database refused the change; nothing was changed' : error.message);
    process.exitCode = 1;
  }
}
