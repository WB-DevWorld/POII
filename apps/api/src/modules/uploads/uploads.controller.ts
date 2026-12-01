import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { CreateUploadRequest, type UploadView } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { badRequest } from '../../common/errors.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { UploadsService } from './uploads.service.js';

/**
 * ADR-0017: resumable uploads. POST announces the file; PUT sends each part as `application/octet-stream`
 * (parts may arrive in any order and may be sent again); GET says which parts arrived; POST …/complete starts the
 * job that puts the file together (watch it at /v1/jobs/:id).
 */
@Controller('v1/uploads')
export class UploadsController {
  constructor(@Inject(UploadsService) private readonly uploads: UploadsService) {}

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.uploads.create(ctx, parse(CreateUploadRequest, body));
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.uploads.get(ctx, parseId(id));
  }

  @Put(':id/parts/:index')
  putPart(@Ctx() ctx: RequestContext, @Param('id') id: string, @Param('index') index: string, @Body() body: unknown): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    if (!Buffer.isBuffer(body)) throw badRequest('part_not_binary', 'Send a part as the request body with Content-Type: application/octet-stream');
    if (!/^\d{1,7}$/.test(index)) throw badRequest('part_out_of_range', 'A part index is a whole number from 0');
    return this.uploads.putPart(ctx, parseId(id), Number(index), body);
  }

  @Post(':id/complete')
  @HttpCode(202)
  complete(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.uploads.complete(ctx, parseId(id));
  }

  @Delete(':id')
  cancel(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<UploadView> {
    requireCapability(ctx.actor, 'propose');
    return this.uploads.cancel(ctx, parseId(id));
  }
}
