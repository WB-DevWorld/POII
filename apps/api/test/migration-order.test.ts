// The migration runner (apps/api/src/migrate.ts, the only one staging and production run: compose.dokploy.yaml's
// `migrate` service is `node dist/migrate.js`) applies every .sql file it has not applied, by name. It does not use
// drizzle-orm's migrator, which skips a migration dated before the newest applied one. So a branch whose migration
// is numbered lower than one already applied, merged later, still gets its tables (2026-12-23, before the release-one
// feature branches with migrations merge). Also: an applied file that changed is refused. Nothing is mocked.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import pg from 'pg';
import { runMigrations } from '../src/migrate.js';
import { nonce, skipIntegration, TEST_DATABASE_URL } from './helpers.js';

describe('migration order (integration)', { skip: skipIntegration }, () => {
  test('a lower-numbered migration that arrives after higher ones are applied is still applied; a changed one is refused', async () => {
    const name = `poii_test_${nonce().replace(/[^a-z0-9]/g, '')}order`;
    const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    const drizzleDir = fileURLToPath(new URL('../drizzle/', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'poii-test-migrations-'));
    const db = new pg.Client({ connectionString: url.toString() });
    try {
      const files = readdirSync(drizzleDir).filter(f => f.endsWith('.sql'));
      for (const file of files) copyFileSync(join(drizzleDir, file), join(dir, file));
      assert.equal((await runMigrations(url.toString(), dir, () => undefined)).applied, files.length);

      // A branch made its migration as 0005_… while later ones merged first.
      writeFileSync(join(dir, '0005_late_branch.sql'), 'CREATE TABLE late_branch (id int PRIMARY KEY);');
      const lines: string[] = [];
      assert.deepEqual(await runMigrations(url.toString(), dir, line => lines.push(line)), { applied: 1, total: files.length + 1 });
      assert.deepEqual(lines, ['applied 0005_late_branch.sql', `1 migration(s) applied, ${files.length} already present`]);
      await db.connect();
      assert.equal((await db.query(`SELECT to_regclass('late_branch') AS t`)).rows[0].t, 'late_branch');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM poii_migrations')).rows[0].n, files.length + 1);
      assert.equal((await runMigrations(url.toString(), dir, () => undefined)).applied, 0, 'run again: nothing');

      // An applied migration that changed afterwards is refused, not run again.
      writeFileSync(join(dir, '0005_late_branch.sql'), 'CREATE TABLE late_branch (id bigint PRIMARY KEY);');
      await assert.rejects(runMigrations(url.toString(), dir, () => undefined), /0005_late_branch.sql was applied with a different content hash/);
    } finally {
      await db.end().catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
      const dropper = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await dropper.connect();
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await dropper.end();
    }
  });
});
