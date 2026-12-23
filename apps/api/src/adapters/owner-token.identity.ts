// Owner tokens on top of any identity adapter (ADR-0004, ADR-0009). A request with `Authorization: Bearer
// poii_…` resolves to the token's own agent_token actor, carrying the token's scopes; every other request goes
// to the wrapped adapter (local-owner or local-signin). The token row is read on every request, so expiry
// and revocation take effect immediately. An Authorization header never falls through to the wrapped adapter.
// ADR-0016: whatever person the wrapped adapter resolves, this is where their membership in the workspace is checked
// on every request (common/membership.ts); the role of the active membership goes with the actor, and a removed person
// gets 401 membership_removed. Every adapter is wrapped by this class (app.module.ts identityFor). A person resolved
// just before a restore replaced the workspace is resolved again from the restored install, not refused (member()).
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AppError } from '../common/errors.js';
import { withMembership } from '../common/membership.js';
import type { Db } from '../db/client.js';
import { actor, ownerToken, workspace } from '../db/schema/index.js';
import type { IdentityPort, IdentityRequest, ResolvedIdentity } from '../ports/identity.js';
import { bearerSecret, isTokenSecret, sameDigest, sha256 } from './identity-secrets.js';

const invalid = () => new AppError(401, 'invalid_token', 'The token is not valid');
const LAST_USED_EVERY_MS = 60_000;

export class OwnerTokenIdentity implements IdentityPort {
  /** `adminRole`: `Settings.teamAdmin` (common/membership.ts). */
  constructor(private readonly db: Db, readonly inner: IdentityPort, private readonly adminRole = false) {}

  get name(): string {
    return this.inner.name;
  }

  get requiresSignIn(): boolean {
    return this.inner.requiresSignIn === true;
  }

  invalidate(): void {
    this.inner.invalidate();
  }

  /** ADR-0015 §11: the wrapped adapter's password check, when it has passwords (local-signin); absent otherwise. */
  get verifyPassword(): IdentityPort['verifyPassword'] {
    return this.inner.verifyPassword?.bind(this.inner);
  }

  async resolve(request: IdentityRequest): Promise<ResolvedIdentity> {
    const secret = bearerSecret(request);
    if (secret === undefined) return this.member(request);
    if (!isTokenSecret(secret)) throw invalid();
    const digest = sha256(secret);
    const owner = alias(actor, 'token_owner');
    const row = (await this.db.orm.select({ token: ownerToken, agent: actor, owner, workspace })
      .from(ownerToken)
      .innerJoin(actor, eq(actor.id, ownerToken.actorId))
      .innerJoin(owner, eq(owner.id, ownerToken.ownerActorId))
      .innerJoin(workspace, eq(workspace.id, ownerToken.workspaceId))
      .where(eq(ownerToken.secretSha256, digest)).limit(1))[0];
    if (!row || !sameDigest(row.token.secretSha256, digest)) throw invalid();
    if (row.token.revokedAt || row.agent.revokedAt) throw new AppError(401, 'token_revoked', 'This token has been revoked');
    if (row.owner.revokedAt) throw new AppError(401, 'token_revoked', 'The owner of this token has been revoked');
    const now = new Date();
    if (row.token.expiresAt.getTime() <= now.getTime()) throw new AppError(401, 'token_expired', 'This token has expired');
    await this.db.orm.update(ownerToken).set({ lastUsedAt: now }).where(and(
      eq(ownerToken.id, row.token.id),
      or(isNull(ownerToken.lastUsedAt), lt(ownerToken.lastUsedAt, new Date(now.getTime() - LAST_USED_EVERY_MS))),
    ));
    return {
      actor: {
        ...row.agent,
        // Scopes always come from the token row, never from anything stored on the actor.
        details: { ...row.agent.details, tokenId: row.token.id, ownerActorId: row.token.ownerActorId, scopes: [...row.token.scopes] },
      },
      workspace: row.workspace,
      via: 'token',
    };
  }

  /**
   * The wrapped adapter's actor with the role of their active membership. A restore replaces the workspace in one
   * transaction, and only a restore deletes a workspace (modules/backup). A resolution made just before it committed
   * (local-owner's cached owner, a session's person read a moment earlier) names a workspace that is gone when its
   * membership is read. Then that resolution is stale, not refused: the adapter's cache is dropped and the request
   * resolved once more, from the restored install, and that person's membership is checked as always. Every other
   * refusal stands.
   */
  private async member(request: IdentityRequest): Promise<ResolvedIdentity> {
    const resolved = await this.inner.resolve(request);
    try {
      return { ...resolved, actor: await withMembership(this.db.orm, resolved.actor, resolved.workspace.id, this.adminRole) };
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'not_a_member') || await this.workspaceExists(resolved.workspace.id)) throw error;
    }
    this.inner.invalidate();
    const again = await this.inner.resolve(request);
    return { ...again, actor: await withMembership(this.db.orm, again.actor, again.workspace.id, this.adminRole) };
  }

  private async workspaceExists(id: string): Promise<boolean> {
    return (await this.db.orm.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, id)).limit(1)).length > 0;
  }
}
