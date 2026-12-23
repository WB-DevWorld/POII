import { Controller, Get, Inject, Query, Res, StreamableFile } from '@nestjs/common';
import { AuditExportQuery, AuditListQuery, type AuditListResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { AuditService } from './audit-log.service.js';

/** The audit log (ADR-0016 §4): read in pages, or exported as a file. `view_audit`; never a token or an assistant. */
@Controller('v1/audit')
export class AuditController {
  constructor(@Inject(AuditService) private readonly auditLog: AuditService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<AuditListResponse> {
    requireCapability(ctx.actor, 'view_audit');
    return this.auditLog.list(ctx, parse(AuditListQuery, query));
  }

  /** The whole range as CSV or JSON Lines, streamed. The export is itself audited, before its first byte is sent. */
  @Get('export')
  async export(@Ctx() ctx: RequestContext, @Query() query: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<StreamableFile> {
    requireCapability(ctx.actor, 'view_audit');
    const file = await this.auditLog.export(ctx, parse(AuditExportQuery, query));
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    return new StreamableFile(file.stream, { type: file.contentType, disposition: `attachment; filename="${file.fileName}"` });
  }
}
