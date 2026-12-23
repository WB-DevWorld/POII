// Files and folders (ADR-0015 §5): projects, folders, filing, browsing and a person's settings.
import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res } from '@nestjs/common';
import {
  AI_CONTEXT_HEADER, BrowseQuery, CreateFolderRequest, ListFilingsQuery, ListFoldersQuery, CreateProjectRequest, FilingRequest, RecentQuery, UnfilingRequest, UpdateFolderRequest,
  UpdatePersonSettings, UpdateProjectRequest, VisitRequest, WITHHELD_HEADER,
  type BrowseResponse, type FolderListResponse, type FolderView, type PersonSettings, type ProjectView, type RecentResponse, type SourceFiling, type VisitResponse,
} from '@poii/contracts';
import { z } from 'zod';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { OrganiseService } from './organise.service.js';

const ListProjectsQuery = z.object({ archived: z.enum(['true', 'false']).default('false') });

@Controller('v1/projects')
export class ProjectsController {
  constructor(@Inject(OrganiseService) private readonly organise: OrganiseService) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<ProjectView[]> {
    return this.organise.listProjects(ctx, parse(ListProjectsQuery, query).archived === 'true');
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<ProjectView> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.createProject(ctx, parse(CreateProjectRequest, body));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<ProjectView> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.updateProject(ctx, parseId(id), parse(UpdateProjectRequest, body));
  }

  /** Every folder of the project, by name; the tree is built from parentFolderId. */
  @Get(':id/folders')
  folders(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<FolderView[]> {
    return this.organise.listFolders(ctx, parseId(id));
  }
}

@Controller('v1/folders')
export class FoldersController {
  constructor(@Inject(OrganiseService) private readonly organise: OrganiseService) {}

  /**
   * Every folder of the workspace in one paged call (project API rules: no call per project), by project and name.
   * Folders of projects in use only, unless `archived=true`.
   */
  @Get()
  async list(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<FolderListResponse> {
    const q = parse(ListFoldersQuery, query);
    if (q.include !== 'projects') return this.organise.listAllFolders(ctx, q);
    const [folders, projects] = await Promise.all([this.organise.listAllFolders(ctx, q), this.organise.listProjects(ctx, q.archived === 'true')]);
    return { ...folders, projects };
  }

  @Post()
  create(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<FolderView> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.createFolder(ctx, parse(CreateFolderRequest, body));
  }

  /** Rename or move (within its project). Moving a folder into itself or one of its own folders: 409 folder_cycle. */
  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<FolderView> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.updateFolder(ctx, parseId(id), parse(UpdateFolderRequest, body));
  }

  /** Removes the folder and its subfolders; the sources in them stay, and stay in the project. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.organise.removeFolder(ctx, parseId(id));
  }
}

@Controller('v1')
export class FilingController {
  constructor(@Inject(OrganiseService) private readonly organise: OrganiseService) {}

  @Post('filing')
  @HttpCode(200)
  file(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<{ filed: number; tightened: number }> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.file(ctx, parse(FilingRequest, body));
  }

  @Post('filing/remove')
  @HttpCode(200)
  unfile(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<{ removed: number }> {
    requireCapability(ctx.actor, 'propose');
    return this.organise.unfile(ctx, parse(UnfilingRequest, body));
  }

  /** Where each of several sources is filed, in one call (ListFilingsQuery). */
  @Get('filings')
  filings(@Ctx() ctx: RequestContext, @Query() query: unknown): Promise<SourceFiling[]> {
    return this.organise.sourceFilings(ctx, parse(ListFilingsQuery, query).sourceIds);
  }

  @Get('sources/:id/filing')
  filing(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<SourceFiling> {
    return this.organise.sourceFiling(ctx, parseId(id));
  }

  /** #18: in AI context never-send sources are left out and counted in the X-POII-Withheld response header. */
  @Get('browse')
  async browse(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<BrowseResponse> {
    const ai = aiContextRequested(aiContext);
    const { withheld, ...view } = await this.organise.browse(ctx, parse(BrowseQuery, query), ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return view;
  }

  @Get('me/settings')
  settings(@Ctx() ctx: RequestContext): Promise<PersonSettings> {
    return this.organise.settings(ctx);
  }

  @Patch('me/settings')
  updateSettings(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<PersonSettings> {
    return this.organise.updateSettings(ctx, parse(UpdatePersonSettings, body));
  }

  /**
   * ADR-0015 §3: the web app notes each page it shows; the answer says when the previous visit ended. ADR-0023 §9 item 2:
   * on a page that shows one item, `opened` names it for the person's own list.
   */
  @Post('me/visit')
  @HttpCode(200)
  visit(@Ctx() ctx: RequestContext, @Body() body: unknown): Promise<VisitResponse> {
    return this.organise.visit(ctx, parse(VisitRequest, body));
  }

  /** ADR-0023 §9 item 2: what the person opened last, newest first; only ever their own. `extent=true`: how far they got in each (owner decision 24). */
  @Get('me/recent')
  recent(@Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined): Promise<RecentResponse> {
    return this.organise.recent(ctx, parse(RecentQuery, query), aiContextRequested(aiContext));
  }

  /** The person clears their own list of what they opened. */
  @Delete('me/recent')
  @HttpCode(204)
  async clearRecent(@Ctx() ctx: RequestContext): Promise<void> {
    await this.organise.clearRecent(ctx);
  }
}
