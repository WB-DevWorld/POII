import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Res, StreamableFile } from '@nestjs/common';
import { RestoreRequest, type BackupDocument, type BackupView, type JobView, type RestoreResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { LongDatabaseWork } from '../../common/long-database-work.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { BackupJobs } from './backup-jobs.js';
import { BackupService } from './backup.service.js';

@Controller('v1')
export class BackupController {
  constructor(
    @Inject(BackupService) private readonly backupService: BackupService,
    @Inject(BackupJobs) private readonly jobs: BackupJobs,
  ) {}

  /** poii.backup v1, built in memory and returned in the reply (kept for compatibility; prefer POST /v1/backups). */
  @Post('backup')
  @LongDatabaseWork()
  @HttpCode(200)
  backup(@Ctx() ctx: RequestContext): Promise<BackupDocument> {
    requireCapability(ctx.actor, 'backup');
    return this.backupService.backup(ctx);
  }

  /** 202: starts the `backup.create` job, which writes a poii.backup v2 file; watch it at /v1/jobs/:id. */
  @Post('backups')
  @HttpCode(202)
  startBackup(@Ctx() ctx: RequestContext): Promise<JobView> {
    requireCapability(ctx.actor, 'backup');
    return this.jobs.startBackup(ctx);
  }

  @Get('backups')
  list(@Ctx() ctx: RequestContext): Promise<BackupView[]> {
    requireCapability(ctx.actor, 'backup');
    return this.backupService.list(ctx);
  }

  /** The backup file, streamed: `application/gzip` for v2, JSON for v1. */
  @Get('backups/:id/download')
  async download(@Ctx() ctx: RequestContext, @Param('id') id: string, @Res({ passthrough: true }) res: PoiiResponse): Promise<StreamableFile> {
    requireCapability(ctx.actor, 'backup');
    const file = await this.backupService.download(ctx, parseId(id));
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    return new StreamableFile(file.stream, {
      type: file.contentType,
      disposition: `attachment; filename="${file.fileName}"`,
      ...(file.byteLength !== null ? { length: file.byteLength } : {}),
    });
  }

  /** Removes a backup's file from this install's storage; the record that it was made stays. A person with authority. */
  @Delete('backups/:id/file')
  @HttpCode(204)
  async removeFile(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    await this.backupService.removeFile(ctx, parseId(id));
  }

  /**
   * `{ backup }`: a v1 document in the body, restored now (200). `{ uploadId }`: a completed upload of a backup file of
   * any size, restored by the `backup.restore` job (202).
   */
  @Post('restore')
  @LongDatabaseWork()
  @HttpCode(200)
  async restore(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<RestoreResponse | JobView> {
    requireCapability(ctx.actor, 'restore');
    const request = parse(RestoreRequest, body);
    if ('uploadId' in request) {
      res.status(202);
      return this.jobs.startRestore(ctx, request.uploadId);
    }
    return this.backupService.restore(ctx, request.backup);
  }
}
