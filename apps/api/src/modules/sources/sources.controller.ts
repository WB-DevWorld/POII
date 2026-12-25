import { Body, Controller, Delete, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res, StreamableFile } from '@nestjs/common';
import {
  AddRevisionRequest, CreateSourceRequest, DeleteSourceRequest, ListSourcesQuery, UpdateSourceRequest,
  ReadingPageQuery, type ReadingPageView, ReadingQuery, type ReadingView, RecognitionQuery, type RecognitionView, type RecordSummary, type RevisionMeta, type RevisionView, type SourceArrivalView, type SourceDetail, type SourceView,
  AI_CONTEXT_HEADER, SourceSpanQuery, WITHHELD_HEADER, type SourceSpanView, type WithheldRecord, // #18
  ORIGINAL_SHA256_HEADER, OriginalQuery, RawStructureQuery, type RawStructureView, type RevisionFromOriginalResponse, // ADR-0023 §8
} from '@poii/contracts';
import { Readable } from 'node:stream';
import { aiContextRequested } from '../../ai/disclosure.js';
import { requireCapability } from '../../authorization/authorization.js';
import { LongDatabaseWork } from '../../common/long-database-work.js';
import { parseId } from '../../common/params.js';
import { Ctx, type PoiiResponse, type RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import { extensionFor } from '../../file-reading/recognise.js'; // ADR-0025
import { OriginalsService, byteRangeOf } from './originals.service.js';
import { RecognitionService } from './recognition.service.js';
import { RevisionFromOriginalService } from './revision-from-original.service.js';
import { SourcesService } from './sources.service.js';

/**
 * Always a download (ADR-0023 §8, ADR-0025 §7). The plain name is made by POII alone: `original-<sha256 prefix>`, with
 * the extension of its type. A file's own name, from the person's device, is only ever given as `filename*`, percent-
 * encoded (RFC 6266, RFC 8187), so no character of it can end the header or start another.
 */
export function downloadDisposition(original: { sha256: string; mediaType: string; fileName?: string | null }): string {
  const ext = original.mediaType === 'application/json' ? '.json' : original.fileName === undefined ? '' : `.${extensionFor(original.mediaType)}`;
  const plain = `attachment; filename="original-${original.sha256.slice(0, 16)}${ext}"`;
  const own = original.fileName?.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!own) return plain;
  const encoded = encodeURIComponent(own).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${plain}; filename*=UTF-8''${encoded}`;
}

@Controller('v1/sources')
export class SourcesController {
  constructor(
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(RecognitionService) private readonly recognition: RecognitionService,
    @Inject(OriginalsService) private readonly originals: OriginalsService,
    @Inject(RevisionFromOriginalService) private readonly fromOriginal: RevisionFromOriginalService,
  ) {}

  /** 201 when created; 200 with deduplicated: true when an identical source already exists. */
  @Post()
  @LongDatabaseWork()
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse): Promise<SourceView> {
    requireCapability(ctx.actor, 'propose');
    const { view, created } = await this.sources.create(ctx, parse(CreateSourceRequest, body));
    res.status(created ? 201 : 200);
    return view;
  }

  /** #18: in AI context never-send sources are left out and counted in the X-POII-Withheld response header. */
  @Get()
  async list(
    @Ctx() ctx: RequestContext, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<SourceView[]> {
    requireCapability(ctx.actor, 'read');
    const ai = aiContextRequested(aiContext);
    const parsed = parse(ListSourcesQuery, query);
    if (ai) res.setHeader(WITHHELD_HEADER, String(await this.sources.countNeverSend(ctx, parsed)));
    return this.sources.list(ctx, parsed, ai);
  }

  @Get(':id')
  get(@Ctx() ctx: RequestContext, @Param('id') id: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<SourceDetail> {
    requireCapability(ctx.actor, 'read');
    return this.sources.get(ctx, parseId(id), aiContextRequested(aiContext));
  }

  /**
   * ADR-0015 §3: a revision laid out for reading, with every quoted passage marked in place. `?revisionId=` picks an
   * older revision; the current one by default. #18: in AI context, records that may not go to AI are left out and
   * counted in the X-POII-Withheld response header.
   */
  @Get(':id/reading')
  async reading(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ReadingView> {
    requireCapability(ctx.actor, 'read');
    const ai = aiContextRequested(aiContext);
    const { view, withheld } = await this.sources.reading(ctx, parseId(id), parse(ReadingQuery, query), ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return view;
  }

  /**
   * ADR-0025 §9: one page of the same reading, for the Reader: the page's text, blocks and marks, and what the Reader
   * says of the whole. The answer stays about the size of a page however long the source is. #18 as above.
   */
  @Get(':id/reading/page')
  async readingPage(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<ReadingPageView> {
    requireCapability(ctx.actor, 'read');
    const ai = aiContextRequested(aiContext);
    const { view, withheld } = await this.sources.readingPage(ctx, parseId(id), parse(ReadingPageQuery, query), ai);
    if (ai) res.setHeader(WITHHELD_HEADER, String(withheld));
    return view;
  }

  /**
   * ADR-0015 §6, recognition levels 1, 2 and 4 for one revision (the current one unless `?revisionId=` names another):
   * other sources with the same bytes, with the same normalised text, and the share of its passages other sources hold.
   * Read only, inside the workspace. #18: in AI context a never-send source is 409 ai_not_allowed, and never-send
   * sources are left out of every match, uncounted (see RecognitionService).
   */
  @Get(':id/recognition')
  recognise(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<RecognitionView> {
    requireCapability(ctx.actor, 'read');
    return this.recognition.recognise(ctx, parseId(id), parse(RecognitionQuery, query), aiContextRequested(aiContext));
  }

  @Get(':id/revisions/:revisionId')
  revision(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('revisionId') revisionId: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<RevisionView> {
    requireCapability(ctx.actor, 'read');
    return this.sources.getRevision(ctx, parseId(id), parseId(revisionId), aiContextRequested(aiContext));
  }

  /** #18: one span of a revision, with its lines and hash, so a client can quote a citation without the whole text. */
  @Get(':id/revisions/:revisionId/span')
  span(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Param('revisionId') revisionId: string, @Query() query: unknown,
    @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<SourceSpanView> {
    requireCapability(ctx.actor, 'read');
    return this.sources.getSpan(ctx, parseId(id), parseId(revisionId), parse(SourceSpanQuery, query), aiContextRequested(aiContext));
  }

  /**
   * The held original of one revision (the current one unless `?revisionId=` names another), byte for byte. ADR-0023
   * §8: for an imported conversation that is its raw export as it sat in the export, every branch, nothing
   * re-serialised. The body is exactly the kept bytes; `ETag` and `X-POII-SHA256` name their SHA-256, `Content-Length`
   * their size. Sent as a download, never rendered: its own media type, `nosniff`, not cached. For people with `read`:
   * a token or a connector is 403, and AI context is 409 `original_not_for_ai` for every source. `404
   * original_not_held` when the revision has no held original. `Range: bytes=` answers 206 with only those bytes, and
   * only they are read from storage; a range past the end is 416 `range_not_satisfiable`. ADR-0025 §7: a file that is
   * not text downloads here too, under its own name as well (`filename*`), with a plain fallback of its SHA-256 and
   * type; every download is audited.
   */
  @Get(':id/original')
  async original(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Headers('range') rangeHeader: string | undefined, @Headers('if-range') ifRange: string | undefined, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<StreamableFile> {
    requireCapability(ctx.actor, 'read');
    const { original, range, stream } = await this.originals.open(
      ctx, parseId(id), parse(OriginalQuery, query).revisionId, aiContextRequested(aiContext),
      // With `If-Range` the whole is sent, as RFC 9110 allows: a range is only for a client that asks for one outright.
      ifRange ? undefined : byteLength => byteRangeOf(rangeHeader, byteLength),
    );
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('etag', `"${original.sha256}"`);
    res.setHeader(ORIGINAL_SHA256_HEADER, original.sha256);
    res.setHeader('accept-ranges', 'bytes');
    if (range) {
      res.status(206);
      res.setHeader('content-range', `bytes ${range.start}-${range.end - 1}/${original.byteLength}`);
    }
    return new StreamableFile(Readable.from(stream), {
      type: original.mediaType,
      disposition: downloadDisposition(original),
      length: range ? range.end - range.start : original.byteLength,
    });
  }

  /**
   * ADR-0023 §8, the Structure view: one part (`?at=`, a JSON Pointer; the top by default) of an imported
   * conversation's raw export, read as JSON. RAW_STRUCTURE_PAGE values from `?from=`, with the first values of the parts
   * among them; long names and texts cut. For the same people as the original itself, with the same refusals, and 409
   * `original_not_json` for an original that is another kind of file.
   */
  @Get(':id/original/structure')
  structure(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown, @Headers(AI_CONTEXT_HEADER) aiContext: string | undefined,
    @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<RawStructureView> {
    requireCapability(ctx.actor, 'read');
    res.setHeader('cache-control', 'private, no-store');
    return this.originals.structure(ctx, parseId(id), parse(RawStructureQuery, query), aiContextRequested(aiContext));
  }

  /** 201 for a new revision; 200 with the existing revision when the content is identical. */
  @Post(':id/revisions')
  @LongDatabaseWork()
  async addRevision(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: PoiiResponse,
  ): Promise<RevisionMeta> {
    requireCapability(ctx.actor, 'propose');
    const { meta, created } = await this.sources.addRevision(ctx, parseId(id), parse(AddRevisionRequest, body));
    res.status(created ? 201 : 200);
    return meta;
  }

  /**
   * 202: ADR-0023 §8, a new readable copy of the current revision, made from its held original by the importer this
   * POII runs now, when the one it holds was made by an older version. Starts the `source.revision_from_original` job
   * (follow it at `GET /v1/jobs/:id`), which adds it as a new revision with every mark re-anchored. For a person with
   * `propose`: a token or the connector is 403. Refused with 409 `not_a_conversation_import`, `raw_export_not_held`,
   * `readable_copy_current`, `original_missing` or `original_changed`.
   */
  @Post(':id/revisions/from-original')
  @HttpCode(202)
  revisionFromOriginal(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<RevisionFromOriginalResponse> {
    requireCapability(ctx.actor, 'propose');
    return this.fromOriginal.start(ctx, parseId(id));
  }

  @Patch(':id')
  update(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<SourceView> {
    requireCapability(ctx.actor, 'propose');
    return this.sources.update(ctx, parseId(id), parse(UpdateSourceRequest, body));
  }

  @Delete(':id')
  @LongDatabaseWork()
  @HttpCode(204)
  async remove(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    requireCapability(ctx.actor, 'delete');
    await this.sources.remove(ctx, parseId(id), parse(DeleteSourceRequest, body));
  }

  /** ADR-0015 §6: every arrival of content for this source (created, matched or added as a revision), oldest first. */
  @Get(':id/arrivals')
  arrivals(@Ctx() ctx: RequestContext, @Param('id') id: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string): Promise<SourceArrivalView[]> {
    requireCapability(ctx.actor, 'read');
    return this.sources.arrivals(ctx, parseId(id), aiContextRequested(aiContext));
  }

  @Get(':id/records')
  records(
    @Ctx() ctx: RequestContext, @Param('id') id: string, @Headers(AI_CONTEXT_HEADER) aiContext?: string,
  ): Promise<Array<RecordSummary | WithheldRecord>> {
    requireCapability(ctx.actor, 'read');
    return this.sources.records(ctx, parseId(id), aiContextRequested(aiContext));
  }
}
