// Read-only share links (ADR-0016 §6, slice 2; ADR-0015 §9; docs/api.md "Share links").
// The owner makes a link to one item: a conversation with its marks, a record's story, the current picture, or a stored
// context pack. Its secret is random, shown once, and stored only as its SHA-256. A link expires (30 days by default,
// at most 365), can be revoked, leaves out never-send material unless the owner includes it for that link, and every
// successful read is logged with a coarse client class. The public read resolves no actor: the secret is the only
// credential, and everything it reads stays inside the link's workspace.
import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  SHARE_LINK_DEFAULT_DAYS, SHARE_LINK_MAX_DAYS, SHARE_VIEWER_AGENT_HEADER,
  type CreatedShareLinkResponse, type CreateShareLinkRequest, type ListShareLinksQuery, type SharedItem, type ShareLinkState,
  type ShareLinkView, type ShareViewEntry,
} from '@poii/contracts';
import { and, count, desc, eq, inArray, isNull, max } from 'drizzle-orm';
import type { z } from 'zod';
import { clientAddress, sha256 } from '../../adapters/identity-secrets.js';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import { headerValue, type PoiiRequest, type RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS, STORAGE_PORT } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { shareLink, shareLinkView, type ShareLinkRow } from '../../db/schema/index.js';
import type { ExportRunRow, Exec } from '../../db/types.js';
import type { StoragePort } from '../../ports/storage.js';
import { loadedTargetName, targetNames, type ShareTargetName } from './share-link-names.js';
import { ShareRateLimits } from './share-rate-limit.js';
import { viewerClient } from './share-viewer-client.js';
import { buildSharedItem, loadTarget, neverSendReason, shareWithheld, targetGone, type ShareTarget } from './shared-item.js';

type CreateShareLink = z.output<typeof CreateShareLinkRequest>;
type ListShareLinks = z.output<typeof ListShareLinksQuery>;

const DAY_MS = 86_400_000;
/** The link's secret: a recognisable prefix and 32 random bytes, base64url. Never the shape of another secret. */
export const SHARE_LINK_PREFIX = 'poii_shr_';
const SHARE_LINK_PATTERN = /^poii_shr_[A-Za-z0-9_-]{43}$/;
export const newShareSecret = (): string => `${SHARE_LINK_PREFIX}${randomBytes(32).toString('base64url')}`;
/** Where the web app shows a shared item (the only place the secret is ever written). */
export const sharePath = (secret: string) => `/s/${secret}`;
/** Most links `GET /v1/share-links` lists. */
export const SHARE_LINKS_LIST_LIMIT = 500;

const linkNotFound = () => new AppError(404, 'share_link_not_found', 'This shared link is not valid');

export function shareLinkState(row: Pick<ShareLinkRow, 'revokedAt' | 'expiresAt'>, now = new Date()): ShareLinkState {
  if (row.revokedAt) return 'revoked';
  return row.expiresAt.getTime() <= now.getTime() ? 'expired' : 'active';
}

export function toShareLinkView(
  row: ShareLinkRow,
  name: ShareTargetName,
  views: { count: number; last: Date | null } = { count: 0, last: null },
  now = new Date(),
): ShareLinkView {
  return {
    id: row.id,
    kind: row.kind,
    targetId: row.targetId,
    projectId: row.projectId,
    ...name,
    includeNeverSend: row.includeNeverSend,
    state: shareLinkState(row, now),
    createdAt: iso(row.createdAt),
    createdByActorId: row.createdByActorId,
    expiresAt: iso(row.expiresAt),
    revokedAt: iso(row.revokedAt),
    revokedByActorId: row.revokedByActorId,
    viewCount: views.count,
    lastViewedAt: iso(views.last),
  };
}

/**
 * Revokes every live link one person created (people.service, when the person is removed): in the caller's
 * transaction, each audited as `share_link.revoked`. Returns how many.
 */
export async function revokeLinksCreatedBy(tx: Exec, ctx: RequestContext, actorId: string, at: Date): Promise<number> {
  const live = await tx.update(shareLink).set({ revokedAt: at, revokedByActorId: ctx.actor.id })
    .where(and(eq(shareLink.workspaceId, ctx.workspace.id), eq(shareLink.createdByActorId, actorId), isNull(shareLink.revokedAt)))
    .returning({ id: shareLink.id, kind: shareLink.kind, targetId: shareLink.targetId });
  for (const link of live) {
    await audit(tx, ctx, 'share_link.revoked', 'share_link', link.id, { kind: link.kind, targetId: link.targetId, cause: 'member_removed' });
  }
  return live.length;
}

@Injectable()
export class ShareLinksService {
  private readonly limits = new ShareRateLimits();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(SETTINGS) private readonly settings: Settings,
  ) {}

  /**
   * A new link. The target must exist in the caller's workspace (404); a context pack must be a stored pack (409
   * not_a_context_pack); a story needs a confirmed record (409 not_confirmed); without `includeNeverSend`, a target that is itself never-send is 409 share_never_send.
   * The response is the only place the secret ever appears.
   */
  async create(ctx: RequestContext, input: CreateShareLink): Promise<CreatedShareLinkResponse> {
    requireCapability(ctx.actor, 'share');
    // Including never-send material is as strong as loosening a project's never-send default: `delete`, the owner's.
    if (input.includeNeverSend) requireCapability(ctx.actor, 'delete');
    const now = new Date();
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : new Date(now.getTime() + SHARE_LINK_DEFAULT_DAYS * DAY_MS);
    if (expiresAt.getTime() <= now.getTime()) {
      throw badRequest('invalid_expiry', 'expiresAt must be in the future', { expiresAt: expiresAt.toISOString() });
    }
    if (expiresAt.getTime() > now.getTime() + SHARE_LINK_MAX_DAYS * DAY_MS) {
      throw badRequest('invalid_expiry', `expiresAt must be at most ${SHARE_LINK_MAX_DAYS} days ahead`, { expiresAt: expiresAt.toISOString(), maxDays: SHARE_LINK_MAX_DAYS });
    }
    const target: ShareTarget = { workspaceId: ctx.workspace.id, kind: input.kind, targetId: input.targetId ?? null, projectId: input.projectId ?? null };
    const loaded = await loadTarget(this.db.orm, this.storage, target, (run: ExportRunRow) => {
      throw conflict('not_a_context_pack', 'Only a stored context pack can be shared (not a backup or the agent-instructions export)', {
        exportRunId: run.id, kind: run.kind,
      });
    });
    if (!loaded) throw notFound(({ conversation: 'Source', story: 'Record', picture: 'Project', context_pack: 'Export' } as const)[input.kind]);
    // The owner's rule: AI output is a candidate until a person confirms it, so only a confirmed record's story leaves
    // the workspace (a conversation's marks and the picture leave candidates out the same way).
    if (loaded.kind === 'story' && loaded.record.reviewState !== 'confirmed') {
      throw conflict('not_confirmed', "Only a confirmed record's story can be shared; a candidate is not shown until a person confirms it", {
        recordId: loaded.record.id, reviewState: loaded.record.reviewState,
      });
    }
    if (!input.includeNeverSend) {
      const reason = await neverSendReason(this.db.orm, ctx.workspace.id, loaded);
      if (reason) {
        throw conflict('share_never_send', 'This item is never-send material; share it only by including never-send material in the link', {
          kind: input.kind, ...reason,
        });
      }
    }
    const secret = newShareSecret();
    const row = await this.db.orm.transaction(async tx => {
      const created = (await tx.insert(shareLink).values({
        id: newId(), workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, kind: input.kind, targetId: target.targetId,
        projectId: target.projectId, secretSha256: sha256(secret), includeNeverSend: input.includeNeverSend, expiresAt,
      }).returning())[0]!;
      await audit(tx, ctx, 'share_link.created', 'share_link', created.id, {
        kind: created.kind, targetId: created.targetId, projectId: created.projectId, expiresAt: expiresAt.toISOString(),
        includeNeverSend: created.includeNeverSend,
      });
      return created;
    });
    return { link: toShareLinkView(row, loadedTargetName(loaded)), path: sharePath(secret) };
  }

  /** The workspace's links, newest first, with what their items are called now and their view counts. Never a secret. */
  async list(ctx: RequestContext, query: ListShareLinks): Promise<ShareLinkView[]> {
    requireCapability(ctx.actor, 'share');
    const rows = await this.db.orm.select().from(shareLink).where(and(
      eq(shareLink.workspaceId, ctx.workspace.id),
      query.kind ? eq(shareLink.kind, query.kind) : undefined,
      query.targetId ? eq(shareLink.targetId, query.targetId) : undefined,
    )).orderBy(desc(shareLink.createdAt), desc(shareLink.id)).limit(SHARE_LINKS_LIST_LIMIT);
    if (!rows.length) return [];
    const [counted, names] = await Promise.all([
      this.db.orm.select({ id: shareLinkView.shareLinkId, n: count(), last: max(shareLinkView.viewedAt) }).from(shareLinkView)
        .where(and(eq(shareLinkView.workspaceId, ctx.workspace.id), inArray(shareLinkView.shareLinkId, rows.map(r => r.id))))
        .groupBy(shareLinkView.shareLinkId),
      targetNames(this.db.orm, ctx.workspace.id, rows),
    ]);
    const by = new Map(counted.map(c => [c.id, { count: Number(c.n), last: c.last ? new Date(c.last) : null }]));
    const now = new Date();
    return rows.map(r => toShareLinkView(r, names.get(r.id)!, by.get(r.id), now));
  }

  /** One link's views, newest first: the time and the client class, nothing else. */
  async views(ctx: RequestContext, id: string, limit: number): Promise<ShareViewEntry[]> {
    requireCapability(ctx.actor, 'share');
    await this.findInWorkspace(ctx, id);
    const rows = await this.db.orm.select({ viewedAt: shareLinkView.viewedAt, client: shareLinkView.client }).from(shareLinkView)
      .where(and(eq(shareLinkView.workspaceId, ctx.workspace.id), eq(shareLinkView.shareLinkId, id)))
      .orderBy(desc(shareLinkView.viewedAt), desc(shareLinkView.id)).limit(limit);
    return rows.map(r => ({ viewedAt: iso(r.viewedAt), client: r.client }));
  }

  /** Stops a link: it answers 410 share_link_revoked from the next request on. Revoking twice is a no-op. */
  async revoke(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'share');
    await this.db.orm.transaction(async tx => {
      const row = (await tx.select().from(shareLink)
        .where(and(eq(shareLink.id, id), eq(shareLink.workspaceId, ctx.workspace.id))).for('update'))[0];
      if (!row) throw notFound('Share link');
      if (row.revokedAt) return;
      await tx.update(shareLink).set({ revokedAt: new Date(), revokedByActorId: ctx.actor.id }).where(eq(shareLink.id, id));
      await audit(tx, ctx, 'share_link.revoked', 'share_link', id, { kind: row.kind, targetId: row.targetId });
    });
  }

  /**
   * Public: the shared item. Rate-limited per client address and per link (429 rate_limited); 404 share_link_not_found;
   * 410 share_link_revoked, share_link_expired, share_link_target_gone, share_link_withheld. A successful read writes one
   * view row with the client class of the visitor's user agent (`x-poii-viewer-agent`, else `user-agent`).
   */
  async read(secret: string, request: PoiiRequest): Promise<SharedItem> {
    const { trustProxy, clientIpHeader } = this.settings.auth;
    this.limits.address(clientAddress(request.headers, request.socket?.remoteAddress, trustProxy, clientIpHeader) ?? 'unknown');
    const link = await this.find(secret);
    if (!link) throw linkNotFound();
    this.limits.link(link.id);
    if (link.revokedAt) throw new AppError(410, 'share_link_revoked', 'This shared link was revoked');
    const now = new Date();
    if (link.expiresAt.getTime() <= now.getTime()) throw new AppError(410, 'share_link_expired', 'This shared link has expired');
    const exec = this.db.orm;
    const loaded = await loadTarget(exec, this.storage, link, () => {
      throw targetGone();
    });
    if (!loaded) throw targetGone();
    // Checked on every read, so marking something never-send takes effect at once.
    if (!link.includeNeverSend && await neverSendReason(exec, link.workspaceId, loaded)) throw shareWithheld();
    const item = await buildSharedItem(exec, link.workspaceId, loaded, link.includeNeverSend, link.expiresAt);
    const agent = headerValue(request, SHARE_VIEWER_AGENT_HEADER) ?? headerValue(request, 'user-agent');
    await exec.insert(shareLinkView).values({ id: newId(), workspaceId: link.workspaceId, shareLinkId: link.id, viewedAt: now, client: viewerClient(agent) });
    return item;
  }

  private async findInWorkspace(ctx: RequestContext, id: string): Promise<ShareLinkRow> {
    const row = (await this.db.orm.select().from(shareLink).where(and(eq(shareLink.id, id), eq(shareLink.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Share link');
    return row;
  }

  /** The link a secret names, by its SHA-256; a secret of the wrong shape names none. */
  private async find(secret: string): Promise<ShareLinkRow | undefined> {
    if (!SHARE_LINK_PATTERN.test(secret)) return undefined;
    return (await this.db.orm.select().from(shareLink).where(eq(shareLink.secretSha256, sha256(secret))))[0];
  }
}
