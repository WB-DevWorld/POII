// A backup never reads as a good one when the database is newer than this version of POII (after a rollback).
//
// A backup copies only the tables and columns this version knows (registry.ts). On a database that a newer version
// migrated, that leaves out the newer tables and the newer columns of tables it knows, and the file may restore in
// neither version. So the backup is refused before anything is written: no file, no export run, no audit event, and
// the scheduled run is marked failed. Status pages and the alerts then show no new good backup, `latest.json` keeps
// pointing at the last good one, and retention prunes nothing, so no older good backup is pushed out.
import { readdirSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { conflict, type AppError } from '../../common/errors.js';
import type { Exec } from '../../db/types.js';
import { buildInfo } from '../../ops/ops-config.js';
import { BACKUP_TABLES, NOT_BACKED_UP } from './registry.js';

/** At most this many names of each kind go into the message; the details carry them all. */
const NAMES_SHOWN = 20;

export interface NewerDatabase {
  /** Applied migrations (poii_migrations) that this version does not ship. */
  migrations: string[];
  /** Tables neither backed up nor left out on purpose (NOT_BACKED_UP). */
  tables: string[];
  /** `table.column` of backed-up tables that this version's schema does not have. */
  columns: string[];
}

/** The migration files this version ships, without `.sql`; null when they cannot be read. */
export function shippedMigrations(dir = buildInfo().migrationsDir): Set<string> | null {
  try {
    return new Set(readdirSync(dir).filter(name => name.endsWith('.sql')).map(name => name.replace(/\.sql$/, '')));
  } catch {
    return null;
  }
}

/**
 * What in this database this version does not know. Read in the backup's own transaction, so it matches the snapshot
 * the backup would be made from. When the shipped migrations cannot be read, only tables and columns are compared.
 */
export async function newerDatabase(exec: Exec, shipped: Set<string> | null = shippedMigrations()): Promise<NewerDatabase> {
  const [migrations, tables, columns] = await Promise.all([
    shipped ? exec.execute<{ name: string }>(sql`SELECT name FROM poii_migrations ORDER BY name`) : null,
    exec.execute<{ name: string }>(sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename`),
    exec.execute<{ table: string; column: string }>(sql`
      SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
      WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`),
  ]);
  const known = new Map(BACKUP_TABLES.map(t => [t.name, new Set(getTableConfig(t.table).columns.map(c => c.name))]));
  return {
    migrations: shipped ? migrations!.rows.map(r => r.name.replace(/\.sql$/, '')).filter(name => !shipped.has(name)) : [],
    tables: tables.rows.map(r => r.name).filter(name => !known.has(name) && !(name in NOT_BACKED_UP)),
    columns: columns.rows.filter(r => known.has(r.table) && !known.get(r.table)!.has(r.column)).map(r => `${r.table}.${r.column}`),
  };
}

export const isNewer = (found: NewerDatabase) => found.migrations.length + found.tables.length + found.columns.length > 0;

const list = (names: string[]) => names.slice(0, NAMES_SHOWN).join(', ') + (names.length > NAMES_SHOWN ? ` and ${names.length - NAMES_SHOWN} more` : '');

/** What the operator reads: what was found, that no backup was made, and what to do. */
export function newerDatabaseMessage(found: NewerDatabase): string {
  const parts = [
    found.migrations.length ? `migrations ${list(found.migrations)}` : null,
    found.tables.length ? `tables ${list(found.tables)}` : null,
    found.columns.length ? `columns ${list(found.columns)}` : null,
  ].filter(Boolean);
  return `No backup was made: this database was changed by a newer version of POII (${parts.join('; ')}), `
    + 'so a backup made by this version would leave data out. Keep the last backup made by the newer version. '
    + 'Until you update POII again, take a full PostgreSQL dump (pg_dump) and a copy of the storage volume. '
    + 'After updating, make a new backup.';
}

/** Throws when the database is newer than this version (409 database_newer; a job fails with that code). */
export async function refuseNewerDatabase(exec: Exec, shipped?: Set<string> | null): Promise<void> {
  const found = await newerDatabase(exec, shipped);
  if (isNewer(found)) throw conflict('database_newer', newerDatabaseMessage(found), found) as AppError;
}
