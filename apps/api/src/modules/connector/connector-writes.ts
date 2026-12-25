// ADR-0015 §13 connector: the two propose tools of @poii/mcp-tools answered in-process for a connection's assistant
// actor. The tools call two POSTs of the REST API (the same paths and bodies the stdio server sends over HTTP); this
// answers exactly those paths and nothing else, through the same services and checks as their controllers, always as
// an AI context:
// - POST /v1/sources: SourcesService.create, as the REST route: dedup by origin key or content hash, every call
//   recorded as an arrival, the strictest never-send setting wins (an arrival only tightens). The source and the arrival
//   are attributed to the assistant actor ("<client>, through the connector").
// - POST /v1/records: RecordsService.create with `ai`, so a never-send source cannot be cited (409 ai_not_allowed, as in
//   AI context over REST). The candidate is stated as the assistant's own: stated by it, role assistant, "Drafted by AI"
//   (ai_extracted), whatever the request says; it stays a candidate (nothing here can confirm), and approval stays a
//   person's separate act.
// - SAVE_CHAT_PATH (ADR-0026 §4, poii_save_chat): CaptureService.saveChat, under the connection's own capture connection
//   (saving must be switched on for it: 403 capture_off otherwise). No REST route has this path; it exists only while
//   saving chats is on (POII_CAPTURE_ENABLED), and answers 404 otherwise, as any path the connector does not offer.
// All need the `propose` scope; a read-only connection gets 403 scope_required saying how to get it. Idempotency-Key
// semantics as the REST interceptor's (common/context.interceptor.ts), with the key scoped to the assistant actor.
// Errors come back with the API's own codes, as an HTTP client would see them.
import { SAVE_CHAT_PATH, SaveChatRequest, type ApiPost, type ApiResult } from '@poii/mcp-tools';
import { CreateRecordRequest, CreateSourceRequest } from '@poii/contracts';
import { and, eq } from 'drizzle-orm';
import { can } from '../../authorization/authorization.js';
import { AppError, badRequest, conflict } from '../../common/errors.js';
import { toErrorBody } from '../../common/exception.filter.js';
import type { RequestContext } from '../../common/request-context.js';
import { canonicalJson, parse, sha256Hex } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { idempotencyKey } from '../../db/schema/index.js';
import type { RecordsService } from '../records/records.service.js';
import type { SourcesService } from '../sources/sources.service.js';
import type { CaptureService } from './capture.service.js';

export interface WriteServices {
  db: Db;
  sources: SourcesService;
  records: RecordsService;
  /** ADR-0026: present only while saving chats is on (POII_CAPTURE_ENABLED); then poii_save_chat's path is answered. */
  capture?: CaptureService | null;
}

type Answer = { status: number; body: unknown };
type Route = (s: WriteServices, ctx: RequestContext, body: unknown, grantId: string) => Promise<Answer>;

const ROUTES: Record<string, Route> = {
  '/v1/sources': async (s, ctx, body) => {
    const { view, created } = await s.sources.create(ctx, parse(CreateSourceRequest, body));
    return { status: created ? 201 : 200, body: view };
  },
  '/v1/records': async (s, ctx, body) => {
    const input = parse(CreateRecordRequest, body);
    const view = await s.records.create(ctx, {
      ...input,
      // The assistant's own statement, drafted by AI; never a replacement of another record (no tool offers that).
      statedByActorId: ctx.actor.id, statedRole: 'assistant', statementMode: 'ai_extracted', statedName: undefined,
      supersedesRecordId: undefined,
    }, 'create', true);
    return { status: 201, body: view };
  },
  // ADR-0026 §4: a save of the chat, under this connection's own capture connection. Counts, keys and ids, never text.
  [SAVE_CHAT_PATH]: async (s, ctx, body, grantId) => ({ status: 200, body: await s.capture!.saveChat(ctx, grantId, parse(SaveChatRequest, body)) }),
};

/** A key the tools send (the tool name, then the caller's key or one derived from the arguments): at most 200 characters. */
const KEY_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;

/**
 * Idempotency-Key semantics, as the REST interceptor applies them, in the same table: the same key and the same request
 * answer the stored first reply (nothing is done again); the same key with another request is 409 idempotency_mismatch;
 * only a 2xx reply is stored. The stored key names the workspace and the assistant actor, so one connection never
 * answers another's; the request hash is marked as the connector's, so a REST call never matches a connector's reply.
 */
async function withIdempotency(db: Db, ctx: RequestContext, path: string, body: unknown, key: string | undefined, run: () => Promise<Answer>): Promise<ApiResult> {
  const finish = (answer: Answer, replayed: boolean): ApiResult =>
    // A JSON round trip, so the tool sees exactly what the HTTP API would send (dates as ISO strings).
    ({ ok: true, status: answer.status, body: JSON.parse(JSON.stringify(answer.body ?? null)), withheld: null, replayed });
  if (key === undefined) return finish(await run(), false);
  if (!KEY_PATTERN.test(key)) throw badRequest('invalid_idempotency_key', 'Idempotency-Key must be 1 to 200 of A-Z a-z 0-9 . _ : -');
  const workspaceId = ctx.workspace.id;
  const storedKey = `${workspaceId}:connector:${ctx.actor.id}:${key}`;
  const requestSha256 = sha256Hex(canonicalJson({ via: 'connector', method: 'POST', path, body: body ?? null }));
  const existing = (await db.orm.select().from(idempotencyKey)
    .where(and(eq(idempotencyKey.key, storedKey), eq(idempotencyKey.workspaceId, workspaceId))))[0];
  if (existing) {
    if (existing.requestSha256 !== requestSha256) throw conflict('idempotency_mismatch', 'This idempotency key was used with a different request');
    return finish({ status: existing.status, body: existing.response }, true);
  }
  const answer = await run();
  await db.orm.insert(idempotencyKey).values({
    key: storedKey, workspaceId, requestSha256, status: answer.status, response: (answer.body ?? {}) as object,
  }).onConflictDoNothing();
  return finish(answer, false);
}

/**
 * An ApiPost for @poii/mcp-tools that answers the propose tools' paths for `ctx`, and 404 for any other path.
 * `grantId`: the connection the call came through (ConnectorCall); poii_save_chat's path needs it, and saving chats on.
 */
export function connectorWrites(services: WriteServices, ctx: RequestContext, grantId: string | null = null): ApiPost {
  return async (path, body, options = {}): Promise<ApiResult> => {
    const offered = path !== SAVE_CHAT_PATH || (services.capture != null && grantId !== null);
    const route = offered && Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
    if (!route) return { ok: false, status: 404, error: 'not_found', message: 'Not a change the connector offers', requestId: ctx.requestId };
    try {
      // Before anything else, a replay included: a read-only connection proposes nothing.
      if (!can(ctx.actor, 'propose')) {
        throw new AppError(403, 'scope_required',
          'This connection may only read. To let the assistant save sources and propose candidates, connect it again and allow it to propose.');
      }
      return await withIdempotency(services.db, ctx, path, body, options.idempotencyKey, () => route(services, ctx, body, grantId!));
    } catch (error) {
      const { status, body: e } = toErrorBody(error, ctx.requestId);
      // Only the error's name: a database error's message can carry query parameters, which may be source text.
      if (status >= 500) console.error(JSON.stringify({ event: 'connector.write_failed', requestId: ctx.requestId, error: error instanceof Error ? error.name : 'unknown' }));
      return { ok: false, status, error: e.error, message: e.message, requestId: e.requestId, ...(e.details !== undefined ? { details: e.details } : {}) };
    }
  };
}
