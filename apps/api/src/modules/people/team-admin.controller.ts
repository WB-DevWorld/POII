import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { SetMemberRoleRequest, TeamQuery, type EndSessionsResponse, type SetMemberRoleResponse, type TeamResponse } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { TeamAdminService } from './team-admin.service.js';

/** The Team admin page's one call (ADR-0016 Amendment 1, part B). */
@Controller('v1/team')
export class TeamController {
  constructor(@Inject(TeamAdminService) private readonly team: TeamAdminService) {}

  @Get()
  overview(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<TeamResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    return this.team.overview(ctx, parse(TeamQuery, query));
  }
}

/** Changing a person's role and ending their sign-ins (ADR-0016 Amendment 1, part B). An admin's need `manage_admins`. */
@Controller('v1/people')
export class MemberRolesController {
  constructor(@Inject(TeamAdminService) private readonly team: TeamAdminService) {}

  @Put(':actorId/role')
  async setRole(@Ctx() ctx: RequestContext, @Param('actorId') actorId: string, @Body() body: unknown): Promise<SetMemberRoleResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    return this.team.setRole(ctx, parseId(actorId), parse(SetMemberRoleRequest, body).role);
  }

  @Post(':actorId/sign-out')
  @HttpCode(200)
  async signOut(@Ctx() ctx: RequestContext, @Param('actorId') actorId: string): Promise<EndSessionsResponse> {
    requireCapability(ctx.actor, 'manage_roles');
    return this.team.endSessions(ctx, parseId(actorId));
  }
}
