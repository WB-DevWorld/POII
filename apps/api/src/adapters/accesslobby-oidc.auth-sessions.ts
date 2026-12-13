// POII sessions that came from an AccessLobby sign-in (ADR-0012 Amendment 1, items 1 and 7), following AccessLobby's
// peer guide §4 and §6 (accesslobby.peer-session.v0.1):
// - at sign-in, the receipt from `GET /v1/me` is sealed (AES-256-GCM) into accesslobby_session with its check schedule,
//   and the Better Auth session is shortened so it never outlives the receipt or the absolute deadline;
// - on each request of such a session (BetterAuthIdentity.resolve), a due status check is made with
//   `POST /v1/peer-sessions/status`, one at a time per session (a conditional update claims it), with no background
//   polling. `active: false` or `401 invalid_peer_session` ends that one session; the person's data and link stay;
// - during an outage, reads are served for less than `offlineGraceSeconds` (at most 90 s) from the start of the last
//   good check, then refused (503); writes always recheck and get no grace (as Matlao does).
// Password sessions have no accesslobby_session row and are untouched. Nothing here logs a receipt or a token.
import { and, eq, isNull, lt, lte, or } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { Db } from '../db/client.js';
import { accessLobbySession, authSession } from '../db/schema/index.js';
import { AccessLobbyUnavailable, type AccessLobbyClient, type PeerSession } from './accesslobby-oidc.identity.js';
import { openSecret, sealSecret } from './identity-secrets.js';

type Log = (event: Record<string, unknown>) => void;
type Audit = (action: string, details: Record<string, unknown>, userId?: string) => Promise<void>;

/** Amendment 1, item 3: an AccessLobby-backed session never lasts longer than this from the original sign-in. */
export const ACCESSLOBBY_SESSION_MAX_MS = 30 * 24 * 3_600_000;
/** Peer guide §6: after a failed check, retry at most once every 15 s. */
const RETRY_AFTER_FAILURE_MS = 15_000;
/** A claimed check is released after this, even if the request that claimed it died (3 s call plus margin). */
const CLAIM_MS = 5_000;
/** A write waits this long for a check another request is making, then refuses. */
const WRITE_WAIT_MS = 3_500;
const WRITE_POLL_MS = 100;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The column a sealed value lives in is part of its associated data: a value moved to another column never opens. */
export const sealContext = (sessionId: string, column: 'receipt' | 'access_token' | 'refresh_token') => `accesslobby_session:${sessionId}:${column}`;

const ended = () => new AppError(401, 'unauthenticated', 'Your AccessLobby sign-in has ended. Sign in again.');
const unavailable = () => new AppError(503, 'accesslobby_unavailable',
  'AccessLobby cannot be reached, so POII cannot confirm your sign-in right now. Try again in a moment, or sign in with your password.');

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const earlier = (a: Date, b: Date) => (a.getTime() <= b.getTime() ? a : b);

export interface RecordAccessLobbySession {
  sessionId: string;
  issuer: string;
  subject: string;
  sid: string;
  idToken: string;
  personId: string;
  peerSession: PeerSession;
  accessToken: string;
  /** Seconds since the epoch. */
  accessTokenExp: number;
}

export class AccessLobbySessions {
  constructor(
    private readonly db: Db,
    readonly client: AccessLobbyClient,
    private readonly deps: { log: Log; audit: Audit; now?: () => Date },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private get key(): Buffer {
    return this.client.settings.encryptionKey;
  }

  /** At sign-in, after every check passed: keeps the receipt and the access token sealed, and caps the session. */
  async record(input: RecordAccessLobbySession): Promise<void> {
    const now = this.now();
    const receiptExpiresAt = new Date(input.peerSession.expiresAt * 1000);
    const deadlineAt = new Date(now.getTime() + ACCESSLOBBY_SESSION_MAX_MS);
    await this.db.orm.transaction(async tx => {
      await tx.insert(accessLobbySession).values({
        sessionId: input.sessionId, issuer: input.issuer, subject: input.subject, sid: input.sid, idToken: input.idToken,
        personId: input.personId,
        receiptCiphertext: sealSecret(this.key, input.peerSession.receipt, sealContext(input.sessionId, 'receipt')),
        receiptExpiresAt,
        checkAfterSeconds: input.peerSession.checkAfterSeconds,
        offlineGraceSeconds: input.peerSession.offlineGraceSeconds,
        lastGoodCheckAt: now,
        nextCheckAt: new Date(now.getTime() + input.peerSession.checkAfterSeconds * 1000),
        accessTokenCiphertext: sealSecret(this.key, input.accessToken, sealContext(input.sessionId, 'access_token')),
        accessTokenExpiresAt: new Date(input.accessTokenExp * 1000),
        signedInAt: now,
        deadlineAt,
      });
      // The Better Auth session row decides whether the cookie still works: it never outlives the receipt.
      const [row] = await tx.select({ expiresAt: authSession.expiresAt }).from(authSession).where(eq(authSession.id, input.sessionId)).limit(1);
      if (row) {
        await tx.update(authSession).set({ expiresAt: earlier(earlier(row.expiresAt, receiptExpiresAt), deadlineAt) })
          .where(eq(authSession.id, input.sessionId));
      }
    });
  }

  /**
   * Called by the identity port for every request of a signed-in session. Does nothing for a password session. For
   * an AccessLobby session it applies the receipt rules and throws 401 (ended) or 503 (AccessLobby unavailable).
   */
  async check(sessionId: string, userId: string, method: string | undefined): Promise<void> {
    const write = !SAFE_METHODS.has((method ?? '').toUpperCase());
    const requestStart = this.now();
    let row = await this.row(sessionId);
    if (!row) return;
    if (!row.receiptCiphertext || !row.receiptExpiresAt || !row.nextCheckAt || !row.lastGoodCheckAt
      || row.checkAfterSeconds === null || row.offlineGraceSeconds === null) {
      // Written before Amendment 1: no receipt, so POII cannot follow this sign-in. The person signs in again once.
      return this.end(sessionId, userId, 'no_receipt');
    }
    if (requestStart >= row.receiptExpiresAt || (row.deadlineAt && requestStart >= row.deadlineAt)) {
      return this.end(sessionId, userId, 'expired');
    }
    const clockMovedBack = requestStart < row.lastGoodCheckAt;
    if (!write && !clockMovedBack && requestStart < row.nextCheckAt) return;

    for (;;) {
      if (await this.claim(sessionId, !write)) return this.runCheck(row!, userId, write);
      // Another request of this session is checking now, or (a read) has just finished a check.
      if (!write) return this.withinGrace(row!) ? undefined : this.refuseUnavailable(sessionId);
      // A write needs a check that started after it arrived: wait for the other one, briefly.
      if (this.now().getTime() - requestStart.getTime() > WRITE_WAIT_MS) throw unavailable();
      await sleep(WRITE_POLL_MS);
      row = await this.row(sessionId);
      if (!row) throw ended();
      if (row.lastGoodCheckAt && row.lastGoodCheckAt >= requestStart) return;
    }
  }

  private async row(sessionId: string) {
    return (await this.db.orm.select().from(accessLobbySession).where(eq(accessLobbySession.sessionId, sessionId)).limit(1))[0];
  }

  /**
   * One check at a time per session: first writer wins; a claim left by a dead request lapses after CLAIM_MS. A read
   * claims only while the check is still due, so a read that arrives just after another request's check makes none.
   */
  private async claim(sessionId: string, onlyIfDue: boolean): Promise<boolean> {
    const now = this.now();
    const claimed = await this.db.orm.update(accessLobbySession)
      .set({ checkClaimedUntil: new Date(now.getTime() + CLAIM_MS) })
      .where(and(
        eq(accessLobbySession.sessionId, sessionId),
        or(isNull(accessLobbySession.checkClaimedUntil), lt(accessLobbySession.checkClaimedUntil, now)),
        ...(onlyIfDue ? [lte(accessLobbySession.nextCheckAt, now)] : []),
      ))
      .returning({ id: accessLobbySession.sessionId });
    return claimed.length === 1;
  }

  private withinGrace(row: { lastGoodCheckAt: Date | null; offlineGraceSeconds: number | null }): boolean {
    const now = this.now();
    if (!row.lastGoodCheckAt || row.offlineGraceSeconds === null || now < row.lastGoodCheckAt) return false;
    return now.getTime() - row.lastGoodCheckAt.getTime() < row.offlineGraceSeconds * 1000;
  }

  private async refuseUnavailable(sessionId: string): Promise<never> {
    this.deps.log({ event: 'identity.accesslobby_session_refused', reason: 'unavailable_past_grace', session: sessionId.slice(0, 8) });
    throw unavailable();
  }

  private async runCheck(row: typeof accessLobbySession.$inferSelect, userId: string, write: boolean): Promise<void> {
    const { sessionId } = row;
    const receipt = openSecret(this.key, row.receiptCiphertext!, sealContext(sessionId, 'receipt'));
    // Sealed with another key (the key changed) or altered: the session cannot be followed any more.
    if (!receipt) return this.end(sessionId, userId, 'receipt_unreadable');
    const start = this.now();
    let status;
    try {
      status = await this.client.peerSessionStatus(receipt);
    } catch (error) {
      if (!(error instanceof AccessLobbyUnavailable)) throw error;
      this.deps.log({ event: 'identity.accesslobby_unavailable', step: 'peer_session_status', reason: error.reason });
      await this.db.orm.update(accessLobbySession)
        .set({ checkClaimedUntil: null, nextCheckAt: new Date(this.now().getTime() + RETRY_AFTER_FAILURE_MS) })
        .where(eq(accessLobbySession.sessionId, sessionId));
      if (write || !this.withinGrace(row)) throw unavailable();
      return;
    }
    if (!status.active) return this.end(sessionId, userId, 'inactive');
    // A reply may shorten the receipt's life, never extend it.
    const replyExpiry = status.expiresAt !== undefined ? new Date(status.expiresAt * 1000) : row.receiptExpiresAt!;
    const receiptExpiresAt = earlier(row.receiptExpiresAt!, replyExpiry);
    const now = this.now();
    await this.db.orm.transaction(async tx => {
      await tx.update(accessLobbySession).set({
        lastGoodCheckAt: start, receiptExpiresAt, checkClaimedUntil: null,
        nextCheckAt: new Date(now.getTime() + row.checkAfterSeconds! * 1000),
      }).where(eq(accessLobbySession.sessionId, sessionId));
      const [session] = await tx.select({ expiresAt: authSession.expiresAt }).from(authSession).where(eq(authSession.id, sessionId)).limit(1);
      if (session && session.expiresAt > receiptExpiresAt) {
        await tx.update(authSession).set({ expiresAt: receiptExpiresAt }).where(eq(authSession.id, sessionId));
      }
    });
    if (now >= receiptExpiresAt) return this.end(sessionId, userId, 'expired');
  }

  /** Ends exactly this POII session (its accesslobby_session row goes with it) and refuses the request. */
  private async end(sessionId: string, userId: string, reason: string): Promise<never> {
    const removed = await this.db.orm.delete(authSession).where(eq(authSession.id, sessionId)).returning({ id: authSession.id });
    if (removed.length) await this.deps.audit('identity.accesslobby_session_ended', { reason }, userId);
    throw ended();
  }
}
