import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient, type PoolConfig } from 'pg';
import { inLongDatabaseWork } from './long-work.js';
import * as schema from './schema/index.js';

export type Db = {
  pool: Pool;
  /** The connections without limits, for long work (long-work.ts). Only on a Db created with limits. */
  longWorkPool?: Pool;
  orm: NodePgDatabase<typeof schema>;
  close: () => Promise<void>;
};

/** How long PostgreSQL lets request work run, in milliseconds; 0 turns a limit off. Settings.dbLimits. */
export interface DbLimits {
  /** One statement (statement_timeout). */
  statementMs: number;
  /** Waiting for one lock, an advisory lock included (lock_timeout). */
  lockMs: number;
  /** A transaction left open with nothing running (idle_in_transaction_session_timeout); the connection is closed. */
  idleTransactionMs: number;
}

/**
 * How long a query waits for a connection: a new one to Postgres, or a free one when all `max` are busy.
 * pg's default is to wait for ever, which turns an unreachable database into requests that never answer.
 */
export const DB_CONNECTION_TIMEOUT_MS = 10_000;

const IDLE_TRANSACTION_ENDED = '25P03';

/**
 * The limits as pg connection settings. One the connection string already sets wins: pg itself lets a URL parameter
 * (`?statement_timeout=…`) win, and one given in `options` (or PGOPTIONS) is left out here, because PostgreSQL would
 * otherwise let the separate setting win.
 */
export function limitSettings(connectionString: string, limits: DbLimits, env: NodeJS.ProcessEnv = process.env): PoolConfig {
  let options: string | null = null;
  try {
    options = new URL(connectionString).searchParams.get('options');
  } catch {
    // Not a URL (a socket path): it carries no parameters.
  }
  const given = (options || env.PGOPTIONS || '').replace(/-/g, '_').toLowerCase();
  const settings = {
    statement_timeout: limits.statementMs, lock_timeout: limits.lockMs, idle_in_transaction_session_timeout: limits.idleTransactionMs,
  };
  return Object.fromEntries(Object.entries(settings).filter(([name, ms]) => ms > 0 && !given.includes(name)));
}

/** The request pool: long work asks it for a connection like everything else, and gets one without limits. */
class RequestPool extends Pool {
  constructor(config: PoolConfig, private readonly longWork: Pool) {
    super(config);
  }

  // pool.query and drizzle's transactions both take their connection here.
  override connect(): Promise<PoolClient>;
  override connect(callback: (err: Error | undefined, client: PoolClient | undefined, done: (release?: any) => void) => void): void;
  override connect(callback?: any): any {
    return inLongDatabaseWork() ? this.longWork.connect(callback) : super.connect(callback);
  }
}

/**
 * PostgreSQL closes the connection of a transaction that stayed idle too long, and says why while no query is running.
 * Without a listener that event would end the process; the next query of that transaction would only say that the
 * connection is unusable. It gets PostgreSQL's reason instead. The pool drops the connection when it is released.
 */
function watchConnection(client: PoolClient): void {
  client.on('error', (error: Error & { code?: string }) => {
    if (error.code !== IDLE_TRANSACTION_ENDED) return;
    client.query = (() => Promise.reject(error)) as unknown as PoolClient['query'];
  });
}

/**
 * Without `limits` (the command-line tools: backup, drill, backfill, measurements) queries run as long as they need.
 * With them (the API), request work is limited, and long work uses a second pool of the same size without limits, so
 * neither can take the other's connections. Connections are opened when needed and closed after 10 idle seconds.
 */
export function createDb(connectionString: string, max = 10, limits?: DbLimits): Db {
  // keepAlive lets the operating system notice a connection whose other end is gone.
  const base: PoolConfig = { connectionString, max, connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS, keepAlive: true };
  const watched = <P extends Pool>(pool: P): P => {
    // An idle connection that breaks is dropped by the pool. Without a listener the event would end the process.
    pool.on('error', error => console.error(`[db] idle connection lost: ${error.message}`));
    pool.on('connect', watchConnection);
    return pool;
  };
  if (!limits) {
    const pool = watched(new Pool(base));
    return { pool, orm: drizzle(pool, { schema }), close: () => pool.end() };
  }
  const longWorkPool = watched(new Pool(base));
  const pool = watched(new RequestPool({ ...base, ...limitSettings(connectionString, limits) }, longWorkPool));
  return {
    pool, longWorkPool, orm: drizzle(pool, { schema }),
    close: async () => { await Promise.all([pool.end(), longWorkPool.end()]); },
  };
}
