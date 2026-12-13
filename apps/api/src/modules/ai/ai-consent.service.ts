// ADR-0019 (release one, step 6): AI consents ("approvals" on screen). A consent is a person's own permission to send to
// one provider and spend within a stated scope without being asked each time: `once` for one source, `standing` for the
// whole workspace. It is never an approval of a record, adds no capability, and never covers never-send material.
//
// Who may (ADR-0019 §4): giving one needs `ai_execute` (the owner, or an approver with the owner's AI allowance,
// ADR-0022); a standing one also needs `manage_caps` (never an approver) and the password entered again, through the
// same check and attempt limit as the caps page (AiCapsService.confirmPassword).
// A person withdraws their own; `manage_caps` withdraws anyone's. Nobody gives one for someone else. Listing and
// withdrawing answer with AI off. A consent never changes in place: giving another for the same provider and subject
// replaces it in the same transaction (`replaced`). Grants, ends and refusals are audited, never with a password.
// Grants and withdrawals take the provider's lock, which every send takes to read its consent again (execution.ts).
import { Inject, Injectable } from '@nestjs/common';
import {
  AI_CONSENT_DEFAULT_CEILING_USD, AI_CONSENT_EXPIRY_HOURS, CHAT_WORK_CONSENT_CEILING_USD, type AiConsentDetail, type AiConsentGrantRequest, type AiConsentsResponse,
  type AiConsentUse, type AiConsentView,
} from '@poii/contracts';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { aiDisabled } from '../../adapters/off.ai-execution.js';
import { lockProvider, usageCost } from '../../ai/caps.js';
import {
  consentState, consentTasks, consentTotalsOf, needsRenewal, perRequestMaxMicro, type ConsentRow, type ConsentTask,
} from '../../ai/consent.js';
import { aiNotAllowed } from '../../ai/disclosure.js';
import { scopeVersion } from '../../ai/work-reads.js';
import { ASK_MAY_WRITE_CACHE } from '../../ai/execution.js';
import { ONE_SHOT_WRITES_CACHE } from '../../ai/factory.js';
import { microToUsd, PRICE_VERSION, priceOf, usdToMicro } from '../../ai/pricing.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { PoiiRequest, RequestContext } from '../../common/request-context.js';
import { AI_EXECUTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { actor, aiConsent, aiPreview, aiUsage, chat, source } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import type { AiExecutionPort, AiProviderName, AiTier } from '../../ports/ai-execution.js';
import { AiCapsService } from './ai-caps.service.js';
import { requireAiExecute, requireTopTier } from './ai.service.js';

type GrantInput = z.output<typeof AiConsentGrantRequest>;

const HOUR_MS = 3_600_000;
/** The most consents one list shows: every one in force, then the newest of the rest. */
const LIST_LIMIT = 200;
const USES_LIMIT = 100;

const needLocalSignin = () => new AppError(409, 'consent_needs_local_signin',
  'A standing approval needs the password entered again, so it needs password sign-in (POII_IDENTITY_ADAPTER=local-signin). '
  + 'Approve once for a source, or ask every time, instead.');

const notYours = () => new AppError(403, 'forbidden', 'Only the person who gave this approval, or the owner, can see or withdraw it');

@Injectable()
export class AiConsentService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_EXECUTION_PORT) private readonly ai: AiExecutionPort,
    @Inject(AiCapsService) private readonly caps: AiCapsService,
  ) {}

  /** The caller's consents, or everyone's with `manage_caps`: in force first, then the newest. Answers with AI off. */
  async list(ctx: RequestContext): Promise<AiConsentsResponse> {
    requireCapability(ctx.actor, 'read');
    const now = new Date();
    const inForce = sql`(${aiConsent.endedAt} IS NULL AND ${aiConsent.expiresAt} > ${now.toISOString()}::timestamptz)`;
    const rows = await this.db.orm.select().from(aiConsent)
      .where(and(
        eq(aiConsent.workspaceId, ctx.workspace.id),
        ...(can(ctx.actor, 'manage_caps') ? [] : [eq(aiConsent.grantedByActorId, ctx.actor.id)]),
      ))
      .orderBy(desc(inForce), desc(aiConsent.createdAt), desc(aiConsent.id))
      .limit(LIST_LIMIT);
    const canGrant = this.ai.enabled && can(ctx.actor, 'ai_execute');
    return {
      consents: await this.views(this.db.orm, rows, now),
      canGrant,
      canGrantStanding: canGrant && can(ctx.actor, 'manage_caps') && this.caps.passwordCheckAvailable,
    };
  }

  /** One consent and its uses, newest first (at most 100): the caller's own, or anyone's with `manage_caps`. */
  async get(ctx: RequestContext, id: string): Promise<AiConsentDetail> {
    requireCapability(ctx.actor, 'read');
    const row = await this.visible(ctx, id);
    const [view] = await this.views(this.db.orm, [row], new Date());
    const uses = await this.db.orm.select({
      previewId: aiUsage.previewId, at: aiUsage.createdAt, task: aiUsage.task, tier: aiUsage.tier, model: aiUsage.model,
      state: aiUsage.state, reservedMicroUsd: aiUsage.reservedMicroUsd, actualMicroUsd: aiUsage.actualMicroUsd,
      inputTokens: aiUsage.inputTokens, outcome: aiUsage.outcome,
      sourceId: aiPreview.sourceId, revisionId: aiPreview.revisionId, startChar: aiPreview.startChar, endChar: aiPreview.endChar,
    }).from(aiUsage)
      .leftJoin(aiPreview, eq(aiPreview.id, aiUsage.previewId))
      .where(and(eq(aiUsage.consentId, row.id), eq(aiUsage.workspaceId, ctx.workspace.id)))
      .orderBy(desc(aiUsage.createdAt), desc(aiUsage.id))
      .limit(USES_LIMIT);
    return {
      ...view!,
      uses: uses.map((u): AiConsentUse => {
        const cost = usageCost(u);
        return {
          previewId: u.previewId, at: iso(u.at), task: u.task as AiConsentUse['task'], tier: u.tier as AiConsentUse['tier'], model: u.model,
          sourceId: u.sourceId, revisionId: u.revisionId, startChar: u.startChar, endChar: u.endChar,
          costUsd: microToUsd(cost.micro), basis: cost.basis, outcome: (u.outcome ?? null) as AiConsentUse['outcome'],
        };
      }),
    };
  }

  /**
   * Gives a consent (ADR-0019 §2, §4): AI on; `ai_execute`; for `standing` also `manage_caps`, password sign-in
   * (409 consent_needs_local_signin), the attempt limit (429 rate_limited) and the password (403 wrong_password, audited as
   * ai.consent_grant_refused). Then the subject (404; 409 ai_not_allowed when never send to AI), each task's tier
   * (409 provider_unavailable or tier_unavailable), the ceiling and the expiry (400 invalid_expiry). The server fills in
   * each tier's model and the price version. Any consent of the caller's not yet ended for the same provider and
   * subject is replaced in the same transaction.
   */
  async grant(ctx: RequestContext, input: GrantInput, request: PoiiRequest): Promise<AiConsentView> {
    if (!this.ai.enabled) throw aiDisabled();
    requireAiExecute(ctx.actor);
    // ADR-0018 §3, ADR-0022: a consent naming the top tier needs the right to choose it (`ai_top_tier`): the owner, or an
    // approver the owner allowed it. An approver never gives a standing one: it needs `manage_caps` below.
    if (input.tasks.some(t => t.tier === 'top')) requireTopTier(ctx.actor);
    const mode = input.mode;
    if (mode === 'standing') {
      requireCapability(ctx.actor, 'manage_caps');
      if (!this.caps.passwordCheckAvailable) throw needLocalSignin();
      await this.caps.confirmPassword(ctx, request, input.currentPassword ?? '', () => audit(this.db.orm, ctx, 'ai.consent_grant_refused', 'ai_consent', null, {
        mode, provider: input.provider, subject: input.subject, reason: 'wrong_password',
      }), 'The password is not right; no approval was given');
    }

    const now = new Date();
    const provider = input.provider;
    const subjectKind = input.subject.kind;
    const subjectId = input.subject.kind === 'workspace' ? null : input.subject.id;
    const checkSubject = (exec: Exec, lock: boolean) => (input.subject.kind === 'chat'
      ? this.allowedChat(exec, ctx, input.subject.id, lock)
      : subjectId ? this.allowedSource(exec, ctx, subjectId, lock).then(() => null) : Promise.resolve(null));
    const chatFirst = await checkSubject(this.db.orm, false);
    // ADR-0020 §7 and ADR-0024 §3: a chat's consent names the task of the chat's mode.
    if (chatFirst) this.assertChatTasks(chatFirst.mode, input.tasks);
    const tasks = this.scopeTasks(provider, input.tasks, now);
    const ceilingUsd = input.ceilingUsd === undefined
      ? (chatFirst?.mode === 'model' && mode === 'once' ? CHAT_WORK_CONSENT_CEILING_USD : AI_CONSENT_DEFAULT_CEILING_USD[mode])
      : input.ceilingUsd;
    const ceilingMicro = ceilingUsd === null ? null : usdToMicro(ceilingUsd);
    const expiresAt = this.expiry(mode, input.expiresAt, now);

    const id = newId();
    const row = await this.db.orm.transaction(async tx => {
      await lockProvider(tx, provider);
      // Read again with a share lock: a change to never send to AI waits for this grant, then ends it (sources.service.ts).
      const chatNow = await checkSubject(tx, true);
      // ADR-0024 §3: a `once` consent for a chat that works with a model names the chat's newest scope version and its turn
      // limit, read under the chat's share lock: a turn that may read more, or cost more, asks again (`scope`).
      let scope: { scopeVersionNo: number; scopeSha256: string } | null = null;
      if (chatNow?.mode === 'model') {
        this.assertChatTasks(chatNow.mode, input.tasks);
        const newest = await scopeVersion(tx, input.subject.kind === 'chat' ? input.subject.id : '', null);
        if (!newest || chatNow.turnLimitMicroUsd === null) {
          throw conflict('chat_scope_gone', 'This chat has no scope to read in yet; choose what it may read in "Look in" first');
        }
        scope = { scopeVersionNo: newest.versionNo, scopeSha256: newest.scopeSha256 };
        for (const t of tasks) if (t.task === 'work') t.turnLimitMicroUsd = chatNow.turnLimitMicroUsd;
      }
      const open = await tx.select().from(aiConsent).where(and(
        eq(aiConsent.workspaceId, ctx.workspace.id), eq(aiConsent.grantedByActorId, ctx.actor.id), eq(aiConsent.provider, provider),
        eq(aiConsent.subjectKind, subjectKind), subjectId ? eq(aiConsent.subjectId, subjectId) : isNull(aiConsent.subjectId),
        isNull(aiConsent.endedAt),
      ));
      let replaces = open[0]?.id ?? null;
      if (input.replacesConsentId && input.replacesConsentId !== replaces) {
        // Renewing one that already ended: it must be the caller's own, for the same provider and subject.
        const named = (await tx.select().from(aiConsent).where(and(
          eq(aiConsent.id, input.replacesConsentId), eq(aiConsent.workspaceId, ctx.workspace.id), eq(aiConsent.grantedByActorId, ctx.actor.id),
        )))[0];
        if (!named || named.provider !== provider || named.subjectKind !== subjectKind || named.subjectId !== subjectId || !named.endedAt) {
          throw conflict('conflict', 'replacesConsentId does not name an approval of yours for this provider and subject; list your approvals and try again', {
            replacesConsentId: input.replacesConsentId, inForce: replaces,
          });
        }
        replaces = named.id;
      }
      for (const old of open) {
        await tx.update(aiConsent).set({ endedAt: now, endedByActorId: ctx.actor.id, endReason: 'replaced' }).where(eq(aiConsent.id, old.id));
        await audit(tx, ctx, 'ai.consent_ended', 'ai_consent', old.id, {
          reason: 'replaced', endedBy: 'person', replacedByConsentId: id, grantedByActorId: old.grantedByActorId, provider: old.provider,
          mode: old.mode, subject: { kind: old.subjectKind, id: old.subjectId },
        });
      }
      const inserted = (await tx.insert(aiConsent).values({
        id, workspaceId: ctx.workspace.id, grantedByActorId: ctx.actor.id, mode, subjectKind, subjectId, provider, tasks,
        priceVersion: PRICE_VERSION, ceilingMicroUsd: ceilingMicro, createdAt: now, expiresAt, replacesConsentId: replaces, ...(scope ?? {}),
      }).returning())[0]!;
      await audit(tx, ctx, 'ai.consent_granted', 'ai_consent', id, {
        mode, subject: { kind: subjectKind, id: subjectId }, provider, tasks, priceVersion: PRICE_VERSION, ...(scope ?? {}),
        ceilingUsd: ceilingMicro === null ? null : microToUsd(ceilingMicro), expiresAt: expiresAt.toISOString(), replacesConsentId: replaces,
      });
      return inserted;
    }, { isolationLevel: 'read committed' });
    const [view] = await this.views(this.db.orm, [row], new Date());
    return view!;
  }

  /**
   * Withdraws a consent: the caller's own, or anyone's with `manage_caps`. Under the provider's lock, so a send reading
   * its consent sees it in force or withdrawn, never a mix. Already ended: nothing changes (204 all the same).
   */
  async withdraw(ctx: RequestContext, id: string): Promise<void> {
    const row = await this.visible(ctx, id);
    if (row.endedAt) return;
    await this.db.orm.transaction(async tx => {
      await lockProvider(tx, row.provider as AiProviderName);
      const ended = await tx.update(aiConsent).set({ endedAt: new Date(), endedByActorId: ctx.actor.id, endReason: 'withdrawn' })
        .where(and(eq(aiConsent.id, row.id), isNull(aiConsent.endedAt))).returning({ id: aiConsent.id });
      if (!ended.length) return;
      await audit(tx, ctx, 'ai.consent_ended', 'ai_consent', row.id, {
        reason: 'withdrawn', endedBy: 'person', grantedByActorId: row.grantedByActorId, provider: row.provider, mode: row.mode,
        subject: { kind: row.subjectKind, id: row.subjectId },
      });
    }, { isolationLevel: 'read committed' });
  }

  /**
   * A consent the caller may see: their own, or anyone's with `manage_caps`. Without `manage_caps`, an id that is not the
   * caller's is 403 whether it exists or not, so an id reveals nothing.
   */
  private async visible(ctx: RequestContext, id: string): Promise<ConsentRow> {
    const row = (await this.db.orm.select().from(aiConsent).where(and(eq(aiConsent.id, id), eq(aiConsent.workspaceId, ctx.workspace.id))))[0];
    if (row && row.grantedByActorId === ctx.actor.id) return row;
    if (!can(ctx.actor, 'manage_caps')) throw notYours();
    if (!row) throw notFound('Approval');
    return row;
  }

  /** The source a `once` consent names: 404 when unknown; 409 ai_not_allowed when never send to AI. */
  private async allowedSource(exec: Exec, ctx: RequestContext, sourceId: string, lock: boolean): Promise<void> {
    const query = exec.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.id, sourceId), eq(source.workspaceId, ctx.workspace.id)));
    const src = (await (lock ? query.for('share') : query))[0];
    if (!src) throw notFound('Source');
    if (!src.aiAllowed) {
      throw aiNotAllowed('This source is marked never send to AI; no approval can cover it', { sourceId: src.id });
    }
  }

  /**
   * ADR-0020 §7: the chat a `once` consent names: one of the caller's own chats (404 for any other id, 403 chat_not_yours
   * for another person's), whose own flag allows AI (409 ai_not_allowed otherwise; a withheld answer alone does not stop
   * a chat, §8). Read with a share lock in the grant's transaction: marking the chat never send to AI locks its chat row
   * and ends its consents (sources.service.ts), so it waits for this grant and then ends it.
   */
  private async allowedChat(
    exec: Exec, ctx: RequestContext, chatId: string, lock: boolean,
  ): Promise<{ mode: string; turnLimitMicroUsd: number | null }> {
    const query = exec.select({
      createdBy: chat.createdByActorId, aiAllowedRequested: chat.aiAllowedRequested, mode: chat.mode, turnLimitMicroUsd: chat.turnLimitMicroUsd,
    }).from(chat)
      .innerJoin(source, and(eq(source.id, chat.sourceId), eq(source.kind, 'chat'), eq(source.workspaceId, chat.workspaceId)))
      .where(and(eq(chat.sourceId, chatId), eq(chat.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('share', { of: chat }) : query))[0];
    if (!row) throw notFound('Chat');
    if (row.createdBy !== ctx.actor.id) throw new AppError(403, 'chat_not_yours', 'Only the person who started this chat sends its turns, and approves them');
    if (!row.aiAllowedRequested) {
      throw aiNotAllowed('This chat is marked never send to AI; no approval can cover it', { sourceId: chatId, chat: 'never_send' });
    }
    return { mode: row.mode, turnLimitMicroUsd: row.turnLimitMicroUsd };
  }

  /** ADR-0020 §7 and ADR-0024 §3: a consent on a chat names `ask` for "From my records" and `work` for "Work with a model". */
  private assertChatTasks(mode: string, tasks: GrantInput['tasks']): void {
    const own = mode === 'model' ? 'work' : 'ask';
    const other = tasks.find(t => t.task !== own);
    if (other) {
      throw badRequest('not_for_task', `An approval for this chat names the task ${own} only`, { task: other.task, chatMode: mode });
    }
  }

  /** Each task at its tier, with the tier's model now; the tier must be usable (configured, priced, not retired). */
  private scopeTasks(provider: AiProviderName, wanted: GrantInput['tasks'], now: Date): ConsentTask[] {
    const status = this.ai.status().providers.find(p => p.provider === provider);
    if (!status?.configured) {
      throw conflict('provider_unavailable', `AI provider ${provider} is not configured`, {
        configured: this.ai.status().providers.filter(p => p.configured).map(p => p.provider),
      });
    }
    return wanted.map(({ task, tier }) => {
      const t = status.tiers.find(x => x.tier === tier);
      if (!t?.available || !priceOf(provider, t.model, now)) {
        throw conflict('tier_unavailable', `The ${tier} tier of ${provider} cannot be used: ${t?.reason ?? `model ${t?.model ?? '(none)'} has no price`}`, {
          provider, tier, model: t?.model ?? null,
        });
      }
      return { task, tier, model: t.model };
    });
  }

  /** The end a consent gets: the mode's default, or the one asked for, in the future and within the mode's longest. */
  private expiry(mode: 'once' | 'standing', wanted: string | undefined, now: Date): Date {
    const hours = AI_CONSENT_EXPIRY_HOURS[mode];
    if (wanted === undefined) return new Date(now.getTime() + hours.default * HOUR_MS);
    const at = new Date(wanted);
    const latest = now.getTime() + hours.max * HOUR_MS;
    if (at.getTime() <= now.getTime() || at.getTime() > latest) {
      throw badRequest('invalid_expiry', `An approval of this kind ends after now and at most ${hours.max / 24} days from now`, {
        expiresAt: wanted, latest: new Date(latest).toISOString(),
      });
    }
    return at;
  }

  /** The consents as the contract shows them, with their ledger figures, their giver's name and their subject's title. */
  private async views(exec: Exec, rows: ConsentRow[], now: Date): Promise<AiConsentView[]> {
    if (!rows.length) return [];
    const totals = await consentTotalsOf(exec, rows.map(r => r.id));
    const names = new Map((await exec.select({ id: actor.id, name: actor.displayName }).from(actor)
      .where(inArray(actor.id, [...new Set(rows.map(r => r.grantedByActorId))]))).map(a => [a.id, a.name]));
    // A chat's title is its source's (ADR-0020 §1): the same lookup serves both subjects.
    const sourceIds = [...new Set(rows.filter(r => (r.subjectKind === 'source' || r.subjectKind === 'chat') && r.subjectId).map(r => r.subjectId!))];
    const titles = new Map(sourceIds.length
      ? (await exec.select({ id: source.id, title: source.title }).from(source)
        .where(and(inArray(source.id, sourceIds), eq(source.workspaceId, rows[0]!.workspaceId)))).map(s => [s.id, s.title])
      : []);
    return rows.map(row => {
      const t = totals.get(row.id) ?? { settledMicro: 0, reservedMicro: 0, unreportedMicro: 0, calls: 0 };
      const spent = t.settledMicro + t.reservedMicro;
      const provider = row.provider as AiProviderName;
      const models = this.settings.ai[provider].models as Record<AiTier, string>;
      // Each task at its own model and its own largest request (ADR-0021: organising's carry a vocabulary too).
      const maxima = consentTasks(row).map(task => {
        // ADR-0024 §4: the most one turn of "Work with a model" costs is its turn limit (the chat's, or the default).
        if (task.task === 'work') return task.turnLimitMicroUsd ?? usdToMicro(this.settings.ai.work.turnLimitUsd);
        const price = priceOf(provider, task.model, now);
        // ADR-0020 §7: an Ask POII request may write to the provider's cache, so it is priced at the write price.
        return price
          ? perRequestMaxMicro(price, this.settings.ai, task.task === 'ask' ? ASK_MAY_WRITE_CACHE : ONE_SHOT_WRITES_CACHE[provider], task.task)
          : null;
      });
      const priced = maxima.filter((m): m is number => m !== null);
      return {
        id: row.id,
        mode: row.mode as AiConsentView['mode'],
        state: consentState(row, now),
        grantedByActorId: row.grantedByActorId,
        grantedByDisplayName: names.get(row.grantedByActorId) ?? null,
        subject: {
          kind: row.subjectKind as AiConsentView['subject']['kind'],
          id: row.subjectId,
          title: row.subjectId ? titles.get(row.subjectId) ?? null : null,
        },
        provider,
        tasks: consentTasks(row).map(({ turnLimitMicroUsd, ...task }) => ({
          ...task, task: task.task as AiConsentView['tasks'][number]['task'], ...(turnLimitMicroUsd === undefined ? {} : { turnLimitUsd: microToUsd(turnLimitMicroUsd) }),
        })),
        priceVersion: row.priceVersion,
        ceilingUsd: row.ceilingMicroUsd === null ? null : microToUsd(row.ceilingMicroUsd),
        spentUsd: microToUsd(spent),
        reservedUsd: microToUsd(t.reservedMicro),
        estimatedUsd: microToUsd(t.reservedMicro + t.unreportedMicro),
        remainingUsd: row.ceilingMicroUsd === null ? null : microToUsd(Math.max(0, row.ceilingMicroUsd - spent)),
        calls: t.calls,
        perRequestMaxUsd: priced.length ? microToUsd(Math.max(...priced)) : null,
        needsRenewal: consentState(row, now) === 'in_force' ? needsRenewal(row, models) : null,
        createdAt: iso(row.createdAt),
        expiresAt: iso(row.expiresAt),
        endedAt: iso(row.endedAt),
        endedByActorId: row.endedByActorId,
        endReason: row.endReason as AiConsentView['endReason'],
        replacesConsentId: row.replacesConsentId,
      };
    });
  }
}
