// ADR-0015 §11 (release one, step 6, first slice): the AI caps in force, and changing one. Only the owner changes a cap
// (capability `manage_caps`), and only after entering the password again: the identity port checks it without touching
// any session (local-signin). Without passwords (local-owner) a change is refused, and the caps stay the settings.
// Password attempts are limited like sign-in. Every change is audited with the old and the new value, never the
// password; a wrong password is audited too. These endpoints answer whether AI is on or off, so the owner can set the
// caps before switching AI on.
// ADR-0019 §4: giving a standing AI consent asks for the password again through the same check (confirmPassword), with
// the same attempt limit, counted together with this page.
import { Inject, Injectable } from '@nestjs/common';
import { AI_CAP_MAX_USD, type AiCapChangeRequest, type AiCapsResponse, type AiCapView } from '@poii/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { clientAddress } from '../../adapters/identity-secrets.js';
import { capPeriods, capsInForce, lockProvider, type CapInForce, type CapPeriod } from '../../ai/caps.js';
import { microToUsd, usdToMicro } from '../../ai/pricing.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import type { PoiiRequest, RequestContext } from '../../common/request-context.js';
import { DB, IDENTITY_PORT, SETTINGS } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { aiCap } from '../../db/schema/index.js';
import { aiProviderNames, type AiProviderName } from '../../ports/ai-execution.js';
import type { IdentityPort } from '../../ports/identity.js';

type CapChange = z.output<typeof AiCapChangeRequest>;

/** Better Auth's rule for sign-in and change-password: 3 attempts per 10 seconds. Here per person and per address. */
export const CAP_PASSWORD_ATTEMPTS = 3;
export const CAP_PASSWORD_WINDOW_MS = 10_000;
/** Above this many keys, finished windows are dropped before a new key is added. */
const PRUNE_ABOVE = 10_000;

const needLocalSignin = () => new AppError(409, 'caps_need_local_signin',
  'Changing a cap needs the password entered again, so it needs password sign-in (POII_IDENTITY_ADAPTER=local-signin). '
  + 'Without it the caps are the settings POII_AI_DAILY_CAP_USD_* and POII_AI_MONTHLY_CAP_USD_*.');

/** 429 rate_limited; the controller sets Retry-After from `details.retryAfterSeconds`. */
export class CapPasswordRateLimited extends AppError {
  constructor(public readonly retryAfterSeconds: number) {
    super(429, 'rate_limited', 'Too many password attempts; wait a few seconds and try again', { retryAfterSeconds });
  }
}

/**
 * Fixed windows of password attempts, kept in this process like Better Auth's sign-in limiter (a restart forgets them;
 * several API processes each count on their own). An attempt is counted before the password is checked, so attempts
 * sent at the same time cannot get past the limit together, and given back when the password was right: only wrong
 * passwords use up the allowance, and the owner can set every cap in a row.
 */
export class PasswordAttempts {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();

  constructor(private readonly limit = CAP_PASSWORD_ATTEMPTS, private readonly windowMs = CAP_PASSWORD_WINDOW_MS) {}

  /** Counts one attempt for every key. Null when allowed (all counted); otherwise the seconds to wait (none counted). */
  take(keys: string[], now = Date.now()): number | null {
    let wait = 0;
    for (const key of keys) {
      const window = this.current(key, now);
      if (window.count >= this.limit) wait = Math.max(wait, Math.max(1, Math.ceil((window.startedAt + this.windowMs - now) / 1000)));
    }
    if (wait > 0) return wait;
    for (const key of keys) this.current(key, now).count += 1;
    return null;
  }

  /** Gives back an attempt that proved the right password. */
  giveBack(keys: string[]): void {
    for (const key of keys) {
      const window = this.windows.get(key);
      if (window && window.count > 0) window.count -= 1;
    }
  }

  /** The key's window; a new one when it ended or holds no attempt (the first counted attempt starts a window). */
  private current(key: string, now: number) {
    let window = this.windows.get(key);
    if (!window || window.count === 0 || now - window.startedAt >= this.windowMs) {
      if (!window && this.windows.size >= PRUNE_ABOVE) {
        for (const [k, w] of this.windows) if (now - w.startedAt >= this.windowMs) this.windows.delete(k);
      }
      window = { startedAt: now, count: 0 };
      this.windows.set(key, window);
    }
    return window;
  }
}

function view(provider: AiProviderName, period: CapPeriod, cap: CapInForce): AiCapView {
  return {
    provider,
    period,
    capUsd: microToUsd(cap.capMicro),
    source: cap.source,
    settingCapUsd: microToUsd(cap.settingMicro),
    changedAt: iso(cap.changedAt),
    changedByActorId: cap.changedByActorId,
  };
}

@Injectable()
export class AiCapsService {
  private readonly attempts = new PasswordAttempts();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(IDENTITY_PORT) private readonly identity: IdentityPort,
  ) {}

  /** Every cap in force for the request's workspace. Capability `read` (the usage page shows the same caps). */
  async list(ctx: RequestContext): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'read');
    const caps = await capsInForce(this.db.orm, this.settings, ctx.workspace.id);
    return {
      caps: aiProviderNames.flatMap(provider => capPeriods.map(period => view(provider, period, caps[provider][period]))),
      maxCapUsd: { ...AI_CAP_MAX_USD },
      canChange: can(ctx.actor, 'manage_caps') && this.identity.verifyPassword !== undefined,
    };
  }

  /** True when the password can be entered again here (local-signin); without it no cap change or standing consent. */
  get passwordCheckAvailable(): boolean {
    return this.identity.verifyPassword !== undefined;
  }

  /**
   * The password entered again, for a cap change and for a standing AI consent (ADR-0019 §4): the attempt limit first
   * (429 rate_limited; per person and per address, one limiter for both), then the password. A wrong one is audited by
   * `onWrong` and refused (403 wrong_password); a right one gives its attempt back. The password itself is never stored,
   * logged or audited. Call only when `passwordCheckAvailable`.
   */
  async confirmPassword(
    ctx: RequestContext, request: PoiiRequest, password: string, onWrong: () => Promise<void>, refusedMessage: string,
  ): Promise<void> {
    const verify = this.identity.verifyPassword;
    if (!verify) throw new AppError(409, 'conflict', 'Password sign-in is off');
    const { trustProxy, clientIpHeader } = this.settings.auth;
    const address = clientAddress(request.headers, request.socket?.remoteAddress, trustProxy, clientIpHeader) ?? 'unknown';
    const keys = [`actor:${ctx.actor.id}`, `address:${address}`];
    const wait = this.attempts.take(keys);
    if (wait !== null) throw new CapPasswordRateLimited(wait);
    if (!(await verify.call(this.identity, ctx.actor.id, password))) {
      await onWrong();
      throw new AppError(403, 'wrong_password', refusedMessage);
    }
    this.attempts.giveBack(keys);
  }

  /**
   * Sets one cap for the request's workspace: `manage_caps`, then password sign-in (409 caps_need_local_signin), then
   * the attempt limit (429 rate_limited), then the password (403 wrong_password, audited as ai.cap_change_refused).
   * The change is taken under the provider's cap lock, so a call being reserved sees the old cap or the new one, never
   * a mix; it is audited as ai.cap_changed with the old and the new value.
   */
  async change(ctx: RequestContext, input: CapChange, request: PoiiRequest): Promise<AiCapsResponse> {
    requireCapability(ctx.actor, 'manage_caps');
    if (!this.passwordCheckAvailable) throw needLocalSignin();
    await this.confirmPassword(ctx, request, input.currentPassword, () => audit(this.db.orm, ctx, 'ai.cap_change_refused', 'ai_cap', null, {
      provider: input.provider, period: input.period, capUsd: input.capUsd, reason: 'wrong_password',
    }), 'The password is not right; the cap was not changed');

    const capMicro = usdToMicro(input.capUsd);
    await this.db.orm.transaction(async tx => {
      await lockProvider(tx, input.provider);
      const before = (await capsInForce(tx, this.settings, ctx.workspace.id))[input.provider][input.period];
      const existing = (await tx.select({ id: aiCap.id }).from(aiCap).where(and(
        eq(aiCap.workspaceId, ctx.workspace.id), eq(aiCap.provider, input.provider), eq(aiCap.period, input.period),
      )))[0];
      const now = new Date();
      let id: string;
      if (existing) {
        id = existing.id;
        await tx.update(aiCap).set({ capMicroUsd: capMicro, updatedByActorId: ctx.actor.id, updatedAt: now }).where(eq(aiCap.id, id));
      } else {
        id = newId();
        await tx.insert(aiCap).values({
          id, workspaceId: ctx.workspace.id, provider: input.provider, period: input.period, capMicroUsd: capMicro,
          createdByActorId: ctx.actor.id, createdAt: now, updatedByActorId: ctx.actor.id, updatedAt: now,
        });
      }
      await audit(tx, ctx, 'ai.cap_changed', 'ai_cap', id, {
        provider: input.provider,
        period: input.period,
        previousCapUsd: microToUsd(before.capMicro),
        previousSource: before.source,
        capUsd: microToUsd(capMicro),
        settingCapUsd: microToUsd(before.settingMicro),
      });
    });
    return this.list(ctx);
  }
}
