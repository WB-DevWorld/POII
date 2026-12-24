// ADR-0026: saving chats from connected tools as they happen. Lives in the connector module (builder's resolution, §11),
// so it is gated as identity. Registered only while POII_CAPTURE_ENABLED=true (app.module.ts); otherwise every
// /v1/captures route answers 404.
//
// - Connections (§5): a person holding `manage_connectors` connects a tool. Claude Code gets a capture token of its own
//   (scope `capture`, shown once) and an assistant actor "Claude Code, through the POII hook"; Claude and ChatGPT switch
//   saving on for an existing connector connection, whose assistant actor states their messages. "Stop saving" revokes
//   the capture token at once (or ends saving for a connector connection, whose reads go on).
// - The capture route (§3, §8, §9): only a capture token, only for chats of its own connection. Each message is saved
//   when it arrives (capture_message, its text held until it settles); the chat's source (kind `import`) and its first
//   revision are made with the first request. Later messages are added as a new revision when the tool says the chat
//   ended, when 500 wait, or by the settler (capture-settler.ts: 10 quiet minutes, 30 minutes since the last revision)
//   and "Show the newest messages now". Once a message is in a revision its stored text is cleared.
// - Never-send (§6): the connection's choice for new chats, the tool's `neverSend`, and a message copying a passage of a
//   never-send source each make the chat never-send; nothing a tool sends loosens it.
// - Source text is data (§10): every message line is quoted (capture-render.ts); replies hold counts, keys and ids only;
//   nothing in a message changes anything. Audit events and logs carry codes, ids and counts, never text or keys.
//
// The capture token holds no capability of authorization.ts (which is unchanged): every other route refuses it, and
// this service checks the token's scope and connection itself.
import { Inject, Injectable } from '@nestjs/common';
import {
  CAPTURE_MAX_MESSAGES_PER_REQUEST, CAPTURE_MAX_REQUEST_CHARS, CAPTURE_MAX_WAITING_MESSAGES, CAPTURE_QUIET_MINUTES, CAPTURE_RECENT_CHATS,
  CAPTURE_SETTLE_EVERY_MINUTES, CAPTURE_TOKEN_SCOPE, type CaptureChatsQuery, type CaptureChatView,
  type CaptureConnectionListItem, type CaptureConnectionsQuery, type CaptureConnectionView,
  type CaptureMessagesRequest, type CaptureMessagesResponse, type CaptureNeverSendReason, type CaptureRefusedMessage,
  type CaptureRefusedReason, type CaptureSaves, type CaptureTool, type CreateCaptureConnectionRequest, type CreatedCaptureConnectionResponse,
  type UpdateCaptureConnectionRequest,
} from '@poii/contracts';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, max, ne, sql } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import { v7 } from 'uuid';
import type { z } from 'zod';
import { newTokenSecret, sha256 } from '../../adapters/identity-secrets.js';
import { messageNeverSend } from '../../ai/disclosure-chat.js';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import type { CaptureSettings, Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import {
  actor, captureChat, captureConnection, captureMessage, connectorGrant, ownerToken, source, sourceArrival, sourceIdentifier, sourcePassage,
  sourceRevision, workspace, type CaptureChatRow, type CaptureConnectionRow, type CaptureMessageRow, type OwnerTokenRow,
} from '../../db/schema/index.js';
import type { Exec, SourceRow } from '../../db/types.js';
import { normalisedSha256 } from '../../domain/normalise.js';
import { countLines } from '../../domain/text.js';
import { keepNeverSendFlags } from '../records/records.repository.js';
import { writePassages } from '../sources/passages.js';
import { SourcesService } from '../sources/sources.service.js';
import { FixedWindowLimiter } from '../sharing/share-rate-limit.js';
import {
  appendCaptureBlocks, ARRIVED_LATE_NOTE, CHAT_LIMIT_NOTE, captureHeader, captureSpeaker, captureTitle, HOOK_ASSISTANT_NAME, oneLine,
  overLimitNote, type CaptureBlock,
} from './capture-render.js';

type CreateConnection = z.output<typeof CreateCaptureConnectionRequest>;
type UpdateConnection = z.output<typeof UpdateCaptureConnectionRequest>;

/** A hook's capture token lasts this long when the person names no date (owner tokens: at most 366 days). */
export const CAPTURE_TOKEN_DEFAULT_DAYS = 90;
const MAX_TOKEN_DAYS = 366;
/** The source origin of a saved chat (§11): no new column, the origin says where it came from. */
export const CAPTURE_ORIGIN = 'capture';
export const CAPTURE_ORIGIN_FORMAT_VERSION = 1;
/** POII's chat keys: `C-` and six of these (the database allows 0-9 and A-Z). */
const CHAT_CODE_LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** One minute: the capture route's rate window. */
const RATE_WINDOW_MS = 60_000;
/** The most chats one sweep of the settler settles. */
const SETTLE_BATCH = 200;

/** 429 rate_limited; the controller sets Retry-After. */
export class CaptureRateLimited extends AppError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', 'Too many capture requests for this connection; try again shortly', { retryAfterSeconds });
  }
}

const tooLarge = (what: string) => new AppError(413, 'capture_request_too_large',
  `A capture request carries at most ${CAPTURE_MAX_MESSAGES_PER_REQUEST} messages and ${CAPTURE_MAX_REQUEST_CHARS.toLocaleString('en-US')} characters `
  + `(${what}); send fewer at a time. Nothing of it was saved.`);

/** How a settle was asked for: with the first request (an answer whose prompt has not arrived yet waits), or later. */
type SettleMode = 'first' | 'later';

type SettleResult = { settled: number; dropped: number; revisionId: string | null };

const fidelityOf = (tool: CaptureTool) => (tool === 'claude_code' ? 'exact' as const : 'retold' as const);
const wayOf = (tool: CaptureTool) => (tool === 'claude_code' ? 'hook' as const : 'connector' as const);
const SAVES_ORDER: CaptureSaves[] = ['prompts', 'answers'];
const savesOf = (value: readonly string[]): CaptureSaves[] => SAVES_ORDER.filter(s => value.includes(s));

/** The turn of an answer's key (`<turn>/answer/<hex>`), or null for a key without one. */
function turnOfAnswer(key: string): string | null {
  const at = key.indexOf('/answer/');
  return at > 0 ? key.slice(0, at) : null;
}

/** The turn of a prompt's key (`<turn>/prompt`), or null. */
function turnOfPrompt(key: string): string | null {
  return key.endsWith('/prompt') && key.length > '/prompt'.length ? key.slice(0, -'/prompt'.length) : null;
}

function newChatKey(): string {
  let key = 'C-';
  for (let i = 0; i < 6; i++) key += CHAT_CODE_LETTERS[randomInt(CHAT_CODE_LETTERS.length)];
  return key;
}

/** When a chat last got a message (its start, before the first): the order of every list of chats. */
const lastActivity = sql`coalesce(${captureChat.lastMessageAt}, ${captureChat.createdAt})`;

const addMinutes = (date: Date, minutes: number) => new Date(date.getTime() + minutes * 60_000);

@Injectable()
export class CaptureService {
  private readonly settings: CaptureSettings;
  private readonly limiter: FixedWindowLimiter;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) settings: Settings,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {
    if (!settings.capture) throw new Error('CaptureService needs POII_CAPTURE_ENABLED=true');
    this.settings = settings.capture;
    this.limiter = new FixedWindowLimiter(this.settings.ratePerMinute, RATE_WINDOW_MS);
  }

  // ----- connections (§5) ---------------------------------------------------------------------------------------

  /** The connected tools, those not stopped first, each with its newest saved chats: one call for the whole screen. */
  async listConnections(ctx: RequestContext, page: CaptureConnectionsQuery): Promise<CaptureConnectionListItem[]> {
    requireCapability(ctx.actor, 'manage_connectors');
    const exec = this.db.orm;
    const rows = await exec.select().from(captureConnection).where(eq(captureConnection.workspaceId, ctx.workspace.id))
      .orderBy(sql`(${captureConnection.stoppedAt} IS NOT NULL)`, desc(captureConnection.createdAt), desc(captureConnection.id))
      .limit(page.limit).offset(page.offset);
    if (!rows.length) return [];
    const ranked = exec.select({
      id: captureChat.id,
      place: sql<number>`row_number() OVER (PARTITION BY ${captureChat.connectionId} ORDER BY ${lastActivity} DESC, ${captureChat.id} DESC)`.as('place'),
    }).from(captureChat).where(and(inArray(captureChat.connectionId, rows.map(r => r.id)), eq(captureChat.workspaceId, ctx.workspace.id))).as('ranked');
    const [views, newest] = await Promise.all([
      this.connectionViews(exec, rows),
      exec.select({ chat: captureChat }).from(captureChat)
        .innerJoin(ranked, and(eq(ranked.id, captureChat.id), sql`${ranked.place} <= ${CAPTURE_RECENT_CHATS}`))
        .orderBy(sql`${lastActivity} DESC`, desc(captureChat.id))
        .then(found => this.chatViews(exec, found.map(f => f.chat))),
    ]);
    return views.map(view => ({ ...view, recentChats: newest.filter(chat => chat.connectionId === view.id) }));
  }

  /** Connects a tool. Claude Code: a new connection with its capture token (the secret only in this reply). */
  async connect(ctx: RequestContext, input: CreateConnection): Promise<{ reply: CreatedCaptureConnectionResponse; created: boolean }> {
    requireCapability(ctx.actor, 'manage_connectors');
    if (input.tool === 'claude_code') return this.connectHook(ctx, input.aiAllowed, input.expiresAt);
    const grantId = input.connectorGrantId;
    return this.db.orm.transaction(async tx => {
      const grant = (await tx.select().from(connectorGrant).where(and(eq(connectorGrant.id, grantId), eq(connectorGrant.workspaceId, ctx.workspace.id)))
        .for('update'))[0];
      if (!grant || grant.revokedAt) throw notFound('Connector connection');
      const existing = (await tx.select().from(captureConnection)
        .where(and(eq(captureConnection.connectorGrantId, grant.id), isNull(captureConnection.stoppedAt))))[0];
      if (existing) {
        // Saving is already on for this connection (or switched off): connecting again changes nothing.
        const [view] = await this.connectionViews(tx, [existing]);
        return { reply: { connection: view!, secret: null }, created: false };
      }
      const id = newId();
      const now = new Date();
      const row = (await tx.insert(captureConnection).values({
        id, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, tool: input.tool, way: 'connector', connectorGrantId: grant.id,
        assistantActorId: grant.assistantActorId, aiAllowed: input.aiAllowed, saving: true, createdAt: now, updatedAt: now,
      }).returning())[0]!;
      await audit(tx, ctx, 'capture.connected', 'capture_connection', id, {
        tool: input.tool, way: 'connector', connectorGrantId: grant.id, aiAllowed: input.aiAllowed,
      });
      const [view] = await this.connectionViews(tx, [row]);
      return { reply: { connection: view!, secret: null }, created: true };
    });
  }

  private async connectHook(ctx: RequestContext, aiAllowed: boolean, expiresAtInput: string | undefined) {
    const now = Date.now();
    const expiresAt = expiresAtInput ? new Date(expiresAtInput) : new Date(now + CAPTURE_TOKEN_DEFAULT_DAYS * 86_400_000);
    if (expiresAt.getTime() <= now + 60_000) throw badRequest('invalid_expiry', 'expiresAt must be at least a minute in the future');
    if (expiresAt.getTime() > now + MAX_TOKEN_DAYS * 86_400_000) throw badRequest('invalid_expiry', `Tokens expire within ${MAX_TOKEN_DAYS} days`);
    const secret = newTokenSecret();
    return this.db.orm.transaction(async tx => {
      const id = newId();
      const tokenId = newId();
      const at = new Date();
      const assistant = (await tx.insert(actor).values({
        id: newId(), workspaceId: ctx.workspace.id, kind: 'ai_assistant', displayName: HOOK_ASSISTANT_NAME, authority: null,
        details: { via: 'capture', tool: 'claude_code', captureConnectionId: id, model: null, modelStatus: 'not_stated' },
      }).returning())[0]!;
      const agent = (await tx.insert(actor).values({
        id: newId(), workspaceId: ctx.workspace.id, kind: 'agent_token', displayName: 'Capture token: Claude Code', authority: null,
        details: { tokenId, scopes: [CAPTURE_TOKEN_SCOPE], ownerActorId: ctx.actor.id, captureConnectionId: id },
      }).returning())[0]!;
      const row = (await tx.insert(captureConnection).values({
        id, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, tool: 'claude_code', way: 'hook', connectorGrantId: null,
        assistantActorId: assistant.id, aiAllowed, saving: true, createdAt: at, updatedAt: at,
      }).returning())[0]!;
      await tx.insert(ownerToken).values({
        id: tokenId, workspaceId: ctx.workspace.id, actorId: agent.id, ownerActorId: ctx.actor.id, name: 'Claude Code (saving chats)',
        secretPrefix: secret.slice(0, 12), secretSha256: sha256(secret), scopes: [CAPTURE_TOKEN_SCOPE], expiresAt, captureConnectionId: id,
      });
      await audit(tx, ctx, 'capture.connected', 'capture_connection', id, {
        tool: 'claude_code', way: 'hook', tokenId, aiAllowed, expiresAt: expiresAt.toISOString(),
      });
      const [view] = await this.connectionViews(tx, [row]);
      return { reply: { connection: view!, secret }, created: true };
    });
  }

  /** Saving on or off, and the never-send choice for new chats (only tighter here). */
  async update(ctx: RequestContext, id: string, input: UpdateConnection): Promise<CaptureConnectionView> {
    requireCapability(ctx.actor, 'manage_connectors');
    return this.db.orm.transaction(async tx => {
      const row = await this.findConnection(tx, ctx, id, true);
      if (row.stoppedAt && input.saving === true) {
        throw conflict('capture_off', 'Saving stopped for good on this connection; connect the tool again to save its chats');
      }
      const changes: Partial<CaptureConnectionRow> = {};
      if (input.saving !== undefined && input.saving !== row.saving && !row.stoppedAt) changes.saving = input.saving;
      if (input.aiAllowed === false && row.aiAllowed) changes.aiAllowed = false;
      if (!Object.keys(changes).length) return (await this.connectionViews(tx, [row]))[0]!;
      const updated = (await tx.update(captureConnection).set({ ...changes, updatedAt: new Date() }).where(eq(captureConnection.id, row.id)).returning())[0]!;
      await audit(tx, ctx, 'capture.setting_changed', 'capture_connection', row.id, { changes });
      return (await this.connectionViews(tx, [updated]))[0]!;
    });
  }

  /** "Stop saving": the capture token is revoked at once; a connector connection stops saving and its reads go on. */
  async stop(ctx: RequestContext, id: string): Promise<CaptureConnectionView> {
    requireCapability(ctx.actor, 'manage_connectors');
    return this.db.orm.transaction(async tx => {
      const row = await this.findConnection(tx, ctx, id, true);
      if (row.stoppedAt) return (await this.connectionViews(tx, [row]))[0]!;
      const now = new Date();
      const updated = (await tx.update(captureConnection).set({ saving: false, stoppedAt: now, stoppedByActorId: ctx.actor.id, updatedAt: now })
        .where(eq(captureConnection.id, row.id)).returning())[0]!;
      const token = (await tx.select().from(ownerToken).where(eq(ownerToken.captureConnectionId, row.id)))[0];
      if (token && !token.revokedAt) {
        await tx.update(ownerToken).set({ revokedAt: now }).where(and(eq(ownerToken.id, token.id), isNull(ownerToken.revokedAt)));
        await tx.update(actor).set({ revokedAt: now }).where(and(eq(actor.id, token.actorId), isNull(actor.revokedAt)));
      }
      const stopped = await tx.update(captureChat).set({ state: 'stopped', updatedAt: now })
        .where(and(eq(captureChat.connectionId, row.id), inArray(captureChat.state, ['saving', 'ended']))).returning({ id: captureChat.id });
      await audit(tx, ctx, 'capture.stopped', 'capture_connection', row.id, { tokenId: token?.id ?? null, chatsStopped: stopped.length });
      return (await this.connectionViews(tx, [updated]))[0]!;
    });
  }

  private async findConnection(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<CaptureConnectionRow> {
    const query = exec.select().from(captureConnection).where(and(eq(captureConnection.id, id), eq(captureConnection.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw notFound('Connection');
    return row;
  }

  private async connectionViews(exec: Exec, rows: CaptureConnectionRow[]): Promise<CaptureConnectionView[]> {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const tokens = new Map((await exec.select().from(ownerToken).where(inArray(ownerToken.captureConnectionId, ids)))
      .map(t => [t.captureConnectionId!, t] as const));
    const assistants = new Map((await exec.select({ id: actor.id, name: actor.displayName }).from(actor)
      .where(inArray(actor.id, [...new Set(rows.map(r => r.assistantActorId))]))).map(a => [a.id, a.name]));
    const grantIds = rows.map(r => r.connectorGrantId).filter((g): g is string => !!g);
    const grants = new Map(grantIds.length
      ? (await exec.select({ id: connectorGrant.id, revokedAt: connectorGrant.revokedAt }).from(connectorGrant).where(inArray(connectorGrant.id, grantIds)))
        .map(g => [g.id, g.revokedAt])
      : []);
    const stats = new Map((await exec.select({
      id: captureChat.connectionId, chats: count(), messages: sql<number>`coalesce(sum(${captureChat.messageCount}), 0)::int`,
      last: max(captureChat.lastMessageAt),
    }).from(captureChat).where(inArray(captureChat.connectionId, ids)).groupBy(captureChat.connectionId)).map(s => [s.id, s]));
    const now = new Date();
    return rows.map(row => {
      const token = tokens.get(row.id) ?? null;
      const stat = stats.get(row.id);
      const tokenStatus = token ? tokenState(token, now) : null;
      const grantRevoked = row.connectorGrantId ? grants.get(row.connectorGrantId) !== null : false;
      const working = !row.stoppedAt && row.saving && (tokenStatus === null || tokenStatus === 'active') && !grantRevoked;
      return {
        id: row.id,
        tool: row.tool as CaptureTool,
        way: wayOf(row.tool as CaptureTool),
        fidelity: fidelityOf(row.tool as CaptureTool),
        state: !working ? 'stopped' : stat && Number(stat.chats) > 0 ? 'saving' : 'waiting',
        saving: row.saving,
        aiAllowed: row.aiAllowed,
        assistantActorId: row.assistantActorId,
        assistantDisplayName: assistants.get(row.assistantActorId) ?? '',
        connectorGrantId: row.connectorGrantId,
        token: token ? {
          id: token.id, secretPrefix: token.secretPrefix, expiresAt: iso(token.expiresAt), lastUsedAt: iso(token.lastUsedAt),
          revokedAt: iso(token.revokedAt), status: tokenStatus!,
        } : null,
        chats: Number(stat?.chats ?? 0),
        messages: Number(stat?.messages ?? 0),
        lastMessageAt: iso(stat?.last ?? null),
        createdByActorId: row.createdByActorId,
        createdAt: iso(row.createdAt),
        stoppedAt: iso(row.stoppedAt),
        stoppedByActorId: row.stoppedByActorId,
      } satisfies CaptureConnectionView;
    });
  }

  // ----- saved chats --------------------------------------------------------------------------------------------

  async listChats(ctx: RequestContext, page: CaptureChatsQuery): Promise<CaptureChatView[]> {
    requireCapability(ctx.actor, 'manage_connectors');
    await this.findConnection(this.db.orm, ctx, page.connection);
    const rows = await this.db.orm.select().from(captureChat)
      .where(and(eq(captureChat.connectionId, page.connection), eq(captureChat.workspaceId, ctx.workspace.id)))
      .orderBy(sql`${lastActivity} DESC`, desc(captureChat.id)).limit(page.limit).offset(page.offset);
    return this.chatViews(this.db.orm, rows);
  }

  /** "Show the newest messages now" (§2): the chat's waiting messages go into a revision at once. */
  async settleNow(ctx: RequestContext, chatId: string): Promise<CaptureChatView> {
    requireCapability(ctx.actor, 'manage_connectors');
    const row = await this.db.orm.transaction(async tx => {
      const chat = (await tx.select().from(captureChat).where(and(eq(captureChat.id, chatId), eq(captureChat.workspaceId, ctx.workspace.id)))
        .for('update'))[0];
      if (!chat) throw notFound('Saved chat');
      if (chat.state === 'deleted') throw conflict('capture_chat_deleted', 'This chat was deleted in POII; it is not brought back');
      await this.settle(tx, ctx, chat, 'later');
      return (await tx.select().from(captureChat).where(eq(captureChat.id, chat.id)))[0]!;
    });
    return (await this.chatViews(this.db.orm, [row]))[0]!;
  }

  private async chatViews(exec: Exec, rows: CaptureChatRow[]): Promise<CaptureChatView[]> {
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const waiting = new Map((await exec.select({ id: captureMessage.chatId, n: count() }).from(captureMessage)
      .where(and(inArray(captureMessage.chatId, ids), eq(captureMessage.state, 'waiting'))).groupBy(captureMessage.chatId)).map(w => [w.id, Number(w.n)]));
    const sourceIds = rows.map(r => r.sourceId).filter((s): s is string => !!s);
    const sources = new Map(sourceIds.length
      ? (await exec.select({ id: source.id, title: source.title, aiAllowed: source.aiAllowed }).from(source).where(inArray(source.id, sourceIds))).map(s => [s.id, s])
      : []);
    return rows.map(row => {
      const held = waiting.get(row.id) ?? 0;
      const src = row.sourceId ? sources.get(row.sourceId) : undefined;
      return {
        id: row.id,
        connectionId: row.connectionId,
        chat: row.chatKey,
        tool: row.tool as CaptureTool,
        fidelity: row.fidelity as CaptureChatView['fidelity'],
        state: row.state as CaptureChatView['state'],
        sourceId: row.sourceId,
        title: src?.title ?? null,
        aiAllowed: src ? src.aiAllowed : null,
        neverSendReason: row.neverSendReason as CaptureNeverSendReason | null,
        saves: savesOf(row.saves),
        messages: row.messageCount,
        characters: row.charCount,
        waiting: held,
        promptsWithoutAnswer: row.promptsWithoutAnswer,
        notSaved: {
          changed: row.notSavedChanged, too_large: row.notSavedTooLarge, deleted: row.notSavedDeleted, alone: row.notSavedAlone, limit: row.notSavedLimit,
        },
        firstMessageAt: iso(row.firstMessageAt),
        lastMessageAt: iso(row.lastMessageAt),
        lastSettledAt: iso(row.lastSettledAt),
        settlesBy: held ? iso(settlesBy(row)) : null,
        endedAt: iso(row.endedAt),
        createdAt: iso(row.createdAt),
      } satisfies CaptureChatView;
    });
  }

  // ----- the capture route (§3, §8, §9) -------------------------------------------------------------------------

  async capture(ctx: RequestContext, body: CaptureMessagesRequest): Promise<CaptureMessagesResponse> {
    // §9: the request's own size first: nothing of a request over the limits is saved.
    if (body.messages.length > CAPTURE_MAX_MESSAGES_PER_REQUEST) throw tooLarge(`this one has ${body.messages.length} messages`);
    const chars = body.messages.reduce((sum, m) => sum + m.text.length, 0);
    if (chars > CAPTURE_MAX_REQUEST_CHARS) throw tooLarge(`this one has ${chars.toLocaleString('en-US')} characters`);
    if (body.messages.some(m => m.text.includes('\u0000'))) throw badRequest('invalid_content', 'Message text may not contain NUL characters');
    const connection = await this.captureConnectionOf(ctx);
    if (connection.tool !== body.tool) {
      throw conflict('capture_chat_mismatch', 'This capture token saves chats of another tool', { tool: connection.tool });
    }
    const wait = this.limiter.hit(connection.id);
    if (wait !== null) throw new CaptureRateLimited(wait);

    // Set inside the transaction: a refusal answered once its counts are committed, and the source a new chat made.
    const after: { refusal: AppError | null; createdSource: SourceRow | null } = { refusal: null, createdSource: null };
    const reply = await this.db.orm.transaction(async tx => {
      // One request at a time per chat of a connection: two first messages of a new chat make one chat.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.capture:${connection.id}:${body.chat}`}))`);
      let chat = (await tx.select().from(captureChat)
        .where(and(eq(captureChat.connectionId, connection.id), eq(captureChat.toolChatId, body.chat))).for('update'))[0] ?? null;
      const now = new Date();
      if (!chat && !body.messages.length) {
        return { chat: null, sourceId: null, state: null, saved: 0, skipped: 0, refused: [], waiting: 0, totalMessages: 0 } satisfies CaptureMessagesResponse;
      }
      // §8: a chat deleted in POII is not brought back; §9: a chat at its limit saves nothing more. Both count.
      if (chat && (chat.state === 'deleted' || chat.state === 'limit')) {
        const deleted = chat.state === 'deleted';
        const n = body.messages.length;
        if (n) {
          await tx.update(captureChat).set(deleted
            ? { notSavedDeleted: sql`${captureChat.notSavedDeleted} + ${n}`, updatedAt: now }
            : { notSavedLimit: sql`${captureChat.notSavedLimit} + ${n}`, updatedAt: now }).where(eq(captureChat.id, chat.id));
          await audit(tx, ctx, deleted ? 'capture.dropped_deleted' : 'capture.message_refused', 'capture_chat', chat.id,
            deleted ? { dropped: n } : { reasons: { limit: n } });
        }
        after.refusal = deleted
          ? new AppError(409, 'capture_chat_deleted', 'This chat was deleted in POII; its new messages are not saved', { dropped: n })
          : new AppError(409, 'capture_chat_limit', 'This chat reached POII\'s limit; its new messages are counted, not saved', { counted: n });
        return null;
      }

      let isNew = false;
      if (!chat) {
        const created = await this.startChat(tx, ctx, connection, body, now);
        chat = created.chat;
        after.createdSource = created.source;
        isNew = true;
      }
      const sourceRow = (await tx.select().from(source).where(eq(source.id, chat.sourceId!)).for('update'))[0]!;

      // §6: the tool asks for more care; nothing it sends loosens a chat.
      const tighten: CaptureNeverSendReason[] = [];
      if (body.neverSend === true && !isNew && sourceRow.aiAllowed) tighten.push('tool');

      const outcome = await this.addMessages(tx, ctx, chat, body, now);
      if (outcome.neverSendPassage && sourceRow.aiAllowed && !tighten.length) tighten.push('passage');

      const changes: Partial<CaptureChatRow> = { updatedAt: now };
      if (body.saves) changes.saves = savesOf(body.saves);
      if (body.messages.length && chat.state === 'ended') { changes.state = 'saving'; changes.endedAt = null; }
      if (outcome.hitLimit) changes.state = 'limit';
      const endedNow = body.ended === true && (changes.state ?? chat.state) === 'saving';
      if (endedNow) { changes.state = 'ended'; changes.endedAt = now; }
      if (tighten.length && !chat.neverSendReason) changes.neverSendReason = tighten[0]!;
      chat = (await tx.update(captureChat).set(changes).where(eq(captureChat.id, chat.id)).returning())[0]!;
      if (tighten.length) {
        const changed = await this.sources.tightenForPolicy(tx, ctx, [sourceRow.id], { cause: `capture_${tighten[0]}`, captureChatId: chat.id });
        if (changed) await audit(tx, ctx, 'capture.never_send_tightened', 'capture_chat', chat.id, { reason: tighten[0], sourceId: sourceRow.id });
      }
      if (outcome.hitLimit) await audit(tx, ctx, 'capture.chat_limit', 'capture_chat', chat.id, { messages: chat.messageCount, characters: chat.charCount });
      if (endedNow) await audit(tx, ctx, 'capture.chat_ended', 'capture_chat', chat.id, { messages: chat.messageCount });
      const reasons = outcome.refused.reduce<Partial<Record<CaptureRefusedReason, number>>>((acc, r) => ({ ...acc, [r.reason]: (acc[r.reason] ?? 0) + 1 }), {});
      if (outcome.refused.length) await audit(tx, ctx, 'capture.message_refused', 'capture_chat', chat.id, { reasons });

      // When the readable copy follows (§2): with the first request, when the chat ends or reaches its limit, and when
      // 500 messages wait. Otherwise the settler writes it after 10 quiet minutes or 30 since the last revision.
      const waitingNow = await waitingCount(tx, chat.id);
      if (isNew) await this.settle(tx, ctx, chat, 'first', true);
      else if (chat.state === 'ended' || chat.state === 'limit' || waitingNow >= CAPTURE_MAX_WAITING_MESSAGES) await this.settle(tx, ctx, chat, 'later');
      const final = (await tx.select().from(captureChat).where(eq(captureChat.id, chat.id)))[0]!;
      return {
        chat: final.chatKey, sourceId: final.sourceId, state: final.state as CaptureMessagesResponse['state'], saved: outcome.saved,
        skipped: outcome.skipped, refused: outcome.refused, waiting: await waitingCount(tx, final.id), totalMessages: final.messageCount,
      } satisfies CaptureMessagesResponse;
    });
    if (after.refusal) throw after.refusal;
    // ADR-0015 §6: organising rules and link suggestions run on a new source, as on any other (a never-send project
    // filing tightens it). A listener that fails is audited and does not undo the chat.
    if (after.createdSource) await this.sources.afterCreated(ctx, after.createdSource);
    return reply!;
  }

  /** The capture connection of the calling capture token: 403 for any other caller, or a connection not saving. */
  private async captureConnectionOf(ctx: RequestContext): Promise<CaptureConnectionRow> {
    const details = ctx.actor.details ?? {};
    const scopes = Array.isArray(details.scopes) ? details.scopes : [];
    const tokenId = typeof details.tokenId === 'string' ? details.tokenId : null;
    const refuse = () => new AppError(403, 'capture_scope_required',
      'Saving chats takes a capture token, made when the tool is connected on the Assistants page');
    if (ctx.actor.kind !== 'agent_token' || !scopes.includes(CAPTURE_TOKEN_SCOPE) || !tokenId) throw refuse();
    const row = (await this.db.orm.select({ connection: captureConnection }).from(ownerToken)
      .innerJoin(captureConnection, eq(captureConnection.id, ownerToken.captureConnectionId))
      .where(and(eq(ownerToken.id, tokenId), eq(ownerToken.workspaceId, ctx.workspace.id), eq(ownerToken.actorId, ctx.actor.id))))[0];
    if (!row) throw refuse();
    if (row.connection.stoppedAt || !row.connection.saving) {
      throw new AppError(403, 'capture_off', 'Saving is switched off for this tool; switch it on again on the Assistants page');
    }
    return row.connection;
  }

  /** A new saved chat: its row and its source (kind `import`). Its first revision follows from settle(). */
  private async startChat(tx: Exec, ctx: RequestContext, connection: CaptureConnectionRow, body: CaptureMessagesRequest, now: Date) {
    const tool = connection.tool as CaptureTool;
    let chatKey = newChatKey();
    for (let i = 0; i < 5; i++) {
      const taken = (await tx.select({ id: captureChat.id }).from(captureChat)
        .where(and(eq(captureChat.connectionId, connection.id), eq(captureChat.chatKey, chatKey))))[0];
      if (!taken) break;
      chatKey = newChatKey();
    }
    const chatId = newId();
    const project = body.project ? oneLine(body.project, 200) : '';
    const reason: CaptureNeverSendReason | null = !connection.aiAllowed ? 'connection' : body.neverSend === true ? 'tool' : null;
    const origin: Record<string, unknown> = {
      importedFrom: CAPTURE_ORIGIN, formatVersion: CAPTURE_ORIGIN_FORMAT_VERSION, tool, fidelity: fidelityOf(tool), way: wayOf(tool),
      captureConnectionId: connection.id, captureChatId: chatId, chatKey,
      ...(project ? { project } : {}), ...(body.hookVersion !== undefined ? { hookVersion: body.hookVersion } : {}),
    };
    const title = captureTitle({ tool, toolChatId: body.chat, project: project || null, chatKey });
    const row = (await tx.insert(source).values({
      id: chatId, workspaceId: ctx.workspace.id, title, kind: 'import', mediaType: 'text/markdown', origin, originKey: `${CAPTURE_ORIGIN}:${chatId}`,
      aiAllowed: reason === null, createdByActorId: ctx.actor.id,
    }).returning())[0]!;
    const chat = (await tx.insert(captureChat).values({
      id: chatId, workspaceId: ctx.workspace.id, connectionId: connection.id, tool, fidelity: fidelityOf(tool), toolChatId: body.chat, chatKey,
      sourceId: chatId, assistantActorId: connection.assistantActorId, createdByActorId: ctx.actor.id, state: 'saving', neverSendReason: reason,
      saves: savesOf(body.saves ?? SAVES_ORDER), createdAt: now, updatedAt: now,
    }).returning())[0]!;
    await audit(tx, ctx, 'capture.chat_started', 'capture_chat', chatId, {
      connectionId: connection.id, sourceId: chatId, tool, fidelity: fidelityOf(tool), aiAllowed: reason === null, neverSendReason: reason,
    });
    return { chat, source: row };
  }

  /** Each message of the request, in order (§8): new, nothing new, or refused; held until it settles. */
  private async addMessages(tx: Exec, ctx: RequestContext, chat: CaptureChatRow, body: CaptureMessagesRequest, now: Date) {
    const out = { saved: 0, skipped: 0, refused: [] as CaptureRefusedMessage[], hitLimit: false, neverSendPassage: false };
    if (!body.messages.length) return out;
    let seq = Number((await tx.select({ n: max(captureMessage.seq) }).from(captureMessage).where(eq(captureMessage.chatId, chat.id)))[0]?.n ?? 0);
    let chars = chat.charCount;
    let held = chat.messageCount;
    let atLimit = false;
    const counts = { changed: 0, too_large: 0, limit: 0 };
    let first: Date | null = null;
    for (const message of body.messages) {
      const sha = sha256Hex(message.text);
      const same = (await tx.select({ id: captureMessage.id, sha: captureMessage.textSha256 }).from(captureMessage)
        .where(and(eq(captureMessage.chatId, chat.id), eq(captureMessage.messageKey, message.key))))[0];
      if (same) {
        if (same.sha === sha) out.skipped++;
        else { out.refused.push({ key: message.key, reason: 'changed' }); counts.changed++; }
        continue;
      }
      if (body.catchUp === true) {
        // §8: the end-of-session check sends what the transcript holds; a message the chat holds by role and text is nothing
        // new. One dropped as an answer without its prompt does not count: the catch-up may bring that prompt now.
        const match = (await tx.select({ id: captureMessage.id, catchUpTurn: captureMessage.catchUpTurn }).from(captureMessage)
          .where(and(eq(captureMessage.chatId, chat.id), eq(captureMessage.role, message.role), eq(captureMessage.textSha256, sha),
            ne(captureMessage.state, 'dropped')))
          .orderBy(asc(captureMessage.seq)).limit(1))[0];
        if (match) {
          const turn = message.role === 'person' ? turnOfPrompt(message.key) : null;
          if (turn && !match.catchUpTurn) await tx.update(captureMessage).set({ catchUpTurn: turn }).where(eq(captureMessage.id, match.id));
          out.skipped++;
          continue;
        }
      }
      if (atLimit) { out.refused.push({ key: message.key, reason: 'limit' }); counts.limit++; continue; }
      const length = message.text.length;
      const overLimit = length > this.settings.maxMessageChars;
      const counted = overLimit ? 0 : length;
      if (chars + counted > this.settings.maxChatChars) {
        atLimit = true;
        out.hitLimit = true;
        out.refused.push({ key: message.key, reason: 'limit' });
        counts.limit++;
        continue;
      }
      seq++;
      await tx.insert(captureMessage).values({
        id: newId(), chatId: chat.id, workspaceId: chat.workspaceId, createdByActorId: ctx.actor.id, seq, messageKey: message.key, role: message.role,
        state: 'waiting', text: overLimit ? null : message.text, textSha256: sha, charCount: length, overLimit,
        promptKey: message.role === 'assistant' ? await this.promptKeyOf(tx, chat.id, message.key) : null,
        withheldLines: message.redaction?.withheldLines ?? 0, redactionPatterns: [...new Set(message.redaction?.patterns ?? [])],
        statedAt: message.at ? new Date(message.at) : null, arrivedAt: now,
      });
      if (overLimit) { out.refused.push({ key: message.key, reason: 'too_large' }); counts.too_large++; }
      out.saved++;
      chars += counted;
      held++;
      first ??= now;
      // §6: a message copying a passage of a never-send source makes the chat never-send (best effort, as Ask POII's check).
      if (!overLimit && !out.neverSendPassage && await messageNeverSend(tx, chat.workspaceId, message.text, null)) out.neverSendPassage = true;
    }
    await tx.update(captureChat).set({
      messageCount: held, charCount: chars,
      notSavedChanged: sql`${captureChat.notSavedChanged} + ${counts.changed}`,
      notSavedTooLarge: sql`${captureChat.notSavedTooLarge} + ${counts.too_large}`,
      notSavedLimit: sql`${captureChat.notSavedLimit} + ${counts.limit}`,
      ...(first ? { firstMessageAt: chat.firstMessageAt ?? first, lastMessageAt: now } : {}),
    }).where(eq(captureChat.id, chat.id));
    return out;
  }

  /**
   * The prompt an answer belongs to (§3): the prompt of its own turn (`<turn>/answer/…` → `<turn>/prompt`), or, for an
   * answer of the catch-up, the held prompt that turn's prompt matched by text. Null for a key without a turn.
   */
  private async promptKeyOf(tx: Exec, chatId: string, key: string): Promise<string | null> {
    const turn = turnOfAnswer(key);
    if (!turn) return null;
    const own = `${turn}/prompt`;
    const held = (await tx.select({ key: captureMessage.messageKey }).from(captureMessage)
      .where(and(eq(captureMessage.chatId, chatId), eq(captureMessage.role, 'person'), eq(captureMessage.messageKey, own))))[0];
    if (held) return own;
    const matched = (await tx.select({ key: captureMessage.messageKey }).from(captureMessage)
      .where(and(eq(captureMessage.chatId, chatId), eq(captureMessage.role, 'person'), eq(captureMessage.catchUpTurn, turn))).limit(1))[0];
    return matched?.key ?? own;
  }

  // ----- settling (§2) --------------------------------------------------------------------------------------------

  /**
   * Writes the chat's waiting messages into a new revision of its source, in the order the tool stated them (then by
   * arrival), each block appended after the text before it, and clears their stored text. An answer whose prompt the
   * chat never received is dropped and counted (§3), unless the tool sends answers only; with the first request it
   * waits instead, since its prompt may still be on its way. `force` writes the first revision even with no message.
   */
  private async settle(tx: Exec, ctx: RequestContext, chat: CaptureChatRow, mode: SettleMode, force = false): Promise<SettleResult> {
    const none: SettleResult = { settled: 0, dropped: 0, revisionId: null };
    if (!chat.sourceId) return none;
    const src = (await tx.select().from(source).where(eq(source.id, chat.sourceId)).for('update'))[0];
    if (!src) return none;
    const latest = (await tx.select({ id: sourceRevision.id, revisionNo: sourceRevision.revisionNo, contentText: sourceRevision.contentText })
      .from(sourceRevision).where(eq(sourceRevision.sourceId, src.id)).orderBy(desc(sourceRevision.revisionNo)).limit(1))[0] ?? null;
    const waiting = await tx.select().from(captureMessage).where(and(eq(captureMessage.chatId, chat.id), eq(captureMessage.state, 'waiting')))
      .orderBy(sql`coalesce(${captureMessage.statedAt}, ${captureMessage.arrivedAt})`, asc(captureMessage.seq));
    const saves = savesOf(chat.saves);
    const promptKeys = [...new Set(waiting.map(m => m.promptKey).filter((k): k is string => !!k))];
    const heldPrompts = new Set(promptKeys.length
      ? (await tx.select({ key: captureMessage.messageKey }).from(captureMessage)
        .where(and(eq(captureMessage.chatId, chat.id), eq(captureMessage.role, 'person'), inArray(captureMessage.messageKey, promptKeys),
          ne(captureMessage.state, 'dropped')))).map(r => r.key)
      : []);
    const keep: CaptureMessageRow[] = [];
    const drop: CaptureMessageRow[] = [];
    for (const m of waiting) {
      const alone = m.role === 'assistant' && m.promptKey !== null && saves.includes('prompts') && !heldPrompts.has(m.promptKey);
      if (!alone) keep.push(m);
      else if (mode === 'later') drop.push(m);
    }
    const limitNote = chat.state === 'limit' && !(latest?.contentText ?? '').trimEnd().endsWith(CHAT_LIMIT_NOTE);
    const now = new Date();
    if (drop.length) {
      await tx.update(captureMessage).set({ state: 'dropped', droppedReason: 'alone', text: null })
        .where(inArray(captureMessage.id, drop.map(m => m.id)));
    }
    if (!keep.length && !limitNote && !(force && !latest)) {
      if (drop.length) {
        await tx.update(captureChat).set({ notSavedAlone: sql`${captureChat.notSavedAlone} + ${drop.length}`, updatedAt: now })
          .where(eq(captureChat.id, chat.id));
      }
      return { settled: 0, dropped: drop.length, revisionId: null };
    }
    const assistantName = (await tx.select({ name: actor.displayName }).from(actor).where(eq(actor.id, chat.assistantActorId)))[0]?.name ?? '';
    const lastStated = (await tx.select({ at: max(captureMessage.statedAt) }).from(captureMessage)
      .where(and(eq(captureMessage.chatId, chat.id), eq(captureMessage.state, 'settled'))))[0]?.at ?? null;
    const tool = chat.tool as CaptureTool;
    const blocks: CaptureBlock[] = keep.map((m, i) => ({
      messageNo: chat.lastMessageNo + i + 1,
      role: m.role as CaptureBlock['role'],
      speaker: captureSpeaker(tool, m.role as CaptureBlock['role'], assistantName),
      at: m.statedAt,
      text: m.overLimit ? null : m.text ?? '',
      notes: [
        ...(m.overLimit ? [overLimitNote(m.charCount, this.settings.maxMessageChars)] : []),
        ...(lastStated && m.statedAt && m.statedAt < lastStated ? [ARRIVED_LATE_NOTE] : []),
      ],
    }));
    const base = latest?.contentText ?? captureHeader({ title: src.title, tool, chatKey: chat.chatKey, saves });
    const { text, placed } = appendCaptureBlocks(base, blocks, limitNote ? [CHAT_LIMIT_NOTE] : []);
    if (latest && (!text.startsWith(latest.contentText) || text.length <= latest.contentText.length)) {
      throw new AppError(500, 'internal', 'A saved chat\'s revision must start with the one before');
    }
    const revision = await this.writeRevision(tx, ctx, src, latest ? latest.revisionNo + 1 : 1, text, chat.createdByActorId);
    for (const [i, m] of keep.entries()) {
      const place = placed[i]!;
      await tx.update(captureMessage).set({
        state: 'settled', text: null, messageNo: place.messageNo, revisionId: revision.id, startChar: place.startChar, endChar: place.endChar, settledAt: now,
      }).where(eq(captureMessage.id, m.id));
    }
    const promptsWithoutAnswer = saves.includes('answers') ? await this.promptsWithoutAnswer(tx, chat) : 0;
    await tx.update(captureChat).set({
      lastMessageNo: chat.lastMessageNo + keep.length, lastSettledRevisionId: revision.id, lastSettledAt: now, promptsWithoutAnswer,
      notSavedAlone: sql`${captureChat.notSavedAlone} + ${drop.length}`, updatedAt: now,
    }).where(eq(captureChat.id, chat.id));
    return { settled: keep.length, dropped: drop.length, revisionId: revision.id };
  }

  /** Settled prompts that got no answer (§5's gaps), counting the newest only once the chat ended or went on past it. */
  private async promptsWithoutAnswer(tx: Exec, chat: CaptureChatRow): Promise<number> {
    const ended = chat.state === 'ended' || chat.state === 'stopped' || chat.state === 'limit';
    const rows = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ${captureMessage} p
      WHERE p.chat_id = ${chat.id} AND p.role = 'person' AND p.state = 'settled'
        AND NOT EXISTS (SELECT 1 FROM ${captureMessage} a WHERE a.chat_id = p.chat_id AND a.role = 'assistant'
          AND a.state <> 'dropped' AND a.prompt_key = p.message_key)
        AND (${ended}::boolean OR EXISTS (SELECT 1 FROM ${captureMessage} q WHERE q.chat_id = p.chat_id AND q.role = 'person' AND q.seq > p.seq))`);
    return Number(rows.rows[0]?.n ?? 0);
  }

  /**
   * One revision of a saved chat's source, with its passages and its arrival; the passages of older revisions go, as
   * the newest holds every one of them unchanged (the text only appends, as an Ask POII chat's). No original bytes are
   * stored: the text is POII's own rendering, held in the revision. Evidence marked on an earlier revision re-anchors.
   */
  private async writeRevision(tx: Exec, ctx: RequestContext, src: SourceRow, revisionNo: number, text: string, actorId: string) {
    const id = newId();
    const contentSha256 = sha256Hex(text);
    const byteLength = Buffer.byteLength(text, 'utf8');
    await tx.insert(sourceRevision).values({
      id, sourceId: src.id, revisionNo, contentText: text, contentSha256, byteLength, lineCount: countLines(text), storageKey: null,
      createdByActorId: actorId, normalisedSha256: normalisedSha256(text),
    });
    await writePassages(tx, {
      id, sourceId: src.id, workspaceId: src.workspaceId, contentText: text, origin: src.origin, title: src.title, createdByActorId: actorId,
    });
    await tx.delete(sourcePassage).where(and(eq(sourcePassage.sourceId, src.id), ne(sourcePassage.revisionId, id)));
    await tx.delete(sourceIdentifier).where(and(eq(sourceIdentifier.sourceId, src.id), ne(sourceIdentifier.revisionId, id)));
    // ADR-0020 §8: the passages of a never-send source are never-send passages.
    if (!src.aiAllowed) await keepNeverSendFlags(tx, { sourceIds: [src.id] });
    await tx.insert(sourceArrival).values({
      id: newId(), workspaceId: src.workspaceId, sourceId: src.id, revisionId: id, outcome: revisionNo === 1 ? 'created' : 'revision_added', actorId,
      requestId: ctx.requestId ?? null, kind: src.kind, title: src.title, fileName: null, originKey: src.originKey, origin: {}, contentSha256, byteLength,
      aiAllowedRequested: src.aiAllowed,
    });
    if (revisionNo === 1) {
      await audit(tx, ctx, 'source.created', 'source', src.id, {
        kind: src.kind, contentSha256, byteLength, aiAllowed: src.aiAllowed, originKey: src.originKey,
      });
    } else {
      const reanchored = await this.sources.reanchorEvidence(tx, ctx, src.id, id, revisionNo, text);
      await audit(tx, ctx, 'source.revision_added', 'source', src.id, { revisionId: id, revisionNo, contentSha256, reanchored });
    }
    return { id, contentSha256, byteLength };
  }

  /**
   * The settler's sweep (capture-settler.ts): every chat whose waiting messages are due (§2: 10 minutes without a new
   * message, 30 minutes since its last revision, or a chat that ended or stopped) settles, one transaction per chat. A
   * chat another process is settling is skipped (its row is locked). Returns how many chats settled.
   */
  async settleDue(now: Date = new Date()): Promise<number> {
    const quiet = addMinutes(now, -CAPTURE_QUIET_MINUTES);
    const every = addMinutes(now, -CAPTURE_SETTLE_EVERY_MINUTES);
    const due = await this.db.orm.select({ id: captureChat.id }).from(captureChat)
      .where(and(
        ne(captureChat.state, 'deleted'), isNotNull(captureChat.sourceId),
        sql`EXISTS (SELECT 1 FROM ${captureMessage} m WHERE m.chat_id = ${captureChat.id} AND m.state = 'waiting')`,
        sql`(${captureChat.lastMessageAt} <= ${quiet} OR coalesce(${captureChat.lastSettledAt}, ${captureChat.createdAt}) <= ${every}
          OR ${captureChat.state} IN ('ended', 'stopped', 'limit'))`,
      ))
      .orderBy(asc(captureChat.lastMessageAt)).limit(SETTLE_BATCH);
    let settled = 0;
    for (const { id } of due) {
      const done = await this.db.orm.transaction(async tx => {
        const chat = (await tx.select().from(captureChat).where(eq(captureChat.id, id)).for('update', { skipLocked: true }))[0];
        if (!chat || chat.state === 'deleted') return false;
        const ctx = await this.contextOf(tx, chat);
        if (!ctx) return false;
        const result = await this.settle(tx, ctx, chat, 'later');
        return result.revisionId !== null || result.dropped > 0;
      });
      if (done) settled++;
    }
    return settled;
  }

  /** The request context a sweep acts in: the actor that started the chat, in its workspace. */
  private async contextOf(exec: Exec, chat: CaptureChatRow): Promise<RequestContext | null> {
    const row = (await exec.select({ actor, workspace: { id: workspace.id, name: workspace.name } }).from(actor)
      .innerJoin(workspace, eq(workspace.id, actor.workspaceId)).where(eq(actor.id, chat.createdByActorId)))[0];
    return row ? { actor: row.actor, workspace: row.workspace, requestId: v7() } : null;
  }
}

function tokenState(token: OwnerTokenRow, now: Date): 'active' | 'expired' | 'revoked' {
  return token.revokedAt ? 'revoked' : token.expiresAt.getTime() <= now.getTime() ? 'expired' : 'active';
}

/** When a chat's waiting messages show at the latest: 10 quiet minutes, or 30 since the last revision. */
export function settlesBy(chat: Pick<CaptureChatRow, 'lastMessageAt' | 'lastSettledAt' | 'createdAt'>): Date {
  const quiet = addMinutes(chat.lastMessageAt ?? chat.createdAt, CAPTURE_QUIET_MINUTES);
  const every = addMinutes(chat.lastSettledAt ?? chat.createdAt, CAPTURE_SETTLE_EVERY_MINUTES);
  return quiet < every ? quiet : every;
}

async function waitingCount(exec: Exec, chatId: string): Promise<number> {
  const row = (await exec.select({ n: count() }).from(captureMessage).where(and(eq(captureMessage.chatId, chatId), eq(captureMessage.state, 'waiting'))))[0];
  return Number(row?.n ?? 0);
}
