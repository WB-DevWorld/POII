import { Body, Controller, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { AddFileRevisionRequest, BringInFileRequest, type FileJobAccepted } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { FilesService } from './files.service.js';

/**
 * ADR-0025 §9: files that are not text, brought in from a completed upload (ADR-0017). Each answers 202 with the job
 * that recognises the file by its content, keeps its original and reads it (`GET /v1/jobs/:id`; its `result` is a
 * FileBroughtIn). `413 file_too_large` past the largest file kept as a source; a kind POII refuses fails the job with
 * `file_kind_refused`. The original is downloaded at `GET /v1/sources/:id/original`.
 */
@Controller('v1/sources')
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  /** A new source from a file. */
  @Post('files')
  @HttpCode(202)
  bringIn(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'propose');
    return this.files.bringIn(ctx, parse(BringInFileRequest, body));
  }

  /** A new version of a file (other bytes) as a new revision of a source that is a file; evidence is re-anchored. */
  @Post(':id/files')
  @HttpCode(202)
  addRevision(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<FileJobAccepted> {
    requireCapability(ctx.actor, 'propose');
    return this.files.addRevision(ctx, parseId(id), parse(AddFileRevisionRequest, body));
  }
}
