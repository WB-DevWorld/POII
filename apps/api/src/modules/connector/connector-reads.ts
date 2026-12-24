// ADR-0015 §13 connector: the read tools of @poii/mcp-tools answered in-process for a connection's assistant actor.
// The tools call GETs of the read API (the same paths the stdio server calls over HTTP); this answers exactly those
// paths and nothing else, through the same services and checks as their controllers, always as an AI context: material
// marked never-send is withheld exactly as for `X-POII-AI-Context: 1` (ai/disclosure.ts). Errors come back with the
// API's own codes, as an HTTP client would see them.
import type { ApiGet, ApiResult } from '@poii/mcp-tools';
import { RuledOutQuery, SearchQuery, SourceSpanQuery } from '@poii/contracts';
import { requireCapability } from '../../authorization/authorization.js';
import { toErrorBody } from '../../common/exception.filter.js';
import { parseId } from '../../common/params.js';
import type { RequestContext } from '../../common/request-context.js';
import { parse } from '../../common/util.js';
import type { ExportsService } from '../exports/exports.service.js';
import type { RecordsService } from '../records/records.service.js';
import type { RuledOutService } from '../ruled-out/ruled-out.service.js';
import type { SearchService } from '../search/search.service.js';
import type { SourcesService } from '../sources/sources.service.js';
import type { ViewsService } from '../views/views.service.js';

export interface ReadServices {
  views: ViewsService;
  search: SearchService;
  records: RecordsService;
  sources: SourcesService;
  exports: ExportsService;
  /** Only while POII_RULED_OUT_ENABLED=true; without it the path answers 404, as over HTTP. */
  ruledOut?: RuledOutService;
}

const UUID = '([0-9a-fA-F-]{36})';
type Query = Record<string, string | number | undefined>;
type Answer = { body: unknown; withheld?: number };
type Route = { pattern: RegExp; answer: (ctx: RequestContext, params: string[], query: Query) => Promise<Answer> };

/** Every value as the string a query string would carry, as the HTTP controllers receive it. */
const asQuery = (query: Query) =>
  Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));

function routes(s: ReadServices): Route[] {
  const ai = true;
  const { ruledOut } = s;
  return [
    // The whole current picture, now (the tool takes no asOf or projectId).
    { pattern: /^\/v1\/decisions\/current$/, answer: async ctx => ({ body: await s.views.currentDecisions(ctx, ai, { asOf: undefined, projectId: undefined }) }) },
    { pattern: /^\/v1\/search$/, answer: async (ctx, _p, query) => ({ body: await s.search.search(ctx, parse(SearchQuery, asQuery(query)), ai) }) },
    { pattern: new RegExp(`^/v1/records/${UUID}$`), answer: async (ctx, [id]) => ({ body: await s.records.get(ctx, parseId(id!), ai) }) },
    {
      pattern: new RegExp(`^/v1/sources/${UUID}/revisions/${UUID}/span$`),
      answer: async (ctx, [id, revisionId], query) =>
        ({ body: await s.sources.getSpan(ctx, parseId(id!), parseId(revisionId!), parse(SourceSpanQuery, asQuery(query)), ai) }),
    },
    {
      pattern: /^\/v1\/exports$/,
      answer: async ctx => {
        const { runs, withheld } = await s.exports.listForAi(ctx);
        return { body: runs, withheld };
      },
    },
    { pattern: new RegExp(`^/v1/exports/${UUID}$`), answer: async (ctx, [id]) => ({ body: await s.exports.get(ctx, parseId(id!), ai) }) },
    ...(ruledOut
      ? [{ pattern: /^\/v1\/ruled-out$/, answer: async (ctx, _p, query) => ({ body: await ruledOut.ruledOut(ctx, parse(RuledOutQuery, asQuery(query)), ai) }) } satisfies Route]
      : []),
  ];
}

/** An ApiGet for @poii/mcp-tools that answers the read tools' paths for `ctx`, and 404 for any other path. */
export function connectorReads(services: ReadServices, ctx: RequestContext): ApiGet {
  const table = routes(services);
  return async (path, query = {}): Promise<ApiResult> => {
    for (const route of table) {
      const match = route.pattern.exec(path);
      if (!match) continue;
      try {
        requireCapability(ctx.actor, 'read');
        const { body, withheld } = await route.answer(ctx, match.slice(1), query);
        // A JSON round trip, so the tool sees exactly what the HTTP API would send (dates as ISO strings).
        return { ok: true, status: 200, body: JSON.parse(JSON.stringify(body ?? null)), withheld: withheld ?? null };
      } catch (error) {
        const { status, body } = toErrorBody(error, ctx.requestId);
        // Only the error's name: a database error's message can carry query parameters, which may be source text.
        if (status >= 500) console.error(JSON.stringify({ event: 'connector.read_failed', requestId: ctx.requestId, error: error instanceof Error ? error.name : 'unknown' }));
        return { ok: false, status, error: body.error, message: body.message, requestId: body.requestId, ...(body.details !== undefined ? { details: body.details } : {}) };
      }
    }
    return { ok: false, status: 404, error: 'not_found', message: 'Not a read the connector offers', requestId: ctx.requestId };
  };
}
