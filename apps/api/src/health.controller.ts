import { Controller, Get, Inject, Res } from '@nestjs/common';
import { readdirSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { resolve } from 'node:path';
import { desc } from 'drizzle-orm';
type Response = { setHeader(name: string, value: string): unknown; status(code: number): Response; json(body: unknown): unknown };
import type { Settings } from './config.js';
import type { Db } from './db/client.js';
import { opsBackupRun } from './db/schema/index.js';
import { DeletionsList } from './ops/deletions-list.js';
import { buildInfo, type BuildInfo } from './ops/ops-config.js';

const migrationName = (file: string) => file.replace(/\.sql$/, '');

/** The block counts `fs.statfs` reports (sizes in blocks of `bsize` bytes). */
export interface DiskBlocks {
  bsize: number;
  blocks: number;
  bfree: number;
  bavail: number;
}

/**
 * How full a filesystem is, counted as `df` counts it: blocks in use over blocks in use plus blocks an unprivileged
 * process may still write. Blocks reserved for root count as neither, because the API does not run as root.
 * Null when the counts cannot describe a filesystem (nothing in use and nothing available).
 */
export function diskUsedPercent(stats: DiskBlocks): number | null {
  const used = stats.blocks - stats.bfree;
  const capacity = used + stats.bavail;
  if (!Number.isFinite(capacity) || capacity <= 0 || used < 0) return null;
  return (used / capacity) * 100;
}

/** `low` at or above the threshold. */
export const diskStatus = (usedPercent: number, alertPercent: number): 'ok' | 'low' => (usedPercent >= alertPercent ? 'low' : 'ok');

@Controller('health')
export class HealthController {
  private readonly build: BuildInfo = buildInfo();

  constructor(
    @Inject('SETTINGS') private readonly settings: Settings,
    @Inject('DB') private readonly db: Db,
    @Inject(DeletionsList) private readonly deletionsList: DeletionsList,
  ) {}

  /** no-store like every other answer here: /health is public, and behind the Cloudflare proxy nothing of it is cached. */
  @Get('live')
  live(@Res() res: Response) {
    res.setHeader('cache-control', 'no-store');
    res.json({ status: 'ok', version: this.settings.version });
  }

  @Get('ready')
  async ready(@Res() res: Response) {
    res.setHeader('cache-control', 'no-store');
    try {
      await this.db.pool.query('SELECT 1');
      res.json({ status: 'ready', version: this.settings.version, aiEnabled: this.settings.aiEnabled });
    } catch {
      res.status(503).json({ status: 'unavailable', version: this.settings.version });
    }
  }

  /**
   * Free space where originals are stored, for an external uptime monitor: 200 `ok` while the filesystem holding
   * POII_STORAGE_LOCAL_DIR is less full than POII_DISK_ALERT_PERCENT (default 75), 503 `low` at or above it, and
   * 503 `low` when the free space cannot be read. The public body never carries numbers or paths; the log does.
   * Readiness never looks at it: a full disk should alert, not take the instance out of service.
   */
  @Get('disk')
  async disk(@Res() res: Response) {
    res.setHeader('cache-control', 'no-store');
    const path = resolve(this.settings.storageLocalDir);
    const alertPercent = this.settings.diskAlertPercent;
    let stats: DiskBlocks;
    try {
      stats = await statfs(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error));
      console.error(JSON.stringify({ event: 'health.disk_unreadable', path, code }));
      res.status(503).json({ status: 'low' });
      return;
    }
    const usedPercent = diskUsedPercent(stats);
    if (usedPercent === null) {
      console.error(JSON.stringify({ event: 'health.disk_unreadable', path, code: 'no_blocks', blocks: stats.blocks, bavail: stats.bavail }));
      res.status(503).json({ status: 'low' });
      return;
    }
    const status = diskStatus(usedPercent, alertPercent);
    if (status === 'low') {
      console.warn(JSON.stringify({
        event: 'health.disk_low',
        path,
        usedPercent: Math.round(usedPercent * 10) / 10,
        alertPercent,
        availableBytes: stats.bavail * stats.bsize,
        totalBytes: stats.blocks * stats.bsize,
      }));
      res.status(503).json({ status });
      return;
    }
    res.json({ status });
  }

  /**
   * What is running: the commit, build time, Node version, the newest applied and newest shipped migration, and the
   * last backup run. Informational only: every part degrades to null, and readiness never looks at any of it.
   */
  @Get('version')
  async version(@Res() res: Response) {
    res.setHeader('cache-control', 'no-store');
    res.json({
      version: this.settings.version,
      builtAt: this.build.builtAt,
      node: process.version,
      migrations: { applied: await this.appliedMigration(), latest: this.latestMigration() },
      backup: await this.lastBackup(),
      // AccessLobby sign-in: off (not set), on, or refused with the reason (the setting's name, never its value).
      accesslobby: this.settings.accesslobby ? 'on' : this.settings.accesslobbyRefused ? { refused: this.settings.accesslobbyRefused } : 'off',
      // The list of deletions beside the backups (docs/runbooks/deletions-list.md): off, on or failing.
      deletionsList: this.deletionsList.state,
    });
  }

  private latestMigration(): string | null {
    try {
      const files = readdirSync(this.build.migrationsDir).filter(name => name.endsWith('.sql')).sort();
      return files.length ? migrationName(files[files.length - 1]!) : null;
    } catch {
      return null;
    }
  }

  private async appliedMigration(): Promise<string | null> {
    try {
      const row = (await this.db.pool.query<{ name: string }>('SELECT name FROM poii_migrations ORDER BY name DESC LIMIT 1')).rows[0];
      return row ? migrationName(row.name) : null;
    } catch {
      return null;
    }
  }

  private async lastBackup(): Promise<{ lastRunAt: string; lastTarget: string; lastStatus: string } | null> {
    try {
      const row = (await this.db.orm.select().from(opsBackupRun).orderBy(desc(opsBackupRun.startedAt), desc(opsBackupRun.id)).limit(1))[0];
      return row ? { lastRunAt: row.startedAt.toISOString(), lastTarget: row.target, lastStatus: row.status } : null;
    } catch {
      return null;
    }
  }
}
