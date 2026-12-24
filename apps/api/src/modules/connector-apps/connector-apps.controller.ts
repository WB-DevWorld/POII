// ADR-0027 work apps: routes registered only while POII_WORK_APPS_ENABLED=true and its key is right (app.module.ts); otherwise
// each answers 404. docs/api.md, "Work apps (ADR-0027)". No reply ever holds a key.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { CreateWorkAppRequest, UpdateWorkAppRequest, type WorkAppsResponse, type WorkAppView } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { ConnectorAppsService } from './connector-apps.service.js';

@Controller('v1/connector-apps')
export class ConnectorAppsController {
  constructor(@Inject(ConnectorAppsService) private readonly apps: ConnectorAppsService) {}

  @Get()
  list(@Ctx() ctx: RequestContext): Promise<WorkAppsResponse> {
    return this.apps.list(ctx);
  }

  /** Signs in to the app and checks every place before anything is stored. */
  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<WorkAppView> {
    requireCapability(ctx.actor, 'manage_work_apps'); // before the body is read: anyone else gets 403, never a 400
    return this.apps.create(ctx, parse(CreateWorkAppRequest, body));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<WorkAppView> {
    requireCapability(ctx.actor, 'manage_work_apps');
    return this.apps.update(ctx, parseId(id), parse(UpdateWorkAppRequest, body));
  }

  /** Reads now, as a background job; answers the connection with the job's id. */
  @Post(':id/read')
  @HttpCode(202)
  read(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<WorkAppView> {
    return this.apps.readNow(ctx, parseId(id));
  }

  /** Forgets the connection and its key. The sources it brought in stay. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.apps.remove(ctx, parseId(id));
  }
}
