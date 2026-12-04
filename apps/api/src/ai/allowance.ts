// ADR-0022: the approver's own AI allowance, as every send sees it. The owner allows an approver to use AI, within the
// approver's own daily cap per provider (member_ai_allowance, member_ai_cap; changed in modules/people/ai-allowance.service.ts).
// authorization.ts grants `ai_execute` (and `ai_top_tier`) from the allowance read with the membership at the start of
// each request; sendAllowance reads it again inside the transaction that reserves a call's cost, under the provider's
// lock, which every change to an allowance takes too. So taking the allowance away, or the top tier, stops the next
// request even when it had already started (403 role_not_allowed, nothing reserved or sent), while a call already
// reserved finishes and is counted: the same as withdrawing a consent (ADR-0019 §4). The owner's role spends by itself
// and has no per-person cap.
import { and, eq } from 'drizzle-orm';
import { requireCapability, roleHolds, type AuthorizableActor } from '../authorization/authorization.js';
import { actor, memberAiAllowance, memberAiCap, workspaceMember } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { AiProviderName, AiTier } from '../ports/ai-execution.js';

/** Who sends, to which provider, at which tier. */
export interface SendBy {
  workspaceId: string;
  actorId: string;
  provider: AiProviderName;
  tier: AiTier;
}

/** The person's own daily cap for the provider, in micro-USD, when their AI comes from an allowance. */
export interface PersonCap {
  capMicro: number;
}

/**
 * Under the provider's lock: the sender's role and allowance as they are now, checked through authorization.ts
 * (`ai_execute`, and `ai_top_tier` for the top tier). Throws 403 when they no longer hold them. Returns null when the
 * role itself may spend (the owner: no per-person cap); otherwise the person's own daily cap for this provider (0 when
 * none is stored, which stops every send to it).
 */
export async function sendAllowance(exec: Exec, by: SendBy): Promise<PersonCap | null> {
  const row = (await exec.select({
    role: workspaceMember.role, removedAt: workspaceMember.removedAt, kind: actor.kind, revokedAt: actor.revokedAt,
    allowed: memberAiAllowance.allowed, topTier: memberAiAllowance.topTierAllowed,
  }).from(workspaceMember)
    .innerJoin(actor, eq(actor.id, workspaceMember.actorId))
    .leftJoin(memberAiAllowance, and(eq(memberAiAllowance.workspaceId, workspaceMember.workspaceId), eq(memberAiAllowance.actorId, workspaceMember.actorId)))
    .where(and(eq(workspaceMember.workspaceId, by.workspaceId), eq(workspaceMember.actorId, by.actorId))).limit(1))[0];
  const role = row && !row.removedAt ? row.role : null;
  const now: AuthorizableActor = {
    kind: row?.kind ?? 'person',
    authority: null,
    revokedAt: row?.revokedAt ?? null,
    role,
    aiAllowance: role === 'approver' && row?.allowed === true ? { topTier: row.topTier === true } : null,
  };
  requireCapability(now, 'ai_execute');
  if (by.tier === 'top') requireCapability(now, 'ai_top_tier');
  if (role && roleHolds(role, 'ai_execute')) return null;
  const cap = (await exec.select({ capMicro: memberAiCap.dailyCapMicroUsd }).from(memberAiCap).where(and(
    eq(memberAiCap.workspaceId, by.workspaceId), eq(memberAiCap.actorId, by.actorId), eq(memberAiCap.provider, by.provider),
  )).limit(1))[0];
  return { capMicro: cap?.capMicro ?? 0 };
}
