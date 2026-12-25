// ADR-0022: the approver's own AI allowance, off by default (docs/api.md, "People and invitations").
// The owner allows an approver to use AI, within the approver's own daily cap per provider, and may allow the top tier.
// Turning it on or changing it needs `manage_people` and `manage_caps` and the owner's password entered again, through
// the same check and attempt limit as a cap change (AiCapsService.confirmPassword); taking it away needs no password.
// Every change takes the lock of every provider, which every send takes to read the allowance again (ai/allowance.ts),
// so a change applies from the next request on and a call already reserved finishes and is counted. When an allowance
// is turned on again, the approver's consents still in force end as withdrawn by the owner: a new allowance starts with
// no approvals. Every change is audited with the values before and after; never the password. Answers with AI off too.
import { Inject, Injectable } from '@nestjs/common';
import {
  aiProviders, type AiAllowanceProviderDay, type AiAllowanceSetRequest, type AiAllowanceView, type MyAiAllowanceResponse,
} from '@poii/contracts';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import { currentDay, dayWindow, lockProvider, personDayTotalsOf, usagePeriod } from '../../ai/caps.js';
import { microToUsd, usdToMicro } from '../../ai/pricing.js';
import { requireCapability, roleOf } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, notFound } from '../../common/errors.js';
import type { PoiiRequest, RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { aiConsent, memberAiAllowance, memberAiCap, workspaceMember } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { AiCapsService } from '../ai/ai-caps.service.js';

type SetInput = z.output<typeof AiAllowanceSetRequest>;
type Provider = (typeof aiProviders)[number];

const approversOnly = () => new AppError(409, 'ai_allowance_approvers_only',
  'Only an approver gets an AI allowance: the owner may use AI by their role, and a viewer never does. To let someone use AI, invite them as an approver.');
const needLocalSignin = () => new AppError(409, 'ai_allowance_needs_local_signin',
  'Allowing someone AI needs the password entered again, so it needs password sign-in (POII_IDENTITY_ADAPTER=local-signin).');

/** The values an audit event records, before and after a change. */
interface AllowanceValues {
  allowed: boolean;
  topTierAllowed: boolean;
  dailyCapUsd: Record<Provider, number>;
}

/**
 * The allowance of each approver named, as the contract shows it, with each one's own figures for the UTC day holding
 * `now`. An approver with no row is `off`, with caps of 0.
 */
export async function allowanceViews(exec: Exec, workspaceId: string, actorIds: string[], now: Date): Promise<Map<string, AiAllowanceView>> {
  const out = new Map<string, AiAllowanceView>();
  if (!actorIds.length) return out;
  const allowances = new Map((await exec.select().from(memberAiAllowance)
    .where(and(eq(memberAiAllowance.workspaceId, workspaceId), inArray(memberAiAllowance.actorId, actorIds)))).map(r => [r.actorId, r]));
  const caps = new Map((await exec.select().from(memberAiCap)
    .where(and(eq(memberAiCap.workspaceId, workspaceId), inArray(memberAiCap.actorId, actorIds)))).map(r => [`${r.actorId}:${r.provider}`, r]));
  const totals = await personDayTotalsOf(exec, workspaceId, actorIds, now);
  const day = currentDay(now);
  const dayResetsAt = dayWindow(now).end.toISOString();
  for (const actorId of actorIds) {
    const row = allowances.get(actorId);
    const providers = aiProviders.map((provider): AiAllowanceProviderDay => {
      const capMicro = caps.get(`${actorId}:${provider}`)?.dailyCapMicroUsd ?? 0;
      const period = usagePeriod(capMicro, totals.get(`${actorId}:${provider}`) ?? { spentMicro: 0, reservedMicro: 0, calls: 0 });
      return {
        provider, dailyCapUsd: period.capUsd, spentUsd: period.spentUsd, reservedUsd: period.reservedUsd, remainingUsd: period.remainingUsd,
        calls: period.calls,
      };
    });
    out.set(actorId, {
      actorId,
      state: row?.allowed ? 'on' : 'off',
      topTierAllowed: row?.topTierAllowed ?? false,
      allowedAt: iso(row?.allowedAt ?? null),
      changedAt: iso(row?.updatedAt ?? null),
      changedByActorId: row?.updatedByActorId ?? null,
      providers,
      day,
      dayResetsAt,
    });
  }
  return out;
}

@Injectable()
export class AiAllowanceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AiCapsService) private readonly caps: AiCapsService,
  ) {}

  /** `GET /v1/ai/allowance`: the caller's own, for an approver; null for anyone whose AI does not come from an allowance. */
  async mine(ctx: RequestContext): Promise<MyAiAllowanceResponse> {
    requireCapability(ctx.actor, 'read');
    if (roleOf(ctx.actor) !== 'approver') return { allowance: null };
    const views = await allowanceViews(this.db.orm, ctx.workspace.id, [ctx.actor.id], new Date());
    return { allowance: views.get(ctx.actor.id) ?? null };
  }

  /**
   * Turns an approver's allowance on, or changes it: `manage_people` and `manage_caps`; password sign-in (409
   * ai_allowance_needs_local_signin); an active approver (404, 409 ai_allowance_approvers_only); the attempt limit (429
   * rate_limited) and the password (403 wrong_password, audited as member.ai_allowance_refused). Under every provider's
   * lock: the allowance and its caps, and, when it was off, the end of the approver's consents still in force.
   */
  async set(ctx: RequestContext, actorId: string, input: SetInput, request: PoiiRequest): Promise<AiAllowanceView> {
    requireCapability(ctx.actor, 'manage_people');
    requireCapability(ctx.actor, 'manage_caps');
    if (!this.caps.passwordCheckAvailable) throw needLocalSignin();
    await this.approver(this.db.orm, ctx, actorId, false);
    await this.caps.confirmPassword(ctx, request, input.currentPassword, () => audit(this.db.orm, ctx, 'member.ai_allowance_refused', 'actor', actorId, {
      reason: 'wrong_password',
    }), 'The password is not right; the AI allowance was not changed');

    const now = new Date();
    await this.db.orm.transaction(async tx => {
      await this.lockAll(tx);
      await this.approver(tx, ctx, actorId, true);
      const before = await this.values(tx, ctx.workspace.id, actorId);
      const existing = (await tx.select().from(memberAiAllowance)
        .where(and(eq(memberAiAllowance.workspaceId, ctx.workspace.id), eq(memberAiAllowance.actorId, actorId))))[0];
      const allowedAt = existing?.allowed && existing.allowedAt ? existing.allowedAt : now;
      if (existing) {
        await tx.update(memberAiAllowance).set({
          allowed: true, topTierAllowed: input.topTierAllowed, allowedAt, updatedAt: now, updatedByActorId: ctx.actor.id,
        }).where(eq(memberAiAllowance.id, existing.id));
      } else {
        await tx.insert(memberAiAllowance).values({
          id: newId(), workspaceId: ctx.workspace.id, actorId, allowed: true, topTierAllowed: input.topTierAllowed, allowedAt,
          createdAt: now, createdByActorId: ctx.actor.id, updatedAt: now, updatedByActorId: ctx.actor.id,
        });
      }
      for (const provider of aiProviders) {
        const capMicro = usdToMicro(input.dailyCapUsd[provider]);
        const cap = (await tx.select({ id: memberAiCap.id }).from(memberAiCap).where(and(
          eq(memberAiCap.workspaceId, ctx.workspace.id), eq(memberAiCap.actorId, actorId), eq(memberAiCap.provider, provider),
        )))[0];
        if (cap) {
          await tx.update(memberAiCap).set({ dailyCapMicroUsd: capMicro, updatedAt: now, updatedByActorId: ctx.actor.id }).where(eq(memberAiCap.id, cap.id));
        } else {
          await tx.insert(memberAiCap).values({
            id: newId(), workspaceId: ctx.workspace.id, actorId, provider, dailyCapMicroUsd: capMicro,
            createdAt: now, createdByActorId: ctx.actor.id, updatedAt: now, updatedByActorId: ctx.actor.id,
          });
        }
      }
      // A new allowance starts with no approvals: those given under an earlier one end as withdrawn by the owner.
      const consentsEnded = before.allowed ? 0 : await this.endConsents(tx, ctx, actorId, now);
      await audit(tx, ctx, 'member.ai_allowance_set', 'actor', actorId, {
        previous: before,
        allowed: true,
        topTierAllowed: input.topTierAllowed,
        dailyCapUsd: Object.fromEntries(aiProviders.map(p => [p, microToUsd(usdToMicro(input.dailyCapUsd[p]))])),
        consentsEnded,
      });
    }, { isolationLevel: 'read committed' });
    return (await allowanceViews(this.db.orm, ctx.workspace.id, [actorId], new Date())).get(actorId)!;
  }

  /**
   * Takes an approver's allowance away: `manage_people` and `manage_caps`, no password. The caps are kept for the next
   * time. Already off (or never on): nothing changes, nothing is audited. Their consents stay, so they can withdraw them.
   */
  async remove(ctx: RequestContext, actorId: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_people');
    requireCapability(ctx.actor, 'manage_caps');
    await this.approver(this.db.orm, ctx, actorId, false, true);
    await this.db.orm.transaction(async tx => {
      await this.lockAll(tx);
      await this.turnOff(tx, ctx, actorId);
    }, { isolationLevel: 'read committed' });
  }

  /**
   * Switches an allowance off and audits it, in the caller's transaction, which holds every provider's lock (`lockAll`).
   * False when it was already off. `cause`: why, when it is not the owner's own "Take AI away" (a role change).
   */
  async turnOff(tx: Exec, ctx: RequestContext, actorId: string, cause?: string): Promise<boolean> {
    const existing = (await tx.select().from(memberAiAllowance)
      .where(and(eq(memberAiAllowance.workspaceId, ctx.workspace.id), eq(memberAiAllowance.actorId, actorId))))[0];
    if (!existing?.allowed) return false;
    const before = await this.values(tx, ctx.workspace.id, actorId);
    await tx.update(memberAiAllowance).set({ allowed: false, updatedAt: new Date(), updatedByActorId: ctx.actor.id })
      .where(eq(memberAiAllowance.id, existing.id));
    await audit(tx, ctx, 'member.ai_allowance_removed', 'actor', actorId, { previous: before, ...(cause ? { cause } : {}) });
    return true;
  }

  /** Every provider's lock, always in the same order, so a change and the sends it affects never interleave. */
  async lockAll(tx: Exec): Promise<void> {
    for (const provider of [...aiProviders].sort()) await lockProvider(tx, provider);
  }

  /**
   * The person must be a member of this workspace (404) whose role is approver (409 ai_allowance_approvers_only). An
   * allowance is given only to someone still in (`removed` allowed only when taking one away).
   */
  private async approver(exec: Exec, ctx: RequestContext, actorId: string, lock: boolean, removedToo = false): Promise<void> {
    const query = exec.select({ role: workspaceMember.role, removedAt: workspaceMember.removedAt }).from(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, ctx.workspace.id), eq(workspaceMember.actorId, actorId)));
    const member = (await (lock ? query.for('share') : query))[0];
    if (!member) throw notFound('Member');
    if (member.role !== 'approver' || (member.removedAt && !removedToo)) throw approversOnly();
  }

  /** The allowance's values as an audit event records them. */
  private async values(exec: Exec, workspaceId: string, actorId: string): Promise<AllowanceValues> {
    const row = (await exec.select().from(memberAiAllowance)
      .where(and(eq(memberAiAllowance.workspaceId, workspaceId), eq(memberAiAllowance.actorId, actorId))))[0];
    const caps = await exec.select().from(memberAiCap).where(and(eq(memberAiCap.workspaceId, workspaceId), eq(memberAiCap.actorId, actorId)));
    return {
      allowed: row?.allowed ?? false,
      topTierAllowed: row?.topTierAllowed ?? false,
      dailyCapUsd: Object.fromEntries(aiProviders.map(p => [p, microToUsd(caps.find(c => c.provider === p)?.dailyCapMicroUsd ?? 0)])) as Record<Provider, number>,
    };
  }

  /** Ends the approver's consents still in force as withdrawn by the owner (ADR-0022 §6); audited one by one. */
  private async endConsents(tx: Exec, ctx: RequestContext, actorId: string, now: Date): Promise<number> {
    const ended = await tx.update(aiConsent).set({ endedAt: now, endedByActorId: ctx.actor.id, endReason: 'withdrawn' }).where(and(
      eq(aiConsent.workspaceId, ctx.workspace.id), eq(aiConsent.grantedByActorId, actorId), isNull(aiConsent.endedAt), gt(aiConsent.expiresAt, now),
    )).returning({ id: aiConsent.id, provider: aiConsent.provider, mode: aiConsent.mode, subjectKind: aiConsent.subjectKind, subjectId: aiConsent.subjectId });
    for (const row of ended) {
      await audit(tx, ctx, 'ai.consent_ended', 'ai_consent', row.id, {
        reason: 'withdrawn', endedBy: 'person', cause: 'ai_allowance_set', grantedByActorId: actorId, provider: row.provider, mode: row.mode,
        subject: { kind: row.subjectKind, id: row.subjectId },
      });
    }
    return ended.length;
  }
}
