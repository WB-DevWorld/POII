// Passwords of the people in a workspace (ADR-0009 Amendment 1): whether the caller has one, a reset link an owner makes
// for a member, and the public use of such a link. The rules are in auth/password-reset.ts; changing one's own password is
// Better Auth's POST /v1/auth/change-password. Attempts are limited in this process, like sign-in.
import { Inject, Injectable } from '@nestjs/common';
import type { CreatedPasswordResetResponse, CreatePasswordResetRequest, MyPasswordResponse, PasswordResetCheck } from '@poii/contracts';
import { BetterAuthIdentity } from '../../adapters/better-auth.identity.js';
import { clientAddress } from '../../adapters/identity-secrets.js';
import { OwnerTokenIdentity } from '../../adapters/owner-token.identity.js';
import {
  checkResetLink, hasLocalPassword, makeResetLink, passwordResetNotValid, passwordResetPath, useResetLink,
} from '../../auth/password-reset.js';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import type { PoiiRequest, RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT, SETTINGS } from '../../common/tokens.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import type { IdentityPort } from '../../ports/identity.js';
import { AiCapsService, PasswordAttempts } from '../ai/ai-caps.service.js';

/** Setting a password with a link: as many tries per address as sign-in and change-password have. */
export const RESET_USES = { limit: 3, windowMs: 10_000 };
/** Opening a link's page: per address. */
export const RESET_CHECKS = { limit: 30, windowMs: 10_000 };
/** Making links: per person who makes them. */
export const RESET_LINKS_MADE = { limit: 30, windowMs: 60_000 };

/** 429 rate_limited; the controller sets Retry-After. */
export class PasswordResetRateLimited extends AppError {
  constructor(public readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', 'Too many attempts; wait a moment and try again', { retryAfterSeconds });
  }
}

const needLocalSignin = () => new AppError(409, 'password_reset_needs_local_signin',
  'Resetting a password needs password sign-in (POII_IDENTITY_ADAPTER=local-signin)');

@Injectable()
export class PasswordResetService {
  private readonly uses = new PasswordAttempts(RESET_USES.limit, RESET_USES.windowMs);
  private readonly checks = new PasswordAttempts(RESET_CHECKS.limit, RESET_CHECKS.windowMs);
  private readonly made = new PasswordAttempts(RESET_LINKS_MADE.limit, RESET_LINKS_MADE.windowMs);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
    @Inject(AiCapsService) private readonly caps: AiCapsService,
  ) {}

  /** Better Auth behind the identity port, or null under local-owner. */
  private signIn(): BetterAuthIdentity | null {
    const inner = this.identity instanceof OwnerTokenIdentity ? this.identity.inner : this.identity;
    return inner instanceof BetterAuthIdentity ? inner : null;
  }

  private limit(attempts: PasswordAttempts, key: string): void {
    const wait = attempts.take([key]);
    if (wait !== null) throw new PasswordResetRateLimited(wait);
  }

  private addressOf(request: PoiiRequest): string {
    const { trustProxy, clientIpHeader } = this.settings.auth;
    return clientAddress(request.headers, request.socket?.remoteAddress, trustProxy, clientIpHeader) ?? 'unknown';
  }

  /** Whether the caller signs in with a POII password; false for a token, under local-owner and for another way in. */
  async mine(ctx: RequestContext): Promise<MyPasswordResponse> {
    requireCapability(ctx.actor, 'read');
    return { hasPassword: ctx.actor.kind === 'person' && this.signIn() !== null && await hasLocalPassword(this.db.orm, ctx.actor.id) };
  }

  /**
   * A one-time link for a member of the caller's workspace, made only with the caller's own password entered again (the
   * same check and attempt limit as a cap change: 403 wrong_password, audited as password_reset.link_refused). The
   * response is the only place the link's secret ever appears.
   */
  async make(ctx: RequestContext, actorId: string, input: CreatePasswordResetRequest, request: PoiiRequest): Promise<CreatedPasswordResetResponse> {
    requireCapability(ctx.actor, 'manage_people');
    if (!this.signIn()) throw needLocalSignin();
    this.limit(this.made, ctx.actor.id);
    await this.caps.confirmPassword(ctx, request, input.currentPassword, () => audit(this.db.orm, ctx, 'password_reset.link_refused', 'actor', actorId, {
      reason: 'wrong_password',
    }), 'The password is not right; no link was made');
    const link = await this.db.orm.transaction(tx => makeResetLink(tx, {
      workspaceId: ctx.workspace.id, actorId, madeByActorId: ctx.actor.id, requestId: ctx.requestId,
    }));
    return { actorId, path: passwordResetPath(link.secret), expiresAt: link.expiresAt.toISOString() };
  }

  /** Public: until when a link works. Never for whom. */
  async check(secret: string, request: PoiiRequest): Promise<PasswordResetCheck> {
    if (!this.signIn()) throw passwordResetNotValid();
    this.limit(this.checks, this.addressOf(request));
    return { expiresAt: (await checkResetLink(this.db, secret)).toISOString() };
  }

  /** Public: sets the new password with a link. The same cross-site check as every cookie-authenticated change. */
  async use(secret: string, password: string, request: PoiiRequest): Promise<void> {
    const signIn = this.signIn();
    if (!signIn) throw passwordResetNotValid();
    signIn.assertSameSite(request);
    this.limit(this.uses, this.addressOf(request));
    await useResetLink(this.db, secret, password, value => signIn.hashPassword(value), request.requestId);
  }
}
