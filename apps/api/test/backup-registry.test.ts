// The backup registry is complete (ADR-0015 §8): every table that carries a workspace id, or points at a backed-up
// table, is either backed up (BACKUP_TABLES) or deliberately left out with a reason (NOT_BACKED_UP). A new table that
// is in neither fails here, so it cannot silently go missing from backups. Checked against the Drizzle schema (unit)
// and against a freshly migrated database (integration), which also catches a table that only a migration creates.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { is } from 'drizzle-orm';
import { getTableConfig, pgTable, PgTable, text, uuid } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from '../src/db/schema/index.js';
import { BACKUP_TABLES, NOT_BACKED_UP, storedColumns, tableName } from '../src/modules/backup/registry.js';
import { createFreshDatabase, skipIntegration } from './helpers.js';

const backedUp = new Set(BACKUP_TABLES.map(t => t.name));

interface TableShape {
  name: string;
  columns: string[];
  references: string[];
}

function shape(table: PgTable): TableShape {
  const config = getTableConfig(table);
  return {
    name: config.name,
    columns: config.columns.map(c => c.name),
    references: config.foreignKeys.map(fk => getTableConfig(fk.reference().foreignTable).name),
  };
}

/** Tables that must be classified but are not: they carry a workspace id, or point at a backed-up table. */
function unclassified(tables: TableShape[]): string[] {
  return tables
    .filter(t => t.columns.includes('workspace_id') || t.references.some(r => backedUp.has(r)))
    .filter(t => !backedUp.has(t.name) && !(t.name in NOT_BACKED_UP))
    .map(t => t.name)
    .sort();
}

// The schema module also exports enums and relations: read every export as unknown and keep the tables.
const schemaTables = Object.values<unknown>(schema).filter((value): value is PgTable => is(value, PgTable)).map(shape);

describe('backup registry (unit: the Drizzle schema)', () => {
  test('every table with a workspace id, or pointing at a backed-up table, is backed up or deliberately left out', () => {
    assert.deepEqual(unclassified(schemaTables), [], 'add each table to BACKUP_TABLES or NOT_BACKED_UP (apps/api/src/modules/backup/registry.ts)');
    assert.ok(schemaTables.length >= 20, 'the schema was read');
  });

  test('the check fails for a new workspace table that is in neither list', () => {
    const folder = pgTable('folder_for_this_test', { id: uuid('id').primaryKey(), workspaceId: uuid('workspace_id').notNull(), name: text('name') });
    const folderSource = pgTable('folder_entry_for_this_test', { id: uuid('id').primaryKey(), sourceId: uuid('source_id').references(() => schema.source.id) });
    assert.deepEqual(unclassified([...schemaTables, shape(folder), shape(folderSource)]), ['folder_entry_for_this_test', 'folder_for_this_test']);
  });

  test('no table is both backed up and left out; every left-out table says why', () => {
    for (const name of backedUp) assert.equal(name in NOT_BACKED_UP, false, name);
    for (const [name, reason] of Object.entries(NOT_BACKED_UP)) assert.ok(reason.length > 10, `${name} needs a reason`);
    const live = new Set(schemaTables.map(t => t.name));
    for (const name of ['job', 'upload', 'upload_part', 'ops_backup_run', 'idempotency_key', 'owner_token', 'auth_user', 'auth_session', 'auth_account']) {
      assert.ok(live.has(name) && name in NOT_BACKED_UP, `${name} is operational or sign-in data, never backed up`);
    }
    for (const name of ['import_batch', 'import_item', 'source_passage', 'source_identifier']) assert.ok(name in NOT_BACKED_UP, `${name} stays out (staging or derived)`);
  });

  test('restore order: every foreign key of a backed-up table points at the workspace, an earlier table, or itself (linked last)', () => {
    const seen = new Set<string>(['workspace']);
    for (const entry of BACKUP_TABLES) {
      const config = getTableConfig(entry.table);
      assert.equal(config.name, entry.name);
      assert.equal(tableName(entry.table), entry.name);
      const columns = storedColumns(entry.table);
      if (entry.keyColumns) {
        // Pages are read in the order of the table's own key: its primary key columns, exactly (a composite key, or
        // one column that is the primary key itself, like chat.source_id).
        const primary = config.primaryKeys[0]?.columns.map(c => c.name) ?? config.columns.filter(c => c.primary).map(c => c.name);
        assert.deepEqual(entry.keyColumns.map(k => columns[k]?.name), primary, `${entry.name}: keyColumns are its primary key`);
        assert.ok(!entry.rowBytes, `${entry.name}: large rows are read by id`);
      } else {
        assert.ok(columns.id && config.columns.find(c => c.name === 'id')?.primary, `${entry.name} has an id primary key (pages are read by id)`);
      }
      assert.equal('workspaceId' in columns, entry.hasWorkspaceId, `${entry.name}: hasWorkspaceId matches its columns`);
      for (const fk of config.foreignKeys) {
        const reference = fk.reference();
        const target = getTableConfig(reference.foreignTable).name;
        if (target === entry.name) {
          const column = reference.columns[0]!.name;
          const linked = (entry.selfReferences ?? []).map(key => columns[key]?.name);
          assert.ok(linked.includes(column), `${entry.name}.${column} is linked after every row exists`);
        } else {
          assert.ok(seen.has(target), `${entry.name} points at ${target}, which must come earlier`);
        }
      }
      seen.add(entry.name);
    }
  });

  test('everything v1 carried is carried, under the same count names', () => {
    const v1 = BACKUP_TABLES.map(t => t.v1Key).filter(Boolean).sort();
    assert.deepEqual(v1, ['actors', 'approvals', 'auditEvents', 'evidence', 'exportRuns', 'records', 'sourceArrivals', 'sources', 'revisions', 'tombstones', 'versions'].sort());
    assert.equal(BACKUP_TABLES.find(t => t.name === 'source_revision')?.originalKey, 'storageKey');
    assert.ok(!('searchVector' in storedColumns(schema.sourceRevision)), 'generated columns are rebuilt, not carried');
  });
});

describe('backup registry (integration: a freshly migrated database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let client: pg.Client;

  before(async () => {
    db = await createFreshDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
  });

  after(async () => {
    await client?.end();
    await db?.drop();
  });

  test('every table the migrations create is classified when it carries a workspace id or points at a backed-up table', async () => {
    const columns = await client.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
    );
    const references = await client.query<{ table_name: string; foreign_table: string }>(`
      SELECT tc.table_name, ccu.table_name AS foreign_table
      FROM information_schema.table_constraints tc
      JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public'`);
    const tables = new Map<string, TableShape>();
    const of = (name: string) => tables.get(name) ?? tables.set(name, { name, columns: [], references: [] }).get(name)!;
    for (const row of columns.rows) of(row.table_name).columns.push(row.column_name);
    for (const row of references.rows) of(row.table_name).references.push(row.foreign_table);
    tables.delete('__drizzle_migrations');
    assert.deepEqual(unclassified([...tables.values()]), []);
    for (const entry of BACKUP_TABLES) {
      const live = tables.get(entry.name);
      assert.ok(live, `${entry.name} exists in the migrated database`);
      for (const column of Object.values(storedColumns(entry.table))) assert.ok(live.columns.includes(column.name), `${entry.name}.${column.name} exists`);
    }
  });
});
