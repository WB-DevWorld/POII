// Work that may keep the database busy for longer than a page may wait: background jobs, a whole-workspace backup or
// restore, a conversation import, applying a rule to everything it matches. Inside `longDatabaseWork` every query and
// transaction of a Db created with limits takes its connection from the pool without limits (client.ts); everything
// else in the same process keeps the request limits (POII_DB_*). Without limits (command-line tools) it changes nothing.
import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<true>();

/** Runs `work`, and everything it awaits or starts, without the request limits. */
export function longDatabaseWork<T>(work: () => T): T {
  return scope.run(true, work);
}

export const inLongDatabaseWork = (): boolean => scope.getStore() === true;
