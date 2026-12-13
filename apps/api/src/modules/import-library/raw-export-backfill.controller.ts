// ADR-0023 §8: starting the backfill of raw exports for conversations imported before they were kept.
import { Controller, HttpCode, Inject, Post } from '@nestjs/common';
import type { RawExportBackfillResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { RawExportBackfillService } from './raw-export-backfill.service.js';

@Controller('v1/raw-exports')
export class RawExportBackfillController {
  constructor(@Inject(RawExportBackfillService) private readonly backfill: RawExportBackfillService) {}

  /**
   * 202: starts the `raw_export.backfill` job (follow it at `GET /v1/jobs/:id`). It reads the asker's kept uploads again
   * (every upload of the workspace for a person with authority) and keeps the raw export of each conversation already
   * imported from them. Safe to start again: what is held is passed over.
   */
  @Post('backfill')
  @HttpCode(202)
  start(@Ctx() ctx: RequestContext): Promise<RawExportBackfillResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.backfill.start(ctx);
  }
}
