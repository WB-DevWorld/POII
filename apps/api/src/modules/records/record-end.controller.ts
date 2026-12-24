// When a record stopped being true, and until when it is meant to be. Registered only while POII_RECORD_END_ENABLED=true
// (app.module.ts); otherwise the route does not exist (404).
import { Body, Controller, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { type RecordDetail, SetRecordEndRequest } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { RecordsService } from './records.service.js';

@Controller('v1/records')
export class RecordEndController {
  constructor(@Inject(RecordsService) private readonly records: RecordsService) {}

  @Post(':id/end')
  @HttpCode(200)
  end(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<RecordDetail> {
    requireCapability(ctx.actor, 'propose');
    return this.records.setEnd(ctx, parseId(id), parse(SetRecordEndRequest, body));
  }
}
