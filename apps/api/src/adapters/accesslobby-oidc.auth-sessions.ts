// POII sessions that came from an AccessLobby sign-in (ADR-0012 Amendment 1, items 1 and 7), following AccessLobby's
// peer guide §4 and §6 (accesslobby.peer-session.v0.1):
// - at sign-in, the receipt from `GET /v1/me` is sealed (AES-256-GCM) into accesslobby_session with its check schedule,
//   and the Better Auth session is shortened so it never outlives the receipt or the absolute deadline;
// - on each request of such a session (BetterAuthIdentity.resolve), a due status check is made with
//   `POST /v1/peer-sessions/status`, one at a time per session (a conditional update claims it), with no background
//   polling. `active: false` or `401 invalid_peer_session` ends that one session; the person's data and link stay;
// - during an outage, reads are served for less than `offlineGraceSeconds` (at most 90 s) from the start of the last
//   good check, then refused (503); writes always recheck and get no grace (as Matlao does).
// - renewal (item 3): with a client secret and a refresh token, a request that finds the receipt within 2 minutes of its
//   expiry (or past it) renews once on the server: it commits a one-use claim on the stored refresh token, calls the
//   token endpoint once, checks the new tokens, `/v1/me` (a fresh receipt) and application entry, and stores the new
//   refresh token in place of the old one in one transaction. A claimed token is never sent again: after a failure the
//   session simply ends at its current receipt. The 30-day deadline from the original sign-in never moves.
// Password sessions have no accesslobby_session row and are untouched. Nothing here logs a receipt or a token.
import { and, eq, isNull, lt, lte, or } from 'drizzle-orm';
import { AppError } from '../common/errors.js';
import type { Db } from '../db/client.js';
import { accessLobbySession, authSession } from '../db/schema/index.js';
import { AccessLobbyRejected, AccessLobbyUnavailable, type AccessLobbyClient, type PeerSession } from './accesslobby-oidc.identity.js';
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
/** Renew when the receipt has less than this left (receipts follow 15-minute access tokens today). */
export const RENEW_BEFORE_MS = 2 * 60_000;
/** A request that finds another one renewing waits this long for the new receipt. */
const RENEW_WAIT_MS = 6_000;

/** The column a sealed value lives in is part of its associated data: a value moved to another column never opens. */
export const sealContext = (sessionId: string, column: 'receipt' | 'access_token' | 'refresh_token') => `accesslobby_session:${sessionId}:${column}`;

const ended = () => new AppError(401, 'unauthenticated', 'Your AccessLobby sign-in has ended. Sign in again.');
/**
 * Peer guide §15, rule 8: AccessLobby itself ended the sign-in (Disconnect at /apps/connected, "Sign out other devices",
 * an ended session). It is a sign-out, nothing more: the account and its link stay. The distinct code lets the web app
 * offer the next AccessLobby sign-in with prompt=login.
 */
const endedByAccessLobby = () => new AppError(401, 'accesslobby_session_ended',
  'AccessLobby ended this sign-in. Sign in with AccessLobby again.');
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
  /** Kept only when renewal is possible (a client secret is set). */
  refreshToken: string | undefined;
}

type Row = typeof accessLobbySession.$inferSelect;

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

  /**
   * What can end this session's AccessLobby sign-in ("All connected apps", item 6): the stored access token while it is
   * valid, else the receipt while it is, else nothing. Read before the session row goes.
   */
  async endCredential(sessionId: string): Promise<{ accessToken: string } | { receipt: string } | null> {
    const row = await this.row(sessionId);
    if (!row) return null;
    const now = this.now();
    if (row.accessTokenCiphertext && row.accessTokenExpiresAt && row.accessTokenExpiresAt.getTime() > now.getTime() + 5_000) {
      const accessToken = openSecret(this.key, row.accessTokenCiphertext, sealContext(sessionId, 'access_token'));
      if (accessToken) return { accessToken };
    }
    if (row.receiptCiphertext && row.receiptExpiresAt && row.receiptExpiresAt > now) {
      const receipt = openSecret(this.key, row.receiptCiphertext, sealContext(sessionId, 'receipt'));
      if (receipt) return { receipt };
    }
    return null;
  }

  /** Renewal needs the client secret (confidential client) and a stored refresh token. */
  private renewable(row: Pick<Row, 'refreshTokenCiphertext'>): boolean {
    return !!this.client.settings.clientSecret && !!row.refreshTokenCiphertext;
  }

  /** At sign-in, after every check passed: keeps the receipt and the access token sealed, and caps the session. */
  async record(input: RecordAccessLobbySession): Promise<void> {
    const now = this.now();
    const receiptExpiresAt = new Date(input.peerSession.expiresAt * 1000);
    const deadlineAt = new Date(now.getTime() + ACCESSLOBBY_SESSION_MAX_MS);
    const refreshToken = this.client.settings.clientSecret ? input.refreshToken : undefined;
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
        ...(refreshToken ? { refreshTokenCiphertext: sealSecret(this.key, refreshToken, sealContext(input.sessionId, 'refresh_token')) } : {}),
        signedInAt: now,
        deadlineAt,
      });
      // The Better Auth session row decides whether the cookie still works. Without renewal it never outlives the
      // receipt. With renewal it lives to the 30-day deadline, and check() ends it whenever its receipt lapses unrenewed.
      await tx.update(authSession).set({ expiresAt: refreshToken ? deadlineAt : earlier(receiptExpiresAt, deadlineAt) })
        .where(eq(authSession.id, input.sessionId));
    });
  }

  /**
   * Called by the identity port for every request of a signed-in session. Does nothing for a password session. For
   * an AccessLobby session it applies the receipt rules and throws 401 (ended) or 503 (AccessLobby unavailable).
   * `allowed` false ends it: an invited person's, after team sign-in was switched off (ADR-0016 Amendment 1, part C).
   */
  async check(sessionId: string, userId: string, method: string | undefined, allowed = true): Promise<void> {
    const write = !SAFE_METHODS.has((method ?? '').toUpperCase());
    const requestStart = this.now();
    let row = await this.row(sessionId);
    if (!row) return;
    if (!allowed) return this.end(sessionId, userId, 'team_signin_off');
    if (!row.receiptCiphertext || !row.receiptExpiresAt || !row.nextCheckAt || !row.lastGoodCheckAt
      || row.checkAfterSeconds === null || row.offlineGraceSeconds === null) {
      // Written before Amendment 1: no receipt, so POII cannot follow this sign-in. The person signs in again once.
      return this.end(sessionId, userId, 'no_receipt');
    }
    if (row.deadlineAt && requestStart >= row.deadlineAt) return this.end(sessionId, userId, 'deadline');
    if (this.renewable(row) && requestStart.getTime() >= row.receiptExpiresAt.getTime() - RENEW_BEFORE_MS) {
      // A fresh receipt and entry check from AccessLobby are as good as a status check, for reads and writes alike.
      if (await this.renew(row, userId)) return;
      row = await this.row(sessionId);
      if (!row) throw ended();
    }
    if (requestStart >= row.receiptExpiresAt!) return this.end(sessionId, userId, 'expired');
    const clockMovedBack = requestStart < row.lastGoodCheckAt!;
    if (!write && !clockMovedBack && requestStart < row.nextCheckAt!) return;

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
    if (!status.active) return this.end(sessionId, userId, 'inactive', true);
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
      if (session && session.expiresAt > receiptExpiresAt && !this.renewable(row)) {
        await tx.update(authSession).set({ expiresAt: receiptExpiresAt }).where(eq(authSession.id, sessionId));
      }
    });
    if (now >= receiptExpiresAt) return this.end(sessionId, userId, 'expired');
  }

  /**
   * One renewal (item 3). True when this request, or another one it waited for, stored a new receipt. False when no
   * renewal happened (AccessLobby unreachable, the token already claimed by a request that did not finish): the
   * session then lives until its current receipt expires. A refusal by AccessLobby ends the session.
   */
  private async renew(row: Row, userId: string): Promise<boolean> {
    const { sessionId } = row;
    const claimed = await this.db.orm.update(accessLobbySession)
      .set({ refreshClaimedAt: this.now() })
      .where(and(
        eq(accessLobbySession.sessionId, sessionId),
        isNull(accessLobbySession.refreshClaimedAt),
        eq(accessLobbySession.refreshTokenCiphertext, row.refreshTokenCiphertext!),
      ))
      .returning({ id: accessLobbySession.sessionId });
    if (claimed.length !== 1) return this.awaitRenewal(row);
    // The claim is committed: from here on this refresh token is never sent again, whatever happens.
    const refreshToken = openSecret(this.key, row.refreshTokenCiphertext!, sealContext(sessionId, 'refresh_token'));
    if (!refreshToken) return false;
    let renewed;
    try {
      const tokens = await this.client.refresh(refreshToken);
      const access = await this.client.verifyAccessToken(tokens.accessToken, row.subject);
      if (access.sid !== row.sid) throw new AccessLobbyRejected('RENEWAL_REFUSED', 'the renewed access token names another sid');
      if (tokens.idToken) {
        const id = await this.client.verifyIdToken(tokens.idToken, null);
        if (id.sub !== row.subject || (id.sid !== undefined && id.sid !== row.sid)) throw new AccessLobbyRejected('RENEWAL_REFUSED', 'the renewed ID token names another subject or sid');
      }
      const me = await this.client.resolvePerson(tokens.accessToken, { accessTokenExp: access.exp });
      if (me.id !== row.personId) throw new AccessLobbyRejected('RENEWAL_REFUSED', 'AccessLobby now reports another person');
      await this.client.applicationEntry(tokens.accessToken);
      renewed = { ...tokens, accessTokenExp: access.exp, peerSession: me.peerSession };
    } catch (error) {
      if (error instanceof AccessLobbyUnavailable) {
        this.deps.log({ event: 'identity.accesslobby_unavailable', step: 'renewal', reason: error.reason });
        return false;
      }
      if (error instanceof AccessLobbyRejected) {
        this.deps.log({ event: 'identity.accesslobby_rejected', step: 'renewal', code: error.code, reason: error.reason });
        return this.end(sessionId, userId, `renewal_refused:${error.code.toLowerCase()}`, true);
      }
      throw error;
    }
    const now = this.now();
    const receiptExpiresAt = new Date(renewed.peerSession.expiresAt * 1000);
    await this.db.orm.update(accessLobbySession).set({
      refreshTokenCiphertext: sealSecret(this.key, renewed.refreshToken, sealContext(sessionId, 'refresh_token')),
      refreshClaimedAt: null,
      accessTokenCiphertext: sealSecret(this.key, renewed.accessToken, sealContext(sessionId, 'access_token')),
      accessTokenExpiresAt: new Date(renewed.accessTokenExp * 1000),
      ...(renewed.idToken ? { idToken: renewed.idToken } : {}),
      receiptCiphertext: sealSecret(this.key, renewed.peerSession.receipt, sealContext(sessionId, 'receipt')),
      receiptExpiresAt,
      checkAfterSeconds: renewed.peerSession.checkAfterSeconds,
      offlineGraceSeconds: renewed.peerSession.offlineGraceSeconds,
      lastGoodCheckAt: now,
      nextCheckAt: new Date(now.getTime() + renewed.peerSession.checkAfterSeconds * 1000),
      checkClaimedUntil: null,
    }).where(eq(accessLobbySession.sessionId, sessionId));
    await this.deps.audit('identity.accesslobby_session_renewed', {}, userId);
    return true;
  }

  /** Another request holds the renewal: wait briefly for the new receipt it stores. */
  private async awaitRenewal(before: Row): Promise<boolean> {
    const started = this.now().getTime();
    while (this.now().getTime() - started < RENEW_WAIT_MS) {
      await sleep(WRITE_POLL_MS);
      const row = await this.row(before.sessionId);
      if (!row) throw ended();
      if (row.refreshTokenCiphertext !== before.refreshTokenCiphertext && row.refreshClaimedAt === null) return true;
      // The other request gave up (its token stays claimed): nothing more can be renewed.
      if (row.refreshClaimedAt && row.refreshTokenCiphertext === before.refreshTokenCiphertext
        && this.now().getTime() - row.refreshClaimedAt.getTime() > RENEW_WAIT_MS) return false;
    }
    return false;
  }

  /** Ends exactly this POII session (its accesslobby_session row goes with it) and refuses the request. */
  private async end(sessionId: string, userId: string, reason: string, byAccessLobby = false): Promise<never> {
    const removed = await this.db.orm.delete(authSession).where(eq(authSession.id, sessionId)).returning({ id: authSession.id });
    if (removed.length) await this.deps.audit('identity.accesslobby_session_ended', { reason }, userId);
    throw byAccessLobby ? endedByAccessLobby() : ended();
  }
}
