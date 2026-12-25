// Turns the second step of password sign-in off for one person who lost both their authenticator app and their recovery
// codes (ADR-0009 Amendment 2; docs/runbooks/second-step-lost.md). Only whoever can run a command in the API's container
// can do this: no web page or API route does it. The password stays as it is; every session of the person ends, and so
// does a sign-in waiting for its code. Audited without an actor, because a command, not a signed-in person, did it.
//
//   node dist/ops/sign-in-second-step-off.js --login <login>      in the image
//   pnpm --filter @poii/api second-step:off --login <login>       from a checkout
//
// Needs DATABASE_URL. Prints one JSON line; never a key, a code or a password.
import { and, asc, eq, like } from 'drizzle-orm';
import { fileURLToPath } from 'node:url';
import { newId } from '../common/util.js';
import { createDb, type Db } from '../db/client.js';
import { actor, auditEvent, authSession, authTwoFactor, authUser, authVerification, workspace } from '../db/schema/index.js';

export type SecondStepOff = { login: string; result: 'turned_off' | 'already_off'; sessionsEnded: number };

export async function turnSecondStepOff(db: Db, login: string): Promise<SecondStepOff> {
  const username = login.trim().toLowerCase();
  return db.orm.transaction(async tx => {
    const user = (await tx.select().from(authUser).where(eq(authUser.username, username)).limit(1).for('update'))[0];
    if (!user) throw new Error('No person signs in with this login');
    // A key that was made but never confirmed goes too; on its own it asked for nothing.
    await tx.delete(authTwoFactor).where(eq(authTwoFactor.userId, user.id));
    if (!user.twoFactorEnabled) return { login: username, result: 'already_off' as const, sessionsEnded: 0 };
    await tx.update(authUser).set({ twoFactorEnabled: false }).where(eq(authUser.id, user.id));
    await tx.delete(authVerification).where(and(like(authVerification.identifier, '2fa-%'), eq(authVerification.value, user.id)));
    const sessions = await tx.delete(authSession).where(eq(authSession.userId, user.id)).returning({ id: authSession.id });
    const person = user.actorId ? (await tx.select().from(actor).where(eq(actor.id, user.actorId)).limit(1))[0] : undefined;
    // A person whose actor a restore removed is audited in the install's workspace.
    const workspaceId = person?.workspaceId ?? (await tx.select({ id: workspace.id }).from(workspace).orderBy(asc(workspace.createdAt)).limit(1))[0]?.id;
    if (!workspaceId) throw new Error('This database has no workspace to record the change in');
    await tx.insert(auditEvent).values({
      id: newId(), workspaceId, actorId: null, action: 'auth.second_step_turned_off', targetType: 'actor', targetId: person?.id ?? null,
      details: { by: 'server_command', sessionsEnded: sessions.length },
    });
    return { login: username, result: 'turned_off' as const, sessionsEnded: sessions.length };
  });
}

export async function main(
  env: NodeJS.ProcessEnv = process.env, args: string[] = process.argv.slice(2),
  log = (event: Record<string, unknown>) => console.info(JSON.stringify(event)),
): Promise<SecondStepOff> {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Missing DATABASE_URL');
  const login = args.length === 2 && args[0] === '--login' ? args[1]!.trim() : '';
  if (!login) throw new Error('Usage: sign-in-second-step-off --login <login>');
  const db = createDb(databaseUrl, 1);
  try {
    const done = await turnSecondStepOff(db, login);
    log({ event: 'identity.second_step_off', ...done });
    return done;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main();
  } catch (error) {
    console.error(JSON.stringify({ event: 'identity.second_step_off_failed', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
