// "Do your AI tools know?" (ADR-0015 §3, the decision page). Read-only; see known-by.service.ts.
import { Controller, Get, Inject, Param } from '@nestjs/common';
import type { RecordKnownBy } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { KnownByService } from './known-by.service.js';

@Controller('v1/records')
export class KnownByController {
  constructor(@Inject(KnownByService) private readonly service: KnownByService) {}

  /** What the newest files for coding agents, packs for AI and live tokens tell AI tools about this record. */
  @Get(':id/known-by')
  knownBy(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<RecordKnownBy> {
    requireCapability(ctx.actor, 'read');
    return this.service.knownBy(ctx, parseId(id));
  }
}
